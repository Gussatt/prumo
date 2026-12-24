import type { CreditCard, Transaction } from '../db/db';
import {
  startOfMonth,
  endOfMonth,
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
  const todayKey = toDateKey(startOfDay(todayOverride ?? new Date()));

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
  const startYear = firstMonthStart.getFullYear();
  const startMonth = firstMonthStart.getMonth();

  for (let m = 0; m < safeMonths; m++) {
    const totalMonths = startYear * 12 + startMonth + m;
    const year = Math.floor(totalMonths / 12);
    const month = totalMonths % 12;
    const daysInMonthCount = new Date(year, month + 1, 0).getDate();
    const monthPrefix = `${year}-${month + 1 < 10 ? `0${month + 1}` : month + 1}-`;

    const dayProjections: DayProjection[] = [];

    for (let day = 1; day <= daysInMonthCount; day++) {
      const key = `${monthPrefix}${day < 10 ? `0${day}` : day}`;
      const dayTransactions = byDay.get(key) ?? [];

      const isFuture = key > todayKey;
      const hasRealDaily = dayTransactions.some((t) => t.type === 'daily');
      const applyVirtualDaily = isFuture && !hasRealDaily && dailyAllowanceCents > 0;

      if (applyVirtualDaily) {
        currentBalanceCents -= dailyAllowanceCents;
      }

      for (const tx of dayTransactions) {
        currentBalanceCents += transactionDeltaCents(tx);
      }

      dayProjections.push({
        day,
        dateKey: key,
        balance: currentBalanceCents === 0 ? 0 : currentBalanceCents / 100,
        isVirtualDaily: applyVirtualDaily,
      });
    }

    projections.push({
      year,
      month,
      monthName: formatMonthShort(new Date(year, month, 1), language),
      days: dayProjections,
    });
  }

  return projections;
};
