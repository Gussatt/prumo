import { describe, it, expect } from 'vitest';
import {
  computeDailyLedger,
  computeFutureBalances,
  computeDailyAverage,
} from './ledgerEngine';
import type { CreditCard, Transaction } from '../db/db';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 0,
  type: 'expense',
  date: '2026-03-01',
  tagId: '',
  isRecurring: false,
  description: '',
  ...overrides,
});

describe('computeDailyLedger', () => {
  it('computes opening balance, byDay map, virtual daily subtraction, and cent-exact running balances', () => {
    const today = new Date(2026, 2, 2, 12, 0, 0); // Mar 2, 2026
    const txs: Transaction[] = [
      makeTx({ id: 'prev', type: 'income', amount: 1000, date: '2026-02-20' }),
      makeTx({ id: 'd1', type: 'daily', amount: 0.1, date: '2026-03-01' }),
      makeTx({ id: 'd3', type: 'daily', amount: 0.2, date: '2026-03-03' }),
    ];

    const result = computeDailyLedger({
      transactions: txs,
      startDate: new Date(2026, 2, 1),
      endDate: new Date(2026, 2, 4),
      dailyAllowance: 50,
      today,
    });

    expect(result.openingBalance).toBe(1000);
    expect(result.byDay.get('2026-03-01')).toHaveLength(1);
    expect(result.days).toHaveLength(4);

    // Mar 1 (past): 1000 - 0.1 = 999.9
    expect(result.days[0].balance).toBe(999.9);
    expect(result.days[0].isVirtualDaily).toBe(false);

    // Mar 2 (today): 999.9 (no virtual daily)
    expect(result.days[1].balance).toBe(999.9);
    expect(result.days[1].isVirtualDaily).toBe(false);

    // Mar 3 (future, has real daily 0.2): 999.9 - 0.2 = 999.7
    expect(result.days[2].balance).toBe(999.7);
    expect(result.days[2].isVirtualDaily).toBe(false);

    // Mar 4 (future, no real daily): 999.7 - 50 = 949.7
    expect(result.days[3].balance).toBe(949.7);
    expect(result.days[3].isVirtualDaily).toBe(true);
    expect(result.days[3].virtualDailyAmount).toBe(50);
    expect(result.closingBalance).toBe(949.7);
  });

  it('applies credit card billing cycles before opening balance and daily bucketing', () => {
    const today = new Date(2026, 2, 1, 12, 0, 0);
    const cards: CreditCard[] = [
      { id: 'c1', name: 'Card', closingDay: 25, dueDay: 5 },
    ];
    const txs: Transaction[] = [
      makeTx({ id: 'inc', type: 'income', amount: 1000, date: '2026-02-01' }),
      // Purchased Feb 20 (<= 25) -> due Mar 5 (so NOT in Feb opening balance!)
      makeTx({ id: 'cc', type: 'credit', cardId: 'c1', amount: 200, date: '2026-02-20' }),
    ];

    const result = computeDailyLedger({
      transactions: txs,
      creditCards: cards,
      startDate: new Date(2026, 2, 1),
      endDate: new Date(2026, 2, 6),
      dailyAllowance: 0,
      today,
    });

    expect(result.openingBalance).toBe(1000);
    expect(result.days[3].balance).toBe(1000); // Mar 4
    expect(result.days[4].balance).toBe(800);  // Mar 5 (due date)
  });

  it('returns empty days when startDate > endDate', () => {
    const result = computeDailyLedger({
      transactions: [],
      startDate: new Date(2026, 2, 10),
      endDate: new Date(2026, 2, 1),
    });
    expect(result.days).toEqual([]);
    expect(result.closingBalance).toBe(0);
  });
});

describe('computeFutureBalances', () => {
  it('returns 9 projected balances by default starting from today', () => {
    const today = new Date(2026, 2, 1, 12, 0, 0);
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 500, date: '2026-02-15' }),
      makeTx({ id: 'sal', type: 'income', amount: 1000, date: '2026-03-03' }),
    ];

    const balances = computeFutureBalances({
      transactions: txs,
      dailyAllowance: 50,
      today,
    });

    expect(balances).toHaveLength(9);
    // Day 0 (Mar 1, today): 500 (no virtual daily)
    expect(balances[0]).toBe(500);
    // Day 1 (Mar 2, future): 500 - 50 = 450
    expect(balances[1]).toBe(450);
    // Day 2 (Mar 3, future): 450 - 50 + 1000 = 1400
    expect(balances[2]).toBe(1400);
    // Day 8 (Mar 9, future): 1400 - 6*50 = 1100
    expect(balances[8]).toBe(1100);
  });

  it('supports custom count and returns [] for count 0', () => {
    const today = new Date(2026, 2, 1, 12, 0, 0);
    expect(computeFutureBalances({ transactions: [], count: 0, today })).toEqual([]);
    expect(computeFutureBalances({ transactions: [], count: 3, dailyAllowance: 10, today })).toEqual([0, -10, -20]);
  });
});

describe('computeDailyAverage', () => {
  const today = new Date(2026, 2, 15, 12, 0, 0); // March 15, 2026

  it('uses elapsed days for the current month', () => {
    // 300 / 15 elapsed days = 20
    expect(computeDailyAverage(300, new Date(2026, 2, 1), today)).toBe(20);
  });

  it('uses full calendar days for past months', () => {
    // Feb 2026 has 28 days: 280 / 28 = 10
    expect(computeDailyAverage(280, new Date(2026, 1, 1), today)).toBe(10);
    // Jan 2026 has 31 days: 310 / 31 = 10
    expect(computeDailyAverage(310, new Date(2026, 0, 1), today)).toBe(10);
  });

  it('returns 0 for future months', () => {
    expect(computeDailyAverage(500, new Date(2026, 3, 1), today)).toBe(0);
    expect(computeDailyAverage(500, new Date(2027, 0, 1), today)).toBe(0);
  });

  it('handles zero, negative, or non-finite expenses and invalid dates safely', () => {
    expect(computeDailyAverage(0, new Date(2026, 2, 1), today)).toBe(0);
    expect(computeDailyAverage(-100, new Date(2026, 2, 1), today)).toBe(0);
    expect(computeDailyAverage(Number.NaN, new Date(2026, 2, 1), today)).toBe(0);
    expect(computeDailyAverage(100, new Date(NaN), today)).toBe(0);
  });
});
