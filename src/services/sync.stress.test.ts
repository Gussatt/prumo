import { describe, it, expect } from 'vitest';
import {
  resolveSyncConflict,
  syncWithCloud,
  SYNC_TABLES_ORDER,
  type LocalSyncStore,
  type RemoteSyncStore,
  type SyncTableName,
  type SyncableRecord,
} from './sync';

function rowKey(table: SyncTableName, row: SyncableRecord): string {
  if (table === 'daily_status') return String(row.date);
  if (table === 'user_config') return String(row.key);
  return String(row.id);
}

class InMemoryLocalStore implements LocalSyncStore {
  tables = new Map<SyncTableName, Map<string, SyncableRecord>>();

  constructor() {
    for (const t of SYNC_TABLES_ORDER) {
      this.tables.set(t, new Map());
    }
  }

  async getConfig(key: string): Promise<string | null> {
    const row = this.tables.get('user_config')!.get(key);
    return row && !row.deleted_at ? String(row.value) : null;
  }

  async setConfig(key: string, value: string): Promise<void> {
    this.tables.get('user_config')!.set(key, {
      key,
      value,
      updated_at: new Date().toISOString(),
      deleted_at: null,
    });
  }

  async clearAllData(): Promise<void> {
    for (const map of this.tables.values()) {
      map.clear();
    }
  }

  async stampUnownedRows(userId: string): Promise<number> {
    let count = 0;
    for (const map of this.tables.values()) {
      for (const row of map.values()) {
        if (!row.user_id) {
          row.user_id = userId;
          count += 1;
        }
      }
    }
    return count;
  }

  async getRowsModifiedAfter(
    table: SyncTableName,
    sinceIso: string | null
  ): Promise<SyncableRecord[]> {
    const rows = Array.from(this.tables.get(table)!.values());
    if (!sinceIso) return rows.map((r) => ({ ...r }));
    return rows.filter((r) => r.updated_at > sinceIso).map((r) => ({ ...r }));
  }

  async getRowByKey(
    table: SyncTableName,
    row: SyncableRecord
  ): Promise<SyncableRecord | undefined> {
    const found = this.tables.get(table)!.get(rowKey(table, row));
    return found ? { ...found } : undefined;
  }

  async upsertRows(table: SyncTableName, rows: SyncableRecord[]): Promise<void> {
    const map = this.tables.get(table)!;
    for (const row of rows) {
      map.set(rowKey(table, row), { ...row });
    }
  }
}

class InMemoryCloudStore implements RemoteSyncStore {
  tables = new Map<SyncTableName, Map<string, SyncableRecord>>();
  upsertCalls = 0;
  failOnCallNumber: number | null = null;
  partialSchemaSkipped = false;

  constructor() {
    for (const t of SYNC_TABLES_ORDER) {
      this.tables.set(t, new Map());
    }
  }

  async upsertBatch(
    table: SyncTableName,
    rows: SyncableRecord[],
    serverNowIso?: string
  ): Promise<void> {
    this.upsertCalls += 1;
    if (this.failOnCallNumber !== null && this.upsertCalls === this.failOnCallNumber) {
      throw new Error('Simulated network timeout mid-sync');
    }
    const map = this.tables.get(table)!;
    for (const row of rows) {
      const compositeKey = `${row.user_id}::${rowKey(table, row)}`;
      const existing = map.get(compositeKey);
      if (resolveSyncConflict(existing, row) === 'remote') {
        // Mirror Postgres BEFORE INSERT OR UPDATE trigger:
        // preserve client logical updated_at for LWW, stamp server synced_at for pull cursors
        map.set(compositeKey, {
          ...row,
          synced_at: serverNowIso || new Date().toISOString(),
        });
      }
    }
  }

  async fetchModifiedAfter(
    table: SyncTableName,
    userId: string,
    sinceIso: string | null
  ): Promise<SyncableRecord[]> {
    const rows = Array.from(this.tables.get(table)!.values()).filter(
      (r) => r.user_id === userId
    );
    if (!sinceIso) return rows.map((r) => ({ ...r }));
    return rows.filter((r) => (r.synced_at || r.updated_at) > sinceIso).map((r) => ({ ...r }));
  }
}

describe('Cloud Sync & Migration Stress Tests', () => {
  it('resolves conflicts deterministically with LWW and tombstone preference on tie', () => {
    const older: SyncableRecord = { id: '1', amount: 50, updated_at: '2026-06-01T10:00:00.000Z', deleted_at: null };
    const newer: SyncableRecord = { id: '1', amount: 75, updated_at: '2026-06-01T10:05:00.000Z', deleted_at: null };
    expect(resolveSyncConflict(older, newer)).toBe('remote');
    expect(resolveSyncConflict(newer, older)).toBe('local');

    // Identical timestamp: soft-deleted tombstone MUST win over non-deleted row
    const alive: SyncableRecord = { id: '1', amount: 75, updated_at: '2026-06-01T10:05:00.000Z', deleted_at: null };
    const tomb: SyncableRecord = { id: '1', amount: 75, updated_at: '2026-06-01T10:05:00.000Z', deleted_at: '2026-06-01T10:05:00.000Z' };
    expect(resolveSyncConflict(alive, tomb)).toBe('remote');
    expect(resolveSyncConflict(tomb, alive)).toBe('local');
  });

  it('migrates 1,500 existing offline rows in batches and stays idempotent after mid-flight network crash', async () => {
    const local = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    // Seed 1,500 unowned local transactions (user_id = null)
    const txMap = local.tables.get('transactions')!;
    for (let i = 0; i < 1500; i++) {
      txMap.set(`tx-${i}`, {
        id: `tx-${i}`,
        user_id: null,
        amount: i + 1,
        type: i % 5 === 0 ? 'income' : 'expense',
        date: '2026-06-15T12:00:00.000Z',
        updated_at: '2026-06-15T12:00:00.000Z',
        deleted_at: null,
      });
    }

    // Fail on the 3rd batch upload (after 400 rows) to simulate network drop mid-migration
    cloud.failOnCallNumber = 3;
    await expect(
      syncWithCloud('user-A', local, cloud, () => '2026-06-16T00:00:00.000Z')
    ).rejects.toThrow('Simulated network timeout');

    // Checkpoint must NOT have been saved on failure
    expect(await local.getConfig('cloud_migrated_user_id')).toBeNull();

    // Retry when network returns -> pulls the 400 already-uploaded rows and pushes the remaining 1,100
    cloud.failOnCallNumber = null;
    const res = await syncWithCloud('user-A', local, cloud, () => '2026-06-16T00:01:00.000Z');
    expect(res.pushedCount).toBe(1100);
    expect(cloud.tables.get('transactions')!.size).toBe(1500);
    expect(await local.getConfig('cloud_migrated_user_id')).toBe('user-A');

    // Ensure local-only keys were never leaked to remote user_config
    expect(cloud.tables.get('user_config')!.size).toBe(0);
  });

  it('syncs mobile + desktop edits and propagates soft-deletes without resurrection', async () => {
    const mobile = new InMemoryLocalStore();
    const desktop = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    // Mobile creates tx-1 and syncs
    await mobile.upsertRows('transactions', [
      { id: 'tx-1', user_id: null, amount: 100, type: 'expense', updated_at: '2026-06-01T10:00:00.000Z', deleted_at: null },
    ]);
    await syncWithCloud('user-A', mobile, cloud, () => '2026-06-01T10:01:00.000Z');

    // Desktop pulls tx-1
    await syncWithCloud('user-A', desktop, cloud, () => '2026-06-01T10:02:00.000Z');
    expect((await desktop.getRowByKey('transactions', { id: 'tx-1', updated_at: '' }))?.amount).toBe(100);

    // Offline concurrent edits: Mobile updates amount at 10:05, Desktop soft-deletes at 10:06
    await mobile.upsertRows('transactions', [
      { id: 'tx-1', user_id: 'user-A', amount: 250, type: 'expense', updated_at: '2026-06-01T10:05:00.000Z', deleted_at: null },
    ]);
    await desktop.upsertRows('transactions', [
      { id: 'tx-1', user_id: 'user-A', amount: 100, type: 'expense', updated_at: '2026-06-01T10:06:00.000Z', deleted_at: '2026-06-01T10:06:00.000Z' },
    ]);

    // Both sync -> Desktop's newer tombstone wins everywhere!
    await syncWithCloud('user-A', mobile, cloud, () => '2026-06-01T10:07:00.000Z');
    await syncWithCloud('user-A', desktop, cloud, () => '2026-06-01T10:08:00.000Z');
    await syncWithCloud('user-A', mobile, cloud, () => '2026-06-01T10:09:00.000Z');

    const mobileRow = await mobile.getRowByKey('transactions', { id: 'tx-1', updated_at: '' });
    const desktopRow = await desktop.getRowByKey('transactions', { id: 'tx-1', updated_at: '' });
    expect(mobileRow?.deleted_at).toBe('2026-06-01T10:06:00.000Z');
    expect(desktopRow?.deleted_at).toBe('2026-06-01T10:06:00.000Z');
  });

  it('enforces strict multi-user isolation when switching accounts on the same device', async () => {
    const device = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    // User A creates private data and syncs
    await device.upsertRows('transactions', [
      { id: 'secret-A', user_id: null, amount: 9999, type: 'income', updated_at: '2026-06-01T10:00:00.000Z', deleted_at: null },
    ]);
    await syncWithCloud('user-A', device, cloud, () => '2026-06-01T10:01:00.000Z');

    // User B already has their own row in cloud
    await cloud.upsertBatch('transactions', [
      { id: 'tx-B', user_id: 'user-B', amount: 42, type: 'daily', updated_at: '2026-06-01T09:00:00.000Z', deleted_at: null },
    ]);

    // User B signs in on the same device -> User A's local data must be wiped and NEVER pushed to User B
    await syncWithCloud('user-B', device, cloud, () => '2026-06-01T10:05:00.000Z');

    expect(device.tables.get('transactions')!.has('secret-A')).toBe(false);
    expect(device.tables.get('transactions')!.has('tx-B')).toBe(true);
    expect(cloud.tables.get('transactions')!.has('user-B::secret-A')).toBe(false);
  });

  it('converges 3 devices across 300+ concurrent edits, installments, and tombstones after network failure', async () => {
    const mobile = new InMemoryLocalStore();
    const desktop = new InMemoryLocalStore();
    const tablet = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    // Seed 100 shared rows on mobile and sync to all 3 devices
    const initialRows: SyncableRecord[] = Array.from({ length: 100 }, (_, i) => ({
      id: `shared-${i}`,
      user_id: null,
      amount: 100 + i,
      type: i % 3 === 0 ? 'credit' : 'expense',
      updated_at: `2026-07-01T10:00:${String(i % 60).padStart(2, '0')}.000Z`,
      deleted_at: null,
    }));
    await mobile.upsertRows('transactions', initialRows);
    await syncWithCloud('user-X', mobile, cloud, () => '2026-07-01T10:05:00.000Z');
    await syncWithCloud('user-X', desktop, cloud, () => '2026-07-01T10:06:00.000Z');
    await syncWithCloud('user-X', tablet, cloud, () => '2026-07-01T10:07:00.000Z');

    // Concurrent offline churn across 3 devices:
    // - Mobile edits 0..49 at 10:10 and creates 30 new rows
    // - Desktop soft-deletes 25..74 at 10:12 (newer -> must win over Mobile on 25..49)
    // - Tablet edits 50..99 at 10:15 (newer than Desktop on 50..74) and creates 30 new rows
    await mobile.upsertRows('transactions', [
      ...Array.from({ length: 50 }, (_, i) => ({
        id: `shared-${i}`,
        user_id: 'user-X',
        amount: 500 + i,
        type: 'expense',
        updated_at: '2026-07-01T10:10:00.000Z',
        deleted_at: null,
      })),
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `mob-new-${i}`,
        user_id: 'user-X',
        amount: 50 + i,
        type: 'daily',
        updated_at: '2026-07-01T10:11:00.000Z',
        deleted_at: null,
      })),
    ]);

    await desktop.upsertRows(
      'transactions',
      Array.from({ length: 50 }, (_, idx) => {
        const i = idx + 25;
        return {
          id: `shared-${i}`,
          user_id: 'user-X',
          amount: 100 + i,
          type: 'expense',
          updated_at: '2026-07-01T10:12:00.000Z',
          deleted_at: '2026-07-01T10:12:00.000Z',
        };
      })
    );

    await tablet.upsertRows('transactions', [
      ...Array.from({ length: 50 }, (_, idx) => {
        const i = idx + 50;
        return {
          id: `shared-${i}`,
          user_id: 'user-X',
          amount: 900 + i,
          type: 'credit',
          updated_at: '2026-07-01T10:15:00.000Z',
          deleted_at: null,
        };
      }),
      ...Array.from({ length: 30 }, (_, i) => ({
        id: `tab-new-${i}`,
        user_id: 'user-X',
        amount: 75 + i,
        type: 'income',
        updated_at: '2026-07-01T10:16:00.000Z',
        deleted_at: null,
      })),
    ]);

    // Simulate network drop during Mobile push, then recover and converge all 3 devices
    cloud.failOnCallNumber = cloud.upsertCalls + 1;
    await expect(
      syncWithCloud('user-X', mobile, cloud, () => '2026-07-01T10:20:00.000Z')
    ).rejects.toThrow('Simulated network timeout');
    cloud.failOnCallNumber = null;

    await syncWithCloud('user-X', mobile, cloud, () => '2026-07-01T10:21:00.000Z');
    await syncWithCloud('user-X', desktop, cloud, () => '2026-07-01T10:22:00.000Z');
    await syncWithCloud('user-X', tablet, cloud, () => '2026-07-01T10:23:00.000Z');
    // Second convergence pass so every device pulls the other devices' pushes
    await syncWithCloud('user-X', mobile, cloud, () => '2026-07-01T10:24:00.000Z');
    await syncWithCloud('user-X', desktop, cloud, () => '2026-07-01T10:25:00.000Z');

    const snapshot = (store: InMemoryLocalStore) =>
      Array.from(store.tables.get('transactions')!.values())
        .map((r) => ({ id: r.id, amount: r.amount, deleted_at: r.deleted_at ?? null }))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)));

    const mobSnap = snapshot(mobile);
    const deskSnap = snapshot(desktop);
    const tabSnap = snapshot(tablet);

    expect(mobSnap).toHaveLength(160);
    expect(deskSnap).toEqual(mobSnap);
    expect(tabSnap).toEqual(mobSnap);
    // Spot-check LWW outcomes: shared-30 deleted by desktop (10:12 > 10:10), shared-60 updated by tablet (10:15 > 10:12)
    expect(mobSnap.find((r) => r.id === 'shared-30')?.deleted_at).toBe('2026-07-01T10:12:00.000Z');
    expect(mobSnap.find((r) => r.id === 'shared-60')?.deleted_at).toBeNull();
    expect(mobSnap.find((r) => r.id === 'shared-60')?.amount).toBe(960);
  });

  it('pulls remote changes before pushing local changes and avoids pushing pulled winners back', async () => {
    const local = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    await local.upsertRows('transactions', [
      { id: 'tx-1', user_id: 'user-A', amount: 10, type: 'expense', updated_at: '2026-08-01T10:00:00.000Z', deleted_at: null },
      { id: 'tx-2', user_id: 'user-A', amount: 20, type: 'expense', updated_at: '2026-08-01T10:05:00.000Z', deleted_at: null },
    ]);
    await cloud.upsertBatch(
      'transactions',
      [
        { id: 'tx-1', user_id: 'user-A', amount: 99, type: 'expense', updated_at: '2026-08-01T10:10:00.000Z', deleted_at: null },
      ],
      '2026-08-01T10:10:05.000Z'
    );

    const callOrder: string[] = [];
    const trackedRemote: RemoteSyncStore = {
      async fetchModifiedAfter(table, userId, sinceIso) {
        callOrder.push(`pull:${table}`);
        return cloud.fetchModifiedAfter(table, userId, sinceIso);
      },
      async upsertBatch(table, rows, serverNowIso) {
        callOrder.push(`push:${table}`);
        return cloud.upsertBatch(table, rows, serverNowIso);
      },
    };

    const res = await syncWithCloud('user-A', local, trackedRemote, () => '2026-08-01T10:11:00.000Z');
    const firstPushIdx = callOrder.findIndex((c) => c.startsWith('push:'));
    const lastPullIdx = callOrder.map((c) => c.startsWith('pull:')).lastIndexOf(true);
    expect(lastPullIdx).toBeLessThan(firstPushIdx);
    expect(res.pulledCount).toBe(1);
    expect(res.pushedCount).toBe(1);
    expect((await local.getRowByKey('transactions', { id: 'tx-1', updated_at: '' }))?.amount).toBe(99);
  });

  it('advances last_synced_at using server MAX(synced_at) and skips advancing on partial schema fallback', async () => {
    const local = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    await cloud.upsertBatch(
      'transactions',
      [
        { id: 'tx-srv-1', user_id: 'user-A', amount: 50, type: 'expense', updated_at: '2026-08-01T09:00:00.000Z', deleted_at: null },
      ],
      '2026-08-01T09:00:10.000Z'
    );

    // Client clock is ahead of server (12:00 vs 09:00:10) -> cursor must use server MAX(synced_at)
    const res1 = await syncWithCloud('user-A', local, cloud, () => '2026-08-01T12:00:00.000Z');
    expect(res1.syncedAt).toBe('2026-08-01T09:00:10.000Z');
    expect(await local.getConfig('last_synced_at')).toBe('2026-08-01T09:00:10.000Z');

    // Next sync with no pulled rows falls back to previous cursor rather than ahead-of-server clock
    const res2 = await syncWithCloud('user-A', local, cloud, () => '2026-08-01T12:05:00.000Z');
    expect(res2.syncedAt).toBe('2026-08-01T09:00:10.000Z');
    expect(await local.getConfig('last_synced_at')).toBe('2026-08-01T09:00:10.000Z');

    // Partial schema fallback (unapplied 0003_credit_cards.sql) must NOT advance last_synced_at
    await cloud.upsertBatch(
      'transactions',
      [
        { id: 'tx-srv-2', user_id: 'user-A', amount: 75, type: 'expense', updated_at: '2026-08-01T09:30:00.000Z', deleted_at: null },
      ],
      '2026-08-01T09:30:10.000Z'
    );
    cloud.partialSchemaSkipped = true;
    await syncWithCloud('user-A', local, cloud, () => '2026-08-01T12:10:00.000Z');
    expect(await local.getConfig('last_synced_at')).toBe('2026-08-01T09:00:10.000Z');
  });

  it('merges concurrent multi-device edits to mergeable user_config JSON blobs instead of clobbering', async () => {
    const mobile = new InMemoryLocalStore();
    const desktop = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    // Seed initial config blobs on mobile and sync to desktop
    await mobile.upsertRows('user_config', [
      {
        key: 'tag_budgets_v1',
        user_id: 'user-A',
        value: JSON.stringify({ food: 400 }),
        updated_at: '2026-09-01T10:00:00.000Z',
        deleted_at: null,
      },
      {
        key: 'savings_goals_v1',
        user_id: 'user-A',
        value: JSON.stringify([
          { id: 'goal-1', name: 'Reserve', target: 5000, updatedAt: '2026-09-01T10:00:00.000Z' },
        ]),
        updated_at: '2026-09-01T10:00:00.000Z',
        deleted_at: null,
      },
      {
        key: 'ignored_duplicates_v1',
        user_id: 'user-A',
        value: JSON.stringify(['dup-1']),
        updated_at: '2026-09-01T10:00:00.000Z',
        deleted_at: null,
      },
    ]);
    await syncWithCloud('user-A', mobile, cloud, () => '2026-09-01T10:01:00.000Z');
    await syncWithCloud('user-A', desktop, cloud, () => '2026-09-01T10:02:00.000Z');

    // Concurrent offline edits on mobile and desktop:
    // - Mobile adds transport budget, adds goal-2, adds dup-mobile
    // - Desktop updates food budget to 600 + adds health budget, updates goal-1 + adds goal-3, adds dup-desktop
    await mobile.upsertRows('user_config', [
      {
        key: 'tag_budgets_v1',
        user_id: 'user-A',
        value: JSON.stringify({ food: 450, transport: 250 }),
        updated_at: '2026-09-01T10:05:00.000Z',
        deleted_at: null,
      },
      {
        key: 'savings_goals_v1',
        user_id: 'user-A',
        value: JSON.stringify([
          { id: 'goal-1', name: 'Reserve', target: 5000, updatedAt: '2026-09-01T10:00:00.000Z' },
          { id: 'goal-2', name: 'Trip', target: 3000, updatedAt: '2026-09-01T10:05:00.000Z' },
        ]),
        updated_at: '2026-09-01T10:05:00.000Z',
        deleted_at: null,
      },
      {
        key: 'ignored_duplicates_v1',
        user_id: 'user-A',
        value: JSON.stringify(['dup-1', 'dup-mobile']),
        updated_at: '2026-09-01T10:05:00.000Z',
        deleted_at: null,
      },
    ]);

    await desktop.upsertRows('user_config', [
      {
        key: 'tag_budgets_v1',
        user_id: 'user-A',
        value: JSON.stringify({ food: 600, health: 300 }),
        updated_at: '2026-09-01T10:06:00.000Z',
        deleted_at: null,
      },
      {
        key: 'savings_goals_v1',
        user_id: 'user-A',
        value: JSON.stringify([
          { id: 'goal-1', name: 'Reserve Updated', target: 7000, updatedAt: '2026-09-01T10:06:00.000Z' },
          { id: 'goal-3', name: 'Laptop', target: 8000, updatedAt: '2026-09-01T10:06:00.000Z' },
        ]),
        updated_at: '2026-09-01T10:06:00.000Z',
        deleted_at: null,
      },
      {
        key: 'ignored_duplicates_v1',
        user_id: 'user-A',
        value: JSON.stringify(['dup-1', 'dup-desktop']),
        updated_at: '2026-09-01T10:06:00.000Z',
        deleted_at: null,
      },
    ]);

    // Desktop pushes first, then Mobile syncs (merges & pushes union back), then Desktop pulls union
    await syncWithCloud('user-A', desktop, cloud, () => '2026-09-01T10:07:00.000Z');
    const mobileMergeRes = await syncWithCloud('user-A', mobile, cloud, () => '2026-09-01T10:08:00.000Z');
    expect(mobileMergeRes.pushedCount).toBe(3);

    await syncWithCloud('user-A', desktop, cloud, () => '2026-09-01T10:09:00.000Z');

    // Both devices must have the exact merged union with zero clobbered items
    const mobileBudgets = JSON.parse((await mobile.getConfig('tag_budgets_v1'))!);
    const desktopBudgets = JSON.parse((await desktop.getConfig('tag_budgets_v1'))!);
    expect(mobileBudgets).toEqual({ food: 600, health: 300, transport: 250 });
    expect(desktopBudgets).toEqual(mobileBudgets);

    const mobileGoals = JSON.parse((await mobile.getConfig('savings_goals_v1'))!) as Array<{
      id: string;
      name: string;
      target: number;
    }>;
    const desktopGoals = JSON.parse((await desktop.getConfig('savings_goals_v1'))!) as Array<{
      id: string;
      name: string;
      target: number;
    }>;
    expect(mobileGoals.map((g) => g.id).sort()).toEqual(['goal-1', 'goal-2', 'goal-3']);
    expect(mobileGoals.find((g) => g.id === 'goal-1')?.target).toBe(7000);
    expect(desktopGoals).toEqual(mobileGoals);

    const mobileDupes = JSON.parse((await mobile.getConfig('ignored_duplicates_v1'))!) as string[];
    const desktopDupes = JSON.parse((await desktop.getConfig('ignored_duplicates_v1'))!) as string[];
    expect(mobileDupes.slice().sort()).toEqual(['dup-1', 'dup-desktop', 'dup-mobile']);
    expect(desktopDupes).toEqual(mobileDupes);
  });

  it('falls back safely to LWW when a mergeable config blob contains malformed JSON', async () => {
    const local = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    await local.upsertRows('user_config', [
      {
        key: 'tag_budgets_v1',
        user_id: 'user-A',
        value: '{corrupted-local-json',
        updated_at: '2026-09-01T10:00:00.000Z',
        deleted_at: null,
      },
    ]);
    await cloud.upsertBatch(
      'user_config',
      [
        {
          key: 'tag_budgets_v1',
          user_id: 'user-A',
          value: JSON.stringify({ food: 500 }),
          updated_at: '2026-09-01T10:05:00.000Z',
          deleted_at: null,
        },
      ],
      '2026-09-01T10:05:05.000Z'
    );

    const res = await syncWithCloud('user-A', local, cloud, () => '2026-09-01T10:06:00.000Z');
    expect(res.pulledCount).toBe(1);
    expect(res.pushedCount).toBe(0);
    expect(await local.getConfig('tag_budgets_v1')).toBe(JSON.stringify({ food: 500 }));
  });

  it('preserves LWW tombstone semantics for deleted mergeable config blobs instead of resurrecting via merge', async () => {
    const local = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    // Local has an active blob; remote has a newer soft-deleted tombstone
    await local.upsertRows('user_config', [
      {
        key: 'tag_budgets_v1',
        user_id: 'user-A',
        value: JSON.stringify({ food: 500 }),
        updated_at: '2026-09-01T10:00:00.000Z',
        deleted_at: null,
      },
    ]);
    await cloud.upsertBatch(
      'user_config',
      [
        {
          key: 'tag_budgets_v1',
          user_id: 'user-A',
          value: JSON.stringify({ food: 500 }),
          updated_at: '2026-09-01T10:05:00.000Z',
          deleted_at: '2026-09-01T10:05:00.000Z',
        },
      ],
      '2026-09-01T10:05:05.000Z'
    );

    await syncWithCloud('user-A', local, cloud, () => '2026-09-01T10:06:00.000Z');
    const localRow = await local.getRowByKey('user_config', { key: 'tag_budgets_v1', updated_at: '' });
    expect(localRow?.deleted_at).toBe('2026-09-01T10:05:00.000Z');
  });

  it('pushes merged config blob in Step 2 even when local updated_at was older than last_synced_at', async () => {
    const local = new InMemoryLocalStore();
    const cloud = new InMemoryCloudStore();

    // Simulate an already-migrated device whose local edit has an older updated_at (e.g. clock skew)
    await local.setConfig('last_signed_in_user_id', 'user-A');
    await local.setConfig('cloud_migrated_user_id', 'user-A');
    await local.setConfig('last_synced_at', '2026-09-01T10:05:00.000Z');

    await local.upsertRows('user_config', [
      {
        key: 'tag_budgets_v1',
        user_id: 'user-A',
        value: JSON.stringify({ transport: 250 }),
        updated_at: '2026-09-01T10:01:00.000Z', // older than last_synced_at
        deleted_at: null,
      },
    ]);
    await cloud.upsertBatch(
      'user_config',
      [
        {
          key: 'tag_budgets_v1',
          user_id: 'user-A',
          value: JSON.stringify({ food: 600 }),
          updated_at: '2026-09-01T10:04:00.000Z',
          deleted_at: null,
        },
      ],
      '2026-09-01T10:06:00.000Z' // synced_at > last_synced_at so Step 1 pulls it
    );

    // Even with a slow client clock (10:03 < last_synced_at 10:05), mergedExtras must still push!
    const res = await syncWithCloud('user-A', local, cloud, () => '2026-09-01T10:03:00.000Z');
    expect(res.pushedCount).toBe(1);

    const cloudRow = cloud.tables.get('user_config')!.get('user-A::tag_budgets_v1');
    expect(JSON.parse(String(cloudRow?.value))).toEqual({ food: 600, transport: 250 });
  });
});
