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
});
