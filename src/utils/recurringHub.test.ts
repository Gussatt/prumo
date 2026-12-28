import { describe, it, expect } from 'vitest';
import { computeMonthlyEquivalentCents, computeRecurringHub } from './recurringHub';
import { translations } from '../context/translations';
import { WebStorageSQLFallback } from '../db/webStorageFallback';
import type { CreditCard, Tag, Transaction } from '../db/db';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 100,
  type: 'expense',
  date: '2026-01-15T12:00:00.000Z',
  tagId: '',
  isRecurring: true,
  recurringFrequency: 'monthly',
  recurringIndefinite: true,
  description: 'Test Bill',
  ...overrides,
});

const makeTag = (overrides: Partial<Tag>): Tag => ({
  id: 'tag-1',
  name: 'Utilities',
  color: '#F59E0B',
  calcSaldos: true,
  calcPerformance: true,
  calcEconomizado: true,
  calcCustoVida: true,
  calcDiarioMedio: true,
  ...overrides,
});

const makeCard = (overrides: Partial<CreditCard>): CreditCard => ({
  id: 'card-1',
  name: 'Main Card',
  closingDay: 5,
  dueDay: 12,
  color: '#9333EA',
  ...overrides,
});

describe('computeMonthlyEquivalentCents', () => {
  it('computes exact integer-cent normalizations for all 4 frequencies', () => {
    // Monthly: c
    expect(computeMonthlyEquivalentCents(12345, 'monthly')).toBe(12345);
    // Weekly: Math.round((c * 52) / 12)
    expect(computeMonthlyEquivalentCents(10000, 'weekly')).toBe(Math.round((10000 * 52) / 12)); // 43333
    expect(computeMonthlyEquivalentCents(2599, 'weekly')).toBe(Math.round((2599 * 52) / 12)); // 11262
    // Yearly: Math.round(c / 12)
    expect(computeMonthlyEquivalentCents(120000, 'yearly')).toBe(10000);
    expect(computeMonthlyEquivalentCents(10000, 'yearly')).toBe(Math.round(10000 / 12)); // 833
    // Daily: Math.round((c * 365) / 12)
    expect(computeMonthlyEquivalentCents(1000, 'daily')).toBe(Math.round((1000 * 365) / 12)); // 30417
    expect(computeMonthlyEquivalentCents(333, 'daily')).toBe(Math.round((333 * 365) / 12)); // 10129
  });

  it('returns 0 for non-positive or unsafe integer cents', () => {
    expect(computeMonthlyEquivalentCents(0, 'monthly')).toBe(0);
    expect(computeMonthlyEquivalentCents(-100, 'monthly')).toBe(0);
    expect(computeMonthlyEquivalentCents(12.5, 'monthly')).toBe(0);
    expect(computeMonthlyEquivalentCents(Number.MAX_SAFE_INTEGER + 1, 'monthly')).toBe(0);
  });

  it('keeps quotient/remainder precision and clamps safely at Number.MAX_SAFE_INTEGER', () => {
    // 2e14 * 52 exceeds MAX_SAFE_INTEGER, yet (2e14 * 52) / 12 is still a safe integer
    const twoHundredTrillionCents = 2e14;
    const expectedWeekly =
      Math.floor(twoHundredTrillionCents / 12) * 52 +
      Math.round(((twoHundredTrillionCents % 12) * 52) / 12);
    expect(computeMonthlyEquivalentCents(twoHundredTrillionCents, 'weekly')).toBe(expectedWeekly);
    expect(Number.isSafeInteger(computeMonthlyEquivalentCents(twoHundredTrillionCents, 'weekly'))).toBe(true);

    // 5e15 cents (5e13) exceeds MAX_SAFE_INTEGER when scaled by 52/12 or 365/12
    expect(computeMonthlyEquivalentCents(5e15, 'weekly')).toBe(Number.MAX_SAFE_INTEGER);
    expect(computeMonthlyEquivalentCents(5e15, 'daily')).toBe(Number.MAX_SAFE_INTEGER);
    expect(computeMonthlyEquivalentCents(Number.MAX_SAFE_INTEGER, 'weekly')).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(computeMonthlyEquivalentCents(Number.MAX_SAFE_INTEGER, 'daily')).toBe(
      Number.MAX_SAFE_INTEGER,
    );
    expect(computeMonthlyEquivalentCents(Number.MAX_SAFE_INTEGER, 'yearly')).toBe(
      Math.round(Number.MAX_SAFE_INTEGER / 12),
    );
  });
});

describe('computeRecurringHub', () => {
  it('groups transactions into income, outflows (expense | daily | credit), and savings', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'inc-1', type: 'income', amount: 5000, description: 'Salary', date: '2026-03-05' }),
      makeTx({ id: 'exp-1', type: 'expense', amount: 1500, description: 'Rent', date: '2026-03-10' }),
      makeTx({ id: 'day-1', type: 'daily', amount: 20, description: 'Coffee', recurringFrequency: 'daily', date: '2026-03-01' }),
      makeTx({ id: 'crd-1', type: 'credit', amount: 55.9, description: 'Streaming', date: '2026-03-08' }),
      makeTx({ id: 'sav-1', type: 'savings', amount: 800, description: 'Emergency Fund', date: '2026-03-06' }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });

    expect(res.income.map((i) => i.id)).toEqual(['inc-1']);
    expect(res.outflows.map((i) => i.id)).toEqual(['day-1', 'crd-1', 'exp-1']);
    expect(res.savings.map((i) => i.id)).toEqual(['sav-1']);
    expect(res.activeCount).toBe(5);
  });

  it('excludes non-recurring, missing frequency, soft-deleted, virtual-, __occ_, empty id, and invalid amounts/dates', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'non-rec', isRecurring: false }),
      makeTx({ id: 'no-freq', isRecurring: true, recurringFrequency: undefined }),
      makeTx({ id: 'bad-freq', isRecurring: true, recurringFrequency: 'hourly' as unknown as Transaction['recurringFrequency'] }),
      makeTx({ id: 'deleted', deletedAt: '2026-02-01T00:00:00.000Z' }),
      makeTx({ id: 'virtual-1' }),
      makeTx({ id: 'rent__occ_2026-03-10' }),
      makeTx({ id: '' }),
      makeTx({ id: '   ' }),
      makeTx({ id: 'zero-amt', amount: 0 }),
      makeTx({ id: 'neg-amt', amount: -50 }),
      makeTx({ id: 'nan-amt', amount: Number.NaN }),
      makeTx({ id: 'inf-amt', amount: Number.POSITIVE_INFINITY }),
      makeTx({ id: 'huge-amt', amount: 1e16 }),
      makeTx({ id: 'bool-amt', amount: true as unknown as number }),
      makeTx({ id: 'bad-date', date: 'not-a-date' }),
      makeTx({ id: 'valid-one', amount: 42.5, date: '2026-03-05' }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.activeCount).toBe(1);
    expect(res.outflows.map((i) => i.id)).toEqual(['valid-one']);
  });

  it('handles SQLite 1/0 boolean representations for isRecurring and recurringIndefinite', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'sqlite-active-finite',
        isRecurring: 1 as unknown as boolean,
        recurringIndefinite: 0 as unknown as boolean,
        recurringCount: 4,
        date: '2026-01-10',
      }),
      makeTx({
        id: 'sqlite-active-indef',
        isRecurring: 1 as unknown as boolean,
        recurringIndefinite: 1 as unknown as boolean,
        date: '2026-01-12',
      }),
      makeTx({
        id: 'sqlite-inactive',
        isRecurring: 0 as unknown as boolean,
        date: '2026-01-15',
      }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.activeCount).toBe(2);
    const finiteItem = res.outflows.find((i) => i.id === 'sqlite-active-finite')!;
    const indefItem = res.outflows.find((i) => i.id === 'sqlite-active-indef')!;

    expect(finiteItem.isIndefinite).toBe(false);
    expect(finiteItem.remainingCount).toBe(2); // Jan 10 (0), Feb 10 (1), Mar 10 (2), Apr 10 (3) -> 4 - 2 = 2
    expect(finiteItem.nextDueDateKey).toBe('2026-03-10');

    expect(indefItem.isIndefinite).toBe(true);
    expect(indefItem.remainingCount).toBeNull();
    expect(indefItem.nextDueDateKey).toBe('2026-03-12');
  });

  it('calculates monthlyCommittedCents, monthlyIncomeCents, monthlySavingsCents, and netSurplusCents in exact integer cents', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'inc-y', type: 'income', amount: 12000, recurringFrequency: 'yearly', date: '2026-01-01' }), // 100000 cents/mo
      makeTx({ id: 'inc-w', type: 'income', amount: 500, recurringFrequency: 'weekly', date: '2026-03-01' }), // Math.round(50000*52/12) = 216667 cents/mo
      makeTx({ id: 'exp-m', type: 'expense', amount: 1500.33, recurringFrequency: 'monthly', date: '2026-03-05' }), // 150033 cents/mo
      makeTx({ id: 'exp-d', type: 'daily', amount: 10, recurringFrequency: 'daily', date: '2026-03-01' }), // Math.round(1000*365/12) = 30417 cents/mo
      makeTx({ id: 'crd-y', type: 'credit', amount: 119.9, recurringFrequency: 'yearly', date: '2026-04-01' }), // Math.round(11990/12) = 999 cents/mo
      makeTx({ id: 'sav-m', type: 'savings', amount: 400.5, recurringFrequency: 'monthly', date: '2026-03-15' }), // 40050 cents/mo
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });

    const expectedIncome = 100000 + Math.round((50000 * 52) / 12);
    const expectedCommitted = 150033 + Math.round((1000 * 365) / 12) + Math.round(11990 / 12);
    const expectedSavings = 40050;
    const expectedSurplus = expectedIncome - expectedCommitted - expectedSavings;

    expect(res.monthlyIncomeCents).toBe(expectedIncome);
    expect(res.monthlyCommittedCents).toBe(expectedCommitted);
    expect(res.monthlySavingsCents).toBe(expectedSavings);
    expect(res.netSurplusCents).toBe(expectedSurplus);
    expect(res.netSurplus).toBe(expectedSurplus / 100);
  });

  it('supports negative netSurplusCents when outflows + savings exceed income', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'inc', type: 'income', amount: 1000, date: '2026-03-01' }),
      makeTx({ id: 'exp', type: 'expense', amount: 1200, date: '2026-03-02' }),
      makeTx({ id: 'sav', type: 'savings', amount: 100, date: '2026-03-03' }),
    ];
    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.netSurplusCents).toBe(-30000);
    expect(res.netSurplus).toBe(-300);
  });

  it('handles future base dates properly without stepping backward', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'future-sub',
        amount: 49.9,
        date: '2026-05-20',
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 6,
      }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.outflows[0].nextDueDateKey).toBe('2026-05-20');
    expect(res.outflows[0].daysUntil).toBe(80);
    expect(res.outflows[0].remainingCount).toBe(6);
  });

  it('steps drift-free from Jan 31 -> Feb 28 -> Mar 31', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'jan31', date: '2026-01-31', recurringFrequency: 'monthly' }),
    ];

    const onJan31 = computeRecurringHub({ transactions: txs, today: '2026-01-31' });
    expect(onJan31.outflows[0].nextDueDateKey).toBe('2026-01-31');
    expect(onJan31.outflows[0].daysUntil).toBe(0);

    const inFeb = computeRecurringHub({ transactions: txs, today: '2026-02-01' });
    expect(inFeb.outflows[0].nextDueDateKey).toBe('2026-02-28');

    const onFeb28 = computeRecurringHub({ transactions: txs, today: '2026-02-28' });
    expect(onFeb28.outflows[0].nextDueDateKey).toBe('2026-02-28');
    expect(onFeb28.outflows[0].daysUntil).toBe(0);

    const inMar = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(inMar.outflows[0].nextDueDateKey).toBe('2026-03-31');
    expect(inMar.outflows[0].daysUntil).toBe(30);
  });

  it('handles leap-year Feb 29 yearly recurrence drift-free across non-leap and leap years', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'leap', date: '2024-02-29', recurringFrequency: 'yearly' }),
    ];

    const in2025 = computeRecurringHub({ transactions: txs, today: '2025-01-15' });
    expect(in2025.outflows[0].nextDueDateKey).toBe('2025-02-28');

    const in2026 = computeRecurringHub({ transactions: txs, today: '2026-02-28' });
    expect(in2026.outflows[0].nextDueDateKey).toBe('2026-02-28');
    expect(in2026.outflows[0].daysUntil).toBe(0);

    const in2027 = computeRecurringHub({ transactions: txs, today: '2027-03-01' });
    expect(in2027.outflows[0].nextDueDateKey).toBe('2028-02-29');
  });

  it('tracks remainingCount and excludes expired finite rules while incrementing expiredCount', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'finite-active',
        amount: 200,
        date: '2026-01-10',
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 3, // Jan 10, Feb 10, Mar 10
      }),
      makeTx({
        id: 'finite-expired-just',
        amount: 100,
        date: '2026-01-10',
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 2, // Jan 10, Feb 10
      }),
      makeTx({
        id: 'finite-expired-old',
        amount: 150,
        date: '2025-01-05',
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 3, // Jan/Feb/Mar 2025
      }),
    ];

    const onMar10 = computeRecurringHub({ transactions: txs, today: '2026-03-10' });
    expect(onMar10.activeCount).toBe(1);
    expect(onMar10.expiredCount).toBe(2);
    expect(onMar10.outflows[0].id).toBe('finite-active');
    expect(onMar10.outflows[0].remainingCount).toBe(1);
    expect(onMar10.outflows[0].daysUntil).toBe(0);
    expect(onMar10.monthlyCommittedCents).toBe(20000);

    const onMar11 = computeRecurringHub({ transactions: txs, today: '2026-03-11' });
    expect(onMar11.activeCount).toBe(0);
    expect(onMar11.expiredCount).toBe(3);
    expect(onMar11.monthlyCommittedCents).toBe(0);
  });

  it('resolves active tags and cards and forces soft-deleted tags/cards to null', () => {
    const tags: Tag[] = [
      makeTag({ id: 'tag-live', name: 'Housing', color: '#16A34A' }),
      makeTag({ id: 'tag-dead', name: 'Old Tag', color: '#DC2626', deletedAt: '2026-02-01T00:00:00.000Z' }),
    ];
    const cards: CreditCard[] = [
      makeCard({ id: 'card-live', name: 'Nubank', color: '#820AD1' }),
      makeCard({ id: 'card-dead', name: 'Cancelled', color: '#000000', deletedAt: '2026-02-01T00:00:00.000Z' }),
    ];
    const txs: Transaction[] = [
      makeTx({ id: 'tx-live', tagId: 'tag-live', cardId: 'card-live', date: '2026-03-05' }),
      makeTx({ id: 'tx-dead-refs', tagId: 'tag-dead', cardId: 'card-dead', date: '2026-03-06' }),
    ];

    const res = computeRecurringHub({
      transactions: txs,
      tags,
      creditCards: cards,
      today: '2026-03-01',
    });

    const live = res.outflows.find((i) => i.id === 'tx-live')!;
    const deadRefs = res.outflows.find((i) => i.id === 'tx-dead-refs')!;

    expect(live.tag).toEqual({ id: 'tag-live', name: 'Housing', color: '#16A34A' });
    expect(live.card).toEqual({ id: 'card-live', name: 'Nubank', color: '#820AD1' });

    expect(deadRefs.tag).toBeNull();
    expect(deadRefs.tagId).toBeNull();
    expect(deadRefs.card).toBeNull();
    expect(deadRefs.cardId).toBeNull();
  });

  it('sorts each group by nextDueDateKey ASC, monthlyEquivalentCents DESC, description, id', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'b', description: 'Alpha', amount: 100, date: '2026-03-10' }),
      makeTx({ id: 'a', description: 'Alpha', amount: 100, date: '2026-03-10' }),
      makeTx({ id: 'c', description: 'Beta', amount: 100, date: '2026-03-10' }),
      makeTx({ id: 'big', description: 'Rent', amount: 1000, date: '2026-03-10' }),
      makeTx({ id: 'early', description: 'Zebra', amount: 50, date: '2026-03-05' }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.outflows.map((i) => i.id)).toEqual(['early', 'big', 'a', 'b', 'c']);
  });

  it('preserves calendar dates across UTC midnight and -03:00 offset timestamps', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'utc-midnight',
        date: '2026-03-01T00:00:00.000Z',
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'brt-late',
        date: '2026-03-01T23:30:00-03:00',
        recurringFrequency: 'monthly',
      }),
    ];

    const resUtc = computeRecurringHub({
      transactions: txs,
      today: '2026-03-01T00:00:00.000Z',
    });
    expect(resUtc.todayKey).toBe('2026-03-01');
    expect(resUtc.outflows.map((i) => i.nextDueDateKey)).toEqual(['2026-03-01', '2026-03-01']);
    expect(resUtc.outflows.map((i) => i.daysUntil)).toEqual([0, 0]);

    const resBrt = computeRecurringHub({
      transactions: txs,
      today: '2026-03-02T23:30:00-03:00',
    });
    expect(resBrt.todayKey).toBe('2026-03-02');
    expect(resBrt.outflows.map((i) => i.nextDueDateKey)).toEqual(['2026-04-01', '2026-04-01']);

    const lateUtcTx = [
      makeTx({
        id: 'utc-end-of-day',
        date: '2026-03-01T23:59:59.999Z',
        recurringFrequency: 'monthly',
      }),
    ];
    const resEndUtc = computeRecurringHub({
      transactions: lateUtcTx,
      today: '2026-03-01T23:59:59.999Z',
    });
    expect(resEndUtc.todayKey).toBe('2026-03-01');
    expect(resEndUtc.outflows[0].nextDueDateKey).toBe('2026-03-01');
    expect(resEndUtc.outflows[0].daysUntil).toBe(0);
  });

  it('clamps cumulative totals safely via safeAddCents across 5e13 + 5e13 without losing safe-int integrity', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'out-1', type: 'expense', amount: 5e13, date: '2026-03-05' }),
      makeTx({ id: 'out-2', type: 'credit', amount: 5e13, date: '2026-03-06' }),
      makeTx({ id: 'inc-1', type: 'income', amount: 5e13, date: '2026-03-01' }),
      makeTx({ id: 'inc-2', type: 'income', amount: 5e13, date: '2026-03-02' }),
      makeTx({ id: 'sav-1', type: 'savings', amount: 5e13, date: '2026-03-03' }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.monthlyCommittedCents).toBe(Number.MAX_SAFE_INTEGER);
    expect(res.monthlyIncomeCents).toBe(Number.MAX_SAFE_INTEGER);
    expect(res.monthlySavingsCents).toBe(5e15);
    expect(Number.isSafeInteger(res.monthlyCommittedCents)).toBe(true);
    expect(Number.isSafeInteger(res.monthlyIncomeCents)).toBe(true);
    expect(Number.isSafeInteger(res.netSurplusCents)).toBe(true);
    expect(res.netSurplusCents).toBe(0);

    const deficitRes = computeRecurringHub({
      transactions: [
        makeTx({ id: 'd-out', type: 'expense', amount: 5e13, date: '2026-03-05' }),
        makeTx({ id: 'd-sav', type: 'savings', amount: 5e13, date: '2026-03-06' }),
      ],
      today: '2026-03-01',
    });
    expect(deficitRes.netSurplusCents).toBe(-Number.MAX_SAFE_INTEGER);
    expect(Number.isSafeInteger(deficitRes.netSurplusCents)).toBe(true);
  });

  it('rejects 1e308, -Infinity, sub-cent amounts, whitespace synthetic IDs, and malformed isRecurring flags', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'huge-308', amount: 1e308 }),
      makeTx({ id: 'neg-inf', amount: Number.NEGATIVE_INFINITY }),
      makeTx({ id: 'sub-cent', amount: 0.004 }),
      makeTx({ id: 'blank-str-amt', amount: '   ' as unknown as number }),
      makeTx({ id: 'empty-str-amt', amount: '' as unknown as number }),
      makeTx({ id: 'null-amt', amount: null as unknown as number }),
      makeTx({ id: 'undef-amt', amount: undefined as unknown as number }),
      makeTx({ id: '  virtual-leading-space', amount: 50 }),
      makeTx({ id: '  rent__occ_2026-03-01', amount: 50 }),
      makeTx({ id: 'str-zero-rec', isRecurring: '0' as unknown as boolean }),
      makeTx({ id: 'str-false-rec', isRecurring: 'false' as unknown as boolean }),
      makeTx({ id: 'null-rec', isRecurring: null as unknown as boolean }),
      makeTx({ id: 'undef-rec', isRecurring: undefined as unknown as boolean }),
      makeTx({ id: 'valid-str-amt', amount: '123.45' as unknown as number, date: '2026-03-05' }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.activeCount).toBe(1);
    expect(res.outflows[0].id).toBe('valid-str-amt');
    expect(res.outflows[0].amountCents).toBe(12345);
  });

  it('treats null and undefined recurringIndefinite as indefinite to match recurrence.ts', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'legacy-null',
        date: '2025-01-10',
        recurringFrequency: 'monthly',
        recurringIndefinite: null as unknown as boolean,
        recurringCount: 2,
      }),
      makeTx({
        id: 'legacy-undef',
        date: '2025-01-15',
        recurringFrequency: 'monthly',
        recurringIndefinite: undefined,
        recurringCount: 1,
      }),
      makeTx({
        id: 'finite-bad-count',
        date: '2026-03-01',
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: Number.POSITIVE_INFINITY,
      }),
      makeTx({
        id: 'finite-decimal-count',
        date: '2026-02-01',
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 2.9, // floored to 2 -> Feb 1, Mar 1
      }),
    ];

    const res = computeRecurringHub({ transactions: txs, today: '2026-03-01' });
    expect(res.expiredCount).toBe(0);
    expect(res.activeCount).toBe(4);

    const legacyNull = res.outflows.find((i) => i.id === 'legacy-null')!;
    const legacyUndef = res.outflows.find((i) => i.id === 'legacy-undef')!;
    const badCount = res.outflows.find((i) => i.id === 'finite-bad-count')!;
    const decCount = res.outflows.find((i) => i.id === 'finite-decimal-count')!;

    expect(legacyNull.isIndefinite).toBe(true);
    expect(legacyNull.remainingCount).toBeNull();
    expect(legacyNull.nextDueDateKey).toBe('2026-03-10');

    expect(legacyUndef.isIndefinite).toBe(true);
    expect(legacyUndef.remainingCount).toBeNull();
    expect(legacyUndef.nextDueDateKey).toBe('2026-03-15');

    expect(badCount.isIndefinite).toBe(false);
    expect(badCount.recurringCount).toBe(1);
    expect(badCount.remainingCount).toBe(1);

    expect(decCount.isIndefinite).toBe(false);
    expect(decCount.recurringCount).toBe(2);
    expect(decCount.remainingCount).toBe(1);
  });

  it('normalizes whitespace-only card and tag colors, handles 10-year-old daily rules, and falls back on invalid today', () => {
    const res = computeRecurringHub({
      transactions: [
        makeTx({
          id: 'old-daily',
          date: '2014-01-01',
          recurringFrequency: 'daily',
          tagId: 'tag-blank',
          cardId: 'card-blank',
        }),
      ],
      tags: [makeTag({ id: 'tag-blank', name: 'Misc', color: '   ' })],
      creditCards: [makeCard({ id: 'card-blank', name: 'Card', color: '   ' })],
      today: '2026-03-01',
    });

    expect(res.activeCount).toBe(1);
    expect(res.outflows[0].nextDueDateKey).toBe('2026-03-01');
    expect(res.outflows[0].tag?.color).toBe('');
    expect(res.outflows[0].card?.color).toBeNull();

    const invalidTodayRes = computeRecurringHub({
      transactions: [],
      today: 'not-a-valid-date',
    });
    expect(invalidTodayRes.todayKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('recurring bills Stop/Undo SQL contract (WebStorageSQLFallback)', () => {
  const READ_RECURRING_META_SQL =
    'SELECT recurring_frequency, recurring_indefinite AS raw_indefinite, recurring_count AS raw_count FROM transactions WHERE id = ? AND deleted_at IS NULL';
  const STOP_RECURRING_SQL =
    'UPDATE transactions SET is_recurring = 0, updated_at = ? WHERE id = ? AND deleted_at IS NULL';
  const UNDO_STOP_RECURRING_SQL =
    'UPDATE transactions SET is_recurring = 1, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL';

  it('preserves legacy NULL recurring_indefinite, metadata, and soft-delete guards across Stop and Undo', () => {
    const store = new WebStorageSQLFallback();
    const insertSql =
      'INSERT INTO transactions (id, amount, type, date, description, tag_id, card_id, is_recurring, recurring_frequency, recurring_indefinite, recurring_count, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

    store.exec(insertSql, ['tx-null', 100, 'expense', '2026-01-10', 'Legacy', 'tag-1', 'card-1', 1, 'monthly', null, 5, '2026-01-01T00:00:00.000Z', null]);
    store.exec(insertSql, ['tx-finite', 50, 'expense', '2026-01-12', 'Finite', '', null, 1, 'yearly', 0, 4, '2026-01-01T00:00:00.000Z', null]);
    store.exec(insertSql, ['tx-indef', 75, 'income', '2026-01-15', 'Salary', '', null, 1, 'monthly', 1, null, '2026-01-01T00:00:00.000Z', null]);
    store.exec(insertSql, ['tx-deleted', 80, 'expense', '2026-01-20', 'Deleted', '', null, 1, 'monthly', 1, null, '2026-01-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z']);

    // Soft-deleted row must not match meta read, stop, or undo
    expect(store.query(READ_RECURRING_META_SQL, ['tx-deleted'])).toEqual([]);
    store.exec(STOP_RECURRING_SQL, ['2026-03-01T12:00:00.000Z', 'tx-deleted']);
    store.exec(UNDO_STOP_RECURRING_SQL, ['yearly', 0, 2, '2026-03-01T12:00:04.000Z', 'tx-deleted']);
    expect(
      store.query(
        'SELECT is_recurring, recurring_frequency, recurring_indefinite, recurring_count, deleted_at FROM transactions WHERE id = ?',
        ['tx-deleted'],
      ),
    ).toEqual([
      {
        is_recurring: 1,
        recurring_frequency: 'monthly',
        recurring_indefinite: 1,
        recurring_count: null,
        deleted_at: '2026-02-01T00:00:00.000Z',
      },
    ]);

    for (const expected of [
      { id: 'tx-null', freq: 'monthly', indef: null, count: 5 },
      { id: 'tx-finite', freq: 'yearly', indef: 0, count: 4 },
      { id: 'tx-indef', freq: 'monthly', indef: 1, count: null },
    ]) {
      const [meta] = store.query(READ_RECURRING_META_SQL, [expected.id]);
      expect(meta).toEqual({
        recurring_frequency: expected.freq,
        raw_indefinite: expected.indef,
        raw_count: expected.count,
      });

      store.exec(STOP_RECURRING_SQL, ['2026-03-01T12:00:00.000Z', expected.id]);
      const [stopped] = store.query(
        'SELECT is_recurring, recurring_frequency, recurring_indefinite, recurring_count, updated_at FROM transactions WHERE id = ?',
        [expected.id],
      );
      expect(stopped.is_recurring).toBe(0);
      expect(stopped.recurring_frequency).toBe(expected.freq);
      expect(stopped.recurring_indefinite).toBe(expected.indef);
      expect(stopped.recurring_count).toBe(expected.count);

      const normalizedIndef =
        meta.raw_indefinite === null || meta.raw_indefinite === undefined
          ? null
          : Boolean(meta.raw_indefinite);
      store.exec(UNDO_STOP_RECURRING_SQL, [
        meta.recurring_frequency,
        normalizedIndef === null ? null : normalizedIndef ? 1 : 0,
        meta.raw_count,
        '2026-03-01T12:00:04.000Z',
        expected.id,
      ]);
      const [restored] = store.query(
        'SELECT is_recurring, recurring_frequency, recurring_indefinite, recurring_count, updated_at FROM transactions WHERE id = ?',
        [expected.id],
      );
      expect(restored.is_recurring).toBe(1);
      expect(restored.recurring_frequency).toBe(expected.freq);
      expect(restored.recurring_indefinite).toBe(expected.indef);
      expect(restored.recurring_count).toBe(expected.count);
      expect(restored.updated_at).toBe('2026-03-01T12:00:04.000Z');
    }

    // Confirm history/metadata remained untouched on tx-null
    const [legacyFull] = store.query('SELECT amount, type, date, description, tag_id, card_id FROM transactions WHERE id = ?', ['tx-null']);
    expect(legacyFull).toEqual({
      amount: 100,
      type: 'expense',
      date: '2026-01-10',
      description: 'Legacy',
      tag_id: 'tag-1',
      card_id: 'card-1',
    });
  });
});

describe('bills_cal.* translations parity', () => {
  const REQUIRED_KEYS = [
    'bills_cal.menu_label',
    'bills_cal.menu_sub',
    'bills_cal.title',
    'bills_cal.summary_committed',
    'bills_cal.summary_income',
    'bills_cal.summary_surplus',
    'bills_cal.group_income',
    'bills_cal.group_outflows',
    'bills_cal.group_savings',
    'bills_cal.freq_daily',
    'bills_cal.freq_weekly',
    'bills_cal.freq_monthly',
    'bills_cal.freq_yearly',
    'bills_cal.per_month',
    'bills_cal.next_due',
    'bills_cal.due_today',
    'bills_cal.due_tomorrow',
    'bills_cal.remaining_count',
    'bills_cal.stop_cta',
    'bills_cal.stop_a11y',
    'bills_cal.stopped_toast',
    'bills_cal.restored_toast',
    'bills_cal.empty_title',
    'bills_cal.empty_body',
    'bills_cal.error_toast',
  ] as const;

  it('defines all required bills_cal.* keys in both pt and en with matching placeholders', () => {
    const pt = translations.pt as Record<string, string>;
    const en = translations.en as Record<string, string>;

    const ptKeys = Object.keys(pt).filter((k) => k.startsWith('bills_cal.')).sort();
    const enKeys = Object.keys(en).filter((k) => k.startsWith('bills_cal.')).sort();

    expect(ptKeys).toEqual(enKeys);
    expect(ptKeys).toEqual([...REQUIRED_KEYS].sort());

    const extractPlaceholders = (s: string) =>
      (s.match(/\{(\w+)\}/g) ?? []).sort();

    for (const key of REQUIRED_KEYS) {
      expect(pt[key].trim().length).toBeGreaterThan(0);
      expect(en[key].trim().length).toBeGreaterThan(0);
      expect(extractPlaceholders(pt[key])).toEqual(extractPlaceholders(en[key]));
    }
  });
});
