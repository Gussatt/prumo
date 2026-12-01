import { describe, it, expect } from 'vitest';
import { calculateProjection } from './projection';
import type { Transaction } from '../db/db';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 0,
  type: 'expense',
  date: '2026-03-01T12:00:00.000Z',
  tagId: '',
  isRecurring: false,
  description: '',
  ...overrides,
});

describe('calculateProjection', () => {
  it('does not subtract daily allowance on past/today days and does not double-count future days with real daily tx', () => {
    const today = new Date(2026, 2, 2, 12, 0, 0); // March 2, 2026
    const txs = [
      makeTx({ id: 'd1', type: 'daily', amount: 40, date: '2026-03-01T12:00:00.000Z' }), // past
      makeTx({ id: 'd3', type: 'daily', amount: 80, date: '2026-03-03T12:00:00.000Z' }), // future with real daily
    ];

    const proj = calculateProjection(today, 1000, 50, txs, 1, 'pt', today);
    const days = proj[0].days;

    // Day 1 (past): 1000 - 40 = 960 (no virtual daily)
    expect(days[0].balance).toBe(960);
    expect(days[0].isVirtualDaily).toBe(false);

    // Day 2 (today): 960 (no virtual daily)
    expect(days[1].balance).toBe(960);
    expect(days[1].isVirtualDaily).toBe(false);

    // Day 3 (future, has real daily 80): 960 - 80 = 880 (NO extra 50 subtracted!)
    expect(days[2].balance).toBe(880);
    expect(days[2].isVirtualDaily).toBe(false);

    // Day 4 (future, no real daily): 880 - 50 = 830
    expect(days[3].balance).toBe(830);
    expect(days[3].isVirtualDaily).toBe(true);
  });

  it('includes recurring income and expenses across projected months', () => {
    const today = new Date(2026, 2, 1, 12, 0, 0);
    const txs = [
      makeTx({
        id: 'salary',
        type: 'income',
        amount: 3000,
        date: '2026-03-05T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    const proj = calculateProjection(today, 0, 0, txs, 4, 'pt', today);
    expect(proj).toHaveLength(4);
    expect(proj[0].year).toBe(2026);
    expect(proj[0].month).toBe(2);
    expect(proj[0].days[4].balance).toBe(3000);
    expect(proj[1].days[4].balance).toBe(6000);
    expect(proj[2].days[4].balance).toBe(9000);
    expect(proj[3].days[4].balance).toBe(12000);
  });
});
