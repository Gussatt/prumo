import type { CreditCard, Transaction } from '../db/db';
import { toLocalNoonDate, toLocalNoonIso } from './dateKey';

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

/**
 * Shift `type === 'credit'` transactions with a matching `cardId` to their statement due date.
 * Non-credit transactions, transactions without a matching card, or invalid dates are left unchanged.
 */
export function applyCreditCardCycles<T extends Transaction>(
  transactions: T[],
  creditCards: CreditCard[] = []
): T[] {
  if (!creditCards || creditCards.length === 0) {
    return transactions;
  }

  const cardMap = new Map<string, CreditCard>();
  for (const card of creditCards) {
    cardMap.set(card.id, card);
  }

  return transactions.map((tx) => {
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
}
