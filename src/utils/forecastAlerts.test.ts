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

  it('normalizes inverted custom thresholds (warningThreshold < criticalThreshold) fail-safe toward critical and handles day-0 critical_crossing', () => {
    // Inverted negative thresholds: warning = -1000, critical = -200 -> warning raised to -200
    const negInverted = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-02-20' }),
        makeTx({ id: 'drop', type: 'expense', amount: 400, date: '2026-03-03', description: 'Shock' }), // -300
      ],
      dailyAllowance: 0,
      today,
      warningThreshold: -1000,
      criticalThreshold: -200,
    });
    expect(negInverted.status).toBe('critical');
    expect(negInverted.events).toHaveLength(1);
    expect(negInverted.events[0]).toMatchObject({
      kind: 'critical_crossing',
      dateKey: '2026-03-03',
      daysUntil: 2,
      projectedBalance: -300,
    });

    // Inverted positive thresholds crossed on day 0: warning = 200, critical = 500
    const day0Critical = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 600, date: '2026-02-20' }),
        makeTx({ id: 'drop', type: 'expense', amount: 250, date: '2026-03-01', description: 'Deposit' }), // 350
      ],
      dailyAllowance: 0,
      today,
      warningThreshold: 200,
      criticalThreshold: 500,
    });
    expect(day0Critical.status).toBe('critical');
    expect(day0Critical.events).toHaveLength(1);
    expect(day0Critical.events[0]).toMatchObject({
      kind: 'critical_crossing',
      dateKey: '2026-03-01',
      daysUntil: 0,
      projectedBalance: 350,
    });
  });

  it('orders already_negative before a subsequent critical_crossing', () => {
    const res = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'expense', amount: 100, date: '2026-02-20' }), // -100 on day 0
        makeTx({ id: 'deep', type: 'expense', amount: 500, date: '2026-03-04', description: 'Tax' }), // -600 on day 3
      ],
      dailyAllowance: 0,
      today,
      horizonDays: 10,
    });

    expect(res.status).toBe('critical');
    expect(res.events.map((e) => ({ kind: e.kind, daysUntil: e.daysUntil, balance: e.projectedBalance }))).toEqual([
      { kind: 'already_negative', daysUntil: 0, balance: -100 },
      { kind: 'critical_crossing', daysUntil: 3, balance: -600 },
    ]);
  });

  it('resets recoveryDateKey on subsequent dips so only sustained recovery is reported', () => {
    // Bounces to +50 on Mar 6, then drops to -200 on Mar 7 and stays negative
    const neverSustained = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'expense', amount: 100, date: '2026-02-20' }), // -100
        makeTx({ id: 'bounce', type: 'income', amount: 150, date: '2026-03-06' }), // +50
        makeTx({ id: 'dip2', type: 'expense', amount: 250, date: '2026-03-07', description: 'Second Dip' }), // -200
      ],
      dailyAllowance: 0,
      today,
      horizonDays: 30,
    });
    expect(neverSustained.lowestBalance).toBe(-200);
    expect(neverSustained.lowestBalanceDateKey).toBe('2026-03-07');
    expect(neverSustained.recoveryDateKey).toBeNull();

    // Bounces Mar 6, dips Mar 7, then recovers permanently on Mar 15
    const sustained = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'expense', amount: 100, date: '2026-02-20' }), // -100
        makeTx({ id: 'bounce', type: 'income', amount: 150, date: '2026-03-06' }), // +50
        makeTx({ id: 'dip2', type: 'expense', amount: 250, date: '2026-03-07' }), // -200
        makeTx({ id: 'salary', type: 'income', amount: 500, date: '2026-03-15' }), // +300
      ],
      dailyAllowance: 0,
      today,
      horizonDays: 30,
    });
    expect(sustained.lowestBalanceDateKey).toBe('2026-03-07');
    expect(sustained.recoveryDateKey).toBe('2026-03-15');
  });

  it('preserves zero_crossing and critical_crossing events when capped after 4+ warning oscillations', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'open', type: 'income', amount: 1100, date: '2026-02-20' }),
      makeTx({ id: 'w1', type: 'expense', amount: 200, date: '2026-03-02' }), // 900 warn
      makeTx({ id: 'r1', type: 'income', amount: 200, date: '2026-03-03' }), // 1100
      makeTx({ id: 'w2', type: 'expense', amount: 200, date: '2026-03-04' }), // 900 warn
      makeTx({ id: 'r2', type: 'income', amount: 200, date: '2026-03-05' }), // 1100
      makeTx({ id: 'w3', type: 'expense', amount: 200, date: '2026-03-06' }), // 900 warn
      makeTx({ id: 'r3', type: 'income', amount: 200, date: '2026-03-07' }), // 1100
      makeTx({ id: 'w4', type: 'expense', amount: 200, date: '2026-03-08' }), // 900 warn
      makeTx({ id: 'r4', type: 'income', amount: 200, date: '2026-03-09' }), // 1100
      makeTx({ id: 'z1', type: 'expense', amount: 1200, date: '2026-03-15', description: 'Rent' }), // -100 zero
      makeTx({ id: 'c1', type: 'expense', amount: 600, date: '2026-03-20', description: 'Repair' }), // -700 critical
    ];

    const res = analyzeForecastCashflowRisks({
      transactions: txs,
      dailyAllowance: 0,
      today,
      horizonDays: 30,
    });

    expect(res.events).toHaveLength(4);
    expect(res.events.map((e) => e.kind)).toEqual([
      'warning_crossing',
      'warning_crossing',
      'zero_crossing',
      'critical_crossing',
    ]);
    expect(res.events[2].dateKey).toBe('2026-03-15');
    expect(res.events[3].dateKey).toBe('2026-03-20');
  });

  it('does not merge credit charges for missing/deleted cards and handles prototype cardIds safely', () => {
    const missingCardRes = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-02-20' }),
        makeTx({
          id: 'c1',
          type: 'credit',
          cardId: 'missing-card',
          amount: 120,
          date: '2026-03-03',
          description: 'Old Store A',
        }),
        makeTx({
          id: 'c2',
          type: 'credit',
          cardId: 'missing-card',
          amount: 90,
          date: '2026-03-03',
          description: 'Old Store B',
        }),
        makeTx({
          id: 'exp-big',
          type: 'expense',
          amount: 150,
          date: '2026-03-03',
          description: 'Utilities',
        }),
      ],
      creditCards: [],
      dailyAllowance: 0,
      today,
      horizonDays: 10,
    });
    // Missing card charges remain ungrouped (120 and 90), so Utilities (150) wins instead of fake 210 card_due
    expect(missingCardRes.events[0].primaryDriver).toEqual({
      kind: 'transaction',
      sourceId: 'exp-big',
      cardId: null,
      label: 'Utilities',
      amount: 150,
    });

    const protoCards: CreditCard[] = [
      makeCard({ id: '__proto__', name: 'ProtoCard', closingDay: 25, dueDay: 5 }),
      makeCard({ id: 'constructor', name: 'CtorCard', closingDay: 25, dueDay: 5 }),
    ];
    const protoRes = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-02-20' }),
        makeTx({
          id: 'p1',
          type: 'credit',
          cardId: '__proto__',
          amount: 200,
          date: '2026-02-10',
          description: 'P1',
        }),
        makeTx({
          id: 'p2',
          type: 'credit',
          cardId: '__proto__',
          amount: 150,
          date: '2026-02-12',
          description: 'P2',
        }),
        makeTx({
          id: 'k1',
          type: 'credit',
          cardId: 'constructor',
          amount: 100,
          date: '2026-02-12',
          description: 'K1',
        }),
      ],
      creditCards: protoCards,
      dailyAllowance: 0,
      today,
      horizonDays: 10,
    });

    expect(protoRes.events[0].primaryDriver).toEqual({
      kind: 'card_due',
      sourceId: null,
      cardId: '__proto__',
      label: 'ProtoCard',
      amount: 350,
    });
    expect(({} as Record<string, unknown>).ProtoCard).toBeUndefined();
  });

  it('never applies virtual_daily on today and suppresses it on future days with a real daily tx', () => {
    const res = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 100, date: '2026-02-20' }),
        // Real daily tx of 110 on Mar 2 suppresses virtual_daily (50) and drives zero_crossing
        makeTx({
          id: 'real-daily',
          type: 'daily',
          amount: 110,
          date: '2026-03-02',
          description: 'Market',
        }),
      ],
      dailyAllowance: 50,
      today,
      horizonDays: 3,
    });

    // Day 0 (Mar 1): 100 (no virtual daily deducted)
    // Day 1 (Mar 2): 100 - 110 = -10 (real daily tx, NOT virtual daily)
    // Day 2 (Mar 3): -10 - 50 = -60 (virtual daily)
    expect(res.events[0]).toMatchObject({
      kind: 'zero_crossing',
      dateKey: '2026-03-02',
      projectedBalance: -10,
      primaryDriver: {
        kind: 'transaction',
        sourceId: 'real-daily',
        cardId: null,
        label: 'Market',
        amount: 110,
      },
    });
    expect(res.lowestBalance).toBe(-60);
    expect(res.lowestBalanceDateKey).toBe('2026-03-03');
    expect(res.lowestDayDriver?.kind).toBe('virtual_daily');
  });

  it('handles NaN, Infinity, 1e16, 1e308 overflow, and invalid today safely without NaN poisoning', () => {
    const huge1e16 = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'big16', type: 'expense', amount: 1e16, date: '2026-03-02', description: 'Huge16' }),
      ],
      dailyAllowance: 0,
      today,
      horizonDays: 5,
    });
    expect(huge1e16.status).toBe('critical');
    expect(Number.isFinite(huge1e16.lowestBalance)).toBe(true);
    expect(huge1e16.lowestBalance).toBe(-Number.MAX_SAFE_INTEGER / 100);
    expect(huge1e16.events[0]?.primaryDriver?.label).toBe('Huge16');

    const huge1e308 = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'big308', type: 'expense', amount: 1e308, date: '2026-03-02', description: 'Huge308' }),
      ],
      dailyAllowance: 0,
      today,
      horizonDays: 5,
    });
    expect(huge1e308.status).toBe('critical');
    expect(Number.isFinite(huge1e308.lowestBalance)).toBe(true);
    expect(huge1e308.lowestBalance).toBe(-Number.MAX_SAFE_INTEGER / 100);
    expect(huge1e308.events[0]?.primaryDriver?.label).toBe('Huge308');

    // Paired +1e308 income and -1e308 expense must not produce Infinity - Infinity = NaN
    const canceling = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'inc308', type: 'income', amount: 1e308, date: '2026-03-02' }),
        makeTx({ id: 'exp308', type: 'expense', amount: 1e308, date: '2026-03-02' }),
        makeTx({ id: 'bad-nan', type: 'expense', amount: Number.NaN, date: '2026-03-03' }),
        makeTx({ id: 'bad-inf', type: 'expense', amount: Number.POSITIVE_INFINITY, date: '2026-03-03' }),
      ],
      dailyAllowance: 0,
      today,
      horizonDays: 5,
    });
    expect(Number.isFinite(canceling.lowestBalance)).toBe(true);
    expect(canceling.lowestBalance).toBe(0);

    const invalidToday = analyzeForecastCashflowRisks({
      transactions: [makeTx({ id: 't1', type: 'expense', amount: 500, date: '2026-03-01' })],
      today: '2026-02-30',
    });
    expect(invalidToday.status).toBe('healthy');
    expect(invalidToday.events).toEqual([]);
    expect(invalidToday.todayKey).toBe('');
  });

  it('handles non-leap month-end, year-end rollover, and ISO UTC midnight string without TZ shift under TZ=America/Sao_Paulo', () => {
    const res = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 500, date: '2024-12-01' }),
        makeTx({
          id: 'rec-year',
          type: 'expense',
          amount: 100,
          date: '2025-01-31',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          description: 'End-of-month Rent',
        }),
      ],
      dailyAllowance: 0,
      // Leading date key must remain 2024-12-31 even in America/Sao_Paulo (UTC-3)
      today: '2024-12-31T00:00:00.000Z',
      horizonDays: 90,
    });

    expect(res.todayKey).toBe('2024-12-31');
    expect(res.horizonEndKey).toBe('2025-03-30');
    // Occurrences inside [2024-12-31, 2025-03-30]: Jan 31 (400), Feb 28 (300) — non-leap 2025!
    const ledger = computeDailyLedger({
      transactions: [
        makeTx({ id: 'open', type: 'income', amount: 500, date: '2024-12-01' }),
        makeTx({
          id: 'rec-year',
          type: 'expense',
          amount: 100,
          date: '2025-01-31',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          description: 'End-of-month Rent',
        }),
      ],
      startDate: toLocalNoonDate('2024-12-31'),
      endDate: addDays(toLocalNoonDate('2024-12-31'), 89),
      dailyAllowance: 0,
      today: toLocalNoonDate('2024-12-31'),
    });
    expect(res.lowestBalance).toBe(300);
    expect(res.lowestBalanceDateKey).toBe('2025-02-28');
    expect(res.lowestBalance).toBe(Math.min(...ledger.days.map((d) => d.balance)));
  });

  it('handles floating-point exact zero cancellation (0.1 + 0.2 - 0.3)', () => {
    const res = analyzeForecastCashflowRisks({
      transactions: [
        makeTx({ id: 'i1', type: 'income', amount: 0.1, date: '2026-02-20' }),
        makeTx({ id: 'i2', type: 'income', amount: 0.2, date: '2026-02-21' }),
        makeTx({ id: 'e1', type: 'expense', amount: 0.3, date: '2026-03-02', description: 'Exact Float' }),
      ],
      dailyAllowance: 0,
      today,
      horizonDays: 5,
    });
    expect(res.lowestBalance).toBe(0);
    expect(Object.is(res.lowestBalance, -0)).toBe(false);
    expect(res.status).toBe('warning');
    expect(res.events.some((e) => e.kind === 'zero_crossing')).toBe(false);
  });
});
