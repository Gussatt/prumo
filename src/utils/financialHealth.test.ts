import { describe, expect, it } from 'vitest';
import type { CreditCard, Transaction } from '../db/db';
import { translations } from '../context/translations';
import { buildCreditCardsOverview } from './creditCardCycle';
import { computeFinancialHealthScore } from './financialHealth';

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

describe('computeFinancialHealthScore', () => {
  const anchorToday = '2026-05-10';

  it('returns no_data when account is completely empty (even with dailyAllowance set)', () => {
    const result = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      creditCardsOverview: null,
      saldosTransactions: [],
      dailyAllowance: 50,
      today: anchorToday,
    });

    expect(result.score).toBeNull();
    expect(result.band).toBe('no_data');
    expect(result.weakestPillar).toBeNull();
    expect(result.tipKey).toBeNull();
    expect(result.availableCount).toBe(0);
    expect(result.todayKey).toBe(anchorToday);
    expect(result.pillars.every((p) => !p.available && p.score === null)).toBe(true);
  });

  it('ignores soft-deleted transactions when determining cash runway availability', () => {
    const result = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({
          id: 'deleted-tx',
          type: 'income',
          amount: 5000,
          date: '2026-05-01',
          deletedAt: '2026-05-02T12:00:00.000Z',
        }),
      ],
      today: anchorToday,
    });

    expect(result.pillarsById.cash_runway.available).toBe(false);
    expect(result.score).toBeNull();
    expect(result.band).toBe('no_data');
  });

  it('re-normalizes weights across available pillars when credit limits are unconfigured', () => {
    const result = computeFinancialHealthScore({
      income: 5000,
      costOfLiving: 2500, // 50% -> 100
      savedIncome: 5000,
      savedTotal: 500, // 10% -> 50
      overallUtilizationPercent: null, // unconfigured -> unavailable
      saldosTransactions: [
        makeTx({ id: 'inc-1', type: 'income', amount: 5000, date: '2026-05-01' }),
      ],
      dailyAllowance: 50, // 5000 - 29*50 > 0 -> 100
      today: anchorToday,
    });

    expect(result.pillarsById.credit_utilization.available).toBe(false);
    expect(result.pillarsById.credit_utilization.normalizedWeight).toBe(0);
    expect(result.availableCount).toBe(3);

    // (100 + 50 + 100) / 3 = 83.33 -> 83
    expect(result.score).toBe(83);
    expect(result.band).toBe('excellent');
    expect(result.weakestPillar).toBe('savings_rate');
    expect(result.tipKey).toBe('savings_rate');
    expect(result.pillarsById.savings_rate.normalizedWeight).toBe(33);
    expect(result.pillarsById.expense_ratio.normalizedWeight).toBe(33);
    expect(result.pillarsById.cash_runway.normalizedWeight).toBe(33);
  });

  it('scores credit utilization tiers accurately (0%, 25%, 50%, 95%, >100%)', () => {
    const scoreForUtil = (util: number | null) =>
      computeFinancialHealthScore({
        income: 0,
        costOfLiving: 0,
        savedIncome: 0,
        savedTotal: 0,
        overallUtilizationPercent: util,
        saldosTransactions: [],
        today: anchorToday,
      }).pillarsById.credit_utilization;

    expect(scoreForUtil(null).available).toBe(false);
    expect(scoreForUtil(0).score).toBe(100);
    expect(scoreForUtil(10).score).toBe(100);
    expect(scoreForUtil(25).score).toBe(85);
    expect(scoreForUtil(30).score).toBe(80);
    expect(scoreForUtil(50).score).toBe(57);
    expect(scoreForUtil(95).score).toBe(6);
    expect(scoreForUtil(100).score).toBe(0);
    expect(scoreForUtil(135).score).toBe(0);
  });

  it('integrates with buildCreditCardsOverview for credit utilization pillar', () => {
    const card = makeCard({ id: 'c1', name: 'Nubank', closingDay: 15, dueDay: 22 });
    const txs = [
      makeTx({ id: 'c-tx1', type: 'credit', cardId: 'c1', amount: 250, date: '2026-05-05' }),
    ];
    const overview = buildCreditCardsOverview({
      creditCards: [card],
      transactions: txs,
      today: anchorToday,
      limitsByCardId: { c1: 1000 }, // 25% utilization -> score 85
    });

    const result = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      creditCardsOverview: overview,
      saldosTransactions: [],
      today: anchorToday,
    });

    const pillar = result.pillarsById.credit_utilization;
    expect(pillar.available).toBe(true);
    expect(pillar.ratioPercent).toBe(25);
    expect(pillar.score).toBe(85);
    expect(pillar.primaryAmount).toBe(250);
    expect(pillar.secondaryAmount).toBe(1000);
  });

  it('computes 30-day cash runway for day 0 negative, day 12 negative, 30 days positive, and empty', () => {
    // 1. Day 0 negative
    const day0Neg = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'exp-0', type: 'expense', amount: 150, date: anchorToday }),
      ],
      today: anchorToday,
    });
    expect(day0Neg.pillarsById.cash_runway.available).toBe(true);
    expect(day0Neg.pillarsById.cash_runway.runwayDays).toBe(0);
    expect(day0Neg.pillarsById.cash_runway.score).toBe(0);
    expect(day0Neg.pillarsById.cash_runway.firstNegativeDateKey).toBe('2026-05-10');
    expect(day0Neg.pillarsById.cash_runway.firstNegativeBalance).toBe(-150);

    // 2. Day 12 negative: start with 550, dailyAllowance 50 -> days 1..11 subtract 11*50 = 550 (balance 0), day 12 = -50
    const day12Neg = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'inc-0', type: 'income', amount: 550, date: anchorToday }),
      ],
      dailyAllowance: 50,
      today: anchorToday,
    });
    expect(day12Neg.pillarsById.cash_runway.available).toBe(true);
    expect(day12Neg.pillarsById.cash_runway.runwayDays).toBe(12);
    expect(day12Neg.pillarsById.cash_runway.score).toBe(40);
    expect(day12Neg.pillarsById.cash_runway.firstNegativeDateKey).toBe('2026-05-22');
    expect(day12Neg.pillarsById.cash_runway.firstNegativeBalance).toBe(-50);

    // 3. 30 days positive
    const full30 = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'inc-big', type: 'income', amount: 3000, date: anchorToday }),
      ],
      dailyAllowance: 50,
      today: anchorToday,
    });
    expect(full30.pillarsById.cash_runway.available).toBe(true);
    expect(full30.pillarsById.cash_runway.runwayDays).toBe(30);
    expect(full30.pillarsById.cash_runway.score).toBe(100);
    expect(full30.pillarsById.cash_runway.firstNegativeDateKey).toBeNull();
  });

  it('handles income === 0 && costOfLiving > 0 as score 0 (available), while empty/expense-only skips savings_rate', () => {
    const result = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 800,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [],
      today: anchorToday,
    });

    expect(result.pillarsById.savings_rate.available).toBe(false);
    expect(result.pillarsById.expense_ratio.available).toBe(true);
    expect(result.pillarsById.expense_ratio.score).toBe(0);
    expect(result.pillarsById.expense_ratio.ratioPercent).toBeNull();
    expect(result.score).toBe(0);
    expect(result.band).toBe('critical');
    expect(result.weakestPillar).toBe('expense_ratio');
  });

  it('handles savedIncome <= 0 && savedTotal > 0 cleanly without NaN or scoring 0', () => {
    const result = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 600,
      saldosTransactions: [],
      today: anchorToday,
    });

    expect(result.pillarsById.savings_rate.available).toBe(true);
    expect(result.pillarsById.savings_rate.score).toBe(100);
    expect(result.pillarsById.savings_rate.ratioPercent).toBeNull();
    expect(result.score).toBe(100);
    expect(result.band).toBe('excellent');
  });

  it('scales expense ratio across <=50%, 50-100%, and >100% smoothly', () => {
    const scoreForCost = (costOfLiving: number) =>
      computeFinancialHealthScore({
        income: 1000,
        costOfLiving,
        savedIncome: 0,
        savedTotal: 0,
        saldosTransactions: [],
        today: anchorToday,
      }).pillarsById.expense_ratio.score;

    expect(scoreForCost(400)).toBe(100);
    expect(scoreForCost(500)).toBe(100);
    expect(scoreForCost(750)).toBe(60);
    expect(scoreForCost(1000)).toBe(20);
    expect(scoreForCost(1250)).toBe(10);
    expect(scoreForCost(1500)).toBe(0);
    expect(scoreForCost(2200)).toBe(0);
  });

  it('applies deterministic weakest-pillar tie-break order and all_strong tip', () => {
    // All 4 tied at 0 -> cash_runway wins
    const allTiedLow = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 1800, // 0
      savedIncome: 1000,
      savedTotal: 0, // 0
      overallUtilizationPercent: 110, // 0
      saldosTransactions: [
        makeTx({ id: 'neg', type: 'expense', amount: 100, date: anchorToday }),
      ], // 0
      today: anchorToday,
    });
    expect(allTiedLow.weakestPillar).toBe('cash_runway');
    expect(allTiedLow.tipKey).toBe('cash_runway');
    expect(allTiedLow.band).toBe('critical');

    // cash_runway strong (100), expense_ratio & credit_utilization & savings_rate tied at 80 -> expense_ratio wins
    const tieAfterRunway = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 625, // 62.5% -> 100 - (0.125/0.5)*80 = 80
      savedIncome: 1000,
      savedTotal: 160, // 16% -> 80
      overallUtilizationPercent: 30, // 80
      saldosTransactions: [
        makeTx({ id: 'pos', type: 'income', amount: 2000, date: anchorToday }),
      ],
      today: anchorToday,
    });
    expect(tieAfterRunway.pillarsById.expense_ratio.score).toBe(80);
    expect(tieAfterRunway.pillarsById.credit_utilization.score).toBe(80);
    expect(tieAfterRunway.pillarsById.savings_rate.score).toBe(80);
    expect(tieAfterRunway.weakestPillar).toBe('expense_ratio');
    expect(tieAfterRunway.tipKey).toBe('expense_ratio');

    // credit_utilization & savings_rate tied at 80, others 100 -> credit_utilization wins
    const tieCreditVsSavings = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 400, // 100
      savedIncome: 1000,
      savedTotal: 160, // 80
      overallUtilizationPercent: 30, // 80
      saldosTransactions: [
        makeTx({ id: 'pos', type: 'income', amount: 2000, date: anchorToday }),
      ],
      today: anchorToday,
    });
    expect(tieCreditVsSavings.weakestPillar).toBe('credit_utilization');

    // All available >= 90 -> tipKey === 'all_strong'
    const allStrong = computeFinancialHealthScore({
      income: 5000,
      costOfLiving: 2000, // 100
      savedIncome: 5000,
      savedTotal: 950, // 19% -> 95
      overallUtilizationPercent: 15, // 95
      saldosTransactions: [
        makeTx({ id: 'pos', type: 'income', amount: 5000, date: anchorToday }),
      ], // 100
      today: anchorToday,
    });
    expect(allStrong.score).toBe(98);
    expect(allStrong.band).toBe('excellent');
    expect(allStrong.tipKey).toBe('all_strong');
  });

  it('guards against NaN, Infinity, negative inputs, and floating-point drift', () => {
    const weird = computeFinancialHealthScore({
      income: Number.NaN,
      costOfLiving: Number.POSITIVE_INFINITY,
      savedIncome: Number.NEGATIVE_INFINITY,
      savedTotal: Number.NaN,
      overallUtilizationPercent: Number.NaN,
      dailyAllowance: Number.NaN,
      saldosTransactions: [
        makeTx({ id: 'nan-tx', type: 'income', amount: Number.NaN, date: anchorToday }),
      ],
      today: anchorToday,
    });

    expect(Number.isNaN(weird.score)).toBe(false);
    expect(weird.score).toBe(100); // only cash_runway has active tx with 0 balance -> non-negative 30d
    for (const pillar of weird.pillars) {
      if (pillar.score !== null) {
        expect(Number.isFinite(pillar.score)).toBe(true);
      }
    }

    // Floating point 0.1 + 0.2 check: 200.00000000000003 / 1000 = 20% -> exact 100
    const floatSafe = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 500.00000000000006,
      savedIncome: 1000,
      savedTotal: 200.00000000000003,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(floatSafe.pillarsById.savings_rate.score).toBe(100);
    expect(floatSafe.pillarsById.expense_ratio.score).toBe(100);
    expect(floatSafe.score).toBe(100);
  });

  it('maintains exact health.* translation key and placeholder parity between pt and en', () => {
    const ptHealthKeys = Object.keys(translations.pt)
      .filter((k) => k.startsWith('health.'))
      .sort();
    const enHealthKeys = Object.keys(translations.en)
      .filter((k) => k.startsWith('health.'))
      .sort();

    expect(ptHealthKeys.length).toBeGreaterThan(20);
    expect(ptHealthKeys).toEqual(enHealthKeys);

    const placeholderRegex = /\{[a-zA-Z0-9_]+\}/g;
    for (const key of ptHealthKeys) {
      const ptVal = (translations.pt as Record<string, string>)[key];
      const enVal = (translations.en as Record<string, string>)[key];
      expect(typeof ptVal).toBe('string');
      expect(typeof enVal).toBe('string');
      expect(ptVal.trim().length).toBeGreaterThan(0);
      expect(enVal.trim().length).toBeGreaterThan(0);

      const ptVars = (ptVal.match(placeholderRegex) ?? []).sort();
      const enVars = (enVal.match(placeholderRegex) ?? []).sort();
      expect(ptVars).toEqual(enVars);
    }
  });
});
