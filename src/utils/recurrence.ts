import {
  addDays,
  addWeeks,
  addMonths,
  addYears,
  differenceInCalendarDays,
  differenceInCalendarWeeks,
  differenceInCalendarMonths,
  differenceInCalendarYears,
  isAfter,
  isBefore,
  startOfDay,
  endOfDay,
} from 'date-fns';
import type { Transaction } from '../db/db';
import { getDateKey, toLocalNoonDate, toDateKey, toLocalNoonIso } from './dateKey';

export interface ExpandedTransaction extends Transaction {
  /** Original DB transaction id (useful when editing an expanded occurrence) */
  sourceId: string;
  /** True when this entry is a generated recurrence occurrence rather than the base record */
  isOccurrence?: boolean;
}

const MAX_OCCURRENCES_PER_WINDOW = 5000;
const MAX_OPENING_STEPS = 12000;

function advanceDate(baseDate: Date, frequency: NonNullable<Transaction['recurringFrequency']>, step: number): Date {
  switch (frequency) {
    case 'daily':
      return addDays(baseDate, step);
    case 'weekly':
      return addWeeks(baseDate, step);
    case 'monthly':
      return addMonths(baseDate, step);
    case 'yearly':
      return addYears(baseDate, step);
  }
}

function estimateStartStep(
  baseDate: Date,
  startBound: Date,
  frequency: NonNullable<Transaction['recurringFrequency']>
): number {
  if (!isBefore(baseDate, startBound)) return 0;
  let diff = 0;
  switch (frequency) {
    case 'daily':
      diff = differenceInCalendarDays(startBound, baseDate);
      break;
    case 'weekly':
      diff = differenceInCalendarWeeks(startBound, baseDate);
      break;
    case 'monthly':
      diff = differenceInCalendarMonths(startBound, baseDate);
      break;
    case 'yearly':
      diff = differenceInCalendarYears(startBound, baseDate);
      break;
  }
  return Math.max(0, diff - 1);
}

/**
 * Expand a list of transactions (both one-off and recurring) into concrete occurrences
 * that fall within [rangeStart, rangeEnd] (inclusive by local calendar day).
 */
export function expandRecurringTransactions(
  transactions: Transaction[],
  rangeStart: Date,
  rangeEnd: Date
): ExpandedTransaction[] {
  const startBound = startOfDay(rangeStart);
  const endBound = endOfDay(rangeEnd);
  const startKey = toDateKey(startBound);
  const endKey = toDateKey(endBound);
  const results: ExpandedTransaction[] = [];

  for (const tx of transactions) {
    if (!tx.isRecurring || !tx.recurringFrequency) {
      const txKey = getDateKey(tx.date);
      if (txKey && txKey >= startKey && txKey <= endKey) {
        results.push({ ...tx, date: `${txKey}T12:00:00.000Z`, sourceId: tx.id });
      }
      continue;
    }

    const baseDate = toLocalNoonDate(tx.date);
    if (Number.isNaN(baseDate.getTime())) {
      continue;
    }

    const frequency = tx.recurringFrequency;
    const isIndefinite = tx.recurringIndefinite !== false;
    const maxCount = isIndefinite
      ? Number.POSITIVE_INFINITY
      : Math.max(1, Number(tx.recurringCount) || 1);

    const startStep = estimateStartStep(baseDate, startBound, frequency);
    if (!isIndefinite && startStep >= maxCount) {
      continue;
    }

    let emittedForTx = 0;
    for (let step = startStep; step < maxCount; step++) {
      const occDate = step === 0 ? baseDate : advanceDate(baseDate, frequency, step);

      if (isAfter(occDate, endBound)) {
        break;
      }

      if (!isBefore(occDate, startBound)) {
        results.push({
          ...tx,
          id: step === 0 ? tx.id : `${tx.id}__occ_${toDateKey(occDate)}`,
          sourceId: tx.id,
          date: toLocalNoonIso(occDate),
          isOccurrence: step > 0,
        });
        emittedForTx += 1;
        if (emittedForTx >= MAX_OCCURRENCES_PER_WINDOW) {
          break;
        }
      }
    }
  }

  results.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return results;
}

/**
 * Compute net cashflow delta of a single transaction in integer cents.
 * Income adds to balance; all other types (expense, daily, savings, credit) subtract.
 */
export function transactionDeltaCents(tx: Pick<Transaction, 'type' | 'amount'>): number {
  const amount = Number(tx.amount);
  const cents = Number.isFinite(amount) ? Math.round(amount * 100) : 0;
  return tx.type === 'income' ? cents : -cents;
}

/**
 * Compute net cashflow delta of a single transaction.
 * Income adds to balance; all other types (expense, daily, savings, credit) subtract.
 */
export function transactionDelta(tx: Pick<Transaction, 'type' | 'amount'>): number {
  const cents = transactionDeltaCents(tx);
  return cents === 0 ? 0 : cents / 100;
}

/**
 * Calculate the cumulative opening balance for all transactions occurring strictly before `beforeDate`.
 * Properly expands recurring transactions that began prior to `beforeDate`.
 */
export function calculateOpeningBalance(
  transactions: Transaction[],
  beforeDate: Date
): number {
  if (transactions.length === 0) return 0;

  const targetStart = startOfDay(beforeDate);
  const targetStartKey = toDateKey(targetStart);
  const rangeEnd = endOfDay(addDays(targetStart, -1));
  let totalCents = 0;

  for (const tx of transactions) {
    if (!tx.isRecurring || !tx.recurringFrequency) {
      const txKey = getDateKey(tx.date);
      if (txKey && txKey < targetStartKey) {
        totalCents += transactionDeltaCents(tx);
      }
      continue;
    }

    const baseDate = toLocalNoonDate(tx.date);
    if (Number.isNaN(baseDate.getTime()) || !isBefore(baseDate, targetStart)) {
      continue;
    }

    const deltaCents = transactionDeltaCents(tx);

    const isIndefinite = tx.recurringIndefinite !== false;
    const maxCount = isIndefinite
      ? Number.POSITIVE_INFINITY
      : Math.max(1, Number(tx.recurringCount) || 1);

    if (tx.recurringFrequency === 'daily') {
      const diffDays = Math.max(0, differenceInCalendarDays(rangeEnd, baseDate));
      const count = Math.min(maxCount, diffDays + 1);
      totalCents += deltaCents * count;
      continue;
    }

    if (tx.recurringFrequency === 'weekly') {
      const diffDays = Math.max(0, differenceInCalendarDays(rangeEnd, baseDate));
      const count = Math.min(maxCount, Math.floor(diffDays / 7) + 1);
      totalCents += deltaCents * count;
      continue;
    }

    const limit = Math.min(maxCount, MAX_OPENING_STEPS);
    for (let step = 0; step < limit; step++) {
      const occDate = step === 0 ? baseDate : advanceDate(baseDate, tx.recurringFrequency, step);
      if (isAfter(occDate, rangeEnd)) {
        break;
      }
      totalCents += deltaCents;
    }
  }

  return totalCents === 0 ? 0 : totalCents / 100;
}
