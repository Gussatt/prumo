import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Transaction } from '../db/db';
import { WebStorageSQLFallback } from '../db/webStorageFallback';
import {
  detectDuplicateTransactions,
  getClusterMemberKey,
  getClusterPairKeys,
  IGNORED_DUPLICATES_CONFIG_KEY,
  makeDuplicatePairKey,
  normalizeDuplicateDescription,
  parseIgnoredDuplicatesConfig,
  serializeIgnoredDuplicatesConfig,
} from './duplicateDetector';

const makeTx = (overrides: Partial<Transaction> = {}): Transaction => ({
  id: 'tx-1',
  amount: 45,
  type: 'daily',
  date: '2026-06-10T12:00:00.000Z',
  tagId: '',
  isRecurring: false,
  description: 'Padaria Central',
  ...overrides,
});

describe('normalizeDuplicateDescription', () => {
  it('strips accents, lowers case, collapses punctuation and whitespace', () => {
    expect(normalizeDuplicateDescription('  Café & Pão — Centro!! ')).toBe('cafe pao centro');
    expect(normalizeDuplicateDescription('UBER *TRIP 123')).toBe('uber trip 123');
    expect(normalizeDuplicateDescription('---...   ')).toBe('');
    expect(normalizeDuplicateDescription('')).toBe('');
  });

  it('handles null and undefined inputs safely', () => {
    expect(normalizeDuplicateDescription(null)).toBe('');
    expect(normalizeDuplicateDescription(undefined)).toBe('');
  });
});

describe('detectDuplicateTransactions', () => {
  it('detects exact duplicate transactions and calculates savings', () => {
    const txs = [
      makeTx({ id: 'tx-a', amount: 32.5, date: '2026-06-10', description: 'Almoço Executivo' }),
      makeTx({ id: 'tx-b', amount: 32.5, date: '2026-06-10', description: 'Almoço Executivo' }),
    ];

    const result = detectDuplicateTransactions(txs);

    expect(result.clusters).toHaveLength(1);
    expect(result.duplicateCount).toBe(1);
    expect(result.potentialSavings).toBe(32.5);
    expect(result.clusters[0].id).toBe('dupe-tx-a');
    expect(result.clusters[0].keep.id).toBe('tx-a');
    expect(result.clusters[0].duplicates.map((d) => d.id)).toEqual(['tx-b']);
    expect(result.clusters[0].totalWastedAmount).toBe(32.5);
  });

  it('detects 3-way exact duplicate clusters with integer-cent precision', () => {
    const txs = [
      makeTx({ id: 'tx-c', amount: 0.1, date: '2026-06-10', description: 'Taxa Bancaria' }),
      makeTx({ id: 'tx-a', amount: 0.1, date: '2026-06-10', description: 'Taxa Bancaria' }),
      makeTx({ id: 'tx-b', amount: 0.1, date: '2026-06-10', description: 'Taxa Bancaria' }),
    ];

    const result = detectDuplicateTransactions(txs);

    expect(result.clusters).toHaveLength(1);
    expect(result.duplicateCount).toBe(2);
    expect(result.clusters[0].keep.id).toBe('tx-a');
    expect(result.clusters[0].duplicates.map((d) => d.id)).toEqual(['tx-b', 'tx-c']);
    expect(result.clusters[0].totalWastedAmount).toBe(0.2);
    expect(result.potentialSavings).toBe(0.2);
  });

  it('respects default amount tolerance (±R$0.01) and custom tolerance', () => {
    const txs = [
      makeTx({ id: 'tx-1', amount: 100.0, description: 'Farmacia Sao Paulo' }),
      makeTx({ id: 'tx-2', amount: 100.01, description: 'Farmacia Sao Paulo' }),
      makeTx({ id: 'tx-3', amount: 100.02, description: 'Farmacia Sao Paulo' }),
    ];

    // Default tolerance = 1 cent: tx-1 (10000) matches tx-2 (10001); tx-3 (10002) is 2 cents from anchor tx-1
    const defaultResult = detectDuplicateTransactions(txs);
    expect(defaultResult.clusters).toHaveLength(1);
    expect(defaultResult.clusters[0].duplicates.map((d) => d.id)).toEqual(['tx-2']);

    // Cross-integer R$0.01 vs R$0.02 boundary and floating-point representation
    const boundaryResult = detectDuplicateTransactions([
      makeTx({ id: 'b1', amount: 19.99, description: 'Assinatura App' }),
      makeTx({ id: 'b2', amount: 20.0, description: 'Assinatura App' }),
      makeTx({ id: 'b3', amount: 20.01, description: 'Assinatura App' }),
      makeTx({ id: 'fp1', amount: 0.1 + 0.2, description: 'Selo Correios' }),
      makeTx({ id: 'fp2', amount: 0.3, description: 'Selo Correios' }),
    ]);
    expect(boundaryResult.clusters).toHaveLength(2);
    const appCluster = boundaryResult.clusters.find((c) => c.keep.id === 'b1');
    expect(appCluster?.duplicates.map((d) => d.id)).toEqual(['b2']);
    const fpCluster = boundaryResult.clusters.find((c) => c.keep.id === 'fp1');
    expect(fpCluster?.duplicates.map((d) => d.id)).toEqual(['fp2']);

    // Strict tolerance = 0 cents: none match
    const strictResult = detectDuplicateTransactions(txs, { amountToleranceCents: 0 });
    expect(strictResult.clusters).toHaveLength(0);
    expect(strictResult.duplicateCount).toBe(0);

    // Wider tolerance = 5 cents: all 3 cluster together
    const wideResult = detectDuplicateTransactions(txs, { amountToleranceCents: 5 });
    expect(wideResult.clusters).toHaveLength(1);
    expect(wideResult.duplicateCount).toBe(2);
    expect(wideResult.potentialSavings).toBe(200.03);
  });

  it('respects calendar day difference across month, year, and leap-year boundaries', () => {
    const txs = [
      makeTx({ id: 'tx-1', date: '2026-06-30', description: 'Mercado Bom' }),
      makeTx({ id: 'tx-2', date: '2026-07-01', description: 'Mercado Bom' }),
      makeTx({ id: 'tx-3', date: '2026-07-03', description: 'Mercado Bom' }),
    ];

    const result = detectDuplicateTransactions(txs);
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0].keep.id).toBe('tx-1');
    expect(result.clusters[0].duplicates.map((d) => d.id)).toEqual(['tx-2']);

    const zeroDayResult = detectDuplicateTransactions(txs, { maxDayDiff: 0 });
    expect(zeroDayResult.clusters).toHaveLength(0);

    // Dec 31 -> Jan 1 (day diff 1 matches, even with extreme UTC timestamps) vs Dec 30 -> Jan 1 (diff 2 non-match)
    const yearEndMatch = detectDuplicateTransactions([
      makeTx({ id: 'ye-1', date: '2026-12-31T23:59:59.000Z', description: 'Ceia Reveillon' }),
      makeTx({ id: 'ye-2', date: '2027-01-01T00:01:00.000Z', description: 'Ceia Reveillon' }),
    ]);
    expect(yearEndMatch.duplicateCount).toBe(1);

    const yearEndNoMatch = detectDuplicateTransactions([
      makeTx({ id: 'ye-3', date: '2026-12-30T23:59:59.000Z', description: 'Ceia Reveillon' }),
      makeTx({ id: 'ye-4', date: '2027-01-01T00:01:00.000Z', description: 'Ceia Reveillon' }),
    ]);
    expect(yearEndNoMatch.duplicateCount).toBe(0);

    // Leap year Feb 28 -> Mar 1 is 2 days (no match); non-leap year Feb 28 -> Mar 1 is 1 day (match)
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'ly-1', date: '2024-02-28', description: 'Estacionamento' }),
        makeTx({ id: 'ly-2', date: '2024-03-01', description: 'Estacionamento' }),
      ]).duplicateCount,
    ).toBe(0);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'nly-1', date: '2026-02-28', description: 'Estacionamento' }),
        makeTx({ id: 'nly-2', date: '2026-03-01', description: 'Estacionamento' }),
      ]).duplicateCount,
    ).toBe(1);
  });

  it('matches similar descriptions via accent/case normalization, substring (4 vs 5 chars), and token Jaccard (0.5 vs 0.6)', () => {
    // Accent + case + punctuation
    const accentMatch = detectDuplicateTransactions([
      makeTx({ id: 'a1', description: 'Café, Pão!' }),
      makeTx({ id: 'a2', description: 'cafe pao' }),
    ]);
    expect(accentMatch.duplicateCount).toBe(1);

    // Substring match for length === 5
    const substringLen5Match = detectDuplicateTransactions([
      makeTx({ id: 's5-1', description: 'Cafes' }),
      makeTx({ id: 's5-2', description: 'Cafes Central' }),
    ]);
    expect(substringLen5Match.duplicateCount).toBe(1);

    // Longer substring match
    const substringMatch = detectDuplicateTransactions([
      makeTx({ id: 's1', description: 'Mercado Livre' }),
      makeTx({ id: 's2', description: 'Compra Mercado Livre SP' }),
    ]);
    expect(substringMatch.duplicateCount).toBe(1);

    // Short (length === 4) substring should NOT match when Jaccard < 0.6
    const shortNoMatch = detectDuplicateTransactions([
      makeTx({ id: 'sh1', description: 'Cafe' }),
      makeTx({ id: 'sh2', description: 'Cafe Central' }),
    ]);
    expect(shortNoMatch.duplicateCount).toBe(0);

    // Exact Jaccard 0.6 (3/5) boundary -> match
    const jaccard06Match = detectDuplicateTransactions([
      makeTx({ id: 'j06-1', description: 'alpha beta gamma delta' }),
      makeTx({ id: 'j06-2', description: 'alpha beta gamma epsilon' }),
    ]);
    expect(jaccard06Match.duplicateCount).toBe(1);

    // Exact Jaccard 0.5 (2/4) boundary -> no match
    const jaccard05NoMatch = detectDuplicateTransactions([
      makeTx({ id: 'j05-1', description: 'alpha beta gamma' }),
      makeTx({ id: 'j05-2', description: 'alpha beta delta' }),
    ]);
    expect(jaccard05NoMatch.duplicateCount).toBe(0);

    // Duplicate repeated tokens inside one description must not inflate Jaccard
    const repeatedTokenNoMatch = detectDuplicateTransactions([
      makeTx({ id: 'rt-1', description: 'pix pix pix joao' }),
      makeTx({ id: 'rt-2', description: 'pix maria' }),
    ]);
    expect(repeatedTokenNoMatch.duplicateCount).toBe(0);

    // Different merchants with Jaccard < 0.6 (1/3 = 0.33)
    const jaccardNoMatch = detectDuplicateTransactions([
      makeTx({ id: 'd1', description: 'Pix Joao' }),
      makeTx({ id: 'd2', description: 'Pix Maria' }),
    ]);
    expect(jaccardNoMatch.duplicateCount).toBe(0);
  });

  it('prefers richest metadata for keep (tagId > cardId > longest trimmed desc > earliest dateKey > id)', () => {
    // tagId beats no tagId
    const byTag = detectDuplicateTransactions([
      makeTx({ id: 'tx-1', date: '2026-06-10', description: 'Supermercado Gigante', tagId: '' }),
      makeTx({ id: 'tx-2', date: '2026-06-11', description: 'Supermercado', tagId: 'tag-food' }),
    ]);
    expect(byTag.clusters[0].keep.id).toBe('tx-2');
    expect(byTag.clusters[0].id).toBe('dupe-tx-2');

    // cardId beats no cardId when tagId is equal
    const byCard = detectDuplicateTransactions([
      makeTx({ id: 'tx-1', type: 'credit', date: '2026-06-10', description: 'Uber Trip Centro', cardId: null }),
      makeTx({ id: 'tx-2', type: 'credit', date: '2026-06-11', description: 'Uber Trip', cardId: 'card-1' }),
    ]);
    expect(byCard.clusters[0].keep.id).toBe('tx-2');

    // longest trimmed description wins next
    const byDescLen = detectDuplicateTransactions([
      makeTx({ id: 'tx-1', date: '2026-06-10', description: '   Mercado Livre   ' }),
      makeTx({ id: 'tx-2', date: '2026-06-11', description: 'Mercado Livre Brasil' }),
    ]);
    expect(byDescLen.clusters[0].keep.id).toBe('tx-2');

    // earliest dateKey wins next
    const byDate = detectDuplicateTransactions([
      makeTx({ id: 'tx-a', date: '2026-06-11', description: 'Padaria Sol' }),
      makeTx({ id: 'tx-b', date: '2026-06-10', description: 'Padaria Sol' }),
    ]);
    expect(byDate.clusters[0].keep.id).toBe('tx-b');

    // full tie-breaking falls back deterministically to smallest id regardless of input order
    const tieA = makeTx({ id: 'id-10', date: '2026-06-10', description: 'Padaria Sol' });
    const tieB = makeTx({ id: 'id-20', date: '2026-06-10', description: 'Padaria Sol' });
    const res1 = detectDuplicateTransactions([tieB, tieA]);
    const res2 = detectDuplicateTransactions([tieA, tieB]);
    expect(res1.clusters[0].keep.id).toBe('id-10');
    expect(res2.clusters[0].keep.id).toBe('id-10');
    expect(res1.clusters[0].id).toBe(res2.clusters[0].id);
  });

  it('excludes deleted, virtual, occurrences, recurring, installments, invalid dates/amounts, empty descriptions, and mismatched types', () => {
    const txs: Transaction[] = [
      // Soft-deleted
      makeTx({ id: 'del-1', deletedAt: '2026-06-10T12:00:00Z' }),
      makeTx({ id: 'del-2' }),
      // Virtual
      makeTx({ id: 'virtual-1', description: 'Cafe Diario' }),
      makeTx({ id: 'real-1', description: 'Cafe Diario' }),
      // Occurrence id / flag
      makeTx({ id: 'rec-1__occ_2', description: 'Netflix' }),
      makeTx({ id: 'rec-base', description: 'Netflix' }),
      Object.assign(makeTx({ id: 'occ-flag', description: 'Spotify' }), { isOccurrence: true }),
      makeTx({ id: 'occ-real', description: 'Spotify' }),
      // Recurring (boolean true and unmapped SQLite truthy 1)
      makeTx({ id: 'rec-true-1', isRecurring: true, description: 'Aluguel' }),
      makeTx({ id: 'rec-true-2', isRecurring: false, description: 'Aluguel' }),
      Object.assign(makeTx({ id: 'rec-num-1', description: 'Internet' }), { isRecurring: 1 }),
      makeTx({ id: 'rec-num-2', description: 'Internet' }),
      // Installments
      makeTx({ id: 'inst-1', installmentGroupId: 'grp-1', description: 'Notebook' }),
      makeTx({ id: 'inst-2', installmentGroupId: 'grp-1', description: 'Notebook' }),
      // Invalid / impossible date
      makeTx({ id: 'bad-date-1', date: '', description: 'Invalid Date' }),
      makeTx({ id: 'bad-date-2', date: 'not-a-date', description: 'Invalid Date' }),
      makeTx({ id: 'bad-date-3', date: '2026-02-30', description: 'Impossible Date' }),
      makeTx({ id: 'bad-date-4', date: '2026-02-30', description: 'Impossible Date' }),
      // Non-positive, sub-cent, non-finite, or unsafe integer-cent amount
      makeTx({ id: 'zero-1', amount: 0, description: 'Zero' }),
      makeTx({ id: 'zero-2', amount: 0, description: 'Zero' }),
      makeTx({ id: 'neg-1', amount: -20, description: 'Negative' }),
      makeTx({ id: 'neg-2', amount: -20, description: 'Negative' }),
      makeTx({ id: 'sub-1', amount: 0.001, description: 'Subcent' }),
      makeTx({ id: 'sub-2', amount: 0.001, description: 'Subcent' }),
      makeTx({ id: 'nan-1', amount: Number.NaN, description: 'NaN' }),
      makeTx({ id: 'nan-2', amount: Number.NaN, description: 'NaN' }),
      makeTx({ id: 'inf-1', amount: Number.POSITIVE_INFINITY, description: 'Infinity' }),
      makeTx({ id: 'inf-2', amount: Number.POSITIVE_INFINITY, description: 'Infinity' }),
      makeTx({ id: 'ninf-1', amount: Number.NEGATIVE_INFINITY, description: 'NegInfinity' }),
      makeTx({ id: 'ninf-2', amount: Number.NEGATIVE_INFINITY, description: 'NegInfinity' }),
      makeTx({ id: 'unsafe-1', amount: 1e16, description: 'UnsafeCents' }),
      makeTx({ id: 'unsafe-2', amount: 1e16, description: 'UnsafeCents' }),
      // Empty / null normalized descriptions
      makeTx({ id: 'empty-1', description: '   ' }),
      makeTx({ id: 'empty-2', description: '---' }),
      makeTx({ id: 'null-1', description: null as unknown as string }),
      makeTx({ id: 'null-2', description: undefined as unknown as string }),
      // Different transaction types
      makeTx({ id: 'type-inc', type: 'income', amount: 200, description: 'Transferencia Pix' }),
      makeTx({ id: 'type-exp', type: 'expense', amount: 200, description: 'Transferencia Pix' }),
      makeTx({ id: 'type-dai', type: 'daily', amount: 200, description: 'Transferencia Pix' }),
      makeTx({ id: 'type-sav', type: 'savings', amount: 200, description: 'Transferencia Pix' }),
      makeTx({ id: 'type-crd', type: 'credit', amount: 200, description: 'Transferencia Pix' }),
    ];

    const result = detectDuplicateTransactions(txs);
    expect(result.clusters).toEqual([]);
    expect(result.duplicateCount).toBe(0);
    expect(result.potentialSavings).toBe(0);
  });

  it('keeps duplicate clusters isolated per type when types share amount, date, and description', () => {
    const txs = [
      makeTx({ id: 'd-1', type: 'daily', amount: 50, date: '2026-06-10', description: 'Pix Teste' }),
      makeTx({ id: 'e-1', type: 'expense', amount: 50, date: '2026-06-10', description: 'Pix Teste' }),
      makeTx({ id: 'e-2', type: 'expense', amount: 50, date: '2026-06-10', description: 'Pix Teste' }),
    ];

    const result = detectDuplicateTransactions(txs);
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0].type).toBe('expense');
    expect(result.clusters[0].keep.id).toBe('e-1');
    expect(result.clusters[0].duplicates.map((d) => d.id)).toEqual(['e-2']);
  });

  it('prevents single-linkage chaining across 4 rows by date and by amount', () => {
    const dateChainTxs = [
      makeTx({ id: 'd1', date: '2026-06-01', amount: 12, description: 'Cafe Express' }),
      makeTx({ id: 'd2', date: '2026-06-02', amount: 12, description: 'Cafe Express', tagId: 'tag-1' }),
      makeTx({
        id: 'd3',
        date: '2026-06-03',
        amount: 12,
        description: 'Cafe Express Especial',
        tagId: 'tag-1',
        cardId: 'card-1',
      }),
      makeTx({ id: 'd4', date: '2026-06-04', amount: 12, description: 'Cafe Express' }),
    ];

    const dateResult = detectDuplicateTransactions(dateChainTxs);

    // Must form two separate 2-item clusters ({d1, d2} and {d3, d4}) rather than chaining all 4 into 1 cluster
    expect(dateResult.clusters).toHaveLength(2);
    expect(dateResult.duplicateCount).toBe(2);
    expect(dateResult.potentialSavings).toBe(24);
    expect(dateResult.clusters[0].keep.id).toBe('d3');
    expect(dateResult.clusters[0].duplicates.map((d) => d.id)).toEqual(['d4']);
    expect(dateResult.clusters[1].keep.id).toBe('d2');
    expect(dateResult.clusters[1].duplicates.map((d) => d.id)).toEqual(['d1']);

    // Amount chaining across 4 consecutive cents must also split into two 2-item clusters
    const amountChainTxs = [
      makeTx({ id: 'a1', date: '2026-06-10', amount: 10.0, description: 'Lanche Rapido' }),
      makeTx({ id: 'a2', date: '2026-06-10', amount: 10.01, description: 'Lanche Rapido' }),
      makeTx({ id: 'a3', date: '2026-06-10', amount: 10.02, description: 'Lanche Rapido' }),
      makeTx({ id: 'a4', date: '2026-06-10', amount: 10.03, description: 'Lanche Rapido' }),
    ];

    const amountResult = detectDuplicateTransactions(amountChainTxs);
    expect(amountResult.clusters).toHaveLength(2);
    expect(amountResult.duplicateCount).toBe(2);
    expect(amountResult.potentialSavings).toBe(20.04);
    // Clusters sort by date desc, then totalWastedAmount desc (10.03 > 10.01)
    expect(amountResult.clusters.map((c) => [c.keep.id, ...c.duplicates.map((d) => d.id)])).toEqual([
      ['a3', 'a4'],
      ['a1', 'a2'],
    ]);
  });

  it('sanitizes negative and non-finite options and sorts clusters by date desc then wasted desc then id asc', () => {
    const txs = [
      makeTx({ id: 'old-1', date: '2026-05-01', amount: 200, description: 'Aluguel Extra' }),
      makeTx({ id: 'old-2', date: '2026-05-01', amount: 200, description: 'Aluguel Extra' }),
      makeTx({ id: 'new-sm-1', date: '2026-06-10', amount: 20, description: 'Cafe Dia' }),
      makeTx({ id: 'new-sm-2', date: '2026-06-10', amount: 20, description: 'Cafe Dia' }),
      makeTx({ id: 'new-lg-1', date: '2026-06-10', amount: 90, description: 'Jantar Fora' }),
      makeTx({ id: 'new-lg-2', date: '2026-06-10', amount: 90, description: 'Jantar Fora' }),
    ];

    const sorted = detectDuplicateTransactions(txs);
    expect(sorted.clusters.map((c) => c.keep.id)).toEqual(['new-lg-1', 'new-sm-1', 'old-1']);

    // Negative options clamp to 0 (strict exact amount and exact same day)
    const clamped = detectDuplicateTransactions(
      [
        makeTx({ id: 'c1', date: '2026-06-10', amount: 10.0, description: 'Padaria' }),
        makeTx({ id: 'c2', date: '2026-06-11', amount: 10.01, description: 'Padaria' }),
      ],
      { amountToleranceCents: -5, maxDayDiff: -2 },
    );
    expect(clamped.clusters).toHaveLength(0);

    // Non-finite options fall back to defaults (1 cent, 1 day)
    const fallback = detectDuplicateTransactions(
      [
        makeTx({ id: 'f1', date: '2026-06-10', amount: 10.0, description: 'Padaria' }),
        makeTx({ id: 'f2', date: '2026-06-11', amount: 10.01, description: 'Padaria' }),
      ],
      { amountToleranceCents: Number.NaN, maxDayDiff: Number.POSITIVE_INFINITY },
    );
    expect(fallback.duplicateCount).toBe(1);
  });

  it('uses whole-phrase containment to prevent partial-word false positives', () => {
    // 'pix ana' must NOT match 'pix anabela'
    const pixAna = detectDuplicateTransactions([
      makeTx({ id: 'pa-1', description: 'Pix Ana' }),
      makeTx({ id: 'pa-2', description: 'Pix Anabela' }),
    ]);
    expect(pixAna.clusters).toHaveLength(0);
    expect(pixAna.duplicateCount).toBe(0);

    // 'uber trip' must NOT match 'uber triplex'
    const uberTrip = detectDuplicateTransactions([
      makeTx({ id: 'ut-1', description: 'Uber Trip' }),
      makeTx({ id: 'ut-2', description: 'Uber Triplex' }),
    ]);
    expect(uberTrip.clusters).toHaveLength(0);
    expect(uberTrip.duplicateCount).toBe(0);

    // Whole-phrase matches >= 5 chars still match
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'cf-1', description: 'Cafes' }),
        makeTx({ id: 'cf-2', description: 'Cafes Central' }),
      ]).duplicateCount,
    ).toBe(1);

    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'ml-1', description: 'Mercado Livre' }),
        makeTx({ id: 'ml-2', description: 'Compra Mercado Livre SP' }),
      ]).duplicateCount,
    ).toBe(1);

    // Short (< 5 chars) whole phrase still does not match when Jaccard < 0.6
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'c4-1', description: 'Cafe' }),
        makeTx({ id: 'c4-2', description: 'Cafe Central' }),
      ]).duplicateCount,
    ).toBe(0);

    // Accented words & plural boundaries
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'ac-1', description: 'café' }),
        makeTx({ id: 'ac-2', description: 'cafés' }),
      ]).duplicateCount,
    ).toBe(0);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'ac-3', description: 'Café!' }),
        makeTx({ id: 'ac-4', description: 'Café Central' }),
      ]).duplicateCount,
    ).toBe(0);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'ac-5', description: 'Cafés!' }),
        makeTx({ id: 'ac-6', description: 'Cafés Central' }),
      ]).duplicateCount,
    ).toBe(1);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'ac-7', description: 'cafe\u0301' }),
        makeTx({ id: 'ac-8', description: 'café' }),
      ]).duplicateCount,
    ).toBe(1);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'ac-9', description: 'Padaria' }),
        makeTx({ id: 'ac-10', description: 'Padarias' }),
      ]).duplicateCount,
    ).toBe(0);

    // Punctuation-separated partial words & prefix/suffix word boundaries
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'pp-1', description: 'Uber*Trip' }),
        makeTx({ id: 'pp-2', description: 'Uber*Triplex' }),
      ]).duplicateCount,
    ).toBe(0);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'pp-3', description: 'PIX: Ana!' }),
        makeTx({ id: 'pp-4', description: 'PIX: Anabela!' }),
      ]).duplicateCount,
    ).toBe(0);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'bd-1', description: 'abcde' }),
        makeTx({ id: 'bd-2', description: 'xabcde' }),
      ]).duplicateCount,
    ).toBe(0);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'bd-3', description: 'abcde' }),
        makeTx({ id: 'bd-4', description: 'abcdex' }),
      ]).duplicateCount,
    ).toBe(0);
    expect(
      detectDuplicateTransactions([
        makeTx({ id: 'bd-5', description: 'abcde' }),
        makeTx({ id: 'bd-6', description: 'foo abcde bar' }),
      ]).duplicateCount,
    ).toBe(1);
  });

  it('suppresses ignored pairs {A,B} while allowing new transaction C to match A and preserving cluster.id', () => {
    const txA = makeTx({ id: 'tx-a', date: '2026-06-10', amount: 50, description: 'Padaria Central' });
    const txB = makeTx({ id: 'tx-b', date: '2026-06-10', amount: 50, description: 'Padaria Central' });
    const txC = makeTx({ id: 'tx-c', date: '2026-06-10', amount: 50, description: 'Padaria Central' });

    const ignoredPairKeys = [makeDuplicatePairKey(txA.id, txB.id)];

    // Only {A, B} -> completely suppressed
    const suppressedAB = detectDuplicateTransactions([txA, txB], { ignoredPairKeys });
    expect(suppressedAB.clusters).toHaveLength(0);
    expect(suppressedAB.duplicateCount).toBe(0);

    // {A, B, C} -> A and C still cluster together; cluster.id stays dupe-${keep.id}
    const withC = detectDuplicateTransactions([txA, txB, txC], { ignoredPairKeys });
    expect(withC.clusters).toHaveLength(1);
    expect(withC.duplicateCount).toBe(1);
    expect(withC.clusters[0].keep.id).toBe('tx-a');
    expect(withC.clusters[0].id).toBe('dupe-tx-a');
    expect(withC.clusters[0].duplicates.map((d) => d.id)).toEqual(['tx-c']);

    // Input order [txA, txC, txB] also prevents B from joining {A, C}
    const reordered = detectDuplicateTransactions([txA, txC, txB], { ignoredPairKeys });
    expect(reordered.clusters).toHaveLength(1);
    expect(reordered.clusters[0].keep.id).toBe('tx-a');
    expect(reordered.clusters[0].duplicates.map((d) => d.id)).toEqual(['tx-c']);

    // Set iterable with reversed un-canonicalized key also suppresses {A, B} deterministically regardless of input order
    const reversedSet = new Set(['tx-b::tx-a']);
    const withSet = detectDuplicateTransactions([txB, txC, txA], { ignoredPairKeys: reversedSet });
    expect(withSet.clusters).toHaveLength(1);
    expect([withSet.clusters[0].keep.id, ...withSet.clusters[0].duplicates.map((d) => d.id)]).toEqual([
      'tx-a',
      'tx-c',
    ]);

    // Ignoring a 3-way cluster {A, B, C} suppresses all 3 pairs while letting new D match A
    const txD = makeTx({ id: 'tx-d', date: '2026-06-10', amount: 50, description: 'Padaria Central' });
    const fullThree = detectDuplicateTransactions([txA, txB, txC]);
    const threePairKeys = getClusterPairKeys(fullThree.clusters[0]);
    expect(threePairKeys).toHaveLength(3);
    expect(detectDuplicateTransactions([txA, txB, txC], { ignoredPairKeys: threePairKeys }).clusters).toHaveLength(0);

    const withD = detectDuplicateTransactions([txA, txB, txC, txD], { ignoredPairKeys: threePairKeys });
    expect(withD.clusters).toHaveLength(1);
    expect(withD.clusters[0].id).toBe('dupe-tx-a');
    expect(withD.clusters[0].keep.id).toBe('tx-a');
    expect(withD.clusters[0].duplicates.map((d) => d.id)).toEqual(['tx-d']);
  });
});

describe('duplicate pair keys and ignored config persistence helpers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds symmetric and colon/percent/unicode-safe pair keys without collisions', () => {
    expect(makeDuplicatePairKey('tx-b', 'tx-a')).toBe(makeDuplicatePairKey('tx-a', 'tx-b'));
    expect(makeDuplicatePairKey('tx-a', 'tx-b')).toBe('tx-a::tx-b');

    const colonKey = makeDuplicatePairKey('acct:1::row', 'acct:2');
    expect(colonKey).toBe(makeDuplicatePairKey('acct:2', 'acct:1::row'));
    expect(colonKey.split('::')).toHaveLength(2);
    expect(parseIgnoredDuplicatesConfig(JSON.stringify([colonKey]))).toEqual([colonKey]);

    // No collision between ('a:b', 'c') and ('a', 'b:c')
    expect(makeDuplicatePairKey('a:b', 'c')).not.toBe(makeDuplicatePairKey('a', 'b:c'));

    // Literal percent sequences round-trip without double-decoding
    const pctKey = makeDuplicatePairKey('a%25b', 'c%100');
    expect(pctKey).toBe(makeDuplicatePairKey('c%100', 'a%25b'));
    expect(parseIgnoredDuplicatesConfig(JSON.stringify([pctKey]))).toEqual([pctKey]);

    // Unicode and emoji IDs round-trip symmetrically
    const unicodeKey = makeDuplicatePairKey('tx-café-1', 'tx-🚀-2');
    expect(unicodeKey).toBe(makeDuplicatePairKey('tx-🚀-2', 'tx-café-1'));
    expect(parseIgnoredDuplicatesConfig(JSON.stringify([unicodeKey]))).toEqual([unicodeKey]);

    // Non-canonical percent-encoding is canonicalized
    expect(parseIgnoredDuplicatesConfig(JSON.stringify(['%74x-a::tx-b']))).toEqual(['tx-a::tx-b']);
  });

  it('generates all C(n, 2) pair keys and swap-invariant member key for a cluster', () => {
    const txA = makeTx({ id: 'tx-1' });
    const txB = makeTx({ id: 'tx-2' });
    const txC = makeTx({ id: 'tx-3' });
    const txD = makeTx({ id: 'tx-4' });

    const cluster = {
      id: 'dupe-tx-1',
      keep: txA,
      duplicates: [txB, txC],
      type: txA.type,
      amount: txA.amount,
      dateKey: '2026-06-10',
      totalWastedAmount: 90,
    };

    expect(getClusterPairKeys(cluster)).toEqual([
      'tx-1::tx-2',
      'tx-1::tx-3',
      'tx-2::tx-3',
    ]);

    const swapped = {
      ...cluster,
      keep: txC,
      duplicates: [txA, txB],
    };

    expect(getClusterMemberKey(cluster)).toBe('tx-1::tx-2::tx-3');
    expect(getClusterMemberKey(swapped)).toBe(getClusterMemberKey(cluster));
    expect(getClusterPairKeys(swapped)).toEqual(getClusterPairKeys(cluster));

    // 4-way cluster -> C(4, 2) = 6 unique pair keys; 1-row degenerate -> []
    const fourWay = { ...cluster, duplicates: [txB, txC, txD] };
    expect(getClusterPairKeys(fourWay)).toHaveLength(6);
    expect(getClusterMemberKey({ ...fourWay, keep: txD, duplicates: [txC, txA, txB] })).toBe(
      getClusterMemberKey(fourWay),
    );
    expect(getClusterPairKeys({ keep: txA, duplicates: [] })).toEqual([]);
  });

  it('sanitizes malformed inputs, self-pairs, prototype-pollution keys, duplicates, and order in parse/serialize', () => {
    expect(parseIgnoredDuplicatesConfig(null)).toEqual([]);
    expect(parseIgnoredDuplicatesConfig(undefined)).toEqual([]);
    expect(parseIgnoredDuplicatesConfig('')).toEqual([]);
    expect(parseIgnoredDuplicatesConfig('not-json')).toEqual([]);
    expect(parseIgnoredDuplicatesConfig('{"a":"b"}')).toEqual([]);
    expect(parseIgnoredDuplicatesConfig('123')).toEqual([]);
    expect(parseIgnoredDuplicatesConfig('null')).toEqual([]);

    const dirtyRaw = JSON.stringify([
      'tx-b::tx-a',
      'tx-a::tx-b',
      'tx-2::tx-1',
      'tx-1::tx-1',
      '%74x-1::tx-1',
      '',
      '   ',
      '%20::tx-1',
      'single-id',
      'a::b::c',
      '::missing-left',
      'missing-right::',
      'bad%ZZ::tx-1',
      '__proto__',
      '__proto__::tx-1',
      'tx-1::constructor',
      'prototype::tx-2',
      '%5F%5Fproto%5F%5F::tx-3',
      'tx-3::%63onstructor',
      '%70rototype::tx-3',
      123,
      null,
    ]);

    expect(parseIgnoredDuplicatesConfig(dirtyRaw)).toEqual([
      'tx-1::tx-2',
      'tx-a::tx-b',
    ]);

    const serialized = serializeIgnoredDuplicatesConfig([
      'tx-b::tx-a',
      'tx-a::tx-b',
      'tx-self::tx-self',
      '__proto__::tx-1',
      'malformed',
      'tx-z::tx-m',
    ]);
    expect(serialized).toBe('["tx-a::tx-b","tx-m::tx-z"]');
    expect(parseIgnoredDuplicatesConfig(serialized)).toEqual([
      'tx-a::tx-b',
      'tx-m::tx-z',
    ]);
  });

  it('performs atomic config read-modify-write round-trip through WebStorageSQLFallback', async () => {
    const storageMap = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, val: string) => {
        storageMap.set(key, val);
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
      clear: () => {
        storageMap.clear();
      },
    });

    const store = new WebStorageSQLFallback();
    const txA = makeTx({ id: 'w:café%1', description: 'Mercado Bom', amount: 40 });
    const txB = makeTx({ id: 'w:🚀%2', description: 'Mercado Bom', amount: 40 });
    const initial = detectDuplicateTransactions([txA, txB]);
    expect(initial.clusters).toHaveLength(1);

    const upsertConfigSql = `INSERT INTO config (key, user_id, value, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, NULL)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        user_id = COALESCE(excluded.user_id, config.user_id),
        updated_at = excluded.updated_at,
        deleted_at = NULL`;

    // Seed corrupt config with an existing user_id to verify recovery + COALESCE user_id preservation
    store.exec(upsertConfigSql, [
      IGNORED_DUPLICATES_CONFIG_KEY,
      'user-42',
      '{corrupt-json',
      '2026-06-10T11:59:00.000Z',
    ]);

    await store.withTransaction(async () => {
      const existing = store.query(
        'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
        [IGNORED_DUPLICATES_CONFIG_KEY],
      );
      const nextSet = new Set(
        parseIgnoredDuplicatesConfig(existing[0]?.value as string | undefined),
      );
      for (const pairKey of getClusterPairKeys(initial.clusters[0])) {
        nextSet.add(pairKey);
      }
      store.exec(upsertConfigSql, [
        IGNORED_DUPLICATES_CONFIG_KEY,
        null,
        serializeIgnoredDuplicatesConfig(nextSet),
        '2026-06-10T12:00:00.000Z',
      ]);
    });

    // Simulate reload from localStorage in a fresh WebStorageSQLFallback instance
    const reloaded = new WebStorageSQLFallback();
    const rows = reloaded.query(
      'SELECT value, user_id FROM config WHERE key = ? AND deleted_at IS NULL',
      [IGNORED_DUPLICATES_CONFIG_KEY],
    );
    const ignoredPairKeys = parseIgnoredDuplicatesConfig(rows[0]?.value as string | undefined);
    const expectedKey = makeDuplicatePairKey(txA.id, txB.id);
    expect(ignoredPairKeys).toEqual([expectedKey]);
    expect(rows[0]?.user_id).toBe('user-42');

    const afterIgnore = detectDuplicateTransactions([txA, txB], { ignoredPairKeys });
    expect(afterIgnore.clusters).toHaveLength(0);
    expect(afterIgnore.duplicateCount).toBe(0);

    // Atomic reset back to empty array restores detection while keeping user_id
    await reloaded.withTransaction(async () => {
      reloaded.exec(upsertConfigSql, [
        IGNORED_DUPLICATES_CONFIG_KEY,
        null,
        serializeIgnoredDuplicatesConfig([]),
        '2026-06-10T12:05:00.000Z',
      ]);
    });
    const afterResetRows = reloaded.query(
      'SELECT value, user_id FROM config WHERE key = ? AND deleted_at IS NULL',
      [IGNORED_DUPLICATES_CONFIG_KEY],
    );
    const resetKeys = parseIgnoredDuplicatesConfig(afterResetRows[0]?.value as string | undefined);
    expect(resetKeys).toEqual([]);
    expect(afterResetRows[0]?.user_id).toBe('user-42');
    expect(detectDuplicateTransactions([txA, txB], { ignoredPairKeys: resetKeys }).duplicateCount).toBe(1);
  });
});
