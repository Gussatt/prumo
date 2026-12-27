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

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
}));

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn().mockRejectedValue(new Error('force WebStorageSQLFallback in test')),
}));

import { db, dbEvents } from './expo-sqlite-db';

describe('SheetingSQLiteDB withTransactionAsync event emission', () => {
  beforeEach(async () => {
    await db.clearAllLocalData();
  });

  it('emits 0 events for a no-op transaction', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);

    try {
      await db.withTransactionAsync(async () => {
        await db.query('SELECT * FROM transactions WHERE deleted_at IS NULL');
      });

      expect(globalListener).not.toHaveBeenCalled();
      expect(txListener).not.toHaveBeenCalled();
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
    }
  });

  it('emits scoped changed table set on mutation without notifying unrelated table listeners', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const tagsListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);
    const subTags = dbEvents.subscribe(tagsListener, ['tags']);

    try {
      await db.withTransactionAsync(async () => {
        await db.exec(
          'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
          ['tx-test-1', 42, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
        );
      });

      expect(globalListener).toHaveBeenCalledTimes(1);
      const emitted = globalListener.mock.calls[0][0] as ReadonlySet<string> | undefined;
      expect(emitted).toBeInstanceOf(Set);
      expect(Array.from(emitted ?? [])).toEqual(['transactions']);

      expect(txListener).toHaveBeenCalledTimes(1);
      expect(tagsListener).not.toHaveBeenCalled();
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
      subTags.unsubscribe();
    }
  });

  it('emits undefined for global invalidation on clearAllLocalData()', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);

    try {
      await db.clearAllLocalData();

      expect(globalListener).toHaveBeenCalledTimes(1);
      expect(globalListener).toHaveBeenCalledWith(undefined);
      expect(txListener).toHaveBeenCalledTimes(1);
      expect(txListener).toHaveBeenCalledWith(undefined);
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
    }
  });
});
