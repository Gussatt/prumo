import {
  eachDayOfInterval,
  endOfMonth,
  getDaysInMonth,
  isAfter,
  startOfDay,
  startOfMonth,
  subMonths,
} from 'date-fns';
import type { Tag, Transaction } from '../db/db';
import { getDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { expandRecurringTransactions, type ExpandedTransaction } from './recurrence';

export type MonthPeriod = 'past' | 'current' | 'future';

export type BurnRateStatus =
  | 'on_track'
  | 'caution'
  | 'over_budget'
  | 'no_target'
  | 'no_activity'
  | 'future';

export type SpendingTrendDirection = 'up' | 'down' | 'flat' | 'new' | 'none';

export interface SpendingInsightsInput {
  transactions: Transaction[];
  tags: Tag[];
  monthDate: Date;
  dailyAllowance: number;
  today?: Date;
  topTagsLimit?: number;
}

export interface BurnRateForecast {
  status: BurnRateStatus;
  dailyAllowance: number;
  monthlyDailyTarget: number;
  realizedDailyTotal: number;
  scheduledFutureDailyTotal: number;
  dailyBurnRate: number;
  projectedMonthlyDaily: number;
  projectedVariance: number | null;
  paceRatio: number | null;
  safeDailySpend: number | null;
  budgetExhausted: boolean;
  projectedTotalSpend: number;
}

export interface MonthOverMonthComparison {
  available: boolean;
  isPaceAdjusted: boolean;
  cutoffDay: number;
  previousMonthDate: Date;
  currentAmount: number;
  previousAmount: number;
  deltaAmount: number;
  deltaPercent: number | null;
  direction: SpendingTrendDirection;
}

export interface SpendingMixSlice {
  amount: number;
  sharePercent: number;
}

export interface SpendingMix {
  fixed: SpendingMixSlice;
  variable: SpendingMixSlice;
  card: SpendingMixSlice;
  total: number;
}

export interface TagSpendingBucket {
  tagId: string | null;
  tagName: string | null;
  tagColor: string | null;
  isUntagged: boolean;
  amount: number;
  sharePercent: number;
  transactionCount: number;
  previousWindowAmount: number;
  windowDeltaAmount: number;
}

export interface LargestOutflow {
  sourceId: string;
  description: string;
  amount: number;
  type: 'expense' | 'daily' | 'credit';
  dateKey: string;
  tagId: string | null;
  tagName: string | null;
}

export interface MonthlySpendingInsights {
  period: MonthPeriod;
  daysInMonth: number;
  elapsedDays: number;
  remainingDays: number;
  remainingUnloggedDays: number;
  hasSpendingActivity: boolean;
  burnRate: BurnRateForecast;
  monthComparison: MonthOverMonthComparison;
  spendingMix: SpendingMix;
  tagBreakdown: TagSpendingBucket[];
  topTags: TagSpendingBucket[];
  otherTagsTotal: number;
  otherTagsCount: number;
  largestOutflow: LargestOutflow | null;
}

type SpendingMetricKey = 'calcCustoVida' | 'calcDiarioMedio';
type SpendingTxType = 'expense' | 'daily' | 'credit';

const UNTAGGED_BUCKET_KEY = '__untagged__';
const DEFAULT_TOP_TAGS_LIMIT = 4;
const CAUTION_MAX_PACE_RATIO = 1.15;

function toPositiveCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100);
}

function toCurrency(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function roundDecimal(value: number, digits: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Number(value.toFixed(digits));
  return rounded === 0 ? 0 : rounded;
}

function isSpendingType(type: Transaction['type']): type is SpendingTxType {
  return type === 'expense' || type === 'daily' || type === 'credit';
}

function filterByMetric(
  transactions: ExpandedTransaction[],
  tagMap: Map<string, Tag>,
  metric: SpendingMetricKey,
): ExpandedTransaction[] {
  return transactions.filter((tx) => {
    if (!tx.tagId) return true;
    const tag = tagMap.get(tx.tagId);
    if (!tag) return true;
    return Boolean(tag[metric]);
  });
}

function classifyPeriod(monthDate: Date, today: Date): MonthPeriod {
  const monthOrd = monthDate.getFullYear() * 12 + monthDate.getMonth();
  const todayOrd = today.getFullYear() * 12 + today.getMonth();
  if (monthOrd < todayOrd) return 'past';
  if (monthOrd > todayOrd) return 'future';
  return 'current';
}

function getDayOfMonthFromKey(dateKey: string): number {
  const day = Number(dateKey.slice(8, 10));
  return Number.isFinite(day) ? day : 0;
}

function countRemainingUnloggedDays(
  monthDays: Date[],
  todayStart: Date,
  loggedDateKeys: Set<string>,
): number {
  let count = 0;
  for (const day of monthDays) {
    if (isAfter(startOfDay(day), todayStart) && !loggedDateKeys.has(toDateKey(day))) {
      count += 1;
    }
  }
  return count;
}

interface InternalTagBucket {
  key: string;
  tagId: string | null;
  tagName: string | null;
  tagColor: string | null;
  isUntagged: boolean;
  amountCents: number;
  transactionCount: number;
}

/**
 * Pure computation engine for Monthly Spending Insights & Burn-Rate Forecast.
 * Uses integer-cent arithmetic and timezone-safe local date keys.
 */
export function computeMonthlySpendingInsights(
  input: SpendingInsightsInput,
): MonthlySpendingInsights {
  const rawToday = toLocalNoonDate(input.today ?? new Date());
  const safeToday = Number.isNaN(rawToday.getTime()) ? toLocalNoonDate(new Date()) : rawToday;

  const rawMonth = toLocalNoonDate(input.monthDate);
  const safeMonth = Number.isNaN(rawMonth.getTime()) ? safeToday : rawMonth;

  const monthStart = toLocalNoonDate(startOfMonth(safeMonth));
  const monthEnd = toLocalNoonDate(endOfMonth(safeMonth));
  const daysInMonth = getDaysInMonth(monthStart);

  const prevMonthStart = toLocalNoonDate(startOfMonth(subMonths(monthStart, 1)));
  const prevMonthEnd = toLocalNoonDate(endOfMonth(prevMonthStart));
  const prevDaysInMonth = getDaysInMonth(prevMonthStart);

  const period = classifyPeriod(monthStart, safeToday);
  const elapsedDays =
    period === 'past'
      ? daysInMonth
      : period === 'future'
        ? 0
        : Math.min(daysInMonth, Math.max(1, safeToday.getDate()));
  const remainingDays = daysInMonth - elapsedDays;

  const todayKey = toDateKey(safeToday);
  const todayStart = startOfDay(safeToday);
  const monthDays = eachDayOfInterval({ start: monthStart, end: monthEnd });

  const dailyAllowanceCents = toPositiveCents(input.dailyAllowance);
  const dailyAllowance = toCurrency(dailyAllowanceCents);
  const topTagsLimit =
    typeof input.topTagsLimit === 'number' &&
    Number.isFinite(input.topTagsLimit) &&
    input.topTagsLimit >= 0
      ? Math.floor(input.topTagsLimit)
      : DEFAULT_TOP_TAGS_LIMIT;

  const transactions = Array.isArray(input.transactions) ? input.transactions : [];
  const tags = Array.isArray(input.tags) ? input.tags : [];
  const tagMap = new Map<string, Tag>();
  for (const tag of tags) {
    if (tag && typeof tag.id === 'string') {
      tagMap.set(tag.id, tag);
    }
  }

  const currentExpanded = expandRecurringTransactions(transactions, monthStart, monthEnd);
  const prevExpanded =
    period === 'future'
      ? []
      : expandRecurringTransactions(transactions, prevMonthStart, prevMonthEnd);

  // --- 1. Daily Burn-Rate Forecast (calcDiarioMedio + type === 'daily') ---
  const dailyMetricTxs = filterByMetric(currentExpanded, tagMap, 'calcDiarioMedio').filter(
    (tx) => tx.type === 'daily' && toPositiveCents(tx.amount) > 0,
  );

  let realizedDailyCents = 0;
  let scheduledFutureDailyCents = 0;
  const daysWithRealDaily = new Set<string>();

  for (const tx of dailyMetricTxs) {
    const key = getDateKey(tx.date);
    if (!key) continue;
    const cents = toPositiveCents(tx.amount);
    daysWithRealDaily.add(key);
    if (key <= todayKey) {
      realizedDailyCents += cents;
    } else {
      scheduledFutureDailyCents += cents;
    }
  }

  const remainingUnloggedDays = countRemainingUnloggedDays(
    monthDays,
    todayStart,
    daysWithRealDaily,
  );

  const monthlyDailyTargetCents = dailyAllowanceCents * daysInMonth;
  const dailyBurnRateCents = elapsedDays > 0 ? Math.round(realizedDailyCents / elapsedDays) : 0;

  let projectedMonthlyDailyCents: number;
  if (period === 'past') {
    projectedMonthlyDailyCents = realizedDailyCents;
  } else if (period === 'future') {
    projectedMonthlyDailyCents =
      scheduledFutureDailyCents + dailyAllowanceCents * remainingUnloggedDays;
  } else {
    projectedMonthlyDailyCents =
      realizedDailyCents + scheduledFutureDailyCents + dailyBurnRateCents * remainingUnloggedDays;
  }

  const projectedVariance =
    dailyAllowanceCents > 0
      ? toCurrency(projectedMonthlyDailyCents - monthlyDailyTargetCents)
      : null;

  const paceRatio =
    dailyAllowanceCents > 0 && elapsedDays > 0
      ? roundDecimal(realizedDailyCents / elapsedDays / dailyAllowanceCents, 4)
      : null;

  const remainingBudgetCents =
    monthlyDailyTargetCents - realizedDailyCents - scheduledFutureDailyCents;
  const canComputeSafeDaily =
    period === 'current' && dailyAllowanceCents > 0 && remainingUnloggedDays > 0;
  const budgetExhausted = canComputeSafeDaily && remainingBudgetCents <= 0;
  const safeDailySpend = canComputeSafeDaily
    ? budgetExhausted
      ? 0
      : toCurrency(Math.floor(remainingBudgetCents / remainingUnloggedDays))
    : null;

  let burnStatus: BurnRateStatus;
  if (period === 'future') {
    burnStatus = 'future';
  } else if (dailyAllowanceCents <= 0) {
    burnStatus = 'no_target';
  } else if (budgetExhausted) {
    burnStatus = 'over_budget';
  } else if (realizedDailyCents === 0) {
    burnStatus = 'no_activity';
  } else if (paceRatio !== null && paceRatio > CAUTION_MAX_PACE_RATIO) {
    burnStatus = 'over_budget';
  } else if (paceRatio !== null && paceRatio > 1.0) {
    burnStatus = 'caution';
  } else {
    burnStatus = 'on_track';
  }

  // --- 2. Cost-of-Living Spending (calcCustoVida + expense | daily | credit) ---
  const costSpendingTxs = filterByMetric(currentExpanded, tagMap, 'calcCustoVida').filter(
    (tx) => isSpendingType(tx.type) && toPositiveCents(tx.amount) > 0,
  );
  const prevCostSpendingTxs = filterByMetric(prevExpanded, tagMap, 'calcCustoVida').filter(
    (tx) => isSpendingType(tx.type) && toPositiveCents(tx.amount) > 0,
  );

  let fixedCents = 0;
  let variableCents = 0;
  let cardCents = 0;
  let costRealizedDailyCents = 0;
  let costScheduledFutureDailyCents = 0;
  const costDaysWithRealDaily = new Set<string>();

  const isPaceAdjusted = period === 'current';
  const cutoffDay = period === 'future' ? 0 : isPaceAdjusted ? elapsedDays : daysInMonth;
  const prevCutoffDay =
    period === 'future'
      ? 0
      : isPaceAdjusted
        ? Math.min(elapsedDays, prevDaysInMonth)
        : prevDaysInMonth;

  let currentWindowCents = 0;
  let prevWindowCents = 0;
  const currentWindowTagCents = new Map<string, number>();
  const prevWindowTagCents = new Map<string, number>();
  const tagBucketMap = new Map<string, InternalTagBucket>();

  let largestCandidate: {
    amountCents: number;
    dateKey: string;
    sourceId: string;
    description: string;
    type: SpendingTxType;
    tagId: string | null;
    tagName: string | null;
  } | null = null;

  for (const tx of costSpendingTxs) {
    const cents = toPositiveCents(tx.amount);
    const key = getDateKey(tx.date);
    if (!key) continue;
    const type = tx.type as SpendingTxType;

    if (type === 'expense') {
      fixedCents += cents;
    } else if (type === 'daily') {
      variableCents += cents;
      costDaysWithRealDaily.add(key);
      if (key <= todayKey) {
        costRealizedDailyCents += cents;
      } else {
        costScheduledFutureDailyCents += cents;
      }
    } else {
      cardCents += cents;
    }

    const matchedTag = tx.tagId ? tagMap.get(tx.tagId) : undefined;
    const bucketKey = matchedTag ? matchedTag.id : UNTAGGED_BUCKET_KEY;

    let bucket = tagBucketMap.get(bucketKey);
    if (!bucket) {
      bucket = {
        key: bucketKey,
        tagId: matchedTag ? matchedTag.id : null,
        tagName: matchedTag ? matchedTag.name : null,
        tagColor: matchedTag ? matchedTag.color : null,
        isUntagged: !matchedTag,
        amountCents: 0,
        transactionCount: 0,
      };
      tagBucketMap.set(bucketKey, bucket);
    }
    bucket.amountCents += cents;
    bucket.transactionCount += 1;

    if (period !== 'future' && getDayOfMonthFromKey(key) <= cutoffDay) {
      currentWindowCents += cents;
      currentWindowTagCents.set(bucketKey, (currentWindowTagCents.get(bucketKey) ?? 0) + cents);
    }

    if (
      !largestCandidate ||
      cents > largestCandidate.amountCents ||
      (cents === largestCandidate.amountCents &&
        (key < largestCandidate.dateKey ||
          (key === largestCandidate.dateKey && tx.sourceId < largestCandidate.sourceId)))
    ) {
      largestCandidate = {
        amountCents: cents,
        dateKey: key,
        sourceId: tx.sourceId,
        description: tx.description,
        type,
        tagId: matchedTag ? matchedTag.id : null,
        tagName: matchedTag ? matchedTag.name : null,
      };
    }
  }

  for (const tx of prevCostSpendingTxs) {
    const cents = toPositiveCents(tx.amount);
    const key = getDateKey(tx.date);
    if (!key) continue;
    if (getDayOfMonthFromKey(key) <= prevCutoffDay) {
      prevWindowCents += cents;
      const matchedTag = tx.tagId ? tagMap.get(tx.tagId) : undefined;
      const bucketKey = matchedTag ? matchedTag.id : UNTAGGED_BUCKET_KEY;
      prevWindowTagCents.set(bucketKey, (prevWindowTagCents.get(bucketKey) ?? 0) + cents);
    }
  }

  const costRemainingUnloggedDays = countRemainingUnloggedDays(
    monthDays,
    todayStart,
    costDaysWithRealDaily,
  );
  const fixedAndCardCents = fixedCents + cardCents;

  let projectedTotalSpendCents: number;
  if (period === 'past') {
    projectedTotalSpendCents = fixedAndCardCents + costRealizedDailyCents;
  } else if (period === 'future') {
    projectedTotalSpendCents =
      fixedAndCardCents +
      costScheduledFutureDailyCents +
      dailyAllowanceCents * costRemainingUnloggedDays;
  } else {
    const costDailyBurnRateCents =
      elapsedDays > 0 ? Math.round(costRealizedDailyCents / elapsedDays) : 0;
    projectedTotalSpendCents =
      fixedAndCardCents +
      costRealizedDailyCents +
      costScheduledFutureDailyCents +
      costDailyBurnRateCents * costRemainingUnloggedDays;
  }

  // --- 3. Month-over-Month Comparison ---
  let monthComparison: MonthOverMonthComparison;
  if (period === 'future') {
    monthComparison = {
      available: false,
      isPaceAdjusted: false,
      cutoffDay: 0,
      previousMonthDate: prevMonthStart,
      currentAmount: 0,
      previousAmount: 0,
      deltaAmount: 0,
      deltaPercent: null,
      direction: 'none',
    };
  } else {
    const deltaCents = currentWindowCents - prevWindowCents;
    if (prevWindowCents === 0 && currentWindowCents === 0) {
      monthComparison = {
        available: false,
        isPaceAdjusted,
        cutoffDay,
        previousMonthDate: prevMonthStart,
        currentAmount: 0,
        previousAmount: 0,
        deltaAmount: 0,
        deltaPercent: null,
        direction: 'none',
      };
    } else if (prevWindowCents === 0) {
      monthComparison = {
        available: true,
        isPaceAdjusted,
        cutoffDay,
        previousMonthDate: prevMonthStart,
        currentAmount: toCurrency(currentWindowCents),
        previousAmount: 0,
        deltaAmount: toCurrency(deltaCents),
        deltaPercent: null,
        direction: 'new',
      };
    } else {
      const deltaPercent = roundDecimal((deltaCents / prevWindowCents) * 100, 1);
      const direction: SpendingTrendDirection =
        Math.abs(deltaPercent) < 1 ? 'flat' : deltaCents > 0 ? 'up' : 'down';
      monthComparison = {
        available: true,
        isPaceAdjusted,
        cutoffDay,
        previousMonthDate: prevMonthStart,
        currentAmount: toCurrency(currentWindowCents),
        previousAmount: toCurrency(prevWindowCents),
        deltaAmount: toCurrency(deltaCents),
        deltaPercent,
        direction,
      };
    }
  }

  // --- 4. Spending Mix ---
  const totalSpendingCents = fixedCents + variableCents + cardCents;
  const makeSlice = (cents: number): SpendingMixSlice => ({
    amount: toCurrency(cents),
    sharePercent: totalSpendingCents > 0 ? roundDecimal((cents / totalSpendingCents) * 100, 1) : 0,
  });

  const spendingMix: SpendingMix = {
    fixed: makeSlice(fixedCents),
    variable: makeSlice(variableCents),
    card: makeSlice(cardCents),
    total: toCurrency(totalSpendingCents),
  };

  // --- 5. Tag Spending Breakdown ---
  const sortedInternalBuckets = Array.from(tagBucketMap.values()).sort((a, b) => {
    if (b.amountCents !== a.amountCents) return b.amountCents - a.amountCents;
    if (b.transactionCount !== a.transactionCount) return b.transactionCount - a.transactionCount;
    if (a.isUntagged !== b.isUntagged) return a.isUntagged ? 1 : -1;
    const nameCmp = (a.tagName ?? '').toLowerCase().localeCompare((b.tagName ?? '').toLowerCase());
    if (nameCmp !== 0) return nameCmp;
    return (a.tagId ?? '').localeCompare(b.tagId ?? '');
  });

  const tagBreakdown: TagSpendingBucket[] = sortedInternalBuckets.map((bucket) => {
    const prevWinCents = period === 'future' ? 0 : (prevWindowTagCents.get(bucket.key) ?? 0);
    const currWinCents = period === 'future' ? 0 : (currentWindowTagCents.get(bucket.key) ?? 0);
    return {
      tagId: bucket.tagId,
      tagName: bucket.tagName,
      tagColor: bucket.tagColor,
      isUntagged: bucket.isUntagged,
      amount: toCurrency(bucket.amountCents),
      sharePercent:
        totalSpendingCents > 0
          ? roundDecimal((bucket.amountCents / totalSpendingCents) * 100, 1)
          : 0,
      transactionCount: bucket.transactionCount,
      previousWindowAmount: toCurrency(prevWinCents),
      windowDeltaAmount: period === 'future' ? 0 : toCurrency(currWinCents - prevWinCents),
    };
  });

  const topTags = tagBreakdown.slice(0, topTagsLimit);
  const remainingInternalBuckets = sortedInternalBuckets.slice(topTagsLimit);
  const otherTagsCount = remainingInternalBuckets.length;
  const otherTagsTotalCents = remainingInternalBuckets.reduce(
    (sum, bucket) => sum + bucket.amountCents,
    0,
  );

  const largestOutflow: LargestOutflow | null = largestCandidate
    ? {
        sourceId: largestCandidate.sourceId,
        description: largestCandidate.description,
        amount: toCurrency(largestCandidate.amountCents),
        type: largestCandidate.type,
        dateKey: largestCandidate.dateKey,
        tagId: largestCandidate.tagId,
        tagName: largestCandidate.tagName,
      }
    : null;

  return {
    period,
    daysInMonth,
    elapsedDays,
    remainingDays,
    remainingUnloggedDays,
    hasSpendingActivity: totalSpendingCents > 0,
    burnRate: {
      status: burnStatus,
      dailyAllowance,
      monthlyDailyTarget: toCurrency(monthlyDailyTargetCents),
      realizedDailyTotal: toCurrency(realizedDailyCents),
      scheduledFutureDailyTotal: toCurrency(scheduledFutureDailyCents),
      dailyBurnRate: toCurrency(dailyBurnRateCents),
      projectedMonthlyDaily: toCurrency(projectedMonthlyDailyCents),
      projectedVariance,
      paceRatio,
      safeDailySpend,
      budgetExhausted,
      projectedTotalSpend: toCurrency(projectedTotalSpendCents),
    },
    monthComparison,
    spendingMix,
    tagBreakdown,
    topTags,
    otherTagsTotal: toCurrency(otherTagsTotalCents),
    otherTagsCount,
    largestOutflow,
  };
}
