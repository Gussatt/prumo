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
  randomUUID: () => `batch-uuid-${++uuidSeq}`,
}));

vi.mock('../lib/supabase', () => ({
  supabase: null,
}));

import { db, dbEvents, type Transaction } from '../db/db';
import {
  planBatchAssignTag,
  planBatchChangeType,
  planBatchShiftDate,
} from '../utils/batchTransactions';
import {
  applyBatchTransactionUpdates,
  createQuickTransaction,
  restoreTransactions,
  softDeleteTransactions,
} from './useTransaction';

describe('applyBatchTransactionUpdates & batch undo DB roundtrip', () => {
  beforeEach(async () => {
    uuidSeq = 0;
    await db.clearAllLocalData();
  });

  it('persists batch tag, type (clearing cardId), and date shift updates and restores losslessly on undo', async () => {
    const [ccId] = await createQuickTransaction({
      amount: 120,
      description: 'Compra cartão',
      dateYmd: '2026-05-10',
      type: 'credit',
      tagId: 'tag-old',
      cardId: 'card-nu',
    });
    const [dailyId] = await createQuickTransaction({
      amount: 25,
      description: 'Café',
      dateYmd: '2026-05-10',
      type: 'daily',
      tagId: null,
    });

    const initialRows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );

    // 1. Batch assign tag
    const tagPlan = planBatchAssignTag(initialRows, [ccId, dailyId], 'tag-new');
    await applyBatchTransactionUpdates(tagPlan.updates);

    let after = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    expect(after.every((r) => r.tagId === 'tag-new')).toBe(true);
    expect(after.find((r) => r.id === ccId)?.cardId).toBe('card-nu');

    // Undo tag assignment
    await applyBatchTransactionUpdates(tagPlan.beforeSnapshot);
    after = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    expect(after.find((r) => r.id === ccId)?.tagId).toBe('tag-old');
    expect(after.find((r) => r.id === dailyId)?.tagId).toBeNull();

    // 2. Batch change type away from credit -> clears cardId, undo restores cardId
    const typePlan = planBatchChangeType(after, [ccId, dailyId], 'expense');
    await applyBatchTransactionUpdates(typePlan.updates);

    after = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    expect(after.every((r) => r.type === 'expense' && r.cardId === null)).toBe(true);

    await applyBatchTransactionUpdates(typePlan.beforeSnapshot);
    after = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    expect(after.find((r) => r.id === ccId)?.type).toBe('credit');
    expect(after.find((r) => r.id === ccId)?.cardId).toBe('card-nu');
    expect(after.find((r) => r.id === dailyId)?.type).toBe('daily');

    // 3. Batch shift date -> shifts independently and undo restores exact raw date
    const shiftPlan = planBatchShiftDate(after, [ccId, dailyId], 5);
    await applyBatchTransactionUpdates(shiftPlan.updates);

    after = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    expect(after.every((r) => r.date === '2026-05-15T12:00:00.000Z')).toBe(true);

    await applyBatchTransactionUpdates(shiftPlan.beforeSnapshot);
    after = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    expect(after.every((r) => r.date === '2026-05-10T12:00:00.000Z')).toBe(true);

    // 4. Bulk soft delete + restore
    await softDeleteTransactions([ccId, dailyId]);
    expect(
      await db.query<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL')
    ).toHaveLength(0);

    await restoreTransactions([ccId, dailyId]);
    expect(
      await db.query<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL')
    ).toHaveLength(2);
  });

  it('skips synthetic/empty updates and emits a single transactions notification per batch', async () => {
    const [id1] = await createQuickTransaction({
      amount: 10,
      description: 'Item',
      dateYmd: '2026-05-10',
      type: 'daily',
    });

    let notifications = 0;
    const sub = dbEvents.subscribe(() => {
      notifications += 1;
    }, ['transactions']);

    try {
      await applyBatchTransactionUpdates([
        {
          id: 'virtual-daily-1',
          tagId: 'x',
          type: 'daily',
          cardId: null,
          date: '2026-05-10T12:00:00.000Z',
        },
        {
          id: `${id1}__occ_2026-05-11`,
          tagId: 'x',
          type: 'daily',
          cardId: null,
          date: '2026-05-11T12:00:00.000Z',
        },
      ]);
      expect(notifications).toBe(0);

      await applyBatchTransactionUpdates([
        {
          id: id1,
          tagId: 'tag-ok',
          type: 'expense',
          cardId: null,
          date: '2026-05-12T12:00:00.000Z',
        },
      ]);
      expect(notifications).toBe(1);
    } finally {
      sub.unsubscribe();
    }
  });
});
