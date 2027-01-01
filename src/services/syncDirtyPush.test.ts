import { describe, expect, it, vi } from 'vitest';
import {
  LAST_PUSHED_BY_TABLE_KEY,
  LOCAL_ONLY_CONFIG_KEYS,
  SYNC_TABLES_ORDER,
  mapLocalTablesToSyncTables,
  parsePushWatermarks,
  pushDirtyTablesToCloud,
  serializePushWatermarks,
  syncWithCloud,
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

class MemoryLocalStore implements LocalSyncStore {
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
      updated_at: '2027-01-01T12:00:00.000Z',
      deleted_at: null,
    });
  }

  async clearAllData(): Promise<void> {
    for (const map of this.tables.values()) map.clear();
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

class TrackingRemoteStore implements RemoteSyncStore {
  partialSchemaSkipped = false;
  upsertCalls: Array<{ table: SyncTableName; rows: SyncableRecord[] }> = [];
  fetchCalls: Array<{ table: SyncTableName; sinceIso: string | null }> = [];
  remoteData = new Map<SyncTableName, SyncableRecord[]>();
  inFlightFetches = 0;
  maxConcurrentFetches = 0;

  async upsertBatch(table: SyncTableName, rows: SyncableRecord[]): Promise<void> {
    this.upsertCalls.push({ table, rows: rows.map((r) => ({ ...r })) });
  }

  async fetchModifiedAfter(
    table: SyncTableName,
    _userId: string,
    sinceIso: string | null
  ): Promise<SyncableRecord[]> {
    this.fetchCalls.push({ table, sinceIso });
    this.inFlightFetches += 1;
    this.maxConcurrentFetches = Math.max(this.maxConcurrentFetches, this.inFlightFetches);
    await Promise.resolve();
    this.inFlightFetches -= 1;
    return (this.remoteData.get(table) ?? []).map((r) => ({ ...r }));
  }
}

describe('sync dirty-table push & parallel pull', () => {
  it('maps local SQLite tables to dependency-ordered SyncTableName list', () => {
    expect(mapLocalTablesToSyncTables(['transactions', 'config', 'tags', 'ignored'])).toEqual([
      'tags',
      'transactions',
      'user_config',
    ]);
    expect(mapLocalTablesToSyncTables(undefined)).toEqual(SYNC_TABLES_ORDER);
    expect(mapLocalTablesToSyncTables(['unknown'])).toEqual([]);
  });

  it('parses and serializes per-table push watermarks safely', () => {
    expect(parsePushWatermarks('invalid-json')).toEqual({});
    expect(parsePushWatermarks('[]')).toEqual({});
    const raw = serializePushWatermarks({
      transactions: '2027-01-01T10:00:00.000Z',
      tags: 'not-a-date',
    });
    expect(parsePushWatermarks(raw)).toEqual({
      transactions: '2027-01-01T10:00:00.000Z',
    });
  });

  it('fetches all 7 tables in parallel and avoids re-pushing already-pushed local rows', async () => {
    const local = new MemoryLocalStore();
    const remote = new TrackingRemoteStore();

    await local.upsertRows('transactions', [
      { id: 'tx-1', amount: 100, updated_at: '2027-01-01T10:00:00.000Z' },
    ]);

    const first = await syncWithCloud('user-1', local, remote, () => '2027-01-01T10:01:00.000Z');
    expect(first.pushedCount).toBe(1);
    expect(remote.fetchCalls).toHaveLength(SYNC_TABLES_ORDER.length);
    expect(remote.maxConcurrentFetches).toBe(SYNC_TABLES_ORDER.length);
    expect(parsePushWatermarks(await local.getConfig(LAST_PUSHED_BY_TABLE_KEY))).toEqual({
      transactions: '2027-01-01T10:00:00.000Z',
    });

    // Second sync with zero remote pulls and zero new local edits pushes 0 rows
    remote.upsertCalls = [];
    const second = await syncWithCloud('user-1', local, remote, () => '2027-01-01T10:05:00.000Z');
    expect(second.pushedCount).toBe(0);
    expect(remote.upsertCalls).toHaveLength(0);
  });

  it('pushes only dirty tables with zero pull requests and skips LOCAL_ONLY_CONFIG_KEYS', async () => {
    const local = new MemoryLocalStore();
    const remote = new TrackingRemoteStore();

    await local.setConfig('last_signed_in_user_id', 'user-1');
    await local.setConfig('cloud_migrated_user_id', 'user-1');
    await local.setConfig('last_synced_at', '2027-01-01T09:00:00.000Z');
    await local.setConfig('onboarding_seen', '1');
    await local.setConfig('daily_divisor', '25');
    await local.upsertRows('transactions', [
      { id: 'tx-1', amount: 50, updated_at: '2027-01-01T11:00:00.000Z' },
    ]);
    await local.upsertRows('tags', [
      { id: 'tag-1', name: 'Food', updated_at: '2027-01-01T11:00:00.000Z' },
    ]);

    const res = await pushDirtyTablesToCloud(
      'user-1',
      ['transactions', 'user_config'],
      local,
      remote,
      () => '2027-01-01T11:01:00.000Z'
    );

    expect(remote.fetchCalls).toHaveLength(0);
    expect(res.pulledCount).toBe(0);
    expect(res.pushedCount).toBe(2); // tx-1 + daily_divisor (NOT tags, NOT local-only keys)
    expect(remote.upsertCalls.map((c) => c.table)).toEqual(['transactions', 'user_config']);
    const pushedKeys = remote.upsertCalls[1].rows.map((r) => String(r.key));
    expect(pushedKeys).toEqual(['daily_divisor']);
    for (const key of pushedKeys) {
      expect(LOCAL_ONLY_CONFIG_KEYS.has(key)).toBe(false);
    }

    // Immediate repeat with no new edits skips network upsert entirely
    remote.upsertCalls = [];
    const repeat = await pushDirtyTablesToCloud(
      'user-1',
      ['transactions', 'user_config'],
      local,
      remote
    );
    expect(repeat.pushedCount).toBe(0);
    expect(remote.upsertCalls).toHaveLength(0);
  });

  it('delegates to full syncWithCloud when user has not migrated yet or switched accounts', async () => {
    const local = new MemoryLocalStore();
    const remote = new TrackingRemoteStore();
    const spy = vi.spyOn(remote, 'fetchModifiedAfter');

    await local.setConfig('last_signed_in_user_id', 'other-user');
    await local.upsertRows('transactions', [
      { id: 'old-tx', amount: 99, updated_at: '2027-01-01T08:00:00.000Z' },
    ]);

    await pushDirtyTablesToCloud('user-1', ['transactions'], local, remote);
    expect(spy).toHaveBeenCalledTimes(SYNC_TABLES_ORDER.length);
    // Previous user's row must have been wiped before sync
    expect(await local.getRowsModifiedAfter('transactions', null)).toHaveLength(0);
  });
});
