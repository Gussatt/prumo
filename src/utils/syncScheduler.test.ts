import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SyncResult, SyncTableName } from '../services/sync';
import { createSyncScheduler, type SyncStateSnapshot } from './syncScheduler';

function okResult(overrides?: Partial<SyncResult>): SyncResult {
  return {
    migratedCount: 0,
    pushedCount: 1,
    pulledCount: 0,
    syncedAt: '2027-01-01T12:00:00.000Z',
    ...overrides,
  };
}

describe('createSyncScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-01T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('debounces rapid local edits into a single dirty-table push after 2s', async () => {
    const runFullSync = vi.fn().mockResolvedValue(okResult({ pulledCount: 1 }));
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());
    const states: SyncStateSnapshot[] = [];

    const scheduler = createSyncScheduler({
      runFullSync,
      runDirtyPush,
      onStateChange: (s) => states.push(s),
    });
    scheduler.setUser('user-1');

    scheduler.onLocalChange(['transactions']);
    await vi.advanceTimersByTimeAsync(1200);
    scheduler.onLocalChange(['transactions']);
    await vi.advanceTimersByTimeAsync(1200);

    expect(runDirtyPush).not.toHaveBeenCalled();
    expect(runFullSync).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(800);
    expect(runDirtyPush).toHaveBeenCalledTimes(1);
    expect(runDirtyPush).toHaveBeenCalledWith('user-1', ['transactions']);
    expect(states.at(-1)?.state).toBe('synced');
  });

  it('forces a push at maxWait (10s) during continuous edits', async () => {
    const runFullSync = vi.fn().mockResolvedValue(okResult());
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());

    const scheduler = createSyncScheduler({ runFullSync, runDirtyPush });
    scheduler.setUser('user-1');

    for (let i = 0; i < 10; i += 1) {
      scheduler.onLocalChange(['transactions']);
      await vi.advanceTimersByTimeAsync(1000);
    }

    expect(runDirtyPush).toHaveBeenCalledTimes(1);
    expect(runDirtyPush).toHaveBeenCalledWith('user-1', ['transactions']);
  });

  it('orders multi-table dirty pushes in dependency order (tags before transactions)', async () => {
    const runFullSync = vi.fn().mockResolvedValue(okResult());
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());

    const scheduler = createSyncScheduler({ runFullSync, runDirtyPush });
    scheduler.setUser('user-1');

    scheduler.onLocalChange(['transactions']);
    scheduler.onLocalChange(['tags', 'config']);
    await vi.advanceTimersByTimeAsync(2000);

    expect(runDirtyPush).toHaveBeenCalledTimes(1);
    expect(runDirtyPush).toHaveBeenCalledWith('user-1', ['tags', 'transactions', 'user_config']);
  });

  it('queues concurrent local edits made while a sync is in flight', async () => {
    let resolveFirst!: (val: SyncResult) => void;
    const firstPromise = new Promise<SyncResult>((resolve) => {
      resolveFirst = resolve;
    });

    const runFullSync = vi.fn().mockReturnValueOnce(firstPromise);
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());

    const scheduler = createSyncScheduler({ runFullSync, runDirtyPush });
    scheduler.setUser('user-1');

    const fullReq = scheduler.requestFullSync({ force: true, reason: 'signin' });
    scheduler.onLocalChange(['transactions']);

    resolveFirst(okResult({ pulledCount: 2 }));
    await fullReq;

    expect(runFullSync).toHaveBeenCalledTimes(1);
    expect(runDirtyPush).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    expect(runDirtyPush).toHaveBeenCalledTimes(1);
    expect(runDirtyPush).toHaveBeenCalledWith('user-1', ['transactions']);
  });

  it('coalesces pending debounced dirty push into an explicit requestFullSync', async () => {
    const runFullSync = vi.fn().mockResolvedValue(okResult());
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());

    const scheduler = createSyncScheduler({ runFullSync, runDirtyPush });
    scheduler.setUser('user-1');

    scheduler.onLocalChange(['transactions']);
    await vi.advanceTimersByTimeAsync(500);

    await scheduler.requestFullSync({ force: true, reason: 'manual' });
    await vi.advanceTimersByTimeAsync(5000);

    expect(runFullSync).toHaveBeenCalledTimes(1);
    expect(runDirtyPush).not.toHaveBeenCalled();
  });

  it('skips foreground pull inside 30s cooldown when clean, but runs immediately if dirty or after 30s', async () => {
    const runFullSync = vi.fn().mockResolvedValue(okResult());
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());

    const scheduler = createSyncScheduler({ runFullSync, runDirtyPush });
    scheduler.setUser('user-1');

    await scheduler.requestFullSync({ force: true, reason: 'signin' });
    expect(runFullSync).toHaveBeenCalledTimes(1);

    // Clean resume inside 30s cooldown -> skipped
    await vi.advanceTimersByTimeAsync(10_000);
    await scheduler.onForeground();
    expect(runFullSync).toHaveBeenCalledTimes(1);

    // Dirty resume inside cooldown -> flushes immediately
    scheduler.onLocalChange(['credit_cards']);
    await scheduler.onForeground();
    expect(runFullSync).toHaveBeenCalledTimes(2);
    expect(runDirtyPush).not.toHaveBeenCalled();

    // Resume after 30s -> runs
    await vi.advanceTimersByTimeAsync(31_000);
    await scheduler.onForeground();
    expect(runFullSync).toHaveBeenCalledTimes(3);
  });

  it('pauses offline writes and flushes via full sync when back online', async () => {
    let online = false;
    const runFullSync = vi.fn().mockResolvedValue(okResult());
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());

    const scheduler = createSyncScheduler({
      runFullSync,
      runDirtyPush,
      isOnline: () => online,
    });
    scheduler.setUser('user-1');

    scheduler.onLocalChange(['transactions']);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(runDirtyPush).not.toHaveBeenCalled();
    expect(runFullSync).not.toHaveBeenCalled();

    online = true;
    await scheduler.onOnline();
    expect(runFullSync).toHaveBeenCalledTimes(1);
    expect(runDirtyPush).not.toHaveBeenCalled();
  });

  it('preserves dirty tables and applies capped backoff (5s -> 15s -> 45s -> stop)', async () => {
    const runFullSync = vi.fn().mockResolvedValue(okResult());
    const runDirtyPush = vi.fn<
      (userId: string, tables: SyncTableName[]) => Promise<SyncResult>
    >().mockRejectedValue(new Error('network down'));

    const scheduler = createSyncScheduler({ runFullSync, runDirtyPush });
    scheduler.setUser('user-1');

    scheduler.onLocalChange(['transactions']);
    await vi.advanceTimersByTimeAsync(2_000); // initial attempt #1 fails -> schedules 5s backoff
    expect(runDirtyPush).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(4_999);
    expect(runDirtyPush).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); // retry #2 fails -> schedules 15s backoff
    expect(runDirtyPush).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(15_000); // retry #3 fails -> schedules 45s backoff
    expect(runDirtyPush).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(45_000); // retry #4 fails -> stops auto-retrying
    expect(runDirtyPush).toHaveBeenCalledTimes(4);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(runDirtyPush).toHaveBeenCalledTimes(4);

    // Every retry preserved the dirty table list
    for (const call of runDirtyPush.mock.calls) {
      expect(call).toEqual(['user-1', ['transactions']]);
    }
  });

  it('ignores non-syncable local tables and drops stale in-flight results on user switch', async () => {
    let resolveInFlight!: (val: SyncResult) => void;
    const inFlight = new Promise<SyncResult>((resolve) => {
      resolveInFlight = resolve;
    });

    const runFullSync = vi.fn().mockReturnValueOnce(inFlight);
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());
    const states: SyncStateSnapshot[] = [];

    const scheduler = createSyncScheduler({
      runFullSync,
      runDirtyPush,
      onStateChange: (s) => states.push(s),
    });
    scheduler.setUser('user-1');
    scheduler.onLocalChange(['sqlite_sequence']);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(runDirtyPush).not.toHaveBeenCalled();

    const p = scheduler.requestFullSync({ force: true, reason: 'signin' });
    scheduler.setUser(null);
    resolveInFlight(okResult());
    await p;

    expect(states.at(-1)?.state).toBe('idle');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(runDirtyPush).not.toHaveBeenCalled();
  });

  it('coalesces concurrent clean resume pulls (e.g. getSession + INITIAL_SESSION) into 1 full sync', async () => {
    let resolveSync!: (val: SyncResult) => void;
    const syncPromise = new Promise<SyncResult>((resolve) => {
      resolveSync = resolve;
    });

    const runFullSync = vi.fn().mockReturnValueOnce(syncPromise);
    const runDirtyPush = vi.fn().mockResolvedValue(okResult());

    const scheduler = createSyncScheduler({ runFullSync, runDirtyPush });
    scheduler.setUser('user-1');

    const p1 = scheduler.requestFullSync({ reason: 'resume' });
    const p2 = scheduler.requestFullSync({ reason: 'resume' });

    resolveSync(okResult({ pulledCount: 3 }));
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(runFullSync).toHaveBeenCalledTimes(1);
    expect(r1?.pulledCount).toBe(3);
    expect(r2?.pulledCount).toBe(3);
  });
});
