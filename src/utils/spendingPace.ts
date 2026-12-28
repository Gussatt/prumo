import { endOfMonth, getDaysInMonth, startOfMonth, subMonths } from 'date-fns';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { expandRecurringTransactions } from './recurrence';
import { computeNiceAxisScale } from './spendingCharts';

export type SpendingPaceStatus = 'under' | 'near' | 'over';

export interface SpendingPacePoint {
  day: number;
  currentCumulative: number | null;
  priorCumulative: number;
  avg3mCumulative: number;
}

export interface SpendingPaceInput {
  transactions: Transaction[];
  tags?: Tag[];
  creditCards?: CreditCard[];
  monthDate: Date | string;
  today?: Date | string;
}

export interface SpendingPaceResult {
  monthKey: string;
  priorMonthKey: string;
  daysInMonth: number;
  elapsedDay: number;
  isCurrentMonth: boolean;
  isPastMonth: boolean;
  isFutureMonth: boolean;
  hasActivity: boolean;
  status: SpendingPaceStatus;
  currentMtd: number;
  priorMtd: number;
  avg3mMtd: number;
  deltaAmount: number;
  deltaPercent: number | null;
  maxValue: number;
  axisMax: number;
  yAxisTicks: number[];
  series: SpendingPacePoint[];
}

type OutflowType = 'expense' | 'daily' | 'credit';

interface MonthAccumulator {
  monthKey: string;
  start: Date;
  end: Date;
  daysInMonth: number;
  dailyCents: number[];
  cumulativeCents: number[];
  totalCents: number;
}

function isOutflowType(type: Transaction['type']): type is OutflowType {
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
  if (!Number.isSafeInteger(delta)) return acc;
  const next = acc + delta;
  if (Number.isSafeInteger(next)) return next;
  return delta >= 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER;
}

function average3Cents(a: number, b: number, c: number): number {
  const sum = a + b + c;
  if (Number.isSafeInteger(sum)) {
    return Math.round(sum / 3);
  }
  const q = Math.floor(a / 3) + Math.floor(b / 3) + Math.floor(c / 3);
  const rem = (a % 3) + (b % 3) + (c % 3);
  const avg = q + Math.round(rem / 3);
  return Number.isSafeInteger(avg) ? Math.max(0, avg) : Number.MAX_SAFE_INTEGER;
}

function centsToAmount(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return cents / 100;
}

function createMonthAccumulator(baseDate: Date, monthOffset: number): MonthAccumulator {
  const shiftedStart = toLocalNoonDate(startOfMonth(subMonths(baseDate, monthOffset)));
  const startKey = toDateKey(shiftedStart);
  const start = parseDateKey(startKey);
  const end = toLocalNoonDate(endOfMonth(start));
  const daysInMonth = getDaysInMonth(start);

  return {
    monthKey: startKey.slice(0, 7),
    start,
    end,
    daysInMonth,
    dailyCents: new Array<number>(daysInMonth).fill(0),
    cumulativeCents: new Array<number>(daysInMonth).fill(0),
    totalCents: 0,
  };
}

/**
 * Pure domain calculator for Cumulative Monthly Spending Pace & Alerts.
 * Compares cumulative month-to-date outflow (expense | daily | credit) against
 * the prior month and 3-month rolling average, with month-length clamping and
 * credit card billing cycle shifting before recurrence expansion.
 */
export function computeSpendingPace(input: SpendingPaceInput): SpendingPaceResult {
  const rawToday = toLocalNoonDate(input.today ?? new Date());
  const safeToday = Number.isNaN(rawToday.getTime()) ? toLocalNoonDate(new Date()) : rawToday;

  const rawMonth = toLocalNoonDate(input.monthDate);
  const safeMonth = Number.isNaN(rawMonth.getTime()) ? safeToday : rawMonth;

  const m0 = createMonthAccumulator(safeMonth, 0);
  const m1 = createMonthAccumulator(safeMonth, 1);
  const m2 = createMonthAccumulator(safeMonth, 2);
  const m3 = createMonthAccumulator(safeMonth, 3);

  const monthOrd = m0.start.getFullYear() * 12 + m0.start.getMonth();
  const todayOrd = safeToday.getFullYear() * 12 + safeToday.getMonth();
  const isPastMonth = monthOrd < todayOrd;
  const isFutureMonth = monthOrd > todayOrd;
  const isCurrentMonth = monthOrd === todayOrd;

  const elapsedDay = isFutureMonth
    ? 0
    : isPastMonth
      ? m0.daysInMonth
      : Math.min(m0.daysInMonth, Math.max(1, safeToday.getDate()));

  const hasTagsFilter = Array.isArray(input.tags);
  const tagMap = new Map<string, Tag>();
  if (hasTagsFilter) {
    for (const tag of input.tags!) {
      if (tag != null && tag.deletedAt == null && typeof tag.id === 'string') {
        tagMap.set(tag.id, tag);
      }
    }
  }

  const activeCards = Array.isArray(input.creditCards)
    ? input.creditCards.filter(
        (card): card is CreditCard =>
          card != null && card.deletedAt == null && typeof card.id === 'string',
      )
    : [];

  const filteredTxs = Array.isArray(input.transactions)
    ? input.transactions.filter((tx): tx is Transaction => {
        if (tx == null || typeof tx !== 'object') return false;
        if (tx.deletedAt != null) return false;
        if (!isOutflowType(tx.type)) return false;
        if (toPositiveCents(tx.amount) <= 0) return false;
        if (hasTagsFilter && tx.tagId) {
          const tag = tagMap.get(tx.tagId);
          if (tag && !tag.calcSaldos) return false;
        }
        return true;
      })
    : [];

  if (filteredTxs.length > 0) {
    // Credit card cycles MUST shift dates BEFORE recurring expansion.
    const cycled =
      activeCards.length > 0 ? applyCreditCardCycles(filteredTxs, activeCards) : filteredTxs;
    const expanded = expandRecurringTransactions(cycled, m3.start, m0.end);

    const bucketByMonthKey = new Map<string, MonthAccumulator>([
      [m0.monthKey, m0],
      [m1.monthKey, m1],
      [m2.monthKey, m2],
      [m3.monthKey, m3],
    ]);

    for (const tx of expanded) {
      const dateKey = getDateKey(tx.date);
      if (!dateKey) continue;

      const bucket = bucketByMonthKey.get(dateKey.slice(0, 7));
      if (!bucket) continue;

      const day = Number(dateKey.slice(8, 10));
      if (!Number.isInteger(day) || day < 1 || day > bucket.daysInMonth) continue;

      const cents = toPositiveCents(tx.amount);
      if (cents <= 0) continue;

      bucket.dailyCents[day - 1] = addSafeCents(bucket.dailyCents[day - 1], cents);
    }

    for (const bucket of [m0, m1, m2, m3]) {
      let running = 0;
      for (let i = 0; i < bucket.daysInMonth; i += 1) {
        running = addSafeCents(running, bucket.dailyCents[i]);
        bucket.cumulativeCents[i] = running;
      }
      bucket.totalCents = running;
    }
  }

  let maxChartCents = 0;
  const series: SpendingPacePoint[] = new Array<SpendingPacePoint>(m0.daysInMonth);

  for (let d = 1; d <= m0.daysInMonth; d += 1) {
    const currentCents = isFutureMonth || d > elapsedDay ? null : m0.cumulativeCents[d - 1];
    const m1Cents = m1.cumulativeCents[Math.min(d, m1.daysInMonth) - 1];
    const m2Cents = m2.cumulativeCents[Math.min(d, m2.daysInMonth) - 1];
    const m3Cents = m3.cumulativeCents[Math.min(d, m3.daysInMonth) - 1];
    const avg3mCents = average3Cents(m1Cents, m2Cents, m3Cents);

    if (currentCents !== null && currentCents > maxChartCents) {
      maxChartCents = currentCents;
    }
    if (m1Cents > maxChartCents) {
      maxChartCents = m1Cents;
    }

    series[d - 1] = {
      day: d,
      currentCumulative: currentCents === null ? null : centsToAmount(currentCents),
      priorCumulative: centsToAmount(m1Cents),
      avg3mCumulative: centsToAmount(avg3mCents),
    };
  }

  const currentMtdCents = elapsedDay > 0 ? m0.cumulativeCents[elapsedDay - 1] : 0;
  const priorMtdCents =
    elapsedDay > 0 ? m1.cumulativeCents[Math.min(elapsedDay, m1.daysInMonth) - 1] : 0;
  const m2MtdCents =
    elapsedDay > 0 ? m2.cumulativeCents[Math.min(elapsedDay, m2.daysInMonth) - 1] : 0;
  const m3MtdCents =
    elapsedDay > 0 ? m3.cumulativeCents[Math.min(elapsedDay, m3.daysInMonth) - 1] : 0;
  const avg3mMtdCents =
    elapsedDay > 0 ? average3Cents(priorMtdCents, m2MtdCents, m3MtdCents) : 0;

  const deltaCents = currentMtdCents - priorMtdCents;
  const rawDeltaPercent =
    priorMtdCents > 0
      ? Math.round(((currentMtdCents - priorMtdCents) / priorMtdCents) * 100)
      : null;
  const deltaPercent = rawDeltaPercent === 0 ? 0 : rawDeltaPercent;

  let status: SpendingPaceStatus = 'near';
  if (priorMtdCents > 0) {
    const ratio = currentMtdCents / priorMtdCents;
    if (ratio <= 0.95) {
      status = 'under';
    } else if (ratio <= 1.05) {
      status = 'near';
    } else {
      status = 'over';
    }
  }

  const hasActivity =
    !isFutureMonth &&
    (currentMtdCents > 0 || m1.totalCents > 0 || m2.totalCents > 0 || m3.totalCents > 0);

  const maxValue = centsToAmount(maxChartCents);
  const { axisMax, ticks: yAxisTicks } = computeNiceAxisScale(maxValue, 3);

  return {
    monthKey: m0.monthKey,
    priorMonthKey: m1.monthKey,
    daysInMonth: m0.daysInMonth,
    elapsedDay,
    isCurrentMonth,
    isPastMonth,
    isFutureMonth,
    hasActivity,
    status,
    currentMtd: centsToAmount(currentMtdCents),
    priorMtd: centsToAmount(priorMtdCents),
    avg3mMtd: centsToAmount(avg3mMtdCents),
    deltaAmount: centsToAmount(deltaCents),
    deltaPercent,
    maxValue,
    axisMax,
    yAxisTicks,
    series,
  };
}
