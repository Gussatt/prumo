export interface AutoSyncSchedulerParams {
  debounceMs: number;
  maxBackoffMs: number;
  initialBackoffMs?: number;
  onTrigger: () => Promise<boolean>;
}

export interface AutoSyncScheduler {
  notifyLocalMutation(): void;
  notifyImmediateMutation(): void;
  flushPending(): void;
  notifyReconnect(): void;
  beginRemoteApply(): void;
  endRemoteApply(): void;
  dispose(): void;
}

const DEFAULT_INITIAL_BACKOFF_MS = 5_000;

/**
 * Pure debounce + exponential-backoff scheduler for reactive cloud sync.
 * Reference-counted `beginRemoteApply` / `endRemoteApply` suppresses local mutation
 * notifications emitted while applying pulled remote rows or sync checkpoints.
 */
export function createAutoSyncScheduler(params: AutoSyncSchedulerParams): AutoSyncScheduler {
  const debounceMs = Math.max(0, params.debounceMs);
  const maxBackoffMs = Math.max(0, params.maxBackoffMs);
  const initialBackoffMs = Math.max(0, params.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS);

  let disposed = false;
  let remoteApplyDepth = 0;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let failureCount = 0;
  let inFlight = false;
  let pendingTriggerWhileInFlight = false;
  let reconnectWhileInFlight = false;

  const clearDebounceTimer = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const clearRetryTimer = () => {
    if (retryTimer !== null) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const clearAllTimers = () => {
    clearDebounceTimer();
    clearRetryTimer();
  };

  const runTrigger = async (): Promise<void> => {
    if (disposed || remoteApplyDepth > 0) return;

    if (inFlight) {
      pendingTriggerWhileInFlight = true;
      return;
    }

    clearRetryTimer();
    inFlight = true;
    let succeeded: boolean;
    try {
      succeeded = Boolean(await params.onTrigger());
    } catch {
      succeeded = false;
    } finally {
      inFlight = false;
    }

    if (disposed) return;

    if (succeeded) {
      failureCount = 0;
      reconnectWhileInFlight = false;
      clearRetryTimer();
      if (pendingTriggerWhileInFlight) {
        pendingTriggerWhileInFlight = false;
        void runTrigger();
      }
      return;
    }

    if (reconnectWhileInFlight) {
      reconnectWhileInFlight = false;
      pendingTriggerWhileInFlight = false;
      void runTrigger();
      return;
    }

    pendingTriggerWhileInFlight = false;
    const delayMs = Math.min(maxBackoffMs, initialBackoffMs * Math.pow(2, failureCount));
    failureCount += 1;
    clearRetryTimer();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void runTrigger();
    }, delayMs);
  };

  return {
    notifyLocalMutation() {
      if (disposed || remoteApplyDepth > 0) return;
      clearRetryTimer();
      clearDebounceTimer();
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void runTrigger();
      }, debounceMs);
    },

    notifyImmediateMutation() {
      if (disposed || remoteApplyDepth > 0) return;
      clearAllTimers();
      void runTrigger();
    },

    flushPending() {
      if (disposed || remoteApplyDepth > 0) return;
      if (debounceTimer === null) return;
      clearDebounceTimer();
      void runTrigger();
    },

    notifyReconnect() {
      if (disposed || remoteApplyDepth > 0) return;
      failureCount = 0;
      clearAllTimers();
      if (inFlight) {
        reconnectWhileInFlight = true;
      }
      void runTrigger();
    },

    beginRemoteApply() {
      remoteApplyDepth += 1;
    },

    endRemoteApply() {
      remoteApplyDepth = Math.max(0, remoteApplyDepth - 1);
    },

    dispose() {
      disposed = true;
      pendingTriggerWhileInFlight = false;
      reconnectWhileInFlight = false;
      clearAllTimers();
    },
  };
}
