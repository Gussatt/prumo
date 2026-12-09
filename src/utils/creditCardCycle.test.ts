import { describe, it, expect } from 'vitest';
import {
  resolveCreditCardDueDate,
  applyCreditCardCycles,
  resolveStatementCycleWindow,
  computeCardStatementBreakdown,
  buildCreditCardsOverview,
  parseCardLimitsConfig,
  serializeCardLimitsConfig,
  parseCreditLimitInput,
} from './creditCardCycle';
import { aggregateUpcomingBills } from './upcomingBills';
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

describe('resolveStatementCycleWindow', () => {
  it('computes billing period and due date when dueDay > closingDay (same-month due)', () => {
    const win = resolveStatementCycleWindow(2026, 2, { closingDay: 10, dueDay: 20 }); // Mar 2026
    expect(win).not.toBeNull();
    expect(win?.periodStartKey).toBe('2026-02-11');
    expect(win?.periodEndKey).toBe('2026-03-10');
    expect(win?.closingDateKey).toBe('2026-03-10');
    expect(win?.dueDateKey).toBe('2026-03-20');
  });

  it('wraps due date into next month when dueDay <= closingDay', () => {
    const win = resolveStatementCycleWindow(2026, 2, { closingDay: 25, dueDay: 5 }); // Mar 2026
    expect(win?.periodStartKey).toBe('2026-02-26');
    expect(win?.periodEndKey).toBe('2026-03-25');
    expect(win?.dueDateKey).toBe('2026-04-05');

    const sameDayWin = resolveStatementCycleWindow(2026, 2, { closingDay: 15, dueDay: 15 });
    expect(sameDayWin?.periodStartKey).toBe('2026-02-16');
    expect(sameDayWin?.periodEndKey).toBe('2026-03-15');
    expect(sameDayWin?.dueDateKey).toBe('2026-04-15');
  });

  it('clamps closingDay=31 across non-leap Feb, leap Feb, and 30-day months', () => {
    // Non-leap Feb 2026
    const feb2026 = resolveStatementCycleWindow(2026, 1, { closingDay: 31, dueDay: 5 });
    expect(feb2026?.periodStartKey).toBe('2026-02-01');
    expect(feb2026?.periodEndKey).toBe('2026-02-28');
    expect(feb2026?.dueDateKey).toBe('2026-03-05');

    // Leap Feb 2024
    const feb2024 = resolveStatementCycleWindow(2024, 1, { closingDay: 31, dueDay: 5 });
    expect(feb2024?.periodStartKey).toBe('2024-02-01');
    expect(feb2024?.periodEndKey).toBe('2024-02-29');
    expect(feb2024?.dueDateKey).toBe('2024-03-05');

    // 30-day April 2026
    const apr2026 = resolveStatementCycleWindow(2026, 3, { closingDay: 31, dueDay: 5 });
    expect(apr2026?.periodStartKey).toBe('2026-04-01');
    expect(apr2026?.periodEndKey).toBe('2026-04-30');
    expect(apr2026?.dueDateKey).toBe('2026-05-05');
  });

  it('handles closingDay=30, dueDay=31 in Feb and matches resolveCreditCardDueDate', () => {
    const card = { closingDay: 30, dueDay: 31 };
    const febWin = resolveStatementCycleWindow(2026, 1, card)!;
    expect(febWin.periodStartKey).toBe('2026-01-31');
    expect(febWin.periodEndKey).toBe('2026-02-28');
    expect(febWin.dueDateKey).toBe('2026-02-28');

    // Every boundary date in [periodStart, periodEnd] resolves to the exact same due date
    expect(toDateKey(resolveCreditCardDueDate('2026-01-31', card))).toBe(febWin.dueDateKey);
    expect(toDateKey(resolveCreditCardDueDate('2026-02-28', card))).toBe(febWin.dueDateKey);
  });

  it('handles Dec -> Jan/Feb year rollovers cleanly', () => {
    const decWin = resolveStatementCycleWindow(2026, 11, { closingDay: 25, dueDay: 5 });
    expect(decWin?.periodStartKey).toBe('2026-11-26');
    expect(decWin?.periodEndKey).toBe('2026-12-25');
    expect(decWin?.dueDateKey).toBe('2027-01-05');

    // Month overflow (month = 12 -> Jan 2027)
    const jan2027 = resolveStatementCycleWindow(2026, 12, { closingDay: 25, dueDay: 5 });
    expect(jan2027?.closingYear).toBe(2027);
    expect(jan2027?.closingMonth).toBe(0);
    expect(jan2027?.periodStartKey).toBe('2026-12-26');
    expect(jan2027?.periodEndKey).toBe('2027-01-25');
    expect(jan2027?.dueDateKey).toBe('2027-02-05');
  });

  it('returns null when closingDay or dueDay is missing or invalid', () => {
    expect(resolveStatementCycleWindow(2026, 2, { closingDay: null, dueDay: 10 })).toBeNull();
    expect(resolveStatementCycleWindow(2026, 2, { closingDay: 10, dueDay: 0 })).toBeNull();
  });
});

describe('computeCardStatementBreakdown', () => {
  const nubank: CreditCard = {
    id: 'card-nu',
    name: 'Nubank',
    closingDay: 25,
    dueDay: 5,
    color: '#9333EA',
  };

  it('splits open vs next statement totals outside the grace window', () => {
    // Today: Mar 18, 2026. Open cycle: Feb 26 - Mar 25 (due Apr 5).
    // Prev cycle: Jan 26 - Feb 25 (due Mar 5 < Mar 18) -> closedStatement is null.
    // Next cycle: Mar 26 - Apr 25 (due May 5).
    const txs: Transaction[] = [
      makeTx({ id: 't-prev', cardId: 'card-nu', date: '2026-02-20', amount: 300, description: 'Old' }),
      makeTx({ id: 't-open-1', cardId: 'card-nu', date: '2026-02-26', amount: 120.4, description: 'Groceries' }),
      makeTx({ id: 't-open-2', cardId: 'card-nu', date: '2026-03-18', amount: 79.6, description: 'Coffee' }),
      makeTx({ id: 't-next-1', cardId: 'card-nu', date: '2026-03-26', amount: 250, description: 'Future flight' }),
      makeTx({ id: 't-next-2', cardId: 'card-nu', date: '2026-04-25', amount: 50, description: 'Scheduled' }),
      makeTx({ id: 't-later', cardId: 'card-nu', date: '2026-04-26', amount: 999, description: 'Cycle +2' }),
    ];

    const res = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-03-18',
    });

    expect(res.hasCycleConfig).toBe(true);
    expect(res.closedStatement).toBeNull();
    expect(res.openStatement.periodStartKey).toBe('2026-02-26');
    expect(res.openStatement.periodEndKey).toBe('2026-03-25');
    expect(res.openStatement.dueDateKey).toBe('2026-04-05');
    expect(res.openStatement.total).toBe(200);
    expect(res.openStatement.transactionCount).toBe(2);

    expect(res.nextStatement.periodStartKey).toBe('2026-03-26');
    expect(res.nextStatement.periodEndKey).toBe('2026-04-25');
    expect(res.nextStatement.dueDateKey).toBe('2026-05-05');
    expect(res.nextStatement.total).toBe(300);
    expect(res.nextStatement.transactionCount).toBe(2);

    expect(res.closingCountdown).toEqual({
      dateKey: '2026-03-25',
      daysUntil: 7,
      urgency: 'upcoming',
    });
    expect(res.dueCountdown).toEqual({
      dateKey: '2026-04-05',
      daysUntil: 18,
      urgency: 'upcoming',
    });
    expect(res.cycleProgress).toEqual({
      elapsedDays: 21,
      totalDays: 28,
      percent: 75,
    });
  });

  it('surfaces closedStatement awaiting payment during closing+1..dueDate and clears it day after due', () => {
    const txs: Transaction[] = [
      makeTx({ id: 't-closed', cardId: 'card-nu', date: '2026-03-10', amount: 450, description: 'Closed charge' }),
      makeTx({ id: 't-open', cardId: 'card-nu', date: '2026-03-27', amount: 150, description: 'Open charge' }),
      makeTx({ id: 't-next', cardId: 'card-nu', date: '2026-04-28', amount: 80, description: 'Next charge' }),
    ];

    // On closing day (Mar 25): still open!
    const onClose = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-03-25',
    });
    expect(onClose.closedStatement).toBeNull();
    expect(onClose.openStatement.total).toBe(450);
    expect(onClose.closingCountdown).toEqual({
      dateKey: '2026-03-25',
      daysUntil: 0,
      urgency: 'today',
    });

    // Inside grace window (Apr 2 -> 3 days before Apr 5 due date)
    const inGrace = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-04-02',
      creditLimit: 1000,
    });
    expect(inGrace.closedStatement).not.toBeNull();
    expect(inGrace.closedStatement?.total).toBe(450);
    expect(inGrace.closedStatement?.dueDateKey).toBe('2026-04-05');
    expect(inGrace.closedStatement?.daysUntilDue).toBe(3);
    expect(inGrace.closedStatement?.dueUrgency).toBe('soon');
    expect(inGrace.closedStatement?.closeUrgency).toBeNull();
    expect(inGrace.openStatement.total).toBe(150);
    expect(inGrace.nextStatement.total).toBe(80);
    // Due countdown reflects imminent closed bill!
    expect(inGrace.dueCountdown).toEqual({
      dateKey: '2026-04-05',
      daysUntil: 3,
      urgency: 'soon',
    });
    // Active balance includes closed + open (450 + 150 = 600 / 1000 = 60%)
    expect(inGrace.utilization.activeBalance).toBe(600);
    expect(inGrace.utilization.utilizationPercent).toBe(60);
    expect(inGrace.utilization.availableAmount).toBe(400);
    expect(inGrace.utilization.status).toBe('moderate');

    // Exact due date (Apr 5): still awaiting payment with urgency 'today'
    const onDue = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-04-05',
    });
    expect(onDue.closedStatement?.total).toBe(450);
    expect(onDue.dueCountdown).toEqual({
      dateKey: '2026-04-05',
      daysUntil: 0,
      urgency: 'today',
    });

    // Day after due date (Apr 6): closed statement disappears
    const afterDue = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-04-06',
    });
    expect(afterDue.closedStatement).toBeNull();
    expect(afterDue.openStatement.total).toBe(150);
    expect(afterDue.dueCountdown).toEqual({
      dateKey: '2026-05-05',
      daysUntil: 29,
      urgency: 'upcoming',
    });
  });

  it('handles dueDay > closingDay same-month cycles and grace windows', () => {
    const card: CreditCard = { id: 'card-itau', name: 'Itau', closingDay: 10, dueDay: 20 };
    const txs: Transaction[] = [
      makeTx({ id: 'c1', cardId: 'card-itau', date: '2026-03-08', amount: 220, description: 'Before close' }),
      makeTx({ id: 'c2', cardId: 'card-itau', date: '2026-03-14', amount: 90, description: 'After close' }),
    ];

    const res = computeCardStatementBreakdown({
      card,
      transactions: txs,
      today: '2026-03-15',
    });
    expect(res.closedStatement?.periodEndKey).toBe('2026-03-10');
    expect(res.closedStatement?.dueDateKey).toBe('2026-03-20');
    expect(res.closedStatement?.total).toBe(220);
    expect(res.openStatement.periodStartKey).toBe('2026-03-11');
    expect(res.openStatement.periodEndKey).toBe('2026-04-10');
    expect(res.openStatement.dueDateKey).toBe('2026-04-20');
    expect(res.openStatement.total).toBe(90);
    expect(res.dueCountdown).toEqual({
      dateKey: '2026-03-20',
      daysUntil: 5,
      urgency: 'upcoming',
    });
  });

  it('handles year rollover on Dec 28 across closed, open, and next statements', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'dec', cardId: 'card-nu', date: '2026-12-20', amount: 500, description: 'Gifts' }),
      makeTx({ id: 'jan', cardId: 'card-nu', date: '2026-12-27', amount: 120, description: 'Dinner' }),
      makeTx({ id: 'feb', cardId: 'card-nu', date: '2027-02-02', amount: 75, description: 'Gym' }),
    ];

    const res = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-12-28',
    });

    expect(res.closedStatement?.dueDateKey).toBe('2027-01-05');
    expect(res.closedStatement?.total).toBe(500);
    expect(res.openStatement.closingDateKey).toBe('2027-01-25');
    expect(res.openStatement.dueDateKey).toBe('2027-02-05');
    expect(res.openStatement.total).toBe(120);
    expect(res.nextStatement.closingDateKey).toBe('2027-02-25');
    expect(res.nextStatement.dueDateKey).toBe('2027-03-05');
    expect(res.nextStatement.total).toBe(75);
  });

  it('expands recurring credit charges (monthly, weekly, finite count) and preserves installments + sourceId', () => {
    const txs: Transaction[] = [
      // Monthly indefinite subscription starting Jan 10
      makeTx({
        id: 'rec-netflix',
        cardId: 'card-nu',
        date: '2026-01-10',
        amount: 55.9,
        description: 'Netflix',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      // Weekly finite charge: Mar 1, 8, 15 (3 occurrences only)
      makeTx({
        id: 'rec-weekly',
        cardId: 'card-nu',
        date: '2026-03-01',
        amount: 25,
        description: 'Weekly box',
        isRecurring: true,
        recurringFrequency: 'weekly',
        recurringIndefinite: false,
        recurringCount: 3,
      }),
      // Installments stored as separate rows
      makeTx({
        id: 'inst-1',
        cardId: 'card-nu',
        date: '2026-03-12',
        amount: 100,
        description: 'Laptop (1/3)',
        installmentGroupId: 'grp-1',
        installmentIndex: 1,
        installmentTotal: 3,
      }),
      makeTx({
        id: 'inst-2',
        cardId: 'card-nu',
        date: '2026-04-12',
        amount: 100,
        description: 'Laptop (2/3)',
        installmentGroupId: 'grp-1',
        installmentIndex: 2,
        installmentTotal: 3,
      }),
      // Excluded rows: deleted, non-credit, other card, zero/negative
      makeTx({ id: 'del', cardId: 'card-nu', date: '2026-03-10', amount: 500, deletedAt: '2026-03-11T00:00:00Z' }),
      makeTx({ id: 'exp', type: 'expense', cardId: 'card-nu', date: '2026-03-10', amount: 500 }),
      makeTx({ id: 'other', cardId: 'card-other', date: '2026-03-10', amount: 500 }),
      makeTx({ id: 'zero', cardId: 'card-nu', date: '2026-03-10', amount: 0 }),
      makeTx({ id: 'neg', cardId: 'card-nu', date: '2026-03-10', amount: -40 }),
    ];

    const res = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-03-18',
    });

    // Open (Feb 26 - Mar 25): Netflix (Mar 10: 55.90) + 3x Weekly (Mar 1, 8, 15: 75) + Laptop 1/3 (Mar 12: 100) = 230.90
    expect(res.openStatement.total).toBe(230.9);
    expect(res.openStatement.transactionCount).toBe(5);
    const netflixOpen = res.openStatement.transactions.find((t) => t.sourceId === 'rec-netflix');
    expect(netflixOpen?.purchaseDateKey).toBe('2026-03-10');
    expect(netflixOpen?.isOccurrence).toBe(true);
    expect(netflixOpen?.isRecurring).toBe(true);

    // Deterministic sort: purchaseDateKey desc -> Mar 15, Mar 12, Mar 10, Mar 8, Mar 1
    expect(res.openStatement.transactions.map((t) => t.purchaseDateKey)).toEqual([
      '2026-03-15',
      '2026-03-12',
      '2026-03-10',
      '2026-03-08',
      '2026-03-01',
    ]);

    // Next (Mar 26 - Apr 25): Netflix (Apr 10: 55.90) + Laptop 2/3 (Apr 12: 100) = 155.90 (weekly ended at 3)
    expect(res.nextStatement.total).toBe(155.9);
    expect(res.nextStatement.transactionCount).toBe(2);
    expect(res.nextStatement.transactions[0].installmentIndex).toBe(2);
    expect(res.nextStatement.transactions[0].installmentTotal).toBe(3);
  });

  it('falls back gracefully for cards missing closingDay and/or dueDay', () => {
    const unconfigured: CreditCard = {
      id: 'card-quick',
      name: 'Quick Card',
      closingDay: null,
      dueDay: null,
    };
    const txs: Transaction[] = [
      makeTx({ id: 'm1', cardId: 'card-quick', date: '2026-03-05', amount: 80, description: 'March' }),
      makeTx({ id: 'm2', cardId: 'card-quick', date: '2026-04-02', amount: 45, description: 'April' }),
    ];

    const res = computeCardStatementBreakdown({
      card: unconfigured,
      transactions: txs,
      today: '2026-03-18',
    });

    expect(res.hasCycleConfig).toBe(false);
    expect(res.closedStatement).toBeNull();
    expect(res.closingCountdown).toBeNull();
    expect(res.dueCountdown).toBeNull();
    expect(res.cycleProgress).toBeNull();
    expect(res.openStatement.periodStartKey).toBe('2026-03-01');
    expect(res.openStatement.periodEndKey).toBe('2026-03-31');
    expect(res.openStatement.total).toBe(80);
    expect(res.nextStatement.periodStartKey).toBe('2026-04-01');
    expect(res.nextStatement.periodEndKey).toBe('2026-04-30');
    expect(res.nextStatement.total).toBe(45);

    // Partial config: only dueDay set
    const dueOnly = computeCardStatementBreakdown({
      card: { id: 'card-due', name: 'Due Only', closingDay: null, dueDay: 20 },
      transactions: [],
      today: '2026-03-18',
    });
    expect(dueOnly.hasCycleConfig).toBe(false);
    expect(dueOnly.closingCountdown).toBeNull();
    expect(dueOnly.dueCountdown).toEqual({
      dateKey: '2026-03-20',
      daysUntil: 2,
      urgency: 'soon',
    });
  });

  it('classifies utilization health tiers accurately including idle and over-limit', () => {
    const check = (amount: number, limit: number) =>
      computeCardStatementBreakdown({
        card: nubank,
        transactions:
          amount > 0
            ? [makeTx({ id: 'u1', cardId: 'card-nu', date: '2026-03-10', amount })]
            : [],
        today: '2026-03-18',
        creditLimit: limit,
      }).utilization;

    expect(check(0, 1000)).toMatchObject({
      mode: 'limit',
      utilizationPercent: 0,
      availableAmount: 1000,
      status: 'idle',
    });
    expect(check(299, 1000)).toMatchObject({
      utilizationPercent: 29.9,
      availableAmount: 701,
      status: 'healthy',
    });
    expect(check(300, 1000)).toMatchObject({
      utilizationPercent: 30,
      availableAmount: 700,
      status: 'moderate',
    });
    expect(check(800, 1000)).toMatchObject({
      utilizationPercent: 80,
      availableAmount: 200,
      status: 'high',
    });
    expect(check(1125, 1000)).toMatchObject({
      utilizationPercent: 112.5,
      availableAmount: -125,
      status: 'over',
    });
  });

  it('reconciles statement totals with aggregateUpcomingBills for the same due date', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'r1', cardId: 'card-nu', date: '2026-03-04', amount: 149.9, description: 'Market' }),
      makeTx({
        id: 'r2',
        cardId: 'card-nu',
        date: '2026-01-10',
        amount: 50.1,
        description: 'Cloud',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    const breakdown = computeCardStatementBreakdown({
      card: nubank,
      transactions: txs,
      today: '2026-03-28',
    });
    const upcoming = aggregateUpcomingBills({
      transactions: txs,
      creditCards: [nubank],
      today: '2026-03-28',
      windowDays: 14,
    });

    const cardDueItem = upcoming.items.find((i) => i.kind === 'card_due' && i.cardId === 'card-nu');
    expect(cardDueItem).toBeDefined();
    expect(breakdown.closedStatement?.dueDateKey).toBe(cardDueItem?.dueDateKey);
    expect(breakdown.closedStatement?.total).toBe(cardDueItem?.amount);
    expect(breakdown.closedStatement?.transactionCount).toBe(cardDueItem?.statementChargeCount);
  });
});

describe('buildCreditCardsOverview', () => {
  it('computes portfolio totals, share percentages, and combined utilization across configured cards', () => {
    const cards: CreditCard[] = [
      { id: 'c1', name: 'Card A', closingDay: 25, dueDay: 5 },
      { id: 'c2', name: 'Card B', closingDay: 10, dueDay: 20 },
      { id: 'c3', name: 'Deleted', closingDay: 5, dueDay: 15, deletedAt: '2026-03-01T00:00:00Z' },
    ];
    const txs: Transaction[] = [
      // Card A open (Feb 26 - Mar 25): 300; next (Mar 26 - Apr 25): 100
      makeTx({ id: 'a1', cardId: 'c1', date: '2026-03-10', amount: 300 }),
      makeTx({ id: 'a2', cardId: 'c1', date: '2026-03-28', amount: 100 }),
      // Card B closed awaiting payment (Feb 11 - Mar 10, due Mar 20): 200; open (Mar 11 - Apr 10): 500
      makeTx({ id: 'b1', cardId: 'c2', date: '2026-03-05', amount: 200 }),
      makeTx({ id: 'b2', cardId: 'c2', date: '2026-03-14', amount: 500 }),
    ];

    const overview = buildCreditCardsOverview({
      creditCards: cards,
      transactions: txs,
      today: '2026-03-18',
      limitsByCardId: { c1: 1000 }, // Only Card A has a limit
    });

    expect(overview.cards).toHaveLength(2);
    expect(overview.totalClosedUnpaid).toBe(200);
    expect(overview.totalOpen).toBe(800);
    expect(overview.totalNext).toBe(100);
    expect(overview.totalActiveBalance).toBe(1000);
    expect(overview.configuredLimitCardCount).toBe(1);
    expect(overview.totalConfiguredLimit).toBe(1000);
    expect(overview.configuredLimitActiveBalance).toBe(300);
    expect(overview.overallUtilizationPercent).toBe(30);
    expect(overview.overallUtilizationStatus).toBe('moderate');

    // Portfolio shares: Card A = 300/1000 (30%), Card B = 700/1000 (70%)
    expect(overview.cards[0].utilization.portfolioSharePercent).toBe(30);
    expect(overview.cards[1].utilization.mode).toBe('unconfigured');
    expect(overview.cards[1].utilization.portfolioSharePercent).toBe(70);
  });
});

describe('credit card limit parsers and config serializers', () => {
  it('parses PT-BR and EN currency formats and rejects invalid values', () => {
    expect(parseCreditLimitInput('5000')).toBe(5000);
    expect(parseCreditLimitInput('5.000')).toBe(5000);
    expect(parseCreditLimitInput('5.000,00')).toBe(5000);
    expect(parseCreditLimitInput('5.000,50')).toBe(5000.5);
    expect(parseCreditLimitInput('5,000')).toBe(5000);
    expect(parseCreditLimitInput('5,000.50')).toBe(5000.5);
    expect(parseCreditLimitInput('5000.75')).toBe(5000.75);
    expect(parseCreditLimitInput('5000,75')).toBe(5000.75);
    expect(parseCreditLimitInput('R$ 12.500,25')).toBe(12500.25);
    expect(parseCreditLimitInput('$1,250,000')).toBe(1250000);
    expect(parseCreditLimitInput('')).toBeNull();
    expect(parseCreditLimitInput('   ')).toBeNull();
    expect(parseCreditLimitInput('0')).toBeNull();
    expect(parseCreditLimitInput('-500')).toBeNull();
    expect(parseCreditLimitInput('abc')).toBeNull();
    expect(parseCreditLimitInput('5..00')).toBeNull();
  });

  it('round-trips valid limits and drops invalid entries', () => {
    const serialized = serializeCardLimitsConfig({
      b: 2500.5,
      a: 1000,
      badZero: 0,
      badNeg: -10,
      badNan: Number.NaN,
    });
    expect(serialized).toBe('{"a":1000,"b":2500.5}');
    expect(parseCardLimitsConfig(serialized)).toEqual({ a: 1000, b: 2500.5 });
    expect(parseCardLimitsConfig('not-json')).toEqual({});
    expect(parseCardLimitsConfig('[]')).toEqual({});
    expect(parseCardLimitsConfig('{"x": -5, "y": "500.25"}')).toEqual({ y: 500.25 });
  });
});
