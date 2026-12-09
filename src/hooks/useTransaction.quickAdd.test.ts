import { beforeEach, describe, expect, it, vi } from 'vitest';

const memoryStorage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => memoryStorage.get(key) ?? null,
    setItem: (key: string, val: string) => {
      memoryStorage.set(key, val);
    },
    removeItem: (key: string) => {
      memoryStorage.delete(key);
    },
    clear: () => {
      memoryStorage.clear();
    },
  },
  configurable: true,
});

let uuidSeq = 0;

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
}));

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn().mockRejectedValue(new Error('force WebStorageSQLFallback in test')),
}));

vi.mock('expo-crypto', () => ({
  randomUUID: () => `quick-uuid-${++uuidSeq}`,
}));

vi.mock('../lib/supabase', () => ({
  supabase: null,
}));

import { db, dbEvents, type Transaction } from '../db/db';
import { createQuickTransaction, softDeleteTransactions } from './useTransaction';

describe('useTransaction quick-add helpers', () => {
  beforeEach(async () => {
    uuidSeq = 0;
    await db.clearAllLocalData();
  });

  it('persists a single quick transaction with local-noon ISO date, tagId, and strips cardId on non-credit types', async () => {
    const createdIds = await createQuickTransaction({
      amount: 18.5,
      description: '  Café  ',
      dateYmd: '2026-12-09',
      type: 'daily',
      tagId: 'tag-food',
      cardId: 'card-nu',
      installments: null,
    });

    expect(createdIds).toEqual(['quick-uuid-1']);

    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'quick-uuid-1',
      amount: 18.5,
      type: 'daily',
      date: '2026-12-09T12:00:00.000Z',
      description: 'Café',
      tagId: 'tag-food',
      cardId: null,
      isRecurring: false,
      installmentGroupId: null,
      installmentIndex: null,
      installmentTotal: null,
    });

    await softDeleteTransactions(createdIds);

    const activeAfterUndo = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(activeAfterUndo).toHaveLength(0);

    const allRows = await db.query<Transaction>('SELECT * FROM transactions WHERE id = ?', [
      createdIds[0],
    ]);
    expect(allRows).toHaveLength(1);
    expect(allRows[0].deletedAt).toBeTruthy();
  });

  it('keeps cardId on credit quick transactions', async () => {
    const createdIds = await createQuickTransaction({
      amount: 32,
      description: 'Uber nubank',
      dateYmd: '2026-12-09',
      type: 'credit',
      tagId: 'tag-transport',
      cardId: 'card-nu',
    });

    expect(createdIds).toHaveLength(1);
    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(rows[0]).toMatchObject({
      amount: 32,
      type: 'credit',
      tagId: 'tag-transport',
      cardId: 'card-nu',
    });
  });

  it('creates N monthly installment rows atomically with cent-accurate split and soft-deletes all on undo', async () => {
    const createdIds = await createQuickTransaction({
      amount: 100,
      description: 'Fone',
      dateYmd: '2026-12-09',
      type: 'credit',
      tagId: 'tag-tech',
      cardId: 'card-nu',
      installments: 3,
    });

    expect(createdIds).toHaveLength(3);

    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY installment_index ASC'
    );
    expect(rows).toHaveLength(3);

    expect(rows.map((r) => r.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(rows.map((r) => r.description)).toEqual(['Fone (1/3)', 'Fone (2/3)', 'Fone (3/3)']);
    expect(rows.map((r) => String(r.date))).toEqual([
      '2026-12-09T12:00:00.000Z',
      '2027-01-09T12:00:00.000Z',
      '2027-02-09T12:00:00.000Z',
    ]);
    expect(rows.every((r) => r.installmentGroupId === rows[0].installmentGroupId)).toBe(true);
    expect(rows.every((r) => r.installmentTotal === 3)).toBe(true);
    expect(rows.every((r) => r.cardId === 'card-nu' && r.tagId === 'tag-tech')).toBe(true);

    await softDeleteTransactions(createdIds);

    const activeAfterUndo = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(activeAfterUndo).toHaveLength(0);

    const allRows = await db.query<Transaction>('SELECT * FROM transactions');
    expect(allRows).toHaveLength(3);
    expect(allRows.every((r) => Boolean(r.deletedAt))).toBe(true);
  });

  it('rejects invalid amount or invalid date', async () => {
    await expect(
      createQuickTransaction({
        amount: 0,
        description: 'Café',
        dateYmd: '2026-12-09',
        type: 'daily',
      })
    ).rejects.toThrow(/amount/i);

    await expect(
      createQuickTransaction({
        amount: 10,
        description: 'Café',
        dateYmd: '2026-02-30',
        type: 'daily',
      })
    ).rejects.toThrow(/date/i);
  });

  it('emits transactions dbEvents on quick create and undo, and handles empty/repeated undo safely', async () => {
    let txNotifications = 0;
    const sub = dbEvents.subscribe(() => {
      txNotifications += 1;
    }, ['transactions']);

    try {
      const ids = await createQuickTransaction({
        amount: 45,
        description: 'Almoço',
        dateYmd: '2026-12-09',
        type: 'daily',
      });
      expect(txNotifications).toBe(1);

      await softDeleteTransactions([...ids, ...ids, '']);
      expect(txNotifications).toBe(2);

      // Empty array is a no-op and should not trigger unnecessary DB notifications
      await softDeleteTransactions([]);
      expect(txNotifications).toBe(2);
    } finally {
      sub.unsubscribe();
    }
  });
});
