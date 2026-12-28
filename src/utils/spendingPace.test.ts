import { describe, expect, it, vi } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { translations } from '../context/translations';
import * as recurrence from './recurrence';
import { computeSpendingPace } from './spendingPace';

function makeTag(overrides: Partial<Tag> & { id: string; name: string }): Tag {
  return {
    color: '#A7F3D0',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
    ...overrides,
  };
}

function makeTx(
  overrides: Partial<Transaction> & {
    id: string;
    amount: number;
    type: Transaction['type'];
    date: Date | string;
  },
): Transaction {
  return {
    tagId: '',
    isRecurring: false,
    description: overrides.id,
    ...overrides,
  };
}

function makeCard(overrides: Partial<CreditCard> & { id: string; name: string }): CreditCard {
  return {
    color: '#F59E0B',
    closingDay: 10,
    dueDay: 17,
    ...overrides,
  };
}

describe('computeSpendingPace', () => {
  it('filters to outflow-only (expense, daily, credit), respects calcSaldos, and excludes deleted/null entries', () => {
    const tags: Tag[] = [
      makeTag({ id: 'food', name: 'Food', calcSaldos: true }),
      makeTag({ id: 'ignored', name: 'Ignored', calcSaldos: false }),
      makeTag({ id: 'deleted-tag', name: 'Deleted', calcSaldos: false, deletedAt: '2026-05-01' }),
    ];

    const transactions = [
      makeTx({ id: 'e1', type: 'expense', amount: 100, date: '2026-05-02', tagId: 'food' }),
      makeTx({ id: 'd1', type: 'daily', amount: 50, date: '2026-05-05', tagId: '' }),
      makeTx({ id: 'c1', type: 'credit', amount: 75, date: '2026-05-08', tagId: 'food' }),
      // Excluded types
      makeTx({ id: 'inc1', type: 'income', amount: 5000, date: '2026-05-01', tagId: 'food' }),
      makeTx({ id: 'sav1', type: 'savings', amount: 800, date: '2026-05-03', tagId: 'food' }),
      // Excluded by calcSaldos = false
      makeTx({ id: 'ign1', type: 'expense', amount: 300, date: '2026-05-04', tagId: 'ignored' }),
      // Excluded by deletedAt
      makeTx({
        id: 'del1',
        type: 'daily',
        amount: 200,
        date: '2026-05-04',
        deletedAt: '2026-05-05T10:00:00.000Z',
      }),
      // Soft-deleted tag is ignored in tagMap so tx still counts
      makeTx({ id: 'dt1', type: 'daily', amount: 25, date: '2026-05-09', tagId: 'deleted-tag' }),
      // Corrupt null entry
      null as unknown as Transaction,
    ];

    const result = computeSpendingPace({
      transactions,
      tags,
      monthDate: new Date(2026, 4, 15, 12, 0, 0),
      today: new Date(2026, 4, 10, 12, 0, 0),
    });

    expect(result.monthKey).toBe('2026-05');
    expect(result.priorMonthKey).toBe('2026-04');
    expect(result.isCurrentMonth).toBe(true);
    expect(result.elapsedDay).toBe(10);
    expect(result.currentMtd).toBe(250); // 100 + 50 + 75 + 25
    expect(result.series[0].currentCumulative).toBe(0);
    expect(result.series[1].currentCumulative).toBe(100);
    expect(result.series[4].currentCumulative).toBe(150);
    expect(result.series[7].currentCumulative).toBe(225);
    expect(result.series[9].currentCumulative).toBe(250);
    // Future days in current month are null
    expect(result.series[10].currentCumulative).toBeNull();
    expect(result.series[30].currentCumulative).toBeNull();

    // When tags are omitted, calcSaldos filtering is skipped
    const noTagsResult = computeSpendingPace({
      transactions,
      monthDate: new Date(2026, 4, 15, 12, 0, 0),
      today: new Date(2026, 4, 10, 12, 0, 0),
    });
    expect(noTagsResult.currentMtd).toBe(550); // includes ign1 (300)
  });

  it('uses integer-cent precision and guards NaN, Infinity, non-positive, and unsafe-int amounts', () => {
    const transactions = [
      makeTx({ id: 'p1', type: 'daily', amount: 10.1, date: '2026-05-01' }),
      makeTx({ id: 'p2', type: 'daily', amount: 20.2, date: '2026-05-02' }),
      makeTx({ id: 'm1', type: 'expense', amount: 100.1, date: '2026-04-02' }),
      // Invalid / dangerous amounts
      makeTx({ id: 'bad1', type: 'expense', amount: Number.NaN, date: '2026-05-01' }),
      makeTx({ id: 'bad2', type: 'expense', amount: Number.POSITIVE_INFINITY, date: '2026-05-01' }),
      makeTx({ id: 'bad3', type: 'expense', amount: Number.NEGATIVE_INFINITY, date: '2026-05-01' }),
      makeTx({ id: 'bad4', type: 'expense', amount: -45, date: '2026-05-01' }),
      makeTx({ id: 'bad5', type: 'expense', amount: 0, date: '2026-05-01' }),
      makeTx({ id: 'bad6', type: 'expense', amount: 1e20, date: '2026-05-01' }),
    ];

    const result = computeSpendingPace({
      transactions,
      monthDate: new Date(2026, 4, 1, 12, 0, 0),
      today: new Date(2026, 4, 5, 12, 0, 0),
    });

    expect(result.currentMtd).toBe(30.3);
    expect(result.priorMtd).toBe(100.1);
    expect(result.deltaAmount).toBe(-69.8);
    expect(result.series[1].currentCumulative).toBe(30.3);
  });

  it('applies credit card billing cycles BEFORE expanding recurring transactions once across [month-3, month]', () => {
    const expandSpy = vi.spyOn(recurrence, 'expandRecurringTransactions');
    const card = makeCard({
      id: 'nubank',
      name: 'Nubank',
      closingDay: 10,
      dueDay: 17,
    });

    const transactions = [
      // Purchase on Jan 15 (after closingDay 10, dueDay 17 > closingDay 10) -> shifts +1 month to Feb 17,
      // then expands monthly to Mar 17, Apr 17, May 17.
      makeTx({
        id: 'rec-card',
        type: 'credit',
        cardId: 'nubank',
        amount: 100,
        date: '2026-01-15',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      // One-off purchase on Apr 12 (after closingDay 10) -> shifts to May 17!
      makeTx({
        id: 'oneoff-card',
        type: 'credit',
        cardId: 'nubank',
        amount: 50,
        date: '2026-04-12',
      }),
    ];

    const result = computeSpendingPace({
      transactions,
      creditCards: [card],
      monthDate: new Date(2026, 4, 1, 12, 0, 0), // May 2026
      today: new Date(2026, 4, 20, 12, 0, 0), // May 20
    });

    expect(expandSpy).toHaveBeenCalledTimes(1);
    const [, rangeStart, rangeEnd] = expandSpy.mock.calls[0];
    expect(rangeStart.getFullYear()).toBe(2026);
    expect(rangeStart.getMonth()).toBe(1); // Feb 2026 (May - 3)
    expect(rangeStart.getDate()).toBe(1);
    expect(rangeEnd.getFullYear()).toBe(2026);
    expect(rangeEnd.getMonth()).toBe(4); // May 2026
    expect(rangeEnd.getDate()).toBe(31);
    expandSpy.mockRestore();

    // Before May 17 (day 16), both card items sit on day 17 so cumulative is 0
    expect(result.series[15].currentCumulative).toBe(0);
    // On May 17 (day 17), recurring (100) + shifted Apr 12 one-off (50) = 150
    expect(result.series[16].currentCumulative).toBe(150);
    expect(result.currentMtd).toBe(150);
    // Prior month Apr 17 had 100 (Apr 12 shifted to May 17, so only rec-card on Apr 17)
    expect(result.series[15].priorCumulative).toBe(0);
    expect(result.series[16].priorCumulative).toBe(100);
    expect(result.priorMtd).toBe(100);
    // 3-month avg at day 20: (Feb 100 + Mar 100 + Apr 100) / 3 = 100
    expect(result.avg3mMtd).toBe(100);
  });

  it('clamps shorter prior months cleanly (Mar vs Feb 28, Mar vs leap Feb 29, May vs Apr 30)', () => {
    // 1) Non-leap Mar 2026 (31d) vs Feb 2026 (28d)
    const mar2026 = computeSpendingPace({
      transactions: [
        makeTx({ id: 'f1', type: 'expense', amount: 200, date: '2026-02-10' }),
        makeTx({ id: 'f2', type: 'daily', amount: 150, date: '2026-02-28' }),
        makeTx({ id: 'm1', type: 'daily', amount: 100, date: '2026-03-31' }),
      ],
      monthDate: new Date(2026, 2, 15, 12, 0, 0), // Mar 2026
      today: new Date(2026, 2, 31, 12, 0, 0),
    });

    expect(mar2026.daysInMonth).toBe(31);
    expect(mar2026.series[27].priorCumulative).toBe(350); // Day 28
    expect(mar2026.series[28].priorCumulative).toBe(350); // Day 29 clamped to Feb 28 (never 0)
    expect(mar2026.series[29].priorCumulative).toBe(350); // Day 30 clamped to Feb 28
    expect(mar2026.series[30].priorCumulative).toBe(350); // Day 31 clamped to Feb 28
    expect(mar2026.priorMtd).toBe(350);

    // 2) Leap-year Mar 2024 (31d) vs Feb 2024 (29d)
    const mar2024 = computeSpendingPace({
      transactions: [
        makeTx({ id: 'lf1', type: 'expense', amount: 100, date: '2024-02-15' }),
        makeTx({ id: 'lf2', type: 'daily', amount: 80, date: '2024-02-29' }),
      ],
      monthDate: new Date(2024, 2, 1, 12, 0, 0), // Mar 2024
      today: new Date(2024, 2, 31, 12, 0, 0),
    });

    expect(mar2024.series[27].priorCumulative).toBe(100); // Day 28
    expect(mar2024.series[28].priorCumulative).toBe(180); // Day 29 includes leap-day Feb 29
    expect(mar2024.series[29].priorCumulative).toBe(180); // Day 30 clamped to Feb 29
    expect(mar2024.series[30].priorCumulative).toBe(180); // Day 31 clamped to Feb 29

    // 3) May 2026 (31d) vs Apr 2026 (30d)
    const may2026 = computeSpendingPace({
      transactions: [
        makeTx({ id: 'a1', type: 'expense', amount: 400, date: '2026-04-30' }),
        makeTx({ id: 'm1', type: 'expense', amount: 300, date: '2026-05-10' }),
      ],
      monthDate: new Date(2026, 4, 1, 12, 0, 0), // May 2026
      today: new Date(2026, 4, 31, 12, 0, 0),
    });

    expect(may2026.series[28].priorCumulative).toBe(0); // Day 29
    expect(may2026.series[29].priorCumulative).toBe(400); // Day 30
    expect(may2026.series[30].priorCumulative).toBe(400); // Day 31 clamped to Apr 30
    expect(may2026.priorMtd).toBe(400);
  });

  it('computes 3-month rolling average in rounded cents and handles zero-baseline prior month', () => {
    // Odd-cent average: (1.00 + 1.01 + 1.01) = 302 cents / 3 = 100.66 -> 101 cents = 1.01
    // Also prior month has 0 spending through day 10 -> deltaPercent null, status 'near'
    const zeroPrior = computeSpendingPace({
      transactions: [
        makeTx({ id: 'm2', type: 'daily', amount: 1.01, date: '2026-03-05' }),
        makeTx({ id: 'm3', type: 'daily', amount: 1.01, date: '2026-02-05' }),
        makeTx({ id: 'm0', type: 'daily', amount: 50, date: '2026-05-03' }),
        // Prior month spend happens AFTER elapsedDay (day 20 > day 10)
        makeTx({ id: 'm1-late', type: 'daily', amount: 200, date: '2026-04-20' }),
      ],
      monthDate: new Date(2026, 4, 1, 12, 0, 0), // May 2026
      today: new Date(2026, 4, 10, 12, 0, 0), // Day 10
    });

    expect(zeroPrior.hasActivity).toBe(true);
    expect(zeroPrior.currentMtd).toBe(50);
    expect(zeroPrior.priorMtd).toBe(0);
    expect(zeroPrior.deltaAmount).toBe(50);
    expect(zeroPrior.deltaPercent).toBeNull();
    expect(zeroPrior.status).toBe('near');
    // avg3mMtd = Math.round((0 + 101 + 101) / 3) = Math.round(67.33) = 67 cents = 0.67
    expect(zeroPrior.avg3mMtd).toBe(0.67);

    // Non-zero prior month rounding: (100 + 101 + 101) / 3 = 100.66 -> 101 cents = 1.01
    const avgRounding = computeSpendingPace({
      transactions: [
        makeTx({ id: 'm1', type: 'daily', amount: 1.0, date: '2026-04-05' }),
        makeTx({ id: 'm2', type: 'daily', amount: 1.01, date: '2026-03-05' }),
        makeTx({ id: 'm3', type: 'daily', amount: 1.01, date: '2026-02-05' }),
      ],
      monthDate: new Date(2026, 4, 1, 12, 0, 0),
      today: new Date(2026, 4, 10, 12, 0, 0),
    });
    expect(avgRounding.avg3mMtd).toBe(1.01);
  });

  it('classifies exact 0.95 / 1.00 / 1.05 / 1.06 pace thresholds accurately', () => {
    const evalRatio = (currentAmount: number, priorAmount: number) =>
      computeSpendingPace({
        transactions: [
          makeTx({ id: 'cur', type: 'daily', amount: currentAmount, date: '2026-05-05' }),
          makeTx({ id: 'pri', type: 'daily', amount: priorAmount, date: '2026-04-05' }),
        ],
        monthDate: new Date(2026, 4, 1, 12, 0, 0),
        today: new Date(2026, 4, 15, 12, 0, 0),
      });

    const at95 = evalRatio(95, 100);
    expect(at95.status).toBe('under');
    expect(at95.deltaPercent).toBe(-5);

    const at100 = evalRatio(100, 100);
    expect(at100.status).toBe('near');
    expect(at100.deltaPercent).toBe(0);

    const at105 = evalRatio(105, 100);
    expect(at105.status).toBe('near');
    expect(at105.deltaPercent).toBe(5);

    const at106 = evalRatio(106, 100);
    expect(at106.status).toBe('over');
    expect(at106.deltaPercent).toBe(6);
  });

  it('handles future months and past months properly', () => {
    const txs = [
      makeTx({ id: 'a1', type: 'expense', amount: 120, date: '2026-04-10' }),
      makeTx({ id: 'm1', type: 'expense', amount: 180, date: '2026-05-12' }),
      makeTx({ id: 'j1', type: 'expense', amount: 300, date: '2026-06-05' }),
    ];

    const future = computeSpendingPace({
      transactions: txs,
      monthDate: new Date(2026, 5, 1, 12, 0, 0), // June 2026
      today: new Date(2026, 4, 15, 12, 0, 0), // May 2026
    });

    expect(future.isFutureMonth).toBe(true);
    expect(future.isPastMonth).toBe(false);
    expect(future.isCurrentMonth).toBe(false);
    expect(future.elapsedDay).toBe(0);
    expect(future.hasActivity).toBe(false);
    expect(future.series).toHaveLength(30);
    expect(future.series.every((pt) => pt.currentCumulative === null)).toBe(true);
    expect(future.deltaPercent).toBeNull();
    expect(future.status).toBe('near');

    const past = computeSpendingPace({
      transactions: txs,
      monthDate: new Date(2026, 3, 1, 12, 0, 0), // April 2026
      today: new Date(2026, 4, 15, 12, 0, 0), // May 2026
    });

    expect(past.isPastMonth).toBe(true);
    expect(past.isFutureMonth).toBe(false);
    expect(past.elapsedDay).toBe(30);
    expect(past.hasActivity).toBe(true);
    expect(past.series.every((pt) => pt.currentCumulative !== null)).toBe(true);
    expect(past.currentMtd).toBe(120);
  });

  it('preserves local calendar days across UTC midnight and -03:00 timezone timestamps', () => {
    const result = computeSpendingPace({
      transactions: [
        // UTC midnight on May 1 must land on May 1 (not Apr 30 in -03:00)
        makeTx({ id: 'tz1', type: 'daily', amount: 40, date: '2026-05-01T00:00:00.000Z' }),
        // Late evening -03:00 on May 10 must land on May 10 (not May 11 UTC)
        makeTx({ id: 'tz2', type: 'daily', amount: 60, date: '2026-05-10T23:30:00-03:00' }),
        // UTC midnight on Apr 30 must land on Apr 30
        makeTx({ id: 'tz3', type: 'expense', amount: 80, date: '2026-04-30T00:00:00.000Z' }),
      ],
      monthDate: '2026-05-01T00:00:00.000Z',
      today: '2026-05-10T00:00:00.000Z',
    });

    expect(result.monthKey).toBe('2026-05');
    expect(result.elapsedDay).toBe(10);
    expect(result.series[0].currentCumulative).toBe(40);
    expect(result.series[9].currentCumulative).toBe(100);
    expect(result.currentMtd).toBe(100);
    // Prior month Apr 30 is after day 10, so prior at day 10 is 0 and at day 30 is 80
    expect(result.series[9].priorCumulative).toBe(0);
    expect(result.series[29].priorCumulative).toBe(80);
  });

  it('guards cumulative cent overflow (5e13 + 5e13), 1e16/1e308, and 3-month average near MAX_SAFE_INTEGER', () => {
    const result = computeSpendingPace({
      transactions: [
        // Two 5e13 entries -> 5e15 + 5e15 = 1e16 cents > Number.MAX_SAFE_INTEGER
        makeTx({ id: 'big1', type: 'expense', amount: 5e13, date: '2026-05-01' }),
        makeTx({ id: 'big2', type: 'expense', amount: 5e13, date: '2026-05-02' }),
        // Prior 3 months all saturated at MAX_SAFE_INTEGER cents
        makeTx({ id: 'p1a', type: 'expense', amount: 5e13, date: '2026-04-01' }),
        makeTx({ id: 'p1b', type: 'expense', amount: 5e13, date: '2026-04-02' }),
        makeTx({ id: 'p2a', type: 'expense', amount: 5e13, date: '2026-03-01' }),
        makeTx({ id: 'p2b', type: 'expense', amount: 5e13, date: '2026-03-02' }),
        makeTx({ id: 'p3a', type: 'expense', amount: 5e13, date: '2026-02-01' }),
        makeTx({ id: 'p3b', type: 'expense', amount: 5e13, date: '2026-02-02' }),
        // Unsafe single amounts ignored completely
        makeTx({ id: 'u1', type: 'expense', amount: 1e16, date: '2026-05-01' }),
        makeTx({ id: 'u2', type: 'expense', amount: 1e308, date: '2026-05-01' }),
        makeTx({ id: 'u3', type: 'expense', amount: '' as unknown as number, date: '2026-05-01' }),
        makeTx({ id: 'u4', type: 'expense', amount: true as unknown as number, date: '2026-05-01' }),
        makeTx({ id: 'u5', type: 'expense', amount: 0.004, date: '2026-05-01' }),
      ],
      monthDate: '2026-05-15',
      today: '2026-05-10',
    });

    const maxSafeAmount = Number.MAX_SAFE_INTEGER / 100;
    expect(Number.isSafeInteger(Math.round(result.currentMtd * 100))).toBe(true);
    expect(result.currentMtd).toBe(maxSafeAmount);
    expect(result.priorMtd).toBe(maxSafeAmount);
    expect(result.avg3mMtd).toBe(maxSafeAmount);
    expect(result.deltaAmount).toBe(0);
    expect(result.deltaPercent).toBe(0);
    expect(Number.isFinite(result.axisMax)).toBe(true);
    expect(result.axisMax).toBeGreaterThanOrEqual(result.maxValue);
  });

  it('rolls January cleanly back into Oct/Nov/Dec of the prior year (including Jan 31 anchor)', () => {
    const result = computeSpendingPace({
      transactions: [
        makeTx({ id: 'oct', type: 'expense', amount: 300, date: '2025-10-05' }),
        makeTx({ id: 'nov', type: 'daily', amount: 0, date: '2025-11-05' }),
        makeTx({ id: 'dec', type: 'credit', amount: 600, date: '2025-12-05' }),
        makeTx({ id: 'jan', type: 'daily', amount: 450, date: '2026-01-05' }),
        // Day 31 in Dec & Oct vs Nov (30d)
        makeTx({ id: 'dec31', type: 'expense', amount: 150, date: '2025-12-31' }),
        makeTx({ id: 'nov30', type: 'expense', amount: 90, date: '2025-11-30' }),
        makeTx({ id: 'oct31', type: 'expense', amount: 60, date: '2025-10-31' }),
      ],
      monthDate: '2026-01-31',
      today: '2026-01-31',
    });

    expect(result.monthKey).toBe('2026-01');
    expect(result.priorMonthKey).toBe('2025-12');
    expect(result.daysInMonth).toBe(31);
    expect(result.elapsedDay).toBe(31);
    expect(result.currentMtd).toBe(450);
    expect(result.priorMtd).toBe(750);
    // Day 10: (Dec 600 + Nov 0 + Oct 300) / 3 = 300 (averages over all 3 months including zero month)
    expect(result.series[9].avg3mCumulative).toBe(300);
    // Day 31: Nov clamps to day 30 (90); (Dec 750 + Nov 90 + Oct 360) / 3 = 400
    expect(result.avg3mMtd).toBe(400);
  });

  it('pre-filters non-positive, invalid, non-outflow, deleted, and calcSaldos=false items before recurrence expansion', () => {
    const expandSpy = vi.spyOn(recurrence, 'expandRecurringTransactions');
    const tags: Tag[] = [makeTag({ id: 'excl', name: 'Excluded', calcSaldos: false })];

    computeSpendingPace({
      transactions: [
        makeTx({ id: 'keep', type: 'daily', amount: 25, date: '2026-05-02', isRecurring: true, recurringFrequency: 'monthly' }),
        makeTx({ id: 'zero', type: 'expense', amount: 0, date: '2026-05-02', isRecurring: true, recurringFrequency: 'monthly' }),
        makeTx({ id: 'neg', type: 'expense', amount: -50, date: '2026-05-02', isRecurring: true, recurringFrequency: 'monthly' }),
        makeTx({ id: 'nan', type: 'expense', amount: Number.NaN, date: '2026-05-02' }),
        makeTx({ id: 'inf', type: 'expense', amount: Number.POSITIVE_INFINITY, date: '2026-05-02' }),
        makeTx({ id: 'big', type: 'expense', amount: 1e16, date: '2026-05-02' }),
        makeTx({ id: 'inc', type: 'income', amount: 1000, date: '2026-05-02' }),
        makeTx({ id: 'sav', type: 'savings', amount: 500, date: '2026-05-02' }),
        makeTx({ id: 'del', type: 'expense', amount: 100, date: '2026-05-02', deletedAt: '2026-05-03' }),
        makeTx({ id: 'tag-off', type: 'expense', amount: 100, date: '2026-05-02', tagId: 'excl' }),
      ],
      tags,
      monthDate: '2026-05-01',
      today: '2026-05-10',
    });

    expect(expandSpy).toHaveBeenCalledTimes(1);
    const passed = expandSpy.mock.calls[0][0];
    expect(passed.map((tx) => tx.id)).toEqual(['keep']);
    expandSpy.mockRestore();

    // When everything is filtered out, expandRecurringTransactions is skipped completely
    const skipSpy = vi.spyOn(recurrence, 'expandRecurringTransactions');
    const emptyRes = computeSpendingPace({
      transactions: [makeTx({ id: 'zero', type: 'expense', amount: 0, date: '2026-05-02' })],
      monthDate: '2026-05-01',
      today: '2026-05-10',
    });
    expect(skipSpy).not.toHaveBeenCalled();
    expect(emptyRes.hasActivity).toBe(false);
    skipSpy.mockRestore();
  });

  it('normalizes -0 deltaPercent to +0 and handles elapsedDay=1, m2-only activity, deleted cards, and invalid dates', () => {
    // Slightly under prior month: -0.1% rounds to -0 in raw JS Math.round
    const negZero = computeSpendingPace({
      transactions: [
        makeTx({ id: 'c', type: 'daily', amount: 99.9, date: '2026-05-01' }),
        makeTx({ id: 'p', type: 'daily', amount: 100, date: '2026-04-01' }),
      ],
      monthDate: '2026-05-01',
      today: '2026-05-01',
    });
    expect(negZero.elapsedDay).toBe(1);
    expect(Object.is(negZero.deltaPercent, 0)).toBe(true);
    expect(negZero.status).toBe('near');
    expect(negZero.series[0].currentCumulative).toBe(99.9);
    expect(negZero.series[1].currentCumulative).toBeNull();

    // m2-only activity: hasActivity is true, maxValue/axisMax are 0, yAxisTicks is [0]
    const m2Only = computeSpendingPace({
      transactions: [makeTx({ id: 'm2', type: 'expense', amount: 120, date: '2026-03-05' })],
      monthDate: '2026-05-01',
      today: '2026-05-10',
    });
    expect(m2Only.hasActivity).toBe(true);
    expect(m2Only.currentMtd).toBe(0);
    expect(m2Only.priorMtd).toBe(0);
    expect(m2Only.avg3mMtd).toBe(40);
    expect(m2Only.deltaPercent).toBeNull();
    expect(m2Only.maxValue).toBe(0);
    expect(m2Only.axisMax).toBe(0);
    expect(m2Only.yAxisTicks).toEqual([0]);

    // Soft-deleted card does NOT shift purchase date
    const deletedCard = computeSpendingPace({
      transactions: [
        makeTx({ id: 'dc', type: 'credit', cardId: 'old', amount: 80, date: '2026-04-15' }),
      ],
      creditCards: [makeCard({ id: 'old', name: 'Old', closingDay: 10, dueDay: 17, deletedAt: '2026-04-20' })],
      monthDate: '2026-05-01',
      today: '2026-05-20',
    });
    expect(deletedCard.currentMtd).toBe(0);
    expect(deletedCard.priorMtd).toBe(80);

    // Invalid monthDate / today fall back safely without NaN
    const invalidDates = computeSpendingPace({
      transactions: [],
      monthDate: 'not-a-date',
      today: new Date(Number.NaN),
    });
    expect(invalidDates.monthKey).toMatch(/^\d{4}-\d{2}$/);
    expect(invalidDates.daysInMonth).toBeGreaterThanOrEqual(28);
  });

  it('keeps end-of-day UTC (T23:59:59.999Z) and start-of-day UTC (T00:00:00.000Z) pinned to their calendar day', () => {
    const result = computeSpendingPace({
      transactions: [
        makeTx({ id: 'apr-eod', type: 'expense', amount: 70, date: '2026-04-30T23:59:59.999Z' }),
        makeTx({ id: 'may-sod', type: 'daily', amount: 30, date: '2026-05-01T00:00:00.000Z' }),
        makeTx({ id: 'may-eod-brt', type: 'daily', amount: 50, date: '2026-05-10T23:59:59.999-03:00' }),
        makeTx({ id: 'may-eod-utc', type: 'daily', amount: 20, date: '2026-05-10T23:59:59.999Z' }),
      ],
      monthDate: '2026-05-01T23:59:59.999Z',
      today: '2026-05-10T00:00:00.000Z',
    });

    expect(result.series[0].currentCumulative).toBe(30);
    expect(result.series[9].currentCumulative).toBe(100);
    expect(result.series[9].priorCumulative).toBe(0);
    expect(result.series[29].priorCumulative).toBe(70);
  });

  it('distinguishes strict threshold boundaries just above 0.95 and 1.05', () => {
    const at9501 = computeSpendingPace({
      transactions: [
        makeTx({ id: 'c', type: 'daily', amount: 95.01, date: '2026-05-05' }),
        makeTx({ id: 'p', type: 'daily', amount: 100, date: '2026-04-05' }),
      ],
      monthDate: '2026-05-01',
      today: '2026-05-10',
    });
    expect(at9501.status).toBe('near');

    const at10501 = computeSpendingPace({
      transactions: [
        makeTx({ id: 'c', type: 'daily', amount: 105.01, date: '2026-05-05' }),
        makeTx({ id: 'p', type: 'daily', amount: 100, date: '2026-04-05' }),
      ],
      monthDate: '2026-05-01',
      today: '2026-05-10',
    });
    expect(at10501.status).toBe('over');
    expect(at10501.deltaPercent).toBe(5);
  });
});

describe('pace.* translations parity', () => {
  const EXPECTED_KEYS = [
    'pace.section_title',
    'pace.subtitle_day',
    'pace.subtitle_full',
    'pace.legend_current',
    'pace.legend_prior',
    'pace.avg_3m_label',
    'pace.status_under',
    'pace.status_near',
    'pace.status_over',
    'pace.no_baseline',
    'pace.delta_vs_prior',
    'pace.empty_title',
    'pace.empty_body',
    'pace.future_body',
    'pace.a11y_chart',
  ] as const;

  it('has matching non-empty PT and EN keys and matching interpolation placeholders', () => {
    const ptKeys = Object.keys(translations.pt)
      .filter((k) => k.startsWith('pace.'))
      .sort();
    const enKeys = Object.keys(translations.en)
      .filter((k) => k.startsWith('pace.'))
      .sort();

    expect(ptKeys).toEqual(enKeys);
    expect(ptKeys).toEqual([...EXPECTED_KEYS].sort());

    const extractPlaceholders = (str: string) =>
      [...str.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

    for (const key of EXPECTED_KEYS) {
      const ptVal = translations.pt[key];
      const enVal = translations.en[key];
      expect(typeof ptVal).toBe('string');
      expect(typeof enVal).toBe('string');
      expect(ptVal.trim().length).toBeGreaterThan(0);
      expect(enVal.trim().length).toBeGreaterThan(0);
      expect(extractPlaceholders(ptVal)).toEqual(extractPlaceholders(enVal));
    }
  });
});
