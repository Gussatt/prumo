import { LOCAL_ONLY_CONFIG_KEYS } from '../utils/localOnlyConfigKeys';
import {
  MERGEABLE_CONFIG_KEYS,
  mergeConfigBlobValue,
} from '../utils/syncConfigMerge';

export { LOCAL_ONLY_CONFIG_KEYS };

export type SyncValue = string | number | boolean | null | undefined;

export interface SyncableRecord {
  id?: string;
  key?: string;
  date?: string;
  user_id?: string | null;
  updated_at: string;
  deleted_at?: string | null;
  [field: string]: SyncValue;
}

export type SyncTableName =
  | 'tags'
  | 'tag_keywords'
  | 'budget_categories'
  | 'credit_cards'
  | 'transactions'
  | 'daily_status'
  | 'user_config';

export type PushWatermarkMap = Partial<Record<SyncTableName, string>>;

export const LAST_PUSHED_BY_TABLE_KEY = 'last_pushed_by_table';

/**
 * Dependency-ordered tables so parent rows (`tags`, `credit_cards`) always push before children (`tag_keywords`, `transactions`).
 */
export const SYNC_TABLES_ORDER: SyncTableName[] = [
  'tags',
  'tag_keywords',
  'budget_categories',
  'credit_cards',
  'transactions',
  'daily_status',
  'user_config',
];

export const LOCAL_TABLE_MAP: Record<SyncTableName, string> = {
  tags: 'tags',
  tag_keywords: 'tag_keywords',
  budget_categories: 'budget_categories',
  credit_cards: 'credit_cards',
  transactions: 'transactions',
  daily_status: 'daily_status',
  user_config: 'config',
};

export const LOCAL_TO_SYNC_TABLE_MAP: Record<string, SyncTableName> = {
  tags: 'tags',
  tag_keywords: 'tag_keywords',
  budget_categories: 'budget_categories',
  credit_cards: 'credit_cards',
  transactions: 'transactions',
  daily_status: 'daily_status',
  config: 'user_config',
};

/**
 * Maps local SQLite table names emitted by `dbEvents` into deduplicated,
 * dependency-ordered cloud `SyncTableName` entries.
 * Passing `null`/`undefined` returns all sync tables.
 */
export function mapLocalTablesToSyncTables(
  localTables?: Iterable<string> | null
): SyncTableName[] {
  if (!localTables) return [...SYNC_TABLES_ORDER];
  const matched = new Set<SyncTableName>();
  for (const raw of localTables) {
    const key = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
    const mapped = Object.prototype.hasOwnProperty.call(LOCAL_TO_SYNC_TABLE_MAP, key)
      ? LOCAL_TO_SYNC_TABLE_MAP[key]
      : undefined;
    if (mapped) {
      matched.add(mapped);
    }
  }
  return SYNC_TABLES_ORDER.filter((t) => matched.has(t));
}

export function parsePushWatermarks(raw: string | null | undefined): PushWatermarkMap {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const out: PushWatermarkMap = {};
    for (const table of SYNC_TABLES_ORDER) {
      if (!Object.prototype.hasOwnProperty.call(record, table)) continue;
      const val = record[table];
      if (typeof val === 'string' && Number.isFinite(Date.parse(val))) {
        out[table] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function serializePushWatermarks(map: PushWatermarkMap): string {
  const clean: PushWatermarkMap = {};
  for (const table of SYNC_TABLES_ORDER) {
    const val = map[table];
    if (typeof val === 'string' && Number.isFinite(Date.parse(val))) {
      clean[table] = val;
    }
  }
  return JSON.stringify(clean);
}
/**
 * Deterministic Last-Write-Wins conflict resolver with tombstone safety:
 * - Newer `updated_at` timestamp wins.
 * - On identical timestamp, soft-deleted tombstone wins so deletes are never resurrected.
 */
export function resolveSyncConflict<T extends SyncableRecord>(
  local: T | undefined,
  remote: T
): 'local' | 'remote' {
  if (!local) return 'remote';

  const localTs = Date.parse(local.updated_at || '1970-01-01T00:00:00.000Z');
  const remoteTs = Date.parse(remote.updated_at || '1970-01-01T00:00:00.000Z');

  if (remoteTs > localTs) return 'remote';
  if (localTs > remoteTs) return 'local';

  // Tie-break: tombstone wins over non-deleted row
  if (remote.deleted_at && !local.deleted_at) return 'remote';
  if (local.deleted_at && !remote.deleted_at) return 'local';
  return 'remote';
}

export interface LocalSyncStore {
  getConfig(key: string): Promise<string | null>;
  setConfig(key: string, value: string): Promise<void>;
  clearAllData(): Promise<void>;
  stampUnownedRows(userId: string): Promise<number>;
  getRowsModifiedAfter(table: SyncTableName, sinceIso: string | null): Promise<SyncableRecord[]>;
  getRowByKey(table: SyncTableName, row: SyncableRecord): Promise<SyncableRecord | undefined>;
  upsertRows(table: SyncTableName, rows: SyncableRecord[]): Promise<void>;
}

export interface RemoteSyncStore {
  partialSchemaSkipped?: boolean;
  upsertBatch(table: SyncTableName, rows: SyncableRecord[], serverNowIso?: string): Promise<void>;
  fetchModifiedAfter(
    table: SyncTableName,
    userId: string,
    sinceIso: string | null
  ): Promise<SyncableRecord[]>;
}

export interface SyncResult {
  migratedCount: number;
  pushedCount: number;
  pulledCount: number;
  syncedAt: string;
}

const UPLOAD_BATCH_SIZE = 200;

function getSyncRowKey(table: SyncTableName, row: SyncableRecord): string {
  if (table === 'daily_status') return String(row.date ?? '');
  if (table === 'user_config') return String(row.key ?? '');
  return String(row.id ?? '');
}

function maxIsoTimestamp(a: string | null, b: string | null | undefined): string | null {
  if (!b) return a;
  const bTs = Date.parse(b);
  if (!Number.isFinite(bTs)) return a;
  if (!a) return b;
  const aTs = Date.parse(a);
  if (!Number.isFinite(aTs)) return b;
  return bTs > aTs ? b : a;
}

function maxRowUpdatedAt(rows: SyncableRecord[], fallback: string | null): string | null {
  let maxTs = fallback;
  for (const row of rows) {
    maxTs = maxIsoTimestamp(maxTs, row.updated_at);
  }
  return maxTs;
}

async function pushInBatches(
  remote: RemoteSyncStore,
  table: SyncTableName,
  rows: SyncableRecord[],
  serverNowIso: string
): Promise<number> {
  if (rows.length === 0) return 0;
  for (let i = 0; i < rows.length; i += UPLOAD_BATCH_SIZE) {
    const batch = rows.slice(i, i + UPLOAD_BATCH_SIZE);
    await remote.upsertBatch(table, batch, serverNowIso);
  }
  return rows.length;
}

/**
 * One-time, idempotent migration for existing local-first users upon first sign-in,
 * followed by a parallel pull + dependency-ordered merge + per-table watermark push.
 *
 * Security guarantee:
 * - If a DIFFERENT user was previously signed in on this device, local data is wiped first
 *   to prevent any cross-user data leakage.
 */
export async function syncWithCloud(
  userId: string,
  local: LocalSyncStore,
  remote: RemoteSyncStore,
  nowIsoFn: () => string = () => new Date().toISOString()
): Promise<SyncResult> {
  const lastUserId = await local.getConfig('last_signed_in_user_id');

  // Strict multi-user isolation: wipe previous user's local rows before syncing a new account
  if (lastUserId && lastUserId !== userId) {
    await local.clearAllData();
  }

  const migratedUserId = await local.getConfig('cloud_migrated_user_id');
  let migratedCount = 0;

  // One-time migration: claim unowned offline rows for this user
  if (migratedUserId !== userId) {
    migratedCount = await local.stampUnownedRows(userId);
  }

  const lastSyncedAt = await local.getConfig('last_synced_at');
  const pushedByTable =
    migratedUserId !== userId
      ? {}
      : parsePushWatermarks(await local.getConfig(LAST_PUSHED_BY_TABLE_KEY));
  const syncStartedAt = nowIsoFn();
  let pushedCount = 0;
  let pulledCount = 0;
  let maxPulledSyncedAt: string | null = null;
  const pulledWinnerKeys = new Map<SyncTableName, Set<string>>();
  const mergedConfigPushRows = new Map<string, SyncableRecord>();

  // 1. Fetch all 7 tables in parallel, then merge sequentially in dependency order
  //    so parent rows (`tags`, `credit_cards`) always land before children.
  const pulledResults = await Promise.all(
    SYNC_TABLES_ORDER.map(async (table) => ({
      table,
      remoteRows: await remote.fetchModifiedAfter(table, userId, lastSyncedAt),
    }))
  );

  for (const { table, remoteRows } of pulledResults) {
    const winners: SyncableRecord[] = [];
    const winnerKeys = new Set<string>();
    for (const remoteRow of remoteRows) {
      maxPulledSyncedAt = maxIsoTimestamp(
        maxPulledSyncedAt,
        typeof remoteRow.synced_at === 'string' ? remoteRow.synced_at : null
      );
      if (table === 'user_config' && LOCAL_ONLY_CONFIG_KEYS.has(String(remoteRow.key))) {
        continue;
      }
      const localRow = await local.getRowByKey(table, remoteRow);
      const rowKey = getSyncRowKey(table, remoteRow);

      if (
        table === 'user_config' &&
        MERGEABLE_CONFIG_KEYS.has(rowKey) &&
        localRow &&
        !localRow.deleted_at &&
        !remoteRow.deleted_at
      ) {
        const preferRemote = resolveSyncConflict(localRow, remoteRow) === 'remote';
        const localVal = String(localRow.value ?? '');
        const remoteVal = String(remoteRow.value ?? '');
        const mergedValue = mergeConfigBlobValue(rowKey, localVal, remoteVal, preferRemote);

        if (mergedValue !== null) {
          if (mergedValue !== remoteVal) {
            const mergedUpdatedAt =
              maxIsoTimestamp(
                syncStartedAt,
                maxIsoTimestamp(localRow.updated_at, remoteRow.updated_at)
              ) ?? syncStartedAt;
            const mergedRow: SyncableRecord = {
              key: rowKey,
              user_id: userId,
              value: mergedValue,
              updated_at: mergedUpdatedAt,
              deleted_at: null,
            };
            winners.push(mergedRow);
            mergedConfigPushRows.set(rowKey, mergedRow);
          } else if (mergedValue !== localVal) {
            winners.push(remoteRow);
            winnerKeys.add(rowKey);
          } else {
            winnerKeys.add(rowKey);
          }
          continue;
        }
      }

      if (resolveSyncConflict(localRow, remoteRow) === 'remote') {
        winners.push(remoteRow);
        winnerKeys.add(rowKey);
      }
    }
    pulledWinnerKeys.set(table, winnerKeys);
    if (winners.length > 0) {
      await local.upsertRows(table, winners);
      pulledCount += winners.length;
    }
  }

  // 2. Push local changes per table using independent push watermarks
  //    (prevents redundant re-pushes when no remote rows are pulled).
  const isFirstMigration = migratedUserId !== userId;
  let pushWatermarksDirty = false;
  for (const table of SYNC_TABLES_ORDER) {
    const pushSince = isFirstMigration ? null : (pushedByTable[table] ?? lastSyncedAt);
    const localRows = await local.getRowsModifiedAfter(table, pushSince);
    const mergedExtras: SyncableRecord[] = [];
    if (table === 'user_config' && mergedConfigPushRows.size > 0) {
      const seenKeys = new Set(localRows.map((r) => getSyncRowKey(table, r)));
      for (const [key, mergedRow] of mergedConfigPushRows.entries()) {
        if (!seenKeys.has(key)) {
          mergedExtras.push(mergedRow);
        }
      }
    }
    const winnerKeys = pulledWinnerKeys.get(table);
    const sanitized = [...localRows, ...mergedExtras]
      .filter((r) => !(table === 'user_config' && LOCAL_ONLY_CONFIG_KEYS.has(String(r.key))))
      .filter((r) => !winnerKeys?.has(getSyncRowKey(table, r)))
      .map((r) => ({ ...r, user_id: userId }));

    if (sanitized.length > 0) {
      pushedCount += await pushInBatches(remote, table, sanitized, syncStartedAt);
      const nextTableWatermark = maxRowUpdatedAt(sanitized, pushedByTable[table] ?? null);
      if (nextTableWatermark && nextTableWatermark !== pushedByTable[table]) {
        pushedByTable[table] = nextTableWatermark;
        pushWatermarksDirty = true;
      }
    }
  }

  // Persist sync checkpoints only after both pull and push succeeded cleanly.
  // Advance last_synced_at using server MAX(synced_at) from pulled rows (never an
  // ahead-of-server client clock), and do not advance if partial-schema fallback
  // skipped credit_cards/card_id data.
  await local.setConfig('last_signed_in_user_id', userId);
  await local.setConfig('cloud_migrated_user_id', userId);
  const nextLastSyncedAt = remote.partialSchemaSkipped
    ? lastSyncedAt
    : (maxPulledSyncedAt ?? lastSyncedAt);
  if (nextLastSyncedAt) {
    await local.setConfig('last_synced_at', nextLastSyncedAt);
  }
  if (!remote.partialSchemaSkipped && (pushWatermarksDirty || isFirstMigration)) {
    await local.setConfig(LAST_PUSHED_BY_TABLE_KEY, serializePushWatermarks(pushedByTable));
  }

  return {
    migratedCount,
    pushedCount,
    pulledCount,
    syncedAt: nextLastSyncedAt ?? syncStartedAt,
  };
}

/**
 * Push-first fast path for debounced local auto-sync.
 * Pushes only the specified dirty tables (0 pull HTTP requests).
 * Automatically delegates to full `syncWithCloud` when a user switch or
 * first-time migration is detected so isolation guarantees always hold.
 */
export async function pushDirtyTablesToCloud(
  userId: string,
  dirtyTables: Iterable<SyncTableName>,
  local: LocalSyncStore,
  remote: RemoteSyncStore,
  nowIsoFn: () => string = () => new Date().toISOString()
): Promise<SyncResult> {
  const lastUserId = await local.getConfig('last_signed_in_user_id');
  const migratedUserId = await local.getConfig('cloud_migrated_user_id');

  if ((lastUserId && lastUserId !== userId) || migratedUserId !== userId) {
    return syncWithCloud(userId, local, remote, nowIsoFn);
  }

  const requested = new Set<SyncTableName>(dirtyTables);
  const orderedTables = SYNC_TABLES_ORDER.filter((t) => requested.has(t));
  const syncStartedAt = nowIsoFn();

  if (orderedTables.length === 0) {
    return {
      migratedCount: 0,
      pushedCount: 0,
      pulledCount: 0,
      syncedAt: syncStartedAt,
    };
  }

  const lastSyncedAt = await local.getConfig('last_synced_at');
  const pushedByTable = parsePushWatermarks(await local.getConfig(LAST_PUSHED_BY_TABLE_KEY));
  let pushedCount = 0;
  let watermarksDirty = false;

  for (const table of orderedTables) {
    const pushSince = pushedByTable[table] ?? lastSyncedAt;
    const localRows = await local.getRowsModifiedAfter(table, pushSince);
    const sanitized = localRows
      .filter((r) => !(table === 'user_config' && LOCAL_ONLY_CONFIG_KEYS.has(String(r.key))))
      .map((r) => ({ ...r, user_id: userId }));

    if (sanitized.length === 0) {
      continue;
    }

    pushedCount += await pushInBatches(remote, table, sanitized, syncStartedAt);
    const nextTableWatermark = maxRowUpdatedAt(sanitized, pushedByTable[table] ?? null);
    if (nextTableWatermark && nextTableWatermark !== pushedByTable[table]) {
      pushedByTable[table] = nextTableWatermark;
      watermarksDirty = true;
    }
  }

  if (pushedCount > 0 && watermarksDirty && !remote.partialSchemaSkipped) {
    await local.setConfig(LAST_PUSHED_BY_TABLE_KEY, serializePushWatermarks(pushedByTable));
  }

  return {
    migratedCount: 0,
    pushedCount,
    pulledCount: 0,
    syncedAt: syncStartedAt,
  };
}
