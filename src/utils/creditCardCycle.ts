import {
  addDays,
  addMonths,
  differenceInCalendarDays,
  endOfMonth,
  getDaysInMonth,
  startOfMonth,
} from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { getDateKey, toDateKey, toLocalNoonDate, toLocalNoonIso } from './dateKey';
import { expandRecurringTransactions } from './recurrence';

export const CREDIT_CARD_LIMITS_CONFIG_KEY = 'credit_card_limits';

export type StatementKind = 'closed' | 'open' | 'next';
export type CountdownUrgency = 'today' | 'soon' | 'upcoming';
export type UtilizationStatus =
  | 'idle'
  | 'healthy'
  | 'moderate'
  | 'high'
  | 'over'
  | 'unconfigured';

export interface StatementCycleWindow {
  closingYear: number;
  closingMonth: number;
  periodStart: Date;
  periodEnd: Date;
  closingDate: Date;
  dueDate: Date;
  periodStartKey: string;
  periodEndKey: string;
  closingDateKey: string;
  dueDateKey: string;
}

export interface StatementTransactionItem {
  id: string;
  sourceId: string;
  description: string;
  amount: number;
  purchaseDateKey: string;
  dueDateKey: string | null;
  tagId: string | null;
  isRecurring: boolean;
  isOccurrence: boolean;
  recurringFrequency?: Transaction['recurringFrequency'];
  installmentIndex?: number | null;
  installmentTotal?: number | null;
}

export interface StatementCycleSummary {
  kind: StatementKind;
  periodStartKey: string;
  periodEndKey: string;
  closingDateKey: string | null;
  dueDateKey: string | null;
  daysUntilClose: number | null;
  daysUntilDue: number | null;
  closeUrgency: CountdownUrgency | null;
  dueUrgency: CountdownUrgency | null;
  total: number;
  transactionCount: number;
  transactions: StatementTransactionItem[];
}

export interface CycleCountdown {
  dateKey: string;
  daysUntil: number;
  urgency: CountdownUrgency;
}

export interface CycleProgress {
  elapsedDays: number;
  totalDays: number;
  percent: number;
}

export interface CardUtilizationSummary {
  mode: 'limit' | 'unconfigured';
  creditLimit: number | null;
  activeBalance: number;
  openTotal: number;
  nextTotal: number;
  utilizationPercent: number | null;
  availableAmount: number | null;
  portfolioSharePercent: number;
  status: UtilizationStatus;
}

export interface CreditCardStatementBreakdown {
  card: CreditCard;
  todayKey: string;
  hasCycleConfig: boolean;
  closedStatement: StatementCycleSummary | null;
  openStatement: StatementCycleSummary;
  nextStatement: StatementCycleSummary;
  closingCountdown: CycleCountdown | null;
  dueCountdown: CycleCountdown | null;
  cycleProgress: CycleProgress | null;
  utilization: CardUtilizationSummary;
}

export interface CreditCardsPortfolioOverview {
  todayKey: string;
  cards: CreditCardStatementBreakdown[];
  totalClosedUnpaid: number;
  totalOpen: number;
  totalNext: number;
  totalActiveBalance: number;
  configuredLimitActiveBalance: number;
  totalConfiguredLimit: number;
  configuredLimitCardCount: number;
  overallUtilizationPercent: number | null;
  overallUtilizationStatus: UtilizationStatus;
}

export interface ComputeCardStatementBreakdownInput {
  card: CreditCard;
  transactions: Transaction[];
  today?: Date | string;
  creditLimit?: number | null;
  totalPortfolioActiveCents?: number;
}

export interface BuildCreditCardsOverviewInput {
  creditCards: CreditCard[];
  transactions: Transaction[];
  today?: Date | string;
  limitsByCardId?: Record<string, number>;
}

/**
 * Resolve the statement due date for a credit card purchase.
 *
 * Rules:
 * - If purchase day > closingDay, the purchase enters the next billing cycle (+1 month).
 * - If dueDay <= closingDay, the due date wraps into the month following the closing month (+1 month).
 * - The resulting day is clamped to the last day of the target month (e.g., Feb 28/29).
 * - If closingDay or dueDay is missing/invalid, returns the normalized purchase date unchanged.
 */
export function resolveCreditCardDueDate(
  purchaseDate: Date | string,
  card: Pick<CreditCard, 'closingDay' | 'dueDay'>
): Date {
  const purchase = toLocalNoonDate(purchaseDate);
  if (Number.isNaN(purchase.getTime())) {
    return new Date(NaN);
  }

  const rawClosing = Number(card.closingDay);
  const rawDue = Number(card.dueDay);
  if (
    !Number.isFinite(rawClosing) ||
    !Number.isFinite(rawDue) ||
    rawClosing < 1 ||
    rawDue < 1
  ) {
    return purchase;
  }

  const closingDay = Math.min(31, Math.floor(rawClosing));
  const dueDay = Math.min(31, Math.floor(rawDue));

  let monthOffset = 0;
  if (purchase.getDate() > closingDay) {
    monthOffset += 1;
  }
  if (dueDay <= closingDay) {
    monthOffset += 1;
  }

  const targetMonthStart = new Date(
    purchase.getFullYear(),
    purchase.getMonth() + monthOffset,
    1,
    12,
    0,
    0,
    0
  );
  const daysInTargetMonth = new Date(
    targetMonthStart.getFullYear(),
    targetMonthStart.getMonth() + 1,
    0
  ).getDate();

  const clampedDay = Math.min(dueDay, daysInTargetMonth);
  return new Date(
    targetMonthStart.getFullYear(),
    targetMonthStart.getMonth(),
    clampedDay,
    12,
    0,
    0,
    0
  );
}

const creditCycleCache = new WeakMap<Transaction[], WeakMap<CreditCard[], Transaction[]>>();

/**
 * Shift `type === 'credit'` transactions with a matching `cardId` to their statement due date.
 * Non-credit transactions, transactions without a matching card, or invalid dates are left unchanged.
 * Memoized by (transactions, creditCards) array identity for O(1) cross-screen reuse.
 */
export function applyCreditCardCycles<T extends Transaction>(
  transactions: T[],
  creditCards: CreditCard[] = []
): T[] {
  if (!creditCards || creditCards.length === 0) {
    return transactions;
  }

  const byCards = creditCycleCache.get(transactions);
  const cached = byCards?.get(creditCards);
  if (cached) {
    return cached as T[];
  }

  const cardMap = new Map<string, CreditCard>();
  for (const card of creditCards) {
    cardMap.set(card.id, card);
  }

  const result = transactions.map((tx) => {
    if (tx.type !== 'credit' || !tx.cardId) {
      return tx;
    }
    const card = cardMap.get(tx.cardId);
    if (!card) {
      return tx;
    }
    const dueDate = resolveCreditCardDueDate(tx.date, card);
    if (Number.isNaN(dueDate.getTime())) {
      return tx;
    }
    return {
      ...tx,
      date: toLocalNoonIso(dueDate),
    };
  });

  let nextByCards = byCards;
  if (!nextByCards) {
    nextByCards = new WeakMap<CreditCard[], Transaction[]>();
    creditCycleCache.set(transactions, nextByCards);
  }
  nextByCards.set(creditCards, result);
  return result;
}

function normalizeDayOfMonth(raw: number | null | undefined): number | null {
  if (raw == null) return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 1) return null;
  return Math.min(31, Math.floor(num));
}

function clampDayOfMonth(year: number, monthIndex: number, day: number): Date {
  const monthAnchor = new Date(year, monthIndex, 1, 12, 0, 0, 0);
  const daysInMonth = getDaysInMonth(monthAnchor);
  const clamped = Math.min(day, daysInMonth);
  return new Date(
    monthAnchor.getFullYear(),
    monthAnchor.getMonth(),
    clamped,
    12,
    0,
    0,
    0,
  );
}

function toPositiveCents(value: number | null | undefined): number {
  if (value == null) return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100);
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function classifyCountdownUrgency(daysUntil: number): CountdownUrgency {
  if (daysUntil <= 0) return 'today';
  if (daysUntil <= 3) return 'soon';
  return 'upcoming';
}

function classifyUtilizationStatus(
  activeCents: number,
  utilizationPercent: number,
): UtilizationStatus {
  if (activeCents <= 0) return 'idle';
  if (utilizationPercent < 30) return 'healthy';
  if (utilizationPercent < 80) return 'moderate';
  if (utilizationPercent < 100) return 'high';
  return 'over';
}

function resolveNextSingleDayCountdown(
  anchor: Date,
  dayOfMonth: number,
): CycleCountdown {
  const thisMonthCandidate = clampDayOfMonth(
    anchor.getFullYear(),
    anchor.getMonth(),
    dayOfMonth,
  );
  const target =
    differenceInCalendarDays(thisMonthCandidate, anchor) >= 0
      ? thisMonthCandidate
      : clampDayOfMonth(anchor.getFullYear(), anchor.getMonth() + 1, dayOfMonth);

  const daysUntil = differenceInCalendarDays(target, anchor);
  return {
    dateKey: toDateKey(target),
    daysUntil,
    urgency: classifyCountdownUrgency(daysUntil),
  };
}

function sortStatementTransactions(items: StatementTransactionItem[]): void {
  items.sort((a, b) => {
    const dateCmp = b.purchaseDateKey.localeCompare(a.purchaseDateKey);
    if (dateCmp !== 0) return dateCmp;

    const amountDiff = Math.round(b.amount * 100) - Math.round(a.amount * 100);
    if (amountDiff !== 0) return amountDiff;

    const descCmp = a.description.localeCompare(b.description, undefined, {
      sensitivity: 'base',
    });
    if (descCmp !== 0) return descCmp;

    return a.id.localeCompare(b.id);
  });
}

/**
 * Resolve the exact billing period, closing date, and due date for the statement
 * that closes in `(closingYear, closingMonth)` (0-indexed month; overflow/underflow supported).
 *
 * Returns `null` if the card does not have both a valid `closingDay` and `dueDay`.
 */
export function resolveStatementCycleWindow(
  closingYear: number,
  closingMonth: number,
  card: Pick<CreditCard, 'closingDay' | 'dueDay'>,
): StatementCycleWindow | null {
  const closingDay = normalizeDayOfMonth(card.closingDay);
  const dueDay = normalizeDayOfMonth(card.dueDay);
  if (closingDay == null || dueDay == null) {
    return null;
  }

  const normalizedMonthAnchor = new Date(closingYear, closingMonth, 1, 12, 0, 0, 0);
  if (Number.isNaN(normalizedMonthAnchor.getTime())) {
    return null;
  }

  const year = normalizedMonthAnchor.getFullYear();
  const month = normalizedMonthAnchor.getMonth();

  const closingDate = clampDayOfMonth(year, month, closingDay);
  const prevClosingDate = clampDayOfMonth(year, month - 1, closingDay);
  const periodStart = toLocalNoonDate(addDays(prevClosingDate, 1));
  const periodEnd = closingDate;
  const dueMonthOffset = dueDay <= closingDay ? 1 : 0;
  const dueDate = clampDayOfMonth(year, month + dueMonthOffset, dueDay);

  return {
    closingYear: year,
    closingMonth: month,
    periodStart,
    periodEnd,
    closingDate,
    dueDate,
    periodStartKey: toDateKey(periodStart),
    periodEndKey: toDateKey(periodEnd),
    closingDateKey: toDateKey(closingDate),
    dueDateKey: toDateKey(dueDate),
  };
}

function buildStatementSummaryFromWindow(
  kind: StatementKind,
  window: StatementCycleWindow,
  today: Date,
  items: StatementTransactionItem[],
): StatementCycleSummary {
  sortStatementTransactions(items);
  let totalCents = 0;
  for (const item of items) {
    totalCents += toPositiveCents(item.amount);
  }

  const daysUntilClose = differenceInCalendarDays(window.closingDate, today);
  const daysUntilDue = differenceInCalendarDays(window.dueDate, today);

  return {
    kind,
    periodStartKey: window.periodStartKey,
    periodEndKey: window.periodEndKey,
    closingDateKey: window.closingDateKey,
    dueDateKey: window.dueDateKey,
    daysUntilClose,
    daysUntilDue,
    closeUrgency: daysUntilClose >= 0 ? classifyCountdownUrgency(daysUntilClose) : null,
    dueUrgency: daysUntilDue >= 0 ? classifyCountdownUrgency(daysUntilDue) : null,
    total: centsToAmount(totalCents),
    transactionCount: items.length,
    transactions: items,
  };
}

function buildFallbackStatementSummary(
  kind: 'open' | 'next',
  periodStart: Date,
  periodEnd: Date,
  items: StatementTransactionItem[],
): StatementCycleSummary {
  sortStatementTransactions(items);
  let totalCents = 0;
  for (const item of items) {
    totalCents += toPositiveCents(item.amount);
  }

  return {
    kind,
    periodStartKey: toDateKey(periodStart),
    periodEndKey: toDateKey(periodEnd),
    closingDateKey: null,
    dueDateKey: null,
    daysUntilClose: null,
    daysUntilDue: null,
    closeUrgency: null,
    dueUrgency: null,
    total: centsToAmount(totalCents),
    transactionCount: items.length,
    transactions: items,
  };
}

/**
 * Compute a single credit card's statement breakdown (closed awaiting payment if in
 * grace window, current open statement, next statement), countdowns, cycle progress,
 * and utilization metrics.
 */
export function computeCardStatementBreakdown(
  input: ComputeCardStatementBreakdownInput,
): CreditCardStatementBreakdown {
  const { card } = input;
  const rawToday = input.today ?? new Date();
  const parsedToday = toLocalNoonDate(rawToday);
  const today = Number.isNaN(parsedToday.getTime())
    ? toLocalNoonDate(new Date())
    : parsedToday;
  const todayKey = toDateKey(today);

  const closingDay = normalizeDayOfMonth(card.closingDay);
  const dueDay = normalizeDayOfMonth(card.dueDay);
  const hasCycleConfig = closingDay != null && dueDay != null;

  const limitCents = toPositiveCents(input.creditLimit);
  const creditLimit = limitCents > 0 ? centsToAmount(limitCents) : null;

  // Filter strictly to active positive credit charges belonging to this card
  const cardTransactions = (input.transactions ?? []).filter(
    (tx) =>
      tx != null &&
      tx.deletedAt == null &&
      tx.type === 'credit' &&
      tx.cardId === card.id &&
      toPositiveCents(tx.amount) > 0,
  );

  let closedStatement: StatementCycleSummary | null = null;
  let openStatement: StatementCycleSummary;
  let nextStatement: StatementCycleSummary;
  let closingCountdown: CycleCountdown | null = null;
  let dueCountdown: CycleCountdown | null = null;
  let cycleProgress: CycleProgress | null = null;

  if (hasCycleConfig) {
    const thisMonthClosing = clampDayOfMonth(
      today.getFullYear(),
      today.getMonth(),
      closingDay,
    );
    const isPastThisMonthClosing = differenceInCalendarDays(today, thisMonthClosing) > 0;
    const openClosingYear = today.getFullYear();
    const openClosingMonth = today.getMonth() + (isPastThisMonthClosing ? 1 : 0);

    const openWindow = resolveStatementCycleWindow(
      openClosingYear,
      openClosingMonth,
      card,
    )!;
    const nextWindow = resolveStatementCycleWindow(
      openWindow.closingYear,
      openWindow.closingMonth + 1,
      card,
    )!;
    const prevWindow = resolveStatementCycleWindow(
      openWindow.closingYear,
      openWindow.closingMonth - 1,
      card,
    )!;

    const includeClosed = differenceInCalendarDays(prevWindow.dueDate, today) >= 0;
    const closedWindow = includeClosed ? prevWindow : null;

    const spanStart = closedWindow ? closedWindow.periodStart : openWindow.periodStart;
    const spanEnd = nextWindow.periodEnd;

    const expanded = expandRecurringTransactions(cardTransactions, spanStart, spanEnd);

    const closedItems: StatementTransactionItem[] = [];
    const openItems: StatementTransactionItem[] = [];
    const nextItems: StatementTransactionItem[] = [];

    for (const tx of expanded) {
      const amountCents = toPositiveCents(tx.amount);
      if (amountCents <= 0) continue;
      const purchaseDateKey = getDateKey(tx.date);
      if (!purchaseDateKey) continue;

      const baseItem = {
        id: tx.id,
        sourceId: tx.sourceId,
        description: (tx.description || '').trim(),
        amount: centsToAmount(amountCents),
        purchaseDateKey,
        tagId: tx.tagId || null,
        isRecurring: Boolean(tx.isRecurring && tx.recurringFrequency),
        isOccurrence: Boolean(tx.isOccurrence),
        recurringFrequency: tx.recurringFrequency,
        installmentIndex: tx.installmentIndex ?? null,
        installmentTotal: tx.installmentTotal ?? null,
      };

      if (
        closedWindow &&
        purchaseDateKey >= closedWindow.periodStartKey &&
        purchaseDateKey <= closedWindow.periodEndKey
      ) {
        closedItems.push({ ...baseItem, dueDateKey: closedWindow.dueDateKey });
      } else if (
        purchaseDateKey >= openWindow.periodStartKey &&
        purchaseDateKey <= openWindow.periodEndKey
      ) {
        openItems.push({ ...baseItem, dueDateKey: openWindow.dueDateKey });
      } else if (
        purchaseDateKey >= nextWindow.periodStartKey &&
        purchaseDateKey <= nextWindow.periodEndKey
      ) {
        nextItems.push({ ...baseItem, dueDateKey: nextWindow.dueDateKey });
      }
    }

    closedStatement = closedWindow
      ? buildStatementSummaryFromWindow('closed', closedWindow, today, closedItems)
      : null;
    openStatement = buildStatementSummaryFromWindow('open', openWindow, today, openItems);
    nextStatement = buildStatementSummaryFromWindow('next', nextWindow, today, nextItems);

    const daysUntilClose = Math.max(0, openStatement.daysUntilClose ?? 0);
    closingCountdown = {
      dateKey: openWindow.closingDateKey,
      daysUntil: daysUntilClose,
      urgency: classifyCountdownUrgency(daysUntilClose),
    };

    const nextDueSource = closedStatement ?? openStatement;
    const daysUntilDue = Math.max(0, nextDueSource.daysUntilDue ?? 0);
    dueCountdown = {
      dateKey: nextDueSource.dueDateKey!,
      daysUntil: daysUntilDue,
      urgency: classifyCountdownUrgency(daysUntilDue),
    };

    const totalDays = Math.max(
      1,
      differenceInCalendarDays(openWindow.periodEnd, openWindow.periodStart) + 1,
    );
    const rawElapsed = differenceInCalendarDays(today, openWindow.periodStart) + 1;
    const elapsedDays = Math.min(totalDays, Math.max(1, rawElapsed));
    cycleProgress = {
      elapsedDays,
      totalDays,
      percent: Math.round((elapsedDays / totalDays) * 100),
    };
  } else {
    // Graceful fallback: current calendar month (open) and next calendar month (next)
    const openStart = toLocalNoonDate(startOfMonth(today));
    const openEnd = toLocalNoonDate(endOfMonth(today));
    const nextMonthAnchor = addMonths(openStart, 1);
    const nextStart = toLocalNoonDate(startOfMonth(nextMonthAnchor));
    const nextEnd = toLocalNoonDate(endOfMonth(nextMonthAnchor));

    const openStartKey = toDateKey(openStart);
    const openEndKey = toDateKey(openEnd);
    const nextStartKey = toDateKey(nextStart);
    const nextEndKey = toDateKey(nextEnd);

    const expanded = expandRecurringTransactions(cardTransactions, openStart, nextEnd);
    const openItems: StatementTransactionItem[] = [];
    const nextItems: StatementTransactionItem[] = [];

    for (const tx of expanded) {
      const amountCents = toPositiveCents(tx.amount);
      if (amountCents <= 0) continue;
      const purchaseDateKey = getDateKey(tx.date);
      if (!purchaseDateKey) continue;

      const item: StatementTransactionItem = {
        id: tx.id,
        sourceId: tx.sourceId,
        description: (tx.description || '').trim(),
        amount: centsToAmount(amountCents),
        purchaseDateKey,
        dueDateKey: null,
        tagId: tx.tagId || null,
        isRecurring: Boolean(tx.isRecurring && tx.recurringFrequency),
        isOccurrence: Boolean(tx.isOccurrence),
        recurringFrequency: tx.recurringFrequency,
        installmentIndex: tx.installmentIndex ?? null,
        installmentTotal: tx.installmentTotal ?? null,
      };

      if (purchaseDateKey >= openStartKey && purchaseDateKey <= openEndKey) {
        openItems.push(item);
      } else if (purchaseDateKey >= nextStartKey && purchaseDateKey <= nextEndKey) {
        nextItems.push(item);
      }
    }

    openStatement = buildFallbackStatementSummary('open', openStart, openEnd, openItems);
    nextStatement = buildFallbackStatementSummary('next', nextStart, nextEnd, nextItems);

    if (closingDay != null) {
      closingCountdown = resolveNextSingleDayCountdown(today, closingDay);
    }
    if (dueDay != null) {
      dueCountdown = resolveNextSingleDayCountdown(today, dueDay);
    }
  }

  const closedCents = closedStatement ? toPositiveCents(closedStatement.total) : 0;
  const openCents = toPositiveCents(openStatement.total);
  const nextCents = toPositiveCents(nextStatement.total);
  const activeCents = closedCents + openCents;

  const portfolioDenominatorCents =
    input.totalPortfolioActiveCents !== undefined
      ? Math.max(0, Math.round(input.totalPortfolioActiveCents))
      : activeCents;

  const portfolioSharePercent =
    portfolioDenominatorCents > 0 && activeCents > 0
      ? Number(((activeCents / portfolioDenominatorCents) * 100).toFixed(1))
      : 0;

  let utilization: CardUtilizationSummary;
  if (creditLimit != null && limitCents > 0) {
    const utilizationPercent = Number(((activeCents / limitCents) * 100).toFixed(1));
    const availableCents = limitCents - activeCents;
    utilization = {
      mode: 'limit',
      creditLimit,
      activeBalance: centsToAmount(activeCents),
      openTotal: centsToAmount(openCents),
      nextTotal: centsToAmount(nextCents),
      utilizationPercent,
      availableAmount: centsToAmount(availableCents),
      portfolioSharePercent,
      status: classifyUtilizationStatus(activeCents, utilizationPercent),
    };
  } else {
    utilization = {
      mode: 'unconfigured',
      creditLimit: null,
      activeBalance: centsToAmount(activeCents),
      openTotal: centsToAmount(openCents),
      nextTotal: centsToAmount(nextCents),
      utilizationPercent: null,
      availableAmount: null,
      portfolioSharePercent,
      status: 'unconfigured',
    };
  }

  return {
    card,
    todayKey,
    hasCycleConfig,
    closedStatement,
    openStatement,
    nextStatement,
    closingCountdown,
    dueCountdown,
    cycleProgress,
    utilization,
  };
}

/**
 * Build a portfolio-wide overview across all active credit cards, computing
 * per-card statement breakdowns, portfolio spend share percentages, and combined
 * limit utilization metrics.
 */
export function buildCreditCardsOverview(
  input: BuildCreditCardsOverviewInput,
): CreditCardsPortfolioOverview {
  const rawToday = input.today ?? new Date();
  const parsedToday = toLocalNoonDate(rawToday);
  const today = Number.isNaN(parsedToday.getTime())
    ? toLocalNoonDate(new Date())
    : parsedToday;
  const todayKey = toDateKey(today);

  const activeCards = (input.creditCards ?? []).filter(
    (card) => card != null && card.deletedAt == null,
  );
  const limitsByCardId = input.limitsByCardId ?? {};

  // First pass: compute per-card breakdowns to determine total portfolio active balance
  const preliminary = activeCards.map((card) =>
    computeCardStatementBreakdown({
      card,
      transactions: input.transactions,
      today,
      creditLimit: limitsByCardId[card.id] ?? null,
    }),
  );

  let totalClosedUnpaidCents = 0;
  let totalOpenCents = 0;
  let totalNextCents = 0;
  let totalActiveCents = 0;
  let configuredLimitActiveCents = 0;
  let totalConfiguredLimitCents = 0;
  let configuredLimitCardCount = 0;

  for (const item of preliminary) {
    const closedCents = item.closedStatement
      ? toPositiveCents(item.closedStatement.total)
      : 0;
    const openCents = toPositiveCents(item.openStatement.total);
    const nextCents = toPositiveCents(item.nextStatement.total);
    const activeCents = closedCents + openCents;

    totalClosedUnpaidCents += closedCents;
    totalOpenCents += openCents;
    totalNextCents += nextCents;
    totalActiveCents += activeCents;

    if (item.utilization.mode === 'limit' && item.utilization.creditLimit != null) {
      configuredLimitCardCount += 1;
      totalConfiguredLimitCents += toPositiveCents(item.utilization.creditLimit);
      configuredLimitActiveCents += activeCents;
    }
  }

  // Second pass: populate accurate portfolioSharePercent for each card
  const cards: CreditCardStatementBreakdown[] = preliminary.map((item) => {
    const cardActiveCents = toPositiveCents(item.utilization.activeBalance);
    const portfolioSharePercent =
      totalActiveCents > 0 && cardActiveCents > 0
        ? Number(((cardActiveCents / totalActiveCents) * 100).toFixed(1))
        : 0;
    return {
      ...item,
      utilization: {
        ...item.utilization,
        portfolioSharePercent,
      },
    };
  });

  const overallUtilizationPercent =
    configuredLimitCardCount > 0 && totalConfiguredLimitCents > 0
      ? Number(((configuredLimitActiveCents / totalConfiguredLimitCents) * 100).toFixed(1))
      : null;

  const overallUtilizationStatus: UtilizationStatus =
    overallUtilizationPercent != null
      ? classifyUtilizationStatus(configuredLimitActiveCents, overallUtilizationPercent)
      : 'unconfigured';

  return {
    todayKey,
    cards,
    totalClosedUnpaid: centsToAmount(totalClosedUnpaidCents),
    totalOpen: centsToAmount(totalOpenCents),
    totalNext: centsToAmount(totalNextCents),
    totalActiveBalance: centsToAmount(totalActiveCents),
    configuredLimitActiveBalance: centsToAmount(configuredLimitActiveCents),
    totalConfiguredLimit: centsToAmount(totalConfiguredLimitCents),
    configuredLimitCardCount,
    overallUtilizationPercent,
    overallUtilizationStatus,
  };
}

/**
 * Parse a persisted `credit_card_limits` JSON config string into a sanitized map
 * of `{ [cardId]: positiveAmount }`. Silently ignores invalid JSON or non-positive entries.
 */
export function parseCardLimitsConfig(raw: string | null | undefined): Record<string, number> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, number> = {};
    for (const [cardId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!cardId || typeof cardId !== 'string') continue;
      const cents = toPositiveCents(typeof value === 'number' ? value : Number(value));
      if (cents > 0) {
        result[cardId] = centsToAmount(cents);
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Serialize a map of card credit limits into canonical JSON for the `config` table,
 * dropping non-positive or invalid values and sorting keys deterministically.
 */
export function serializeCardLimitsConfig(limits: Record<string, number>): string {
  const sanitized: Record<string, number> = {};
  const keys = Object.keys(limits).sort();
  for (const key of keys) {
    if (!key) continue;
    const cents = toPositiveCents(limits[key]);
    if (cents > 0) {
      sanitized[key] = centsToAmount(cents);
    }
  }
  return JSON.stringify(sanitized);
}

/**
 * Parse a user-entered credit limit string in PT-BR (`5.000,50`, `5.000`) or
 * EN (`5,000.50`, `5000.50`, `5,000`) format into a positive cent-rounded number.
 * Returns `null` for empty, zero, negative, or malformed inputs.
 */
export function parseCreditLimitInput(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;

  // Strip common currency prefixes and whitespace
  cleaned = cleaned.replace(/^(?:R\$|\$)\s*/i, '').replace(/\s+/g, '');
  if (!cleaned || cleaned.includes('-') || /[.,]{2}/.test(cleaned)) return null;
  if (!/^[0-9.,]+$/.test(cleaned)) return null;

  const hasDot = cleaned.includes('.');
  const hasComma = cleaned.includes(',');
  let normalized: string;

  if (hasDot && hasComma) {
    const lastDot = cleaned.lastIndexOf('.');
    const lastComma = cleaned.lastIndexOf(',');
    if (lastComma > lastDot) {
      // PT-BR format: 5.000,50
      if (cleaned.indexOf(',') !== lastComma) return null;
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // EN format: 5,000.50
      if (cleaned.indexOf('.') !== lastDot) return null;
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = cleaned.split(',');
    if (parts.length > 2) {
      // Multiple commas -> thousands separators (e.g., 1,000,000)
      if (parts.slice(1).some((p) => p.length !== 3)) return null;
      normalized = parts.join('');
    } else {
      const [intPart, fracPart] = parts;
      if (fracPart.length === 3 && intPart.length >= 1 && intPart.length <= 3) {
        // Thousands grouping like "5,000"
        normalized = `${intPart}${fracPart}`;
      } else {
        normalized = `${intPart}.${fracPart}`;
      }
    }
  } else if (hasDot) {
    const parts = cleaned.split('.');
    if (parts.length > 2) {
      // Multiple dots -> thousands separators (e.g., 1.000.000)
      if (parts.slice(1).some((p) => p.length !== 3)) return null;
      normalized = parts.join('');
    } else {
      const [intPart, fracPart] = parts;
      if (fracPart.length === 3 && intPart.length >= 1 && intPart.length <= 3) {
        // PT-BR thousands grouping like "5.000"
        normalized = `${intPart}${fracPart}`;
      } else {
        normalized = `${intPart}.${fracPart}`;
      }
    }
  } else {
    normalized = cleaned;
  }

  const num = Number(normalized);
  const cents = toPositiveCents(num);
  return cents > 0 ? centsToAmount(cents) : null;
}
