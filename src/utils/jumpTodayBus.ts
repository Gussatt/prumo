type JumpListener = () => void;

const listeners = new Set<JumpListener>();
let pendingJump = false;

/**
 * Emits a synchronous "jump to today" event to mounted ledger views without
 * triggering URL query-string churn. If no ledger view is mounted yet, marks
 * a pending flag consumed on mount.
 */
export function emitJumpToToday(): void {
  if (listeners.size === 0) {
    pendingJump = true;
    return;
  }
  pendingJump = false;
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeJumpToToday(listener: JumpListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function consumePendingJumpToToday(): boolean {
  if (!pendingJump) return false;
  pendingJump = false;
  return true;
}

export function isSameYearMonth(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();
}
