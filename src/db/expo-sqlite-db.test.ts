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

import { db, dbEvents, runWithSyncWriteOrigin, setConfigValue } from './expo-sqlite-db';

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
      expect(globalListener).toHaveBeenCalledWith(undefined, 'local_only');
      expect(txListener).toHaveBeenCalledTimes(1);
      expect(txListener).toHaveBeenCalledWith(undefined, 'local_only');
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
    }
  });

  it('preserves global invalidation (undefined) when an unknown statement runs inside a transaction followed by a known table write', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const tagsListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);
    const subTags = dbEvents.subscribe(tagsListener, ['tags']);

    try {
      await db.withTransactionAsync(async () => {
        await db.exec('PRAGMA user_version = 1');
        await db.exec(
          'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
          ['tx-after-unknown', 15, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
        );
      });

      expect(globalListener).toHaveBeenCalledTimes(1);
      expect(globalListener).toHaveBeenCalledWith(undefined, 'local');
      expect(txListener).toHaveBeenCalledTimes(1);
      expect(txListener).toHaveBeenCalledWith(undefined, 'local');
      expect(tagsListener).toHaveBeenCalledTimes(1);
      expect(tagsListener).toHaveBeenCalledWith(undefined, 'local');
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
      subTags.unsubscribe();
    }
  });

  it('emits 0 events on a thrown transaction and restores normal emission afterwards', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);

    try {
      await expect(
        db.withTransactionAsync(async () => {
          await db.exec(
            'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
            ['tx-throw-1', 99, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
          );
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');

      expect(globalListener).not.toHaveBeenCalled();
      expect(txListener).not.toHaveBeenCalled();

      await db.exec(
        'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
        ['tx-after-throw', 10, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
      );
      expect(globalListener).toHaveBeenCalledTimes(1);
      const emitted = globalListener.mock.calls[0][0] as ReadonlySet<string> | undefined;
      expect(Array.from(emitted ?? [])).toEqual(['transactions']);
      expect(txListener).toHaveBeenCalledTimes(1);
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
    }
  });

  it('defers nested withTransactionAsync events until the outermost commit and merges changed tables', async () => {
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
          ['tx-outer', 20, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
        );

        await db.withTransactionAsync(async () => {
          await db.exec(
            'INSERT INTO tags (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
            ['tag-inner', 'Food', '#457753', '2026-12-27T12:00:00.000Z'],
          );
        });

        // Must NOT have emitted while outer transaction is still open
        expect(globalListener).not.toHaveBeenCalled();
        expect(txListener).not.toHaveBeenCalled();
        expect(tagsListener).not.toHaveBeenCalled();
      });

      expect(globalListener).toHaveBeenCalledTimes(1);
      const emitted = globalListener.mock.calls[0][0] as ReadonlySet<string> | undefined;
      expect(emitted).toBeInstanceOf(Set);
      expect(Array.from(emitted ?? []).sort()).toEqual(['tags', 'transactions']);
      expect(txListener).toHaveBeenCalledTimes(1);
      expect(tagsListener).toHaveBeenCalledTimes(1);
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
      subTags.unsubscribe();
    }
  });

  it('defers nested clearAllLocalData() global invalidation until the outermost transaction commits', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);

    try {
      await db.withTransactionAsync(async () => {
        await db.clearAllLocalData();
        expect(globalListener).not.toHaveBeenCalled();
        expect(txListener).not.toHaveBeenCalled();

        await db.exec(
          'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
          ['tx-after-nested-clear', 5, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
        );
        expect(globalListener).not.toHaveBeenCalled();
      });

      expect(globalListener).toHaveBeenCalledTimes(1);
      expect(globalListener).toHaveBeenCalledWith(undefined, 'local');
      expect(txListener).toHaveBeenCalledTimes(1);
      expect(txListener).toHaveBeenCalledWith(undefined, 'local');
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
    }
  });

  it('preserves recurring_indefinite = NULL while coercing 0 and 1 to booleans', async () => {
    await db.exec(
      'INSERT INTO transactions (id, amount, type, date, recurring_indefinite, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      ['tx-indef-null', 10, 'expense', '2026-12-27', null, '2026-12-27T12:00:00.000Z'],
    );
    await db.exec(
      'INSERT INTO transactions (id, amount, type, date, recurring_indefinite, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      ['tx-indef-false', 20, 'expense', '2026-12-27', 0, '2026-12-27T12:00:00.000Z'],
    );
    await db.exec(
      'INSERT INTO transactions (id, amount, type, date, recurring_indefinite, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
      ['tx-indef-true', 30, 'expense', '2026-12-27', 1, '2026-12-27T12:00:00.000Z'],
    );

    const rows = await db.query<{ id: string; recurringIndefinite: boolean | null }>(
      'SELECT id, recurring_indefinite FROM transactions WHERE deleted_at IS NULL',
    );
    const byId = new Map(rows.map((r) => [r.id, r.recurringIndefinite]));
    expect(byId.get('tx-indef-null')).toBeNull();
    expect(byId.get('tx-indef-false')).toBe(false);
    expect(byId.get('tx-indef-true')).toBe(true);
  });

  it('merges changed tables and emits once for concurrent Promise.all([txA, txB])', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const tagsListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);
    const subTags = dbEvents.subscribe(tagsListener, ['tags']);

    try {
      await Promise.all([
        db.withTransactionAsync(async () => {
          await db.exec(
            'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
            ['tx-conc-a', 15, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
          );
          await Promise.resolve();
        }),
        db.withTransactionAsync(async () => {
          await db.exec(
            'INSERT INTO tags (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
            ['tag-conc-b', 'Concurrent', '#457753', '2026-12-27T12:00:00.000Z'],
          );
          await Promise.resolve();
        }),
      ]);

      expect(globalListener).toHaveBeenCalledTimes(1);
      const emitted = globalListener.mock.calls[0][0] as ReadonlySet<string> | undefined;
      expect(emitted).toBeInstanceOf(Set);
      expect(Array.from(emitted ?? []).sort()).toEqual(['tags', 'transactions']);
      expect(txListener).toHaveBeenCalledTimes(1);
      expect(tagsListener).toHaveBeenCalledTimes(1);
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
      subTags.unsubscribe();
    }
  });

  it('still emits committed tables when concurrent txA succeeds and txB throws', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);

    let releaseB!: () => void;
    const waitForB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });

    try {
      const txA = db.withTransactionAsync(async () => {
        await db.exec(
          'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
          ['tx-conc-ok', 55, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
        );
      });

      const txB = db.withTransactionAsync(async () => {
        await waitForB;
        throw new Error('concurrent boom');
      });

      await txA;
      // txB is still open, so activeTxDepth > 0 and event is deferred
      expect(globalListener).not.toHaveBeenCalled();

      releaseB();
      await expect(txB).rejects.toThrow('concurrent boom');

      expect(globalListener).toHaveBeenCalledTimes(1);
      const emitted = globalListener.mock.calls[0][0] as ReadonlySet<string> | undefined;
      expect(emitted).toBeInstanceOf(Set);
      expect(Array.from(emitted ?? [])).toEqual(['transactions']);
      expect(txListener).toHaveBeenCalledTimes(1);
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
    }
  });

  it('emits 0 events when concurrent txA and txB both fail, then restores normal emission', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);

    let releaseB!: () => void;
    const waitForB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });

    try {
      const txA = db.withTransactionAsync(async () => {
        await db.exec(
          'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
          ['tx-both-fail-a', 10, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
        );
        throw new Error('fail A');
      });

      const txB = db.withTransactionAsync(async () => {
        await waitForB;
        await db.exec(
          'INSERT INTO tags (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
          ['tag-both-fail-b', 'Fail', '#457753', '2026-12-27T12:00:00.000Z'],
        );
        throw new Error('fail B');
      });

      await expect(txA).rejects.toThrow('fail A');
      releaseB();
      await expect(txB).rejects.toThrow('fail B');

      expect(globalListener).not.toHaveBeenCalled();
      expect(txListener).not.toHaveBeenCalled();

      await db.exec(
        'INSERT INTO transactions (id, amount, type, date, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
        ['tx-after-both-fail', 12, 'expense', '2026-12-27', '2026-12-27T12:00:00.000Z'],
      );
      expect(globalListener).toHaveBeenCalledTimes(1);
      expect(txListener).toHaveBeenCalledTimes(1);
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
    }
  });

  it('preserves wildcard invalidation (undefined) across concurrent transactions when merged with specific table writes', async () => {
    const globalListener = vi.fn();
    const txListener = vi.fn();
    const tagsListener = vi.fn();
    const subGlobal = dbEvents.subscribe(globalListener);
    const subTx = dbEvents.subscribe(txListener, ['transactions']);
    const subTags = dbEvents.subscribe(tagsListener, ['tags']);

    try {
      await Promise.all([
        db.withTransactionAsync(async () => {
          await db.exec('PRAGMA user_version = 2');
          await Promise.resolve();
        }),
        db.withTransactionAsync(async () => {
          await Promise.resolve();
          await db.exec(
            'INSERT INTO tags (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
            ['tag-after-wildcard', 'Wildcard', '#457753', '2026-12-27T12:00:00.000Z'],
          );
        }),
      ]);

      expect(globalListener).toHaveBeenCalledTimes(1);
      expect(globalListener).toHaveBeenCalledWith(undefined, 'local');
      expect(txListener).toHaveBeenCalledTimes(1);
      expect(txListener).toHaveBeenCalledWith(undefined, 'local');
      expect(tagsListener).toHaveBeenCalledTimes(1);
      expect(tagsListener).toHaveBeenCalledWith(undefined, 'local');
    } finally {
      subGlobal.unsubscribe();
      subTx.unsubscribe();
      subTags.unsubscribe();
    }
  });

  it('tags dbEvents origin as local, sync, or local_only accurately', async () => {
    const events: Array<{ tables: string[] | undefined; origin: string | undefined }> = [];
    const sub = dbEvents.subscribe((changed, origin) => {
      events.push({ tables: changed ? Array.from(changed) : undefined, origin });
    });

    try {
      await db.exec(
        'INSERT INTO tags (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
        ['tag-origin-local', 'Local', '#457753', '2027-01-01T12:00:00.000Z'],
      );
      await runWithSyncWriteOrigin(async () => {
        await db.exec(
          'INSERT INTO tags (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
          ['tag-origin-sync', 'Sync', '#457753', '2027-01-01T12:00:00.000Z'],
        );
      });
      await setConfigValue('onboarding_seen', '1');
      await setConfigValue('daily_divisor', '20');
      await runWithSyncWriteOrigin(async () => {
        await setConfigValue('onboarding_seen', '1');
      });

      expect(events).toEqual([
        { tables: ['tags'], origin: 'local' },
        { tables: ['tags'], origin: 'sync' },
        { tables: ['config'], origin: 'local_only' },
        { tables: ['config'], origin: 'local' },
        { tables: ['config'], origin: 'sync' },
      ]);
    } finally {
      sub.unsubscribe();
    }
  });
});

describe('setConfigValue user_id stamping', () => {
  beforeEach(async () => {
    await db.clearAllLocalData();
  });

  it('stamps last_signed_in_user_id on syncable config keys when userId is omitted', async () => {
    await setConfigValue('last_signed_in_user_id', 'user-signed-in');
    await setConfigValue('tag_budgets_v1', JSON.stringify({ food: 500 }));

    const rows = await db.query<{ key: string; userId: string | null; value: string }>(
      'SELECT key, user_id, value FROM config WHERE key IN (?, ?)',
      ['last_signed_in_user_id', 'tag_budgets_v1']
    );
    const byKey = new Map(rows.map((r) => [r.key, r]));
    expect(byKey.get('last_signed_in_user_id')?.userId).toBeNull();
    expect(byKey.get('tag_budgets_v1')?.userId).toBe('user-signed-in');
  });

  it('does not stamp user_id on local-only keys or when userId is explicitly null', async () => {
    await setConfigValue('last_signed_in_user_id', 'user-signed-in');
    await setConfigValue('last_synced_at', '2026-09-01T10:00:00.000Z');
    await setConfigValue('tag_budgets_v1', JSON.stringify({ food: 300 }), null);

    const rows = await db.query<{ key: string; userId: string | null }>(
      'SELECT key, user_id FROM config WHERE key IN (?, ?)',
      ['last_synced_at', 'tag_budgets_v1']
    );
    const byKey = new Map(rows.map((r) => [r.key, r]));
    expect(byKey.get('last_synced_at')?.userId).toBeNull();
    expect(byKey.get('tag_budgets_v1')?.userId).toBeNull();
  });

  it('preserves existing user_id via COALESCE when explicitly updated with null', async () => {
    await setConfigValue('tag_budgets_v1', JSON.stringify({ food: 300 }), 'user-owner');
    await setConfigValue('tag_budgets_v1', JSON.stringify({ food: 450 }), null);

    const rows = await db.query<{ userId: string | null; value: string }>(
      'SELECT user_id, value FROM config WHERE key = ?',
      ['tag_budgets_v1']
    );
    expect(rows[0]?.userId).toBe('user-owner');
    expect(rows[0]?.value).toBe(JSON.stringify({ food: 450 }));
  });

  it('keeps user_id null when updating last_signed_in_user_id repeatedly without recursion', async () => {
    await setConfigValue('last_signed_in_user_id', 'user-1');
    await setConfigValue('last_signed_in_user_id', 'user-2');

    const rows = await db.query<{ userId: string | null; value: string }>(
      'SELECT user_id, value FROM config WHERE key = ?',
      ['last_signed_in_user_id']
    );
    expect(rows[0]?.userId).toBeNull();
    expect(rows[0]?.value).toBe('user-2');
  });
});
