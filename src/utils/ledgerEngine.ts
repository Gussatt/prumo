import {
  addDays,
  eachDayOfInterval,
  getDaysInMonth,
  isAfter,
  startOfDay,
} from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { getDateKey, toDateKey } from './dateKey';
import {
  calculateOpeningBalance,
  expandRecurringTransactions,
  transactionDeltaCents,
  type ExpandedTransaction,
} from './recurrence';
import { applyCreditCardCycles } from './creditCardCycle';

export interface ComputeDailyLedgerInput {
  transactions: Transaction[];
  creditCards?: CreditCard[];
  startDate: Date;
  endDate: Date;
  dailyAllowance?: number;
  today?: Date;
}

export interface DailyLedgerDay {
  date: Date;
  dateKey: string;
  transactions: ExpandedTransaction[];
  balance: number;
  isVirtualDaily: boolean;
  virtualDailyAmount: number;
}

export interface DailyLedgerResult {
  openingBalance: number;
  expandedTransactions: ExpandedTransaction[];
  byDay: Map<string, ExpandedTransaction[]>;
  days: DailyLedgerDay[];
  closingBalance: number;
}

export interface ComputeFutureBalancesInput {
  transactions: Transaction[];
  creditCards?: CreditCard[];
  dailyAllowance?: number;
  count?: number;
  startDate?: Date;
  today?: Date;
}

/**
 * Compute opening balance, expanded transactions, per-day map, and daily running balances
 * across [startDate, endDate] using integer-cent arithmetic and virtual daily allowance subtraction.
 */
export function computeDailyLedger({
  transactions,
  creditCards = [],
  startDate,
  endDate,
  dailyAllowance = 0,
  today = new Date(),
}: ComputeDailyLedgerInput): DailyLedgerResult {
  const start = startOfDay(startDate);
  const end = startOfDay(endDate);
  const todayStart = startOfDay(today);

  const shifted = applyCreditCardCycles(transactions, creditCards);
  const openingBalance = calculateOpeningBalance(shifted, start);

  if (isAfter(start, end)) {
    return {
      openingBalance,
      expandedTransactions: [],
      byDay: new Map(),
      days: [],
      closingBalance: openingBalance,
    };
  }

  const expandedTransactions = expandRecurringTransactions(shifted, start, end);
  const byDay = new Map<string, ExpandedTransaction[]>();
  for (const tx of expandedTransactions) {
    const key = getDateKey(tx.date);
    if (!key) continue;
    const list = byDay.get(key);
    if (list) list.push(tx);
    else byDay.set(key, [tx]);
  }

  const safeDaily = Number.isFinite(Number(dailyAllowance))
    ? Math.max(0, Number(dailyAllowance))
    : 0;
  const dailyAllowanceCents = Math.round(safeDaily * 100);
  let runningCents = Math.round(openingBalance * 100);

  const days: DailyLedgerDay[] = [];
  for (const date of eachDayOfInterval({ start, end })) {
    const dateKey = toDateKey(date);
    const dayTxs = byDay.get(dateKey) ?? [];

    const isFuture = isAfter(startOfDay(date), todayStart);
    const hasRealDaily = dayTxs.some((tx) => tx.type === 'daily');
    const isVirtualDaily = isFuture && !hasRealDaily && dailyAllowanceCents > 0;
    const virtualDailyAmount = isVirtualDaily ? dailyAllowanceCents / 100 : 0;

    if (isVirtualDaily) {
      runningCents -= dailyAllowanceCents;
    }

    for (const tx of dayTxs) {
      runningCents += transactionDeltaCents(tx);
    }

    const balance = runningCents === 0 ? 0 : runningCents / 100;
    days.push({
      date,
      dateKey,
      transactions: dayTxs,
      balance,
      isVirtualDaily,
      virtualDailyAmount,
    });
  }

  const closingBalance = days.length > 0 ? days[days.length - 1].balance : openingBalance;
  return {
    openingBalance,
    expandedTransactions,
    byDay,
    days,
    closingBalance,
  };
}

/**
 * Compute an array of `count` projected daily balances starting from `startDate` (default `today`).
 * Used by HorizonteGridButton.
 */
export function computeFutureBalances({
  transactions,
  creditCards = [],
  dailyAllowance = 0,
  count = 9,
  startDate,
  today = new Date(),
}: ComputeFutureBalancesInput): number[] {
  const safeCount = Number.isFinite(Number(count)) ? Math.max(0, Math.floor(Number(count))) : 9;
  if (safeCount === 0) return [];

  const anchor = startOfDay(startDate ?? today);
  const endDate = addDays(anchor, safeCount - 1);

  const ledger = computeDailyLedger({
    transactions,
    creditCards,
    startDate: anchor,
    endDate,
    dailyAllowance,
    today,
  });

  return ledger.days.map((d) => d.balance);
}

/**
 * Compute daily average spending for a given month:
 * - Elapsed days (1..today.getDate()) for the current month
 * - Full calendar days in month for past months
 * - 0 for future months
 */
export function computeDailyAverage(
  dailyExpenses: number,
  monthDate: Date,
  today: Date = new Date()
): number {
  if (
    !(monthDate instanceof Date) ||
    Number.isNaN(monthDate.getTime()) ||
    !(today instanceof Date) ||
    Number.isNaN(today.getTime())
  ) {
    return 0;
  }

  const safeExpenses = Number(dailyExpenses);
  if (!Number.isFinite(safeExpenses) || safeExpenses <= 0) {
    return 0;
  }

  const targetYear = monthDate.getFullYear();
  const targetMonth = monthDate.getMonth();
  const todayYear = today.getFullYear();
  const todayMonth = today.getMonth();

  if (targetYear > todayYear || (targetYear === todayYear && targetMonth > todayMonth)) {
    return 0;
  }

  const daysInMonth = getDaysInMonth(monthDate);
  const divisor =
    targetYear === todayYear && targetMonth === todayMonth
      ? Math.min(daysInMonth, Math.max(1, today.getDate()))
      : daysInMonth;

  if (divisor <= 0) return 0;
  const avg = Number((safeExpenses / divisor).toFixed(2));
  return avg === 0 ? 0 : avg;
}
