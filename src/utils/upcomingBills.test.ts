import { describe, expect, it } from 'vitest';
import type { CreditCard, Transaction } from '../db/db';
import {
  aggregateUpcomingBills,
  CONFIRMED_BILLS_CONFIG_KEY,
  DEFAULT_OVERDUE_WINDOW_DAYS,
  DEFAULT_UPCOMING_WINDOW_DAYS,
  makeBillConfirmationKey,
  parseConfirmedBillsConfig,
  resolveUpcomingCardDueDates,
  serializeConfirmedBillsConfig,
} from './upcomingBills';
import { parseDateKey } from './dateKey';

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: overrides.id ?? 'tx-1',
    amount: overrides.amount ?? 100,
    type: overrides.type ?? 'expense',
    date: overrides.date ?? '2026-12-10',
    tagId: overrides.tagId ?? '',
    isRecurring: overrides.isRecurring ?? false,
    description: overrides.description ?? 'Bill',
    ...overrides,
  };
}

function makeCard(overrides: Partial<CreditCard> = {}): CreditCard {
  return {
    id: overrides.id ?? 'card-1',
    name: overrides.name ?? 'Nubank',
    closingDay: overrides.closingDay ?? null,
    dueDay: overrides.dueDay ?? 15,
    color: overrides.color ?? '#9333EA',
    ...overrides,
  };
}

describe('resolveUpcomingCardDueDates', () => {
  it('resolves due dates within the same month', () => {
    const card = makeCard({ dueDay: 15 });
    const result = resolveUpcomingCardDueDates(
      card,
      parseDateKey('2026-12-09'),
      parseDateKey('2026-12-23'),
    );
    expect(result).toHaveLength(1);
    expect(result[0].dueDateKey).toBe('2026-12-15');
    expect(result[0].cardId).toBe('card-1');
  });

  it('clamps dueDay=31 to Feb 28 in non-leap year, Feb 29 in leap year, and Apr 30', () => {
    const card = makeCard({ dueDay: 31 });

    const nonLeap = resolveUpcomingCardDueDates(
      card,
      parseDateKey('2026-02-20'),
      parseDateKey('2026-03-06'),
    );
    expect(nonLeap.map((o) => o.dueDateKey)).toEqual(['2026-02-28']);

    const leap = resolveUpcomingCardDueDates(
      card,
      parseDateKey('2024-02-20'),
      parseDateKey('2024-03-05'),
    );
    expect(leap.map((o) => o.dueDateKey)).toEqual(['2024-02-29']);

    const april = resolveUpcomingCardDueDates(
      card,
      parseDateKey('2026-04-20'),
      parseDateKey('2026-05-04'),
    );
    expect(april.map((o) => o.dueDateKey)).toEqual(['2026-04-30']);
  });

  it('handles December -> January year rollover', () => {
    const card = makeCard({ dueDay: 5 });
    const result = resolveUpcomingCardDueDates(
      card,
      parseDateKey('2026-12-25'),
      parseDateKey('2027-01-08'),
    );
    expect(result.map((o) => o.dueDateKey)).toEqual(['2027-01-05']);
  });

  it('skips cards with missing, zero, negative, or soft-deleted metadata', () => {
    const rangeStart = parseDateKey('2026-12-09');
    const rangeEnd = parseDateKey('2026-12-23');

    expect(resolveUpcomingCardDueDates(makeCard({ dueDay: null }), rangeStart, rangeEnd)).toEqual(
      [],
    );
    expect(resolveUpcomingCardDueDates(makeCard({ dueDay: 0 }), rangeStart, rangeEnd)).toEqual([]);
    expect(resolveUpcomingCardDueDates(makeCard({ dueDay: -3 }), rangeStart, rangeEnd)).toEqual([]);
    expect(
      resolveUpcomingCardDueDates(
        makeCard({ dueDay: 15, deletedAt: '2026-12-01T12:00:00.000Z' }),
        rangeStart,
        rangeEnd,
      ),
    ).toEqual([]);
  });
});

describe('aggregateUpcomingBills', () => {
  it('handles empty inputs, invalid today, negative/fractional windowDays, and soft-deleted rows', () => {
    const empty = aggregateUpcomingBills({ transactions: [], creditCards: [], today: '2026-12-09' });
    expect(empty.windowDays).toBe(DEFAULT_UPCOMING_WINDOW_DAYS);
    expect(empty.todayKey).toBe('2026-12-09');
    expect(empty.windowEndKey).toBe('2026-12-23');
    expect(empty.items).toEqual([]);
    expect(empty.totalAmount).toBe(0);
    expect(empty.itemCount).toBe(0);

    const invalidToday = aggregateUpcomingBills({
      transactions: [makeTx({ isRecurring: true, recurringFrequency: 'monthly' })],
      today: 'not-a-date',
    });
    expect(invalidToday.items).toEqual([]);
    expect(invalidToday.todayKey).toBe('');

    const negativeWindow = aggregateUpcomingBills({
      transactions: [
        makeTx({
          id: 'today-bill',
          date: '2026-12-09',
          isRecurring: true,
          recurringFrequency: 'monthly',
          amount: 50,
        }),
        makeTx({
          id: 'tomorrow-bill',
          date: '2026-12-10',
          isRecurring: true,
          recurringFrequency: 'monthly',
          amount: 60,
        }),
      ],
      today: '2026-12-09',
      windowDays: -5,
    });
    expect(negativeWindow.windowDays).toBe(0);
    expect(negativeWindow.items.map((i) => i.sourceId)).toEqual(['today-bill']);

    const fractionalWindow = aggregateUpcomingBills({
      transactions: [
        makeTx({
          id: 'day-2',
          date: '2026-12-11',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
        makeTx({
          id: 'day-3',
          date: '2026-12-12',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2026-12-09',
      windowDays: 2.9,
    });
    expect(fractionalWindow.windowDays).toBe(2);
    expect(fractionalWindow.items.map((i) => i.sourceId)).toEqual(['day-2']);

    const filteredOut = aggregateUpcomingBills({
      transactions: [
        makeTx({
          id: 'deleted',
          date: '2026-12-10',
          isRecurring: true,
          recurringFrequency: 'monthly',
          deletedAt: '2026-12-01',
        }),
        makeTx({
          id: 'zero',
          date: '2026-12-10',
          amount: 0,
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
        makeTx({
          id: 'negative',
          date: '2026-12-10',
          amount: -20,
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
        makeTx({
          id: 'one-off-expense',
          date: '2026-12-10',
          amount: 80,
          isRecurring: false,
        }),
      ],
      creditCards: [makeCard({ dueDay: 12, deletedAt: '2026-12-01' })],
      today: '2026-12-09',
    });
    expect(filteredOut.items).toEqual([]);
  });

  it('enforces exact inclusive 14-day window boundaries and urgency tiers', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'yesterday',
        date: '2026-12-08',
        description: 'Yesterday',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'today',
        date: '2026-12-09',
        description: 'Today',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'day-1',
        date: '2026-12-10',
        description: 'Tomorrow',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'day-3',
        date: '2026-12-12',
        description: 'Day 3',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'day-4',
        date: '2026-12-13',
        description: 'Day 4',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'day-14',
        date: '2026-12-23',
        description: 'Day 14',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'day-15',
        date: '2026-12-24',
        description: 'Day 15',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    const summary = aggregateUpcomingBills({ transactions, today: '2026-12-09' });
    expect(summary.items.map((i) => [i.sourceId, i.daysUntil, i.urgency])).toEqual([
      ['today', 0, 'today'],
      ['day-1', 1, 'soon'],
      ['day-3', 3, 'soon'],
      ['day-4', 4, 'upcoming'],
      ['day-14', 14, 'upcoming'],
    ]);
    expect(summary.dueTodayCount).toBe(1);
    expect(summary.dueSoonCount).toBe(2);
    expect(summary.itemCount).toBe(5);
  });

  it('expands recurring expenses across daily, weekly, monthly, yearly, finite and past-started series', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'rent-past-start',
        date: '2025-01-12',
        description: 'Aluguel',
        amount: 2200,
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'gym-weekly',
        date: '2026-11-26',
        description: 'Academia',
        amount: 50,
        isRecurring: true,
        recurringFrequency: 'weekly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'domain-yearly',
        date: '2024-12-20',
        description: 'Dominio',
        amount: 90,
        isRecurring: true,
        recurringFrequency: 'yearly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'finished-finite',
        date: '2026-09-15',
        description: 'Curso',
        amount: 300,
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 3, // Sep, Oct, Nov — done before Dec 9
      }),
      makeTx({
        id: 'daily-2x',
        date: '2026-12-09',
        description: 'Pedagio',
        amount: 10,
        isRecurring: true,
        recurringFrequency: 'daily',
        recurringIndefinite: false,
        recurringCount: 2, // Dec 9, Dec 10
      }),
    ];

    const summary = aggregateUpcomingBills({ transactions, today: '2026-12-09' });
    const entries = summary.items.map((i) => ({
      sourceId: i.sourceId,
      dueDateKey: i.dueDateKey,
      amount: i.amount,
      freq: i.recurringFrequency,
    }));

    expect(entries).toEqual([
      { sourceId: 'daily-2x', dueDateKey: '2026-12-09', amount: 10, freq: 'daily' },
      { sourceId: 'gym-weekly', dueDateKey: '2026-12-10', amount: 50, freq: 'weekly' },
      { sourceId: 'daily-2x', dueDateKey: '2026-12-10', amount: 10, freq: 'daily' },
      { sourceId: 'rent-past-start', dueDateKey: '2026-12-12', amount: 2200, freq: 'monthly' },
      { sourceId: 'gym-weekly', dueDateKey: '2026-12-17', amount: 50, freq: 'weekly' },
      { sourceId: 'domain-yearly', dueDateKey: '2026-12-20', amount: 90, freq: 'yearly' },
    ]);
    expect(summary.countsByKind).toEqual({ recurring: 6, cardDue: 0, installment: 0 });
    expect(summary.totalAmount).toBe(2410);
  });

  it('filters to expense and credit outflow types only (excludes income, savings, daily)', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'salary',
        type: 'income',
        date: '2026-12-10',
        amount: 8000,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'invest',
        type: 'savings',
        date: '2026-12-10',
        amount: 1000,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'coffee',
        type: 'daily',
        date: '2026-12-10',
        amount: 25,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'internet',
        type: 'expense',
        date: '2026-12-10',
        amount: 120,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'unlinked-card-bill',
        type: 'credit',
        cardId: null,
        date: '2026-12-11',
        amount: 45,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    const summary = aggregateUpcomingBills({ transactions, today: '2026-12-09' });
    expect(summary.items.map((i) => i.sourceId)).toEqual(['internet', 'unlinked-card-bill']);
    expect(summary.totalAmount).toBe(165);
  });

  it('aggregates credit card statement totals, supports zero-charge cards, and prevents double-counting', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'nubank', name: 'Nubank', closingDay: 8, dueDay: 15, color: '#9333EA' }),
      makeCard({ id: 'itau', name: 'Itau', closingDay: null, dueDay: 18, color: '#EA580C' }),
      makeCard({ id: 'no-due', name: 'Sem vencimento', closingDay: 5, dueDay: null }),
    ];

    const transactions: Transaction[] = [
      // One-off purchase before closing (Nov 25 <= closingDay 8? No, 25 > 8 -> Dec cycle -> Dec 15!)
      makeTx({
        id: 'nb-oneoff',
        type: 'credit',
        cardId: 'nubank',
        date: '2026-11-25',
        amount: 199.9,
        description: 'Supermercado',
      }),
      // Recurring subscription on Nubank: base 2026-10-05 (<= 8 -> due 2026-10-15) -> expands to 2026-12-15!
      makeTx({
        id: 'nb-netflix',
        type: 'credit',
        cardId: 'nubank',
        date: '2026-10-05',
        amount: 55.9,
        description: 'Netflix',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      // Installment on Nubank purchased Dec 2 (<= 8 -> due Dec 15)
      makeTx({
        id: 'nb-phone-2',
        type: 'credit',
        cardId: 'nubank',
        date: '2026-12-02',
        amount: 250.2,
        description: 'Celular (2/10)',
        installmentGroupId: 'grp-phone',
        installmentIndex: 2,
        installmentTotal: 10,
      }),
      // Unlinked credit installment (cardId null) -> MUST appear standalone!
      makeTx({
        id: 'unlinked-inst',
        type: 'credit',
        cardId: null,
        date: '2026-12-16',
        amount: 100,
        description: 'Monitor (3/6)',
        installmentGroupId: 'grp-mon',
        installmentIndex: 3,
        installmentTotal: 6,
      }),
      // Credit recurring on card without closingDay whose date is NOT the dueDay (Dec 12 != Dec 18) -> standalone!
      makeTx({
        id: 'itau-unshifted-sub',
        type: 'credit',
        cardId: 'itau',
        date: '2026-12-12',
        amount: 39.9,
        description: 'Spotify',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    const summary = aggregateUpcomingBills({
      transactions,
      creditCards: cards,
      today: '2026-12-09',
    });

    // Verify Nubank statement sums all 3 charges (199.90 + 55.90 + 250.20 = 506.00) and NO double-counted children
    const nubankItem = summary.items.find((i) => i.kind === 'card_due' && i.cardId === 'nubank');
    expect(nubankItem).toBeDefined();
    expect(nubankItem?.dueDateKey).toBe('2026-12-15');
    expect(nubankItem?.amount).toBe(506);
    expect(nubankItem?.statementChargeCount).toBe(3);

    expect(summary.items.some((i) => i.sourceId === 'nb-netflix')).toBe(false);
    expect(summary.items.some((i) => i.sourceId === 'nb-phone-2')).toBe(false);

    // Verify Itau zero-charge card still appears on dueDay=18
    const itauItem = summary.items.find((i) => i.kind === 'card_due' && i.cardId === 'itau');
    expect(itauItem).toBeDefined();
    expect(itauItem?.dueDateKey).toBe('2026-12-18');
    expect(itauItem?.amount).toBe(0);
    expect(itauItem?.statementChargeCount).toBe(0);

    // Verify unlinked installment and unshifted credit recurring appear standalone
    const unlinkedInst = summary.items.find((i) => i.sourceId === 'unlinked-inst');
    expect(unlinkedInst?.kind).toBe('installment');
    expect(unlinkedInst?.title).toBe('Monitor');
    expect(unlinkedInst?.installmentIndex).toBe(3);
    expect(unlinkedInst?.installmentTotal).toBe(6);

    const itauSub = summary.items.find((i) => i.sourceId === 'itau-unshifted-sub');
    expect(itauSub?.kind).toBe('recurring');

    // Total must equal 506 + 100 + 39.90 = 645.90 (zero double counting!)
    expect(summary.totalAmount).toBe(645.9);
    expect(summary.countsByKind).toEqual({ recurring: 1, cardDue: 2, installment: 1 });
  });

  it('strips trailing installment suffix cleanly and emits dual-flagged malformed rows only once', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'inst-1',
        date: '2026-12-11',
        amount: 333.34,
        description: 'Notebook Pro (2/6)',
        installmentGroupId: 'grp-nb',
        installmentIndex: 2,
        installmentTotal: 6,
      }),
      makeTx({
        id: 'dual-flag',
        date: '2026-12-12',
        amount: 150,
        description: 'Seguro (1/4)',
        isRecurring: true,
        recurringFrequency: 'monthly',
        installmentGroupId: 'grp-seg',
        installmentIndex: 1,
        installmentTotal: 4,
      }),
    ];

    const summary = aggregateUpcomingBills({ transactions, today: '2026-12-09' });
    expect(summary.items).toHaveLength(2);
    expect(summary.items[0].title).toBe('Notebook Pro');
    expect(summary.items[0].installmentIndex).toBe(2);
    expect(summary.items[0].installmentTotal).toBe(6);
    expect(summary.items[1].kind).toBe('installment');
    expect(summary.items[1].sourceId).toBe('dual-flag');
  });

  it('sorts deterministically and uses integer-cent precision for totalAmount', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'card-a', name: 'Card A', closingDay: null, dueDay: 10 }),
    ];
    const transactions: Transaction[] = [
      makeTx({
        id: 'rec-b',
        date: '2026-12-10',
        amount: 10.01,
        description: 'Beta',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'inst-a',
        date: '2026-12-10',
        amount: 10.01,
        description: 'Alpha (1/3)',
        installmentGroupId: 'g1',
        installmentIndex: 1,
        installmentTotal: 3,
      }),
      makeTx({
        id: 'card-lump',
        type: 'credit',
        cardId: 'card-a',
        date: '2026-12-10',
        amount: 10.01,
        description: 'Lump',
      }),
      makeTx({
        id: 'rec-big',
        date: '2026-12-10',
        amount: 19.99,
        description: 'Big Bill',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'float-1',
        date: '2026-12-11',
        amount: 0.1,
        description: 'Cent 1',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'float-2',
        date: '2026-12-11',
        amount: 0.2,
        description: 'Cent 2',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    const summary = aggregateUpcomingBills({
      transactions,
      creditCards: cards,
      today: '2026-12-09',
    });

    // On Dec 10: 19.99 first, then 10.01 ties broken by kind (card_due -> installment -> recurring)
    const dec10 = summary.items.filter((i) => i.dueDateKey === '2026-12-10');
    expect(dec10.map((i) => [i.kind, i.title, i.amount])).toEqual([
      ['recurring', 'Big Bill', 19.99],
      ['card_due', 'Card A', 10.01],
      ['installment', 'Alpha', 10.01],
      ['recurring', 'Beta', 10.01],
    ]);

    // 19.99 + 10.01 + 10.01 + 10.01 + 0.10 + 0.20 = 50.32 exact
    expect(summary.totalAmount).toBe(50.32);
  });

  it('is timezone-safe across YYYY-MM-DD, T00:00:00.000Z, and T12:00:00.000Z date inputs', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'd1',
        date: '2026-12-10',
        description: 'Plain date',
        amount: 100,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'd2',
        date: '2026-12-10T00:00:00.000Z',
        description: 'Midnight UTC',
        amount: 100,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'd3',
        date: '2026-12-10T12:00:00.000Z',
        description: 'Noon UTC',
        amount: 100,
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    const summary = aggregateUpcomingBills({
      transactions,
      today: '2026-12-09T00:00:00.000Z',
    });

    expect(summary.todayKey).toBe('2026-12-09');
    expect(summary.items.every((i) => i.dueDateKey === '2026-12-10' && i.daysUntil === 1)).toBe(
      true,
    );
  });

  it('ignores non-finite, non-positive, sub-cent, and unsafe-cent amounts in standalone bills and card rollups while keeping safe totals exact', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'card-safe', name: 'Safe Card', closingDay: null, dueDay: 15 }),
    ];

    const badAmounts = [NaN, Infinity, -Infinity, 0, -10, 0.001, 1e16, Number.MAX_SAFE_INTEGER];

    const transactions: Transaction[] = [
      ...badAmounts.map((amount, idx) =>
        makeTx({
          id: `bad-rec-${idx}`,
          date: '2026-12-10',
          amount,
          description: `Bad Rec ${idx}`,
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ),
      ...badAmounts.map((amount, idx) =>
        makeTx({
          id: `bad-inst-${idx}`,
          date: '2026-12-11',
          amount,
          description: `Bad Inst ${idx} (1/3)`,
          installmentGroupId: `bad-grp-${idx}`,
          installmentIndex: 1,
          installmentTotal: 3,
        }),
      ),
      ...badAmounts.map((amount, idx) =>
        makeTx({
          id: `bad-card-${idx}`,
          type: 'credit',
          cardId: 'card-safe',
          date: '2026-12-15',
          amount,
          description: `Bad Card ${idx}`,
        }),
      ),
      makeTx({
        id: 'good-rec',
        date: '2026-12-10',
        amount: 19.99,
        description: 'Good Rec',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'good-inst',
        date: '2026-12-11',
        amount: 10.01,
        description: 'Good Inst (1/2)',
        installmentGroupId: 'good-grp',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'good-card-1',
        type: 'credit',
        cardId: 'card-safe',
        date: '2026-12-15',
        amount: 0.1,
        description: 'Card Charge 1',
      }),
      makeTx({
        id: 'good-card-2',
        type: 'credit',
        cardId: 'card-safe',
        date: '2026-12-15',
        amount: 0.2,
        description: 'Card Charge 2',
      }),
    ];

    const summary = aggregateUpcomingBills({
      transactions,
      creditCards: cards,
      today: '2026-12-09',
    });

    expect(summary.items.map((i) => i.id)).toEqual([
      'recurring__good-rec',
      'installment__good-inst',
      'card_due__card-safe__2026-12-15',
    ]);

    const cardItem = summary.items.find((i) => i.kind === 'card_due');
    expect(cardItem?.amount).toBe(0.3);
    expect(cardItem?.statementChargeCount).toBe(2);

    // 19.99 + 10.01 + 0.30 = 30.30 exact integer cents
    expect(summary.totalAmount).toBe(30.3);
    expect(Number.isSafeInteger(Math.round(summary.totalAmount * 100))).toBe(true);
  });

  it('guards cumulative statementCents, totalCents, and sort comparator against cent overflow', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'card-big', name: 'Big Card', closingDay: null, dueDay: 12 }),
    ];
    // 5e13 -> 5e15 cents (individually safe < MAX_SAFE_INTEGER ~9.007e15, but 2x overflows 1e16)
    const bigSafeAmount = 50_000_000_000_000;
    const transactions: Transaction[] = [
      makeTx({
        id: 'card-big-1',
        type: 'credit',
        cardId: 'card-big',
        date: '2026-12-12',
        amount: bigSafeAmount,
        description: 'Big Card 1',
      }),
      makeTx({
        id: 'card-big-2',
        type: 'credit',
        cardId: 'card-big',
        date: '2026-12-12',
        amount: bigSafeAmount,
        description: 'Big Card 2',
      }),
      makeTx({
        id: 'rec-big-1',
        date: '2026-12-10',
        amount: bigSafeAmount,
        description: 'Big Rec 1',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'rec-small-1',
        date: '2026-12-10',
        amount: 25.5,
        description: 'Small Rec',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    const summary = aggregateUpcomingBills({
      transactions,
      creditCards: cards,
      today: '2026-12-09',
    });

    const dec10 = summary.items.filter((i) => i.dueDateKey === '2026-12-10');
    expect(dec10.map((i) => i.sourceId)).toEqual(['rec-big-1', 'rec-small-1']);

    const cardItem = summary.items.find((i) => i.kind === 'card_due');
    expect(cardItem?.amount).toBe(bigSafeAmount);
    expect(Number.isSafeInteger(Math.round((cardItem?.amount ?? 0) * 100))).toBe(true);
    expect(Number.isSafeInteger(Math.round(summary.totalAmount * 100))).toBe(true);
  });

  it('handles -0, 0.0049 vs 0.005 rounding threshold, MAX_SAFE_INTEGER/100 ceiling, and equal-amount tie-breaks', () => {
    const maxSafeAmount = Number.MAX_SAFE_INTEGER / 100; // 90071992547409.91 (IEEE-754 rounds to .90, *100 === MAX_SAFE_INTEGER)
    const oneCentOverSafe = maxSafeAmount + 0.01; // *100 === MAX_SAFE_INTEGER + 1 (unsafe)

    const cards: CreditCard[] = [
      makeCard({ id: 'card-empty', name: 'Empty Card', closingDay: null, dueDay: 12 }),
      makeCard({ id: 'card-tie', name: 'Tie Card', closingDay: null, dueDay: 10 }),
    ];

    const transactions: Transaction[] = [
      makeTx({
        id: 'neg-zero',
        date: '2026-12-12',
        amount: -0,
        description: 'Negative Zero',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'sub-half-cent',
        date: '2026-12-12',
        amount: 0.0049,
        description: 'Rounds to Zero',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'over-safe-ceiling',
        date: '2026-12-12',
        amount: oneCentOverSafe,
        description: 'Unsafe Ceiling',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'at-half-cent',
        date: '2026-12-12',
        amount: 0.005,
        description: 'Rounds to One Cent',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'at-safe-ceiling',
        date: '2026-12-13',
        amount: maxSafeAmount,
        description: 'Safe Ceiling',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'tie-rec',
        date: '2026-12-10',
        amount: 50,
        description: 'Alpha',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'tie-inst',
        date: '2026-12-10',
        amount: 50,
        description: 'Beta (1/2)',
        installmentGroupId: 'tie-grp',
        installmentIndex: 1,
        installmentTotal: 2,
      }),
      makeTx({
        id: 'tie-card-charge',
        type: 'credit',
        cardId: 'card-tie',
        date: '2026-12-10',
        amount: 50,
        description: 'Gamma',
      }),
    ];

    const summary = aggregateUpcomingBills({
      transactions,
      creditCards: cards,
      today: '2026-12-09',
    });

    // Equal 50.00 items on Dec 10 sort by KIND_PRIORITY: card_due -> installment -> recurring
    const dec10 = summary.items.filter((i) => i.dueDateKey === '2026-12-10');
    expect(dec10.map((i) => i.kind)).toEqual(['card_due', 'installment', 'recurring']);

    // Dec 12: 0.005 rounds to 0.01 and sorts ahead of empty card_due (0.00); -0, 0.0049, over-safe dropped
    const dec12 = summary.items.filter((i) => i.dueDateKey === '2026-12-12');
    expect(dec12.map((i) => i.id)).toEqual([
      'recurring__at-half-cent',
      'card_due__card-empty__2026-12-12',
    ]);
    expect(dec12[0].amount).toBe(0.01);
    expect(dec12[1].amount).toBe(0);

    // Dec 13: exact MAX_SAFE_INTEGER / 100 survives
    const dec13 = summary.items.filter((i) => i.dueDateKey === '2026-12-13');
    expect(dec13.map((i) => i.sourceId)).toEqual(['at-safe-ceiling']);
    expect(dec13[0].amount).toBe(maxSafeAmount);
    expect(Number.isSafeInteger(Math.round(summary.totalAmount * 100))).toBe(true);
  });

  it('includes overdue recurring bills within overdueWindowDays while keeping installments and cards forward-only', () => {
    const cards: CreditCard[] = [
      makeCard({ id: 'card-past', name: 'Past Due Card', closingDay: 1, dueDay: 6 }),
      makeCard({ id: 'card-today', name: 'Today Card', closingDay: null, dueDay: 9 }),
    ];

    const transactions: Transaction[] = [
      makeTx({
        id: 'rec-8d-ago',
        date: '2026-12-01',
        amount: 40,
        description: 'Too Old Recurring',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'rec-7d-ago',
        date: '2026-12-02',
        amount: 120,
        description: 'Internet',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'rec-2d-ago',
        date: '2026-12-07',
        amount: 85,
        description: 'Agua',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'rec-today',
        date: '2026-12-09',
        amount: 200,
        description: 'Luz',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'inst-past',
        date: '2026-12-06',
        amount: 150,
        description: 'Sofa (2/6)',
        installmentGroupId: 'grp-sofa',
        installmentIndex: 2,
        installmentTotal: 6,
      }),
      // Recurring credit charge rolled into card-past statement due Dec 6 -> must NOT leak as overdue standalone recurring
      makeTx({
        id: 'card-past-sub',
        type: 'credit',
        cardId: 'card-past',
        date: '2026-11-20',
        amount: 59.9,
        description: 'Streaming',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    // Default overdueWindowDays = 0 preserves existing forward-only behavior
    const defaultSummary = aggregateUpcomingBills({
      transactions,
      creditCards: cards,
      today: '2026-12-09',
    });
    expect(defaultSummary.overdueCount).toBe(0);
    expect(defaultSummary.dueTodayCount).toBe(2);
    expect(defaultSummary.needsAttentionCount).toBe(2);
    expect(defaultSummary.items.map((i) => i.id)).toEqual([
      'recurring__rec-today',
      'card_due__card-today__2026-12-09',
    ]);

    // With DEFAULT_OVERDUE_WINDOW_DAYS (7): includes Dec 2 (-7d) and Dec 7 (-2d) in ascending date order
    const withOverdue = aggregateUpcomingBills({
      transactions,
      creditCards: cards,
      today: '2026-12-09',
      overdueWindowDays: DEFAULT_OVERDUE_WINDOW_DAYS,
    });
    expect(withOverdue.overdueCount).toBe(2);
    expect(withOverdue.dueTodayCount).toBe(2);
    expect(withOverdue.needsAttentionCount).toBe(4);
    expect(withOverdue.items.map((i) => [i.sourceId ?? i.cardId, i.daysUntil, i.urgency])).toEqual([
      ['rec-7d-ago', -7, 'overdue'],
      ['rec-2d-ago', -2, 'overdue'],
      ['rec-today', 0, 'today'],
      ['card-today', 0, 'today'],
    ]);
    expect(withOverdue.totalAmount).toBe(405);
  });

  it('skips confirmed overdue and due-today recurring bills without suppressing future occurrences', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'weekly-bill',
        date: '2026-12-02', // Dec 2 (-7d), Dec 9 (0d), Dec 16 (+7d)
        amount: 50,
        description: 'Feira',
        isRecurring: true,
        recurringFrequency: 'weekly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'monthly-rent',
        date: '2026-12-07', // Dec 7 (-2d)
        amount: 1500,
        description: 'Aluguel',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
    ];

    const keyOverdueWeekly = makeBillConfirmationKey({
      kind: 'recurring',
      sourceId: 'weekly-bill',
      dueDateKey: '2026-12-02',
    });
    const keyTodayWeekly = makeBillConfirmationKey({
      kind: 'recurring',
      sourceId: 'weekly-bill',
      dueDateKey: '2026-12-09',
    });
    const keyFutureWeekly = makeBillConfirmationKey({
      kind: 'recurring',
      sourceId: 'weekly-bill',
      dueDateKey: '2026-12-16',
    });

    // Confirmed via Record
    const summaryRecord = aggregateUpcomingBills({
      transactions,
      today: '2026-12-09',
      overdueWindowDays: 7,
      confirmedBillKeys: {
        [keyOverdueWeekly]: '2026-12-09',
        [keyTodayWeekly]: '2026-12-09',
        // Future occurrence key should NOT suppress upcoming bills (> 0 daysUntil)
        [keyFutureWeekly]: '2026-12-09',
      },
    });
    expect(summaryRecord.items.map((i) => [i.sourceId, i.dueDateKey, i.urgency])).toEqual([
      ['monthly-rent', '2026-12-07', 'overdue'],
      ['weekly-bill', '2026-12-16', 'upcoming'],
      ['weekly-bill', '2026-12-23', 'upcoming'],
    ]);
    expect(summaryRecord.overdueCount).toBe(1);
    expect(summaryRecord.dueTodayCount).toBe(0);
    expect(summaryRecord.needsAttentionCount).toBe(1);

    // Confirmed via ReadonlySet
    const summarySet = aggregateUpcomingBills({
      transactions,
      today: '2026-12-09',
      overdueWindowDays: 7,
      confirmedBillKeys: new Set([
        keyOverdueWeekly,
        keyTodayWeekly,
        makeBillConfirmationKey({
          kind: 'recurring',
          sourceId: 'monthly-rent',
          dueDateKey: '2026-12-07',
        }),
      ]),
    });
    expect(summarySet.items.map((i) => [i.sourceId, i.dueDateKey])).toEqual([
      ['weekly-bill', '2026-12-16'],
      ['weekly-bill', '2026-12-23'],
    ]);
    expect(summarySet.overdueCount).toBe(0);
    expect(summarySet.needsAttentionCount).toBe(0);
  });
});

describe('confirmed_bills_v1 helpers', () => {
  it('builds deterministic confirmation keys with safe non-proto segments', () => {
    expect(CONFIRMED_BILLS_CONFIG_KEY).toBe('confirmed_bills_v1');
    expect(
      makeBillConfirmationKey({
        kind: 'recurring',
        sourceId: 'tx-42',
        dueDateKey: '2026-12-09',
      }),
    ).toBe('recurring:tx-42:2026-12-09');
    expect(
      makeBillConfirmationKey({
        kind: 'card_due',
        cardId: 'card-7',
        dueDateKey: '2026-12-15',
      }),
    ).toBe('card_due:card-7:2026-12-15');
    expect(
      makeBillConfirmationKey({
        kind: 'recurring',
        sourceId: '__proto__',
        dueDateKey: '2026-12-09',
      }),
    ).toBe('recurring:unknown:2026-12-09');
  });

  it('parses confirmed bills config safely and rejects prototype pollution, primitives, & invalid dates', () => {
    expect(parseConfirmedBillsConfig(null)).toEqual({});
    expect(parseConfirmedBillsConfig(undefined)).toEqual({});
    expect(parseConfirmedBillsConfig('')).toEqual({});
    expect(parseConfirmedBillsConfig('{bad json')).toEqual({});
    expect(parseConfirmedBillsConfig('["not-an-object"]')).toEqual({});
    expect(parseConfirmedBillsConfig('123')).toEqual({});
    expect(parseConfirmedBillsConfig('true')).toEqual({});
    expect(parseConfirmedBillsConfig('"2026-12-09"')).toEqual({});
    expect(parseConfirmedBillsConfig('null')).toEqual({});

    const raw = JSON.stringify({
      'recurring:tx-1:2026-12-09': '2026-12-09',
      'recurring:tx-leap:2024-02-29': '2024-02-29',
      'recurring:tx-2:2026-12-05': '2026-02-30', // invalid calendar date
      'recurring:tx-nonleap:2026-02-29': '2026-02-29', // non-leap year
      'recurring:tx-3:2026-12-05': 'not-a-date',
      constructor: '2026-12-09',
      prototype: '2026-12-09',
    });
    const withProto = `{"__proto__":"2026-12-09",${raw.slice(1)}`;
    const parsed = parseConfirmedBillsConfig(withProto);
    expect(parsed).toEqual({
      'recurring:tx-1:2026-12-09': '2026-12-09',
      'recurring:tx-leap:2024-02-29': '2024-02-29',
    });
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'prototype')).toBe(false);
  });

  it('serializes confirmed bills deterministically with sorted keys and strict < prune boundary', () => {
    const serialized = serializeConfirmedBillsConfig(
      {
        'recurring:b:2026-12-09': '2026-12-09',
        'recurring:exact:2026-09-10': '2026-09-10', // equal to cutoff -> KEPT
        'recurring:before:2026-09-09': '2026-09-09', // strictly before cutoff -> PRUNED
        'recurring:a:2026-12-05': '2026-12-05',
        'recurring:old:2026-08-01': '2026-08-01',
        'recurring:bad:2026-12-09': '2026-02-30',
        constructor: '2026-12-09',
      },
      '2026-09-10',
    );
    expect(serialized).toBe(
      '{"recurring:a:2026-12-05":"2026-12-05","recurring:b:2026-12-09":"2026-12-09","recurring:exact:2026-09-10":"2026-09-10"}',
    );

    // Invalid cutoff does not prune valid entries
    const noPrune = serializeConfirmedBillsConfig(
      { 'recurring:old:2026-01-01': '2026-01-01' },
      '2026-02-30',
    );
    expect(noPrune).toBe('{"recurring:old:2026-01-01":"2026-01-01"}');
  });

  it('handles extreme overdueWindowDays, leap-year/month-end rollovers, and deletedAt truthiness', () => {
    const leapTransactions: Transaction[] = [
      makeTx({
        id: 'leap-bill',
        date: '2024-02-29',
        amount: 99,
        description: 'Leap Day Bill',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({
        id: 'empty-deleted',
        date: '2024-03-01',
        amount: 50,
        description: 'Active Empty DeletedAt',
        isRecurring: true,
        recurringFrequency: 'monthly',
        deletedAt: '',
      }),
      makeTx({
        id: 'whitespace-deleted',
        date: '2024-03-01',
        amount: 40,
        description: 'Active Whitespace DeletedAt',
        isRecurring: true,
        recurringFrequency: 'monthly',
        deletedAt: '   ',
      }),
      makeTx({
        id: 'actually-deleted',
        date: '2024-03-01',
        amount: 75,
        description: 'Deleted Bill',
        isRecurring: true,
        recurringFrequency: 'monthly',
        deletedAt: '2024-03-01T10:00:00.000Z',
      }),
    ];

    const leapSummary = aggregateUpcomingBills({
      transactions: leapTransactions,
      today: '2024-03-02',
      overdueWindowDays: 7,
    });
    expect(leapSummary.items.map((i) => [i.sourceId, i.dueDateKey, i.daysUntil, i.urgency])).toEqual([
      ['leap-bill', '2024-02-29', -2, 'overdue'],
      ['empty-deleted', '2024-03-01', -1, 'overdue'],
      ['whitespace-deleted', '2024-03-01', -1, 'overdue'],
    ]);
    expect(leapSummary.overdueCount).toBe(3);

    // Non-leap month-end rollover: Feb 28 -> Mar 2 (-2d)
    const nonLeapSummary = aggregateUpcomingBills({
      transactions: [
        makeTx({
          id: 'feb-end',
          date: '2026-02-28',
          amount: 120,
          description: 'Feb End Bill',
          isRecurring: true,
          recurringFrequency: 'monthly',
        }),
      ],
      today: '2026-03-02',
      overdueWindowDays: 7,
    });
    expect(nonLeapSummary.items.map((i) => [i.sourceId, i.dueDateKey, i.daysUntil])).toEqual([
      ['feb-end', '2026-02-28', -2],
    ]);

    // Negative, NaN, Infinity, -Infinity normalize to 0 (forward-only)
    for (const badOverdue of [-5, NaN, Infinity, -Infinity]) {
      const s = aggregateUpcomingBills({
        transactions: leapTransactions,
        today: '2024-03-02',
        overdueWindowDays: badOverdue,
      });
      expect(s.overdueCount).toBe(0);
      expect(s.items).toEqual([]);
    }

    // Huge overdueWindowDays (1e9, MAX_SAFE_INTEGER) is safely capped without Invalid Date
    const hugeSummary = aggregateUpcomingBills({
      transactions: leapTransactions,
      today: '2024-03-02',
      overdueWindowDays: Number.MAX_SAFE_INTEGER,
    });
    expect(hugeSummary.overdueCount).toBe(3);
    expect(hugeSummary.todayKey).toBe('2024-03-02');
  });
});
