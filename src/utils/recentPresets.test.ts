import { describe, it, expect } from 'vitest';
import type { Transaction } from '../db/db';
import { computeRecentPresets } from './recentPresets';

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: overrides.id ?? 'tx-1',
    amount: overrides.amount ?? 50,
    type: overrides.type ?? 'daily',
    date: overrides.date ?? '2026-04-10T12:00:00.000Z',
    description: overrides.description ?? 'Padaria',
    tagId: overrides.tagId ?? 'tag-food',
    cardId: overrides.cardId ?? null,
    isRecurring: overrides.isRecurring ?? false,
    ...overrides,
  };
}

describe('computeRecentPresets', () => {
  const validTagIds = new Set(['tag-food', 'tag-transport', 'tag-tech']);
  const validCardIds = new Set(['card-nubank']);

  it('ranks frequent recent non-virtual transactions and strips (i/N) installment suffixes', () => {
    const transactions: Transaction[] = [
      makeTx({ id: '1', description: 'Uber', amount: 22, type: 'daily', date: '2026-04-01', tagId: 'tag-transport' }),
      makeTx({ id: '2', description: 'Uber', amount: 28, type: 'daily', date: '2026-04-08', tagId: 'tag-transport' }),
      makeTx({ id: '3', description: 'Uber', amount: 31.5, type: 'daily', date: '2026-04-12', tagId: 'tag-transport' }),
      makeTx({
        id: '4',
        description: 'Notebook (1/6)',
        amount: 500,
        type: 'credit',
        date: '2026-03-10',
        tagId: 'tag-tech',
        cardId: 'card-nubank',
      }),
      makeTx({
        id: '5',
        description: 'Notebook (2/6)',
        amount: 500,
        type: 'credit',
        date: '2026-04-10',
        tagId: 'tag-tech',
        cardId: 'card-nubank',
      }),
      makeTx({ id: '6', description: 'Padaria', amount: 18, type: 'daily', date: '2026-04-15', tagId: 'tag-food' }),
    ];

    const presets = computeRecentPresets({
      transactions,
      validTagIds,
      validCardIds,
    });

    expect(presets).toHaveLength(3);
    expect(presets[0]).toMatchObject({
      description: 'Uber',
      amount: 31.5,
      type: 'daily',
      tagId: 'tag-transport',
      cardId: null,
      count: 3,
      lastDate: '2026-04-12',
    });
    expect(presets[1]).toMatchObject({
      description: 'Notebook',
      amount: 500,
      type: 'credit',
      tagId: 'tag-tech',
      cardId: 'card-nubank',
      count: 2,
      lastDate: '2026-04-10',
    });
    expect(presets[2]).toMatchObject({
      description: 'Padaria',
      amount: 18,
      type: 'daily',
      tagId: 'tag-food',
      cardId: null,
      count: 1,
      lastDate: '2026-04-15',
    });
  });

  it('skips empty descriptions, virtual-* rows, and clears deleted tagId/cardId references', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'virtual-2026-04-10', description: 'Meta diária', amount: 100, type: 'daily' }),
      makeTx({ id: 'tx-empty', description: '   ', amount: 40, type: 'expense' }),
      makeTx({ id: 'tx-only-suffix', description: '(1/3)', amount: 40, type: 'credit' }),
      makeTx({
        id: 'tx-deleted-refs',
        description: 'Cinema',
        amount: 65,
        type: 'credit',
        date: '2026-04-11',
        tagId: 'tag-deleted',
        cardId: 'card-deleted',
      }),
    ];

    const presets = computeRecentPresets({
      transactions,
      validTagIds,
      validCardIds,
    });

    expect(presets).toHaveLength(1);
    expect(presets[0]).toMatchObject({
      description: 'Cinema',
      amount: 65,
      type: 'credit',
      tagId: '',
      cardId: null,
      count: 1,
      lastDate: '2026-04-11',
    });
  });

  it('deduplicates by normalized description + type using most recent amount/tag/card, capped at limit (default 5)', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'a1', description: 'Café', amount: 10, type: 'daily', date: '2026-04-01', tagId: 'tag-food' }),
      makeTx({ id: 'a2', description: '  cafe  ', amount: 14, type: 'daily', date: '2026-04-12', tagId: 'tag-transport' }),
      // Same description but different type must be a distinct preset
      makeTx({ id: 'a3', description: 'Café', amount: 80, type: 'expense', date: '2026-04-11', tagId: 'tag-food' }),
      makeTx({ id: 'b1', description: 'Almoço', amount: 45, type: 'daily', date: '2026-04-14' }),
      makeTx({ id: 'c1', description: 'Farmácia', amount: 90, type: 'expense', date: '2026-04-13' }),
      makeTx({ id: 'd1', description: 'Mercado', amount: 250, type: 'expense', date: '2026-04-10' }),
      makeTx({ id: 'e1', description: 'Academia', amount: 120, type: 'expense', date: '2026-04-05' }),
    ];

    const presets = computeRecentPresets({
      transactions,
      validTagIds,
      validCardIds,
    });

    // Default limit is 5
    expect(presets).toHaveLength(5);
    // 'Café' (daily) has count 2 -> first, using the most recent entry (2026-04-12, amount 14, tag-transport)
    expect(presets[0]).toMatchObject({
      description: 'cafe',
      amount: 14,
      type: 'daily',
      tagId: 'tag-transport',
      count: 2,
      lastDate: '2026-04-12',
    });
    // Remaining 4 sorted by lastDate descending: Almoço (14), Farmácia (13), Café expense (11), Mercado (10); Academia (05) dropped
    expect(presets.slice(1).map((p) => `${p.description}:${p.type}`)).toEqual([
      'Almoço:daily',
      'Farmácia:expense',
      'Café:expense',
      'Mercado:expense',
    ]);

    // Custom limit works
    const top2 = computeRecentPresets({
      transactions,
      validTagIds,
      validCardIds,
      limit: 2,
    });
    expect(top2).toHaveLength(2);
    expect(top2[0].count).toBe(2);
    expect(top2[1].description).toBe('Almoço');
  });
});
