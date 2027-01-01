import { db, nowIso, runWithSyncWriteOrigin, setConfigValue } from '../db/db';
import { supabase } from '../lib/supabase';
import {
  LOCAL_TABLE_MAP,
  SYNC_TABLES_ORDER,
  pushDirtyTablesToCloud,
  syncWithCloud,
  type LocalSyncStore,
  type RemoteSyncStore,
  type SyncResult,
  type SyncTableName,
  type SyncValue,
  type SyncableRecord,
} from './sync';

function toSnake(str: string): string {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function keysToSnake(row: Record<string, SyncValue>): SyncableRecord {
  const out: Record<string, SyncValue> = {};
  for (const [k, v] of Object.entries(row)) {
    out[toSnake(k)] = v;
  }
  return out as SyncableRecord;
}

class SQLiteSyncStore implements LocalSyncStore {
  async getConfig(key: string): Promise<string | null> {
    const rows = await db.query<{ value: string }>(
      'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
      [key]
    );
    return rows[0]?.value ?? null;
  }

  async setConfig(key: string, value: string): Promise<void> {
    await runWithSyncWriteOrigin(() => setConfigValue(key, value));
  }

  async clearAllData(): Promise<void> {
    await runWithSyncWriteOrigin(() => db.clearAllLocalData());
  }

  async stampUnownedRows(userId: string): Promise<number> {
    return runWithSyncWriteOrigin(async () => {
      let stamped = 0;
      const now = nowIso();
      await db.withTransactionAsync(async () => {
        for (const table of SYNC_TABLES_ORDER) {
          const localTable = LOCAL_TABLE_MAP[table];
          const countRows = await db.query<{ cnt: number }>(
            `SELECT COUNT(*) AS cnt FROM ${localTable} WHERE user_id IS NULL`
          );
          const count = Number(countRows[0]?.cnt) || 0;
          if (count > 0) {
            await db.exec(
              `UPDATE ${localTable} SET user_id = ?, updated_at = COALESCE(updated_at, ?) WHERE user_id IS NULL`,
              [userId, now]
            );
            stamped += count;
          }
        }
      });
      return stamped;
    });
  }

  async getRowsModifiedAfter(
    table: SyncTableName,
    sinceIso: string | null
  ): Promise<SyncableRecord[]> {
    const localTable = LOCAL_TABLE_MAP[table];
    const rows = sinceIso
      ? await db.query<Record<string, SyncValue>>(
          `SELECT * FROM ${localTable} WHERE updated_at > ?`,
          [sinceIso]
        )
      : await db.query<Record<string, SyncValue>>(`SELECT * FROM ${localTable}`);

    return rows.map(keysToSnake);
  }

  async getRowByKey(
    table: SyncTableName,
    row: SyncableRecord
  ): Promise<SyncableRecord | undefined> {
    const localTable = LOCAL_TABLE_MAP[table];
    let rows: Record<string, SyncValue>[];
    if (table === 'daily_status') {
      rows = await db.query(`SELECT * FROM ${localTable} WHERE date = ?`, [row.date]);
    } else if (table === 'user_config') {
      rows = await db.query(`SELECT * FROM ${localTable} WHERE key = ?`, [row.key]);
    } else {
      rows = await db.query(`SELECT * FROM ${localTable} WHERE id = ?`, [row.id]);
    }
    return rows[0] ? keysToSnake(rows[0]) : undefined;
  }

  async upsertRows(table: SyncTableName, rows: SyncableRecord[]): Promise<void> {
    if (rows.length === 0) return;
    await runWithSyncWriteOrigin(() =>
      db.withTransactionAsync(async () => {
      for (const r of rows) {
        switch (table) {
          case 'tags':
            await db.exec(
              `INSERT INTO tags (id, user_id, name, color, calc_saldos, calc_performance, calc_economizado, calc_custo_vida, calc_diario_medio, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 user_id = excluded.user_id, name = excluded.name, color = excluded.color,
                 calc_saldos = excluded.calc_saldos, calc_performance = excluded.calc_performance,
                 calc_economizado = excluded.calc_economizado, calc_custo_vida = excluded.calc_custo_vida,
                 calc_diario_medio = excluded.calc_diario_medio, updated_at = excluded.updated_at,
                 deleted_at = excluded.deleted_at`,
              [
                r.id,
                r.user_id,
                r.name,
                r.color ?? '#E0E0E0',
                Boolean(r.calc_saldos),
                Boolean(r.calc_performance),
                Boolean(r.calc_economizado),
                Boolean(r.calc_custo_vida),
                Boolean(r.calc_diario_medio),
                r.updated_at,
                r.deleted_at ?? null,
              ]
            );
            break;
          case 'tag_keywords':
            await db.exec(
              `INSERT INTO tag_keywords (id, user_id, tag_id, keyword, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 user_id = excluded.user_id, tag_id = excluded.tag_id, keyword = excluded.keyword,
                 updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
              [r.id, r.user_id, r.tag_id, r.keyword, r.updated_at, r.deleted_at ?? null]
            );
            break;
          case 'budget_categories':
            await db.exec(
              `INSERT INTO budget_categories (id, user_id, name, monthly_amount, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 user_id = excluded.user_id, name = excluded.name, monthly_amount = excluded.monthly_amount,
                 updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
              [r.id, r.user_id, r.name, Number(r.monthly_amount) || 0, r.updated_at, r.deleted_at ?? null]
            );
            break;
          case 'credit_cards':
            await db.exec(
              `INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 user_id = excluded.user_id, name = excluded.name, closing_day = excluded.closing_day,
                 due_day = excluded.due_day, color = excluded.color,
                 updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
              [
                r.id,
                r.user_id,
                r.name,
                r.closing_day ?? null,
                r.due_day ?? null,
                r.color ?? null,
                r.updated_at,
                r.deleted_at ?? null,
              ]
            );
            break;
          case 'transactions':
            await db.exec(
              `INSERT INTO transactions (id, user_id, amount, type, date, description, tag_id, card_id, is_recurring, recurring_frequency, recurring_indefinite, recurring_count, installment_group_id, installment_index, installment_total, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(id) DO UPDATE SET
                 user_id = excluded.user_id, amount = excluded.amount, type = excluded.type, date = excluded.date,
                 description = excluded.description, tag_id = excluded.tag_id, card_id = excluded.card_id,
                 is_recurring = excluded.is_recurring,
                 recurring_frequency = excluded.recurring_frequency, recurring_indefinite = excluded.recurring_indefinite,
                 recurring_count = excluded.recurring_count, installment_group_id = excluded.installment_group_id,
                 installment_index = excluded.installment_index, installment_total = excluded.installment_total,
                 updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
              [
                r.id,
                r.user_id,
                Number(r.amount) || 0,
                r.type,
                r.date,
                r.description ?? '',
                r.tag_id || null,
                r.card_id || null,
                Boolean(r.is_recurring),
                r.recurring_frequency ?? null,
                r.recurring_indefinite !== false,
                r.recurring_count ?? null,
                r.installment_group_id ?? null,
                r.installment_index ?? null,
                r.installment_total ?? null,
                r.updated_at,
                r.deleted_at ?? null,
              ]
            );
            break;
          case 'daily_status':
            await db.exec(
              `INSERT INTO daily_status (date, user_id, is_checked, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(date) DO UPDATE SET
                 user_id = excluded.user_id, is_checked = excluded.is_checked,
                 updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
              [r.date, r.user_id, Boolean(r.is_checked), r.updated_at, r.deleted_at ?? null]
            );
            break;
          case 'user_config':
            await db.exec(
              `INSERT INTO config (key, user_id, value, updated_at, deleted_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(key) DO UPDATE SET
                 user_id = excluded.user_id, value = excluded.value,
                 updated_at = excluded.updated_at, deleted_at = excluded.deleted_at`,
              [r.key, r.user_id, r.value ?? '', r.updated_at, r.deleted_at ?? null]
            );
            break;
        }
      }
    })
    );
  }
}

class SupabaseRemoteStore implements RemoteSyncStore {
  partialSchemaSkipped = false;

  async upsertBatch(table: SyncTableName, rows: SyncableRecord[]): Promise<void> {
    if (!supabase || rows.length === 0) return;
    const conflictTarget =
      table === 'daily_status'
        ? 'user_id,date'
        : table === 'user_config'
          ? 'user_id,key'
          : 'id';

    // Normalize empty UUID foreign keys ('') to null before sending to Postgres UUID columns
    const cleanedRows = rows.map((row) => {
      if (table === 'transactions') {
        return {
          ...row,
          tag_id: row.tag_id || null,
          card_id: row.card_id || null,
          installment_group_id: row.installment_group_id || null,
        };
      }
      return row;
    });

    const { error } = await supabase.from(table).upsert(cleanedRows, { onConflict: conflictTarget });
    if (error) {
      // Graceful fallback if 0003_credit_cards.sql hasn't been applied on remote Supabase yet
      if (table === 'credit_cards' && /credit_cards|relation|schema cache/i.test(error.message)) {
        this.partialSchemaSkipped = true;
        return;
      }
      if (
        table === 'transactions' &&
        (error.code === 'PGRST204' ||
          /column .*card_id.* does not exist|Could not find the 'card_id' column/i.test(
            error.message
          ))
      ) {
        this.partialSchemaSkipped = true;
        const withoutCardId = cleanedRows.map(({ card_id: _omit, ...rest }) => rest);
        const retry = await supabase
          .from(table)
          .upsert(withoutCardId, { onConflict: conflictTarget });
        if (!retry.error) return;
      }
      throw new Error(`Sync push failed on ${table}: ${error.message}`);
    }
  }

  async fetchModifiedAfter(
    table: SyncTableName,
    userId: string,
    sinceIso: string | null
  ): Promise<SyncableRecord[]> {
    if (!supabase) return [];
    let query = supabase.from(table).select('*').eq('user_id', userId);
    if (sinceIso) {
      query = query.gt('synced_at', sinceIso);
    }
    const { data, error } = await query;
    if (error) {
      if (table === 'credit_cards' && /credit_cards|relation|schema cache/i.test(error.message)) {
        this.partialSchemaSkipped = true;
        return [];
      }
      throw new Error(`Sync pull failed on ${table}: ${error.message}`);
    }
    return (data ?? []) as SyncableRecord[];
  }
}

export async function runCloudSync(userId: string): Promise<SyncResult> {
  if (!supabase) {
    throw new Error('Cloud sync is not configured.');
  }
  const local = new SQLiteSyncStore();
  const remote = new SupabaseRemoteStore();
  return syncWithCloud(userId, local, remote);
}

export async function runDirtyCloudPush(
  userId: string,
  dirtyTables: SyncTableName[]
): Promise<SyncResult> {
  if (!supabase) {
    throw new Error('Cloud sync is not configured.');
  }
  const local = new SQLiteSyncStore();
  const remote = new SupabaseRemoteStore();
  return pushDirtyTablesToCloud(userId, dirtyTables, local, remote);
}
