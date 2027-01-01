import type { PluggyAccountSummary } from './pluggyPassport';

export interface PluggyLedgerDrift {
  bankTotalCents: number;
  ledgerTodayCents: number;
  driftCents: number;
  accountCount: number;
  snapshotUpdatedAt: string | null;
  isAligned: boolean;
}

const ALIGNED_THRESHOLD_CENTS = 100; // R$ 1,00
const MAX_SAFE_AMOUNT = Math.floor(Number.MAX_SAFE_INTEGER / 100);

function isSafeAmount(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && Math.abs(val) <= MAX_SAFE_AMOUNT;
}

function toCents(amount: number): number {
  const cents = Math.round(amount * 100);
  return cents === 0 ? 0 : cents;
}

function addSafeCents(total: number, delta: number): number {
  const next = total + delta;
  if (Number.isSafeInteger(next)) {
    return next === 0 ? 0 : next;
  }
  return next > 0 ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER;
}

function normalizeSnapshotUpdatedAt(raw: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Compare the deduplicated sum of Pluggy `BANK` accounts against today's
 * Prumo ledger balance in integer cents.
 *
 * Returns `null` when there are no valid non-duplicate `BANK` accounts or
 * when `ledgerTodayBalance` is not a finite safe number.
 */
export function computePluggyLedgerDrift(
  accounts: readonly PluggyAccountSummary[],
  ledgerTodayBalance: number,
  snapshotUpdatedAt: string | null,
  duplicateItemIds?: readonly string[],
): PluggyLedgerDrift | null {
  if (!isSafeAmount(ledgerTodayBalance)) {
    return null;
  }

  const dupSet = new Set<string>();
  if (Array.isArray(duplicateItemIds)) {
    for (const id of duplicateItemIds) {
      if (typeof id !== 'string') continue;
      const normalized = id.trim().toLowerCase();
      if (normalized) dupSet.add(normalized);
    }
  }

  let bankTotalCents = 0;
  let accountCount = 0;

  for (const acc of accounts) {
    if (!acc || acc.type !== 'BANK') continue;
    if (typeof acc.itemId === 'string') {
      const normalizedItemId = acc.itemId.trim().toLowerCase();
      if (normalizedItemId && dupSet.has(normalizedItemId)) {
        continue;
      }
    }
    if (!isSafeAmount(acc.balance)) continue;

    bankTotalCents = addSafeCents(bankTotalCents, toCents(acc.balance));
    accountCount += 1;
  }

  if (accountCount === 0) {
    return null;
  }

  const ledgerTodayCents = toCents(ledgerTodayBalance);
  const rawDriftCents = addSafeCents(bankTotalCents, -ledgerTodayCents);
  const driftCents = rawDriftCents === 0 ? 0 : rawDriftCents;

  return {
    bankTotalCents: bankTotalCents === 0 ? 0 : bankTotalCents,
    ledgerTodayCents,
    driftCents,
    accountCount,
    snapshotUpdatedAt: normalizeSnapshotUpdatedAt(snapshotUpdatedAt),
    isAligned: Math.abs(driftCents) <= ALIGNED_THRESHOLD_CENTS,
  };
}
