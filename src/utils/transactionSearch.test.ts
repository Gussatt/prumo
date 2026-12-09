import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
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
});
