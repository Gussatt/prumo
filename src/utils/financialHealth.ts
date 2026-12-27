import { addDays } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import type { CreditCardsPortfolioOverview } from './creditCardCycle';
import { toDateKey, toLocalNoonDate } from './dateKey';
import { computeDailyLedger } from './ledgerEngine';
import { getHexRelativeLuminance } from './spendingCharts';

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
const MAX_SAFE_CENTS = Number.MAX_SAFE_INTEGER;
const MAX_SAFE_AMOUNT = Math.floor(MAX_SAFE_CENTS / 100);
const MAX_RATIO_PERCENT = 999999.9;

export const PILLAR_TIE_BREAK_ORDER: readonly FinancialHealthPillarId[] = [
  'cash_runway',
  'expense_ratio',
  'credit_utilization',
  'savings_rate',
];

function toFiniteAmount(value: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function toCents(value: number): number {
  const num = toFiniteAmount(value);
  const scaled = num * 100;
  if (!Number.isFinite(scaled) || Math.abs(scaled) > MAX_SAFE_CENTS) {
    return num < 0 ? -MAX_SAFE_CENTS : MAX_SAFE_CENTS;
  }
  const rounded = Math.round(scaled);
  return rounded === 0 ? 0 : rounded;
}

function toRunwayCents(value: number): number {
  if (value === Number.NEGATIVE_INFINITY) return -MAX_SAFE_CENTS;
  if (value === Number.POSITIVE_INFINITY) return MAX_SAFE_CENTS;
  return toCents(value);
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function safeRatio(numerator: number, denominator: number): number {
  if (!Number.isFinite(denominator) || denominator <= 0) return 0;
  if (!Number.isFinite(numerator) || numerator <= 0) return 0;
  if (Math.abs(numerator) <= MAX_SAFE_AMOUNT && Math.abs(denominator) <= MAX_SAFE_AMOUNT) {
    const numCents = Math.round(numerator * 100);
    const denCents = Math.round(denominator * 100);
    if (denCents <= 0) return 0;
    return numCents / denCents;
  }
  const raw = numerator / denominator;
  return Number.isFinite(raw) ? raw : Number.MAX_VALUE;
}

function toRatioPercent(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  const pct = ratio * 100;
  if (!Number.isFinite(pct) || pct > MAX_RATIO_PERCENT) return MAX_RATIO_PERCENT;
  return Number(pct.toFixed(1));
}

function clampScore(value: number): number {
  if (Number.isNaN(value)) return 0;
  if (value === Number.POSITIVE_INFINITY) return 100;
  if (value === Number.NEGATIVE_INFINITY) return 0;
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
  const finiteIncome = toFiniteAmount(savedIncome);
  const finiteSaved = toFiniteAmount(savedTotal);
  const savedIncomeCents = toCents(finiteIncome);
  const savedTotalCents = toCents(finiteSaved);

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

  const effectiveSaved = Math.max(0, finiteSaved);
  const effectiveSavedCents = Math.max(0, savedTotalCents);
  const ratio = safeRatio(effectiveSaved, finiteIncome);
  const ratioPercent = toRatioPercent(ratio);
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
  const finiteIncome = toFiniteAmount(income);
  const finiteCost = Math.max(0, toFiniteAmount(costOfLiving));
  const incomeCents = toCents(finiteIncome);
  const costCents = Math.max(0, toCents(finiteCost));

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

  const ratio = safeRatio(finiteCost, finiteIncome);
  const ratioPercent = toRatioPercent(ratio);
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

  if (typeof rawPercent !== 'number' || !Number.isFinite(rawPercent)) {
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

  const util = Math.max(0, rawPercent);
  const ratioPercent = util > MAX_RATIO_PERCENT ? MAX_RATIO_PERCENT : Number(util.toFixed(1));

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
  const finiteDaily = toFiniteAmount(dailyAllowance);
  const safeDaily = finiteDaily > 0 ? Math.min(MAX_SAFE_AMOUNT, finiteDaily) : 0;

  const ledger = computeDailyLedger({
    transactions: activeSaldosTxs,
    creditCards,
    startDate: anchorToday,
    endDate,
    dailyAllowance: safeDaily,
    today: anchorToday,
  });

  const openingCents = toRunwayCents(ledger.openingBalance);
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
    const dayCents = toRunwayCents(ledger.days[i].balance);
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
    firstNegativeIdx >= 0
      ? centsToAmount(toRunwayCents(ledger.days[firstNegativeIdx].balance))
      : null;
  const minProjectedBalance = Number.isFinite(minBalanceCents)
    ? centsToAmount(minBalanceCents)
    : centsToAmount(openingCents);

  const score = clampScore((runwayDays / RUNWAY_HORIZON_DAYS) * 100);
  const todayBalance =
    ledger.days.length > 0
      ? centsToAmount(toRunwayCents(ledger.days[0].balance))
      : centsToAmount(openingCents);
  const closingBalance = centsToAmount(toRunwayCents(ledger.closingBalance));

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
    secondaryAmount: closingBalance,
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

export interface HealthColorPalette {
  surface: string;
  cardBg: string;
  textSecondary: string;
  textMuted: string;
  balanceHealthy: string;
  balanceGood: string;
  balanceWarning: string;
  balanceCritical: string;
  balanceText: string;
  green: string;
  greenDark: string;
  brand: string;
  amber: string;
  red: string;
  redDark: string;
}

const MIN_GRAPHIC_CONTRAST = 3.2;

function hexContrastRatio(fgHex: string, bgHex: string): number | null {
  const fgLum = getHexRelativeLuminance(fgHex);
  const bgLum = getHexRelativeLuminance(bgHex);
  if (fgLum === null || bgLum === null) return null;
  const lighter = Math.max(fgLum, bgLum);
  const darker = Math.min(fgLum, bgLum);
  return (lighter + 0.05) / (darker + 0.05);
}

function darkenHex(hex: string, factor: number): string {
  const clean = hex.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(clean.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`.toUpperCase();
}

/**
 * Guarantee >= 3.2:1 non-text graphic contrast against `surface` (and lighter `cardBg`)
 * in Light mode by subtly darkening light-theme accents when needed.
 */
function ensureGraphicAccentContrast(hex: string, surfaceHex: string, isDark: boolean): string {
  if (isDark) return hex;
  let candidate = hex;
  for (let i = 0; i < 20; i++) {
    const ratio = hexContrastRatio(candidate, surfaceHex);
    if (ratio === null || ratio >= MIN_GRAPHIC_CONTRAST) {
      return candidate;
    }
    const next = darkenHex(candidate, 0.9);
    if (next === candidate) break;
    candidate = next;
  }
  return candidate;
}

export function resolveHealthBandColors(
  band: FinancialHealthBand,
  colors: HealthColorPalette,
  isDark: boolean,
): { badgeBg: string; badgeText: string; barColor: string } {
  const goodAccent = ensureGraphicAccentContrast(
    isDark ? colors.greenDark : colors.green,
    colors.surface,
    isDark,
  );
  const okAccent = ensureGraphicAccentContrast(colors.brand, colors.surface, isDark);
  const warnAccent = ensureGraphicAccentContrast(colors.amber, colors.surface, isDark);
  const badAccent = ensureGraphicAccentContrast(
    isDark ? colors.redDark : colors.red,
    colors.surface,
    isDark,
  );

  switch (band) {
    case 'excellent':
      return {
        badgeBg: colors.balanceHealthy,
        badgeText: colors.balanceText,
        barColor: goodAccent,
      };
    case 'good':
      return {
        badgeBg: colors.balanceGood,
        badgeText: colors.balanceText,
        barColor: okAccent,
      };
    case 'attention':
      return {
        badgeBg: colors.balanceWarning,
        badgeText: colors.balanceText,
        barColor: warnAccent,
      };
    case 'critical':
      return {
        badgeBg: colors.balanceCritical,
        badgeText: colors.balanceText,
        barColor: badAccent,
      };
    case 'no_data':
    default:
      return {
        badgeBg: colors.surface,
        badgeText: colors.textSecondary,
        barColor: colors.textMuted,
      };
  }
}

export function resolveHealthPillarAccent(
  pillar: Pick<FinancialHealthPillar, 'available' | 'score'>,
  colors: HealthColorPalette,
  isDark: boolean,
): string {
  if (!pillar.available || pillar.score === null) {
    return colors.textMuted;
  }
  if (pillar.score >= 80) {
    return ensureGraphicAccentContrast(isDark ? colors.greenDark : colors.green, colors.surface, isDark);
  }
  if (pillar.score >= 60) {
    return ensureGraphicAccentContrast(colors.brand, colors.surface, isDark);
  }
  if (pillar.score >= 40) {
    return ensureGraphicAccentContrast(colors.amber, colors.surface, isDark);
  }
  return ensureGraphicAccentContrast(isDark ? colors.redDark : colors.red, colors.surface, isDark);
}
