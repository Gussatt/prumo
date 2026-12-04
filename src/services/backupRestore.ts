import { db, nowIso, setConfigValue, type CreditCard, type Tag } from '../db/db';
import { toLocalNoonIso } from '../utils/dateKey';
import type { SheetingBackup } from '../utils/dataExport';
import { LOCAL_ONLY_CONFIG_KEYS } from './sync';

export type BackupRestoreMode = 'replace' | 'merge';

export interface RestoreBackupOptions {
  mode: BackupRestoreMode;
  userId?: string | null;
}

function normalizeCardDay(day: number | null | undefined): number | null {
  if (day === null || day === undefined) return null;
  if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 31) {
    return null;
  }
  return day;
}

export async function restoreBackup(
  backup: SheetingBackup,
  { mode, userId = null }: RestoreBackupOptions
): Promise<void> {
  const now = nowIso();
  const cards = backup.creditCards ?? [];

  await db.withTransactionAsync(async () => {
    const lastSignedInRows = await db.query<{ value: string }>(
      'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
      ['last_signed_in_user_id']
    );
    const lastSignedInUserId = lastSignedInRows[0]?.value?.trim() || null;
    const effectiveUserId = userId || lastSignedInUserId || null;

    if (mode === 'replace') {
      const activeConfigRows = await db.query<{ key: string }>(
        'SELECT key FROM config WHERE deleted_at IS NULL'
      );
      const configKeysToClear = activeConfigRows
        .map((r) => r.key)
        .filter((k) => Boolean(k) && !LOCAL_ONLY_CONFIG_KEYS.has(k));

      if (effectiveUserId) {
        // Tombstone existing active rows so Cloud Sync propagates removals cleanly
        for (const tbl of [
          'tag_keywords',
          'transactions',
          'budget_categories',
          'tags',
          'daily_status',
          'credit_cards',
        ]) {
          await db.exec(
            `UPDATE ${tbl} SET user_id = COALESCE(?, user_id), deleted_at = ?, updated_at = ? WHERE deleted_at IS NULL`,
            [effectiveUserId, now, now]
          );
        }
        for (const key of configKeysToClear) {
          await db.exec(
            'UPDATE config SET user_id = COALESCE(?, user_id), deleted_at = ?, updated_at = ? WHERE key = ?',
            [effectiveUserId, now, now, key]
          );
        }
      } else {
        await db.exec('DELETE FROM tag_keywords');
        await db.exec('DELETE FROM transactions');
        await db.exec('DELETE FROM budget_categories');
        await db.exec('DELETE FROM tags');
        await db.exec('DELETE FROM daily_status');
        await db.exec('DELETE FROM credit_cards');
        for (const key of configKeysToClear) {
          await db.exec('DELETE FROM config WHERE key = ?', [key]);
        }
      }
    }

    // 1. Tags (parent of tag_keywords & transactions.tag_id)
    for (const tag of backup.tags) {
      await db.exec(
        `INSERT INTO tags (
           id, user_id, name, color, calc_saldos, calc_performance,
           calc_economizado, calc_custo_vida, calc_diario_medio,
           updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           user_id = COALESCE(excluded.user_id, tags.user_id),
           name = excluded.name,
           color = excluded.color,
           calc_saldos = excluded.calc_saldos,
           calc_performance = excluded.calc_performance,
           calc_economizado = excluded.calc_economizado,
           calc_custo_vida = excluded.calc_custo_vida,
           calc_diario_medio = excluded.calc_diario_medio,
           updated_at = excluded.updated_at,
           deleted_at = NULL`,
        [
          tag.id,
          effectiveUserId,
          tag.name,
          tag.color || '#B9F6CA',
          tag.calcSaldos ?? true,
          tag.calcPerformance ?? true,
          tag.calcEconomizado ?? true,
          tag.calcCustoVida ?? true,
          tag.calcDiarioMedio ?? true,
          now,
        ]
      );
    }

    // Collect valid active tag IDs and card IDs so FK constraints never fail
    const activeTagRows = await db.query<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL');
    const validTagIds = new Set(activeTagRows.map((t) => t.id));

    // 2. Tag Keywords
    for (const kw of backup.tagKeywords) {
      if (!validTagIds.has(kw.tagId)) continue;
      await db.exec(
        `INSERT INTO tag_keywords (id, user_id, tag_id, keyword, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           user_id = COALESCE(excluded.user_id, tag_keywords.user_id),
           tag_id = excluded.tag_id,
           keyword = excluded.keyword,
           updated_at = excluded.updated_at,
           deleted_at = NULL`,
        [kw.id, effectiveUserId, kw.tagId, kw.keyword, now]
      );
    }

    // 3. Credit Cards
    for (const card of cards) {
      await db.exec(
        `INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           user_id = COALESCE(excluded.user_id, credit_cards.user_id),
           name = excluded.name,
           closing_day = excluded.closing_day,
           due_day = excluded.due_day,
           color = excluded.color,
           updated_at = excluded.updated_at,
           deleted_at = NULL`,
        [
          card.id,
          effectiveUserId,
          card.name,
          normalizeCardDay(card.closingDay),
          normalizeCardDay(card.dueDay),
          card.color ?? null,
          now,
        ]
      );
    }

    const activeCardRows = await db.query<CreditCard>(
      'SELECT * FROM credit_cards WHERE deleted_at IS NULL'
    );
    const validCardIds = new Set(activeCardRows.map((c) => c.id));

    // 4. Budget Categories
    for (const cat of backup.budgetCategories) {
      await db.exec(
        `INSERT INTO budget_categories (id, user_id, name, monthly_amount, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           user_id = COALESCE(excluded.user_id, budget_categories.user_id),
           name = excluded.name,
           monthly_amount = excluded.monthly_amount,
           updated_at = excluded.updated_at,
           deleted_at = NULL`,
        [cat.id, effectiveUserId, cat.name, Number(cat.monthlyAmount) || 0, now]
      );
    }

    // 5. Transactions
    for (const tx of backup.transactions) {
      const safeTagId = tx.tagId && validTagIds.has(tx.tagId) ? tx.tagId : null;
      const safeCardId = tx.cardId && validCardIds.has(tx.cardId) ? tx.cardId : null;
      const safeDate = toLocalNoonIso(tx.date) || String(tx.date);

      await db.exec(
        `INSERT INTO transactions (
           id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
           recurring_frequency, recurring_indefinite, recurring_count,
           installment_group_id, installment_index, installment_total,
           updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           user_id = COALESCE(excluded.user_id, transactions.user_id),
           amount = excluded.amount,
           type = excluded.type,
           date = excluded.date,
           description = excluded.description,
           tag_id = excluded.tag_id,
           card_id = excluded.card_id,
           is_recurring = excluded.is_recurring,
           recurring_frequency = excluded.recurring_frequency,
           recurring_indefinite = excluded.recurring_indefinite,
           recurring_count = excluded.recurring_count,
           installment_group_id = excluded.installment_group_id,
           installment_index = excluded.installment_index,
           installment_total = excluded.installment_total,
           updated_at = excluded.updated_at,
           deleted_at = NULL`,
        [
          tx.id,
          effectiveUserId,
          Number(tx.amount) || 0,
          tx.type,
          safeDate,
          tx.description || '',
          safeTagId,
          safeCardId,
          Boolean(tx.isRecurring),
          tx.isRecurring ? tx.recurringFrequency || 'monthly' : null,
          tx.recurringIndefinite ?? true,
          tx.isRecurring && tx.recurringIndefinite === false ? tx.recurringCount || 2 : null,
          tx.installmentGroupId ?? null,
          tx.installmentIndex ?? null,
          tx.installmentTotal ?? null,
          now,
        ]
      );
    }

    // 6. Daily Status
    for (const ds of backup.dailyStatus) {
      await db.exec(
        `INSERT INTO daily_status (date, user_id, is_checked, updated_at, deleted_at)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(date) DO UPDATE SET
           user_id = COALESCE(excluded.user_id, daily_status.user_id),
           is_checked = excluded.is_checked,
           updated_at = excluded.updated_at,
           deleted_at = NULL`,
        [ds.date, effectiveUserId, Boolean(ds.isChecked), now]
      );
    }

    // 7. Config (excluding LOCAL_ONLY_CONFIG_KEYS)
    for (const cfg of backup.config) {
      if (LOCAL_ONLY_CONFIG_KEYS.has(cfg.key)) continue;
      await setConfigValue(cfg.key, cfg.value, effectiveUserId);
    }

    await setConfigValue('onboarding_seen', '1', null);
  });
}
