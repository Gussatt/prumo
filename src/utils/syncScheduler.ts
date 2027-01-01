import {
  mapLocalTablesToSyncTables,
  SYNC_TABLES_ORDER,
  type SyncResult,
  type SyncTableName,
} from '../services/sync';

export type SyncStatusState = 'idle' | 'syncing' | 'synced' | 'error';

export type FullSyncReason = 'signin' | 'manual' | 'resume' | 'online';

export interface SyncStateSnapshot {
  state: SyncStatusState;
  lastSyncedAt?: string | null;
  error?: string | null;
}

export interface SyncSchedulerOptions {
  runFullSync: (userId: string) => Promise<SyncResult>;
  runDirtyPush: (userId: string, tables: SyncTableName[]) => Promise<SyncResult>;
  isOnline?: () => boolean;
  onStateChange?: (snapshot: SyncStateSnapshot) => void;
  debounceMs?: number;
  maxWaitMs?: number;
  resumeCooldownMs?: number;
  backoffDelaysMs?: number[];
  now?: () => number;
}

export interface SyncScheduler {
  setUser(userId: string | null): void;
  onLocalChange(localTables?: Iterable<string> | null, opts?: { immediate?: boolean }): void;
  flushPending(): void;
  requestFullSync(opts?: {
    force?: boolean;
    reason?: FullSyncReason;
  }): Promise<SyncResult | null>;
  onForeground(): Promise<SyncResult | null>;
  onOnline(): Promise<SyncResult | null>;
  dispose(): void;
}

export const DEFAULT_SYNC_DEBOUNCE_MS = 2_000;
export const DEFAULT_SYNC_MAX_WAIT_MS = 10_000;
export const DEFAULT_SYNC_RESUME_COOLDOWN_MS = 30_000;
export const DEFAULT_SYNC_BACKOFF_DELAYS_MS = [5_000, 15_000, 45_000];

/**
 * Pure, timer-injectable cloud sync scheduler implementing Option A:
 * - Debounced dirty-table push-first (~2s debounce, 10s maxWait cap)
 * - Parallel full pull on sign-in, foreground/online (30s cooldown), and manual sync
 * - Request coalescing with zero lost concurrent writes
 * - Offline queueing with automatic flush on reconnect
 * - Capped exponential backoff on transient failures (5s -> 15s -> 45s -> stop)
 */
export function createSyncScheduler(options: SyncSchedulerOptions): SyncScheduler {
  const {
    runFullSync,
    runDirtyPush,
    isOnline = () => true,
    onStateChange,
    debounceMs = DEFAULT_SYNC_DEBOUNCE_MS,
    maxWaitMs = DEFAULT_SYNC_MAX_WAIT_MS,
    resumeCooldownMs = DEFAULT_SYNC_RESUME_COOLDOWN_MS,
    backoffDelaysMs = DEFAULT_SYNC_BACKOFF_DELAYS_MS,
    now = () => Date.now(),
  } = options;

  let activeUserId: string | null = null;
  let userGeneration = 0;
  let disposed = false;

  let inFlight = false;
  let inFlightMode: 'full' | 'dirty' | null = null;
  let pendingFullSync = false;
  const pendingDirtyTables = new Set<SyncTableName>();
  let firstDirtyAtMs: number | null = null;
  let lastFullSyncAtMs = 0;
  let lastSyncedAt: string | null = null;
  let failureCount = 0;

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let maxWaitTimer: ReturnType<typeof setTimeout> | null = null;
  let backoffTimer: ReturnType<typeof setTimeout> | null = null;

  let waiters: Array<(result: SyncResult | null) => void> = [];

  const clearTimers = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (maxWaitTimer !== null) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = null;
    }
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
  };

  const resolveWaiters = (result: SyncResult | null) => {
    if (waiters.length === 0) return;
    const batch = waiters;
    waiters = [];
    for (const resolve of batch) {
      resolve(result);
    }
  };

  const emitState = (snapshot: SyncStateSnapshot) => {
    onStateChange?.(snapshot);
  };

  const orderedPendingDirty = (): SyncTableName[] =>
    SYNC_TABLES_ORDER.filter((t) => pendingDirtyTables.has(t));

  const scheduleBackoffRetry = () => {
    if (disposed || !activeUserId) return;
    if (!isOnline()) return;
    if (failureCount <= 0 || failureCount > backoffDelaysMs.length) return;
    if (backoffTimer !== null) return;

    const delay = backoffDelaysMs[failureCount - 1];
    backoffTimer = setTimeout(() => {
      backoffTimer = null;
      if (disposed || !activeUserId || !isOnline()) return;
      if (pendingFullSync) {
        void executeRun('full');
      } else if (pendingDirtyTables.size > 0) {
        void executeRun('dirty');
      }
    }, delay);
  };

  const executeRun = async (mode: 'full' | 'dirty'): Promise<SyncResult | null> => {
    if (disposed || !activeUserId) return null;

    if (inFlight) {
      if (mode === 'full') {
        pendingFullSync = true;
      }
      return null;
    }

    if (!isOnline()) {
      if (mode === 'full') {
        pendingFullSync = true;
      }
      return null;
    }

    clearTimers();
    const targetUserId = activeUserId;
    const runGen = userGeneration;

    let batchTables: SyncTableName[];
    if (mode === 'full') {
      pendingFullSync = false;
      batchTables = orderedPendingDirty();
      pendingDirtyTables.clear();
      firstDirtyAtMs = null;
    } else {
      batchTables = orderedPendingDirty();
      pendingDirtyTables.clear();
      firstDirtyAtMs = null;
      if (batchTables.length === 0) {
        return null;
      }
    }

    inFlight = true;
    inFlightMode = mode;
    emitState({ state: 'syncing', error: null });

    let result: SyncResult | null = null;
    let failed = false;

    try {
      result =
        mode === 'full'
          ? await runFullSync(targetUserId)
          : await runDirtyPush(targetUserId, batchTables);

      if (disposed || runGen !== userGeneration) {
        return null;
      }

      failureCount = 0;
      if (mode === 'full') {
        lastFullSyncAtMs = now();
      }
      if (result.pushedCount > 0 || result.pulledCount > 0 || !lastSyncedAt) {
        lastSyncedAt = result.syncedAt;
      }
      emitState({ state: 'synced', lastSyncedAt, error: null });
    } catch (err: unknown) {
      failed = true;
      if (disposed || runGen !== userGeneration) {
        return null;
      }

      // Preserve failed work so no local writes are ever dropped
      for (const tbl of batchTables) {
        pendingDirtyTables.add(tbl);
      }
      if (mode === 'full') {
        pendingFullSync = true;
      }
      if (firstDirtyAtMs === null && pendingDirtyTables.size > 0) {
        firstDirtyAtMs = now();
      }

      failureCount += 1;
      const message = err instanceof Error && err.message ? err.message : 'Sync failed';
      emitState({ state: 'error', lastSyncedAt, error: message });
      scheduleBackoffRetry();
    } finally {
      inFlight = false;
      inFlightMode = null;
    }

    if (disposed || runGen !== userGeneration) {
      resolveWaiters(null);
      return null;
    }

    // Drain concurrent work that arrived while this run was in flight
    if (!failed) {
      if (pendingFullSync) {
        const nextResult = await executeRun('full');
        resolveWaiters(nextResult ?? result);
        return nextResult ?? result;
      }
      if (pendingDirtyTables.size > 0) {
        scheduleDebouncedDirtyPush();
      }
    }

    resolveWaiters(result);
    return result;
  };

  const scheduleDebouncedDirtyPush = () => {
    if (disposed || !activeUserId) return;
    if (pendingDirtyTables.size === 0) return;
    if (!isOnline()) return;

    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }

    const currentMs = now();
    if (firstDirtyAtMs === null) {
      firstDirtyAtMs = currentMs;
    }

    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void executeRun('dirty');
    }, debounceMs);

    if (maxWaitTimer === null) {
      const elapsed = Math.max(0, currentMs - firstDirtyAtMs);
      const remaining = Math.max(0, maxWaitMs - elapsed);
      maxWaitTimer = setTimeout(() => {
        maxWaitTimer = null;
        void executeRun('dirty');
      }, remaining);
    }
  };

  const setUser = (userId: string | null) => {
    if (activeUserId === userId) return;
    userGeneration += 1;
    activeUserId = userId;
    clearTimers();
    pendingFullSync = false;
    pendingDirtyTables.clear();
    firstDirtyAtMs = null;
    lastFullSyncAtMs = 0;
    lastSyncedAt = null;
    failureCount = 0;
    resolveWaiters(null);
    if (!userId) {
      emitState({ state: 'idle', lastSyncedAt: null, error: null });
    }
  };

  const onLocalChange = (
    localTables?: Iterable<string> | null,
    opts?: { immediate?: boolean }
  ) => {
    if (disposed || !activeUserId) return;
    const mapped = mapLocalTablesToSyncTables(localTables);
    if (mapped.length === 0) return;

    for (const tbl of mapped) {
      pendingDirtyTables.add(tbl);
    }

    // Fresh user edit resets backoff so new changes try promptly when online
    failureCount = 0;
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }

    if (!isOnline()) {
      return;
    }

    if (inFlight) {
      if (firstDirtyAtMs === null) {
        firstDirtyAtMs = now();
      }
      return;
    }

    if (opts?.immediate) {
      clearTimers();
      void executeRun('dirty');
      return;
    }

    scheduleDebouncedDirtyPush();
  };

  const flushPending = () => {
    if (disposed || !activeUserId || inFlight || !isOnline()) return;
    if (pendingDirtyTables.size === 0) return;
    clearTimers();
    void executeRun('dirty');
  };

  const requestFullSync = async (opts?: {
    force?: boolean;
    reason?: FullSyncReason;
  }): Promise<SyncResult | null> => {
    if (disposed || !activeUserId) return null;
    const force = Boolean(opts?.force);
    const reason = opts?.reason ?? 'manual';

    if (reason === 'manual' || reason === 'online' || force) {
      failureCount = 0;
      if (backoffTimer !== null) {
        clearTimeout(backoffTimer);
        backoffTimer = null;
      }
    }

    if (!force && reason === 'resume') {
      const elapsed = now() - lastFullSyncAtMs;
      const hasDirty = pendingDirtyTables.size > 0 || pendingFullSync;
      if (!hasDirty && lastFullSyncAtMs > 0 && elapsed < resumeCooldownMs) {
        return null;
      }
    }

    if (!isOnline()) {
      pendingFullSync = true;
      return null;
    }

    if (inFlight) {
      const shouldJoinActiveFullSync =
        inFlightMode === 'full' &&
        !force &&
        reason === 'resume' &&
        pendingDirtyTables.size === 0;
      if (!shouldJoinActiveFullSync) {
        pendingFullSync = true;
      }
      return new Promise<SyncResult | null>((resolve) => {
        waiters.push(resolve);
      });
    }

    return executeRun('full');
  };

  const onForeground = (): Promise<SyncResult | null> =>
    requestFullSync({ reason: 'resume' });

  const onOnline = (): Promise<SyncResult | null> => {
    if (disposed || !activeUserId) return Promise.resolve(null);
    failureCount = 0;
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
    const elapsed = now() - lastFullSyncAtMs;
    const shouldSync =
      pendingDirtyTables.size > 0 ||
      pendingFullSync ||
      lastFullSyncAtMs === 0 ||
      elapsed >= resumeCooldownMs;
    if (!shouldSync) {
      return Promise.resolve(null);
    }
    return requestFullSync({ force: true, reason: 'online' });
  };

  const dispose = () => {
    disposed = true;
    userGeneration += 1;
    clearTimers();
    pendingFullSync = false;
    pendingDirtyTables.clear();
    resolveWaiters(null);
  };

  return {
    setUser,
    onLocalChange,
    flushPending,
    requestFullSync,
    onForeground,
    onOnline,
    dispose,
  };
}
