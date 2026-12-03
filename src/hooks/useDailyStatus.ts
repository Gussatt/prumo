import { useCallback, useMemo } from 'react';
import { db, useSQL, nowIso } from '../db/db';

/** Build a `YYYY-MM-DD` key from year, 0-indexed month, and day. */
export function buildDateKey(year: number, month0: number, day: number): string {
  const mm = String(month0 + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

interface DailyStatusRow {
  date: string;
  isChecked: boolean;
}

/**
 * Atomic SQLite/WebStorageSQLFallback toggle helper for daily_status.
 */
export async function toggleDailyStatusDate(dateKey: string): Promise<void> {
  const now = nowIso();
  await db.exec(
    `INSERT INTO daily_status (date, is_checked, updated_at, deleted_at)
     VALUES (?, 1, ?, NULL)
     ON CONFLICT(date) DO UPDATE SET
       is_checked = CASE WHEN daily_status.is_checked = 1 THEN 0 ELSE 1 END,
       updated_at = excluded.updated_at,
       deleted_at = NULL`,
    [dateKey, now]
  );
}

/**
 * Reactive hook — reads all checked dates from `daily_status` and
 * returns a Set<string> of date keys plus a toggle function.
 */
export function useDailyStatus() {
  const rows = useSQL<DailyStatusRow>(
    'SELECT date, is_checked FROM daily_status WHERE is_checked = 1 AND deleted_at IS NULL'
  );
  const checkedDates = useMemo(() => new Set(rows.map(r => r.date)), [rows]);

  const toggleDate = useCallback(async (dateKey: string) => {
    await toggleDailyStatusDate(dateKey);
  }, []);

  return { checkedDates, toggleDate };
}
