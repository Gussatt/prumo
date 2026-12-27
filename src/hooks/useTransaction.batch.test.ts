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
  softDeleteActiveTransactions,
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

  it('skips synthetic/whitespace IDs, deduplicates trimmed IDs, and emits a single transactions notification per batch', async () => {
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
          id: '   ',
          tagId: 'x',
          type: 'daily',
          cardId: null,
          date: '2026-05-10T12:00:00.000Z',
        },
        {
          id: '  virtual-daily-1',
          tagId: 'x',
          type: 'daily',
          cardId: null,
          date: '2026-05-10T12:00:00.000Z',
        },
        {
          id: `  ${id1}__occ_2026-05-11`,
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
          tagId: 'tag-first',
          type: 'expense',
          cardId: null,
          date: '2026-05-12T12:00:00.000Z',
        },
        {
          id: ` ${id1} `,
          tagId: 'tag-ok',
          type: 'credit',
          cardId: 'card-1',
          date: '2026-05-13T12:00:00.000Z',
        },
      ]);
      expect(notifications).toBe(1);

      const [updated] = await db.query<Transaction>(
        'SELECT * FROM transactions WHERE id = ?',
        [id1]
      );
      expect(updated.tagId).toBe('tag-ok');
      expect(updated.type).toBe('credit');
      expect(updated.cardId).toBe('card-1');
      expect(updated.date).toBe('2026-05-13T12:00:00.000Z');
      expect(updated.amount).toBe(10);
      expect(updated.description).toBe('Item');
    } finally {
      sub.unsubscribe();
    }
  });

  it('restores exact timezone-offset date strings on undo without touching unrelated columns', async () => {
    const rawTzDate = '2026-05-10T23:30:00-03:00';
    await db.exec(
      `INSERT INTO transactions (
         id, amount, type, date, description, tag_id, card_id, is_recurring,
         recurring_frequency, recurring_indefinite, recurring_count,
         installment_group_id, installment_index, installment_total,
         updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'monthly', 0, 6, NULL, NULL, NULL, ?, NULL)`,
      ['tz-rec-1', 199.9, 'credit', rawTzDate, 'Assinatura', 'tag-sub', 'card-nu', '2026-05-01T00:00:00.000Z']
    );

    const beforeRows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE id = ?',
      ['tz-rec-1']
    );
    const plan = planBatchShiftDate(beforeRows, ['tz-rec-1'], 2);
    await applyBatchTransactionUpdates(plan.updates);

    let [row] = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE id = ?',
      ['tz-rec-1']
    );
    expect(row.date).toBe('2026-05-12T12:00:00.000Z');
    expect(row.updatedAt).not.toBe('2026-05-01T00:00:00.000Z');
    expect(row.amount).toBe(199.9);
    expect(row.description).toBe('Assinatura');
    expect(row.isRecurring).toBe(true);
    expect(row.recurringFrequency).toBe('monthly');
    expect(row.recurringIndefinite).toBe(false);
    expect(row.recurringCount).toBe(6);

    await applyBatchTransactionUpdates(plan.beforeSnapshot);
    [row] = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE id = ?',
      ['tz-rec-1']
    );
    expect(row.date).toBe(rawTzDate);
    expect(row.cardId).toBe('card-nu');
    expect(row.tagId).toBe('tag-sub');
  });

  it('does not resurrect concurrently deleted rows on batch update Undo or batch delete Undo', async () => {
    const [idKeep] = await createQuickTransaction({
      amount: 40,
      description: 'Keep',
      dateYmd: '2026-05-10',
      type: 'expense',
      tagId: 'tag-a',
    });
    const [idDeletedBeforeUndo] = await createQuickTransaction({
      amount: 60,
      description: 'Deleted concurrently',
      dateYmd: '2026-05-10',
      type: 'credit',
      tagId: 'tag-a',
      cardId: 'card-nu',
    });

    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    const plan = planBatchChangeType(rows, [idKeep, idDeletedBeforeUndo], 'daily');
    await applyBatchTransactionUpdates(plan.updates);

    // Concurrent soft delete of one row before Undo
    await softDeleteTransactions([idDeletedBeforeUndo]);
    await applyBatchTransactionUpdates(plan.beforeSnapshot);

    const activeAfterUpdateUndo = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(activeAfterUpdateUndo.map((r) => r.id)).toEqual([idKeep]);
    expect(activeAfterUpdateUndo[0].type).toBe('expense');

    // softDeleteActiveTransactions skips already-deleted & synthetic IDs and returns only newly deleted IDs
    const deletedIds = await softDeleteActiveTransactions([
      idKeep,
      idDeletedBeforeUndo,
      ` ${idKeep} `,
      'virtual-daily-1',
      `${idKeep}__occ_2026-05-11`,
    ]);
    expect(deletedIds).toEqual([idKeep]);

    await restoreTransactions(deletedIds);
    const activeAfterDeleteUndo = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(activeAfterDeleteUndo.map((r) => r.id)).toEqual([idKeep]);

    // When nothing is active, returns [] and emits 0 notifications
    let notifications = 0;
    const sub = dbEvents.subscribe(() => {
      notifications += 1;
    }, ['transactions']);
    try {
      const noneDeleted = await softDeleteActiveTransactions([
        idDeletedBeforeUndo,
        '  virtual-1',
        '   ',
      ]);
      expect(noneDeleted).toEqual([]);
      expect(notifications).toBe(0);
    } finally {
      sub.unsubscribe();
    }
  });
});
