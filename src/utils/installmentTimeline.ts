import { addMonths } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { resolveCreditCardDueDate } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { stripInstallmentSuffix } from './installments';

export const INSTALLMENT_TIMELINE_MONTHS = 12;

export interface InstallmentTimelineMonth {
  monthIndex: number;
  monthKey: string;
  monthDate: Date;
  totalAmount: number;
  installmentCount: number;
  freedUpAmount: number;
  finishingPlanCount: number;
  finishingPlanIds: string[];
}

export interface InstallmentPayoffPlan {
  groupId: string;
  title: string;
  cardId: string | null;
  cardName: string | null;
  cardColor: string | null;
  totalInstallments: number;
  paidCount: number;
  remainingCount: number;
  progressPercent: number;
  monthlyAmount: number;
  totalRemaining: number;
  inHorizonAmount: number;
  beyondHorizonAmount: number;
  beyondHorizonCount: number;
  nextDueDateKey: string;
  lastDueMonthKey: string;
  freedUpMonthKey: string;
  freedUpMonthDate: Date;
}

export interface InstallmentPayoffMilestone {
  monthKey: string;
  monthDate: Date;
  freedUpAmount: number;
  finishingPlanCount: number;
  planIds: string[];
  isWithinHorizon: boolean;
}

export interface InstallmentPayoffTimeline {
  todayKey: string;
  currentMonthKey: string;
  horizonEndMonthKey: string;
  activePlanCount: number;
  totalRemaining: number;
  inHorizonAmount: number;
  beyondHorizonAmount: number;
  beyondHorizonCount: number;
  currentMonthAmount: number;
  maxMonthAmount: number;
  debtFreeMonthKey: string | null;
  debtFreeMonthDate: Date | null;
  months: InstallmentTimelineMonth[];
  plans: InstallmentPayoffPlan[];
  milestones: InstallmentPayoffMilestone[];
}

export interface BuildInstallmentTimelineInput {
  transactions: Transaction[];
  creditCards?: CreditCard[];
  today?: Date | string;
}

interface NormalizedInstallmentEntry {
  groupId: string;
  cents: number;
  title: string;
  cardId: string | null;
  cardName: string | null;
  cardColor: string | null;
  dueDateKey: string;
  dueMonthKey: string;
  installmentIndex: number | null;
  installmentTotal: number | null;
}

interface MutableMonthBucket {
  monthIndex: number;
  monthKey: string;
  monthDate: Date;
  totalCents: number;
  installmentCount: number;
  freedUpCents: number;
  finishingPlanCount: number;
  finishingPlanIds: string[];
}

interface MutableMilestone {
  monthKey: string;
  monthDate: Date;
  freedUpCents: number;
  finishingPlanCount: number;
  planIds: string[];
  isWithinHorizon: boolean;
}

function toPositiveCents(value: number | null | undefined): number {
  if (value == null) return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return 0;
  return cents;
}

function safeAddCents(a: number, b: number): number {
  if (a <= 0) return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, b));
  if (b <= 0) return Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, a));
  if (a > Number.MAX_SAFE_INTEGER - b) return Number.MAX_SAFE_INTEGER;
  return a + b;
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function hasValidCycleConfig(card: CreditCard): boolean {
  if (card.closingDay == null || card.dueDay == null) return false;
  const closing = Number(card.closingDay);
  const due = Number(card.dueDay);
  return Number.isFinite(closing) && Number.isFinite(due) && closing >= 1 && due >= 1;
}

function toPositiveIntOrNull(value: number | null | undefined): number | null {
  if (value == null) return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1) return null;
  const floored = Math.floor(num);
  return Number.isSafeInteger(floored) ? floored : null;
}

function resolveAnchorDate(todayInput?: Date | string): Date {
  if (todayInput !== undefined) {
    const key = getDateKey(todayInput);
    if (key) {
      const parsed = parseDateKey(key);
      if (!Number.isNaN(parsed.getTime())) {
        return parsed;
      }
    }
    const local = toLocalNoonDate(todayInput);
    if (!Number.isNaN(local.getTime())) {
      return local;
    }
  }
  return toLocalNoonDate(new Date());
}

/**
 * Build a 12-month credit card installment payoff timeline and cash-freed-up
 * milestone schedule from existing installment transactions.
 *
 * Pure, integer-cent accurate, timezone-safe, and does not expand recurring rules.
 */
export function buildInstallmentPayoffTimeline(
  input: BuildInstallmentTimelineInput,
): InstallmentPayoffTimeline {
  const today = resolveAnchorDate(input.today);
  const todayKey = toDateKey(today);
  const startMonth = new Date(today.getFullYear(), today.getMonth(), 1, 12, 0, 0, 0);
  const currentMonthKey = toDateKey(startMonth).slice(0, 7);

  const monthBuckets: MutableMonthBucket[] = [];
  const monthBucketByKey = new Map<string, MutableMonthBucket>();

  for (let i = 0; i < INSTALLMENT_TIMELINE_MONTHS; i++) {
    const monthDate = addMonths(startMonth, i);
    const monthKey = toDateKey(monthDate).slice(0, 7);
    const bucket: MutableMonthBucket = {
      monthIndex: i,
      monthKey,
      monthDate,
      totalCents: 0,
      installmentCount: 0,
      freedUpCents: 0,
      finishingPlanCount: 0,
      finishingPlanIds: [],
    };
    monthBuckets.push(bucket);
    monthBucketByKey.set(monthKey, bucket);
  }

  const horizonEndMonthKey = monthBuckets[monthBuckets.length - 1].monthKey;

  const activeCardMap = new Map<string, CreditCard>();
  for (const card of input.creditCards ?? []) {
    if (card != null && card.deletedAt == null && card.id) {
      activeCardMap.set(card.id, card);
    }
  }

  const entriesByGroup = new Map<string, NormalizedInstallmentEntry[]>();

  for (const tx of input.transactions ?? []) {
    if (
      tx == null ||
      tx.deletedAt != null ||
      tx.type !== 'credit'
    ) {
      continue;
    }

    if (typeof tx.id === 'string' && (tx.id.startsWith('virtual-') || tx.id.includes('__occ_'))) {
      continue;
    }

    const groupId = tx.installmentGroupId == null ? '' : String(tx.installmentGroupId).trim();
    if (!groupId) {
      continue;
    }

    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;

    const rawDateKey = getDateKey(tx.date);
    if (!rawDateKey) continue;

    const card = tx.cardId ? activeCardMap.get(tx.cardId) : undefined;
    const shiftedDate =
      card && hasValidCycleConfig(card)
        ? resolveCreditCardDueDate(rawDateKey, card)
        : toLocalNoonDate(rawDateKey);

    if (Number.isNaN(shiftedDate.getTime())) continue;
    const dueDateKey = toDateKey(shiftedDate);
    if (!dueDateKey) continue;

    const cardName = card ? (card.name || '').trim() || null : null;
    const cardColor = card ? (card.color || '').trim() || null : null;

    const entry: NormalizedInstallmentEntry = {
      groupId,
      cents,
      title: stripInstallmentSuffix(tx.description || ''),
      cardId: card ? card.id : null,
      cardName,
      cardColor,
      dueDateKey,
      dueMonthKey: dueDateKey.slice(0, 7),
      installmentIndex: toPositiveIntOrNull(tx.installmentIndex),
      installmentTotal: toPositiveIntOrNull(tx.installmentTotal),
    };

    const existing = entriesByGroup.get(groupId);
    if (existing) {
      existing.push(entry);
    } else {
      entriesByGroup.set(groupId, [entry]);
    }
  }

  const plans: InstallmentPayoffPlan[] = [];
  const planRemainingCentsByGroup = new Map<string, number>();
  const milestoneMap = new Map<string, MutableMilestone>();

  let portfolioTotalRemainingCents = 0;
  let portfolioInHorizonCents = 0;
  let portfolioBeyondHorizonCents = 0;
  let portfolioBeyondHorizonCount = 0;

  for (const [groupId, groupEntries] of entriesByGroup.entries()) {
    const remainingEntries = groupEntries.filter(
      (entry) => entry.dueMonthKey >= currentMonthKey,
    );

    if (remainingEntries.length === 0) {
      continue;
    }

    remainingEntries.sort((a, b) => {
      const dateCmp = a.dueDateKey.localeCompare(b.dueDateKey);
      if (dateCmp !== 0) return dateCmp;
      return (a.installmentIndex ?? 0) - (b.installmentIndex ?? 0);
    });

    let maxDeclaredTotal = 0;
    let resolvedTitle = '';
    let resolvedCardId: string | null = null;
    let resolvedCardName: string | null = null;
    let resolvedCardColor: string | null = null;

    // Prefer sorted remaining entries so title/card reflect the active portion of the plan.
    for (const entry of remainingEntries) {
      if (!resolvedTitle && entry.title) {
        resolvedTitle = entry.title;
      }
      if (resolvedCardId == null && entry.cardId != null) {
        resolvedCardId = entry.cardId;
        resolvedCardName = entry.cardName;
        resolvedCardColor = entry.cardColor;
      }
    }

    for (const entry of groupEntries) {
      if (entry.installmentTotal != null && entry.installmentTotal > maxDeclaredTotal) {
        maxDeclaredTotal = entry.installmentTotal;
      }
      if (entry.installmentIndex != null && entry.installmentIndex > maxDeclaredTotal) {
        maxDeclaredTotal = entry.installmentIndex;
      }
      if (!resolvedTitle && entry.title) {
        resolvedTitle = entry.title;
      }
      if (resolvedCardId == null && entry.cardId != null) {
        resolvedCardId = entry.cardId;
        resolvedCardName = entry.cardName;
        resolvedCardColor = entry.cardColor;
      }
    }

    const totalInstallments = Math.max(groupEntries.length, maxDeclaredTotal);
    const remainingCount = remainingEntries.length;
    const paidCount = Math.max(0, totalInstallments - remainingCount);
    const progressPercent =
      totalInstallments > 0
        ? Math.min(100, Math.max(0, Math.round((paidCount / totalInstallments) * 100)))
        : 0;

    let planTotalRemainingCents = 0;
    let planInHorizonCents = 0;
    let planBeyondHorizonCents = 0;
    let planBeyondHorizonCount = 0;

    for (const entry of remainingEntries) {
      planTotalRemainingCents = safeAddCents(planTotalRemainingCents, entry.cents);
      const bucket = monthBucketByKey.get(entry.dueMonthKey);
      if (bucket) {
        planInHorizonCents = safeAddCents(planInHorizonCents, entry.cents);
        bucket.totalCents = safeAddCents(bucket.totalCents, entry.cents);
        bucket.installmentCount += 1;
      } else if (entry.dueMonthKey > horizonEndMonthKey) {
        planBeyondHorizonCents = safeAddCents(planBeyondHorizonCents, entry.cents);
        planBeyondHorizonCount += 1;
      }
    }

    portfolioTotalRemainingCents = safeAddCents(
      portfolioTotalRemainingCents,
      planTotalRemainingCents,
    );
    portfolioInHorizonCents = safeAddCents(portfolioInHorizonCents, planInHorizonCents);
    portfolioBeyondHorizonCents = safeAddCents(
      portfolioBeyondHorizonCents,
      planBeyondHorizonCents,
    );
    portfolioBeyondHorizonCount += planBeyondHorizonCount;

    const nextDueDateKey = remainingEntries[0].dueDateKey;
    const lastDueMonthKey = remainingEntries[remainingEntries.length - 1].dueMonthKey;

    let freedUpCents = 0;
    for (const entry of remainingEntries) {
      if (entry.dueMonthKey === lastDueMonthKey) {
        freedUpCents = safeAddCents(freedUpCents, entry.cents);
      }
    }

    const lastDueMonthDate = parseDateKey(`${lastDueMonthKey}-01`);
    const freedUpMonthDate = addMonths(lastDueMonthDate, 1);
    const freedUpMonthKey = toDateKey(freedUpMonthDate).slice(0, 7);

    const freedBucket = monthBucketByKey.get(freedUpMonthKey);
    if (freedBucket) {
      freedBucket.freedUpCents = safeAddCents(freedBucket.freedUpCents, freedUpCents);
      freedBucket.finishingPlanCount += 1;
      freedBucket.finishingPlanIds.push(groupId);
    }

    const existingMilestone = milestoneMap.get(freedUpMonthKey);
    if (existingMilestone) {
      existingMilestone.freedUpCents = safeAddCents(existingMilestone.freedUpCents, freedUpCents);
      existingMilestone.finishingPlanCount += 1;
      existingMilestone.planIds.push(groupId);
    } else {
      milestoneMap.set(freedUpMonthKey, {
        monthKey: freedUpMonthKey,
        monthDate: freedUpMonthDate,
        freedUpCents,
        finishingPlanCount: 1,
        planIds: [groupId],
        isWithinHorizon: Boolean(freedBucket),
      });
    }

    planRemainingCentsByGroup.set(groupId, planTotalRemainingCents);

    plans.push({
      groupId,
      title: resolvedTitle,
      cardId: resolvedCardId,
      cardName: resolvedCardName,
      cardColor: resolvedCardColor,
      totalInstallments,
      paidCount,
      remainingCount,
      progressPercent,
      monthlyAmount: centsToAmount(freedUpCents),
      totalRemaining: centsToAmount(planTotalRemainingCents),
      inHorizonAmount: centsToAmount(planInHorizonCents),
      beyondHorizonAmount: centsToAmount(planBeyondHorizonCents),
      beyondHorizonCount: planBeyondHorizonCount,
      nextDueDateKey,
      lastDueMonthKey,
      freedUpMonthKey,
      freedUpMonthDate,
    });
  }

  plans.sort((a, b) => {
    const lastCmp = a.lastDueMonthKey.localeCompare(b.lastDueMonthKey);
    if (lastCmp !== 0) return lastCmp;
    const remDiff =
      (planRemainingCentsByGroup.get(b.groupId) ?? 0) -
      (planRemainingCentsByGroup.get(a.groupId) ?? 0);
    if (remDiff !== 0) return remDiff;
    const titleCmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (titleCmp !== 0) return titleCmp;
    return a.groupId.localeCompare(b.groupId);
  });

  const milestones: InstallmentPayoffMilestone[] = Array.from(milestoneMap.values())
    .sort((a, b) => a.monthKey.localeCompare(b.monthKey))
    .map((m) => ({
      monthKey: m.monthKey,
      monthDate: m.monthDate,
      freedUpAmount: centsToAmount(m.freedUpCents),
      finishingPlanCount: m.finishingPlanCount,
      planIds: m.planIds,
      isWithinHorizon: m.isWithinHorizon,
    }));

  let maxMonthCents = 0;
  const months: InstallmentTimelineMonth[] = monthBuckets.map((bucket) => {
    if (bucket.totalCents > maxMonthCents) {
      maxMonthCents = bucket.totalCents;
    }
    return {
      monthIndex: bucket.monthIndex,
      monthKey: bucket.monthKey,
      monthDate: bucket.monthDate,
      totalAmount: centsToAmount(bucket.totalCents),
      installmentCount: bucket.installmentCount,
      freedUpAmount: centsToAmount(bucket.freedUpCents),
      finishingPlanCount: bucket.finishingPlanCount,
      finishingPlanIds: bucket.finishingPlanIds,
    };
  });

  const lastMilestone = milestones.length > 0 ? milestones[milestones.length - 1] : null;

  return {
    todayKey,
    currentMonthKey,
    horizonEndMonthKey,
    activePlanCount: plans.length,
    totalRemaining: centsToAmount(portfolioTotalRemainingCents),
    inHorizonAmount: centsToAmount(portfolioInHorizonCents),
    beyondHorizonAmount: centsToAmount(portfolioBeyondHorizonCents),
    beyondHorizonCount: portfolioBeyondHorizonCount,
    currentMonthAmount: months[0]?.totalAmount ?? 0,
    maxMonthAmount: centsToAmount(maxMonthCents),
    debtFreeMonthKey: lastMilestone ? lastMilestone.monthKey : null,
    debtFreeMonthDate: lastMilestone ? lastMilestone.monthDate : null,
    months,
    plans,
    milestones,
  };
}
