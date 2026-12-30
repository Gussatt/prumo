import { describe, expect, it } from 'vitest';
import type { CreditCard, Transaction } from '../db/db';
import { toDateKey, parseDateKey } from './dateKey';
import { computeDailyLedger } from './ledgerEngine';
import { calculateOpeningBalance } from './recurrence';
import {
  computeSafeToSpend,
  DEFAULT_PAYDAY_LOOKAHEAD_DAYS,
  MAX_PAYDAY_LOOKAHEAD_DAYS,
  MIN_PAYDAY_LOOKAHEAD_DAYS,
} from './safeToSpend';

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: overrides.id ?? 'tx-1',
    amount: overrides.amount ?? 100,
    type: overrides.type ?? 'expense',
    date: overrides.date ?? '2026-12-10',
    tagId: overrides.tagId ?? '',
    isRecurring: overrides.isRecurring ?? false,
    description: overrides.description ?? 'Item',
    ...overrides,
  };
}

function makeCard(overrides: Partial<CreditCard> = {}): CreditCard {
  return {
    id: overrides.id ?? 'card-1',
    name: overrides.name ?? 'Nubank',
    closingDay: overrides.closingDay ?? 5,
    dueDay: overrides.dueDay ?? 12,
    color: overrides.color ?? '#9333EA',
    ...overrides,
  };
}

describe('computeSafeToSpend', () => {
  it('returns no_data for empty transactions and handles invalid today cleanly', () => {
    const empty = computeSafeToSpend({
      transactions: [],
      creditCards: [],
      today: '2026-12-10',
    });

    expect(empty.status).toBe('no_data');
    expect(empty.todayKey).toBe('2026-12-10');
    expect(empty.windowSource).toBe('month_end');
    expect(empty.paydayDateKey).toBe('2026-12-31');
    expect(empty.windowEndKey).toBe('2026-12-31');
    expect(empty.daysUntilPayday).toBe(21);
    expect(empty.daysRemaining).toBe(22);
    expect(empty.todayOpeningBalance).toBe(0);
    expect(empty.todayIncome).toBe(0);
    expect(empty.todayDailySpent).toBe(0);
    expect(empty.committedOutflowsTotal).toBe(0);
    expect(empty.safeRemainingTotal).toBe(0);
    expect(empty.safePerDay).toBe(0);
    expect(empty.deficitAmount).toBe(0);
    expect(empty.obligations).toEqual([]);

    const invalidToday = computeSafeToSpend({
      transactions: [makeTx({ amount: 500, type: 'income', date: '2026-12-01' })],
      today: 'invalid-date',
    });
    expect(invalidToday.status).toBe('no_data');
    expect(invalidToday.todayKey).toBe('');
    expect(invalidToday.daysRemaining).toBe(0);
    expect(invalidToday.obligations).toEqual([]);
  });

  it('excludes deleted, virtual-*, *__occ_*, isOccurrence rows, and invalid/non-safe-integer amounts', () => {
    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'del-1', amount: 900, type: 'income', date: '2026-12-01', deletedAt: '2026-12-02' }),
        makeTx({ id: 'virtual-2026-12-10', amount: 500, type: 'daily', date: '2026-12-10' }),
        makeTx({ id: '  virtual-leading', amount: 500, type: 'expense', date: '2026-12-10' }),
        makeTx({ id: 'rec__occ_2026-12-11', amount: 400, type: 'expense', date: '2026-12-11' }),
        Object.assign(makeTx({ id: 'occ-flag', amount: 300, type: 'expense', date: '2026-12-11' }), {
          isOccurrence: true,
        }),
        makeTx({ id: 'nan-amt', amount: Number.NaN, type: 'income', date: '2026-12-01' }),
        makeTx({ id: 'inf-amt', amount: Number.POSITIVE_INFINITY, type: 'income', date: '2026-12-01' }),
        makeTx({ id: 'neg-amt', amount: -50, type: 'income', date: '2026-12-01' }),
        makeTx({ id: 'zero-amt', amount: 0, type: 'expense', date: '2026-12-11' }),
        makeTx({ id: 'unsafe-amt', amount: 1e16, type: 'income', date: '2026-12-01' }),
        makeTx({ id: 'bad-date', amount: 100, type: 'income', date: 'not-a-date' }),
      ],
      today: '2026-12-10',
    });

    expect(result.status).toBe('no_data');
    expect(result.todayOpeningBalance).toBe(0);
    expect(result.obligations).toEqual([]);
  });

  it('guards against integer-cent addition overflow without producing NaN or Infinity', () => {
    const hugeSafeAmount = 80_000_000_000_000; // 8e15 cents (< MAX_SAFE_INTEGER 9.007e15)
    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'inc-1', type: 'income', amount: hugeSafeAmount, date: '2026-12-10' }),
        makeTx({ id: 'inc-2', type: 'income', amount: hugeSafeAmount, date: '2026-12-10' }),
      ],
      today: '2026-12-10',
    });

    expect(Number.isFinite(result.todayIncome)).toBe(true);
    expect(Number.isFinite(result.safeRemainingTotal)).toBe(true);
    expect(Number.isFinite(result.safePerDay)).toBe(true);
    expect(result.todayIncome).toBe(Number.MAX_SAFE_INTEGER / 100);
    expect(result.status).toBe('comfortable');
  });

  it('computes deficit and clamps safePerDay to 0 (never -0) when opening balance or outflows go negative', () => {
    const negOpening = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'exp-past', type: 'expense', amount: 250, date: '2026-12-05' }),
        makeTx({ id: 'exp-fut', type: 'expense', amount: 50, date: '2026-12-12' }),
        makeTx({
          id: 'payday',
          type: 'income',
          amount: 2000,
          date: '2026-12-15',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2026-12-10',
    });

    expect(negOpening.todayOpeningBalance).toBe(-250);
    expect(negOpening.committedOutflowsTotal).toBe(50);
    expect(negOpening.safeRemainingTotal).toBe(-300);
    expect(Object.is(negOpening.safePerDay, 0)).toBe(true);
    expect(negOpening.deficitAmount).toBe(300);
    expect(negOpening.status).toBe('deficit');
  });

  it('skips payday received today so daysRemaining never becomes 0, and counts today income in available balance', () => {
    const result = computeSafeToSpend({
      transactions: [
        makeTx({
          id: 'salary',
          type: 'income',
          amount: 3000,
          date: '2026-12-05',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
        makeTx({
          id: 'bonus-today',
          type: 'income',
          amount: 200,
          date: '2026-12-05',
        }),
      ],
      today: '2026-12-05',
    });

    // Today is 2026-12-05: next recurring occurrence is 2027-01-05 (31 days away).
    // Income on 2026-12-05 goes to todayIncome (3000 + 200 = 3200), NOT opening balance.
    expect(result.todayOpeningBalance).toBe(0);
    expect(result.todayIncome).toBe(3200);
    expect(result.windowSource).toBe('recurring_income');
    expect(result.paydayDateKey).toBe('2027-01-05');
    expect(result.windowEndKey).toBe('2027-01-04');
    expect(result.daysUntilPayday).toBe(31);
    expect(result.daysRemaining).toBe(31);
    expect(result.safePerDay).toBe(Math.floor(320000 / 31) / 100);
  });

  it('handles payday tomorrow with windowEndKey === todayKey and daysRemaining === 1', () => {
    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 150, date: '2026-12-01' }),
        makeTx({ id: 'today-exp', type: 'expense', amount: 40, date: '2026-12-10', description: 'Internet' }),
        makeTx({ id: 'tomorrow-exp', type: 'expense', amount: 500, date: '2026-12-11', description: 'Rent' }),
        makeTx({
          id: 'salary',
          type: 'income',
          amount: 4000,
          date: '2026-12-11',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2026-12-10',
    });

    expect(result.windowSource).toBe('recurring_income');
    expect(result.paydayDateKey).toBe('2026-12-11');
    expect(result.windowEndKey).toBe('2026-12-10');
    expect(result.daysUntilPayday).toBe(1);
    expect(result.daysRemaining).toBe(1);
    // Rent on 2026-12-11 is on payday, so NOT subtracted from today's safe-to-spend
    expect(result.committedOutflowsTotal).toBe(40);
    expect(result.safeRemainingTotal).toBe(110);
    expect(result.safePerDay).toBe(110);
    expect(result.status).toBe('comfortable');
    expect(result.obligations.map((o) => o.id)).toEqual(['today-exp']);
  });

  it('prefers earliest recurring income over scheduled one-off income, and falls back to scheduled_income then month_end', () => {
    const withRecurring = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-12-01' }),
        makeTx({ id: 'one-off', type: 'income', amount: 200, date: '2026-12-12' }),
        makeTx({
          id: 'rec-salary',
          type: 'income',
          amount: 3000,
          date: '2026-12-20',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2026-12-10',
    });
    expect(withRecurring.windowSource).toBe('recurring_income');
    expect(withRecurring.paydayDateKey).toBe('2026-12-20');

    const withScheduled = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-12-01' }),
        makeTx({ id: 'one-off-late', type: 'income', amount: 200, date: '2026-12-22' }),
        makeTx({ id: 'one-off-early', type: 'income', amount: 200, date: '2026-12-14' }),
      ],
      today: '2026-12-10',
    });
    expect(withScheduled.windowSource).toBe('scheduled_income');
    expect(withScheduled.paydayDateKey).toBe('2026-12-14');
    expect(withScheduled.daysRemaining).toBe(4);
  });

  it('handles month_end fallback on last day of month and Feb leap year with no payday', () => {
    const leapLastDay = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 3200, date: '2024-02-01' }),
        makeTx({ id: 'mar-bill', type: 'expense', amount: 200, date: '2024-03-31', description: 'End of March' }),
      ],
      today: '2024-02-29',
    });
    expect(leapLastDay.windowSource).toBe('month_end');
    expect(leapLastDay.paydayDateKey).toBe('2024-03-31');
    expect(leapLastDay.windowEndKey).toBe('2024-03-31');
    expect(leapLastDay.daysUntilPayday).toBe(31);
    expect(leapLastDay.daysRemaining).toBe(32);
    expect(leapLastDay.committedOutflowsTotal).toBe(200);

    const leapDayBeforeLast = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 500, date: '2024-02-01' }),
        makeTx({ id: 'leap-bill', type: 'expense', amount: 100, date: '2024-02-29', description: 'Leap day bill' }),
      ],
      today: '2024-02-28',
    });
    expect(leapDayBeforeLast.windowSource).toBe('month_end');
    expect(leapDayBeforeLast.paydayDateKey).toBe('2024-02-29');
    expect(leapDayBeforeLast.windowEndKey).toBe('2024-02-29');
    expect(leapDayBeforeLast.daysRemaining).toBe(2);
    expect(leapDayBeforeLast.committedOutflowsTotal).toBe(100);
    expect(leapDayBeforeLast.safePerDay).toBe(200);

    const nonLeapFebLastDay = computeSafeToSpend({
      transactions: [makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-02-01' })],
      today: '2026-02-28',
    });
    expect(nonLeapFebLastDay.windowSource).toBe('month_end');
    expect(nonLeapFebLastDay.paydayDateKey).toBe('2026-03-31');
  });

  it('clamps maxPaydayLookaheadDays to [7, 62] and defaults invalid values to 45', () => {
    const txs = [
      makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-12-01' }),
      makeTx({ id: 'inc-day9', type: 'income', amount: 500, date: '2026-12-19' }), // 9 days out
      makeTx({ id: 'inc-day55', type: 'income', amount: 500, date: '2027-02-03' }), // 55 days out
    ];

    // Clamped to min 7: misses day +9 -> falls back to month_end
    const minClamped = computeSafeToSpend({
      transactions: txs,
      today: '2026-12-10',
      maxPaydayLookaheadDays: 2,
    });
    expect(minClamped.windowSource).toBe('month_end');
    expect(MIN_PAYDAY_LOOKAHEAD_DAYS).toBe(7);

    // Default 45 when NaN: sees day +9
    const nanDefault = computeSafeToSpend({
      transactions: [txs[0], txs[2]],
      today: '2026-12-10',
      maxPaydayLookaheadDays: Number.NaN,
    });
    // Day +55 is beyond default 45 -> month_end
    expect(nanDefault.windowSource).toBe('month_end');
    expect(DEFAULT_PAYDAY_LOOKAHEAD_DAYS).toBe(45);

    // Clamped to max 62: sees day +55, ignores day +70
    const maxClamped = computeSafeToSpend({
      transactions: [
        txs[0],
        txs[2],
        makeTx({ id: 'inc-day70', type: 'income', amount: 500, date: '2027-02-18' }),
      ],
      today: '2026-12-10',
      maxPaydayLookaheadDays: 120,
    });
    expect(maxClamped.windowSource).toBe('scheduled_income');
    expect(maxClamped.paydayDateKey).toBe('2027-02-03');
    expect(MAX_PAYDAY_LOOKAHEAD_DAYS).toBe(62);
  });

  it('shifts credit card charges via billing cycles before opening balance and groups by (cardId, dueDateKey)', () => {
    const nubank = makeCard({ id: 'card-nu', name: 'Nubank', closingDay: 5, dueDay: 12 });
    const inter = makeCard({ id: 'card-inter', name: 'Inter', closingDay: 10, dueDay: 15 });
    const deletedCard = makeCard({
      id: 'card-del',
      name: 'Old Card',
      closingDay: 5,
      dueDay: 12,
      deletedAt: '2026-11-01',
    });

    const result = computeSafeToSpend({
      creditCards: [nubank, inter, deletedCard],
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 2000, date: '2026-12-01' }),
        // Purchased Dec 2 (<= closingDay 5, dueDay 12 > 5 -> due Dec 12, inside window)
        makeTx({ id: 'nu-1', type: 'credit', cardId: 'card-nu', amount: 120.5, date: '2026-12-02', description: 'Market' }),
        makeTx({ id: 'nu-2', type: 'credit', cardId: 'card-nu', amount: 79.5, date: '2026-12-04', description: 'Pharmacy' }),
        // Purchased Dec 8 (> closingDay 5 -> due Jan 12, outside window)
        makeTx({ id: 'nu-next', type: 'credit', cardId: 'card-nu', amount: 600, date: '2026-12-08', description: 'Flight' }),
        // Inter purchased Dec 9 (due Dec 15, inside window)
        makeTx({ id: 'inter-1', type: 'credit', cardId: 'card-inter', amount: 150, date: '2026-12-09', description: 'Shoes' }),
        // Missing/deleted card fallback title
        makeTx({ id: 'orphan-card', type: 'credit', cardId: 'card-del', amount: 50, date: '2026-12-13', description: 'Misc' }),
        // Payday Dec 20
        makeTx({ id: 'pay', type: 'income', amount: 3000, date: '2026-12-20', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });

    // Credit purchases before today are NOT subtracted from todayOpeningBalance because their due dates >= today
    expect(result.todayOpeningBalance).toBe(2000);
    // Committed: Nubank (120.50 + 79.50 = 200) on Dec 12, Orphan (50) on Dec 13, Inter (150) on Dec 15
    expect(result.committedOutflowsTotal).toBe(400);
    expect(result.safeRemainingTotal).toBe(1600);
    expect(result.obligations).toHaveLength(3);
    expect(result.obligations[0]).toEqual({
      id: 'card_due__card-nu__2026-12-12',
      sourceId: 'card-nu',
      kind: 'card_due',
      title: 'Nubank',
      dateKey: '2026-12-12',
      amount: 200,
      cardId: 'card-nu',
    });
    expect(result.obligations[1]).toMatchObject({
      id: 'card_due__card-del__2026-12-13',
      kind: 'card_due',
      dateKey: '2026-12-13',
      amount: 50,
      cardId: 'card-del',
    });
    expect(result.obligations[1].title.length).toBeGreaterThan(0);
    expect(result.obligations[2]).toMatchObject({
      id: 'card_due__card-inter__2026-12-15',
      kind: 'card_due',
      title: 'Inter',
      dateKey: '2026-12-15',
      amount: 150,
    });
  });

  it('avoids double-subtracting today obligations and tracks todayDailySpent vs future scheduled_daily', () => {
    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 500, date: '2026-12-01' }),
        makeTx({ id: 'daily-today', type: 'daily', amount: 30, date: '2026-12-10', description: 'Lunch' }),
        makeTx({ id: 'daily-future', type: 'daily', amount: 20, date: '2026-12-12', description: 'Transport' }),
        makeTx({ id: 'exp-today', type: 'expense', amount: 100, date: '2026-12-10', description: 'Power' }),
        makeTx({ id: 'sav-future', type: 'savings', amount: 50, date: '2026-12-13', description: 'Reserve' }),
        makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-15', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });

    expect(result.todayOpeningBalance).toBe(500);
    expect(result.todayDailySpent).toBe(30);
    // exp-today (100) + daily-future (20) + sav-future (50) = 170
    expect(result.committedOutflowsTotal).toBe(170);
    // 500 - 30 - 170 = 300 over 5 days => 60/day
    expect(result.safeRemainingTotal).toBe(300);
    expect(result.safePerDay).toBe(60);
    expect(result.obligations.map((o) => o.kind)).toEqual([
      'expense',
      'scheduled_daily',
      'savings',
    ]);
  });

  it('floors safePerDay (100 / 3 => 33.33) and classifies tight (<20/day) vs comfortable', () => {
    const floored = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-12-01' }),
        makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-13', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });
    expect(floored.daysRemaining).toBe(3);
    expect(floored.safePerDay).toBe(33.33);
    expect(floored.status).toBe('comfortable');

    const tight = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 50, date: '2026-12-01' }),
        makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-13', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });
    expect(tight.daysRemaining).toBe(3);
    expect(tight.safePerDay).toBe(16.66);
    expect(tight.status).toBe('tight');
  });

  it('sorts obligations deterministically by dateKey asc, amount desc, id asc', () => {
    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 2000, date: '2026-12-01' }),
        makeTx({ id: 'b-same', type: 'expense', amount: 100, date: '2026-12-12', description: 'B' }),
        makeTx({ id: 'a-same', type: 'expense', amount: 100, date: '2026-12-12', description: 'A' }),
        makeTx({ id: 'big-same', type: 'expense', amount: 300, date: '2026-12-12', description: 'Big' }),
        makeTx({ id: 'early', type: 'expense', amount: 50, date: '2026-12-11', description: 'Early' }),
        makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-15', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });

    expect(result.obligations.map((o) => o.id)).toEqual([
      'early',
      'big-same',
      'a-same',
      'b-same',
    ]);
  });

  it('preserves calendar dates for ISO midnight UTC strings under TZ=America/Sao_Paulo', () => {
    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 600, date: '2026-12-01T00:00:00.000Z' }),
        makeTx({ id: 'today-inc', type: 'income', amount: 100, date: '2026-12-10T00:00:00.000Z' }),
        makeTx({ id: 'today-daily', type: 'daily', amount: 50, date: '2026-12-10T00:00:00.000Z' }),
        makeTx({ id: 'bill', type: 'expense', amount: 150, date: '2026-12-12T00:00:00.000Z' }),
        makeTx({
          id: 'pay',
          type: 'income',
          amount: 2500,
          date: '2026-12-15T00:00:00.000Z',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2026-12-10T00:00:00.000Z',
    });

    expect(result.todayKey).toBe('2026-12-10');
    expect(result.paydayDateKey).toBe('2026-12-15');
    expect(result.windowEndKey).toBe('2026-12-14');
    expect(result.daysRemaining).toBe(5);
    expect(result.todayOpeningBalance).toBe(600);
    expect(result.todayIncome).toBe(100);
    expect(result.todayDailySpent).toBe(50);
    expect(result.committedOutflowsTotal).toBe(150);
    expect(result.safeRemainingTotal).toBe(500);
    expect(result.safePerDay).toBe(100);
  });

  it('matches computeDailyLedger openingBalance and closingBalance when no future income falls inside the window', () => {
    const cards = [
      makeCard({ id: 'card-wrap', name: 'C6', closingDay: 28, dueDay: 5 }),
      makeCard({ id: 'card-std', name: 'Itau', closingDay: 5, dueDay: 12 }),
    ];
    const transactions: Transaction[] = [
      makeTx({ id: 'seed-inc', type: 'income', amount: 4500, date: '2026-11-01' }),
      makeTx({
        id: 'rec-rent',
        type: 'expense',
        amount: 1200,
        date: '2026-11-12',
        isRecurring: true,
        recurringFrequency: 'monthly',
        description: 'Rent',
      }),
      makeTx({
        id: 'rec-sav',
        type: 'savings',
        amount: 250.35,
        date: '2026-11-10',
        isRecurring: true,
        recurringFrequency: 'monthly',
        description: 'Reserve',
      }),
      makeTx({
        id: 'rec-daily',
        type: 'daily',
        amount: 22.15,
        date: '2026-12-08',
        isRecurring: true,
        recurringFrequency: 'daily',
        description: 'Coffee',
      }),
      // Purchased Oct 30 (> closingDay 28) -> shifts to Dec 5 (past relative to Dec 10)
      makeTx({
        id: 'card-past-due',
        type: 'credit',
        cardId: 'card-wrap',
        amount: 310.4,
        date: '2026-10-30',
        description: 'Hotel',
      }),
      // Purchased Dec 3 (<= closingDay 5, dueDay 12) -> shifts to Dec 12 (in window)
      makeTx({
        id: 'card-window-1',
        type: 'credit',
        cardId: 'card-std',
        amount: 180.25,
        date: '2026-12-03',
        description: 'Groceries',
      }),
      // Purchased Dec 2 (<= closingDay 5) -> shifts to Dec 12 (grouped with card-window-1)
      makeTx({
        id: 'card-window-2',
        type: 'credit',
        cardId: 'card-std',
        amount: 19.75,
        date: '2026-12-02',
        description: 'Snacks',
      }),
      // Recurring income on Dec 20 (payday)
      makeTx({
        id: 'salary',
        type: 'income',
        amount: 5000,
        date: '2026-11-20',
        isRecurring: true,
        recurringFrequency: 'monthly',
        description: 'Salary',
      }),
    ];

    const today = '2026-12-10';
    const result = computeSafeToSpend({ transactions, creditCards: cards, today });
    const ledger = computeDailyLedger({
      transactions,
      creditCards: cards,
      startDate: parseDateKey(today),
      endDate: parseDateKey(result.windowEndKey),
      dailyAllowance: 0,
      today: parseDateKey(today),
    });

    expect(result.todayOpeningBalance).toBe(ledger.openingBalance);
    expect(result.safeRemainingTotal).toBe(ledger.closingBalance);
    expect(
      Math.round(
        (result.todayOpeningBalance +
          result.todayIncome -
          result.todayDailySpent -
          result.committedOutflowsTotal) *
          100,
      ) / 100,
    ).toBe(result.safeRemainingTotal);
    expect(
      Math.round(
        result.obligations.reduce((sum, ob) => sum + Math.round(ob.amount * 100), 0),
      ) / 100,
    ).toBe(result.committedOutflowsTotal);
  });

  it('excludes future unreceived one-off income inside (today, windowEnd] from available cash', () => {
    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 500, date: '2026-12-01' }),
        makeTx({ id: 'freelance-soon', type: 'income', amount: 900, date: '2026-12-13' }),
        makeTx({ id: 'bill', type: 'expense', amount: 100, date: '2026-12-14', description: 'Water' }),
        makeTx({
          id: 'salary',
          type: 'income',
          amount: 4000,
          date: '2026-12-20',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2026-12-10',
    });

    expect(result.windowSource).toBe('recurring_income');
    expect(result.paydayDateKey).toBe('2026-12-20');
    expect(result.todayOpeningBalance).toBe(500);
    expect(result.todayIncome).toBe(0);
    expect(result.committedOutflowsTotal).toBe(100);
    // Future R$ 900 one-off income is conservatively excluded until received
    expect(result.safeRemainingTotal).toBe(400);
    expect(result.daysRemaining).toBe(10);
    expect(result.safePerDay).toBe(40);
  });

  it('handles recurring daily/weekly income, exhausted recurringCount, and recurring income past lookahead', () => {
    const dailyIncome = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-12-01' }),
        makeTx({
          id: 'daily-gig',
          type: 'income',
          amount: 50,
          date: '2026-12-10',
          isRecurring: true,
          recurringFrequency: 'daily',
        }),
      ],
      today: '2026-12-10',
    });
    expect(dailyIncome.windowSource).toBe('recurring_income');
    expect(dailyIncome.paydayDateKey).toBe('2026-12-11');
    expect(dailyIncome.daysRemaining).toBe(1);
    expect(dailyIncome.todayIncome).toBe(50);
    expect(dailyIncome.safePerDay).toBe(150);

    const exhaustedAndFarRecurring = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 800, date: '2026-12-01' }),
        makeTx({
          id: 'ended-rec',
          type: 'income',
          amount: 3000,
          date: '2026-12-05',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: false,
          recurringCount: 1,
        }),
        makeTx({
          id: 'far-rec',
          type: 'income',
          amount: 5000,
          date: '2027-02-15', // > 45 days out
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
        makeTx({ id: 'sched', type: 'income', amount: 400, date: '2026-12-18' }),
      ],
      today: '2026-12-10',
    });
    expect(exhaustedAndFarRecurring.windowSource).toBe('scheduled_income');
    expect(exhaustedAndFarRecurring.paydayDateKey).toBe('2026-12-18');
    expect(exhaustedAndFarRecurring.daysRemaining).toBe(8);
  });

  it('handles credit charges due today vs yesterday, missing/whitespace cardId, deleted multi-charge cards, and unconfigured cycles', () => {
    const dueTodayCard = makeCard({ id: 'card-today', name: 'Bradesco', closingDay: 5, dueDay: 10 });
    const unconfiguredCard = makeCard({ id: 'card-nocycle', name: 'Prepaid', closingDay: undefined, dueDay: undefined });
    const deletedCard = makeCard({ id: 'card-old', name: 'Deleted', closingDay: 5, dueDay: 12, deletedAt: '2026-11-01' });

    const result = computeSafeToSpend({
      creditCards: [dueTodayCard, unconfiguredCard, deletedCard],
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-12-01' }),
        // Purchased Nov 3 -> due Nov 10 (past -> opening balance)
        makeTx({ id: 'past-card', type: 'credit', cardId: 'card-today', amount: 200, date: '2026-11-03' }),
        // Purchased Dec 3 -> due Dec 10 (TODAY -> committed obligation, NOT opening balance)
        makeTx({ id: 'today-card', type: 'credit', cardId: 'card-today', amount: 125, date: '2026-12-03' }),
        // Whitespace-only cardId -> standalone card_due retaining description and sourceId
        makeTx({ id: 'blank-card', type: 'credit', cardId: '   ', amount: 40, date: '2026-12-11', description: 'Mystery Card' }),
        // Deleted card with two charges on same day -> grouped cleanly
        makeTx({ id: 'del-1', type: 'credit', cardId: 'card-old', amount: 30, date: '2026-12-12' }),
        makeTx({ id: 'del-2', type: 'credit', cardId: 'card-old', amount: 20, date: '2026-12-12' }),
        // Unconfigured cycle keeps purchase date (Dec 13)
        makeTx({ id: 'nocyc-1', type: 'credit', cardId: 'card-nocycle', amount: 60, date: '2026-12-13' }),
        makeTx({ id: 'pay', type: 'income', amount: 2000, date: '2026-12-15', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });

    expect(result.todayOpeningBalance).toBe(800);
    // 125 + 40 + (30+20) + 60 = 275
    expect(result.committedOutflowsTotal).toBe(275);
    expect(result.safeRemainingTotal).toBe(525);
    expect(result.obligations).toEqual([
      {
        id: 'card_due__card-today__2026-12-10',
        sourceId: 'card-today',
        kind: 'card_due',
        title: 'Bradesco',
        dateKey: '2026-12-10',
        amount: 125,
        cardId: 'card-today',
      },
      {
        id: 'blank-card',
        sourceId: 'blank-card',
        kind: 'card_due',
        title: 'Mystery Card',
        dateKey: '2026-12-11',
        amount: 40,
      },
      {
        id: 'card_due__card-old__2026-12-12',
        sourceId: 'card-old',
        kind: 'card_due',
        title: 'Credit Card',
        dateKey: '2026-12-12',
        amount: 50,
        cardId: 'card-old',
      },
      {
        id: 'card_due__card-nocycle__2026-12-13',
        sourceId: 'card-nocycle',
        kind: 'card_due',
        title: 'Prepaid',
        dateKey: '2026-12-13',
        amount: 60,
        cardId: 'card-nocycle',
      },
    ]);
  });

  it('stays safe with prototype keys (__proto__, constructor, toString) on card and transaction IDs', () => {
    const protoCard = makeCard({ id: '__proto__', name: 'ProtoCard', closingDay: 5, dueDay: 12 });
    const ctorCard = makeCard({ id: 'constructor', name: 'CtorCard', closingDay: 5, dueDay: 12 });

    const result = computeSafeToSpend({
      creditCards: [protoCard, ctorCard],
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-12-01' }),
        makeTx({ id: 'tx-proto', type: 'credit', cardId: '__proto__', amount: 100, date: '2026-12-02' }),
        makeTx({ id: 'tx-ctor', type: 'credit', cardId: 'constructor', amount: 80, date: '2026-12-03' }),
        makeTx({ id: 'toString', type: 'credit', cardId: 'hasOwnProperty', amount: 25, date: '2026-12-13' }),
        makeTx({ id: 'pay', type: 'income', amount: 2000, date: '2026-12-15', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });

    expect(result.committedOutflowsTotal).toBe(205);
    expect(result.obligations.find((o) => o.cardId === '__proto__')?.title).toBe('ProtoCard');
    expect(result.obligations.find((o) => o.cardId === 'constructor')?.title).toBe('CtorCard');
    expect(result.obligations.find((o) => o.cardId === 'hasOwnProperty')?.title).toBe('Credit Card');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('ignores unknown tx.type consistently and handles extreme numbers, numeric strings, invalid calendar dates, and null cards', () => {
    const badTypeTx = Object.assign(
      makeTx({ id: 'bad-type', amount: 999, date: '2026-12-01' }),
      { type: 'transfer' as Transaction['type'] },
    );
    const result = computeSafeToSpend({
      creditCards: [null as unknown as CreditCard, makeCard({ id: '   ', name: 'BlankId' })],
      transactions: [
        badTypeTx,
        makeTx({ id: 'open-str', type: 'income', amount: '250.50' as unknown as number, date: '2026-12-01' }),
        makeTx({ id: 'ws-str', type: 'expense', amount: '   ' as unknown as number, date: '2026-12-11' }),
        makeTx({ id: 'max-val', type: 'income', amount: Number.MAX_VALUE, date: '2026-12-01' }),
        makeTx({ id: 'huge-exp', type: 'expense', amount: 1e308, date: '2026-12-11' }),
        makeTx({ id: 'neg-inf', type: 'expense', amount: Number.NEGATIVE_INFINITY, date: '2026-12-11' }),
        makeTx({ id: 'neg-zero', type: 'expense', amount: -0, date: '2026-12-11' }),
        makeTx({ id: 'sub-cent', type: 'expense', amount: 0.001, date: '2026-12-11' }),
        makeTx({ id: 'bad-leap', type: 'expense', amount: 50, date: '2026-02-29' }),
        makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-15', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });

    expect(result.todayOpeningBalance).toBe(250.5);
    expect(result.committedOutflowsTotal).toBe(0);
    expect(result.safeRemainingTotal).toBe(250.5);
    expect(result.obligations).toEqual([]);
  });

  it('guards against opening-balance overflow from huge recurring income without producing NaN/Infinity', () => {
    const hugeSafeAmount = 80_000_000_000_000; // 8e15 cents
    const result = computeSafeToSpend({
      transactions: [
        makeTx({
          id: 'huge-daily',
          type: 'income',
          amount: hugeSafeAmount,
          date: '2026-12-01',
          isRecurring: true,
          recurringFrequency: 'daily',
        }),
      ],
      today: '2026-12-10',
    });

    expect(Number.isFinite(result.todayOpeningBalance)).toBe(true);
    expect(Number.isFinite(result.safeRemainingTotal)).toBe(true);
    expect(Number.isFinite(result.safePerDay)).toBe(true);
    expect(result.todayOpeningBalance).toBe(Number.MAX_SAFE_INTEGER / 100);
    expect(calculateOpeningBalance([], parseDateKey('2026-12-10'))).toBe(0);
  });

  it('classifies exact status boundaries: 20.00 comfortable, 19.99 tight, 0.00 tight (+0), and -0.01 deficit', () => {
    const mk = (openAmt: number) =>
      computeSafeToSpend({
        transactions: [
          makeTx({ id: 'open', type: 'income', amount: openAmt, date: '2026-12-01' }),
          makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-11', isRecurring: true, recurringFrequency: 'monthly' }),
        ],
        today: '2026-12-10',
      });

    expect(mk(20).status).toBe('comfortable');
    expect(mk(20).safePerDay).toBe(20);

    expect(mk(19.99).status).toBe('tight');
    expect(mk(19.99).safePerDay).toBe(19.99);

    const exactZero = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-12-01' }),
        makeTx({ id: 'bill', type: 'expense', amount: 100, date: '2026-12-10' }),
        makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-11', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });
    expect(exactZero.status).toBe('tight');
    expect(Object.is(exactZero.safeRemainingTotal, 0)).toBe(true);
    expect(Object.is(exactZero.safePerDay, 0)).toBe(true);
    expect(exactZero.deficitAmount).toBe(0);

    const oneCentDeficit = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-12-01' }),
        makeTx({ id: 'bill', type: 'expense', amount: 100.01, date: '2026-12-10' }),
        makeTx({ id: 'pay', type: 'income', amount: 1000, date: '2026-12-11', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: '2026-12-10',
    });
    expect(oneCentDeficit.status).toBe('deficit');
    expect(oneCentDeficit.safeRemainingTotal).toBe(-0.01);
    expect(oneCentDeficit.deficitAmount).toBe(0.01);
    expect(Object.is(oneCentDeficit.safePerDay, 0)).toBe(true);
  });

  it('handles Dec 31 month-end rollover, Jan 31 monthly payday clamping in Feb leap/non-leap years, and card dueDay 31 clamping', () => {
    const dec31 = computeSafeToSpend({
      transactions: [makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-12-01' })],
      today: '2026-12-31',
    });
    expect(dec31.windowSource).toBe('month_end');
    expect(dec31.paydayDateKey).toBe('2027-01-31');
    expect(dec31.daysRemaining).toBe(32);

    const leapPayday = computeSafeToSpend({
      transactions: [
        makeTx({
          id: 'salary-31',
          type: 'income',
          amount: 3000,
          date: '2024-01-31',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2024-02-20',
    });
    expect(leapPayday.windowSource).toBe('recurring_income');
    expect(leapPayday.paydayDateKey).toBe('2024-02-29');
    expect(leapPayday.daysRemaining).toBe(9);

    const nonLeapCardClamp = computeSafeToSpend({
      creditCards: [makeCard({ id: 'c31', name: 'Card31', closingDay: 20, dueDay: 31 })],
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 1000, date: '2026-02-01' }),
        // Purchased Feb 10 (<= closingDay 20, dueDay 31 > 20) -> clamped to Feb 28
        makeTx({ id: 'charge-feb', type: 'credit', cardId: 'c31', amount: 250, date: '2026-02-10' }),
      ],
      today: '2026-02-20',
    });
    expect(nonLeapCardClamp.obligations[0]).toMatchObject({
      cardId: 'c31',
      dateKey: '2026-02-28',
      amount: 250,
    });
  });

  it('uses local calendar day for Date instances across timezone boundaries', () => {
    const instant = new Date('2026-12-10T01:00:00.000Z');
    const expectedTodayKey = toDateKey(instant);

    const result = computeSafeToSpend({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 400, date: '2026-12-01' }),
        makeTx({ id: 'dec9-inc', type: 'income', amount: 100, date: '2026-12-09' }),
        makeTx({ id: 'pay', type: 'income', amount: 2000, date: '2026-12-15', isRecurring: true, recurringFrequency: 'monthly' }),
      ],
      today: instant,
    });

    expect(result.todayKey).toBe(expectedTodayKey);
    if (instant.getTimezoneOffset() === 180) {
      // America/Sao_Paulo (UTC-3): 2026-12-10T01:00Z is 2026-12-09 22:00 local
      expect(result.todayKey).toBe('2026-12-09');
    }
    if (expectedTodayKey === '2026-12-09') {
      expect(result.todayOpeningBalance).toBe(400);
      expect(result.todayIncome).toBe(100);
    } else {
      expect(result.todayKey).toBe('2026-12-10');
      expect(result.todayOpeningBalance).toBe(500);
      expect(result.todayIncome).toBe(0);
    }
  });
});
