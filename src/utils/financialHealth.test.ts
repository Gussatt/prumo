import { describe, expect, it } from 'vitest';
import type { CreditCard, Transaction } from '../db/db';
import { translations } from '../context/translations';
import { buildCreditCardsOverview } from './creditCardCycle';
import {
  computeFinancialHealthScore,
  resolveHealthBandColors,
  resolveHealthPillarAccent,
  type FinancialHealthBand,
  type HealthColorPalette,
} from './financialHealth';
import { getHexRelativeLuminance } from './spendingCharts';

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
    expect(ptHealthKeys).not.toContain('health.subtitle_score');
  });

  it('guards against 1e16 and 1e308 overflows without NaN, Infinity, or false 0/100 scores', () => {
    // 1e16 preserves exact proportions via safeRatio
    const huge16 = computeFinancialHealthScore({
      income: 1e16,
      costOfLiving: 7.5e15, // 75% -> 60
      savedIncome: 1e16,
      savedTotal: 2e15, // 20% -> 100
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(huge16.pillarsById.expense_ratio.ratioPercent).toBe(75);
    expect(huge16.pillarsById.expense_ratio.score).toBe(60);
    expect(huge16.pillarsById.savings_rate.ratioPercent).toBe(20);
    expect(huge16.pillarsById.savings_rate.score).toBe(100);
    expect(huge16.score).toBe(80);

    // 1e308 equal numerator/denominator -> ratio 100%, never NaN
    const hugeEqual = computeFinancialHealthScore({
      income: 1e308,
      costOfLiving: 1e308,
      savedIncome: 1e308,
      savedTotal: 1e308,
      creditCardsOverview: {
        overallUtilizationPercent: 1e308,
        configuredLimitActiveBalance: 1e308,
        totalConfiguredLimit: 1e308,
      },
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(hugeEqual.pillarsById.savings_rate.score).toBe(100);
    expect(hugeEqual.pillarsById.savings_rate.ratioPercent).toBe(100);
    expect(hugeEqual.pillarsById.expense_ratio.score).toBe(20);
    expect(hugeEqual.pillarsById.expense_ratio.ratioPercent).toBe(100);
    expect(hugeEqual.pillarsById.credit_utilization.score).toBe(0);
    expect(Number.isFinite(hugeEqual.pillarsById.credit_utilization.ratioPercent)).toBe(true);
    for (const pillar of hugeEqual.pillars) {
      if (pillar.primaryAmount !== null) expect(Number.isFinite(pillar.primaryAmount)).toBe(true);
      if (pillar.secondaryAmount !== null) expect(Number.isFinite(pillar.secondaryAmount)).toBe(true);
    }

    // savedTotal = 1e308 vs savedIncome = 1 must score 100 (not 0 via clampScore(Infinity))
    const hugeSavedVsTinyIncome = computeFinancialHealthScore({
      income: 1,
      costOfLiving: 1e308,
      savedIncome: 1,
      savedTotal: 1e308,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(hugeSavedVsTinyIncome.pillarsById.savings_rate.score).toBe(100);
    expect(Number.isFinite(hugeSavedVsTinyIncome.pillarsById.savings_rate.ratioPercent)).toBe(true);
    expect(hugeSavedVsTinyIncome.pillarsById.expense_ratio.score).toBe(0);
    expect(Number.isFinite(hugeSavedVsTinyIncome.pillarsById.expense_ratio.ratioPercent)).toBe(true);

    // -Infinity balance from huge expense tx or huge dailyAllowance must be detected as negative, never 100
    const hugeExpenseRunway = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'huge-exp', type: 'expense', amount: 1e308, date: anchorToday }),
      ],
      today: anchorToday,
    });
    expect(hugeExpenseRunway.pillarsById.cash_runway.runwayDays).toBe(0);
    expect(hugeExpenseRunway.pillarsById.cash_runway.score).toBe(0);
    expect(Number.isFinite(hugeExpenseRunway.pillarsById.cash_runway.firstNegativeBalance)).toBe(true);
    expect(Number.isFinite(hugeExpenseRunway.pillarsById.cash_runway.minProjectedBalance)).toBe(true);

    const hugeAllowanceRunway = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'small-inc', type: 'income', amount: 100, date: anchorToday }),
      ],
      dailyAllowance: 1e308,
      today: anchorToday,
    });
    expect(hugeAllowanceRunway.pillarsById.cash_runway.runwayDays).toBe(1);
    expect(Number.isFinite(hugeAllowanceRunway.pillarsById.cash_runway.firstNegativeBalance)).toBe(true);

    // Cancelling +1e308 and -1e308 txs produce NaN inside computeDailyLedger; health must sanitize to finite numbers
    const cancellingHuge = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'pos-huge', type: 'income', amount: 1e308, date: anchorToday }),
        makeTx({ id: 'neg-huge', type: 'expense', amount: 1e308, date: anchorToday }),
      ],
      today: anchorToday,
    });
    expect(Number.isFinite(cancellingHuge.pillarsById.cash_runway.primaryAmount)).toBe(true);
    expect(Number.isFinite(cancellingHuge.pillarsById.cash_runway.secondaryAmount)).toBe(true);
    expect(Number.isFinite(cancellingHuge.pillarsById.cash_runway.minProjectedBalance)).toBe(true);
  });

  it('handles savings_rate and expense_ratio negative, >100%, and boundary values', () => {
    // Negative savedTotal with positive income clamps to 0%, score 0
    const negSaved = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 1000,
      savedTotal: -200,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(negSaved.pillarsById.savings_rate.available).toBe(true);
    expect(negSaved.pillarsById.savings_rate.score).toBe(0);
    expect(negSaved.pillarsById.savings_rate.ratioPercent).toBe(0);
    expect(negSaved.pillarsById.savings_rate.primaryAmount).toBe(0);

    // Negative savedTotal with 0 income is unavailable
    const negSavedNoInc = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: -200,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(negSavedNoInc.pillarsById.savings_rate.available).toBe(false);

    // >100% savings rate caps score at 100 while preserving ratioPercent
    const overSaved = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 1000,
      savedTotal: 1500,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(overSaved.pillarsById.savings_rate.ratioPercent).toBe(150);
    expect(overSaved.pillarsById.savings_rate.score).toBe(100);

    // Boundary at 20% and 18%/17.8% (90 vs 89 for all_strong)
    const savedAt = (savedTotal: number) =>
      computeFinancialHealthScore({
        income: 0,
        costOfLiving: 0,
        savedIncome: 1000,
        savedTotal,
        saldosTransactions: [],
        today: anchorToday,
      }).pillarsById.savings_rate.score;
    expect(savedAt(200)).toBe(100);
    expect(savedAt(190)).toBe(95);
    expect(savedAt(179.9)).toBe(90);
    expect(savedAt(178)).toBe(89);

    // Negative costOfLiving clamps to 0
    const negCostWithInc = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: -300,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(negCostWithInc.pillarsById.expense_ratio.score).toBe(100);
    expect(negCostWithInc.pillarsById.expense_ratio.ratioPercent).toBe(0);

    const negCostNoInc = computeFinancialHealthScore({
      income: 0,
      costOfLiving: -300,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(negCostNoInc.pillarsById.expense_ratio.available).toBe(false);
  });

  it('handles credit_utilization floating-point boundaries and malformed runtime inputs', () => {
    const scoreUtil = (util: unknown) =>
      computeFinancialHealthScore({
        income: 0,
        costOfLiving: 0,
        savedIncome: 0,
        savedTotal: 0,
        overallUtilizationPercent: util as number | null,
        saldosTransactions: [],
        today: anchorToday,
      }).pillarsById.credit_utilization;

    expect(scoreUtil(29.999).score).toBe(80);
    expect(scoreUtil(30).score).toBe(80);
    expect(scoreUtil(30.001).score).toBe(80);
    expect(scoreUtil(99.999).score).toBe(0);
    expect(scoreUtil(100).score).toBe(0);
    expect(scoreUtil(100.001).score).toBe(0);
    expect(scoreUtil(-5).score).toBe(100);
    expect(scoreUtil(-5).ratioPercent).toBe(0);
    expect(scoreUtil(Number.POSITIVE_INFINITY).available).toBe(false);
    expect(scoreUtil('').available).toBe(false);
    expect(scoreUtil(false).available).toBe(false);

    // Explicit overview null takes precedence over fallbackPercent
    const explicitNullOverview = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      creditCardsOverview: {
        overallUtilizationPercent: null,
        configuredLimitActiveBalance: 0,
        totalConfiguredLimit: 0,
      },
      overallUtilizationPercent: 25,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(explicitNullOverview.pillarsById.credit_utilization.available).toBe(false);
  });

  it('handles cash_runway timezone safety, future-only txs, day-29 vs day-30 boundary, leap year, and card cycle shifting', () => {
    // UTC midnight ISO string must stay on 2026-05-10 even in BRT (America/Sao_Paulo)
    const tzSafe = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'exp-today', type: 'expense', amount: 25, date: '2026-05-10T00:00:00.000Z' }),
      ],
      today: '2026-05-10T00:00:00.000Z',
    });
    expect(tzSafe.todayKey).toBe('2026-05-10');
    expect(tzSafe.pillarsById.cash_runway.runwayDays).toBe(0);
    expect(tzSafe.pillarsById.cash_runway.firstNegativeDateKey).toBe('2026-05-10');

    // Day 29 negative (within [day 0 .. day 29]) vs Day 30 negative (outside window)
    const day29Neg = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'inc-0', type: 'income', amount: 100, date: '2026-05-10' }),
        makeTx({ id: 'exp-29', type: 'expense', amount: 101, date: '2026-06-08' }), // day 29
      ],
      today: '2026-05-10',
    });
    expect(day29Neg.pillarsById.cash_runway.runwayDays).toBe(29);
    expect(day29Neg.pillarsById.cash_runway.score).toBe(97);
    expect(day29Neg.pillarsById.cash_runway.firstNegativeDateKey).toBe('2026-06-08');

    const day30Outside = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'inc-0', type: 'income', amount: 100, date: '2026-05-10' }),
        makeTx({ id: 'exp-30', type: 'expense', amount: 101, date: '2026-06-09' }), // day 30
      ],
      today: '2026-05-10',
    });
    expect(day30Outside.pillarsById.cash_runway.runwayDays).toBe(30);
    expect(day30Outside.pillarsById.cash_runway.score).toBe(100);
    expect(day30Outside.pillarsById.cash_runway.firstNegativeDateKey).toBeNull();

    // Leap year Feb 2028: 2028-02-15 + 29 days = 2028-03-15
    const leapNeg = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'leap-exp', type: 'expense', amount: 50, date: '2028-03-15' }),
      ],
      today: '2028-02-15',
    });
    expect(leapNeg.pillarsById.cash_runway.runwayDays).toBe(29);
    expect(leapNeg.pillarsById.cash_runway.firstNegativeDateKey).toBe('2028-03-15');

    // Future-only expense inside 30d window
    const futureExp = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [
        makeTx({ id: 'fut-exp', type: 'expense', amount: 100, date: '2026-05-25' }),
      ],
      today: '2026-05-10',
    });
    expect(futureExp.pillarsById.cash_runway.available).toBe(true);
    expect(futureExp.pillarsById.cash_runway.runwayDays).toBe(15);
    expect(futureExp.pillarsById.cash_runway.score).toBe(50);

    // Credit card purchase shifted past 30-day window does not trigger false runway drop
    const card = makeCard({ id: 'c1', name: 'Visa', closingDay: 5, dueDay: 20 });
    const shiftedPastWindow = computeFinancialHealthScore({
      income: 0,
      costOfLiving: 0,
      savedIncome: 0,
      savedTotal: 0,
      creditCards: [card],
      saldosTransactions: [
        makeTx({ id: 'inc-0', type: 'income', amount: 100, date: '2026-05-10' }),
        // Purchased May 10 (> closingDay 5) -> enters June cycle, due June 20 (> 2026-06-08)
        makeTx({ id: 'cc-exp', type: 'credit', cardId: 'c1', amount: 500, date: '2026-05-10' }),
      ],
      today: '2026-05-10',
    });
    expect(shiftedPastWindow.pillarsById.cash_runway.runwayDays).toBe(30);
    expect(shiftedPastWindow.pillarsById.cash_runway.score).toBe(100);

    // Invalid today string falls back safely to a valid YYYY-MM-DD key
    const invalidToday = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 400,
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [],
      today: '2026-02-30',
    });
    expect(invalidToday.todayKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('re-normalizes weights cleanly for 1, 2, 3, and 4 pillars and enforces exact 90 vs 89 all_strong threshold', () => {
    const one = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 500, // 100
      savedIncome: 0,
      savedTotal: 0,
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(one.availableCount).toBe(1);
    expect(one.pillarsById.expense_ratio.normalizedWeight).toBe(100);
    expect(one.score).toBe(100);
    expect(one.tipKey).toBe('all_strong');

    const two = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 500, // 100
      savedIncome: 1000,
      savedTotal: 100, // 50
      saldosTransactions: [],
      today: anchorToday,
    });
    expect(two.availableCount).toBe(2);
    expect(two.pillarsById.expense_ratio.normalizedWeight).toBe(50);
    expect(two.pillarsById.savings_rate.normalizedWeight).toBe(50);
    expect(two.score).toBe(75);
    expect(two.band).toBe('good');
    expect(two.tipKey).toBe('savings_rate');

    // All 4 at exactly 90 -> all_strong
    const allAt90 = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 562.5, // 56.25% -> 100 - (0.0625/0.5)*80 = 90
      savedIncome: 1000,
      savedTotal: 180, // 18% -> 90
      overallUtilizationPercent: 20, // 90
      saldosTransactions: [
        makeTx({ id: 'inc-0', type: 'income', amount: 100, date: '2026-05-10' }),
        makeTx({ id: 'exp-27', type: 'expense', amount: 200, date: '2026-06-06' }), // day 27 -> 27/30 = 90
      ],
      today: '2026-05-10',
    });
    expect(allAt90.availableCount).toBe(4);
    expect(allAt90.pillars.every((p) => p.normalizedWeight === 25 && p.score === 90)).toBe(true);
    expect(allAt90.tipKey).toBe('all_strong');

    // One pillar at 89 breaks all_strong even if overall score is 97
    const oneAt89 = computeFinancialHealthScore({
      income: 1000,
      costOfLiving: 400, // 100
      savedIncome: 1000,
      savedTotal: 178, // 89
      overallUtilizationPercent: 0, // 100
      saldosTransactions: [
        makeTx({ id: 'inc-0', type: 'income', amount: 5000, date: '2026-05-10' }),
      ], // 100
      today: '2026-05-10',
    });
    expect(oneAt89.score).toBe(97);
    expect(oneAt89.tipKey).toBe('savings_rate');
  });
});

describe('FinancialHealth WCAG AA contrast across all 10 themes', () => {
  const contrastRatio = (fgHex: string, bgHex: string): number => {
    const fg = getHexRelativeLuminance(fgHex);
    const bg = getHexRelativeLuminance(bgHex);
    if (fg === null || bg === null) return 0;
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  };

  const themePalettes: { name: string; isDark: boolean; palette: HealthColorPalette }[] = [
    {
      name: 'mango/light',
      isDark: false,
      palette: {
        surface: '#F5EFE6', cardBg: '#FFFFFF', textSecondary: '#5C524A', textMuted: '#746A61',
        balanceHealthy: '#FDE68A', balanceGood: '#FEF3C7', balanceWarning: '#FEF08A', balanceCritical: '#FECDD3',
        balanceText: '#1F1A17', green: '#D97706', greenDark: '#FBBF24', brand: '#F59E0B', amber: '#F59E0B',
        red: '#F43F5E', redDark: '#FB7185',
      },
    },
    {
      name: 'mango/dark',
      isDark: true,
      palette: {
        surface: '#26211D', cardBg: '#211C19', textSecondary: '#D1C7BD', textMuted: '#9B8F84',
        balanceHealthy: '#FDE68A', balanceGood: '#FEF3C7', balanceWarning: '#FEF08A', balanceCritical: '#FECDD3',
        balanceText: '#1F1A17', green: '#D97706', greenDark: '#FBBF24', brand: '#FBBF24', amber: '#F59E0B',
        red: '#F43F5E', redDark: '#FB7185',
      },
    },
    {
      name: 'berry/light',
      isDark: false,
      palette: {
        surface: '#F4EEF6', cardBg: '#FFFFFF', textSecondary: '#5B4E63', textMuted: '#72667A',
        balanceHealthy: '#DFEFE6', balanceGood: '#EAF2E2', balanceWarning: '#FAF0CE', balanceCritical: '#F8D6DC',
        balanceText: '#211826', green: '#4D8B6B', greenDark: '#75B594', brand: '#E11D48', amber: '#F59E0B',
        red: '#D94862', redDark: '#F2798F',
      },
    },
    {
      name: 'berry/dark',
      isDark: true,
      palette: {
        surface: '#261E2E', cardBg: '#1E1724', textSecondary: '#D1C4D9', textMuted: '#998AA3',
        balanceHealthy: '#DFEFE6', balanceGood: '#EAF2E2', balanceWarning: '#FAF0CE', balanceCritical: '#F8D6DC',
        balanceText: '#211826', green: '#4D8B6B', greenDark: '#75B594', brand: '#FB7185', amber: '#F59E0B',
        red: '#D94862', redDark: '#F2798F',
      },
    },
    {
      name: 'terracotta/light',
      isDark: false,
      palette: {
        surface: '#F2EAE0', cardBg: '#FFFFFF', textSecondary: '#61534B', textMuted: '#72665F',
        balanceHealthy: '#DFEDE2', balanceGood: '#ECEFD9', balanceWarning: '#F9EECA', balanceCritical: '#F7D7D5',
        balanceText: '#241D1A', green: '#528265', greenDark: '#7CB090', brand: '#BC553B', amber: '#D9822B',
        red: '#C94A4A', redDark: '#E67A7A',
      },
    },
    {
      name: 'terracotta/dark',
      isDark: true,
      palette: {
        surface: '#2C2521', cardBg: '#221C19', textSecondary: '#D4C7BC', textMuted: '#9E9085',
        balanceHealthy: '#DFEDE2', balanceGood: '#ECEFD9', balanceWarning: '#F9EECA', balanceCritical: '#F7D7D5',
        balanceText: '#241D1A', green: '#528265', greenDark: '#7CB090', brand: '#E07A5F', amber: '#D9822B',
        red: '#C94A4A', redDark: '#E67A7A',
      },
    },
    {
      name: 'cobalt/light',
      isDark: false,
      palette: {
        surface: '#EEF2FA', cardBg: '#FFFFFF', textSecondary: '#4B556B', textMuted: '#656D81',
        balanceHealthy: '#DCEFE7', balanceGood: '#E8F2E2', balanceWarning: '#FAF0CC', balanceCritical: '#F8D8DE',
        balanceText: '#151926', green: '#3F8A68', greenDark: '#6AB593', brand: '#2563EB', amber: '#EAB308',
        red: '#D6455D', redDark: '#F07184',
      },
    },
    {
      name: 'cobalt/dark',
      isDark: true,
      palette: {
        surface: '#222633', cardBg: '#1A1D26', textSecondary: '#C5CCE0', textMuted: '#8B94AB',
        balanceHealthy: '#DCEFE7', balanceGood: '#E8F2E2', balanceWarning: '#FAF0CC', balanceCritical: '#F8D8DE',
        balanceText: '#151926', green: '#3F8A68', greenDark: '#6AB593', brand: '#60A5FA', amber: '#EAB308',
        red: '#D6455D', redDark: '#F07184',
      },
    },
    {
      name: 'matcha/light',
      isDark: false,
      palette: {
        surface: '#EFF2E9', cardBg: '#FFFFFF', textSecondary: '#515B4F', textMuted: '#666E64',
        balanceHealthy: '#DCECE0', balanceGood: '#E9F1DE', balanceWarning: '#FAF0CC', balanceCritical: '#F7D7DB',
        balanceText: '#1B211A', green: '#4B825B', greenDark: '#75AD85', brand: '#547F57', amber: '#D99B26',
        red: '#C94B5A', redDark: '#E67A87',
      },
    },
    {
      name: 'matcha/dark',
      isDark: true,
      palette: {
        surface: '#232922', cardBg: '#1C201C', textSecondary: '#C6D0C4', textMuted: '#8D988B',
        balanceHealthy: '#DCECE0', balanceGood: '#E9F1DE', balanceWarning: '#FAF0CC', balanceCritical: '#F7D7DB',
        balanceText: '#1B211A', green: '#4B825B', greenDark: '#75AD85', brand: '#8FB98D', amber: '#D99B26',
        red: '#C94B5A', redDark: '#E67A87',
      },
    },
  ];

  const bands: FinancialHealthBand[] = ['excellent', 'good', 'attention', 'critical', 'no_data'];

  it('guarantees >= 4.5:1 text contrast and >= 3:1 graphic contrast for every band and pillar accent', () => {
    for (const { name, isDark, palette } of themePalettes) {
      for (const band of bands) {
        const resolved = resolveHealthBandColors(band, palette, isDark);
        expect(contrastRatio(resolved.badgeText, resolved.badgeBg), `${name}/${band} text`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(resolved.barColor, palette.surface), `${name}/${band} bar/surface`).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(resolved.barColor, palette.cardBg), `${name}/${band} bar/cardBg`).toBeGreaterThanOrEqual(3.0);
      }

      for (const sample of [
        { available: false, score: null },
        { available: true, score: 95 },
        { available: true, score: 70 },
        { available: true, score: 50 },
        { available: true, score: 20 },
      ]) {
        const accent = resolveHealthPillarAccent(sample, palette, isDark);
        expect(contrastRatio(accent, palette.surface), `${name}/${sample.score} dot/surface`).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(accent, palette.cardBg), `${name}/${sample.score} dot/cardBg`).toBeGreaterThanOrEqual(3.0);
      }
    }
  });
});
