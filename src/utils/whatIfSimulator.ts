import { addMonths, startOfDay } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import type { Language } from '../context/translations';
import { calculateProjection, type MonthProjection } from './projection';
import { toLocalNoonIso } from './dateKey';

export interface WhatIfScenario {
  /** Hypothetical one-off or installment purchase total (>= 0, default 0). */
  oneOffPurchaseAmount: number;
  /** Number of monthly installments for the purchase (1..24, default 1). */
  installments: number;
  /** Daily budget adjustment: positive = spend more/day, negative = cut/day (default 0). */
  dailyDelta: number;
  /** Monthly income adjustment: positive = extra monthly income, negative = income drop (default 0). */
  monthlyIncomeDelta: number;
}

export const DEFAULT_WHAT_IF_SCENARIO: WhatIfScenario = {
  oneOffPurchaseAmount: 0,
  installments: 1,
  dailyDelta: 0,
  monthlyIncomeDelta: 0,
};

export interface SimulateHorizonteParams {
  startDate: Date;
  initialBalance: number;
  dailyAllowance: number;
  transactions: Transaction[];
  creditCards?: CreditCard[];
  monthsToProject: number;
  language: Language;
  todayOverride?: Date;
  scenario: WhatIfScenario;
}

export interface SimulateHorizonteResult {
  baselineEndBalance: number;
  simulatedEndBalance: number;
  deltaEndBalance: number;
  firstNegativeDateKey: string | null;
  baselineFirstNegativeDateKey: string | null;
  simulatedProjections: MonthProjection[];
}

function toFiniteNumber(value: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
}

function clampInstallments(value: number): number {
  const num = Math.round(toFiniteNumber(value));
  if (num < 1) return 1;
  if (num > 24) return 24;
  return num;
}

function normalizeCentsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function getEndBalance(projections: MonthProjection[], fallback: number): number {
  if (projections.length === 0) return toFiniteNumber(fallback);
  const lastMonth = projections[projections.length - 1];
  if (!lastMonth || lastMonth.days.length === 0) return toFiniteNumber(fallback);
  return lastMonth.days[lastMonth.days.length - 1].balance;
}

function findFirstNegativeDateKey(projections: MonthProjection[]): string | null {
  for (const month of projections) {
    for (const day of month.days) {
      if (day.balance < 0) {
        return day.dateKey;
      }
    }
  }
  return null;
}

/**
 * Returns true if any scenario parameter produces a non-zero change from the baseline.
 */
export function isScenarioActive(scenario: WhatIfScenario): boolean {
  const purchase = Math.max(0, toFiniteNumber(scenario.oneOffPurchaseAmount));
  const dailyDelta = toFiniteNumber(scenario.dailyDelta);
  const monthlyIncomeDelta = toFiniteNumber(scenario.monthlyIncomeDelta);

  return (
    Math.round(purchase * 100) > 0 ||
    Math.round(Math.abs(dailyDelta) * 100) > 0 ||
    Math.round(Math.abs(monthlyIncomeDelta) * 100) > 0
  );
}

/**
 * Pure What-If financial simulator for Horizonte.
 * Runs baseline and simulated projections without mutating the input transactions array.
 */
export function simulateHorizonteScenario(
  params: SimulateHorizonteParams,
): SimulateHorizonteResult {
  const {
    startDate,
    initialBalance,
    dailyAllowance,
    transactions,
    creditCards = [],
    monthsToProject,
    language,
    todayOverride,
    scenario,
  } = params;

  const safeMonths = Number.isFinite(monthsToProject)
    ? Math.max(1, Math.floor(monthsToProject))
    : 1;

  const baselineProjections = calculateProjection(
    startDate,
    initialBalance,
    dailyAllowance,
    transactions,
    safeMonths,
    language,
    todayOverride,
    creditCards,
  );

  const baselineEndBalance = getEndBalance(baselineProjections, initialBalance);
  const baselineFirstNegativeDateKey = findFirstNegativeDateKey(baselineProjections);

  if (!isScenarioActive(scenario)) {
    return {
      baselineEndBalance,
      simulatedEndBalance: baselineEndBalance,
      deltaEndBalance: 0,
      firstNegativeDateKey: baselineFirstNegativeDateKey,
      baselineFirstNegativeDateKey,
      simulatedProjections: baselineProjections,
    };
  }

  const anchorDate = startOfDay(todayOverride ?? startDate);
  const syntheticTransactions: Transaction[] = [];

  // 1. Hypothetical one-off or installment purchase (expense rows across 1..24 months)
  const purchaseAmount = Math.max(0, toFiniteNumber(scenario.oneOffPurchaseAmount));
  const purchaseTotalCents = Math.round(purchaseAmount * 100);
  if (purchaseTotalCents > 0) {
    const installmentCount = clampInstallments(scenario.installments);
    const baseCents = Math.floor(purchaseTotalCents / installmentCount);
    const remainderCents = purchaseTotalCents - baseCents * installmentCount;

    for (let i = 0; i < installmentCount; i++) {
      const installmentCents = baseCents + (i < remainderCents ? 1 : 0);
      if (installmentCents <= 0) continue;
      syntheticTransactions.push({
        id: `__whatif_purchase_${i + 1}_of_${installmentCount}`,
        amount: normalizeCentsToAmount(installmentCents),
        type: 'expense',
        date: toLocalNoonIso(addMonths(anchorDate, i)),
        tagId: '',
        isRecurring: false,
        description: 'What-If purchase',
      });
    }
  }

  // 2. Hypothetical monthly income delta (positive = extra income, negative = income drop)
  const monthlyIncomeDelta = toFiniteNumber(scenario.monthlyIncomeDelta);
  const monthlyIncomeCents = Math.round(Math.abs(monthlyIncomeDelta) * 100);
  if (monthlyIncomeCents > 0) {
    const txType: Transaction['type'] = monthlyIncomeDelta > 0 ? 'income' : 'expense';
    const amount = normalizeCentsToAmount(monthlyIncomeCents);
    for (let m = 0; m < safeMonths; m++) {
      syntheticTransactions.push({
        id: `__whatif_income_delta_${m + 1}`,
        amount,
        type: txType,
        date: toLocalNoonIso(addMonths(anchorDate, m)),
        tagId: '',
        isRecurring: false,
        description: 'What-If monthly income delta',
      });
    }
  }

  // 3. Adjusted daily allowance (clamped at 0)
  const safeDailyAllowance = Math.max(0, toFiniteNumber(dailyAllowance));
  const safeDailyDelta = toFiniteNumber(scenario.dailyDelta);
  const simulatedDailyAllowance = Math.max(0, safeDailyAllowance + safeDailyDelta);

  const combinedTransactions =
    syntheticTransactions.length > 0
      ? [...transactions, ...syntheticTransactions]
      : transactions;

  const simulatedProjections = calculateProjection(
    startDate,
    initialBalance,
    simulatedDailyAllowance,
    combinedTransactions,
    safeMonths,
    language,
    todayOverride,
    creditCards,
  );

  const simulatedEndBalance = getEndBalance(simulatedProjections, initialBalance);
  const firstNegativeDateKey = findFirstNegativeDateKey(simulatedProjections);
  const deltaCents = Math.round((simulatedEndBalance - baselineEndBalance) * 100);
  const deltaEndBalance = normalizeCentsToAmount(deltaCents);

  return {
    baselineEndBalance,
    simulatedEndBalance,
    deltaEndBalance,
    firstNegativeDateKey,
    baselineFirstNegativeDateKey,
    simulatedProjections,
  };
}
