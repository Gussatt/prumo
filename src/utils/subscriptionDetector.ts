import { addYears, subMonths } from 'date-fns';
import type { Transaction } from '../db/db';
import { getDateKey, parseDateKey, toDateKey } from './dateKey';
import { stripInstallmentSuffix } from './installments';
import { expandRecurringTransactions } from './recurrence';

export const DISMISSED_SUBSCRIPTIONS_CONFIG_KEY = 'dismissed_subscriptions_v1';

const FORBIDDEN_DISMISSED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type OutflowSubscriptionType = 'expense' | 'daily' | 'credit';

export interface DetectSubscriptionsOptions {
  todayYmd?: string;
  lookbackMonths?: number;
  minDistinctMonths?: number;
  amountToleranceRatio?: number;
  dismissedKeys?: Iterable<string>;
}

export interface SubscriptionPreviousState {
  isRecurring: boolean;
  recurringFrequency: Transaction['recurringFrequency'] | null;
  recurringIndefinite: boolean | null;
  recurringCount: number | null;
}

export interface FutureManualDuplicate {
  id: string;
  dateKey: string;
  amount: number;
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
  futureManualDuplicates: FutureManualDuplicate[];
}

export interface SubscriptionAuditSummary {
  candidates: DetectedSubscriptionCandidate[];
  totalMonthly: number;
  totalAnnualized: number;
  dismissedCount: number;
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
 * Safely parse the persisted JSON array of dismissed subscription keys.
 * Returns normalized, deduplicated, sorted keys and drops empty or prototype-polluting values.
 */
export function parseDismissedSubscriptionsConfig(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const normalized = item.trim().toLowerCase();
      if (!normalized || FORBIDDEN_DISMISSED_KEYS.has(normalized)) continue;
      unique.add(normalized);
    }
    return Array.from(unique).sort();
  } catch {
    return [];
  }
}

/**
 * Serialize dismissed subscription keys into a canonical sorted JSON array string.
 */
export function serializeDismissedSubscriptionsConfig(keys: Iterable<string>): string {
  const unique = new Set<string>();
  for (const item of keys) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim().toLowerCase();
    if (!normalized || FORBIDDEN_DISMISSED_KEYS.has(normalized)) continue;
    unique.add(normalized);
  }
  return JSON.stringify(Array.from(unique).sort());
}

function isNoiseHashToken(token: string): boolean {
  if (/^\d{4,}$/.test(token)) return true;
  if (token.length < 6 || !/\d/.test(token)) return false;
  // Long embedded numeric run (e.g. `inv12345`, `tx9912`, `ref202601`)
  if (/\d{4,}/.test(token)) return true;
  // Hex-like hash containing both digits and a-f letters (e.g. `a1b2c3`, `ab12cd34`, `dead01`)
  if (/^[0-9a-f]+$/.test(token) && /[a-f]/.test(token)) return true;
  // Repeated letter<->digit alternation (e.g. `tx99ab12`, `q9w8e7`) while preserving brands like `1password`, `office365`, `c6bank`, `icloud2tb`
  const transitions = token.match(/[a-z]\d|\d[a-z]/g);
  return Boolean(transitions && transitions.length >= 3);
}

/**
 * Normalize a transaction description into a stable merchant key:
 * 1. Strip trailing installment suffix `(i/N)` via `stripInstallmentSuffix`
 * 2. Strip diacritics / accents and lowercase
 * 3. Repeatedly strip leading gateway prefixes (`pagseguro *`, `paypal *`, `pag *`, `mp *`, `pg *`, `pix *`, `pix `)
 * 4. Strip domain TLDs (`.com.br`, `.com`, `.net`, `.io`, `.app`) at non-alphanumeric boundaries
 * 5. Replace punctuation/symbols with spaces and collapse whitespace
 * 6. Strip long numeric tokens (>= 4 digits) and hash-like alphanumeric tokens (>= 6 chars with digits), keeping pre-hash tokens if all would be stripped
 * 7. Strip trailing ` br` only when at least 2 tokens exist
 */
export function normalizeSubscriptionDescription(description: string): string {
  const withoutInstallment = stripInstallmentSuffix(description || '');
  const lowered = withoutInstallment
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  let stripped = lowered.trimStart();
  while (true) {
    const next = stripped
      .replace(/^(?:pagseguro|paypal|pag|mp|pg|pix)\s*\*\s*/, '')
      .replace(/^pix\s+/, '');
    if (next === stripped) break;
    stripped = next.trimStart();
  }
  const afterPrefixes = stripped.trim() ? stripped : lowered;

  const withoutTlds = afterPrefixes.replace(
    /\.(?:com\.br|com|net|io|app)(?=$|[^a-z0-9])/g,
    '',
  );

  const collapsed = withoutTlds
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!collapsed) return '';

  const preHashTokens = collapsed.split(' ').filter(Boolean);
  if (preHashTokens.length === 0) return '';

  const postHashTokens = preHashTokens.filter((token) => !isNoiseHashToken(token));

  const tokens = postHashTokens.length > 0 ? postHashTokens : preHashTokens;
  let result = tokens.join(' ');
  if (tokens.length >= 2) {
    result = result.replace(/\s+br$/, '');
  }
  return result;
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
    return { candidates: [], totalMonthly: 0, totalAnnualized: 0, dismissedCount: 0 };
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

  const dismissedSet = new Set<string>();
  if (options?.dismissedKeys) {
    for (const rawKey of options.dismissedKeys) {
      if (typeof rawKey !== 'string') continue;
      const cleaned = rawKey.trim().toLowerCase();
      if (!cleaned || FORBIDDEN_DISMISSED_KEYS.has(cleaned)) continue;
      dismissedSet.add(cleaned);
    }
  }

  const windowStartDate = subMonths(todayDate, lookbackMonths);
  const windowStartKey = toDateKey(windowStartDate);
  const futureCheckEnd = addYears(todayDate, 1);

  const activeRecurringKeys = new Set<string>();
  const grouped = new Map<string, NormalizedCandidateEntry[]>();
  const futureGrouped = new Map<string, FutureManualDuplicate[]>();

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
    if (!Number.isSafeInteger(cents) || cents <= 0) continue;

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
    if (!dateKey) continue;

    if (dateKey > todayKey) {
      const futureDup: FutureManualDuplicate = {
        id: tx.id,
        dateKey,
        amount: cents / 100,
      };
      const existingFuture = futureGrouped.get(normalizedKey);
      if (existingFuture) {
        existingFuture.push(futureDup);
      } else {
        futureGrouped.set(normalizedKey, [futureDup]);
      }
      continue;
    }

    if (dateKey < windowStartKey) continue;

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
  let dismissedCount = 0;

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

    if (dismissedSet.has(key)) {
      dismissedCount += 1;
      continue;
    }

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

    const futureManualDuplicates = [...(futureGrouped.get(key) ?? [])].sort((a, b) => {
      if (a.dateKey !== b.dateKey) return a.dateKey < b.dateKey ? -1 : 1;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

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
      futureManualDuplicates,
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
    dismissedCount,
  };
}
