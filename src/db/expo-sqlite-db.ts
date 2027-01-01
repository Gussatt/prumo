import { useState, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import * as SQLite from 'expo-sqlite';
import { WebStorageSQLFallback, type SqlValue } from './webStorageFallback';
import { sqlQueryCache, makeQueryCacheKey } from './queryCache';
import { isLocalOnlyConfigKey } from '../utils/localOnlyConfigKeys';

export type SqlParam = SqlValue;

export interface SyncMetadata {
  userId?: string | null;
  updatedAt?: string;
  deletedAt?: string | null;
}

export interface Transaction extends SyncMetadata {
  id: string;
  amount: number;
  type: 'income' | 'expense' | 'daily' | 'savings' | 'credit';
  date: Date | string;
  tagId: string;
  isRecurring: boolean;
  recurringFrequency?: 'daily' | 'weekly' | 'monthly' | 'yearly';
  recurringIndefinite?: boolean;
  recurringCount?: number;
  description: string;
  debtId?: string;
  cardId?: string | null;
  installmentGroupId?: string | null;
  installmentIndex?: number | null;
  installmentTotal?: number | null;
}

export interface CreditCard extends SyncMetadata {
  id: string;
  name: string;
  closingDay?: number | null;
  dueDay?: number | null;
  color?: string | null;
}

export interface BudgetCategory extends SyncMetadata {
  id: string;
  name: string;
  monthlyAmount: number;
}

export interface Tag extends SyncMetadata {
  id: string;
  name: string;
  color: string;
  calcSaldos: boolean;
  calcPerformance: boolean;
  calcEconomizado: boolean;
  calcCustoVida: boolean;
  calcDiarioMedio: boolean;
}

export interface TagKeyword extends SyncMetadata {
  id: string;
  tagId: string;
  keyword: string;
}

export interface DailyStatusRow extends SyncMetadata {
  date: string;
  isChecked: boolean;
}

export interface ConfigRow extends SyncMetadata {
  key: string;
  value: string;
}

const toCamel = (str: string) =>
  str.replace(/([-_][a-z])/g, (group) => group.toUpperCase().replace('-', '').replace('_', ''));

const BOOLEAN_FIELDS = new Set([
  'isRecurring',
  'recurringIndefinite',
  'calcSaldos',
  'calcPerformance',
  'calcEconomizado',
  'calcCustoVida',
  'calcDiarioMedio',
  'isChecked',
]);

export function mapKeys<T>(obj: unknown, mapper: (s: string) => string): T {
  if (Array.isArray(obj)) return obj.map(v => mapKeys<unknown>(v, mapper)) as unknown as T;
  if (obj !== null && typeof obj === 'object' && obj.constructor === Object) {
    const record = obj as Record<string, unknown>;
    return Object.keys(record).reduce<Record<string, unknown>>((acc, key) => {
      acc[mapper(key)] = mapKeys<unknown>(record[key], mapper);
      return acc;
    }, {}) as T;
  }
  return obj as T;
}

export type DbEventOrigin = 'local' | 'sync' | 'local_only';

let syncWriteDepth = 0;
let localOnlyWriteDepth = 0;

function resolveCurrentDbEventOrigin(): DbEventOrigin {
  if (syncWriteDepth > 0) return 'sync';
  if (localOnlyWriteDepth > 0) return 'local_only';
  return 'local';
}

function mergeTxOrigin(
  current: DbEventOrigin | null,
  next: DbEventOrigin,
): DbEventOrigin {
  if (current === 'local' || next === 'local') return 'local';
  if (current === 'local_only' || next === 'local_only') return 'local_only';
  return 'sync';
}

/**
 * Runs local SQLite writes originating from cloud sync inside a tagged scope
 * so auto-sync listeners suppress echo loops while UI subscribers still refresh.
 * Never wrap network calls inside this helper.
 */
export async function runWithSyncWriteOrigin<T>(task: () => Promise<T>): Promise<T> {
  syncWriteDepth += 1;
  try {
    return await task();
  } finally {
    syncWriteDepth = Math.max(0, syncWriteDepth - 1);
  }
}

type Listener = (changedTables?: ReadonlySet<string>, origin?: DbEventOrigin) => void;
interface SubscriptionEntry {
  listener: Listener;
  tables?: ReadonlySet<string>;
}
const listeners: Set<SubscriptionEntry> = new Set();
export const dbEvents = {
  subscribe: (listener: Listener, watchedTables?: Iterable<string>) => {
    const tables = watchedTables ? new Set(watchedTables) : undefined;
    const entry: SubscriptionEntry = {
      listener,
      tables: tables && tables.size > 0 ? tables : undefined,
    };
    listeners.add(entry);
    return { unsubscribe: () => listeners.delete(entry) };
  },
  next: (changedTables?: Iterable<string>, origin: DbEventOrigin = resolveCurrentDbEventOrigin()) => {
    const changedSet = changedTables ? new Set(changedTables) : undefined;
    const hasScopedChanges = Boolean(changedSet && changedSet.size > 0);
    sqlQueryCache.invalidate(hasScopedChanges ? changedSet : undefined);
    listeners.forEach(({ listener, tables }) => {
      if (!hasScopedChanges || !tables) {
        listener(changedSet, origin);
        return;
      }
      for (const tbl of changedSet!) {
        if (tables.has(tbl)) {
          listener(changedSet, origin);
          return;
        }
      }
    });
  },
};

function extractMutatedTable(sql: string): string | null {
  const match = sql.match(/^\s*(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+([a-zA-Z0-9_]+)/i);
  return match ? match[1].toLowerCase() : null;
}

function extractQueriedTables(sql: string): string[] {
  const found = new Set<string>();
  const regex = /\b(?:FROM|JOIN)\s+([a-zA-Z0-9_]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(sql)) !== null) {
    found.add(match[1].toLowerCase());
  }
  return Array.from(found);
}

function normalizeParams(params: SqlParam[]): (string | number | null)[] {
  return params.map(p => {
    if (typeof p === 'boolean') return p ? 1 : 0;
    if (p === undefined) return null;
    return p;
  });
}

export function nowIso(): string {
  return new Date().toISOString();
}

const SYNCED_TABLES = [
  'transactions',
  'budget_categories',
  'tags',
  'tag_keywords',
  'daily_status',
  'config',
  'credit_cards',
] as const;

class SheetingSQLiteDB {
  private db: SQLite.SQLiteDatabase | null = null;
  private webFallback: WebStorageSQLFallback | null = null;
  private initPromise: Promise<void> | null = null;
  private activeTxDepth = 0;
  private pendingChangedTables: Set<string> | null = null;
  private pendingTxOrigin: DbEventOrigin | null = null;
  private hasCommittedInBatch = false;
  private webLockFallback = false;

  private async ensureSyncColumns(table: string) {
    const columns = await this.db!.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
    const existing = new Set(columns.map(c => c.name));
    if (!existing.has('user_id')) {
      await this.db!.execAsync(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
    }
    if (!existing.has('updated_at')) {
      await this.db!.execAsync(`ALTER TABLE ${table} ADD COLUMN updated_at TEXT`);
      await this.db!.runAsync(
        `UPDATE ${table} SET updated_at = ? WHERE updated_at IS NULL`,
        [nowIso()]
      );
    }
    if (!existing.has('deleted_at')) {
      await this.db!.execAsync(`ALTER TABLE ${table} ADD COLUMN deleted_at TEXT`);
    }
  }

  async init() {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      try {
        this.db = await SQLite.openDatabaseAsync('sheeting.db');
      } catch (err) {
        if (Platform.OS === 'web') {
          try {
            if (typeof globalThis === 'undefined' || !('localStorage' in globalThis) || !globalThis.localStorage) {
              throw new Error('localStorage unavailable', { cause: err });
            }
            this.webFallback = new WebStorageSQLFallback();
            this.db = null;
            this.webLockFallback = false;
            return;
          } catch {
            this.db = await SQLite.openDatabaseAsync(':memory:');
            this.webLockFallback = true;
          }
        } else {
          throw err;
        }
      }

      await this.db.execAsync(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS transactions (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          amount REAL NOT NULL,
          type TEXT NOT NULL,
          date TEXT NOT NULL,
          description TEXT,
          tag_id TEXT,
          is_recurring INTEGER DEFAULT 0,
          recurring_frequency TEXT,
          recurring_indefinite INTEGER DEFAULT 1,
          recurring_count INTEGER,
          installment_group_id TEXT,
          installment_index INTEGER,
          installment_total INTEGER,
          card_id TEXT,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_transactions_date ON transactions(date);
        CREATE INDEX IF NOT EXISTS idx_transactions_tag_id ON transactions(tag_id);

        CREATE TABLE IF NOT EXISTS budget_categories (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          name TEXT NOT NULL,
          monthly_amount REAL NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at TEXT
        );

        CREATE TABLE IF NOT EXISTS tags (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          name TEXT NOT NULL,
          color TEXT,
          calc_saldos INTEGER DEFAULT 1,
          calc_performance INTEGER DEFAULT 1,
          calc_economizado INTEGER DEFAULT 1,
          calc_custo_vida INTEGER DEFAULT 1,
          calc_diario_medio INTEGER DEFAULT 1,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at TEXT
        );

        CREATE TABLE IF NOT EXISTS config (
          key TEXT PRIMARY KEY,
          user_id TEXT,
          value TEXT,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at TEXT
        );

        CREATE TABLE IF NOT EXISTS daily_status (
          date TEXT PRIMARY KEY,
          user_id TEXT,
          is_checked INTEGER DEFAULT 0,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at TEXT
        );

        CREATE TABLE IF NOT EXISTS tag_keywords (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          tag_id TEXT NOT NULL,
          keyword TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at TEXT,
          FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_tag_keywords_tag_id ON tag_keywords(tag_id);
        CREATE INDEX IF NOT EXISTS idx_tag_keywords_keyword ON tag_keywords(keyword);

        CREATE TABLE IF NOT EXISTS credit_cards (
          id TEXT PRIMARY KEY,
          user_id TEXT,
          name TEXT NOT NULL,
          closing_day INTEGER,
          due_day INTEGER,
          color TEXT,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          deleted_at TEXT
        );
      `);

      // Idempotently upgrade existing local databases created before cloud sync
      for (const tbl of SYNCED_TABLES) {
        await this.ensureSyncColumns(tbl);
      }

      // Idempotently add installment columns to transactions
      const txCols = await this.db!.getAllAsync<{ name: string }>('PRAGMA table_info(transactions)');
      const txColSet = new Set(txCols.map(c => c.name));
      if (!txColSet.has('installment_group_id')) {
        await this.db!.execAsync('ALTER TABLE transactions ADD COLUMN installment_group_id TEXT');
      }
      if (!txColSet.has('installment_index')) {
        await this.db!.execAsync('ALTER TABLE transactions ADD COLUMN installment_index INTEGER');
      }
      if (!txColSet.has('installment_total')) {
        await this.db!.execAsync('ALTER TABLE transactions ADD COLUMN installment_total INTEGER');
      }
      if (!txColSet.has('card_id')) {
        await this.db!.execAsync('ALTER TABLE transactions ADD COLUMN card_id TEXT');
      }
    })();
    return this.initPromise;
  }

  private convertSql(sql: string) {
    return sql.replace(/\$[0-9]+/g, '?');
  }

  async query<T>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    await this.init();
    const sqliteQuery = this.convertSql(sql);
    const normalized = normalizeParams(params);
    const result = this.db
      ? await this.db.getAllAsync(sqliteQuery, normalized)
      : this.webFallback
        ? this.webFallback.query(sqliteQuery, normalized)
        : [];
    const mapped = mapKeys<Record<string, unknown>[]>(result, toCamel);

    return mapped.map(row => {
      const fixedRow: Record<string, unknown> = { ...row };
      for (const field of BOOLEAN_FIELDS) {
        if (field in fixedRow) {
          if (field === 'recurringIndefinite' && fixedRow[field] == null) {
            continue;
          }
          fixedRow[field] = !!fixedRow[field];
        }
      }
      return fixedRow as T;
    });
  }

  async exec(sql: string, params: SqlParam[] = []): Promise<void> {
    await this.init();
    const sqliteQuery = this.convertSql(sql);
    const normalized = normalizeParams(params);
    if (this.db) {
      await this.db.runAsync(sqliteQuery, normalized);
    } else if (this.webFallback) {
      this.webFallback.exec(sqliteQuery, normalized);
    } else {
      return;
    }

    const mutatedTable = extractMutatedTable(sqliteQuery);
    const currentOrigin = resolveCurrentDbEventOrigin();
    if (this.activeTxDepth === 0) {
      dbEvents.next(mutatedTable ? [mutatedTable] : undefined, currentOrigin);
    } else {
      this.pendingTxOrigin = mergeTxOrigin(this.pendingTxOrigin, currentOrigin);
      if (this.pendingChangedTables) {
        if (mutatedTable) {
          this.pendingChangedTables.add(mutatedTable);
        } else {
          // Unknown table mutation inside transaction -> invalidate all listeners
          this.pendingChangedTables = null;
        }
      }
    }
  }

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    await this.init();
    if (!this.db && !this.webFallback) return;
    this.activeTxDepth += 1;
    if (this.activeTxDepth === 1) {
      this.pendingChangedTables = new Set<string>();
      this.pendingTxOrigin = null;
      this.hasCommittedInBatch = false;
    }
    try {
      if (this.db) {
        await this.db.withTransactionAsync(task);
      } else if (this.webFallback) {
        await this.webFallback.withTransaction(task);
      }
      this.hasCommittedInBatch = true;
    } finally {
      this.activeTxDepth -= 1;
      if (this.activeTxDepth === 0) {
        const shouldEmit = this.hasCommittedInBatch;
        const changedTables = this.pendingChangedTables;
        const txOrigin = this.pendingTxOrigin ?? resolveCurrentDbEventOrigin();
        this.pendingChangedTables = null;
        this.pendingTxOrigin = null;
        this.hasCommittedInBatch = false;
        if (shouldEmit) {
          if (changedTables === null) {
            dbEvents.next(undefined, txOrigin);
          } else if (changedTables.size > 0) {
            dbEvents.next(changedTables, txOrigin);
          }
        }
      }
    }
  }

  isWebMemoryFallback(): boolean {
    return this.webLockFallback;
  }

  /**
   * Wipe all local financial & user-scoped data atomically (used on account deletion,
   * user switch, or explicit full reset).
   */
  async clearAllLocalData(): Promise<void> {
    localOnlyWriteDepth += 1;
    try {
      await this.withTransactionAsync(async () => {
        await this.exec('DELETE FROM tag_keywords');
        await this.exec('DELETE FROM transactions');
        await this.exec('DELETE FROM budget_categories');
        await this.exec('DELETE FROM tags');
        await this.exec('DELETE FROM daily_status');
        await this.exec('DELETE FROM credit_cards');
        await this.exec('DELETE FROM config');
        this.pendingChangedTables = null;
      });
    } finally {
      localOnlyWriteDepth = Math.max(0, localOnlyWriteDepth - 1);
    }
  }
}

export const db = new SheetingSQLiteDB();

export function useSQL<T>(query: string, params?: SqlParam[]): T[] {
  const cacheKey = makeQueryCacheKey(query, params);
  const [results, setResults] = useState<T[]>(() => sqlQueryCache.get<T>(cacheKey) ?? []);
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const requestIdRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    const watchedTables = extractQueriedTables(query);
    const watchedTableSet = new Set(watchedTables);

    const fetchResults = async () => {
      const reqId = ++requestIdRef.current;
      try {
        const res = await sqlQueryCache.getOrFetch<T>(cacheKey, watchedTableSet, () =>
          db.query<T>(query, paramsRef.current)
        );
        if (!cancelled && reqId === requestIdRef.current) {
          setResults(res);
        }
      } catch (err) {
        if (!cancelled && reqId === requestIdRef.current) {
          console.error('useSQL Error:', err);
        }
      }
    };

    void fetchResults();

    const subscription = dbEvents.subscribe(() => {
      void fetchResults();
    }, watchedTables);

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [query, cacheKey]);

  return results;
}

export function useConfigValue(key: string, defaultValue: string): string {
  const rows = useSQL<{ value: string }>(
    'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
    [key]
  );
  return rows[0]?.value ?? defaultValue;
}

export async function setConfigValue(
  key: string,
  value: string,
  userId?: string | null
): Promise<void> {
  const isLocalOnly = isLocalOnlyConfigKey(key);
  let effectiveUserId: string | null;
  if (userId !== undefined) {
    effectiveUserId = userId;
  } else if (key !== 'last_signed_in_user_id' && !isLocalOnly) {
    const rows = await db.query<{ value: string }>(
      'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
      ['last_signed_in_user_id']
    );
    effectiveUserId = rows[0]?.value || null;
  } else {
    effectiveUserId = null;
  }
  const now = nowIso();
  if (isLocalOnly) {
    localOnlyWriteDepth += 1;
  }
  try {
    await db.exec(
      `INSERT INTO config (key, user_id, value, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, NULL)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         user_id = COALESCE(excluded.user_id, config.user_id),
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      [key, effectiveUserId, value, now]
    );
  } finally {
    if (isLocalOnly) {
      localOnlyWriteDepth = Math.max(0, localOnlyWriteDepth - 1);
    }
  }
}
