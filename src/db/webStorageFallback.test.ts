import { describe, it, expect, beforeEach } from 'vitest';
import { WebStorageSQLFallback } from './webStorageFallback';

describe('WebStorageSQLFallback', () => {
  let store: WebStorageSQLFallback;

  beforeEach(() => {
    store = new WebStorageSQLFallback();
  });

  it('inserts, queries, updates, and soft-deletes transactions and installments', () => {
    store.exec(
      `INSERT INTO transactions (
         id, amount, type, date, description, tag_id, is_recurring,
         recurring_frequency, recurring_indefinite, recurring_count,
         installment_group_id, installment_index, installment_total,
         updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, ?, ?, ?, ?, NULL)`,
      ['tx-1', 333.34, 'credit', '2026-11-30T12:00:00.000Z', 'Notebook (1/3)', null, 'grp-1', 1, 3, '2026-11-30T12:00:00.000Z']
    );

    const rows = store.query('SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC');
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(333.34);
    expect(rows[0].installment_group_id).toBe('grp-1');

    store.exec(
      'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE installment_group_id = ?',
      ['2026-11-30T12:05:00.000Z', '2026-11-30T12:05:00.000Z', 'grp-1']
    );
    expect(store.query('SELECT * FROM transactions WHERE deleted_at IS NULL')).toHaveLength(0);
  });

  it('supports tags + tag_keywords JOIN and config/daily_status upserts', () => {
    store.exec(
      'INSERT INTO tags (id, name, color, calc_saldos, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
      ['tag-1', 'Transporte', '#D1E9FF', 1, '2026-11-30T12:00:00.000Z']
    );
    store.exec(
      'INSERT INTO tag_keywords (id, tag_id, keyword, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
      ['kw-1', 'tag-1', 'uber', '2026-11-30T12:00:00.000Z']
    );

    const joined = store.query(
      'SELECT tag_keywords.tag_id AS tag_id, keyword FROM tag_keywords JOIN tags ON tag_keywords.tag_id = tags.id WHERE tag_keywords.deleted_at IS NULL AND tags.deleted_at IS NULL ORDER BY tags.name ASC'
    );
    expect(joined).toEqual([{ tag_id: 'tag-1', keyword: 'uber' }]);

    store.exec(
      `INSERT INTO daily_status (date, is_checked, updated_at, deleted_at)
       VALUES (?, ?, ?, NULL)
       ON CONFLICT(date) DO UPDATE SET
         is_checked = excluded.is_checked,
         updated_at = excluded.updated_at,
         deleted_at = NULL`,
      ['2026-11-30', 1, '2026-11-30T12:00:00.000Z']
    );
    expect(store.query('SELECT * FROM daily_status WHERE date = ?', ['2026-11-30'])[0].is_checked).toBe(1);
  });
});
