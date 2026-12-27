import { describe, it, expect } from 'vitest';
import { computeMonthlyEquivalentCents, computeRecurringHub } from './recurringHub';
import { translations } from '../context/translations';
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
