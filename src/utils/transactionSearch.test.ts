import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { formatTagFilterToken } from './searchFilterParser';
import { normalizeSearchText, searchTransactions } from './transactionSearch';

const makeTx = (overrides: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1',
  amount: 50,
  type: 'daily',
  date: '2026-05-10',
  tagId: '',
  isRecurring: false,
  description: 'Almoço',
  ...overrides,
});

const sampleTags: Tag[] = [
  {
    id: 'tag-food',
    name: 'Alimentação',
    color: '#F59E0B',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: false,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-home',
    name: 'Moradia',
    color: '#3B82F6',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: false,
    calcCustoVida: true,
    calcDiarioMedio: false,
  },
];

const sampleCards: CreditCard[] = [
  {
    id: 'card-nu',
    name: 'Nubank Ultravioleta',
    closingDay: 5,
    dueDay: 12,
    color: '#8B5CF6',
  },
];

describe('normalizeSearchText', () => {
  it('trims, lowercases, and strips diacritics', () => {
    expect(normalizeSearchText('  Café da Manhã — Pão  ')).toBe('cafe da manha — pao');
    expect(normalizeSearchText('ALIMENTAÇÃO')).toBe('alimentacao');
    expect(normalizeSearchText('   ')).toBe('');
  });
});

describe('searchTransactions', () => {
  it('returns empty array for empty or whitespace query', () => {
    const txs = [makeTx({ id: 'tx-1', description: 'Café da manhã' })];
    expect(
      searchTransactions({ query: '', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);
    expect(
      searchTransactions({ query: '   \t\n ', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);
  });

  it('matches descriptions case- and accent-insensitively', () => {
    const txs = [
      makeTx({ id: 'tx-cafe', description: 'Café da manhã', amount: 18.5, date: '2026-05-12' }),
      makeTx({ id: 'tx-uber', description: 'Uber centro', amount: 24, date: '2026-05-11' }),
    ];

    const hits = searchTransactions({
      query: 'cafe',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });

    expect(hits).toHaveLength(1);
    expect(hits[0].transaction.id).toBe('tx-cafe');
  });

  it('matches tag names, credit card names, type keywords, and formatted or raw amounts', () => {
    const txs = [
      makeTx({
        id: 'tx-food',
        description: 'Padaria',
        amount: 33.33,
        type: 'daily',
        tagId: 'tag-food',
        date: '2026-05-01',
      }),
      makeTx({
        id: 'tx-card',
        description: 'Assinatura',
        amount: 150,
        type: 'credit',
        cardId: 'card-nu',
        date: '2026-05-02',
      }),
      makeTx({
        id: 'tx-income',
        description: 'Salário',
        amount: 5000,
        type: 'income',
        date: '2026-05-03',
      }),
    ];

    // Tag name (accent-insensitive)
    const tagHits = searchTransactions({
      query: 'alimentacao',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });
    expect(tagHits.map((h) => h.transaction.id)).toEqual(['tx-food']);
    expect(tagHits[0].tagName).toBe('Alimentação');
    expect(tagHits[0].tagColor).toBe('#F59E0B');

    // Credit card name
    const cardHits = searchTransactions({
      query: 'nubank',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });
    expect(cardHits.map((h) => h.transaction.id)).toEqual(['tx-card']);
    expect(cardHits[0].cardName).toBe('Nubank Ultravioleta');

    // Comma decimal amount
    const commaAmountHits = searchTransactions({
      query: '33,33',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });
    expect(commaAmountHits.map((h) => h.transaction.id)).toEqual(['tx-food']);

    // Raw integer amount
    const rawAmountHits = searchTransactions({
      query: '150',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });
    expect(rawAmountHits.map((h) => h.transaction.id)).toEqual(['tx-card']);

    // Type keywords (PT and EN) + multi-token
    const typeHits = searchTransactions({
      query: 'cartao ultravioleta',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });
    expect(typeHits.map((h) => h.transaction.id)).toEqual(['tx-card']);

    const enTypeHits = searchTransactions({
      query: 'income',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });
    expect(enTypeHits.map((h) => h.transaction.id)).toEqual(['tx-income']);
  });

  it('excludes virtual-* rows and sorts hits by date descending capped at limit', () => {
    const txs = [
      makeTx({ id: 'virtual-2026-05-20', description: 'Café virtual', date: '2026-05-20' }),
      makeTx({ id: 'tx-old', description: 'Café antigo', date: '2026-04-01' }),
      makeTx({ id: 'tx-mid-a', description: 'Café meio A', date: '2026-05-10' }),
      makeTx({ id: 'tx-mid-b', description: 'Café meio B', date: '2026-05-10' }),
      makeTx({ id: 'tx-new', description: 'Café novo', date: new Date(2026, 4, 18, 12, 0, 0) }),
    ];

    const hits = searchTransactions({
      query: 'cafe',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
      limit: 3,
    });

    expect(hits.map((h) => h.transaction.id)).toEqual(['tx-new', 'tx-mid-b', 'tx-mid-a']);
  });

  it('filters by all 5 amount operators in integer cents with PT/EN decimals and ranges', () => {
    const txs = [
      makeTx({ id: 'tx-1999', description: 'Snack', amount: 19.99, date: '2026-05-01' }),
      makeTx({ id: 'tx-50', description: 'Coffee', amount: 50, date: '2026-05-02' }),
      makeTx({ id: 'tx-12050', description: 'Dinner', amount: 120.5, date: '2026-05-03' }),
      makeTx({ id: 'tx-120050', description: 'Rent', amount: 1200.5, date: '2026-05-04' }),
    ];

    const gt = searchTransactions({ query: '>120,50', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(gt.map((h) => h.transaction.id)).toEqual(['tx-120050']);

    const gte = searchTransactions({ query: '>=120.50', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(gte.map((h) => h.transaction.id)).toEqual(['tx-120050', 'tx-12050']);

    const lt = searchTransactions({ query: '<50', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(lt.map((h) => h.transaction.id)).toEqual(['tx-1999']);

    const lte = searchTransactions({ query: '<=R$50', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(lte.map((h) => h.transaction.id)).toEqual(['tx-50', 'tx-1999']);

    const eqCents = searchTransactions({ query: '=19.99', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(eqCents.map((h) => h.transaction.id)).toEqual(['tx-1999']);

    const eqPtBr = searchTransactions({ query: '=1.200,50', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(eqPtBr.map((h) => h.transaction.id)).toEqual(['tx-120050']);

    const eqEn = searchTransactions({ query: '=1,200.50', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(eqEn.map((h) => h.transaction.id)).toEqual(['tx-120050']);

    const range = searchTransactions({ query: '>=50 <=200', transactions: txs, tags: sampleTags, creditCards: sampleCards });
    expect(range.map((h) => h.transaction.id)).toEqual(['tx-12050', 'tx-50']);
  });

  it('filters by type: PT/EN/accented aliases and returns empty for unknown type:foo', () => {
    const txs = [
      makeTx({ id: 'tx-in', type: 'income', description: 'Salário', date: '2026-05-01' }),
      makeTx({ id: 'tx-exp', type: 'expense', description: 'Aluguel', date: '2026-05-02' }),
      makeTx({ id: 'tx-day', type: 'daily', description: 'Café', date: '2026-05-03' }),
      makeTx({ id: 'tx-sav', type: 'savings', description: 'Reserva', date: '2026-05-04' }),
      makeTx({ id: 'tx-crd', type: 'credit', description: 'Fatura', date: '2026-05-05' }),
    ];

    expect(
      searchTransactions({ query: 'type:cartão', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-crd']);

    expect(
      searchTransactions({ query: 'type:saída', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-exp']);

    expect(
      searchTransactions({ query: 'type:poupança', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-sav']);

    expect(
      searchTransactions({ query: 'type:salário', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-in']);

    expect(
      searchTransactions({ query: 'type:diário', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-day']);

    expect(
      searchTransactions({ query: 'type:foo', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);
  });

  it('filters by tag: single/quoted and untagged including orphaned deleted tagId', () => {
    const extraTags: Tag[] = [
      ...sampleTags,
      {
        id: 'tag-out',
        name: 'Alimentação Fora',
        color: '#EF4444',
        calcSaldos: true,
        calcPerformance: true,
        calcEconomizado: false,
        calcCustoVida: true,
        calcDiarioMedio: true,
      },
    ];
    const txs = [
      makeTx({ id: 'tx-tagged', tagId: 'tag-out', description: 'Restaurante', date: '2026-05-01' }),
      makeTx({ id: 'tx-home', tagId: 'tag-home', description: 'Luz', date: '2026-05-02' }),
      makeTx({ id: 'tx-empty-tag', tagId: '', description: 'Pix sem tag', date: '2026-05-03' }),
      makeTx({ id: 'tx-orphan-tag', tagId: 'tag-deleted-999', description: 'Orphaned tag tx', date: '2026-05-04' }),
    ];

    expect(
      searchTransactions({ query: 'tag:"alimentacao fora"', transactions: txs, tags: extraTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-tagged']);

    expect(
      searchTransactions({ query: 'tag:morad', transactions: txs, tags: extraTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-home']);

    expect(
      searchTransactions({ query: 'untagged', transactions: txs, tags: extraTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-orphan-tag', 'tx-empty-tag']);

    expect(
      searchTransactions({ query: 'sem-tag', transactions: txs, tags: extraTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-orphan-tag', 'tx-empty-tag']);
  });

  it('filters by month:YYYY-MM timezone-safely and returns empty for invalid months', () => {
    const txs = [
      makeTx({ id: 'tx-apr-end', description: 'Abril fim', date: '2026-04-30T23:59:59.000Z' }),
      makeTx({ id: 'tx-may-start', description: 'Maio inicio', date: '2026-05-01T00:05:00.000Z' }),
      makeTx({ id: 'tx-may-end', description: 'Maio fim', date: '2026-05-31T23:59:59.000Z' }),
      makeTx({ id: 'tx-jun-start', description: 'Junho inicio', date: '2026-06-01T00:05:00.000Z' }),
    ];

    expect(
      searchTransactions({ query: 'month:2026-05', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-may-end', 'tx-may-start']);

    expect(
      searchTransactions({ query: 'month:2026-13', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);
  });

  it('supports quoted phrases, combined structured+text queries, and incomplete trailing operators', () => {
    const txs = [
      makeTx({
        id: 'tx-match',
        description: 'Café da manhã especial',
        amount: 85.5,
        type: 'credit',
        tagId: 'tag-food',
        cardId: 'card-nu',
        date: '2026-05-15',
      }),
      makeTx({
        id: 'tx-wrong-order',
        description: 'Manhã com café',
        amount: 85.5,
        type: 'credit',
        tagId: 'tag-food',
        cardId: 'card-nu',
        date: '2026-05-15',
      }),
      makeTx({
        id: 'tx-too-small',
        description: 'Café da manhã simples',
        amount: 20,
        type: 'credit',
        tagId: 'tag-food',
        cardId: 'card-nu',
        date: '2026-05-15',
      }),
    ];

    const combined = searchTransactions({
      query: 'type:credit tag:alimentacao >=50 <=100 month:2026-05 "cafe da manha" nubank',
      transactions: txs,
      tags: sampleTags,
      creditCards: sampleCards,
    });
    expect(combined.map((h) => h.transaction.id)).toEqual(['tx-match']);

    // Incomplete trailing operators should not flash empty results for existing terms
    for (const trailing of ['"cafe da manha" >', '"cafe da manha" type:', '"cafe da manha" tag:', '"cafe da manha" month:2026-']) {
      const hits = searchTransactions({
        query: trailing,
        transactions: txs,
        tags: sampleTags,
        creditCards: sampleCards,
      });
      expect(hits.map((h) => h.transaction.id)).toEqual(['tx-too-small', 'tx-match']);
    }
  });

  it('handles contradictory bounds, float-cent precision, zero/negative/non-finite, and overflow amounts', () => {
    const txs = [
      makeTx({ id: 'tx-zero', description: 'Zero', amount: 0, date: '2026-05-01' }),
      makeTx({ id: 'tx-float', description: 'Float sum', amount: 0.1 + 0.2, date: '2026-05-02' }),
      makeTx({ id: 'tx-ten', description: 'Ten ten', amount: 10.1, date: '2026-05-03' }),
      makeTx({ id: 'tx-neg', description: 'Negative', amount: -50, date: '2026-05-04' }),
      makeTx({ id: 'tx-inf', description: 'Infinity', amount: Number.POSITIVE_INFINITY, date: '2026-05-05' }),
      makeTx({ id: 'tx-big', description: 'Big', amount: 250, date: '2026-05-06' }),
    ];

    expect(
      searchTransactions({ query: '>200 <50', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);

    expect(
      searchTransactions({ query: '=0.30', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-float']);

    expect(
      searchTransactions({ query: '=10.10', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-ten']);

    expect(
      searchTransactions({ query: '<=0', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-inf', 'tx-zero']);

    expect(
      searchTransactions({ query: '<0', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);

    expect(
      searchTransactions({ query: '=50', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-neg']);

    expect(
      searchTransactions({ query: '>100', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-big']);

    for (const invalidAmount of ['>1e16', '>99999999999999', '>-50']) {
      expect(
        searchTransactions({ query: invalidAmount, transactions: txs, tags: sampleTags, creditCards: sampleCards }),
        invalidAmount,
      ).toEqual([]);
    }
  });

  it('treats soft-deleted tags as untagged, hides soft-deleted cards, and returns empty for prototype type keys', () => {
    const tagsWithDeleted: Tag[] = [
      ...sampleTags,
      {
        id: 'tag-soft-del',
        name: 'Antiga',
        color: '#9CA3AF',
        calcSaldos: true,
        calcPerformance: true,
        calcEconomizado: false,
        calcCustoVida: true,
        calcDiarioMedio: true,
        deletedAt: '2026-05-01T00:00:00.000Z',
      },
    ];
    const cardsWithDeleted: CreditCard[] = [
      ...sampleCards,
      {
        id: 'card-soft-del',
        name: 'Cartão Antigo',
        closingDay: 1,
        dueDay: 10,
        color: '#6B7280',
        deletedAt: '2026-05-01T00:00:00.000Z',
      },
    ];
    const txs = [
      makeTx({ id: 'tx-soft-tag', tagId: 'tag-soft-del', cardId: 'card-soft-del', description: 'Compra antiga', date: '2026-05-02' }),
      makeTx({ id: 'tx-active-tag', tagId: 'tag-food', description: 'Padaria', date: '2026-05-03' }),
    ];

    const untaggedHits = searchTransactions({
      query: 'semtag',
      transactions: txs,
      tags: tagsWithDeleted,
      creditCards: cardsWithDeleted,
    });
    expect(untaggedHits.map((h) => h.transaction.id)).toEqual(['tx-soft-tag']);
    expect(untaggedHits[0].tagName).toBe('');
    expect(untaggedHits[0].cardName).toBe('');

    expect(
      searchTransactions({
        query: 'tag:antiga',
        transactions: txs,
        tags: tagsWithDeleted,
        creditCards: cardsWithDeleted,
      }),
    ).toEqual([]);

    expect(
      searchTransactions({
        query: 'cartao antigo',
        transactions: txs,
        tags: tagsWithDeleted,
        creditCards: cardsWithDeleted,
      }),
    ).toEqual([]);

    for (const protoQuery of ['type:toString', 'type:constructor', 'type:__proto__', 'sem-tag tag:alimentacao']) {
      expect(
        searchTransactions({
          query: protoQuery,
          transactions: txs,
          tags: tagsWithDeleted,
          creditCards: cardsWithDeleted,
        }),
        protoQuery,
      ).toEqual([]);
    }
  });

  it('uses OR semantics for multiple type: and month: filters while keeping AND across kinds, invalid=empty, and incomplete trailing month', () => {
    const txs = [
      makeTx({ id: 'tx-crd-dec', type: 'credit', amount: 200, date: '2026-12-10', tagId: 'tag-food', description: 'Jantar' }),
      makeTx({ id: 'tx-inc-dec', type: 'income', amount: 5000, date: '2026-12-05', description: 'Salário' }),
      makeTx({ id: 'tx-exp-dec', type: 'expense', amount: 1500, date: '2026-12-08', tagId: 'tag-home', description: 'Aluguel' }),
      makeTx({ id: 'tx-crd-oct', type: 'credit', amount: 300, date: '2026-10-12', tagId: 'tag-food', description: 'Mercado' }),
      makeTx({ id: 'tx-day-nov', type: 'daily', amount: 40, date: '2026-11-03', tagId: 'tag-food', description: 'Café' }),
    ];

    // OR for type: (credit | daily and credit | income)
    expect(
      searchTransactions({ query: 'type:credit type:daily', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-crd-dec', 'tx-day-nov', 'tx-crd-oct']);
    expect(
      searchTransactions({ query: 'type:credit type:income', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-crd-dec', 'tx-inc-dec', 'tx-crd-oct']);

    // OR for month: (nov | dec and oct | dec)
    expect(
      searchTransactions({ query: 'month:2026-11 month:2026-12', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-crd-dec', 'tx-exp-dec', 'tx-inc-dec', 'tx-day-nov']);
    expect(
      searchTransactions({ query: 'month:2026-10 month:2026-12', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-crd-dec', 'tx-exp-dec', 'tx-inc-dec', 'tx-crd-oct']);

    // Combined AND across kinds (type OR) AND (month OR) AND (amount AND) AND (tag AND)
    expect(
      searchTransactions({
        query: 'type:credit type:income month:2026-10 month:2026-12 >=250 <=1000 tag:alimentacao',
        transactions: txs,
        tags: sampleTags,
        creditCards: sampleCards,
      }).map((h) => h.transaction.id),
    ).toEqual(['tx-crd-oct']);

    // Multiple tag: filters keep AND semantics (.every)
    expect(
      searchTransactions({
        query: 'tag:alimentacao tag:moradia',
        transactions: txs,
        tags: sampleTags,
        creditCards: sampleCards,
      }),
    ).toEqual([]);
    expect(
      searchTransactions({
        query: 'tag:alimen tag:acao',
        transactions: txs,
        tags: sampleTags,
        creditCards: sampleCards,
      }).map((h) => h.transaction.id),
    ).toEqual(['tx-crd-dec', 'tx-day-nov', 'tx-crd-oct']);

    // Invalid token alongside valid token returns []
    expect(
      searchTransactions({ query: 'type:credit type:invalid', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);
    expect(
      searchTransactions({ query: 'month:2026-12 month:2026-13', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);

    // Incomplete trailing month keeps matching valid Dec entries, non-trailing incomplete returns []
    expect(
      searchTransactions({ query: 'month:2026-12 month:2026-', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-crd-dec', 'tx-exp-dec', 'tx-inc-dec']);
    expect(
      searchTransactions({ query: 'month:2026-12 month:2026- cafe', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);
  });

  it('matches tags containing both double and single quotes when formatted via formatTagFilterToken', () => {
    const weirdTag: Tag = {
      id: 'tag-weird',
      name: 'foo "bar baz" \'qux\'',
      color: '#F59E0B',
      calcSaldos: true,
      calcPerformance: true,
      calcEconomizado: false,
      calcCustoVida: true,
      calcDiarioMedio: true,
    };
    const txs = [
      makeTx({ id: 'tx-weird', tagId: 'tag-weird', description: 'Weird tag item', date: '2026-12-01' }),
      makeTx({ id: 'tx-other', tagId: 'tag-food', description: 'Other item', date: '2026-12-02' }),
    ];

    const query = `${formatTagFilterToken(weirdTag.name)} `;
    expect(
      searchTransactions({
        query,
        transactions: txs,
        tags: [...sampleTags, weirdTag],
        creditCards: sampleCards,
      }).map((h) => h.transaction.id),
    ).toEqual(['tx-weird']);
  });

  it('handles UTC midnight, end-of-month, -03:00 offsets, invalid dates, and limit:0 under TZ=America/Sao_Paulo', () => {
    const txs = [
      makeTx({ id: 'tx-apr-br', description: 'Abril BR', date: '2026-04-30T23:59:59-03:00' }),
      makeTx({ id: 'tx-apr-z', description: 'Abril Z', date: '2026-04-30T23:59:59.999Z' }),
      makeTx({ id: 'tx-may-z0', description: 'Maio Z0', date: '2026-05-01T00:00:00.000Z' }),
      makeTx({ id: 'tx-may-br', description: 'Maio BR', date: '2026-05-01T00:30:00-03:00' }),
      makeTx({ id: 'tx-may-end-br', description: 'Maio fim BR', date: '2026-05-31T23:59:59-03:00' }),
      makeTx({ id: 'tx-jun-z0', description: 'Junho Z0', date: '2026-06-01T00:00:00.000Z' }),
      makeTx({ id: 'tx-bad-date', description: 'Bad date', date: 'not-a-date' }),
    ];

    expect(
      searchTransactions({ query: 'month:2026-05', transactions: txs, tags: sampleTags, creditCards: sampleCards })
        .map((h) => h.transaction.id),
    ).toEqual(['tx-may-end-br', 'tx-may-z0', 'tx-may-br']);

    expect(
      searchTransactions({ query: 'month:2026-00', transactions: txs, tags: sampleTags, creditCards: sampleCards }),
    ).toEqual([]);

    expect(
      searchTransactions({ query: 'month:2026-05', transactions: txs, tags: sampleTags, creditCards: sampleCards, limit: 0 }),
    ).toEqual([]);
  });
});
