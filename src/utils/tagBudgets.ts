import { endOfMonth, startOfMonth } from 'date-fns';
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
    if (tx.deletedAt) return false;
    if (typeof tx.id === 'string' && tx.id.startsWith('virtual-')) return false;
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
