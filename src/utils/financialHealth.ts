import { addDays } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import type { CreditCardsPortfolioOverview } from './creditCardCycle';
import { toDateKey, toLocalNoonDate } from './dateKey';
import { computeDailyLedger } from './ledgerEngine';

export type FinancialHealthPillarId =
  | 'savings_rate'
  | 'expense_ratio'
  | 'credit_utilization'
  | 'cash_runway';

export type FinancialHealthBand =
  | 'excellent'
  | 'good'
  | 'attention'
  | 'critical'
  | 'no_data';

export type FinancialHealthTipKey = FinancialHealthPillarId | 'all_strong' | null;

export interface FinancialHealthPillar {
  id: FinancialHealthPillarId;
  available: boolean;
  score: number | null;
  weight: number;
  normalizedWeight: number;
  ratioPercent: number | null;
  runwayDays: number | null;
  firstNegativeDateKey: string | null;
  firstNegativeBalance: number | null;
  minProjectedBalance: number | null;
  primaryAmount: number | null;
  secondaryAmount: number | null;
}

export interface FinancialHealthResult {
  score: number | null;
  band: FinancialHealthBand;
  weakestPillar: FinancialHealthPillarId | null;
  tipKey: FinancialHealthTipKey;
  availableCount: number;
  todayKey: string;
  pillars: FinancialHealthPillar[];
  pillarsById: Record<FinancialHealthPillarId, FinancialHealthPillar>;
}

export interface ComputeFinancialHealthInput {
  income: number;
  costOfLiving: number;
  savedIncome: number;
  savedTotal: number;
  creditCardsOverview?: Pick<
    CreditCardsPortfolioOverview,
    'overallUtilizationPercent' | 'configuredLimitActiveBalance' | 'totalConfiguredLimit'
  > | null;
  overallUtilizationPercent?: number | null;
  saldosTransactions: Transaction[];
  creditCards?: CreditCard[];
  dailyAllowance?: number;
  today?: Date | string;
}

const BASE_PILLAR_WEIGHT = 25;
const RUNWAY_HORIZON_DAYS = 30;

export const PILLAR_TIE_BREAK_ORDER: readonly FinancialHealthPillarId[] = [
  'cash_runway',
  'expense_ratio',
  'credit_utilization',
  'savings_rate',
];

function toCents(value: number): number {
  const num = Number(value);
  return Math.round((Number.isFinite(num) ? num : 0) * 100);
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function resolveBand(score: number | null): FinancialHealthBand {
  if (score === null) return 'no_data';
  if (score >= 80) return 'excellent';
  if (score >= 60) return 'good';
  if (score >= 40) return 'attention';
  return 'critical';
}

function computeSavingsRatePillar(savedIncome: number, savedTotal: number): FinancialHealthPillar {
  const savedIncomeCents = toCents(savedIncome);
  const savedTotalCents = toCents(savedTotal);

  if (savedIncomeCents <= 0) {
    if (savedTotalCents > 0) {
      return {
        id: 'savings_rate',
        available: true,
        score: 100,
        weight: BASE_PILLAR_WEIGHT,
        normalizedWeight: 0,
        ratioPercent: null,
        runwayDays: null,
        firstNegativeDateKey: null,
        firstNegativeBalance: null,
        minProjectedBalance: null,
        primaryAmount: centsToAmount(savedTotalCents),
        secondaryAmount: 0,
      };
    }

    return {
      id: 'savings_rate',
      available: false,
      score: null,
      weight: BASE_PILLAR_WEIGHT,
      normalizedWeight: 0,
      ratioPercent: null,
      runwayDays: null,
      firstNegativeDateKey: null,
      firstNegativeBalance: null,
      minProjectedBalance: null,
      primaryAmount: null,
      secondaryAmount: null,
    };
  }

  const effectiveSavedCents = Math.max(0, savedTotalCents);
  const ratio = effectiveSavedCents / savedIncomeCents;
  const ratioPercent = Number((ratio * 100).toFixed(1));
  const score = clampScore((ratio / 0.2) * 100);

  return {
    id: 'savings_rate',
    available: true,
    score,
    weight: BASE_PILLAR_WEIGHT,
    normalizedWeight: 0,
    ratioPercent,
    runwayDays: null,
    firstNegativeDateKey: null,
    firstNegativeBalance: null,
    minProjectedBalance: null,
    primaryAmount: centsToAmount(effectiveSavedCents),
    secondaryAmount: centsToAmount(savedIncomeCents),
  };
}

function computeExpenseRatioPillar(income: number, costOfLiving: number): FinancialHealthPillar {
  const incomeCents = toCents(income);
  const costCents = Math.max(0, toCents(costOfLiving));

  if (incomeCents <= 0 && costCents <= 0) {
    return {
      id: 'expense_ratio',
      available: false,
      score: null,
      weight: BASE_PILLAR_WEIGHT,
      normalizedWeight: 0,
      ratioPercent: null,
      runwayDays: null,
      firstNegativeDateKey: null,
      firstNegativeBalance: null,
      minProjectedBalance: null,
      primaryAmount: null,
      secondaryAmount: null,
    };
  }

  if (incomeCents <= 0 && costCents > 0) {
    return {
      id: 'expense_ratio',
      available: true,
      score: 0,
      weight: BASE_PILLAR_WEIGHT,
      normalizedWeight: 0,
      ratioPercent: null,
      runwayDays: null,
      firstNegativeDateKey: null,
      firstNegativeBalance: null,
      minProjectedBalance: null,
      primaryAmount: centsToAmount(costCents),
      secondaryAmount: 0,
    };
  }

  const ratio = costCents / incomeCents;
  const ratioPercent = Number((ratio * 100).toFixed(1));
  let rawScore: number;
  if (ratio <= 0.5) {
    rawScore = 100;
  } else if (ratio <= 1.0) {
    rawScore = 100 - ((ratio - 0.5) / 0.5) * 80;
  } else {
    rawScore = 20 - ((ratio - 1.0) / 0.5) * 20;
  }

  return {
    id: 'expense_ratio',
    available: true,
    score: clampScore(rawScore),
    weight: BASE_PILLAR_WEIGHT,
    normalizedWeight: 0,
    ratioPercent,
    runwayDays: null,
    firstNegativeDateKey: null,
    firstNegativeBalance: null,
    minProjectedBalance: null,
    primaryAmount: centsToAmount(costCents),
    secondaryAmount: centsToAmount(incomeCents),
  };
}

function computeCreditUtilizationPillar(
  overview: ComputeFinancialHealthInput['creditCardsOverview'],
  fallbackPercent: number | null | undefined,
): FinancialHealthPillar {
  const rawPercent =
    overview !== undefined && overview !== null
      ? overview.overallUtilizationPercent
      : (fallbackPercent ?? null);

  if (rawPercent === null || rawPercent === undefined || !Number.isFinite(Number(rawPercent))) {
    return {
      id: 'credit_utilization',
      available: false,
      score: null,
      weight: BASE_PILLAR_WEIGHT,
      normalizedWeight: 0,
      ratioPercent: null,
      runwayDays: null,
      firstNegativeDateKey: null,
      firstNegativeBalance: null,
      minProjectedBalance: null,
      primaryAmount: null,
      secondaryAmount: null,
    };
  }

  const util = Math.max(0, Number(rawPercent));
  const ratioPercent = Number(util.toFixed(1));

  let rawScore: number;
  if (util <= 10) {
    rawScore = 100;
  } else if (util <= 30) {
    rawScore = 100 - ((util - 10) / 20) * 20;
  } else if (util <= 100) {
    rawScore = 80 - ((util - 30) / 70) * 80;
  } else {
    rawScore = 0;
  }

  const primaryAmount =
    overview != null ? centsToAmount(Math.max(0, toCents(overview.configuredLimitActiveBalance))) : null;
  const secondaryAmount =
    overview != null ? centsToAmount(Math.max(0, toCents(overview.totalConfiguredLimit))) : null;

  return {
    id: 'credit_utilization',
    available: true,
    score: clampScore(rawScore),
    weight: BASE_PILLAR_WEIGHT,
    normalizedWeight: 0,
    ratioPercent,
    runwayDays: null,
    firstNegativeDateKey: null,
    firstNegativeBalance: null,
    minProjectedBalance: null,
    primaryAmount,
    secondaryAmount,
  };
}

function computeCashRunwayPillar(
  saldosTransactions: Transaction[],
  creditCards: CreditCard[],
  dailyAllowance: number,
  anchorToday: Date,
): FinancialHealthPillar {
  const activeSaldosTxs = (saldosTransactions ?? []).filter(
    (tx) => tx != null && tx.deletedAt == null,
  );
  const endDate = addDays(anchorToday, RUNWAY_HORIZON_DAYS - 1);
  const safeDaily = Number.isFinite(Number(dailyAllowance)) ? Math.max(0, Number(dailyAllowance)) : 0;

  const ledger = computeDailyLedger({
    transactions: activeSaldosTxs,
    creditCards,
    startDate: anchorToday,
    endDate,
    dailyAllowance: safeDaily,
    today: anchorToday,
  });

  const openingCents = toCents(ledger.openingBalance);
  const hasAnyBalanceOrTx = activeSaldosTxs.length > 0 || openingCents !== 0;

  if (!hasAnyBalanceOrTx) {
    return {
      id: 'cash_runway',
      available: false,
      score: null,
      weight: BASE_PILLAR_WEIGHT,
      normalizedWeight: 0,
      ratioPercent: null,
      runwayDays: null,
      firstNegativeDateKey: null,
      firstNegativeBalance: null,
      minProjectedBalance: null,
      primaryAmount: null,
      secondaryAmount: null,
    };
  }

  let firstNegativeIdx = -1;
  let minBalanceCents = Number.POSITIVE_INFINITY;

  for (let i = 0; i < ledger.days.length; i++) {
    const dayCents = toCents(ledger.days[i].balance);
    if (dayCents < minBalanceCents) {
      minBalanceCents = dayCents;
    }
    if (firstNegativeIdx === -1 && dayCents < 0) {
      firstNegativeIdx = i;
    }
  }

  const runwayDays = firstNegativeIdx >= 0 ? firstNegativeIdx : RUNWAY_HORIZON_DAYS;
  const firstNegativeDateKey =
    firstNegativeIdx >= 0 ? ledger.days[firstNegativeIdx].dateKey : null;
  const firstNegativeBalance =
    firstNegativeIdx >= 0 ? ledger.days[firstNegativeIdx].balance : null;
  const minProjectedBalance = Number.isFinite(minBalanceCents)
    ? centsToAmount(minBalanceCents)
    : ledger.openingBalance;

  const score = clampScore((runwayDays / RUNWAY_HORIZON_DAYS) * 100);
  const todayBalance = ledger.days.length > 0 ? ledger.days[0].balance : ledger.openingBalance;

  return {
    id: 'cash_runway',
    available: true,
    score,
    weight: BASE_PILLAR_WEIGHT,
    normalizedWeight: 0,
    ratioPercent: score,
    runwayDays,
    firstNegativeDateKey,
    firstNegativeBalance,
    minProjectedBalance,
    primaryAmount: todayBalance,
    secondaryAmount: ledger.closingBalance,
  };
}

/**
 * Compute the 0-100 Prumo Cashflow Health Score across 4 normalized pillars.
 * Pure function with integer-cent money math and timezone-safe date keys.
 */
export function computeFinancialHealthScore(
  input: ComputeFinancialHealthInput,
): FinancialHealthResult {
  const parsedToday = toLocalNoonDate(input.today ?? new Date());
  const anchorToday = Number.isNaN(parsedToday.getTime())
    ? toLocalNoonDate(new Date())
    : parsedToday;
  const todayKey = toDateKey(anchorToday);

  const savingsRate = computeSavingsRatePillar(input.savedIncome, input.savedTotal);
  const expenseRatio = computeExpenseRatioPillar(input.income, input.costOfLiving);
  const creditUtilization = computeCreditUtilizationPillar(
    input.creditCardsOverview,
    input.overallUtilizationPercent,
  );
  const cashRunway = computeCashRunwayPillar(
    input.saldosTransactions,
    input.creditCards ?? [],
    input.dailyAllowance ?? 0,
    anchorToday,
  );

  const pillars: FinancialHealthPillar[] = [
    savingsRate,
    expenseRatio,
    creditUtilization,
    cashRunway,
  ];
  const pillarsById: Record<FinancialHealthPillarId, FinancialHealthPillar> = {
    savings_rate: savingsRate,
    expense_ratio: expenseRatio,
    credit_utilization: creditUtilization,
    cash_runway: cashRunway,
  };

  const availablePillars = pillars.filter((p) => p.available && p.score !== null);
  const availableCount = availablePillars.length;

  if (availableCount === 0) {
    return {
      score: null,
      band: 'no_data',
      weakestPillar: null,
      tipKey: null,
      availableCount: 0,
      todayKey,
      pillars,
      pillarsById,
    };
  }

  const totalWeight = availablePillars.reduce((sum, p) => sum + p.weight, 0);
  const weightedScoreSum = availablePillars.reduce(
    (sum, p) => sum + (p.score ?? 0) * p.weight,
    0,
  );

  for (const pillar of pillars) {
    pillar.normalizedWeight =
      pillar.available && totalWeight > 0
        ? Math.round((pillar.weight / totalWeight) * 100)
        : 0;
  }

  const score = clampScore(Math.round(weightedScoreSum / totalWeight));
  const band = resolveBand(score);

  let weakest: FinancialHealthPillar | null = null;
  for (const id of PILLAR_TIE_BREAK_ORDER) {
    const candidate = pillarsById[id];
    if (!candidate.available || candidate.score === null) continue;
    if (weakest === null || candidate.score < (weakest.score ?? 0)) {
      weakest = candidate;
    }
  }

  const weakestPillar = weakest ? weakest.id : null;
  const allStrong = availablePillars.every((p) => (p.score ?? 0) >= 90);
  const tipKey: FinancialHealthTipKey = allStrong ? 'all_strong' : weakestPillar;

  return {
    score,
    band,
    weakestPillar,
    tipKey,
    availableCount,
    todayKey,
    pillars,
    pillarsById,
  };
}
