import {
  addDays,
  addMonths,
  addWeeks,
  addYears,
  differenceInCalendarDays,
  differenceInCalendarMonths,
  differenceInCalendarYears,
} from 'date-fns';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { toDateKey, toLocalNoonDate } from './dateKey';

export type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';
export type RecurringGroupKind = 'income' | 'outflows' | 'savings';

export interface RecurringHubTag {
  id: string;
  name: string;
  color: string;
}

export interface RecurringHubCard {
  id: string;
  name: string;
  color: string | null;
}

export interface RecurringHubItem {
  id: string;
  description: string;
  type: Transaction['type'];
  group: RecurringGroupKind;
  amountCents: number;
  amount: number;
  monthlyEquivalentCents: number;
  monthlyEquivalent: number;
  recurringFrequency: RecurringFrequency;
  isIndefinite: boolean;
  recurringCount: number | null;
  remainingCount: number | null;
  baseDateKey: string;
  nextDueDateKey: string;
  daysUntil: number;
  tagId: string | null;
  tag: RecurringHubTag | null;
  cardId: string | null;
  card: RecurringHubCard | null;
}

export interface RecurringHubInput {
  transactions: Transaction[];
  tags?: Tag[];
  creditCards?: CreditCard[];
  today?: Date | string;
}

export interface RecurringHubResult {
  todayKey: string;
  income: RecurringHubItem[];
  outflows: RecurringHubItem[];
  savings: RecurringHubItem[];
  activeCount: number;
  expiredCount: number;
  monthlyIncomeCents: number;
  monthlyCommittedCents: number;
  monthlySavingsCents: number;
  netSurplusCents: number;
  monthlyIncome: number;
  monthlyCommitted: number;
  monthlySavings: number;
  netSurplus: number;
}

const MAX_INDEFINITE_SEARCH_STEPS = 2000;

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function isRecurringFrequency(value: unknown): value is RecurringFrequency {
  return value === 'daily' || value === 'weekly' || value === 'monthly' || value === 'yearly';
}

function resolveGroupKind(type: Transaction['type']): RecurringGroupKind | null {
  if (type === 'income') return 'income';
  if (type === 'expense' || type === 'daily' || type === 'credit') return 'outflows';
  if (type === 'savings') return 'savings';
  return null;
}

function toPositiveSafeCents(value: unknown): number | null {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return null;
  }
  return cents;
}

function safeAddCents(a: number, b: number): number {
  if (a <= 0) return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, b));
  if (b <= 0) return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, a));
  if (a > Number.MAX_SAFE_INTEGER - b) return Number.MAX_SAFE_INTEGER;
  return a + b;
}

function mulDivRoundCapped(amountCents: number, num: number, den: number): number {
  const q = Math.floor(amountCents / den);
  if (q > Math.floor(Number.MAX_SAFE_INTEGER / num)) {
    return Number.MAX_SAFE_INTEGER;
  }
  const r = amountCents % den;
  const scaledQ = q * num;
  const remPart = Math.round((r * num) / den);
  return safeAddCents(scaledQ, remPart);
}

/**
 * Normalize a recurring rule's amount (in integer cents) to a monthly equivalent (in integer cents).
 * Uses quotient/remainder decomposition and caps at `Number.MAX_SAFE_INTEGER` to prevent overflow.
 */
export function computeMonthlyEquivalentCents(
  amountCents: number,
  frequency: RecurringFrequency,
): number {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return 0;
  }
  switch (frequency) {
    case 'monthly':
      return amountCents;
    case 'weekly':
      return mulDivRoundCapped(amountCents, 52, 12);
    case 'yearly':
      return Math.round(amountCents / 12);
    case 'daily':
      return mulDivRoundCapped(amountCents, 365, 12);
  }
}

function advanceDate(baseDate: Date, frequency: RecurringFrequency, step: number): Date {
  switch (frequency) {
    case 'daily':
      return addDays(baseDate, step);
    case 'weekly':
      return addWeeks(baseDate, step);
    case 'monthly':
      return addMonths(baseDate, step);
    case 'yearly':
      return addYears(baseDate, step);
  }
}

function estimateStartStep(
  baseDate: Date,
  todayDate: Date,
  frequency: RecurringFrequency,
): number {
  if (toDateKey(baseDate) >= toDateKey(todayDate)) {
    return 0;
  }
  let diff = 0;
  switch (frequency) {
    case 'daily':
      diff = differenceInCalendarDays(todayDate, baseDate);
      break;
    case 'weekly':
      diff = Math.floor(differenceInCalendarDays(todayDate, baseDate) / 7);
      break;
    case 'monthly':
      diff = differenceInCalendarMonths(todayDate, baseDate);
      break;
    case 'yearly':
      diff = differenceInCalendarYears(todayDate, baseDate);
      break;
  }
  return Math.max(0, diff - 1);
}

function compareRecurringItems(a: RecurringHubItem, b: RecurringHubItem): number {
  if (a.nextDueDateKey !== b.nextDueDateKey) {
    return a.nextDueDateKey < b.nextDueDateKey ? -1 : 1;
  }

  const eqDiff = b.monthlyEquivalentCents - a.monthlyEquivalentCents;
  if (eqDiff !== 0) return eqDiff;

  const descCmp = a.description.localeCompare(b.description, undefined, {
    sensitivity: 'base',
  });
  if (descCmp !== 0) return descCmp;

  return a.id.localeCompare(b.id);
}

/**
 * Pure, timezone-safe computation for the Recurring Bills Hub:
 * - Filters active recurring transaction templates
 * - Normalizes amounts to monthly equivalents in integer cents
 * - Steps drift-free from `baseDate` to locate the next due date on or after `today`
 * - Excludes expired finite rules while reporting `expiredCount`
 * - Groups into income / fixed outflows / auto savings and resolves active tags & cards
 */
export function computeRecurringHub(input: RecurringHubInput): RecurringHubResult {
  const rawToday =
    input.today !== undefined ? toLocalNoonDate(input.today) : toLocalNoonDate(new Date());
  const todayDate = Number.isNaN(rawToday.getTime()) ? toLocalNoonDate(new Date()) : rawToday;
  const todayKey = toDateKey(todayDate);

  const safeTags = Array.isArray(input.tags)
    ? input.tags.filter((tag) => tag != null && tag.deletedAt == null)
    : [];
  const tagMap = new Map<string, RecurringHubTag>();
  for (const tag of safeTags) {
    if (typeof tag.id === 'string' && tag.id.length > 0) {
      tagMap.set(tag.id, {
        id: tag.id,
        name: tag.name ?? '',
        color: typeof tag.color === 'string' ? tag.color.trim() : '',
      });
    }
  }

  const safeCards = Array.isArray(input.creditCards)
    ? input.creditCards.filter((card) => card != null && card.deletedAt == null)
    : [];
  const cardMap = new Map<string, RecurringHubCard>();
  for (const card of safeCards) {
    if (typeof card.id === 'string' && card.id.length > 0) {
      const trimmedColor = typeof card.color === 'string' ? card.color.trim() : '';
      cardMap.set(card.id, {
        id: card.id,
        name: card.name ?? '',
        color: trimmedColor.length > 0 ? trimmedColor : null,
      });
    }
  }

  const income: RecurringHubItem[] = [];
  const outflows: RecurringHubItem[] = [];
  const savings: RecurringHubItem[] = [];

  let expiredCount = 0;
  let monthlyIncomeCents = 0;
  let monthlyCommittedCents = 0;
  let monthlySavingsCents = 0;

  const safeTransactions = Array.isArray(input.transactions) ? input.transactions : [];

  for (const tx of safeTransactions) {
    if (tx == null || tx.deletedAt != null) continue;
    if (typeof tx.id !== 'string') continue;
    const trimmedId = tx.id.trim();
    if (trimmedId.length === 0) continue;
    if (trimmedId.startsWith('virtual-') || trimmedId.includes('__occ_')) continue;

    const isRec = tx.isRecurring === true || (tx.isRecurring as unknown) === 1;
    if (!isRec) continue;

    if (!isRecurringFrequency(tx.recurringFrequency)) continue;
    const frequency = tx.recurringFrequency;

    const group = resolveGroupKind(tx.type);
    if (!group) continue;

    const amountCents = toPositiveSafeCents(tx.amount);
    if (amountCents === null) continue;

    const baseDate = toLocalNoonDate(tx.date);
    if (Number.isNaN(baseDate.getTime())) continue;
    const baseDateKey = toDateKey(baseDate);
    if (!baseDateKey) continue;

    const isIndefinite =
      tx.recurringIndefinite !== false && (tx.recurringIndefinite as unknown) !== 0;
    const rawCount = Number(tx.recurringCount);
    const maxCount = isIndefinite
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(rawCount) && rawCount >= 1
        ? Math.floor(rawCount)
        : 1;

    const startStep = estimateStartStep(baseDate, todayDate, frequency);
    if (!isIndefinite && startStep >= maxCount) {
      expiredCount += 1;
      continue;
    }

    let nextDueDate: Date | null = null;
    let nextStep = -1;
    const stepLimit = isIndefinite ? startStep + MAX_INDEFINITE_SEARCH_STEPS : maxCount;

    for (let step = startStep; step < stepLimit; step++) {
      const occDate = step === 0 ? baseDate : advanceDate(baseDate, frequency, step);
      const occKey = toDateKey(occDate);
      if (occKey >= todayKey) {
        nextDueDate = occDate;
        nextStep = step;
        break;
      }
    }

    if (!nextDueDate || nextStep < 0) {
      if (!isIndefinite) {
        expiredCount += 1;
      }
      continue;
    }

    const nextDueDateKey = toDateKey(nextDueDate);
    const daysUntil = differenceInCalendarDays(nextDueDate, todayDate);
    const monthlyEquivalentCents = computeMonthlyEquivalentCents(amountCents, frequency);
    const remainingCount = isIndefinite ? null : maxCount - nextStep;

    const resolvedTag =
      typeof tx.tagId === 'string' && tx.tagId.length > 0 ? (tagMap.get(tx.tagId) ?? null) : null;
    const resolvedCard =
      typeof tx.cardId === 'string' && tx.cardId.length > 0
        ? (cardMap.get(tx.cardId) ?? null)
        : null;

    const item: RecurringHubItem = {
      id: tx.id,
      description: (tx.description ?? '').trim(),
      type: tx.type,
      group,
      amountCents,
      amount: centsToAmount(amountCents),
      monthlyEquivalentCents,
      monthlyEquivalent: centsToAmount(monthlyEquivalentCents),
      recurringFrequency: frequency,
      isIndefinite,
      recurringCount: isIndefinite ? null : maxCount,
      remainingCount,
      baseDateKey,
      nextDueDateKey,
      daysUntil,
      tagId: resolvedTag ? resolvedTag.id : null,
      tag: resolvedTag,
      cardId: resolvedCard ? resolvedCard.id : null,
      card: resolvedCard,
    };

    if (group === 'income') {
      income.push(item);
      monthlyIncomeCents = safeAddCents(monthlyIncomeCents, monthlyEquivalentCents);
    } else if (group === 'outflows') {
      outflows.push(item);
      monthlyCommittedCents = safeAddCents(monthlyCommittedCents, monthlyEquivalentCents);
    } else {
      savings.push(item);
      monthlySavingsCents = safeAddCents(monthlySavingsCents, monthlyEquivalentCents);
    }
  }

  income.sort(compareRecurringItems);
  outflows.sort(compareRecurringItems);
  savings.sort(compareRecurringItems);

  const totalOutCents = safeAddCents(monthlyCommittedCents, monthlySavingsCents);
  const netSurplusCents = monthlyIncomeCents - totalOutCents;

  return {
    todayKey,
    income,
    outflows,
    savings,
    activeCount: income.length + outflows.length + savings.length,
    expiredCount,
    monthlyIncomeCents,
    monthlyCommittedCents,
    monthlySavingsCents,
    netSurplusCents,
    monthlyIncome: centsToAmount(monthlyIncomeCents),
    monthlyCommitted: centsToAmount(monthlyCommittedCents),
    monthlySavings: centsToAmount(monthlySavingsCents),
    netSurplus: centsToAmount(netSurplusCents),
  };
}
