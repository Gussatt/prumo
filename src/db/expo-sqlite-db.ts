import { useState, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import * as SQLite from 'expo-sqlite';
import { WebStorageSQLFallback } from './webStorageFallback';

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

export function mapKeys<T>(obj: any, mapper: (s: string) => string): T {
  if (Array.isArray(obj)) return obj.map(v => mapKeys(v, mapper)) as any;
  if (obj !== null && typeof obj === 'object' && obj.constructor === Object) {
    return Object.keys(obj).reduce((acc, key) => ({
      ...acc,
      [mapper(key)]: mapKeys(obj[key], mapper),
    }), {}) as T;
  }
  return obj;
}

type Listener = () => void;
const listeners: Set<Listener> = new Set();
const dbEvents = {
  subscribe: (listener: Listener) => {
    listeners.add(listener);
    return { unsubscribe: () => listeners.delete(listener) };
  },
  next: () => {
    listeners.forEach(l => l());
  },
};

function normalizeParams(params: any[]): any[] {
  return params.map(p => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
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
  private suppressEvents = false;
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
            this.db = await SQLite.openDatabaseAsync(':memory:');
            this.webLockFallback = true;
          } catch {
            this.webLockFallback = true;
            this.db = null;
            this.webFallback = new WebStorageSQLFallback();
            return;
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

  async query<T>(sql: string, params: any[] = []): Promise<T[]> {
    await this.init();
    const sqliteQuery = this.convertSql(sql);
    const normalized = normalizeParams(params);
    const result = this.db
      ? await this.db.getAllAsync(sqliteQuery, normalized)
      : this.webFallback
        ? this.webFallback.query(sqliteQuery, normalized)
        : [];
    const mapped = mapKeys<any[]>(result, toCamel);

    return mapped.map(row => {
      const fixedRow = { ...row };
      for (const field of BOOLEAN_FIELDS) {
        if (field in fixedRow) {
          fixedRow[field] = !!fixedRow[field];
        }
      }
      return fixedRow;
    }) as T[];
  }

  async exec(sql: string, params: any[] = []): Promise<void> {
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

    if (!this.suppressEvents) {
      dbEvents.next();
    }
  }

  async withTransactionAsync(task: () => Promise<void>): Promise<void> {
    await this.init();
    if (!this.db && !this.webFallback) return;
    const previous = this.suppressEvents;
    this.suppressEvents = true;
    try {
      if (this.db) {
        await this.db.withTransactionAsync(task);
      } else if (this.webFallback) {
        await this.webFallback.withTransaction(task);
      }
    } finally {
      this.suppressEvents = previous;
    }
    dbEvents.next();
  }

  isWebMemoryFallback(): boolean {
    return this.webLockFallback;
  }

  /**
   * Wipe all local financial & user-scoped data atomically (used on account deletion,
   * user switch, or explicit full reset).
   */
  async clearAllLocalData(): Promise<void> {
    await this.withTransactionAsync(async () => {
      await this.exec('DELETE FROM tag_keywords');
      await this.exec('DELETE FROM transactions');
      await this.exec('DELETE FROM budget_categories');
      await this.exec('DELETE FROM tags');
      await this.exec('DELETE FROM daily_status');
      await this.exec('DELETE FROM credit_cards');
      await this.exec('DELETE FROM config');
    });
  }
}

export const db = new SheetingSQLiteDB();

export function useSQL<T>(query: string, params?: any[]): T[] {
  const [results, setResults] = useState<T[]>([]);
  const paramsStr = JSON.stringify(params ?? []);
  const paramsRef = useRef(params);
  paramsRef.current = params;

  useEffect(() => {
    let cancelled = false;

    const fetchResults = async () => {
      try {
        const res = await db.query<T>(query, paramsRef.current);
        if (!cancelled) {
          setResults(res);
        }
      } catch (err) {
        if (!cancelled) {
          console.error('useSQL Error:', err);
        }
      }
    };

    fetchResults();

    const subscription = dbEvents.subscribe(() => {
      fetchResults();
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [query, paramsStr]);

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
  const now = nowIso();
  await db.exec(
    `INSERT INTO config (key, user_id, value, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, NULL)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       user_id = COALESCE(excluded.user_id, config.user_id),
       updated_at = excluded.updated_at,
       deleted_at = NULL`,
    [key, userId ?? null, value, now]
  );
}
