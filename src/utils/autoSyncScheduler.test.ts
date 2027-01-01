import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutoSyncScheduler } from './autoSyncScheduler';

describe('createAutoSyncScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces rapid bursts of local mutations into a single debounced trigger', async () => {
    const onTrigger = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(1000);
    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(1000);
    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(2499);
    expect(onTrigger).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    scheduler.dispose();
  });

  it('ignores local mutations emitted while remoteApplyDepth > 0 (nested ref-counting)', async () => {
    const onTrigger = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.beginRemoteApply();
    scheduler.beginRemoteApply();
    scheduler.notifyLocalMutation();
    scheduler.endRemoteApply();
    // Still depth 1 -> must still ignore
    scheduler.notifyLocalMutation();
    scheduler.endRemoteApply();
    // Depth 0 now, extra endRemoteApply must not go negative
    scheduler.endRemoteApply();

    await vi.advanceTimersByTimeAsync(10000);
    expect(onTrigger).not.toHaveBeenCalled();

    // Subsequent real local mutation triggers normally
    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(2500);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    scheduler.dispose();
  });

  it('schedules exponential backoff on false return or thrown error and caps at maxBackoffMs', async () => {
    const onTrigger = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      initialBackoffMs: 5000,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(2500);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // 1st retry: 5000ms
    await vi.advanceTimersByTimeAsync(4999);
    expect(onTrigger).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(onTrigger).toHaveBeenCalledTimes(2);

    // 2nd retry: 10000ms
    await vi.advanceTimersByTimeAsync(9999);
    expect(onTrigger).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(onTrigger).toHaveBeenCalledTimes(3);

    // 3rd retry: 20000ms
    await vi.advanceTimersByTimeAsync(19999);
    expect(onTrigger).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(onTrigger).toHaveBeenCalledTimes(4);

    // 4th retry: 40000ms
    await vi.advanceTimersByTimeAsync(40000);
    expect(onTrigger).toHaveBeenCalledTimes(5);

    // 5th retry: capped at 60000ms (instead of 80000ms) -> succeeds
    await vi.advanceTimersByTimeAsync(60000);
    expect(onTrigger).toHaveBeenCalledTimes(6);

    // No further retries after success
    await vi.advanceTimersByTimeAsync(120000);
    expect(onTrigger).toHaveBeenCalledTimes(6);

    scheduler.dispose();
  });

  it('resets backoff and triggers immediately on notifyReconnect()', async () => {
    const onTrigger = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      initialBackoffMs: 5000,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(2500);
    expect(onTrigger).toHaveBeenCalledTimes(1); // failed, 5000ms retry scheduled

    // Reconnect triggers immediately and resets backoff
    scheduler.notifyReconnect();
    await Promise.resolve();
    expect(onTrigger).toHaveBeenCalledTimes(2); // failed again -> backoff reset to 5000ms

    await vi.advanceTimersByTimeAsync(5000);
    expect(onTrigger).toHaveBeenCalledTimes(3); // succeeds

    scheduler.dispose();
  });

  it('clears all pending timers and blocks further triggers after dispose()', async () => {
    const onTrigger = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    scheduler.dispose();

    await vi.advanceTimersByTimeAsync(10000);
    scheduler.notifyLocalMutation();
    scheduler.notifyReconnect();
    await vi.advanceTimersByTimeAsync(10000);

    expect(onTrigger).not.toHaveBeenCalled();
  });

  it('queues a follow-up trigger without overlap when a mutation debounce fires while in-flight', async () => {
    let resolveFirst!: (ok: boolean) => void;
    const onTrigger = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(true);

    const scheduler = createAutoSyncScheduler({
      debounceMs: 1000,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Second mutation arrives and its debounce elapses while first trigger is still in-flight
    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Resolving the first trigger flushes the queued follow-up immediately
    resolveFirst(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(onTrigger).toHaveBeenCalledTimes(2);

    scheduler.dispose();
  });

  it('clears any pending retry timer when a debounced trigger succeeds before backoff elapses', async () => {
    let resolveFirst!: (ok: boolean) => void;
    const onTrigger = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(true);

    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      initialBackoffMs: 5000,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(2500);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // A new local edit arrives while #1 is in-flight, scheduling debounce at +2500ms
    scheduler.notifyLocalMutation();
    // #1 fails immediately -> schedules retryTimer at +5000ms
    resolveFirst(false);
    await Promise.resolve();
    await Promise.resolve();

    // Debounce fires at +2500ms and succeeds
    await vi.advanceTimersByTimeAsync(2500);
    expect(onTrigger).toHaveBeenCalledTimes(2);

    // Advancing past the old +5000ms retry deadline must NOT cause a spurious 3rd trigger
    await vi.advanceTimersByTimeAsync(10000);
    expect(onTrigger).toHaveBeenCalledTimes(2);

    scheduler.dispose();
  });

  it('immediately retries when notifyReconnect() arrives during a failing in-flight sync', async () => {
    let resolveStale!: (ok: boolean) => void;
    const onTrigger = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveStale = resolve;
          })
      )
      .mockResolvedValueOnce(true);

    const scheduler = createAutoSyncScheduler({
      debounceMs: 1000,
      initialBackoffMs: 5000,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Network reconnects while stale offline request is still in-flight
    scheduler.notifyReconnect();
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Stale offline request fails -> must retry immediately instead of waiting 5s backoff
    resolveStale(false);
    await Promise.resolve();
    await Promise.resolve();
    expect(onTrigger).toHaveBeenCalledTimes(2);

    scheduler.dispose();
  });

  it('does not schedule backoff retries when disposed while a trigger is in-flight and fails', async () => {
    let resolveFirst!: (ok: boolean) => void;
    const onTrigger = vi.fn<() => Promise<boolean>>().mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveFirst = resolve;
        })
    );

    const scheduler = createAutoSyncScheduler({
      debounceMs: 1000,
      initialBackoffMs: 5000,
      maxBackoffMs: 60000,
      onTrigger,
    });

    scheduler.notifyLocalMutation();
    await vi.advanceTimersByTimeAsync(1000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    scheduler.dispose();
    resolveFirst(false);
    await Promise.resolve();
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(30000);
    expect(onTrigger).toHaveBeenCalledTimes(1);
  });

  it('fires immediately on notifyImmediateMutation while still honoring remoteApply suppression', async () => {
    const onTrigger = vi.fn().mockResolvedValue(true);
    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      maxBackoffMs: 60000,
      onTrigger,
    });

    // Ignored during remote pull
    scheduler.beginRemoteApply();
    scheduler.notifyImmediateMutation();
    scheduler.endRemoteApply();
    expect(onTrigger).toHaveBeenCalledTimes(0);

    // Fires immediately (0ms) outside remote pull and cancels any pending debounce
    scheduler.notifyLocalMutation();
    scheduler.notifyImmediateMutation();
    expect(onTrigger).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    scheduler.dispose();
  });

  it('flushes only when a debounced mutation is pending via flushPending', async () => {
    const onTrigger = vi.fn().mockResolvedValue(true);
    const scheduler = createAutoSyncScheduler({
      debounceMs: 2500,
      maxBackoffMs: 60000,
      onTrigger,
    });

    // No-op when nothing is pending
    scheduler.flushPending();
    expect(onTrigger).toHaveBeenCalledTimes(0);

    // Flushes pending debounced edit immediately
    scheduler.notifyLocalMutation();
    scheduler.flushPending();
    expect(onTrigger).toHaveBeenCalledTimes(1);

    // Original timer was cleared so no duplicate fire
    await vi.advanceTimersByTimeAsync(5000);
    expect(onTrigger).toHaveBeenCalledTimes(1);

    scheduler.dispose();
  });
});
