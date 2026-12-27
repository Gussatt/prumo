import { describe, it, expect } from 'vitest';
import type { Transaction } from '../db/db';
import type { KeywordEntry } from './autoTag';
import {
  buildRetroactiveTagUndoSnapshot,
  computeTagSuggestions,
  countMatchingUntagged,
  extractMerchantKeyword,
} from './tagSuggestions';

function makeTx(overrides: Partial<Transaction> & { id: string }): Transaction {
  return {
    amount: 10,
    type: 'daily',
    date: '2026-05-10T12:00:00.000Z',
    description: 'Merchant',
    tagId: '',
    isRecurring: false,
    ...overrides,
  };
}

describe('extractMerchantKeyword', () => {
  it('strips installment suffixes and leading noise prefixes', () => {
    expect(extractMerchantKeyword('PIX UBER *TRIP (1/3)')).toBe('uber');
    expect(extractMerchantKeyword('Compra Padaria Estrela (2/6)')).toBe('padaria');
    expect(extractMerchantKeyword('Pagto Spotify 12/05')).toBe('spotify');
    expect(extractMerchantKeyword('PAG*PADARIA CENTRAL')).toBe('padaria');
    expect(extractMerchantKeyword('MP *MERCADOLIVRE')).toBe('mercadolivre');
    expect(extractMerchantKeyword('PG *NETFLIX.COM')).toBe('netflix');
    expect(extractMerchantKeyword('DEB VIVO FIBRA')).toBe('vivo');
    expect(extractMerchantKeyword('PIX - COMPRA *IFOOD')).toBe('ifood');
  });

  it('does not corrupt legitimate merchant words starting like prefixes', () => {
    expect(extractMerchantKeyword('Pixel Art Studio')).toBe('pixel');
    expect(extractMerchantKeyword('Compras Club')).toBe('compras');
    expect(extractMerchantKeyword('Pagarme Loja')).toBe('pagarme');
  });

  it('strips diacritics, punctuation, dates, times, and standalone numbers', () => {
    expect(extractMerchantKeyword('Café São João 14/05/2026 14:30')).toBe('cafe');
    expect(extractMerchantKeyword('Pão de Açúcar 2026-05-14')).toBe('pao');
    expect(extractMerchantKeyword('Pagto Enel 05/2026')).toBe('enel');
    expect(extractMerchantKeyword('99 *CORRIDA 12345')).toBe('corrida');
  });

  it('enforces minimum length of 3 chars and handles empty or numeric-only inputs', () => {
    expect(extractMerchantKeyword('')).toBe('');
    expect(extractMerchantKeyword('AB CD 12')).toBe('');
    expect(extractMerchantKeyword('123456 12/05/2026')).toBe('');
    expect(extractMerchantKeyword('Pix 15/04 09:00')).toBe('');
    expect(extractMerchantKeyword(undefined as unknown as string)).toBe('');
  });
});

describe('computeTagSuggestions', () => {
  const tags = [{ id: 'tag-transporte' }, { id: 'tag-alimentacao' }];

  it('clusters untagged raw DB rows and skips virtual, occurrence, deleted, and tagged rows', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', description: 'PIX UBER *TRIP', amount: 18.4, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'tx-2', description: 'Compra Uber Eats (1/2)', amount: 42.1, date: '2026-05-12T12:00:00.000Z' }),
      // Orphaned/deleted tagId should still count as untagged
      makeTx({ id: 'tx-3', description: 'Uber *Airport', tagId: 'deleted-tag-id', amount: 55.5, date: '2026-05-08T12:00:00.000Z' }),
      // Already validly tagged -> excluded
      makeTx({ id: 'tx-tagged', description: 'Uber *Work', tagId: 'tag-transporte', amount: 30 }),
      // Virtual / expanded occurrences / soft-deleted -> excluded
      makeTx({ id: 'virtual-daily-1', description: 'Uber Virtual', amount: 10 }),
      makeTx({ id: 'tx-rec__occ_2026-05-15', description: 'Uber Occurrence', amount: 10 }),
      makeTx({ id: 'tx-del', description: 'Uber Deleted', deletedAt: '2026-05-11T00:00:00.000Z', amount: 10 }),
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords: [],
    });

    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toEqual({
      keyword: 'uber',
      displayMerchant: 'Uber',
      count: 3,
      totalAmount: 116,
      lastDateKey: '2026-05-12',
      transactionIds: ['tx-1', 'tx-2', 'tx-3'],
      sampleDescriptions: ['PIX UBER *TRIP', 'Compra Uber Eats (1/2)', 'Uber *Airport'],
      matchedExistingTagId: null,
    });
  });

  it('avoids floating point precision drift by summing in integer cents', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-a', description: 'Padaria A', amount: 0.1 }),
      makeTx({ id: 'tx-b', description: 'Padaria B', amount: 0.2 }),
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords: [],
    });

    expect(clusters[0]?.totalAmount).toBe(0.3);
  });

  it('surfaces matchedExistingTagId via findMatchingTagId for instant 1-tap backfill', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', description: 'PIX UBER *TRIP', amount: 25 }),
      makeTx({ id: 'tx-2', description: 'Uber *City', amount: 15 }),
      makeTx({ id: 'tx-3', description: 'Supermercado Dia', amount: 120 }),
      makeTx({ id: 'tx-4', description: 'Supermercado Dia Centro', amount: 80 }),
    ];

    const tagKeywords: KeywordEntry[] = [
      { tagId: 'tag-transporte', keyword: 'uber' },
      { tagId: 'tag-alimentacao', keyword: 'supermercado dia' },
      { tagId: 'ghost-tag', keyword: 'padaria' },
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords,
    });

    const uber = clusters.find((c) => c.keyword === 'uber');
    const supermercado = clusters.find((c) => c.keyword === 'supermercado');
    expect(uber?.matchedExistingTagId).toBe('tag-transporte');
    expect(supermercado?.matchedExistingTagId).toBe('tag-alimentacao');
  });

  it('respects default minCount (2) and limit (6), and sorts by count DESC, totalAmount DESC, lastDateKey DESC, displayMerchant ASC', () => {
    const transactions: Transaction[] = [
      // alpha: count 3, total 100
      makeTx({ id: 'a1', description: 'Alpha 1', amount: 50, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'a2', description: 'Alpha 2', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      makeTx({ id: 'a3', description: 'Alpha 3', amount: 25, date: '2026-05-03T12:00:00.000Z' }),
      // beta: count 2, total 200, lastDate 2026-05-05
      makeTx({ id: 'b1', description: 'Beta 1', amount: 100, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'b2', description: 'Beta 2', amount: 100, date: '2026-05-05T12:00:00.000Z' }),
      // gamma: count 2, total 200, lastDate 2026-05-10 (wins tie over beta by lastDateKey DESC)
      makeTx({ id: 'g1', description: 'Gamma 1', amount: 100, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'g2', description: 'Gamma 2', amount: 100, date: '2026-05-10T12:00:00.000Z' }),
      // zeta & delta: count 2, total 50, lastDate 2026-05-02 (Delta before Zeta ASC)
      makeTx({ id: 'z1', description: 'Zeta 1', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      makeTx({ id: 'z2', description: 'Zeta 2', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      makeTx({ id: 'd1', description: 'Delta 1', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      makeTx({ id: 'd2', description: 'Delta 2', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      // epsilon & omega: count 2, total 10
      makeTx({ id: 'e1', description: 'Epsilon 1', amount: 5, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'e2', description: 'Epsilon 2', amount: 5, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'o1', description: 'Omega 1', amount: 2, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'o2', description: 'Omega 2', amount: 2, date: '2026-05-01T12:00:00.000Z' }),
      // single occurrence: count 1 -> filtered out by default minCount: 2
      makeTx({ id: 's1', description: 'SingleMerchant', amount: 999 }),
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords: [],
    });

    expect(clusters.map((c) => c.keyword)).toEqual([
      'alpha',
      'gamma',
      'beta',
      'delta',
      'zeta',
      'epsilon',
    ]);
  });
});

describe('buildRetroactiveTagUndoSnapshot', () => {
  it('captures createdKeywordId and previous tagId (or null) per target row', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', tagId: '' }),
      makeTx({ id: 'tx-2', tagId: 'orphaned-tag' }),
      makeTx({ id: 'virtual-1', tagId: 'tag-1' }),
    ];

    const snapshot = buildRetroactiveTagUndoSnapshot(
      transactions,
      ['tx-1', 'tx-2', 'tx-1', 'tx-missing'],
      'kw-123',
    );

    expect(snapshot).toEqual({
      createdKeywordId: 'kw-123',
      entries: [
        { id: 'tx-1', tagId: null },
        { id: 'tx-2', tagId: 'orphaned-tag' },
        { id: 'tx-missing', tagId: null },
      ],
    });
  });
});

describe('countMatchingUntagged', () => {
  it('counts raw untagged rows matching keyword diacritic- and case-insensitively', () => {
    const validTagIds = new Set(['tag-food']);
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', description: 'Café da Esquina', tagId: '' }),
      makeTx({ id: 'tx-2', description: 'PIX CAFE CENTRAL', tagId: 'deleted-tag' }),
      makeTx({ id: 'tx-3', description: 'Cafezinho', tagId: 'tag-food' }),
      makeTx({ id: 'virtual-cafe', description: 'Cafe virtual', tagId: '' }),
      makeTx({ id: 'tx-4__occ_2026-05-01', description: 'Cafe occ', tagId: '' }),
      makeTx({ id: 'tx-5', description: 'Cafe deletado', tagId: '', deletedAt: '2026-05-01T00:00:00.000Z' }),
    ];

    expect(countMatchingUntagged(transactions, validTagIds, 'cafe')).toBe(2);
    expect(countMatchingUntagged(transactions, validTagIds, '')).toBe(0);
  });
});
