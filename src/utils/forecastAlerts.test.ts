import { describe, it, expect } from 'vitest';
import { addDays } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { toDateKey, toLocalNoonDate } from './dateKey';
import { computeDailyLedger } from './ledgerEngine';
import { analyzeForecastCashflowRisks } from './forecastAlerts';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 0,
  type: 'expense',
  date: '2026-03-01',
  tagId: '',
  isRecurring: false,
  description: '',
  ...overrides,
});

const makeCard = (overrides: Partial<CreditCard>): CreditCard => ({
  id: 'card-1',
  name: 'Nubank',
  closingDay: 25,
  dueDay: 5,
  ...overrides,
});

describe('analyzeForecastCashflowRisks', () => {
  const today = new Date(2026, 2, 1, 12, 0, 0); // 2026-03-01

  it('returns healthy status and zero lowestBalance for empty transactions', () => {
    const res = analyzeForecastCashflowRisks({
      transactions: [],
      creditCards: [],
      dailyAllowance: 0,
      today,
    });

    expect(res.todayKey).toBe('2026-03-01');
    expect(res.horizonDays).toBe(90);
    expect(res.horizonEndKey).toBe(toDateKey(addDays(today, 89)));
    expect(res.status).toBe('healthy');
    expect(res.events).toEqual([]);
    expect(res.lowestBalance).toBe(0);
    expect(res.lowestBalanceDateKey).toBe('2026-03-01');
    expect(res.lowestDayDriver).toBeNull();
    expect(res.recoveryDateKey).toBeNull();
  });

  it('emits a single already_negative event on day 0 when starting below zero and tracks recoveryDateKey = null if never recovers', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'past-debt',
        type: 'expense',
        amount: 200,
        date: '2026-02-25',
        description: 'Overdraft',
      }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 0,
      today,
    });

    expect(res.status).toBe('negative');
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({
      kind: 'already_negative',
      dateKey: '2026-03-01',
      daysUntil: 0,
      projectedBalance: -200,
      primaryDriver: null,
    });
    expect(res.lowestBalance).toBe(-200);
    expect(res.lowestBalanceDateKey).toBe('2026-03-01');
    expect(res.recoveryDateKey).toBeNull();
  });

  it('attributes day 0 already_negative driver when today outflow causes negative balance', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-02-20', description: 'Opening' }),
      makeTx({ id: 'rent', type: 'expense', amount: 250, date: '2026-03-01', description: 'Rent' }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 0,
      today,
    });

    expect(res.status).toBe('negative');
    expect(res.events).toHaveLength(1);
    expect(res.events[0].kind).toBe('already_negative');
    expect(res.events[0].projectedBalance).toBe(-150);
    expect(res.events[0].primaryDriver).toEqual({
      kind: 'transaction',
      sourceId: 'rent',
      cardId: null,
      label: 'Rent',
      amount: 250,
    });
  });

  it('emits a single warning_crossing alert (NOT 90 rows) when sitting steadily in warning for 90 days', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 1200, date: '2026-02-25', description: 'Salary' }),
      makeTx({ id: 'bill', type: 'expense', amount: 700, date: '2026-03-05', description: 'Insurance' }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 0,
      today,
      horizonDays: 90,
    });

    expect(res.status).toBe('warning');
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({
      kind: 'warning_crossing',
      dateKey: '2026-03-05',
      daysUntil: 4,
      projectedBalance: 500,
      primaryDriver: {
        kind: 'transaction',
        sourceId: 'bill',
        cardId: null,
        label: 'Insurance',
        amount: 700,
      },
    });
    expect(res.lowestBalance).toBe(500);
    expect(res.recoveryDateKey).toBeNull();
  });

  it('treats exact 0.00 as NOT negative and -0.01 as zero_crossing', () => {
    const exactZeroTxs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 500.25, date: '2026-02-20', description: 'Cash' }),
      makeTx({ id: 'bill', type: 'expense', amount: 500.25, date: '2026-03-06', description: 'Exact Bill' }),
    ];

    const zeroRes = analyzeForecastCashflowRisks({
      transactions: exactZeroTxs,
      dailyAllowance: 0,
      today,
    });

    expect(zeroRes.lowestBalance).toBe(0);
    expect(zeroRes.status).toBe('warning');
    expect(zeroRes.events.some((e) => e.kind === 'zero_crossing' || e.kind === 'already_negative')).toBe(false);
    expect(zeroRes.recoveryDateKey).toBeNull();

    const centBelowTxs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 500.25, date: '2026-02-20', description: 'Cash' }),
      makeTx({ id: 'bill', type: 'expense', amount: 500.26, date: '2026-03-06', description: 'Penny Over' }),
    ];

    const negRes = analyzeForecastCashflowRisks({
      transactions: centBelowTxs,
      dailyAllowance: 0,
      today,
    });

    expect(negRes.lowestBalance).toBe(-0.01);
    expect(negRes.status).toBe('negative');
    expect(negRes.events).toHaveLength(1);
    expect(negRes.events[0]).toMatchObject({
      kind: 'zero_crossing',
      dateKey: '2026-03-06',
      daysUntil: 5,
      projectedBalance: -0.01,
    });
  });

  it('detects critical_crossing when dipping below -500 and tracks recovery to >= 0', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 1200, date: '2026-02-20', description: 'Opening' }),
      makeTx({ id: 'warn', type: 'expense', amount: 400, date: '2026-03-04', description: 'Groceries' }), // 800
      makeTx({ id: 'neg', type: 'expense', amount: 900, date: '2026-03-10', description: 'Rent' }), // -100
      makeTx({ id: 'crit', type: 'expense', amount: 500, date: '2026-03-15', description: 'Car Repair' }), // -600
      makeTx({ id: 'pay', type: 'income', amount: 600, date: '2026-03-20', description: 'Bonus' }), // 0.00
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 0,
      today,
    });

    expect(res.status).toBe('critical');
    expect(res.events.map((e) => e.kind)).toEqual([
      'warning_crossing',
      'zero_crossing',
      'critical_crossing',
    ]);
    expect(res.events[0].dateKey).toBe('2026-03-04');
    expect(res.events[1].dateKey).toBe('2026-03-10');
    expect(res.events[2]).toMatchObject({
      kind: 'critical_crossing',
      dateKey: '2026-03-15',
      daysUntil: 14,
      projectedBalance: -600,
      primaryDriver: {
        kind: 'transaction',
        sourceId: 'crit',
        label: 'Car Repair',
        amount: 500,
      },
    });
    expect(res.lowestBalance).toBe(-600);
    expect(res.lowestBalanceDateKey).toBe('2026-03-15');
    expect(res.recoveryDateKey).toBe('2026-03-20');
  });

  it('caps crossing events at 4 while still computing lowestBalance and recoveryDateKey across the full horizon', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 1500, date: '2026-02-20' }),
      makeTx({ id: 'e1', type: 'expense', amount: 800, date: '2026-03-02', description: 'Drop 1' }), // 700 (warning)
      makeTx({ id: 'i1', type: 'income', amount: 800, date: '2026-03-04', description: 'Up 1' }), // 1500
      makeTx({ id: 'e2', type: 'expense', amount: 800, date: '2026-03-06', description: 'Drop 2' }), // 700 (warning)
      makeTx({ id: 'i2', type: 'income', amount: 800, date: '2026-03-08', description: 'Up 2' }), // 1500
      makeTx({ id: 'e3', type: 'expense', amount: 800, date: '2026-03-10', description: 'Drop 3' }), // 700 (warning)
      makeTx({ id: 'i3', type: 'income', amount: 800, date: '2026-03-12', description: 'Up 3' }), // 1500
      makeTx({ id: 'e4', type: 'expense', amount: 1600, date: '2026-03-14', description: 'Drop 4' }), // -100 (zero)
      makeTx({ id: 'e5', type: 'expense', amount: 700, date: '2026-03-25', description: 'Deep Dip' }), // -800 (would be 5th event)
      makeTx({ id: 'i4', type: 'income', amount: 2000, date: '2026-04-05', description: 'Recovery' }), // +1200
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 0,
      today,
    });

    expect(res.events).toHaveLength(4);
    expect(res.status).toBe('critical');
    expect(res.lowestBalance).toBe(-800);
    expect(res.lowestBalanceDateKey).toBe('2026-03-25');
    expect(res.lowestDayDriver?.label).toBe('Deep Dip');
    expect(res.recoveryDateKey).toBe('2026-04-05');
  });

  it('groups credit charges sharing a cardId into one card_due driver and compares against expenses and virtual_daily', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'card-nu', name: 'Nubank', closingDay: 25, dueDay: 5 }),
    ];
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 700, date: '2026-02-20' }),
      // Both charges bought before closingDay 25 in Feb -> due 2026-03-05
      makeTx({
        id: 'cc-1',
        type: 'credit',
        cardId: 'card-nu',
        amount: 250,
        date: '2026-02-10',
        description: 'Supermarket',
      }),
      makeTx({
        id: 'cc-2',
        type: 'credit',
        cardId: 'card-nu',
        amount: 350,
        date: '2026-02-12',
        description: 'Pharmacy',
      }),
      // Individual expense on the same due date smaller than grouped card (600 > 400)
      makeTx({
        id: 'exp-same-day',
        type: 'expense',
        amount: 400,
        date: '2026-03-05',
        description: 'Internet + Power',
      }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      creditCards: cards,
      dailyAllowance: 20,
      today,
      horizonDays: 10,
    });

    const zeroEvent = res.events.find((e) => e.kind === 'zero_crossing');
    expect(zeroEvent).toBeDefined();
    expect(zeroEvent?.dateKey).toBe('2026-03-05');
    expect(zeroEvent?.projectedBalance).toBe(-380);
    expect(zeroEvent?.primaryDriver).toEqual({
      kind: 'card_due',
      sourceId: null,
      cardId: 'card-nu',
      label: 'Nubank',
      amount: 600,
    });
  });

  it('attributes virtual_daily when daily allowance pushes balance negative with no larger real outflow', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 120, date: '2026-02-20' }),
      makeTx({ id: 'small-tx', type: 'expense', amount: 10, date: '2026-03-04', description: 'Snack' }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 50,
      today,
      horizonDays: 10,
    });

    // Day 0 (Mar 1): 120
    // Day 1 (Mar 2): 120 - 50 = 70
    // Day 2 (Mar 3): 70 - 50 = 20
    // Day 3 (Mar 4): 20 - 50 - 10 = -40 (virtual_daily 50 > Snack 10)
    const zeroEvent = res.events.find((e) => e.kind === 'zero_crossing');
    expect(zeroEvent).toBeDefined();
    expect(zeroEvent?.dateKey).toBe('2026-03-04');
    expect(zeroEvent?.projectedBalance).toBe(-40);
    expect(zeroEvent?.primaryDriver).toEqual({
      kind: 'virtual_daily',
      sourceId: null,
      cardId: null,
      label: 'Daily allowance',
      amount: 50,
    });
  });

  it('applies deterministic tie-break (amount desc, label asc, id asc) and ignores income drivers', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 50, date: '2026-02-20' }),
      makeTx({ id: 'inc-day', type: 'income', amount: 100, date: '2026-03-03', description: 'AAA Huge Inflow' }),
      makeTx({ id: 'tx-z', type: 'expense', amount: 100, date: '2026-03-03', description: 'Beta Bill' }),
      makeTx({ id: 'tx-b', type: 'expense', amount: 100, date: '2026-03-03', description: 'Alpha Bill' }),
      makeTx({ id: 'tx-a', type: 'expense', amount: 100, date: '2026-03-03', description: 'Alpha Bill' }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 0,
      today,
      horizonDays: 5,
    });

    expect(res.events[0].primaryDriver).toEqual({
      kind: 'transaction',
      sourceId: 'tx-a',
      cardId: null,
      label: 'Alpha Bill',
      amount: 100,
    });
  });

  it('clamps horizonDays to [1, 365] and defaults NaN/Infinity to 90', () => {
    expect(
      analyzeForecastCashflowRisks({ transactions: [], today, horizonDays: 0 }).horizonDays,
    ).toBe(1);
    expect(
      analyzeForecastCashflowRisks({ transactions: [], today, horizonDays: -5 }).horizonDays,
    ).toBe(1);
    expect(
      analyzeForecastCashflowRisks({ transactions: [], today, horizonDays: 999 }).horizonDays,
    ).toBe(365);
    expect(
      analyzeForecastCashflowRisks({ transactions: [], today, horizonDays: Number.NaN }).horizonDays,
    ).toBe(90);
    expect(
      analyzeForecastCashflowRisks({
        transactions: [],
        today,
        horizonDays: Number.POSITIVE_INFINITY,
      }).horizonDays,
    ).toBe(90);
  });

  it('guards dailyAllowance and threshold edge cases (NaN, Infinity, negative)', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 1500, date: '2026-02-20' }),
    ];

    for (const badDaily of [Number.NaN, Number.POSITIVE_INFINITY, -25]) {
      const res = analyzeForecastCashflowRisks({
        transactions: txs,
        dailyAllowance: badDaily,
        today,
        warningThreshold: Number.NaN,
        criticalThreshold: Number.NEGATIVE_INFINITY,
      });
      expect(res.status).toBe('healthy');
      expect(res.lowestBalance).toBe(1500);
      expect(res.events).toEqual([]);
    }
  });

  it('excludes soft-deleted transactions and soft-deleted credit cards', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'card-active', name: 'Active', closingDay: 25, dueDay: 5 }),
      makeCard({
        id: 'card-del',
        name: 'Deleted Card',
        closingDay: 25,
        dueDay: 5,
        deletedAt: '2026-02-01T00:00:00.000Z',
      }),
    ];
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 2000, date: '2026-02-20' }),
      makeTx({
        id: 'deleted-exp',
        type: 'expense',
        amount: 5000,
        date: '2026-03-04',
        description: 'Ghost Rent',
        deletedAt: '2026-02-28T00:00:00.000Z',
      }),
      makeTx({
        id: 'cc-deleted-card',
        type: 'credit',
        cardId: 'card-del',
        amount: 1500,
        date: '2026-02-10',
        description: 'Old card purchase',
      }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      creditCards: cards,
      dailyAllowance: 0,
      today,
      horizonDays: 30,
    });

    // Deleted transaction is excluded; credit tx on deleted card has no active card cycle so stays on purchase date 2026-02-10 (opening = 2000 - 1500 = 500)
    expect(res.lowestBalance).toBe(500);
    expect(res.events).toEqual([]);
  });

  it('matches computeDailyLedger cent-for-cent and handles leap-year / month-end boundaries under TZ=America/Sao_Paulo', () => {
    const leapAnchor = toLocalNoonDate('2024-02-28');
    const cards: CreditCard[] = [
      makeCard({ id: 'c31', name: 'MonthEnd', closingDay: 20, dueDay: 31 }),
    ];
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 800.05, date: '2024-02-01' }),
      // Purchased Feb 15 <= closingDay 20 -> due Feb 29 (2024 leap year!)
      makeTx({
        id: 'cc-leap',
        type: 'credit',
        cardId: 'c31',
        amount: 350.10,
        date: '2024-02-15',
        description: 'Leap Charge',
      }),
      // Recurring monthly on Jan 31 -> Feb 29 -> Mar 31
      makeTx({
        id: 'rec-end',
        type: 'expense',
        amount: 100,
        date: '2024-01-31',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Month-end Bill',
      }),
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      creditCards: cards,
      dailyAllowance: 10.25,
      today: leapAnchor,
      horizonDays: 10,
    });

    const ledger = computeDailyLedger({
      transactions: txs,
      creditCards: cards,
      startDate: leapAnchor,
      endDate: addDays(leapAnchor, 9),
      dailyAllowance: 10.25,
      today: leapAnchor,
    });

    const minLedgerBalance = Math.min(...ledger.days.map((d) => d.balance));
    expect(res.todayKey).toBe('2024-02-28');
    expect(res.lowestBalance).toBe(minLedgerBalance);
    expect(res.lowestBalanceDateKey).toBe('2024-03-08');
    // Opening on Feb 28: 800.05 - 100 (Jan 31 occ) = 700.05
    // Feb 29: 700.05 - 10.25 (virtual) - 350.10 (card) - 100 (Feb 29 occ) = 239.70
    const feb29Day = ledger.days.find((d) => d.dateKey === '2024-02-29');
    expect(feb29Day?.balance).toBe(239.7);
  });
});
