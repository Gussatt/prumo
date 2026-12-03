import { describe, it, expect } from 'vitest';
import { resolveCreditCardDueDate, applyCreditCardCycles } from './creditCardCycle';
import { toDateKey } from './dateKey';
import type { CreditCard, Transaction } from '../db/db';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 100,
  type: 'credit',
  date: '2026-03-10T12:00:00.000Z',
  tagId: '',
  isRecurring: false,
  description: 'Purchase',
  ...overrides,
});

describe('resolveCreditCardDueDate', () => {
  it('places purchase on or before closingDay in the same cycle when dueDay > closingDay', () => {
    const card = { closingDay: 10, dueDay: 20 };
    expect(toDateKey(resolveCreditCardDueDate('2026-03-05', card))).toBe('2026-03-20');
    expect(toDateKey(resolveCreditCardDueDate('2026-03-10', card))).toBe('2026-03-20');
  });

  it('advances one cycle when purchase day > closingDay', () => {
    const card = { closingDay: 10, dueDay: 20 };
    expect(toDateKey(resolveCreditCardDueDate('2026-03-11', card))).toBe('2026-04-20');
  });

  it('wraps to next month when dueDay <= closingDay', () => {
    const card = { closingDay: 25, dueDay: 5 };
    // Mar 15 <= 25 -> closes Mar 25 -> due Apr 5
    expect(toDateKey(resolveCreditCardDueDate('2026-03-15', card))).toBe('2026-04-05');
    // Mar 25 <= 25 -> closes Mar 25 -> due Apr 5
    expect(toDateKey(resolveCreditCardDueDate('2026-03-25', card))).toBe('2026-04-05');
    // Mar 26 > 25 -> closes Apr 25 -> due May 5
    expect(toDateKey(resolveCreditCardDueDate('2026-03-26', card))).toBe('2026-05-05');
  });

  it('handles dueDay === closingDay by wrapping to next month', () => {
    const card = { closingDay: 15, dueDay: 15 };
    expect(toDateKey(resolveCreditCardDueDate('2026-03-10', card))).toBe('2026-04-15');
    expect(toDateKey(resolveCreditCardDueDate('2026-03-16', card))).toBe('2026-05-15');
  });

  it('clamps dueDay to month end (Feb non-leap, Feb leap, 30-day months)', () => {
    const card = { closingDay: 10, dueDay: 31 };
    // Feb 5 <= 10 -> due Feb 28 (2026 non-leap)
    expect(toDateKey(resolveCreditCardDueDate('2026-02-05', card))).toBe('2026-02-28');
    // Feb 5, 2024 (leap year) -> due Feb 29
    expect(toDateKey(resolveCreditCardDueDate('2024-02-05', card))).toBe('2024-02-29');
    // Mar 15 > 10 -> closes Apr 10 -> due Apr 30
    expect(toDateKey(resolveCreditCardDueDate('2026-03-15', card))).toBe('2026-04-30');
  });

  it('returns purchase date unchanged when card has missing closingDay or dueDay', () => {
    expect(toDateKey(resolveCreditCardDueDate('2026-03-15', { closingDay: null, dueDay: 10 }))).toBe('2026-03-15');
    expect(toDateKey(resolveCreditCardDueDate('2026-03-15', { closingDay: 10, dueDay: undefined }))).toBe('2026-03-15');
  });

  it('returns Invalid Date for invalid purchaseDate', () => {
    expect(Number.isNaN(resolveCreditCardDueDate('invalid', { closingDay: 10, dueDay: 20 }).getTime())).toBe(true);
  });
});

describe('applyCreditCardCycles', () => {
  const cards: CreditCard[] = [
    { id: 'card-1', name: 'Nubank', closingDay: 25, dueDay: 5 },
  ];

  it('shifts only credit transactions with a matching cardId', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'c1', type: 'credit', cardId: 'card-1', date: '2026-03-26' }),
      makeTx({ id: 'c2', type: 'credit', cardId: 'unknown', date: '2026-03-26' }),
      makeTx({ id: 'e1', type: 'expense', cardId: 'card-1', date: '2026-03-26' }),
    ];

    const shifted = applyCreditCardCycles(txs, cards);
    expect(shifted[0].date).toBe('2026-05-05T12:00:00.000Z');
    expect(shifted[1].date).toBe('2026-03-26');
    expect(shifted[2].date).toBe('2026-03-26');
  });

  it('returns input unchanged when creditCards is empty', () => {
    const txs = [makeTx({ id: 'c1', cardId: 'card-1', date: '2026-03-26' })];
    expect(applyCreditCardCycles(txs, [])).toBe(txs);
  });
});
