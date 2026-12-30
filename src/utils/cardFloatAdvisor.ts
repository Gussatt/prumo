import { addDays, differenceInCalendarDays } from 'date-fns';
import type { CreditCard } from '../db/db';
import {
  resolveCreditCardDueDate,
  resolveStatementCycleWindow,
  type CardUtilizationSummary,
} from './creditCardCycle';
import { toDateKey, toLocalNoonDate } from './dateKey';

export type CardFloatWindowState =
  | 'just_opened'
  | 'open'
  | 'closing_soon'
  | 'closes_today';

export interface CardFloatRecommendation {
  cardId: string;
  cardName: string;
  cardColor: string;
  closingDay: number;
  dueDay: number;
  floatDays: number;
  dueDateKey: string;
  windowState: CardFloatWindowState;
  daysUntilClose: number;
  nextBestBuyDateKey: string;
  daysUntilBestBuy: number;
  expectedPeakFloatDays: number;
  availableAmount: number | null;
  isLimitFull: boolean;
}

export interface CardFloatAdvisorResult {
  todayKey: string;
  bestCard: CardFloatRecommendation | null;
  rankedCards: CardFloatRecommendation[];
  unconfiguredCardCount: number;
  allConfiguredLimitsFull: boolean;
}

export type CardUtilizationInput = Pick<
  CardUtilizationSummary,
  'utilizationPercent' | 'availableAmount'
> &
  Partial<CardUtilizationSummary>;

export interface ComputeCardFloatAdvisorInput {
  cards: CreditCard[];
  today?: Date | string;
  utilizationByCardId?: Record<string, CardUtilizationInput | null | undefined>;
}

const DEFAULT_CARD_COLOR = '#57534E';
const JUST_OPENED_LOOKBACK_DAYS = 3;
const CLOSING_SOON_MAX_DAYS = 2;

function parseValidCycleDay(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 31) {
    return null;
  }
  return raw;
}

function getOwnUtilization(
  utilizationByCardId: Record<string, CardUtilizationInput | null | undefined> | undefined,
  cardId: string,
): CardUtilizationInput | null {
  if (!utilizationByCardId || typeof utilizationByCardId !== 'object') {
    return null;
  }
  if (!Object.prototype.hasOwnProperty.call(utilizationByCardId, cardId)) {
    return null;
  }
  const entry = utilizationByCardId[cardId];
  if (!entry || typeof entry !== 'object') {
    return null;
  }
  return entry;
}

/**
 * Rank configured credit cards by purchase-date float (days from purchase until due date)
 * while respecting cycle transitions (Feb 28/29, 30/31-day months, Dec->Jan rollover)
 * and demoting cards whose credit limit is full.
 */
export function computeCardFloatAdvisor(
  input: ComputeCardFloatAdvisorInput,
): CardFloatAdvisorResult {
  const rawToday = input.today ?? new Date();
  const parsedToday = toLocalNoonDate(rawToday);
  const today = Number.isNaN(parsedToday.getTime())
    ? toLocalNoonDate(new Date())
    : parsedToday;
  const todayKey = toDateKey(today);

  const rankedCards: CardFloatRecommendation[] = [];
  let unconfiguredCardCount = 0;

  for (const card of input.cards ?? []) {
    if (!card || card.deletedAt != null) {
      continue;
    }

    const closingDay = parseValidCycleDay(card.closingDay);
    const dueDay = parseValidCycleDay(card.dueDay);
    if (closingDay == null || dueDay == null) {
      unconfiguredCardCount += 1;
      continue;
    }

    const normalizedCycleCard = { closingDay, dueDay };
    const dueDate = resolveCreditCardDueDate(today, normalizedCycleCard);
    const dueDateKey = toDateKey(dueDate);
    const floatDays = differenceInCalendarDays(dueDate, today);

    // Determine the active open cycle's closing date using the shared cycle resolver
    const thisMonthWindow = resolveStatementCycleWindow(
      today.getFullYear(),
      today.getMonth(),
      normalizedCycleCard,
    )!;
    const isPastThisMonthClose =
      differenceInCalendarDays(thisMonthWindow.closingDate, today) < 0;
    const openWindow = isPastThisMonthClose
      ? resolveStatementCycleWindow(
          today.getFullYear(),
          today.getMonth() + 1,
          normalizedCycleCard,
        )!
      : thisMonthWindow;

    const daysUntilClose = Math.max(
      0,
      differenceInCalendarDays(openWindow.closingDate, today),
    );
    const nextBestBuyDate = toLocalNoonDate(addDays(openWindow.closingDate, 1));
    const nextBestBuyDateKey = toDateKey(nextBestBuyDate);
    const daysUntilBestBuy = differenceInCalendarDays(nextBestBuyDate, today);
    const peakDueDate = resolveCreditCardDueDate(
      nextBestBuyDate,
      normalizedCycleCard,
    );
    const expectedPeakFloatDays = differenceInCalendarDays(
      peakDueDate,
      nextBestBuyDate,
    );

    let windowState: CardFloatWindowState = 'open';
    if (daysUntilClose === 0) {
      windowState = 'closes_today';
    } else if (daysUntilClose <= CLOSING_SOON_MAX_DAYS) {
      windowState = 'closing_soon';
    } else {
      for (let offset = 1; offset <= JUST_OPENED_LOOKBACK_DAYS; offset += 1) {
        const prevDate = toLocalNoonDate(addDays(today, -offset));
        const prevDueDate = resolveCreditCardDueDate(prevDate, normalizedCycleCard);
        if (
          !Number.isNaN(prevDueDate.getTime()) &&
          differenceInCalendarDays(dueDate, prevDueDate) > 0
        ) {
          windowState = 'just_opened';
          break;
        }
      }
    }

    const utilization = getOwnUtilization(input.utilizationByCardId, card.id);
    const availableAmount =
      utilization != null &&
      typeof utilization.availableAmount === 'number' &&
      Number.isFinite(utilization.availableAmount)
        ? utilization.availableAmount === 0
          ? 0
          : utilization.availableAmount
        : null;
    const utilizationPercent =
      utilization != null &&
      typeof utilization.utilizationPercent === 'number' &&
      Number.isFinite(utilization.utilizationPercent)
        ? utilization.utilizationPercent
        : null;

    const isLimitFull =
      (utilizationPercent !== null && utilizationPercent >= 100) ||
      (availableAmount !== null && availableAmount <= 0);

    rankedCards.push({
      cardId: card.id,
      cardName: card.name,
      cardColor: card.color?.trim() || DEFAULT_CARD_COLOR,
      closingDay,
      dueDay,
      floatDays,
      dueDateKey,
      windowState,
      daysUntilClose,
      nextBestBuyDateKey,
      daysUntilBestBuy,
      expectedPeakFloatDays,
      availableAmount,
      isLimitFull,
    });
  }

  rankedCards.sort((a, b) => {
    if (a.isLimitFull !== b.isLimitFull) {
      return a.isLimitFull ? 1 : -1;
    }
    if (a.floatDays !== b.floatDays) {
      return b.floatDays - a.floatDays;
    }
    if (a.closingDay !== b.closingDay) {
      return a.closingDay - b.closingDay;
    }
    const nameCmp = a.cardName.localeCompare(b.cardName);
    if (nameCmp !== 0) {
      return nameCmp;
    }
    return a.cardId.localeCompare(b.cardId);
  });

  const bestCard = rankedCards.length > 0 ? rankedCards[0] : null;
  const allConfiguredLimitsFull =
    rankedCards.length > 0 && rankedCards.every((card) => card.isLimitFull);

  return {
    todayKey,
    bestCard,
    rankedCards,
    unconfiguredCardCount,
    allConfiguredLimitsFull,
  };
}
