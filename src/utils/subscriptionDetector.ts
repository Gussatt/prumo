import { addYears, subMonths } from 'date-fns';
import type { Transaction } from '../db/db';
import { getDateKey, parseDateKey, toDateKey } from './dateKey';
import { stripInstallmentSuffix } from './installments';
import { expandRecurringTransactions } from './recurrence';

export type OutflowSubscriptionType = 'expense' | 'daily' | 'credit';

export interface DetectSubscriptionsOptions {
  todayYmd?: string;
  lookbackMonths?: number;
  minDistinctMonths?: number;
  amountToleranceRatio?: number;
}

export interface SubscriptionPreviousState {
  isRecurring: boolean;
  recurringFrequency: Transaction['recurringFrequency'] | null;
  recurringIndefinite: boolean | null;
  recurringCount: number | null;
}

export interface DetectedSubscriptionCandidate {
  key: string;
  label: string;
  type: OutflowSubscriptionType;
  tagId: string | null;
  cardId: string | null;
  monthlyAmount: number;
  annualizedAmount: number;
  averageAmount: number;
  monthKeys: string[];
  occurrenceCount: number;
  latestTxId: string;
  latestDateKey: string;
  previousState: SubscriptionPreviousState;
}

export interface SubscriptionAuditSummary {
  candidates: DetectedSubscriptionCandidate[];
  totalMonthly: number;
  totalAnnualized: number;
}

interface NormalizedCandidateEntry {
  tx: Transaction & { type: OutflowSubscriptionType };
  dateKey: string;
  monthKey: string;
  cents: number;
  orderIndex: number;
}

function isOutflowType(type: Transaction['type']): type is OutflowSubscriptionType {
  return type === 'expense' || type === 'daily' || type === 'credit';
}

/**
 * Normalize a transaction description into a stable merchant key:
 * - Strip trailing installment suffix `(i/N)` via `stripInstallmentSuffix`
 * - Strip diacritics / accents
 * - Lowercase
 * - Replace punctuation/symbols with spaces and collapse whitespace
 */
export function normalizeSubscriptionDescription(description: string): string {
  const withoutInstallment = stripInstallmentSuffix(description || '');
  return withoutInstallment
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveTodayDate(todayYmd?: string): Date {
  if (todayYmd) {
    const parsed = parseDateKey(todayYmd);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return parseDateKey(toDateKey(new Date()));
}

/**
 * Detect unflagged monthly subscriptions from historical outflow transactions.
 * Always promotes the latest transaction in each detected group (`latestTxId`)
 * to prevent double-counting past months when converted to monthly recurring.
 */
export function detectUnflaggedSubscriptions(
  transactions: Transaction[],
  options?: DetectSubscriptionsOptions,
): SubscriptionAuditSummary {
  if (!transactions || transactions.length === 0) {
    return { candidates: [], totalMonthly: 0, totalAnnualized: 0 };
  }

  const todayDate = resolveTodayDate(options?.todayYmd);
  const todayKey = toDateKey(todayDate);

  const rawLookback = options?.lookbackMonths;
  const lookbackMonths =
    typeof rawLookback === 'number' && Number.isFinite(rawLookback)
      ? Math.min(12, Math.max(3, Math.floor(rawLookback)))
      : 6;

  const rawMinMonths = options?.minDistinctMonths;
  const minDistinctMonths =
    typeof rawMinMonths === 'number' && Number.isFinite(rawMinMonths)
      ? Math.max(2, Math.floor(rawMinMonths))
      : 3;

  const rawToleranceRatio = options?.amountToleranceRatio;
  const amountToleranceRatio =
    typeof rawToleranceRatio === 'number' &&
    Number.isFinite(rawToleranceRatio) &&
    rawToleranceRatio >= 0
      ? rawToleranceRatio
      : 0.05;

  const windowStartDate = subMonths(todayDate, lookbackMonths);
  const windowStartKey = toDateKey(windowStartDate);
  const futureCheckEnd = addYears(todayDate, 1);

  const activeRecurringKeys = new Set<string>();
  const grouped = new Map<string, NormalizedCandidateEntry[]>();

  for (let i = 0; i < transactions.length; i++) {
    const tx = transactions[i];
    if (!tx) continue;
    if (tx.deletedAt) continue;
    if (typeof tx.id !== 'string' || !tx.id) continue;
    if (tx.id.startsWith('virtual-')) continue;
    if (tx.id.includes('__occ_')) continue;
    if ((tx as { isOccurrence?: boolean }).isOccurrence) continue;
    if (tx.installmentGroupId) continue;
    if (!isOutflowType(tx.type)) continue;

    const amountNum = Number(tx.amount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) continue;
    const cents = Math.round(amountNum * 100);
    if (cents <= 0) continue;

    const normalizedKey = normalizeSubscriptionDescription(tx.description || '');
    if (!normalizedKey) continue;

    if (tx.isRecurring === true) {
      if (tx.recurringFrequency) {
        if (tx.recurringIndefinite !== false) {
          activeRecurringKeys.add(normalizedKey);
        } else if (
          expandRecurringTransactions([tx], windowStartDate, futureCheckEnd).length > 0
        ) {
          activeRecurringKeys.add(normalizedKey);
        }
      }
      continue;
    }

    const dateKey = getDateKey(tx.date);
    if (!dateKey || dateKey < windowStartKey || dateKey > todayKey) continue;

    const monthKey = dateKey.slice(0, 7);
    const entry: NormalizedCandidateEntry = {
      tx: tx as Transaction & { type: OutflowSubscriptionType },
      dateKey,
      monthKey,
      cents,
      orderIndex: i,
    };

    const existing = grouped.get(normalizedKey);
    if (existing) {
      existing.push(entry);
    } else {
      grouped.set(normalizedKey, [entry]);
    }
  }

  const candidates: DetectedSubscriptionCandidate[] = [];

  for (const [key, entries] of grouped.entries()) {
    if (activeRecurringKeys.has(key)) continue;

    const monthCounts = new Map<string, number>();
    let totalCents = 0;

    for (const item of entries) {
      totalCents += item.cents;
      monthCounts.set(item.monthKey, (monthCounts.get(item.monthKey) ?? 0) + 1);
    }

    const distinctMonths = monthCounts.size;
    if (distinctMonths < minDistinctMonths) continue;

    // Reject high-frequency daily spends (> 1.5 occurrences/month exact integer check)
    if (entries.length * 2 > distinctMonths * 3) continue;

    let exceedsMonthlyMax = false;
    for (const count of monthCounts.values()) {
      if (count > 2) {
        exceedsMonthlyMax = true;
        break;
      }
    }
    if (exceedsMonthlyMax) continue;

    const avgCents = Math.round(totalCents / entries.length);
    const toleranceCents =
      amountToleranceRatio === 0
        ? 0
        : Math.max(100, Math.round(avgCents * amountToleranceRatio));

    let withinTolerance = true;
    for (const item of entries) {
      if (Math.abs(item.cents - avgCents) > toleranceCents) {
        withinTolerance = false;
        break;
      }
    }
    if (!withinTolerance) continue;

    // Sort chronologically ascending so the last element is always the latest transaction
    const sorted = [...entries].sort((a, b) => {
      if (a.dateKey !== b.dateKey) return a.dateKey < b.dateKey ? -1 : 1;
      const ua = a.tx.updatedAt ?? '';
      const ub = b.tx.updatedAt ?? '';
      if (ua !== ub) return ua < ub ? -1 : 1;
      if (a.tx.id !== b.tx.id) return a.tx.id < b.tx.id ? -1 : 1;
      return a.orderIndex - b.orderIndex;
    });

    const latest = sorted[sorted.length - 1];
    const monthlyCents = latest.cents;
    const rawLabel = stripInstallmentSuffix(latest.tx.description || '').trim();
    const label = rawLabel || (latest.tx.description || '').trim();

    candidates.push({
      key,
      label,
      type: latest.tx.type,
      tagId: latest.tx.tagId ? latest.tx.tagId : null,
      cardId: latest.tx.cardId ?? null,
      monthlyAmount: monthlyCents / 100,
      annualizedAmount: Math.round(monthlyCents * 12) / 100,
      averageAmount: avgCents / 100,
      monthKeys: Array.from(monthCounts.keys()).sort(),
      occurrenceCount: entries.length,
      latestTxId: latest.tx.id,
      latestDateKey: latest.dateKey,
      previousState: {
        isRecurring: Boolean(latest.tx.isRecurring),
        recurringFrequency: latest.tx.recurringFrequency ?? null,
        recurringIndefinite:
          typeof latest.tx.recurringIndefinite === 'boolean'
            ? latest.tx.recurringIndefinite
            : null,
        recurringCount:
          typeof latest.tx.recurringCount === 'number' ? latest.tx.recurringCount : null,
      },
    });
  }

  candidates.sort((a, b) => {
    if (b.monthlyAmount !== a.monthlyAmount) return b.monthlyAmount - a.monthlyAmount;
    if (b.occurrenceCount !== a.occurrenceCount) return b.occurrenceCount - a.occurrenceCount;
    if (b.latestDateKey !== a.latestDateKey) return b.latestDateKey < a.latestDateKey ? -1 : 1;
    return a.label.localeCompare(b.label);
  });

  const totalMonthlyCents = candidates.reduce(
    (sum, item) => sum + Math.round(item.monthlyAmount * 100),
    0,
  );

  return {
    candidates,
    totalMonthly: totalMonthlyCents / 100,
    totalAnnualized: Math.round(totalMonthlyCents * 12) / 100,
  };
}
