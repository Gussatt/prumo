import { describe, it, expect } from 'vitest';
import { expandRecurringTransactions, calculateOpeningBalance } from './recurrence';
import type { Transaction } from '../db/db';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 100,
  type: 'expense',
  date: '2026-01-15T12:00:00.000Z',
  tagId: '',
  isRecurring: false,
  description: 'Test',
  ...overrides,
});

describe('expandRecurringTransactions', () => {
  it('includes non-recurring transactions inside the range and excludes outside', () => {
    const txs = [
      makeTx({ id: 'in', date: '2026-03-10T12:00:00.000Z' }),
      makeTx({ id: 'before', date: '2026-02-28T12:00:00.000Z' }),
      makeTx({ id: 'after', date: '2026-04-01T12:00:00.000Z' }),
    ];
    const res = expandRecurringTransactions(txs, new Date(2026, 2, 1), new Date(2026, 2, 31));
    expect(res.map(t => t.sourceId)).toEqual(['in']);
  });

  it('expands monthly indefinite recurring transactions across months with month-end clamping', () => {
    const txs = [
      makeTx({
        id: 'rent',
        amount: 2000,
        date: '2026-01-31T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];
    const res = expandRecurringTransactions(txs, new Date(2026, 0, 1), new Date(2026, 2, 31));
    expect(res).toHaveLength(3);
    expect(res.map(t => new Date(t.date).getDate())).toEqual([31, 28, 31]);
    expect(res[0].id).toBe('rent');
    expect(res[1].sourceId).toBe('rent');
    expect(res[1].isOccurrence).toBe(true);
  });

  it('respects finite recurringCount', () => {
    const txs = [
      makeTx({
        id: 'installment',
        amount: 500,
        date: '2026-01-10T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 2,
      }),
    ];
    const res = expandRecurringTransactions(txs, new Date(2026, 0, 1), new Date(2026, 5, 30));
    expect(res).toHaveLength(2);
    expect(res.map(t => new Date(t.date).getMonth())).toEqual([0, 1]);
  });

  it('expands weekly and daily recurring transactions', () => {
    const txs = [
      makeTx({
        id: 'weekly',
        date: '2026-03-01T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'weekly',
        recurringIndefinite: false,
        recurringCount: 3,
      }),
    ];
    const res = expandRecurringTransactions(txs, new Date(2026, 2, 1), new Date(2026, 2, 31));
    expect(res.map(t => new Date(t.date).getDate())).toEqual([1, 8, 15]);
  });
});

describe('calculateOpeningBalance', () => {
  it('sums prior one-off and recurring transactions accurately', () => {
    const txs = [
      makeTx({ id: 'sal', type: 'income', amount: 3000, date: '2026-01-05T12:00:00.000Z', isRecurring: true, recurringFrequency: 'monthly', recurringIndefinite: true }),
      makeTx({ id: 'rent', type: 'expense', amount: 1000, date: '2026-01-10T12:00:00.000Z', isRecurring: true, recurringFrequency: 'monthly', recurringIndefinite: true }),
      makeTx({ id: 'mar', type: 'expense', amount: 500, date: '2026-03-01T12:00:00.000Z' }),
    ];
    // Before March 1: Jan (+2000) + Feb (+2000) = 4000
    expect(calculateOpeningBalance(txs, new Date(2026, 2, 1))).toBe(4000);
  });

  it('skips malformed dates and non-finite amounts safely without NaN or RangeError', () => {
    const txs = [
      makeTx({ id: 'bad-date', amount: 500, date: 'invalid-date' }),
      makeTx({ id: 'bad-empty', amount: 500, date: '' }),
      makeTx({ id: 'nan-amt', amount: Number.NaN, date: '2026-01-10' }),
      makeTx({ id: 'inf-amt', amount: Number.POSITIVE_INFINITY, date: '2026-01-10' }),
      makeTx({ id: 'ok-1', type: 'income', amount: 0.1, date: '2026-01-10' }),
      makeTx({ id: 'ok-2', type: 'income', amount: 0.2, date: '2026-01-11' }),
    ];

    const expanded = expandRecurringTransactions(txs, new Date(2026, 0, 1), new Date(2026, 0, 31));
    expect(expanded.map(t => t.sourceId)).toEqual(['nan-amt', 'inf-amt', 'ok-1', 'ok-2']);
    expect(calculateOpeningBalance(txs, new Date(2026, 1, 1))).toBe(0.3);
  });
});
