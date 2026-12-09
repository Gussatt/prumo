import { describe, expect, it } from 'vitest';
import type { Tag, Transaction } from '../db/db';
import { computeMonthlySpendingInsights } from './spendingInsights';

function makeTag(overrides: Partial<Tag> & { id: string; name: string }): Tag {
  return {
    color: '#F59E0B',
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

describe('computeMonthlySpendingInsights', () => {
  it('returns clean zeroed output for empty state with no target', () => {
    const res = computeMonthlySpendingInsights({
      transactions: [],
      tags: [],
      monthDate: new Date(2026, 4, 15, 12, 0, 0),
      dailyAllowance: 0,
      today: new Date(2026, 4, 15, 12, 0, 0),
    });

    expect(res.period).toBe('current');
    expect(res.daysInMonth).toBe(31);
    expect(res.elapsedDays).toBe(15);
    expect(res.remainingDays).toBe(16);
    expect(res.remainingUnloggedDays).toBe(16);
    expect(res.hasSpendingActivity).toBe(false);

    expect(res.burnRate).toEqual({
      status: 'no_target',
      dailyAllowance: 0,
      monthlyDailyTarget: 0,
      realizedDailyTotal: 0,
      scheduledFutureDailyTotal: 0,
      dailyBurnRate: 0,
      projectedMonthlyDaily: 0,
      projectedVariance: null,
      paceRatio: null,
      safeDailySpend: null,
      budgetExhausted: false,
      projectedTotalSpend: 0,
    });

    expect(res.monthComparison.available).toBe(false);
    expect(res.monthComparison.direction).toBe('none');
    expect(res.monthComparison.deltaPercent).toBeNull();
    expect(res.spendingMix.total).toBe(0);
    expect(res.tagBreakdown).toEqual([]);
    expect(res.topTags).toEqual([]);
    expect(res.otherTagsCount).toBe(0);
    expect(res.otherTagsTotal).toBe(0);
    expect(res.largestOutflow).toBeNull();
  });

  it('classifies current month burn rate as on_track when paceRatio <= 1.0 (including exact 100%)', () => {
    const today = new Date(2026, 3, 10, 12, 0, 0); // April (30 days), day 10
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'd1', type: 'daily', amount: 500, date: '2026-04-05' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 50,
      today,
    });

    expect(res.burnRate.status).toBe('on_track');
    expect(res.burnRate.dailyBurnRate).toBe(50);
    expect(res.burnRate.monthlyDailyTarget).toBe(1500);
    expect(res.burnRate.projectedMonthlyDaily).toBe(1500);
    expect(res.burnRate.projectedVariance).toBe(0);
    expect(res.burnRate.paceRatio).toBe(1);
    expect(res.burnRate.safeDailySpend).toBe(50);
    expect(res.burnRate.budgetExhausted).toBe(false);
  });

  it('classifies current month burn rate as caution when 1.0 < paceRatio <= 1.15', () => {
    const today = new Date(2026, 3, 10, 12, 0, 0); // April (30 days), day 10
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'd1', type: 'daily', amount: 550, date: '2026-04-05' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 50,
      today,
    });

    expect(res.burnRate.status).toBe('caution');
    expect(res.burnRate.dailyBurnRate).toBe(55);
    expect(res.burnRate.paceRatio).toBe(1.1);
    expect(res.burnRate.projectedMonthlyDaily).toBe(1650);
    expect(res.burnRate.projectedVariance).toBe(150);
    expect(res.burnRate.safeDailySpend).toBe(47.5);
    expect(res.burnRate.budgetExhausted).toBe(false);
  });

  it('classifies current month burn rate as over_budget when paceRatio > 1.15 and when budgetExhausted', () => {
    const today = new Date(2026, 3, 10, 12, 0, 0); // April (30 days), day 10
    const overPace = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'd1', type: 'daily', amount: 600, date: '2026-04-05' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 50,
      today,
    });

    expect(overPace.burnRate.status).toBe('over_budget');
    expect(overPace.burnRate.paceRatio).toBe(1.2);
    expect(overPace.burnRate.budgetExhausted).toBe(false);
    expect(overPace.burnRate.safeDailySpend).toBe(45);

    const exhausted = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'd1', type: 'daily', amount: 1550, date: '2026-04-05' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 50,
      today,
    });

    expect(exhausted.burnRate.status).toBe('over_budget');
    expect(exhausted.burnRate.budgetExhausted).toBe(true);
    expect(exhausted.burnRate.safeDailySpend).toBe(0);
  });

  it('excludes pre-entered future daily transactions from current burn rate and avoids double-counting unlogged days', () => {
    const today = new Date(2026, 3, 10, 12, 0, 0); // April (30 days), day 10 -> 20 future days
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'real', type: 'daily', amount: 400, date: '2026-04-08' }),
        makeTx({ id: 'future1', type: 'daily', amount: 100, date: '2026-04-20' }),
        makeTx({ id: 'future2', type: 'daily', amount: 50, date: '2026-04-20' }), // same future day
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 50, // target = 1500
      today,
    });

    expect(res.remainingDays).toBe(20);
    expect(res.remainingUnloggedDays).toBe(19); // day 20 has real daily tx
    expect(res.burnRate.realizedDailyTotal).toBe(400);
    expect(res.burnRate.scheduledFutureDailyTotal).toBe(150);
    expect(res.burnRate.dailyBurnRate).toBe(40); // 400 / 10, not inflated by future 150
    // projected = 400 + 150 + 40 * 19 = 1310
    expect(res.burnRate.projectedMonthlyDaily).toBe(1310);
    expect(res.burnRate.projectedVariance).toBe(-190);
    expect(res.burnRate.status).toBe('on_track');
    // remaining budget = 1500 - 400 - 150 = 950 across 19 unlogged days = 50.00
    expect(res.burnRate.safeDailySpend).toBe(50);
  });

  it('floors safeDailySpend to integer cents and returns null on the final day of the month', () => {
    // Remaining budget = 1000.00 - 0 = 1000.00 across 3 remaining unlogged days -> 333.333... -> 333.33
    const day27 = new Date(2026, 3, 27, 12, 0, 0); // April (30 days), 3 days remaining
    const resFloor = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'd1', type: 'daily', amount: 500, date: '2026-04-10' }),
      ],
      tags: [],
      monthDate: day27,
      dailyAllowance: 50, // monthly target = 1500, remaining = 1000 across 3 days
      today: day27,
    });
    expect(resFloor.remainingUnloggedDays).toBe(3);
    expect(resFloor.burnRate.safeDailySpend).toBe(333.33);
    expect(resFloor.burnRate.safeDailySpend! * 3).toBeLessThanOrEqual(1000);

    // Final day of April (day 30) -> remainingUnloggedDays = 0 -> safeDailySpend = null
    const day30 = new Date(2026, 3, 30, 12, 0, 0);
    const resLastDay = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'd1', type: 'daily', amount: 1500, date: '2026-04-30' }),
      ],
      tags: [],
      monthDate: day30,
      dailyAllowance: 50,
      today: day30,
    });
    expect(resLastDay.remainingDays).toBe(0);
    expect(resLastDay.remainingUnloggedDays).toBe(0);
    expect(resLastDay.burnRate.safeDailySpend).toBeNull();
    expect(resLastDay.burnRate.budgetExhausted).toBe(false);
    expect(resLastDay.burnRate.status).toBe('on_track');
  });

  it('handles Day 1 of current month with zero daily spend cleanly (no_activity)', () => {
    const day1 = new Date(2026, 4, 1, 12, 0, 0); // May (31 days), day 1
    const res = computeMonthlySpendingInsights({
      transactions: [],
      tags: [],
      monthDate: day1,
      dailyAllowance: 60, // monthly target = 1860, remaining = 30 days -> floor(1860/30) = 62
      today: day1,
    });

    expect(res.elapsedDays).toBe(1);
    expect(res.remainingUnloggedDays).toBe(30);
    expect(res.burnRate.status).toBe('no_activity');
    expect(res.burnRate.dailyBurnRate).toBe(0);
    expect(res.burnRate.projectedMonthlyDaily).toBe(0);
    expect(res.burnRate.safeDailySpend).toBe(62);
  });

  it('computes past month actuals and full-month MoM comparison without extrapolation', () => {
    const today = new Date(2026, 5, 10, 12, 0, 0); // June 2026
    const pastMonth = new Date(2026, 4, 1, 12, 0, 0); // May 2026 (31 days)
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'apr1', type: 'expense', amount: 2000, date: '2026-04-05' }),
        makeTx({ id: 'apr2', type: 'daily', amount: 500, date: '2026-04-28' }),
        makeTx({ id: 'may1', type: 'expense', amount: 1800, date: '2026-05-05' }),
        makeTx({ id: 'may2', type: 'daily', amount: 930, date: '2026-05-18' }),
      ],
      tags: [],
      monthDate: pastMonth,
      dailyAllowance: 40, // May target = 1240
      today,
    });

    expect(res.period).toBe('past');
    expect(res.elapsedDays).toBe(31);
    expect(res.remainingDays).toBe(0);
    expect(res.remainingUnloggedDays).toBe(0);
    expect(res.burnRate.realizedDailyTotal).toBe(930);
    expect(res.burnRate.projectedMonthlyDaily).toBe(930);
    expect(res.burnRate.dailyBurnRate).toBe(30); // 930 / 31
    expect(res.burnRate.projectedVariance).toBe(-310); // 930 - 1240
    expect(res.burnRate.safeDailySpend).toBeNull();
    expect(res.burnRate.status).toBe('on_track');
    expect(res.burnRate.projectedTotalSpend).toBe(2730);

    expect(res.monthComparison.available).toBe(true);
    expect(res.monthComparison.isPaceAdjusted).toBe(false);
    expect(res.monthComparison.cutoffDay).toBe(31);
    expect(res.monthComparison.currentAmount).toBe(2730);
    expect(res.monthComparison.previousAmount).toBe(2500);
    expect(res.monthComparison.deltaAmount).toBe(230);
    expect(res.monthComparison.deltaPercent).toBe(9.2);
    expect(res.monthComparison.direction).toBe('up');
  });

  it('computes future month scheduled forecast and disables MoM comparison', () => {
    const today = new Date(2026, 4, 10, 12, 0, 0); // May 2026
    const futureMonth = new Date(2026, 5, 1, 12, 0, 0); // June 2026 (30 days)
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'jun-rent', type: 'expense', amount: 2000, date: '2026-06-05' }),
        makeTx({ id: 'jun-daily', type: 'daily', amount: 120, date: '2026-06-15' }),
      ],
      tags: [],
      monthDate: futureMonth,
      dailyAllowance: 50, // 29 unlogged days * 50 = 1450 + 120 = 1570
      today,
    });

    expect(res.period).toBe('future');
    expect(res.elapsedDays).toBe(0);
    expect(res.remainingDays).toBe(30);
    expect(res.remainingUnloggedDays).toBe(29);
    expect(res.burnRate.status).toBe('future');
    expect(res.burnRate.realizedDailyTotal).toBe(0);
    expect(res.burnRate.scheduledFutureDailyTotal).toBe(120);
    expect(res.burnRate.dailyBurnRate).toBe(0);
    expect(res.burnRate.projectedMonthlyDaily).toBe(1570);
    expect(res.burnRate.projectedVariance).toBe(70); // 1570 - 1500
    expect(res.burnRate.safeDailySpend).toBeNull();
    expect(res.burnRate.projectedTotalSpend).toBe(3570); // 2000 + 1570

    expect(res.monthComparison.available).toBe(false);
    expect(res.monthComparison.direction).toBe('none');
    expect(res.monthComparison.deltaPercent).toBeNull();
  });

  it('computes matched-window MTD MoM comparison in current month (ignoring late prior-month spend)', () => {
    const today = new Date(2026, 11, 9, 12, 0, 0); // Dec 9, 2026
    const res = computeMonthlySpendingInsights({
      transactions: [
        // Prior month Nov 1-9 = 1000, Nov 25 = 5000 (should be ignored in MTD window!)
        makeTx({ id: 'nov-early', type: 'expense', amount: 1000, date: '2026-11-05' }),
        makeTx({ id: 'nov-late', type: 'expense', amount: 5000, date: '2026-11-25' }),
        // Current month Dec 1-9 = 800, Dec 20 = 2000 (future scheduled, ignored in MTD window!)
        makeTx({ id: 'dec-early', type: 'expense', amount: 800, date: '2026-12-03' }),
        makeTx({ id: 'dec-future', type: 'expense', amount: 2000, date: '2026-12-20' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 0,
      today,
    });

    expect(res.monthComparison.available).toBe(true);
    expect(res.monthComparison.isPaceAdjusted).toBe(true);
    expect(res.monthComparison.cutoffDay).toBe(9);
    expect(res.monthComparison.currentAmount).toBe(800);
    expect(res.monthComparison.previousAmount).toBe(1000);
    expect(res.monthComparison.deltaAmount).toBe(-200);
    expect(res.monthComparison.deltaPercent).toBe(-20);
    expect(res.monthComparison.direction).toBe('down');
    expect(res.monthComparison.previousMonthDate.getFullYear()).toBe(2026);
    expect(res.monthComparison.previousMonthDate.getMonth()).toBe(10); // November
  });

  it('clamps previous month window safely for unequal month lengths (Mar 31 vs Feb 28 and leap year Feb 29)', () => {
    const mar31NonLeap = new Date(2026, 2, 31, 12, 0, 0); // Mar 31, 2026 -> Feb 2026 has 28 days
    const nonLeap = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'feb28', type: 'daily', amount: 200, date: '2026-02-28' }),
        makeTx({ id: 'mar31', type: 'daily', amount: 250, date: '2026-03-31' }),
      ],
      tags: [],
      monthDate: mar31NonLeap,
      dailyAllowance: 0,
      today: mar31NonLeap,
    });
    expect(nonLeap.monthComparison.currentAmount).toBe(250);
    expect(nonLeap.monthComparison.previousAmount).toBe(200);
    expect(nonLeap.monthComparison.deltaPercent).toBe(25);
    expect(nonLeap.monthComparison.previousMonthDate.getMonth()).toBe(1); // Feb

    const mar31Leap = new Date(2028, 2, 31, 12, 0, 0); // Mar 31, 2028 -> Feb 2028 has 29 days
    const leap = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'feb29', type: 'daily', amount: 400, date: '2028-02-29' }),
        makeTx({ id: 'mar31', type: 'daily', amount: 300, date: '2028-03-31' }),
      ],
      tags: [],
      monthDate: mar31Leap,
      dailyAllowance: 0,
      today: mar31Leap,
    });
    expect(leap.monthComparison.previousAmount).toBe(400);
    expect(leap.monthComparison.currentAmount).toBe(300);
    expect(leap.monthComparison.deltaPercent).toBe(-25);
    expect(leap.monthComparison.direction).toBe('down');
  });

  it('handles MoM zero baseline (new), flat (<1%), up, and down directions without Infinity/NaN', () => {
    const today = new Date(2026, 4, 20, 12, 0, 0);

    const newRes = computeMonthlySpendingInsights({
      transactions: [makeTx({ id: 'may1', type: 'credit', amount: 300, date: '2026-05-10' })],
      tags: [],
      monthDate: today,
      dailyAllowance: 0,
      today,
    });
    expect(newRes.monthComparison.available).toBe(true);
    expect(newRes.monthComparison.direction).toBe('new');
    expect(newRes.monthComparison.deltaPercent).toBeNull();
    expect(newRes.monthComparison.deltaAmount).toBe(300);

    const flatRes = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'apr1', type: 'expense', amount: 1000, date: '2026-04-05' }),
        makeTx({ id: 'may1', type: 'expense', amount: 1005, date: '2026-05-05' }), // +0.5%
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 0,
      today,
    });
    expect(flatRes.monthComparison.deltaPercent).toBe(0.5);
    expect(flatRes.monthComparison.direction).toBe('flat');
  });

  it('expands recurring transactions cleanly across both current and previous months', () => {
    const today = new Date(2026, 4, 20, 12, 0, 0); // May 20, 2026
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({
          id: 'rent',
          type: 'expense',
          amount: 1500,
          date: '2026-01-05',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
        }),
        makeTx({
          id: 'coffee',
          type: 'daily',
          amount: 20,
          date: '2026-04-01',
          isRecurring: true,
          recurringFrequency: 'weekly',
          recurringIndefinite: true,
        }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 0,
      today,
    });

    // Weekly starting Apr 1 (Wed):
    // Apr 1..20: Apr 1, 8, 15 -> 3 occurrences = 60 (+ rent 1500 = 1560)
    // May 1..20: May 6, 13, 20 -> 3 occurrences = 60 (+ rent 1500 = 1560)
    // May full month: May 6, 13, 20, 27 -> 4 occurrences = 80 (+ rent 1500 = 1580)
    expect(res.spendingMix.fixed.amount).toBe(1500);
    expect(res.spendingMix.variable.amount).toBe(80);
    expect(res.burnRate.realizedDailyTotal).toBe(60);
    expect(res.burnRate.scheduledFutureDailyTotal).toBe(20);
    expect(res.monthComparison.currentAmount).toBe(1560);
    expect(res.monthComparison.previousAmount).toBe(1560);
    expect(res.monthComparison.deltaPercent).toBe(0);
    expect(res.monthComparison.direction).toBe('flat');
  });

  it('respects calcCustoVida and calcDiarioMedio tag calculation flags independently', () => {
    const today = new Date(2026, 4, 10, 12, 0, 0);
    const onlyDailyFlagTag = makeTag({
      id: 't-daily-only',
      name: 'OnlyDaily',
      calcCustoVida: false,
      calcDiarioMedio: true,
    });
    const onlyCostFlagTag = makeTag({
      id: 't-cost-only',
      name: 'OnlyCost',
      calcCustoVida: true,
      calcDiarioMedio: false,
    });

    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({
          id: 'tx1',
          type: 'daily',
          amount: 200,
          date: '2026-05-05',
          tagId: 't-daily-only',
        }),
        makeTx({
          id: 'tx2',
          type: 'daily',
          amount: 300,
          date: '2026-05-06',
          tagId: 't-cost-only',
        }),
      ],
      tags: [onlyDailyFlagTag, onlyCostFlagTag],
      monthDate: today,
      dailyAllowance: 50,
      today,
    });

    // Burn-rate uses calcDiarioMedio -> only tx1 (200)
    expect(res.burnRate.realizedDailyTotal).toBe(200);
    expect(res.burnRate.dailyBurnRate).toBe(20);

    // Cost-of-living metrics (mix, tags, MoM, largestOutflow) use calcCustoVida -> only tx2 (300)
    expect(res.spendingMix.total).toBe(300);
    expect(res.spendingMix.variable.amount).toBe(300);
    expect(res.tagBreakdown).toHaveLength(1);
    expect(res.tagBreakdown[0].tagId).toBe('t-cost-only');
    expect(res.monthComparison.currentAmount).toBe(300);
    expect(res.largestOutflow?.sourceId).toBe('tx2');
  });

  it('excludes income and savings transactions from all spending metrics', () => {
    const today = new Date(2026, 4, 15, 12, 0, 0);
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'inc', type: 'income', amount: 8000, date: '2026-05-05' }),
        makeTx({ id: 'sav', type: 'savings', amount: 2000, date: '2026-05-06' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 50,
      today,
    });

    expect(res.hasSpendingActivity).toBe(false);
    expect(res.spendingMix.total).toBe(0);
    expect(res.burnRate.realizedDailyTotal).toBe(0);
    expect(res.burnRate.projectedTotalSpend).toBe(0);
    expect(res.tagBreakdown).toEqual([]);
    expect(res.largestOutflow).toBeNull();
    expect(res.monthComparison.available).toBe(false);
  });

  it('merges untagged and deleted/orphaned tagIds, sorts deterministically, and splits topTags + others', () => {
    const today = new Date(2026, 4, 20, 12, 0, 0);
    const tags: Tag[] = [
      makeTag({ id: 't-housing', name: 'Moradia', color: '#D6455D' }),
      makeTag({ id: 't-food', name: 'Alimentação', color: '#F59E0B' }),
      makeTag({ id: 't-beta', name: 'Beta', color: '#2563EB' }),
      makeTag({ id: 't-alpha', name: 'Alpha', color: '#10B981' }),
      makeTag({ id: 't-leisure', name: 'Lazer', color: '#8B5CF6' }),
    ];

    const res = computeMonthlySpendingInsights({
      transactions: [
        // Moradia: 1000 (1 tx)
        makeTx({ id: 'x1', type: 'expense', amount: 1000, date: '2026-05-05', tagId: 't-housing' }),
        // Alimentação: 500 (2 txs) -> beats 500 (1 tx)
        makeTx({ id: 'x2', type: 'daily', amount: 250, date: '2026-05-06', tagId: 't-food' }),
        makeTx({ id: 'x3', type: 'daily', amount: 250, date: '2026-05-07', tagId: 't-food' }),
        // Alpha & Beta tied at 500 (1 tx each) -> Alpha before Beta
        makeTx({ id: 'x4', type: 'credit', amount: 500, date: '2026-05-08', tagId: 't-beta' }),
        makeTx({ id: 'x5', type: 'credit', amount: 500, date: '2026-05-09', tagId: 't-alpha' }),
        // Untagged ('' + deleted tag 't-deleted'): 500 (1 + 1 = 2 txs) -> ties with Alimentação on amount & count -> named tag beats untagged!
        makeTx({ id: 'x6', type: 'daily', amount: 300, date: '2026-05-10', tagId: '' }),
        makeTx({ id: 'x7', type: 'daily', amount: 200, date: '2026-05-11', tagId: 't-deleted' }),
        // Lazer: 100
        makeTx({ id: 'x8', type: 'credit', amount: 100, date: '2026-05-12', tagId: 't-leisure' }),
        // Prior month Alimentação for window delta check
        makeTx({ id: 'prev-food', type: 'daily', amount: 200, date: '2026-04-06', tagId: 't-food' }),
      ],
      tags,
      monthDate: today,
      dailyAllowance: 0,
      today,
      topTagsLimit: 4,
    });

    // Expected order:
    // 1. Moradia (1000, 1)
    // 2. Alimentação (500, 2, named)
    // 3. Untagged (500, 2, untagged)
    // 4. Alpha (500, 1, 'alpha')
    // 5. Beta (500, 1, 'beta')
    // 6. Lazer (100, 1)
    expect(res.tagBreakdown.map((b) => b.tagName ?? 'UNTAGGED')).toEqual([
      'Moradia',
      'Alimentação',
      'UNTAGGED',
      'Alpha',
      'Beta',
      'Lazer',
    ]);

    const untagged = res.tagBreakdown[2];
    expect(untagged.isUntagged).toBe(true);
    expect(untagged.tagId).toBeNull();
    expect(untagged.amount).toBe(500);
    expect(untagged.transactionCount).toBe(2);

    const food = res.tagBreakdown[1];
    expect(food.previousWindowAmount).toBe(200);
    expect(food.windowDeltaAmount).toBe(300);

    expect(res.topTags).toHaveLength(4);
    expect(res.otherTagsCount).toBe(2);
    expect(res.otherTagsTotal).toBe(600); // Beta 500 + Lazer 100
  });

  it('computes spendingMix (fixed/variable/card) totals and share percentages', () => {
    const today = new Date(2026, 4, 20, 12, 0, 0);
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'e1', type: 'expense', amount: 500, date: '2026-05-05' }),
        makeTx({ id: 'd1', type: 'daily', amount: 300, date: '2026-05-06' }),
        makeTx({ id: 'c1', type: 'credit', amount: 200, date: '2026-05-07' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: 0,
      today,
    });

    expect(res.spendingMix).toEqual({
      fixed: { amount: 500, sharePercent: 50 },
      variable: { amount: 300, sharePercent: 30 },
      card: { amount: 200, sharePercent: 20 },
      total: 1000,
    });
  });

  it('selects largestOutflow with deterministic tie-breaking (earliest dateKey, then sourceId ASC)', () => {
    const today = new Date(2026, 4, 20, 12, 0, 0);
    const tag = makeTag({ id: 't1', name: 'Casa' });

    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'b-tx', type: 'expense', amount: 800, date: '2026-05-10', tagId: 't1', description: 'B' }),
        makeTx({ id: 'a-tx', type: 'credit', amount: 800, date: '2026-05-10', tagId: 't1', description: 'A' }),
        makeTx({ id: 'c-tx', type: 'expense', amount: 800, date: '2026-05-12', tagId: 't1', description: 'C' }),
        makeTx({ id: 'small', type: 'daily', amount: 50, date: '2026-05-01', description: 'Small' }),
      ],
      tags: [tag],
      monthDate: today,
      dailyAllowance: 0,
      today,
    });

    expect(res.largestOutflow).toEqual({
      sourceId: 'a-tx',
      description: 'A',
      amount: 800,
      type: 'credit',
      dateKey: '2026-05-10',
      tagId: 't1',
      tagName: 'Casa',
    });
  });

  it('preserves integer-cent precision (0.1 + 0.2 === 0.3, no -0) and handles invalid amounts & dates safely', () => {
    const today = new Date(2026, 4, 15, 12, 0, 0);
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'c1', type: 'daily', amount: 0.1, date: '2026-05-02' }),
        makeTx({ id: 'c2', type: 'daily', amount: 0.2, date: '2026-05-03' }),
        makeTx({ id: 'bad-neg', type: 'expense', amount: -50, date: '2026-05-04' }),
        makeTx({ id: 'bad-nan', type: 'credit', amount: Number.NaN, date: '2026-05-05' }),
        makeTx({ id: 'bad-date', type: 'expense', amount: 999, date: 'not-a-date' }),
      ],
      tags: [],
      monthDate: today,
      dailyAllowance: Number.NaN,
      today,
    });

    expect(res.spendingMix.total).toBe(0.3);
    expect(res.burnRate.realizedDailyTotal).toBe(0.3);
    expect(Object.is(res.monthComparison.deltaAmount, -0)).toBe(false);
    expect(res.burnRate.status).toBe('no_target');

    // Invalid monthDate / today fallback without throwing
    const fallback = computeMonthlySpendingInsights({
      transactions: [],
      tags: [],
      monthDate: new Date(NaN),
      dailyAllowance: -10,
      today: new Date(NaN),
    });
    expect(fallback.period).toBe('current');
    expect(fallback.burnRate.dailyAllowance).toBe(0);
  });

  it('handles UTC midnight ISO strings timezone-safely without shifting across month boundaries', () => {
    const today = new Date(2026, 4, 15, 12, 0, 0); // May 2026
    const res = computeMonthlySpendingInsights({
      transactions: [
        makeTx({ id: 'iso-may1', type: 'expense', amount: 400, date: '2026-05-01T00:00:00.000Z' }),
        makeTx({ id: 'key-may1', type: 'daily', amount: 100, date: '2026-05-01' }),
        makeTx({ id: 'iso-apr1', type: 'expense', amount: 250, date: '2026-04-01T00:00:00.000Z' }),
      ],
      tags: [],
      monthDate: new Date(2026, 4, 1, 12, 0, 0),
      dailyAllowance: 0,
      today,
    });

    expect(res.spendingMix.total).toBe(500);
    expect(res.spendingMix.fixed.amount).toBe(400);
    expect(res.spendingMix.variable.amount).toBe(100);
    expect(res.largestOutflow?.dateKey).toBe('2026-05-01');
    expect(res.monthComparison.currentAmount).toBe(500);
    expect(res.monthComparison.previousAmount).toBe(250);
    expect(res.monthComparison.deltaPercent).toBe(100);
  });
});
