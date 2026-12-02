export interface SyncableRecord {
  id?: string;
  key?: string;
  date?: string;
  user_id?: string | null;
  updated_at: string;
  deleted_at?: string | null;
  [field: string]: any;
}

export type SyncTableName =
  | 'tags'
  | 'tag_keywords'
  | 'budget_categories'
  | 'credit_cards'
  | 'transactions'
  | 'daily_status'
  | 'user_config';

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

// Keys that are device-local and should never be uploaded to cloud user_config
export const LOCAL_ONLY_CONFIG_KEYS = new Set([
  'cloud_migrated_user_id',
  'last_signed_in_user_id',
  'last_synced_at',
]);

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
 * followed by a full bidirectional sync.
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
  const syncStartedAt = nowIsoFn();
  let pushedCount = 0;
  let pulledCount = 0;

  // 1. Push local changes (all rows on first migration, or rows updated since last_synced_at)
  const pushSince = migratedUserId !== userId ? null : lastSyncedAt;
  for (const table of SYNC_TABLES_ORDER) {
    const localRows = await local.getRowsModifiedAfter(table, pushSince);
    const sanitized = localRows
      .filter((r) => !(table === 'user_config' && LOCAL_ONLY_CONFIG_KEYS.has(String(r.key))))
      .map((r) => ({ ...r, user_id: userId }));

    pushedCount += await pushInBatches(remote, table, sanitized, syncStartedAt);
  }

  // 2. Pull remote changes and merge using LWW + tombstone conflict resolution
  for (const table of SYNC_TABLES_ORDER) {
    const remoteRows = await remote.fetchModifiedAfter(table, userId, lastSyncedAt);
    const winners: SyncableRecord[] = [];
    for (const remoteRow of remoteRows) {
      if (table === 'user_config' && LOCAL_ONLY_CONFIG_KEYS.has(String(remoteRow.key))) {
        continue;
      }
      const localRow = await local.getRowByKey(table, remoteRow);
      if (resolveSyncConflict(localRow, remoteRow) === 'remote') {
        winners.push(remoteRow);
      }
    }
    if (winners.length > 0) {
      await local.upsertRows(table, winners);
      pulledCount += winners.length;
    }
  }

  // Persist sync checkpoints only after both push and pull succeeded cleanly
  await local.setConfig('last_signed_in_user_id', userId);
  await local.setConfig('cloud_migrated_user_id', userId);
  await local.setConfig('last_synced_at', syncStartedAt);

  return {
    migratedCount,
    pushedCount,
    pulledCount,
    syncedAt: syncStartedAt,
  };
}
