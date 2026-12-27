import { describe, it, expect } from 'vitest';
import type { Transaction } from '../db/db';
import type { KeywordEntry } from './autoTag';
import {
  buildRetroactiveTagUndoSnapshot,
  computeTagSuggestions,
  countMatchingUntagged,
  extractMerchantKeyword,
  normalizeKeyword,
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

describe('normalizeKeyword', () => {
  it('lowercases, trims, strips diacritics, and handles non-strings safely', () => {
    expect(normalizeKeyword('  Café São José  ')).toBe('cafe sao jose');
    expect(normalizeKeyword('ÁÇÃÕ')).toBe('acao');
    expect(normalizeKeyword(undefined as unknown as string)).toBe('');
  });
});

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

  it('strips Brazilian bank prefixes (TED, DOC, TEF, PGTO, boleto) and _, /, . separators', () => {
    expect(extractMerchantKeyword('TED Joao Silva')).toBe('joao');
    expect(extractMerchantKeyword('TED*JOAO SILVA')).toBe('joao');
    expect(extractMerchantKeyword('DOC Aluguel Apt')).toBe('aluguel');
    expect(extractMerchantKeyword('DOC.ALUGUEL')).toBe('aluguel');
    expect(extractMerchantKeyword('TEF Maria Souza')).toBe('maria');
    expect(extractMerchantKeyword('PGTO Enel 05/2026')).toBe('enel');
    expect(extractMerchantKeyword('PIX_PADARIA CENTRAL')).toBe('padaria');
    expect(extractMerchantKeyword('PIX/PADARIA CENTRAL')).toBe('padaria');
    expect(extractMerchantKeyword('PIX.PADARIA CENTRAL')).toBe('padaria');
    expect(extractMerchantKeyword('DEB/VIVO FIBRA')).toBe('vivo');
    expect(extractMerchantKeyword('COMPRA CARTAO PADARIA')).toBe('padaria');
    expect(extractMerchantKeyword('COMPRA/CARTAO/IFOOD')).toBe('ifood');
    expect(extractMerchantKeyword('DEBITO-AUTOMATICO CLARO')).toBe('claro');
    expect(extractMerchantKeyword('Boleto Enel 05/2026')).toBe('enel');
  });

  it('does not corrupt legitimate merchant words starting like prefixes', () => {
    expect(extractMerchantKeyword('Pixel Art Studio')).toBe('pixel');
    expect(extractMerchantKeyword('Compras Club')).toBe('compras');
    expect(extractMerchantKeyword('Pagarme Loja')).toBe('pagarme');
    expect(extractMerchantKeyword('Doctor Consulta')).toBe('doctor');
    expect(extractMerchantKeyword('Teddy Store')).toBe('teddy');
  });

  it('strips diacritics, punctuation, dates, times, ISO timestamps, installment tags, and standalone numbers', () => {
    expect(extractMerchantKeyword('Café São João 14/05/2026 14:30')).toBe('cafe');
    expect(extractMerchantKeyword('Padaria São José')).toBe('padaria');
    expect(extractMerchantKeyword('Pão de Açúcar 2026-05-14')).toBe('pao');
    expect(extractMerchantKeyword('2026-05-14T14:30:00Z Padaria')).toBe('padaria');
    expect(extractMerchantKeyword('Pagto Enel 05/2026')).toBe('enel');
    expect(extractMerchantKeyword('99 *CORRIDA 12345')).toBe('corrida');
    expect(extractMerchantKeyword('Parc 03/12 Padaria')).toBe('padaria');
    expect(extractMerchantKeyword('10x Magazine Luiza')).toBe('magazine');
    expect(extractMerchantKeyword('Loja XYZ 3/12')).toBe('loja');
    expect(extractMerchantKeyword('Loja XYZ (03/12)')).toBe('loja');
  });

  it('returns empty string for stop-word-only banking descriptions instead of polluting rules', () => {
    expect(extractMerchantKeyword('Transferência recebida')).toBe('');
    expect(extractMerchantKeyword('Pagamento recebido')).toBe('');
    expect(extractMerchantKeyword('Cartão de crédito')).toBe('');
    expect(extractMerchantKeyword('PIX enviado')).toBe('');
    expect(extractMerchantKeyword('Boleto')).toBe('');
    expect(extractMerchantKeyword('TED DOC PIX')).toBe('');
    expect(extractMerchantKeyword('Débito automático')).toBe('');
    expect(extractMerchantKeyword('Parcela 02/06')).toBe('');
  });

  it('handles emoji, non-Latin unicode, and combining diacritics safely', () => {
    expect(extractMerchantKeyword('☕ Café Central')).toBe('cafe');
    expect(extractMerchantKeyword('🍔iFood')).toBe('ifood');
    expect(extractMerchantKeyword('日本語 ショップ')).toBe('');
    expect(extractMerchantKeyword('a\u0301b')).toBe('');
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

  it('avoids floating point precision drift and caps sampleDescriptions at 3 unique entries', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-a', description: 'Padaria A', amount: 0.1 }),
      makeTx({ id: 'tx-b', description: 'Padaria B', amount: 0.2 }),
      makeTx({ id: 'tx-c', description: 'Padaria A', amount: 0 }),
      makeTx({ id: 'tx-d', description: 'Padaria C', amount: 0 }),
      makeTx({ id: 'tx-e', description: 'Padaria D', amount: 0 }),
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords: [],
    });

    expect(clusters[0]?.totalAmount).toBe(0.3);
    expect(clusters[0]?.sampleDescriptions).toEqual(['Padaria A', 'Padaria B', 'Padaria C']);
  });

  it('guards NaN, Infinity, -Infinity, and extreme overflow amounts (>= 1e16) while summing abs values', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', description: 'Farmacia 1', amount: Number.NaN }),
      makeTx({ id: 'tx-2', description: 'Farmacia 2', amount: Number.POSITIVE_INFINITY }),
      makeTx({ id: 'tx-3', description: 'Farmacia 3', amount: Number.NEGATIVE_INFINITY }),
      makeTx({ id: 'tx-4', description: 'Farmacia 4', amount: 1e16 }),
      makeTx({ id: 'tx-5', description: 'Farmacia 5', amount: 1e308 }),
      makeTx({ id: 'tx-6', description: 'Farmacia 6', amount: -25.5 }),
      makeTx({ id: 'tx-7', description: 'Farmacia 7', amount: 14.5 }),
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords: [],
    });

    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.count).toBe(7);
    expect(clusters[0]?.totalAmount).toBe(40);
    expect(Number.isFinite(clusters[0]?.totalAmount)).toBe(true);
  });

  it('excludes soft-deleted tags and soft-deleted keywords even if passed directly', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', description: 'Spotify 1', tagId: 'tag-deleted', amount: 20 }),
      makeTx({ id: 'tx-2', description: 'Spotify 2', tagId: '', amount: 20 }),
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags: [
        { id: 'tag-transporte' },
        { id: 'tag-deleted', deletedAt: '2026-05-01T00:00:00.000Z' },
      ],
      tagKeywords: [
        { tagId: 'tag-transporte', keyword: 'spotify', deletedAt: '2026-05-01T00:00:00.000Z' },
        { tagId: 'tag-deleted', keyword: 'spotify' },
      ],
    });

    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.count).toBe(2);
    expect(clusters[0]?.matchedExistingTagId).toBeNull();
  });

  it('requires unanimous raw-description matches when keyword itself has no direct rule', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', description: 'PIX UBER *TRIP', amount: 25 }),
      makeTx({ id: 'tx-2', description: 'Uber *City', amount: 15 }),
      // Unanimous specific rule -> matched
      makeTx({ id: 'tx-3', description: 'Supermercado Dia', amount: 120 }),
      makeTx({ id: 'tx-4', description: 'Supermercado Dia Centro', amount: 80 }),
      // Mixed cluster (one matches specific rule, one does not) -> stays null
      makeTx({ id: 'tx-5', description: 'Padaria Estrela', amount: 30 }),
      makeTx({ id: 'tx-6', description: 'Padaria Central', amount: 25 }),
      // Conflicting cluster (one matches tag A, one matches tag B) -> stays null
      makeTx({ id: 'tx-7', description: 'Mercado Alfa', amount: 50 }),
      makeTx({ id: 'tx-8', description: 'Mercado Beta', amount: 50 }),
    ];

    const tagKeywords: KeywordEntry[] = [
      { tagId: 'tag-transporte', keyword: 'uber' },
      { tagId: 'tag-alimentacao', keyword: 'supermercado dia' },
      { tagId: 'tag-alimentacao', keyword: 'padaria estrela' },
      { tagId: 'tag-transporte', keyword: 'mercado alfa' },
      { tagId: 'tag-alimentacao', keyword: 'mercado beta' },
      { tagId: 'ghost-tag', keyword: 'padaria' },
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords,
    });

    expect(clusters.find((c) => c.keyword === 'uber')?.matchedExistingTagId).toBe('tag-transporte');
    expect(clusters.find((c) => c.keyword === 'supermercado')?.matchedExistingTagId).toBe(
      'tag-alimentacao',
    );
    expect(clusters.find((c) => c.keyword === 'padaria')?.matchedExistingTagId).toBeNull();
    expect(clusters.find((c) => c.keyword === 'mercado')?.matchedExistingTagId).toBeNull();
  });

  it('handles prototype-property names safely as extracted keywords', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'tx-1', description: '__proto__', amount: 10 }),
      makeTx({ id: 'tx-2', description: '__proto__', amount: 15 }),
      makeTx({ id: 'tx-3', description: 'constructor', amount: 20 }),
      makeTx({ id: 'tx-4', description: 'constructor', amount: 20 }),
      makeTx({ id: 'tx-5', description: 'toString', amount: 5 }),
      makeTx({ id: 'tx-6', description: 'toString', amount: 5 }),
    ];

    const clusters = computeTagSuggestions({
      transactions,
      tags,
      tagKeywords: [],
    });

    expect(clusters.map((c) => c.keyword)).toEqual(['constructor', 'proto', 'tostring']);
    expect(clusters.find((c) => c.keyword === 'constructor')?.totalAmount).toBe(40);
  });

  it('clamps minCount and limit defensively', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'a1', description: 'Alpha', amount: 10 }),
      makeTx({ id: 'b1', description: 'Beta', amount: 20 }),
      makeTx({ id: 'b2', description: 'Beta', amount: 20 }),
    ];

    expect(computeTagSuggestions({ transactions, tags, tagKeywords: [], limit: 0 })).toEqual([]);
    expect(computeTagSuggestions({ transactions, tags, tagKeywords: [], limit: -5 })).toEqual([]);
    expect(
      computeTagSuggestions({ transactions, tags, tagKeywords: [], minCount: 0 }).map(
        (c) => c.keyword,
      ),
    ).toEqual(['beta', 'alpha']);
    expect(
      computeTagSuggestions({ transactions, tags, tagKeywords: [], minCount: 1.9 }).map(
        (c) => c.keyword,
      ),
    ).toEqual(['beta', 'alpha']);
    expect(
      computeTagSuggestions({ transactions, tags, tagKeywords: [], minCount: Number.NaN, limit: Number.POSITIVE_INFINITY }).map(
        (c) => c.keyword,
      ),
    ).toEqual(['beta']);
  });

  it('respects default minCount (2) and limit (6), and sorts deterministically including invalid dates last', () => {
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
      // zeta & delta: count 2, total 50, lastDate 2026-05-02 (delta before zeta ASC)
      makeTx({ id: 'z1', description: 'Zeta 1', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      makeTx({ id: 'z2', description: 'Zeta 2', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      makeTx({ id: 'd1', description: 'Delta 1', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      makeTx({ id: 'd2', description: 'Delta 2', amount: 25, date: '2026-05-02T12:00:00.000Z' }),
      // epsilon (valid date) & omega (invalid date): count 2, total 10 -> epsilon beats omega
      makeTx({ id: 'e1', description: 'Epsilon 1', amount: 5, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'e2', description: 'Epsilon 2', amount: 5, date: '2026-05-01T12:00:00.000Z' }),
      makeTx({ id: 'o1', description: 'Omega 1', amount: 5, date: 'invalid-date' }),
      makeTx({ id: 'o2', description: 'Omega 2', amount: 5, date: '' }),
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
      makeTx({ id: 'tx-ws', tagId: '   ' }),
      makeTx({ id: 'virtual-1', tagId: 'tag-1' }),
    ];

    const snapshot = buildRetroactiveTagUndoSnapshot(
      transactions,
      ['tx-1', 'tx-2', 'tx-1', 'tx-ws', '', 'tx-missing'],
      'kw-123',
    );

    expect(snapshot).toEqual({
      createdKeywordId: 'kw-123',
      entries: [
        { id: 'tx-1', tagId: null },
        { id: 'tx-2', tagId: 'orphaned-tag' },
        { id: 'tx-ws', tagId: null },
        { id: 'tx-missing', tagId: null },
      ],
    });
  });

  it('normalizes empty createdKeywordId to null and ignores virtual/deleted tag sources', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'virtual-1', tagId: 'tag-1' }),
      makeTx({ id: 'tx-del', tagId: 'tag-1', deletedAt: '2026-05-01T00:00:00.000Z' }),
    ];

    expect(buildRetroactiveTagUndoSnapshot(transactions, ['virtual-1', 'tx-del'], '')).toEqual({
      createdKeywordId: null,
      entries: [
        { id: 'virtual-1', tagId: null },
        { id: 'tx-del', tagId: null },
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
    expect(countMatchingUntagged(transactions, validTagIds, '   ')).toBe(0);
    expect(countMatchingUntagged(transactions, validTagIds, '\u0301')).toBe(0);
  });
});
