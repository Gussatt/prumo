import { endOfMonth, startOfMonth, subMonths } from 'date-fns';
import type { Transaction } from '../db/db';
import { toLocalNoonDate } from './dateKey';
import { expandRecurringTransactions } from './recurrence';

export const TAG_BUDGETS_CONFIG_KEY = 'tag_budgets_v1';

export type TagBudgetStatus = 'under' | 'warning' | 'over';

export interface TagBudgetProgress {
  tagId: string;
  monthlyCap: number;
  spentAmount: number;
  remainingAmount: number;
  overAmount: number;
  ratio: number;
  percent: number;
  clampedPercent: number;
  status: TagBudgetStatus;
}

export interface ComputeTagBudgetsProgressInput {
  budgetsByTagId: Record<string, number>;
  transactions: Transaction[];
  anchorMonth: Date;
}

export interface TagBudgetSuggestion {
  tagId: string;
  suggestedCap: number;
  monthlyAverage: number;
  monthsWithSpend: number;
  windowMonths: number;
}

export interface ComputeSuggestedTagBudgetCapInput {
  tagId: string;
  transactions: readonly Transaction[];
  anchorMonth?: Date;
  windowMonths?: number;
}

const FORBIDDEN_TAG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isValidTagId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && !FORBIDDEN_TAG_KEYS.has(value);
}

function toPositiveCents(value: unknown): number {
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : NaN;
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return 0;
  return cents;
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function isOutflowType(type: Transaction['type']): boolean {
  return type === 'expense' || type === 'daily' || type === 'credit';
}

function isDeletedTx(tx: Pick<Transaction, 'deletedAt'>): boolean {
  return typeof tx.deletedAt === 'string'
    ? tx.deletedAt.trim().length > 0
    : Boolean(tx.deletedAt);
}

function isSyntheticTxId(id: unknown): boolean {
  return typeof id === 'string' && (id.startsWith('virtual-') || id.includes('__occ_'));
}

function classifyTagBudgetStatus(spentCents: number, capCents: number): TagBudgetStatus {
  if (spentCents > capCents) return 'over';
  if (
    spentCents <= Number.MAX_SAFE_INTEGER / 5 &&
    capCents <= Number.MAX_SAFE_INTEGER / 4
  ) {
    return spentCents * 5 >= capCents * 4 ? 'warning' : 'under';
  }
  return spentCents / capCents >= 0.8 ? 'warning' : 'under';
}

/**
 * Safely parse a persisted `tag_budgets_v1` JSON string into a `{ [tagId]: monthlyCap }` map.
 * Ignores invalid JSON, non-finite/overflowing values, non-positive caps, and invalid/prototype keys, rounding to cents.
 */
export function parseTagBudgetsConfig(
  raw: string | null | undefined,
): Record<string, number> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, number> = {};
    for (const [tagId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isValidTagId(tagId)) continue;
      const cents = toPositiveCents(value);
      if (cents > 0) {
        result[tagId] = centsToAmount(cents);
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Serialize a `{ [tagId]: monthlyCap }` map into canonical JSON for the `config` table.
 * Drops non-finite/overflowing or `<= 0` values and prototype keys, rounds to integer cents, and sorts keys deterministically.
 */
export function serializeTagBudgetsConfig(budgets: Record<string, number>): string {
  if (!budgets || typeof budgets !== 'object' || Array.isArray(budgets)) {
    return '{}';
  }
  const sanitized: Record<string, number> = {};
  const keys = Object.keys(budgets).sort();
  for (const key of keys) {
    if (!isValidTagId(key)) continue;
    const cents = toPositiveCents(budgets[key]);
    if (cents > 0) {
      sanitized[key] = centsToAmount(cents);
    }
  }
  return JSON.stringify(sanitized);
}

/**
 * Compute monthly budget progress for every tag with a configured cap > 0.
 * Counts only active outflow transactions (`expense`, `daily`, `credit`) with positive amounts,
 * expanding recurring transactions within `anchorMonth`.
 */
export function computeTagBudgetsProgress({
  budgetsByTagId,
  transactions,
  anchorMonth,
}: ComputeTagBudgetsProgressInput): Record<string, TagBudgetProgress> {
  const capCentsByTagId = new Map<string, number>();

  for (const [tagId, rawCap] of Object.entries(budgetsByTagId ?? {})) {
    if (!isValidTagId(tagId)) continue;
    const capCents = toPositiveCents(rawCap);
    if (capCents > 0) {
      capCentsByTagId.set(tagId, capCents);
    }
  }

  if (capCentsByTagId.size === 0) {
    return {};
  }

  const rawAnchor = toLocalNoonDate(anchorMonth);
  const anchor = Number.isNaN(rawAnchor.getTime()) ? toLocalNoonDate(new Date()) : rawAnchor;
  const monthStart = startOfMonth(anchor);
  const monthEnd = endOfMonth(anchor);

  const eligible = (transactions ?? []).filter((tx) => {
    if (!tx) return false;
    if (isDeletedTx(tx)) return false;
    if (isSyntheticTxId(tx.id)) return false;
    if (!isValidTagId(tx.tagId) || !capCentsByTagId.has(tx.tagId)) return false;
    if (!isOutflowType(tx.type)) return false;
    return toPositiveCents(tx.amount) > 0;
  });

  const expanded = expandRecurringTransactions(eligible, monthStart, monthEnd);
  const spentCentsByTagId = new Map<string, number>();

  for (const occ of expanded) {
    if (!isValidTagId(occ.tagId) || !capCentsByTagId.has(occ.tagId)) continue;
    const amountCents = toPositiveCents(occ.amount);
    if (amountCents <= 0) continue;
    spentCentsByTagId.set(occ.tagId, (spentCentsByTagId.get(occ.tagId) ?? 0) + amountCents);
  }

  const result: Record<string, TagBudgetProgress> = {};
  for (const [tagId, capCents] of capCentsByTagId.entries()) {
    const spentCents = spentCentsByTagId.get(tagId) ?? 0;
    const remainingCents = Math.max(0, capCents - spentCents);
    const overCents = Math.max(0, spentCents - capCents);
    const ratio = spentCents / capCents;
    const percent = Math.round(ratio * 100);
    const clampedPercent = Math.max(0, Math.min(100, percent));

    result[tagId] = {
      tagId,
      monthlyCap: centsToAmount(capCents),
      spentAmount: centsToAmount(spentCents),
      remainingAmount: centsToAmount(remainingCents),
      overAmount: centsToAmount(overCents),
      ratio,
      percent,
      clampedPercent,
      status: classifyTagBudgetStatus(spentCents, capCents),
    };
  }

  return result;
}

/**
 * Deterministically round a raw monthly spending average into a human-friendly budget cap:
 * - `< 50` -> nearest 5
 * - `50..500` -> nearest 10
 * - `500..2000` -> nearest 25
 * - `> 2000` -> nearest 50
 * Always returns `>= 5` when `rawAverage > 0`, and `0` for non-finite or non-positive inputs.
 */
export function roundSuggestedBudgetCap(rawAverage: number): number {
  if (!Number.isFinite(rawAverage) || rawAverage <= 0) return 0;
  let step: number;
  if (rawAverage < 50) {
    step = 5;
  } else if (rawAverage <= 500) {
    step = 10;
  } else if (rawAverage <= 2000) {
    step = 25;
  } else {
    step = 50;
  }
  const rounded = Math.max(5, Math.round(rawAverage / step) * step);
  if (!Number.isSafeInteger(rounded) || !Number.isSafeInteger(Math.round(rounded * 100))) {
    return 0;
  }
  return rounded;
}

/**
 * Compute a rolling-average monthly budget cap suggestion for a single tag.
 * Inspects `windowMonths` (default 3, clamped 1..12) completed calendar months preceding `anchorMonth`,
 * falling back to `anchorMonth` only when all prior months in the window have zero spend.
 */
export function computeSuggestedTagBudgetCap({
  tagId,
  transactions,
  anchorMonth,
  windowMonths = 3,
}: ComputeSuggestedTagBudgetCapInput): TagBudgetSuggestion | null {
  if (!isValidTagId(tagId)) {
    return null;
  }

  const normalizedWindow =
    typeof windowMonths === 'number' && Number.isFinite(windowMonths)
      ? Math.max(1, Math.min(12, Math.floor(windowMonths)))
      : 3;

  const eligible = (transactions ?? []).filter((tx) => {
    if (!tx) return false;
    if (isDeletedTx(tx)) return false;
    if (isSyntheticTxId(tx.id)) return false;
    if (tx.tagId !== tagId) return false;
    if (!isOutflowType(tx.type)) return false;
    return toPositiveCents(tx.amount) > 0;
  });

  if (eligible.length === 0) {
    return null;
  }

  const rawAnchor = anchorMonth ? toLocalNoonDate(anchorMonth) : toLocalNoonDate(new Date());
  const anchor = Number.isNaN(rawAnchor.getTime()) ? toLocalNoonDate(new Date()) : rawAnchor;
  const currentMonthNoon = toLocalNoonDate(startOfMonth(anchor));

  const computeMonthSpendCents = (monthNoon: Date): number | null => {
    const mStart = startOfMonth(monthNoon);
    const mEnd = endOfMonth(monthNoon);
    const expanded = expandRecurringTransactions(eligible, mStart, mEnd);
    let totalCents = 0;
    for (const occ of expanded) {
      if (occ.tagId !== tagId) continue;
      const amountCents = toPositiveCents(occ.amount);
      if (amountCents <= 0) continue;
      if (totalCents > Number.MAX_SAFE_INTEGER - amountCents) {
        return null;
      }
      totalCents += amountCents;
    }
    return totalCents;
  };

  let totalSpentCents = 0;
  let monthsWithSpend = 0;

  for (let i = 1; i <= normalizedWindow; i += 1) {
    const priorMonth = subMonths(currentMonthNoon, i);
    const spentCents = computeMonthSpendCents(priorMonth);
    if (spentCents == null) return null;
    if (spentCents > 0) {
      if (totalSpentCents > Number.MAX_SAFE_INTEGER - spentCents) {
        return null;
      }
      totalSpentCents += spentCents;
      monthsWithSpend += 1;
    }
  }

  if (monthsWithSpend === 0) {
    const currentSpentCents = computeMonthSpendCents(currentMonthNoon);
    if (currentSpentCents == null) return null;
    if (currentSpentCents > 0) {
      totalSpentCents = currentSpentCents;
      monthsWithSpend = 1;
    }
  }

  if (monthsWithSpend === 0 || totalSpentCents <= 0) {
    return null;
  }

  const avgCents = Math.round(totalSpentCents / monthsWithSpend);
  if (!Number.isSafeInteger(avgCents) || avgCents <= 0) {
    return null;
  }

  const monthlyAverage = centsToAmount(avgCents);
  const suggestedCap = roundSuggestedBudgetCap(monthlyAverage);
  if (!Number.isFinite(suggestedCap) || suggestedCap <= 0) {
    return null;
  }

  return {
    tagId,
    suggestedCap,
    monthlyAverage,
    monthsWithSpend,
    windowMonths: normalizedWindow,
  };
}
