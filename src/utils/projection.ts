import type { CreditCard, Transaction } from '../db/db';
import {
  addDays,
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isAfter,
  startOfDay,
  addMonths,
} from 'date-fns';
import type { Language } from '../context/translations';
import { formatMonthShort } from './format';
import { getDateKey, toDateKey } from './dateKey';
import { expandRecurringTransactions, transactionDeltaCents } from './recurrence';
import { applyCreditCardCycles } from './creditCardCycle';

export interface DayProjection {
  day: number;
  dateKey: string;
  balance: number;
  isVirtualDaily: boolean;
}

export interface MonthProjection {
  year: number;
  month: number; // 0-indexed (0 = Jan, 11 = Dec)
  monthName: string;
  days: DayProjection[];
}

/**
 * Project daily running balances over `monthsToProject` months starting from `startDate`'s month.
 *
 * Rules (aligned with Ledger):
 * - Expands recurring transactions across the entire projection window.
 * - On past days and today: uses real recorded transactions only (no virtual daily subtracted).
 * - On future days (> today): applies `dailyAllowance` ONLY if no real `daily` transaction is recorded that day.
 */
export const calculateProjection = (
  startDate: Date,
  initialBalance: number,
  dailyAllowance: number,
  transactions: Transaction[],
  monthsToProject: number = 4,
  language: Language = 'pt',
  todayOverride?: Date,
  creditCards: CreditCard[] = []
): MonthProjection[] => {
  const safeMonths = Number.isFinite(monthsToProject) ? Math.max(1, Math.floor(monthsToProject)) : 1;
  const firstMonthStart = startOfMonth(startDate);
  const lastMonthEnd = endOfMonth(addMonths(firstMonthStart, safeMonths - 1));
  const today = startOfDay(todayOverride ?? new Date());

  const shiftedTransactions = applyCreditCardCycles(transactions, creditCards);
  // Expand all recurring transactions once for the entire projection window
  const expanded = expandRecurringTransactions(shiftedTransactions, firstMonthStart, lastMonthEnd);

  // Group expanded transactions by YYYY-MM-DD for O(1) lookup per day
  const byDay = new Map<string, Transaction[]>();
  for (const tx of expanded) {
    const key = getDateKey(tx.date);
    if (!key) continue;
    const list = byDay.get(key);
    if (list) list.push(tx);
    else byDay.set(key, [tx]);
  }

  const safeInitial = Number.isFinite(Number(initialBalance)) ? Number(initialBalance) : 0;
  let currentBalanceCents = Math.round(safeInitial * 100);
  const safeDaily = Number.isFinite(Number(dailyAllowance)) ? Math.max(0, Number(dailyAllowance)) : 0;
  const dailyAllowanceCents = Math.round(safeDaily * 100);

  const projections: MonthProjection[] = [];
  let currentDate = firstMonthStart;

  for (let m = 0; m < safeMonths; m++) {
    const monthStart = startOfMonth(currentDate);
    const monthEnd = endOfMonth(currentDate);
    const daysInMonth = eachDayOfInterval({ start: monthStart, end: monthEnd });

    const dayProjections: DayProjection[] = [];

    for (const date of daysInMonth) {
      const key = toDateKey(date);
      const dayTransactions = byDay.get(key) ?? [];

      const isFuture = isAfter(startOfDay(date), today);
      const hasRealDaily = dayTransactions.some(t => t.type === 'daily');
      const applyVirtualDaily = isFuture && !hasRealDaily && dailyAllowanceCents > 0;

      if (applyVirtualDaily) {
        currentBalanceCents -= dailyAllowanceCents;
      }

      for (const tx of dayTransactions) {
        currentBalanceCents += transactionDeltaCents(tx);
      }

      dayProjections.push({
        day: date.getDate(),
        dateKey: key,
        balance: currentBalanceCents === 0 ? 0 : currentBalanceCents / 100,
        isVirtualDaily: applyVirtualDaily,
      });
    }

    projections.push({
      year: currentDate.getFullYear(),
      month: currentDate.getMonth(),
      monthName: formatMonthShort(currentDate, language),
      days: dayProjections,
    });

    currentDate = addDays(monthEnd, 1);
  }

  return projections;
};
