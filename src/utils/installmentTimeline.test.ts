import { describe, it, expect } from 'vitest';
import { buildInstallmentPayoffTimeline } from './installmentTimeline';
import { generateInstallmentTransactions } from './installments';
import { translations } from '../context/translations';
import type { CreditCard, Transaction } from '../db/db';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 100,
  type: 'credit',
  date: '2026-12-10T12:00:00.000Z',
  tagId: '',
  isRecurring: false,
  description: 'Purchase',
  ...overrides,
});

const makeCard = (overrides: Partial<CreditCard>): CreditCard => ({
  id: 'card-1',
  name: 'Nubank',
  closingDay: 10,
  dueDay: 20,
  color: '#9333EA',
  ...overrides,
});

describe('buildInstallmentPayoffTimeline', () => {
  it('returns 12 zeroed month buckets for empty, deleted, non-credit, non-installment, and invalid-amount inputs', () => {
    const txs: Transaction[] = [
      // Soft-deleted credit installment
      makeTx({
        id: 'del-1',
        deletedAt: '2026-12-01T00:00:00.000Z',
        installmentGroupId: 'grp-del',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      // Non-credit installment (expense)
      makeTx({
        id: 'exp-1',
        type: 'expense',
        installmentGroupId: 'grp-exp',
        installmentIndex: 1,
        installmentTotal: 3,
      }),
      // Credit transaction without installmentGroupId (even if recurring)
      makeTx({
        id: 'rec-1',
        type: 'credit',
        isRecurring: true,
        recurringFrequency: 'monthly',
        installmentGroupId: null,
      }),
      // Invalid / unsafe amounts
      makeTx({
        id: 'nan-1',
        amount: Number.NaN,
        installmentGroupId: 'grp-bad',
      }),
      makeTx({
        id: 'inf-1',
        amount: Number.POSITIVE_INFINITY,
        installmentGroupId: 'grp-bad',
      }),
      makeTx({
        id: 'huge-1',
        amount: 1e16,
        installmentGroupId: 'grp-bad',
      }),
      makeTx({
        id: 'zero-1',
        amount: 0,
        installmentGroupId: 'grp-bad',
      }),
      makeTx({
        id: 'neg-1',
        amount: -50,
        installmentGroupId: 'grp-bad',
      }),
    ];

    const result = buildInstallmentPayoffTimeline({
      transactions: txs,
      creditCards: [makeCard({})],
      today: '2026-12-15',
    });

    expect(result.months).toHaveLength(12);
    expect(result.activePlanCount).toBe(0);
    expect(result.totalRemaining).toBe(0);
    expect(result.inHorizonAmount).toBe(0);
    expect(result.beyondHorizonAmount).toBe(0);
    expect(result.beyondHorizonCount).toBe(0);
    expect(result.currentMonthAmount).toBe(0);
    expect(result.maxMonthAmount).toBe(0);
    expect(result.debtFreeMonthKey).toBeNull();
    expect(result.plans).toEqual([]);
    expect(result.milestones).toEqual([]);
    expect(result.months.every((m) => m.totalAmount === 0 && m.installmentCount === 0)).toBe(true);
  });

  it('handles even and uneven cent splits (R$ 100 / 3) with exact integer-cent accumulation', () => {
    const evenTxs = generateInstallmentTransactions({
      amount: 300,
      count: 3,
      mode: 'total',
      startDate: '2026-12-05T12:00:00.000Z',
      type: 'credit',
      description: 'Fone',
      groupId: 'grp-even',
      idGenerator: (i) => `even-${i}`,
    });

    const unevenTxs = generateInstallmentTransactions({
      amount: 100,
      count: 3,
      mode: 'total',
      startDate: '2026-12-05T12:00:00.000Z',
      type: 'credit',
      description: 'Cabo',
      groupId: 'grp-uneven',
      idGenerator: (i) => `uneven-${i}`,
    });
    expect(unevenTxs.map((t) => t.amount)).toEqual([33.34, 33.33, 33.33]);

    const result = buildInstallmentPayoffTimeline({
      transactions: [...evenTxs, ...unevenTxs],
      today: '2026-12-01',
    });

    expect(result.activePlanCount).toBe(2);
    expect(result.totalRemaining).toBe(400);
    expect(result.months[0].monthKey).toBe('2026-12');
    expect(result.months[0].totalAmount).toBe(133.34);
    expect(result.months[1].monthKey).toBe('2027-01');
    expect(result.months[1].totalAmount).toBe(133.33);
    expect(result.months[2].monthKey).toBe('2027-02');
    expect(result.months[2].totalAmount).toBe(133.33);

    const unevenPlan = result.plans.find((p) => p.groupId === 'grp-uneven');
    expect(unevenPlan).toBeDefined();
    expect(unevenPlan?.totalRemaining).toBe(100);
    expect(unevenPlan?.monthlyAmount).toBe(33.33);
    expect(unevenPlan?.lastDueMonthKey).toBe('2027-02');
    expect(unevenPlan?.freedUpMonthKey).toBe('2027-03');
  });

  it('shifts installments using card closing/due days including Feb 28/29 clamping', () => {
    const card = makeCard({
      id: 'card-cycle',
      name: 'Inter',
      closingDay: 10,
      dueDay: 31,
      color: '#EA580C',
    });

    // Purchase on Feb 5 (<= 10) -> due Feb 28 in 2026 (non-leap) or Feb 29 in 2024 (leap)
    // Next installment on Mar 5 (<= 10) -> due Mar 31
    // Purchase on Feb 15 (> 10) -> due Mar 31
    const txs2026: Transaction[] = [
      makeTx({
        id: 'feb-1',
        cardId: 'card-cycle',
        amount: 200,
        date: '2026-02-05T12:00:00.000Z',
        description: 'Monitor (1/2)',
        installmentGroupId: 'grp-feb-2026',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'feb-2',
        cardId: 'card-cycle',
        amount: 200,
        date: '2026-03-05T12:00:00.000Z',
        description: 'Monitor (2/2)',
        installmentGroupId: 'grp-feb-2026',
        installmentIndex: 2,
        installmentTotal: 2,
      }),
      // Purchase after closingDay wraps to next month
      makeTx({
        id: 'after-1',
        cardId: 'card-cycle',
        amount: 150,
        date: '2026-01-15T12:00:00.000Z',
        description: 'Teclado (1/2)',
        installmentGroupId: 'grp-after',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'after-2',
        cardId: 'card-cycle',
        amount: 150,
        date: '2026-02-15T12:00:00.000Z',
        description: 'Teclado (2/2)',
        installmentGroupId: 'grp-after',
        installmentIndex: 2,
        installmentTotal: 2,
      }),
    ];

    const res2026 = buildInstallmentPayoffTimeline({
      transactions: txs2026,
      creditCards: [card],
      today: '2026-02-01',
    });

    const febPlan = res2026.plans.find((p) => p.groupId === 'grp-feb-2026');
    expect(febPlan?.nextDueDateKey).toBe('2026-02-28');
    expect(febPlan?.lastDueMonthKey).toBe('2026-03');

    const afterPlan = res2026.plans.find((p) => p.groupId === 'grp-after');
    expect(afterPlan?.nextDueDateKey).toBe('2026-02-28'); // Jan 15 > 10 -> due Feb 28
    expect(afterPlan?.lastDueMonthKey).toBe('2026-03'); // Feb 15 > 10 -> due Mar 31

    // Leap year Feb 29 check (2024)
    const leapRes = buildInstallmentPayoffTimeline({
      transactions: [
        makeTx({
          id: 'leap-1',
          cardId: 'card-cycle',
          amount: 100,
          date: '2024-02-05T12:00:00.000Z',
          description: 'Leap (1/1)',
          installmentGroupId: 'grp-leap',
          installmentIndex: 1,
          installmentTotal: 1,
        }),
      ],
      creditCards: [card],
      today: '2024-02-01',
    });
    expect(leapRes.plans[0].nextDueDateKey).toBe('2024-02-29');
  });

  it('handles 12-month Dec->Jan year rollover and TZ-safe anchors (2026-12-31 vs 2027-01-01)', () => {
    const txs = generateInstallmentTransactions({
      amount: 1200,
      count: 12,
      mode: 'total',
      startDate: '2026-12-10T00:00:00.000Z',
      type: 'credit',
      description: 'Anuidade',
      groupId: 'grp-rollover',
      idGenerator: (i) => `roll-${i}`,
    });

    const dec31 = buildInstallmentPayoffTimeline({
      transactions: txs,
      today: '2026-12-31',
    });

    expect(dec31.months).toHaveLength(12);
    expect(dec31.months.map((m) => m.monthKey)).toEqual([
      '2026-12',
      '2027-01',
      '2027-02',
      '2027-03',
      '2027-04',
      '2027-05',
      '2027-06',
      '2027-07',
      '2027-08',
      '2027-09',
      '2027-10',
      '2027-11',
    ]);
    expect(dec31.totalRemaining).toBe(1200);
    expect(dec31.inHorizonAmount).toBe(1200);
    expect(dec31.beyondHorizonAmount).toBe(0);
    expect(dec31.plans[0].freedUpMonthKey).toBe('2027-12');

    const jan01 = buildInstallmentPayoffTimeline({
      transactions: txs,
      today: '2027-01-01',
    });

    expect(jan01.months).toHaveLength(12);
    expect(jan01.months[0].monthKey).toBe('2027-01');
    expect(jan01.months[11].monthKey).toBe('2027-12');
    // 2026-12 installment is now past (< 2027-01)
    expect(jan01.plans[0].paidCount).toBe(1);
    expect(jan01.plans[0].remainingCount).toBe(11);
    expect(jan01.totalRemaining).toBe(1100);
    expect(jan01.months[11].totalAmount).toBe(0); // Dec 2027 is freedUpMonthKey
    expect(jan01.months[11].freedUpAmount).toBe(100);
  });

  it('tracks 18x plans with strictly 12 month buckets while including beyond-horizon installments in totalRemaining', () => {
    const txs = generateInstallmentTransactions({
      amount: 1800,
      count: 18,
      mode: 'total',
      startDate: '2026-12-10T12:00:00.000Z',
      type: 'credit',
      description: 'Notebook Pro (1/18)',
      groupId: 'grp-18x',
      idGenerator: (i) => `x18-${i}`,
    });

    const result = buildInstallmentPayoffTimeline({
      transactions: txs,
      today: '2026-12-15',
    });

    expect(result.months).toHaveLength(12);
    expect(result.totalRemaining).toBe(1800);
    expect(result.inHorizonAmount).toBe(1200);
    expect(result.beyondHorizonAmount).toBe(600);
    expect(result.beyondHorizonCount).toBe(6);

    const plan = result.plans[0];
    expect(plan.totalInstallments).toBe(18);
    expect(plan.remainingCount).toBe(18);
    expect(plan.totalRemaining).toBe(1800);
    expect(plan.inHorizonAmount).toBe(1200);
    expect(plan.beyondHorizonAmount).toBe(600);
    expect(plan.beyondHorizonCount).toBe(6);
    expect(plan.lastDueMonthKey).toBe('2028-05');
    expect(plan.freedUpMonthKey).toBe('2028-06');
    expect(result.milestones[0].isWithinHorizon).toBe(false);
    expect(result.debtFreeMonthKey).toBe('2028-06');
  });

  it('aggregates multiple plans finishing in the same month into a single freed-up milestone (+1 month)', () => {
    const planA = generateInstallmentTransactions({
      amount: 400,
      count: 4,
      mode: 'total',
      startDate: '2026-12-10T12:00:00.000Z',
      type: 'credit',
      description: 'Sofá',
      groupId: 'grp-a',
      idGenerator: (i) => `a-${i}`,
    });
    const planB = generateInstallmentTransactions({
      amount: 600,
      count: 4,
      mode: 'total',
      startDate: '2026-12-12T12:00:00.000Z',
      type: 'credit',
      description: 'Mesa',
      groupId: 'grp-b',
      idGenerator: (i) => `b-${i}`,
    });

    // Both finish in 2027-03 -> cash freed up takes effect in 2027-04
    const result = buildInstallmentPayoffTimeline({
      transactions: [...planA, ...planB],
      today: '2026-12-01',
    });

    expect(result.milestones).toHaveLength(1);
    expect(result.milestones[0].monthKey).toBe('2027-04');
    expect(result.milestones[0].freedUpAmount).toBe(250); // 100 + 150
    expect(result.milestones[0].finishingPlanCount).toBe(2);
    expect(result.milestones[0].planIds).toHaveLength(2);
    expect(result.milestones[0].isWithinHorizon).toBe(true);

    const aprBucket = result.months.find((m) => m.monthKey === '2027-04');
    expect(aprBucket?.freedUpAmount).toBe(250);
    expect(aprBucket?.finishingPlanCount).toBe(2);
  });

  it('handles missing or deleted cardId cleanly and strips installment suffixes from plan titles', () => {
    const deletedCard = makeCard({
      id: 'card-deleted',
      name: 'Old Card',
      closingDay: 5,
      dueDay: 15,
      color: '#E11D48',
      deletedAt: '2026-11-01T00:00:00.000Z',
    });

    const txs: Transaction[] = [
      makeTx({
        id: 'miss-1',
        cardId: null,
        amount: 120,
        date: '2026-12-20T12:00:00.000Z',
        description: 'Tênis Esportivo (1/2)',
        installmentGroupId: 'grp-missing-card',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'delcard-1',
        cardId: 'card-deleted',
        amount: 80,
        date: '2026-12-20T12:00:00.000Z',
        description: 'Livro Técnico (2/2)',
        installmentGroupId: 'grp-deleted-card',
        installmentIndex: 2,
        installmentTotal: 2,
      }),
    ];

    const result = buildInstallmentPayoffTimeline({
      transactions: txs,
      creditCards: [deletedCard],
      today: '2026-12-01',
    });

    expect(result.activePlanCount).toBe(2);
    const missingPlan = result.plans.find((p) => p.groupId === 'grp-missing-card');
    expect(missingPlan?.title).toBe('Tênis Esportivo');
    expect(missingPlan?.cardId).toBeNull();
    expect(missingPlan?.cardName).toBeNull();
    expect(missingPlan?.cardColor).toBeNull();
    expect(missingPlan?.nextDueDateKey).toBe('2026-12-20');

    const deletedCardPlan = result.plans.find((p) => p.groupId === 'grp-deleted-card');
    expect(deletedCardPlan?.title).toBe('Livro Técnico');
    expect(deletedCardPlan?.cardId).toBeNull();
    expect(deletedCardPlan?.cardName).toBeNull();
    expect(deletedCardPlan?.cardColor).toBeNull();
    // Deleted card cycle should NOT be applied
    expect(deletedCardPlan?.nextDueDateKey).toBe('2026-12-20');
  });

  it('excludes already-finished plans whose installments are all due before currentMonthKey', () => {
    const finishedPlan = generateInstallmentTransactions({
      amount: 300,
      count: 3,
      mode: 'total',
      startDate: '2026-08-10T12:00:00.000Z',
      type: 'credit',
      description: 'Curso',
      groupId: 'grp-finished',
      idGenerator: (i) => `fin-${i}`,
    });

    // Installments due 2026-08, 2026-09, 2026-10 -> all < 2026-12
    const result = buildInstallmentPayoffTimeline({
      transactions: finishedPlan,
      today: '2026-12-01',
    });

    expect(result.activePlanCount).toBe(0);
    expect(result.totalRemaining).toBe(0);
    expect(result.plans).toEqual([]);
    expect(result.milestones).toEqual([]);
  });

  it('maintains pt and en payoff.* translation key and placeholder parity', () => {
    const ptKeys = Object.keys(translations.pt).filter((k) => k.startsWith('payoff.')).sort();
    const enKeys = Object.keys(translations.en).filter((k) => k.startsWith('payoff.')).sort();

    expect(ptKeys.length).toBeGreaterThan(0);
    expect(ptKeys).toEqual(enKeys);

    const extractPlaceholders = (text: string) =>
      Array.from(text.matchAll(/\{([a-zA-Z0-9_]+)\}/g))
        .map((m) => m[1])
        .sort();

    for (const key of ptKeys) {
      const ptVal = translations.pt[key as keyof typeof translations.pt];
      const enVal = translations.en[key as keyof typeof translations.en];
      expect(ptVal.trim().length).toBeGreaterThan(0);
      expect(enVal.trim().length).toBeGreaterThan(0);
      expect(extractPlaceholders(ptVal)).toEqual(extractPlaceholders(enVal));
    }
  });

  it('guards 1e308, -Infinity, and safeAddCents overflow when summing huge safe amounts', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'max-val',
        amount: 1e308,
        date: '2026-12-10T12:00:00.000Z',
        installmentGroupId: 'grp-overflow-bad',
      }),
      makeTx({
        id: 'neg-inf',
        amount: Number.NEGATIVE_INFINITY,
        date: '2026-12-10T12:00:00.000Z',
        installmentGroupId: 'grp-overflow-bad',
      }),
      // Each is 5e13 (5e15 cents, safe integer), but sum exceeds Number.MAX_SAFE_INTEGER (9.007e15 cents)
      makeTx({
        id: 'huge-safe-1',
        amount: 50_000_000_000_000,
        date: '2026-12-10T12:00:00.000Z',
        description: 'Mega A (1/2)',
        installmentGroupId: 'grp-safe-sum',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'huge-safe-2',
        amount: 50_000_000_000_000,
        date: '2027-01-10T12:00:00.000Z',
        description: 'Mega A (2/2)',
        installmentGroupId: 'grp-safe-sum',
        installmentIndex: 2,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'small-plan',
        amount: 100,
        date: '2027-01-10T12:00:00.000Z',
        description: 'Mini B (1/1)',
        installmentGroupId: 'grp-small',
        installmentIndex: 1,
        installmentTotal: 1,
      }),
    ];

    const res = buildInstallmentPayoffTimeline({
      transactions: txs,
      today: '2026-12-01',
    });

    expect(res.activePlanCount).toBe(2);
    expect(res.totalRemaining).toBe(Number.MAX_SAFE_INTEGER / 100);
    // Sorting must place clamped huge plan ahead of small plan sharing the same lastDueMonthKey
    expect(res.plans[0].groupId).toBe('grp-safe-sum');
    expect(res.plans[0].totalRemaining).toBe(Number.MAX_SAFE_INTEGER / 100);
    expect(res.plans[1].groupId).toBe('grp-small');
  });

  it('excludes synthetic virtual-* and *__occ_* rows and whitespace-only groupIds', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'virtual-2026-12-10',
        installmentGroupId: 'grp-virt',
        installmentIndex: 1,
        installmentTotal: 2,
        amount: 500,
      }),
      makeTx({
        id: 'tx-base__occ_2027-01-10',
        installmentGroupId: 'grp-occ',
        installmentIndex: 1,
        installmentTotal: 2,
        amount: 400,
      }),
      makeTx({
        id: 'ws-group',
        installmentGroupId: '   ',
        installmentIndex: 1,
        installmentTotal: 2,
        amount: 300,
      }),
      makeTx({
        id: 'real-1',
        installmentGroupId: 'grp-real',
        installmentIndex: 1,
        installmentTotal: 1,
        amount: 120,
        description: 'Fone (1/1)',
      }),
    ];

    const res = buildInstallmentPayoffTimeline({
      transactions: txs,
      today: '2026-12-01',
    });

    expect(res.activePlanCount).toBe(1);
    expect(res.plans[0].groupId).toBe('grp-real');
    expect(res.totalRemaining).toBe(120);
  });

  it('handles prototype-pollution keys safely using Maps', () => {
    const protoKeys = ['__proto__', 'constructor', 'toString', 'hasOwnProperty'];
    const cards: CreditCard[] = protoKeys.map((key, idx) =>
      makeCard({
        id: key,
        name: `Card ${idx}`,
        color: idx === 0 ? '   ' : '#2563EB',
      }),
    );
    const txs: Transaction[] = protoKeys.map((key, idx) =>
      makeTx({
        id: `proto-${idx}`,
        cardId: key,
        amount: 50 + idx,
        date: '2026-12-10T12:00:00.000Z',
        description: `Item ${idx} (1/1)`,
        installmentGroupId: key,
        installmentIndex: 1,
        installmentTotal: 1,
      }),
    );

    const res = buildInstallmentPayoffTimeline({
      transactions: txs,
      creditCards: cards,
      today: '2026-12-01',
    });

    expect(res.activePlanCount).toBe(4);
    expect(res.totalRemaining).toBe(50 + 51 + 52 + 53);
    const protoPlan = res.plans.find((p) => p.groupId === '__proto__');
    expect(protoPlan?.cardName).toBe('Card 0');
    expect(protoPlan?.cardColor).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('handles partial/invalid cycle config fallback, closing-day boundaries, and Dec->Feb wrap', () => {
    const partialCard = makeCard({
      id: 'card-partial',
      name: 'Partial',
      closingDay: 10,
      dueDay: undefined,
      color: '#16A34A',
    });
    const zeroCard = makeCard({
      id: 'card-zero',
      name: 'Zero',
      closingDay: 0,
      dueDay: 15,
      color: '#E11D48',
    });
    const wrapCard = makeCard({
      id: 'card-wrap',
      name: 'Wrap',
      closingDay: 10,
      dueDay: 5,
      color: '#9333EA',
    });

    const txs: Transaction[] = [
      // Partial cycle config keeps card metadata but skips due-date shifting
      makeTx({
        id: 'p-1',
        cardId: 'card-partial',
        date: '2026-12-15T12:00:00.000Z',
        amount: 100,
        description: 'A (1/1)',
        installmentGroupId: 'grp-partial',
        installmentIndex: 1,
        installmentTotal: 1,
      }),
      // Zero closingDay skips due-date shifting
      makeTx({
        id: 'z-1',
        cardId: 'card-zero',
        date: '2026-12-15T12:00:00.000Z',
        amount: 100,
        description: 'B (1/1)',
        installmentGroupId: 'grp-zero',
        installmentIndex: 1,
        installmentTotal: 1,
      }),
      // Purchase ON closingDay (10 <= 10) with dueDay 5 <= 10 -> +1 month = Jan 5
      makeTx({
        id: 'w-on',
        cardId: 'card-wrap',
        date: '2026-12-10T12:00:00.000Z',
        amount: 100,
        description: 'OnClose (1/1)',
        installmentGroupId: 'grp-on',
        installmentIndex: 1,
        installmentTotal: 1,
      }),
      // Purchase AFTER closingDay (11 > 10) with dueDay 5 <= 10 -> +2 months = Feb 5
      makeTx({
        id: 'w-after',
        cardId: 'card-wrap',
        date: '2026-12-11T12:00:00.000Z',
        amount: 100,
        description: 'AfterClose (1/1)',
        installmentGroupId: 'grp-after-wrap',
        installmentIndex: 1,
        installmentTotal: 1,
      }),
    ];

    const res = buildInstallmentPayoffTimeline({
      transactions: txs,
      creditCards: [partialCard, zeroCard, wrapCard],
      today: '2026-12-01',
    });

    const partialPlan = res.plans.find((p) => p.groupId === 'grp-partial');
    expect(partialPlan?.cardName).toBe('Partial');
    expect(partialPlan?.nextDueDateKey).toBe('2026-12-15');

    const zeroPlan = res.plans.find((p) => p.groupId === 'grp-zero');
    expect(zeroPlan?.cardName).toBe('Zero');
    expect(zeroPlan?.nextDueDateKey).toBe('2026-12-15');

    expect(res.plans.find((p) => p.groupId === 'grp-on')?.nextDueDateKey).toBe('2027-01-05');
    expect(res.plans.find((p) => p.groupId === 'grp-after-wrap')?.nextDueDateKey).toBe(
      '2027-02-05',
    );
  });

  it('tracks progress accurately when middle installments are deleted and rejects malformed indices', () => {
    const txs: Transaction[] = [
      // 6x plan: #1 & #2 past, #3 deleted/paid early, #4/#5/#6 remaining
      makeTx({
        id: 'm-1',
        date: '2026-10-10T12:00:00.000Z',
        amount: 100,
        description: 'Curso (1/6)',
        installmentGroupId: 'grp-mid',
        installmentIndex: 1,
        installmentTotal: 6,
      }),
      makeTx({
        id: 'm-2',
        date: '2026-11-10T12:00:00.000Z',
        amount: 100,
        description: 'Curso (2/6)',
        installmentGroupId: 'grp-mid',
        installmentIndex: 2,
        installmentTotal: 6,
      }),
      makeTx({
        id: 'm-4',
        date: '2027-01-10T12:00:00.000Z',
        amount: 100,
        description: 'Curso (4/6)',
        installmentGroupId: 'grp-mid',
        installmentIndex: 4,
        installmentTotal: 6,
      }),
      makeTx({
        id: 'm-5',
        date: '2027-02-10T12:00:00.000Z',
        amount: 100,
        description: 'Curso (5/6)',
        installmentGroupId: 'grp-mid',
        installmentIndex: 5,
        installmentTotal: 6,
      }),
      makeTx({
        id: 'm-6',
        date: '2027-03-10T12:00:00.000Z',
        amount: 100,
        description: 'Curso (6/6)',
        installmentGroupId: 'grp-mid',
        installmentIndex: 6,
        installmentTotal: 6,
      }),
      // Malformed index/total (0 / -2) should fall back safely to row count
      makeTx({
        id: 'bad-idx-1',
        date: '2026-12-10T12:00:00.000Z',
        amount: 50,
        description: '(1/1)',
        installmentGroupId: 'grp-malformed',
        installmentIndex: 0,
        installmentTotal: -2,
      }),
    ];

    const res = buildInstallmentPayoffTimeline({
      transactions: txs,
      today: '2026-12-15',
    });

    const midPlan = res.plans.find((p) => p.groupId === 'grp-mid');
    expect(midPlan?.totalInstallments).toBe(6);
    expect(midPlan?.remainingCount).toBe(3);
    expect(midPlan?.paidCount).toBe(3);
    expect(midPlan?.progressPercent).toBe(50);

    const malformed = res.plans.find((p) => p.groupId === 'grp-malformed');
    expect(malformed?.totalInstallments).toBe(1);
    expect(malformed?.remainingCount).toBe(1);
    expect(malformed?.paidCount).toBe(0);
    expect(malformed?.progressPercent).toBe(0);
    expect(malformed?.title).toBe('');
  });

  it('prefers remaining sorted entries for deterministic card and title resolution', () => {
    const oldCard = makeCard({ id: 'old', name: 'Old', color: '#57534E' });
    const newCard = makeCard({ id: 'new', name: 'New', color: '#2563EB' });

    const txs: Transaction[] = [
      makeTx({
        id: 'past-row',
        cardId: 'old',
        date: '2026-11-10T12:00:00.000Z',
        amount: 100,
        description: 'TV Antiga (1/2)',
        installmentGroupId: 'grp-moved',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'active-row',
        cardId: 'new',
        date: '2026-12-10T12:00:00.000Z',
        amount: 100,
        description: 'TV Nova (2/2)',
        installmentGroupId: 'grp-moved',
        installmentIndex: 2,
        installmentTotal: 2,
      }),
    ];

    const res = buildInstallmentPayoffTimeline({
      transactions: txs,
      creditCards: [oldCard, newCard],
      today: '2026-12-01',
    });

    expect(res.plans[0].cardId).toBe('new');
    expect(res.plans[0].cardName).toBe('New');
    expect(res.plans[0].title).toBe('TV Nova');
  });

  it('tracks 24x plans starting 2 months out and aggregates remainder splits with exact cents', () => {
    const plan24 = generateInstallmentTransactions({
      amount: 2400,
      count: 24,
      mode: 'total',
      startDate: '2027-02-10T12:00:00.000Z',
      type: 'credit',
      description: 'Geladeira',
      groupId: 'grp-24x',
      idGenerator: (i) => `x24-${i}`,
    });
    const splitA = generateInstallmentTransactions({
      amount: 100,
      count: 3,
      mode: 'total',
      startDate: '2026-12-10T12:00:00.000Z',
      type: 'credit',
      description: 'Split A',
      groupId: 'grp-split-a',
      idGenerator: (i) => `sa-${i}`,
    });
    const splitB = generateInstallmentTransactions({
      amount: 200,
      count: 3,
      mode: 'total',
      startDate: '2026-12-10T12:00:00.000Z',
      type: 'credit',
      description: 'Split B',
      groupId: 'grp-split-b',
      idGenerator: (i) => `sb-${i}`,
    });

    const res = buildInstallmentPayoffTimeline({
      transactions: [...plan24, ...splitA, ...splitB],
      today: '2026-12-15',
    });

    expect(res.months).toHaveLength(12);
    expect(res.totalRemaining).toBe(2700);
    expect(res.inHorizonAmount).toBe(1300); // 100 + 200 + 10*100
    expect(res.beyondHorizonAmount).toBe(1400); // 14*100
    expect(res.beyondHorizonCount).toBe(14);

    // Remainder cents live on installment #1: 33.34 + 66.68 = 100.02; installments #2/#3 are 33.33 + 66.66 = 99.99
    expect(res.months[0].totalAmount).toBe(100.02);
    expect(res.months[1].totalAmount).toBe(99.99);
    const marMilestone = res.milestones.find((m) => m.monthKey === '2027-03');
    expect(marMilestone?.freedUpAmount).toBe(99.99);
    expect(marMilestone?.finishingPlanCount).toBe(2);
    expect(res.debtFreeMonthKey).toBe('2029-02');
  });

  it('uses local calendar date for Date anchors and recovers from invalid today inputs', () => {
    const boundaryDate = new Date('2027-01-01T02:30:00.000Z');
    const expectedMonthKey = `${boundaryDate.getFullYear()}-${String(
      boundaryDate.getMonth() + 1,
    ).padStart(2, '0')}`;

    const resDate = buildInstallmentPayoffTimeline({
      transactions: [],
      today: boundaryDate,
    });
    expect(resDate.currentMonthKey).toBe(expectedMonthKey);
    expect(resDate.months).toHaveLength(12);

    const resInvalid = buildInstallmentPayoffTimeline({
      transactions: [],
      today: 'not-a-date',
    });
    expect(resInvalid.months).toHaveLength(12);
    expect(resInvalid.currentMonthKey).toMatch(/^\d{4}-\d{2}$/);
  });
});
