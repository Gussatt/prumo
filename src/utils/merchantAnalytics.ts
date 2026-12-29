import { endOfMonth, getDaysInMonth, startOfMonth, subMonths } from 'date-fns';
import type { Tag, Transaction } from '../db/db';
import { stripSplitNote } from './billSplit';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { stripInstallmentSuffix } from './installments';
import { expandRecurringTransactions } from './recurrence';
import { normalizeSubscriptionDescription } from './subscriptionDetector';

export type MerchantTrendDirection = 'up' | 'down' | 'flat' | 'new' | 'none';

export type MerchantOutflowType = 'expense' | 'daily' | 'credit';

export interface MerchantTransactionEntry {
  id: string;
  sourceId: string;
  description: string;
  dateKey: string;
  amount: number;
  type: MerchantOutflowType;
  tagId: string | null;
}

export interface MerchantRankItem {
  merchantKey: string;
  displayLabel: string;
  totalAmount: number;
  visitCount: number;
  avgTicket: number;
  sharePercent: number;
  dominantType: MerchantOutflowType;
  prevWindowAmount: number;
  momDeltaAmount: number;
  momDeltaPercent: number | null;
  direction: MerchantTrendDirection;
  latestDateKey: string;
  transactions: MerchantTransactionEntry[];
}

export interface TopMerchantsSummary {
  monthKey: string;
  isPaceAdjusted: boolean;
  cutoffDay: number;
  totalTrackedSpend: number;
  merchantCount: number;
  items: MerchantRankItem[];
  hasActivity: boolean;
}

export interface TopMerchantsInput {
  transactions: Transaction[];
  tags?: Tag[];
  monthDate: Date | string;
  today?: Date | string;
  limit?: number;
}

const DEFAULT_LIMIT = 10;
const MIN_LIMIT = 1;
const MAX_LIMIT = 50;
const MAX_TRANSACTIONS_PER_MERCHANT = 50;
const FORBIDDEN_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

interface LabelStat {
  count: number;
  latestDateKey: string;
}

interface InternalTransactionRecord {
  id: string;
  sourceId: string;
  description: string;
  dateKey: string;
  amountCents: number;
  type: MerchantOutflowType;
  tagId: string | null;
}

interface MerchantBucket {
  merchantKey: string;
  totalCents: number;
  approxCents: number;
  currWindowCents: number;
  visitCount: number;
  latestDateKey: string;
  typeCents: Map<MerchantOutflowType, number>;
  typeCounts: Map<MerchantOutflowType, number>;
  labelStats: Map<string, LabelStat>;
  transactions: InternalTransactionRecord[];
}

function isOutflowType(type: Transaction['type']): type is MerchantOutflowType {
  return type === 'expense' || type === 'daily' || type === 'credit';
}

function toPositiveCents(value: unknown): number {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return 0;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  const cents = Math.round(num * 100);
  if (!Number.isFinite(cents) || !Number.isSafeInteger(cents) || cents <= 0) {
    return 0;
  }
  return cents;
}

function addSafeCents(acc: number, delta: number): number {
  if (!Number.isSafeInteger(delta) || delta < 0) return acc;
  const next = acc + delta;
  if (Number.isSafeInteger(next)) return next;
  return Number.MAX_SAFE_INTEGER;
}

function centsToCurrency(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return cents / 100;
}

function roundDecimal(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(digits));
  return rounded === 0 ? 0 : rounded;
}

function getDayOfMonthFromKey(dateKey: string): number {
  const day = Number(dateKey.slice(8, 10));
  return Number.isInteger(day) && day >= 1 && day <= 31 ? day : 0;
}

function clampLimit(rawLimit: number | undefined): number {
  if (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit)) {
    return DEFAULT_LIMIT;
  }
  return Math.min(MAX_LIMIT, Math.max(MIN_LIMIT, Math.trunc(rawLimit)));
}

function extractMerchantIdentity(
  description: string,
): { merchantKey: string; cleanedLabel: string } | null {
  const withoutSplit = stripSplitNote(description || '');
  const cleanedLabel = stripInstallmentSuffix(withoutSplit).trim();
  if (!cleanedLabel) return null;

  const rawLower = cleanedLabel.toLowerCase();
  if (FORBIDDEN_PROTOTYPE_KEYS.has(rawLower)) return null;

  const merchantKey = normalizeSubscriptionDescription(withoutSplit);
  if (!merchantKey || FORBIDDEN_PROTOTYPE_KEYS.has(merchantKey)) return null;

  return { merchantKey, cleanedLabel };
}

function pickDisplayLabel(labelStats: Map<string, LabelStat>, fallbackKey: string): string {
  let bestLabel = fallbackKey;
  let bestCount = -1;
  let bestDateKey = '';

  for (const [label, stat] of labelStats.entries()) {
    if (
      stat.count > bestCount ||
      (stat.count === bestCount &&
        (stat.latestDateKey > bestDateKey ||
          (stat.latestDateKey === bestDateKey && label < bestLabel)))
    ) {
      bestLabel = label;
      bestCount = stat.count;
      bestDateKey = stat.latestDateKey;
    }
  }

  return bestLabel;
}

function pickDominantType(
  typeCents: Map<MerchantOutflowType, number>,
  typeCounts: Map<MerchantOutflowType, number>,
): MerchantOutflowType {
  const order: MerchantOutflowType[] = ['daily', 'credit', 'expense'];
  let bestType: MerchantOutflowType = 'daily';
  let bestCents = -1;
  let bestCount = -1;

  for (const candidate of order) {
    const cents = typeCents.get(candidate) ?? 0;
    const count = typeCounts.get(candidate) ?? 0;
    if (cents > bestCents || (cents === bestCents && count > bestCount)) {
      bestType = candidate;
      bestCents = cents;
      bestCount = count;
    }
  }

  return bestType;
}

/**
 * Pure integer-cent computation engine for Top Merchants Spending Insights.
 * Ranks active monthly outflows (expense | daily | credit) by merchant cluster in their
 * purchase month, with pace-adjusted Month-over-Month deltas and timezone-safe date keys.
 */
export function computeTopMerchants(input: TopMerchantsInput): TopMerchantsSummary {
  const rawToday = toLocalNoonDate(input.today ?? new Date());
  const safeToday = Number.isNaN(rawToday.getTime()) ? toLocalNoonDate(new Date()) : rawToday;

  const rawMonth = toLocalNoonDate(input.monthDate);
  const safeMonth = Number.isNaN(rawMonth.getTime()) ? safeToday : rawMonth;

  const monthStart = parseDateKey(toDateKey(toLocalNoonDate(startOfMonth(safeMonth))));
  const monthStartKey = toDateKey(monthStart);
  const monthKey = monthStartKey.slice(0, 7);
  const monthEnd = toLocalNoonDate(endOfMonth(monthStart));
  const daysInMonth = getDaysInMonth(monthStart);

  const prevMonthStart = parseDateKey(
    toDateKey(toLocalNoonDate(startOfMonth(subMonths(monthStart, 1)))),
  );
  const prevMonthEnd = toLocalNoonDate(endOfMonth(prevMonthStart));
  const prevDaysInMonth = getDaysInMonth(prevMonthStart);

  const monthOrd = monthStart.getFullYear() * 12 + monthStart.getMonth();
  const todayOrd = safeToday.getFullYear() * 12 + safeToday.getMonth();
  const isPastMonth = monthOrd < todayOrd;
  const isFutureMonth = monthOrd > todayOrd;
  const isCurrentMonth = monthOrd === todayOrd;

  const elapsedDay = isFutureMonth
    ? 0
    : isPastMonth
      ? daysInMonth
      : Math.min(daysInMonth, Math.max(1, safeToday.getDate()));
  const isPaceAdjusted = isCurrentMonth;
  const cutoffDay = isFutureMonth ? 0 : elapsedDay;
  const prevCutoffDay = isFutureMonth
    ? 0
    : isPaceAdjusted
      ? Math.min(elapsedDay, prevDaysInMonth)
      : prevDaysInMonth;

  const limit = clampLimit(input.limit);

  const hasTagsFilter = Array.isArray(input.tags);
  const tagMap = new Map<string, Tag>();
  if (hasTagsFilter) {
    for (const tag of input.tags!) {
      if (tag != null && !tag.deletedAt && typeof tag.id === 'string') {
        tagMap.set(tag.id, tag);
      }
    }
  }

  const activeTransactions = Array.isArray(input.transactions)
    ? input.transactions.filter((tx): tx is Transaction => {
        if (tx == null || typeof tx !== 'object') return false;
        if (tx.deletedAt) return false;
        if (!isOutflowType(tx.type)) return false;
        if (toPositiveCents(tx.amount) <= 0) return false;
        if (hasTagsFilter && tx.tagId) {
          const tag = tagMap.get(tx.tagId);
          if (tag && !tag.calcCustoVida) return false;
        }
        return true;
      })
    : [];

  if (activeTransactions.length === 0) {
    return {
      monthKey,
      isPaceAdjusted,
      cutoffDay,
      totalTrackedSpend: 0,
      merchantCount: 0,
      items: [],
      hasActivity: false,
    };
  }

  const currentExpanded = expandRecurringTransactions(activeTransactions, monthStart, monthEnd);
  const prevExpanded = isFutureMonth
    ? []
    : expandRecurringTransactions(activeTransactions, prevMonthStart, prevMonthEnd);

  const buckets = new Map<string, MerchantBucket>();
  let totalTrackedSpendCents = 0;
  let totalTrackedSpendApproxCents = 0;
  let totalTrackedSpendOverflowed = false;

  for (const tx of currentExpanded) {
    const dateKey = getDateKey(tx.date);
    if (!dateKey || dateKey.slice(0, 7) !== monthKey) continue;

    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;

    const rawDescription = typeof tx.description === 'string' ? tx.description : '';
    const identity = extractMerchantIdentity(rawDescription);
    if (!identity) continue;

    const { merchantKey, cleanedLabel } = identity;
    const type = tx.type as MerchantOutflowType;
    const day = getDayOfMonthFromKey(dateKey);
    const inCurrentWindow = !isFutureMonth && day > 0 && day <= cutoffDay;

    let bucket = buckets.get(merchantKey);
    if (!bucket) {
      bucket = {
        merchantKey,
        totalCents: 0,
        approxCents: 0,
        currWindowCents: 0,
        visitCount: 0,
        latestDateKey: dateKey,
        typeCents: new Map<MerchantOutflowType, number>(),
        typeCounts: new Map<MerchantOutflowType, number>(),
        labelStats: new Map<string, LabelStat>(),
        transactions: [],
      };
      buckets.set(merchantKey, bucket);
    }

    bucket.totalCents = addSafeCents(bucket.totalCents, cents);
    bucket.approxCents += cents;
    if (inCurrentWindow) {
      bucket.currWindowCents = addSafeCents(bucket.currWindowCents, cents);
    }
    bucket.visitCount += 1;
    if (dateKey > bucket.latestDateKey) {
      bucket.latestDateKey = dateKey;
    }

    bucket.typeCents.set(type, addSafeCents(bucket.typeCents.get(type) ?? 0, cents));
    bucket.typeCounts.set(type, (bucket.typeCounts.get(type) ?? 0) + 1);

    const existingLabel = bucket.labelStats.get(cleanedLabel);
    if (existingLabel) {
      existingLabel.count += 1;
      if (dateKey > existingLabel.latestDateKey) {
        existingLabel.latestDateKey = dateKey;
      }
    } else {
      bucket.labelStats.set(cleanedLabel, { count: 1, latestDateKey: dateKey });
    }

    const rawSourceId =
      typeof tx.sourceId === 'string' && tx.sourceId.trim() ? tx.sourceId.trim() : '';
    const rawId = typeof tx.id === 'string' && tx.id.trim() ? tx.id.trim() : '';

    bucket.transactions.push({
      id: rawId || rawSourceId,
      sourceId: rawSourceId || rawId,
      description: rawDescription.trim(),
      dateKey,
      amountCents: cents,
      type,
      tagId: typeof tx.tagId === 'string' && tx.tagId ? tx.tagId : null,
    });

    const nextTotal = totalTrackedSpendCents + cents;
    if (Number.isSafeInteger(nextTotal)) {
      totalTrackedSpendCents = nextTotal;
    } else {
      totalTrackedSpendOverflowed = true;
      totalTrackedSpendCents = Number.MAX_SAFE_INTEGER;
    }
    totalTrackedSpendApproxCents += cents;
  }

  if (buckets.size === 0 || totalTrackedSpendCents <= 0) {
    return {
      monthKey,
      isPaceAdjusted,
      cutoffDay,
      totalTrackedSpend: 0,
      merchantCount: 0,
      items: [],
      hasActivity: false,
    };
  }

  const prevWindowCentsByKey = new Map<string, number>();
  if (!isFutureMonth) {
    const prevMonthKey = toDateKey(prevMonthStart).slice(0, 7);
    for (const tx of prevExpanded) {
      const dateKey = getDateKey(tx.date);
      if (!dateKey || dateKey.slice(0, 7) !== prevMonthKey) continue;

      const day = getDayOfMonthFromKey(dateKey);
      if (day <= 0 || day > prevCutoffDay) continue;

      const cents = toPositiveCents(tx.amount);
      if (cents <= 0) continue;

      const rawDescription = typeof tx.description === 'string' ? tx.description : '';
      const identity = extractMerchantIdentity(rawDescription);
      if (!identity) continue;

      prevWindowCentsByKey.set(
        identity.merchantKey,
        addSafeCents(prevWindowCentsByKey.get(identity.merchantKey) ?? 0, cents),
      );
    }
  }

  const rankedItems: (MerchantRankItem & { _totalCents: number; _approxCents: number })[] = [];
  const shareDenom = totalTrackedSpendOverflowed
    ? totalTrackedSpendApproxCents
    : totalTrackedSpendCents;

  for (const bucket of buckets.values()) {
    const displayLabel = pickDisplayLabel(bucket.labelStats, bucket.merchantKey);
    const dominantType = pickDominantType(bucket.typeCents, bucket.typeCounts);
    const avgCents = bucket.visitCount > 0 ? Math.round(bucket.totalCents / bucket.visitCount) : 0;
    const shareNumerator = totalTrackedSpendOverflowed ? bucket.approxCents : bucket.totalCents;
    const sharePercent =
      shareDenom > 0
        ? roundDecimal(Math.min(100, Math.max(0, (shareNumerator / shareDenom) * 100)), 1)
        : 0;

    let prevWindowAmount = 0;
    let momDeltaAmount = 0;
    let momDeltaPercent: number | null = null;
    let direction: MerchantTrendDirection = 'none';

    if (!isFutureMonth) {
      const prevCents = prevWindowCentsByKey.get(bucket.merchantKey) ?? 0;
      const currCents = bucket.currWindowCents;
      const deltaCents = currCents - prevCents;

      prevWindowAmount = centsToCurrency(prevCents);
      momDeltaAmount = centsToCurrency(deltaCents);

      if (prevCents === 0 && currCents === 0) {
        momDeltaPercent = null;
        direction = 'none';
      } else if (prevCents === 0 && currCents > 0) {
        momDeltaPercent = null;
        direction = 'new';
      } else {
        momDeltaPercent = roundDecimal((deltaCents / prevCents) * 100, 1);
        direction =
          Math.abs(momDeltaPercent) < 1 ? 'flat' : deltaCents > 0 ? 'up' : 'down';
      }
    }

    const sortedTxs = [...bucket.transactions]
      .sort((a, b) => {
        if (a.dateKey !== b.dateKey) return b.dateKey > a.dateKey ? 1 : -1;
        if (a.amountCents !== b.amountCents) return b.amountCents - a.amountCents;
        if (a.id !== b.id) return a.id < b.id ? -1 : 1;
        return 0;
      })
      .slice(0, MAX_TRANSACTIONS_PER_MERCHANT)
      .map<MerchantTransactionEntry>((entry) => ({
        id: entry.id,
        sourceId: entry.sourceId,
        description: entry.description,
        dateKey: entry.dateKey,
        amount: centsToCurrency(entry.amountCents),
        type: entry.type,
        tagId: entry.tagId,
      }));

    rankedItems.push({
      merchantKey: bucket.merchantKey,
      displayLabel,
      totalAmount: centsToCurrency(bucket.totalCents),
      visitCount: bucket.visitCount,
      avgTicket: centsToCurrency(avgCents),
      sharePercent,
      dominantType,
      prevWindowAmount,
      momDeltaAmount,
      momDeltaPercent,
      direction,
      latestDateKey: bucket.latestDateKey,
      transactions: sortedTxs,
      _totalCents: bucket.totalCents,
      _approxCents: bucket.approxCents,
    });
  }

  rankedItems.sort((a, b) => {
    if (b._totalCents !== a._totalCents) return b._totalCents - a._totalCents;
    if (b._approxCents !== a._approxCents) return b._approxCents - a._approxCents;
    if (b.visitCount !== a.visitCount) return b.visitCount - a.visitCount;
    if (b.latestDateKey !== a.latestDateKey) return b.latestDateKey > a.latestDateKey ? 1 : -1;
    if (a.displayLabel !== b.displayLabel) return a.displayLabel < b.displayLabel ? -1 : 1;
    if (a.merchantKey !== b.merchantKey) return a.merchantKey < b.merchantKey ? -1 : 1;
    return 0;
  });

  const merchantCount = rankedItems.length;
  const items: MerchantRankItem[] = rankedItems
    .slice(0, limit)
    .map(({ _totalCents: _unused, _approxCents: _unusedApprox, ...item }) => item);

  return {
    monthKey,
    isPaceAdjusted,
    cutoffDay,
    totalTrackedSpend: centsToCurrency(totalTrackedSpendCents),
    merchantCount,
    items,
    hasActivity: merchantCount > 0 && totalTrackedSpendCents > 0,
  };
}
