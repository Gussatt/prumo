import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import {
  detectDuplicateTransactions,
  normalizeDuplicateDescription,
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

  it('respects calendar day difference across month boundaries', () => {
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
  });

  it('matches similar descriptions via accent/case normalization, substring (>=5 chars), and token Jaccard (>=0.6)', () => {
    // Accent + case + punctuation
    const accentMatch = detectDuplicateTransactions([
      makeTx({ id: 'a1', description: 'Café, Pão!' }),
      makeTx({ id: 'a2', description: 'cafe pao' }),
    ]);
    expect(accentMatch.duplicateCount).toBe(1);

    // Substring match for length >= 5
    const substringMatch = detectDuplicateTransactions([
      makeTx({ id: 's1', description: 'Mercado Livre' }),
      makeTx({ id: 's2', description: 'Compra Mercado Livre SP' }),
    ]);
    expect(substringMatch.duplicateCount).toBe(1);

    // Short (<5 chars) substring should NOT match when Jaccard < 0.6
    const shortNoMatch = detectDuplicateTransactions([
      makeTx({ id: 'sh1', description: 'Cafe' }),
      makeTx({ id: 'sh2', description: 'Cafe Central' }),
    ]);
    expect(shortNoMatch.duplicateCount).toBe(0);

    // Token Jaccard >= 0.6 (3/4 = 0.75)
    const jaccardMatch = detectDuplicateTransactions([
      makeTx({ id: 'j1', description: 'Restaurante Bom Sabor' }),
      makeTx({ id: 'j2', description: 'Bom Sabor Restaurante Ltda' }),
    ]);
    expect(jaccardMatch.duplicateCount).toBe(1);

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
      // Recurring
      makeTx({ id: 'rec-true-1', isRecurring: true, description: 'Aluguel' }),
      makeTx({ id: 'rec-true-2', isRecurring: false, description: 'Aluguel' }),
      // Installments
      makeTx({ id: 'inst-1', installmentGroupId: 'grp-1', description: 'Notebook' }),
      makeTx({ id: 'inst-2', installmentGroupId: 'grp-1', description: 'Notebook' }),
      // Invalid date
      makeTx({ id: 'bad-date-1', date: '', description: 'Invalid Date' }),
      makeTx({ id: 'bad-date-2', date: 'not-a-date', description: 'Invalid Date' }),
      // Non-positive or non-finite amount
      makeTx({ id: 'zero-1', amount: 0, description: 'Zero' }),
      makeTx({ id: 'zero-2', amount: 0, description: 'Zero' }),
      makeTx({ id: 'neg-1', amount: -20, description: 'Negative' }),
      makeTx({ id: 'nan-1', amount: Number.NaN, description: 'NaN' }),
      // Empty normalized descriptions
      makeTx({ id: 'empty-1', description: '   ' }),
      makeTx({ id: 'empty-2', description: '---' }),
      // Different transaction types
      makeTx({ id: 'type-inc', type: 'income', amount: 200, description: 'Transferencia Pix' }),
      makeTx({ id: 'type-exp', type: 'expense', amount: 200, description: 'Transferencia Pix' }),
    ];

    const result = detectDuplicateTransactions(txs);
    expect(result.clusters).toEqual([]);
    expect(result.duplicateCount).toBe(0);
    expect(result.potentialSavings).toBe(0);
  });

  it('prevents single-linkage chaining across consecutive days even when middle entries have richer metadata', () => {
    const txs = [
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

    const result = detectDuplicateTransactions(txs);

    // Must form two separate 2-item clusters ({d1, d2} and {d3, d4}) rather than chaining all 4 into 1 cluster
    expect(result.clusters).toHaveLength(2);
    expect(result.duplicateCount).toBe(2);
    expect(result.potentialSavings).toBe(24);
    expect(result.clusters[0].keep.id).toBe('d3');
    expect(result.clusters[0].duplicates.map((d) => d.id)).toEqual(['d4']);
    expect(result.clusters[1].keep.id).toBe('d2');
    expect(result.clusters[1].duplicates.map((d) => d.id)).toEqual(['d1']);
  });
});
