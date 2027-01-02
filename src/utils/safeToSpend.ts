import { addDays, addMonths, differenceInCalendarDays, endOfMonth } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { calculateOpeningBalance, expandRecurringTransactions } from './recurrence';
import { cleanTransactionDescription } from './transactionDescription';

export const DEFAULT_PAYDAY_LOOKAHEAD_DAYS = 45;
export const MIN_PAYDAY_LOOKAHEAD_DAYS = 7;
export const MAX_PAYDAY_LOOKAHEAD_DAYS = 62;

/**
 * Threshold in integer cents below which daily safe-to-spend is considered tight (R$ 20.00/day).
 */
const TIGHT_SAFE_PER_DAY_CENTS = 2000;
const CARD_TITLE_FALLBACK = 'Credit Card';
const VALID_TRANSACTION_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

export type SafeToSpendWindowSource =
  | 'recurring_income'
  | 'scheduled_income'
  | 'month_end';

export type SafeToSpendObligationKind =
  | 'expense'
  | 'card_due'
  | 'savings'
  | 'scheduled_daily';

export type SafeToSpendStatus = 'comfortable' | 'tight' | 'deficit' | 'no_data';

export interface SafeToSpendObligation {
  id: string;
  sourceId: string;
  kind: SafeToSpendObligationKind;
  title: string;
  dateKey: string;
  amount: number;
  cardId?: string;
}

export interface SafeToSpendResult {
  todayKey: string;
  windowEndKey: string;
  paydayDateKey: string;
  windowSource: SafeToSpendWindowSource;
  daysRemaining: number;
  daysUntilPayday: number;
  todayOpeningBalance: number;
  todayIncome: number;
  todayDailySpent: number;
  committedOutflowsTotal: number;
  safeRemainingTotal: number;
  safePerDay: number;
  deficitAmount: number;
  status: SafeToSpendStatus;
  obligations: SafeToSpendObligation[];
}

export interface ComputeSafeToSpendInput {
  transactions: Transaction[];
  creditCards?: CreditCard[];
  today?: Date | string;
  maxPaydayLookaheadDays?: number;
}

interface CardDueGroup {
  cardId: string;
  dateKey: string;
  title: string;
  amountCents: number;
}

function clampLookaheadDays(raw?: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_PAYDAY_LOOKAHEAD_DAYS;
  }
  const floored = Math.floor(raw);
  return Math.min(
    MAX_PAYDAY_LOOKAHEAD_DAYS,
    Math.max(MIN_PAYDAY_LOOKAHEAD_DAYS, floored),
  );
}

function toPositiveSafeCents(value: unknown): number {
  if (typeof value !== 'number' && typeof value !== 'string') return 0;
  if (typeof value === 'string' && value.trim() === '') return 0;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return 0;
  return cents;
}

function toSafeSignedCents(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  const rounded = Math.round(amount * 100);
  if (!Number.isFinite(rounded)) return 0;
  if (Number.isSafeInteger(rounded)) return rounded;
  return rounded > 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER;
}

function safeAddCents(a: number, b: number): number {
  const safeA = Number.isSafeInteger(a) ? a : 0;
  const safeB = Number.isSafeInteger(b) ? b : 0;
  const sum = safeA + safeB;
  if (Number.isSafeInteger(sum)) return sum;
  return sum > 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER;
}

function safeSubCents(a: number, b: number): number {
  const safeB = Number.isSafeInteger(b) ? b : 0;
  return safeAddCents(a, -safeB);
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isSyntheticOrDeletedTransaction(tx: Transaction | null | undefined): boolean {
  if (!tx || tx.deletedAt != null) return true;
  if (typeof tx.id !== 'string') return true;
  const trimmedId = tx.id.trim();
  if (!trimmedId) return true;
  if (trimmedId.startsWith('virtual-') || trimmedId.includes('__occ_')) return true;
  if ((tx as { isOccurrence?: boolean }).isOccurrence) return true;
  return false;
}

function resolveWindow(
  shiftedTransactions: Transaction[],
  todayDate: Date,
  todayKey: string,
  lookaheadDays: number,
): {
  windowSource: SafeToSpendWindowSource;
  paydayDateKey: string;
  windowEndKey: string;
  daysUntilPayday: number;
  daysRemaining: number;
} {
  const scanStart = addDays(todayDate, 1);
  const scanEnd = addDays(todayDate, lookaheadDays);
  const futureExpanded = expandRecurringTransactions(
    shiftedTransactions,
    scanStart,
    scanEnd,
  );

  let earliestRecurringIncomeKey: string | null = null;
  let earliestScheduledIncomeKey: string | null = null;

  for (const tx of futureExpanded) {
    if (tx.type !== 'income') continue;
    const key = getDateKey(tx.date);
    if (!key || key <= todayKey) continue;

    if (tx.isRecurring && tx.recurringFrequency) {
      if (earliestRecurringIncomeKey === null || key < earliestRecurringIncomeKey) {
        earliestRecurringIncomeKey = key;
      }
    } else if (earliestScheduledIncomeKey === null || key < earliestScheduledIncomeKey) {
      earliestScheduledIncomeKey = key;
    }
  }

  if (earliestRecurringIncomeKey !== null || earliestScheduledIncomeKey !== null) {
    const windowSource: SafeToSpendWindowSource =
      earliestRecurringIncomeKey !== null ? 'recurring_income' : 'scheduled_income';
    const paydayDateKey =
      earliestRecurringIncomeKey !== null
        ? earliestRecurringIncomeKey
        : earliestScheduledIncomeKey!;
    const paydayDate = parseDateKey(paydayDateKey);
    const windowEndDate = addDays(paydayDate, -1);
    const windowEndKey = toDateKey(windowEndDate);
    const daysUntilPayday = Math.max(1, differenceInCalendarDays(paydayDate, todayDate));
    const daysRemaining = Math.max(
      1,
      differenceInCalendarDays(windowEndDate, todayDate) + 1,
    );

    return {
      windowSource,
      paydayDateKey,
      windowEndKey,
      daysUntilPayday,
      daysRemaining,
    };
  }

  let monthEndDate = toLocalNoonDate(endOfMonth(todayDate));
  if (toDateKey(monthEndDate) === todayKey) {
    monthEndDate = toLocalNoonDate(endOfMonth(addMonths(todayDate, 1)));
  }
  const monthEndKey = toDateKey(monthEndDate);
  const daysUntilPayday = Math.max(1, differenceInCalendarDays(monthEndDate, todayDate));
  const daysRemaining = Math.max(1, differenceInCalendarDays(monthEndDate, todayDate) + 1);

  return {
    windowSource: 'month_end',
    paydayDateKey: monthEndKey,
    windowEndKey: monthEndKey,
    daysUntilPayday,
    daysRemaining,
  };
}

/**
 * Pure integer-cent calculation of Safe-to-Spend Today & Payday Countdown.
 *
 * Computes available cash as of today (opening balance before today + today's income),
 * intentionally excluding future unreceived income within `(today, windowEnd]`,
 * subtracts today's daily spending and all committed outflows up to the end of the
 * payday window (excluding income received today when scanning for the next payday),
 * and divides the remaining positive cash evenly across `daysRemaining` using floor rounding.
 */
export function computeSafeToSpend({
  transactions,
  creditCards = [],
  today = new Date(),
  maxPaydayLookaheadDays = DEFAULT_PAYDAY_LOOKAHEAD_DAYS,
}: ComputeSafeToSpendInput): SafeToSpendResult {
  const lookaheadDays = clampLookaheadDays(maxPaydayLookaheadDays);
  const todayDate = toLocalNoonDate(today);
  const todayKey = toDateKey(todayDate);

  if (Number.isNaN(todayDate.getTime()) || !todayKey) {
    return {
      todayKey: '',
      windowEndKey: '',
      paydayDateKey: '',
      windowSource: 'month_end',
      daysRemaining: 0,
      daysUntilPayday: 0,
      todayOpeningBalance: 0,
      todayIncome: 0,
      todayDailySpent: 0,
      committedOutflowsTotal: 0,
      safeRemainingTotal: 0,
      safePerDay: 0,
      deficitAmount: 0,
      status: 'no_data',
      obligations: [],
    };
  }

  const activeCards = (creditCards ?? []).filter(
    (card) =>
      card != null &&
      card.deletedAt == null &&
      typeof card.id === 'string' &&
      card.id.trim() !== '',
  );
  const cardById = new Map<string, CreditCard>();
  for (const card of activeCards) {
    cardById.set(card.id, card);
  }

  const cleanTransactions: Transaction[] = [];
  for (const tx of transactions ?? []) {
    if (isSyntheticOrDeletedTransaction(tx)) continue;
    if (!VALID_TRANSACTION_TYPES.has(tx.type)) continue;
    if (toPositiveSafeCents(tx.amount) <= 0) continue;
    if (!getDateKey(tx.date)) continue;
    cleanTransactions.push(tx);
  }

  const shiftedTransactions = applyCreditCardCycles(cleanTransactions, activeCards);
  const windowInfo = resolveWindow(
    shiftedTransactions,
    todayDate,
    todayKey,
    lookaheadDays,
  );

  if (cleanTransactions.length === 0) {
    return {
      todayKey,
      windowEndKey: windowInfo.windowEndKey,
      paydayDateKey: windowInfo.paydayDateKey,
      windowSource: windowInfo.windowSource,
      daysRemaining: windowInfo.daysRemaining,
      daysUntilPayday: windowInfo.daysUntilPayday,
      todayOpeningBalance: 0,
      todayIncome: 0,
      todayDailySpent: 0,
      committedOutflowsTotal: 0,
      safeRemainingTotal: 0,
      safePerDay: 0,
      deficitAmount: 0,
      status: 'no_data',
      obligations: [],
    };
  }

  const openingBalanceFloat = calculateOpeningBalance(shiftedTransactions, todayDate);
  const todayOpeningCents = toSafeSignedCents(openingBalanceFloat);

  const windowEndDate = parseDateKey(windowInfo.windowEndKey);
  const windowExpanded = expandRecurringTransactions(
    shiftedTransactions,
    todayDate,
    windowEndDate,
  );

  let todayIncomeCents = 0;
  let todayDailySpentCents = 0;
  let committedOutflowsInWindowCents = 0;

  const obligations: SafeToSpendObligation[] = [];
  const cardDueGroups = new Map<string, CardDueGroup>();

  for (const tx of windowExpanded) {
    const dateKey = getDateKey(tx.date);
    if (!dateKey || dateKey < todayKey || dateKey > windowInfo.windowEndKey) continue;

    const cents = toPositiveSafeCents(tx.amount);
    if (cents <= 0) continue;

    if (tx.type === 'income') {
      if (dateKey === todayKey) {
        todayIncomeCents = safeAddCents(todayIncomeCents, cents);
      }
      continue;
    }

    if (tx.type === 'daily') {
      if (dateKey === todayKey) {
        todayDailySpentCents = safeAddCents(todayDailySpentCents, cents);
      } else {
        committedOutflowsInWindowCents = safeAddCents(
          committedOutflowsInWindowCents,
          cents,
        );
        obligations.push({
          id: tx.id,
          sourceId: tx.sourceId,
          kind: 'scheduled_daily',
          title: cleanTransactionDescription((tx.description || '').trim()),
          dateKey,
          amount: centsToAmount(cents),
        });
      }
      continue;
    }

    if (tx.type === 'credit') {
      committedOutflowsInWindowCents = safeAddCents(
        committedOutflowsInWindowCents,
        cents,
      );
      const rawCardId = typeof tx.cardId === 'string' ? tx.cardId.trim() : '';
      if (rawCardId) {
        const groupKey = `${rawCardId}\0${dateKey}`;
        const existing = cardDueGroups.get(groupKey);
        if (existing) {
          existing.amountCents = safeAddCents(existing.amountCents, cents);
        } else {
          const card = cardById.get(rawCardId);
          const cardName = card ? (card.name || '').trim() : '';
          cardDueGroups.set(groupKey, {
            cardId: rawCardId,
            dateKey,
            title: cardName || CARD_TITLE_FALLBACK,
            amountCents: cents,
          });
        }
      } else {
        obligations.push({
          id: tx.id,
          sourceId: tx.sourceId,
          kind: 'card_due',
          title: cleanTransactionDescription((tx.description || '').trim()) || CARD_TITLE_FALLBACK,
          dateKey,
          amount: centsToAmount(cents),
        });
      }
      continue;
    }

    if (tx.type === 'expense' || tx.type === 'savings') {
      committedOutflowsInWindowCents = safeAddCents(
        committedOutflowsInWindowCents,
        cents,
      );
      obligations.push({
        id: tx.id,
        sourceId: tx.sourceId,
        kind: tx.type,
        title: cleanTransactionDescription((tx.description || '').trim()),
        dateKey,
        amount: centsToAmount(cents),
      });
    }
  }

  for (const group of cardDueGroups.values()) {
    obligations.push({
      id: `card_due__${group.cardId}__${group.dateKey}`,
      sourceId: group.cardId,
      kind: 'card_due',
      title: group.title,
      dateKey: group.dateKey,
      amount: centsToAmount(group.amountCents),
      cardId: group.cardId,
    });
  }

  obligations.sort((a, b) => {
    const dateCmp = compareStrings(a.dateKey, b.dateKey);
    if (dateCmp !== 0) return dateCmp;
    if (b.amount !== a.amount) return b.amount - a.amount;
    return compareStrings(a.id, b.id);
  });

  const withTodayIncomeCents = safeAddCents(todayOpeningCents, todayIncomeCents);
  const afterTodayDailyCents = safeSubCents(withTodayIncomeCents, todayDailySpentCents);
  const safeRemainingCents = safeSubCents(
    afterTodayDailyCents,
    committedOutflowsInWindowCents,
  );

  const positiveRemainingCents = Math.max(0, safeRemainingCents);
  const safePerDayCents = Math.floor(positiveRemainingCents / windowInfo.daysRemaining);
  const deficitCents = safeRemainingCents < 0 ? Math.abs(safeRemainingCents) : 0;

  const status: SafeToSpendStatus =
    safeRemainingCents < 0
      ? 'deficit'
      : safePerDayCents < TIGHT_SAFE_PER_DAY_CENTS
        ? 'tight'
        : 'comfortable';

  return {
    todayKey,
    windowEndKey: windowInfo.windowEndKey,
    paydayDateKey: windowInfo.paydayDateKey,
    windowSource: windowInfo.windowSource,
    daysRemaining: windowInfo.daysRemaining,
    daysUntilPayday: windowInfo.daysUntilPayday,
    todayOpeningBalance: centsToAmount(todayOpeningCents),
    todayIncome: centsToAmount(todayIncomeCents),
    todayDailySpent: centsToAmount(todayDailySpentCents),
    committedOutflowsTotal: centsToAmount(committedOutflowsInWindowCents),
    safeRemainingTotal: centsToAmount(safeRemainingCents),
    safePerDay: centsToAmount(safePerDayCents),
    deficitAmount: centsToAmount(deficitCents),
    status,
    obligations,
  };
}
