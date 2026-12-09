import * as Crypto from 'expo-crypto';
import { db, nowIso, setConfigValue, type Transaction } from '../db/db';
import {
  mergeImportedStatementRefs,
  parseImportedStatementRefs,
} from '../utils/bankImport';
import { toLocalNoonIso } from '../utils/dateKey';

export const IMPORTED_STATEMENT_REFS_KEY = 'imported_statement_refs';

const VALID_TX_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

const MAX_AMOUNT_ABS = 9_999_999_999.99;

export interface CommitBankImportRow {
  dateYmd: string;
  amount: number;
  type: Transaction['type'];
  description: string;
  tagId?: string | null;
  cardId?: string | null;
  externalId?: string | null;
}

export interface CommitBankImportOptions {
  userId?: string | null;
}

export interface CommitBankImportResult {
  insertedIds: string[];
  insertedCount: number;
}

export async function loadImportedStatementRefs(): Promise<Record<string, string>> {
  const rows = await db.query<{ value: string }>(
    'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
    [IMPORTED_STATEMENT_REFS_KEY]
  );
  return parseImportedStatementRefs(rows[0]?.value);
}

/**
 * Atomically insert selected bank statement rows into local SQLite with RFC-4122 UUIDs,
 * local-noon ISO dates, FK validation for tagId/cardId, effectiveUserId ownership,
 * and bounded local-only externalId deduplication refs.
 */
export async function commitBankImport(
  items: CommitBankImportRow[],
  options: CommitBankImportOptions = {}
): Promise<CommitBankImportResult> {
  const { userId = null } = options;

  const validRows = items
    .map((item) => {
      const amount = Math.round(Number(item.amount) * 100) / 100;
      const dateIso = toLocalNoonIso(item.dateYmd);
      const type = VALID_TX_TYPES.has(item.type) ? item.type : null;
      if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT_ABS || !dateIso || !type) {
        return null;
      }
      return {
        amount,
        type,
        dateIso,
        description: (item.description || '').trim() || 'Lançamento bancário',
        tagId: item.tagId || null,
        cardId: item.cardId || null,
        externalId: item.externalId?.trim() || null,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  if (validRows.length === 0) {
    return { insertedIds: [], insertedCount: 0 };
  }

  const now = nowIso();
  const insertedIds: string[] = [];
  const addedRefs: Record<string, string> = {};

  await db.withTransactionAsync(async () => {
    const lastSignedInRows = await db.query<{ value: string }>(
      'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
      ['last_signed_in_user_id']
    );
    const lastSignedInUserId = lastSignedInRows[0]?.value?.trim() || null;
    const effectiveUserId = userId || lastSignedInUserId || null;

    const activeTags = await db.query<{ id: string }>(
      'SELECT id FROM tags WHERE deleted_at IS NULL'
    );
    const validTagIds = new Set(activeTags.map((t) => t.id));

    const activeCards = await db.query<{ id: string }>(
      'SELECT id FROM credit_cards WHERE deleted_at IS NULL'
    );
    const validCardIds = new Set(activeCards.map((c) => c.id));

    for (const row of validRows) {
      const newId = Crypto.randomUUID();
      const safeTagId = row.tagId && validTagIds.has(row.tagId) ? row.tagId : null;
      const safeCardId =
        row.type === 'credit' && row.cardId && validCardIds.has(row.cardId) ? row.cardId : null;

      await db.exec(
        `INSERT INTO transactions (
           id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
           recurring_frequency, recurring_indefinite, recurring_count,
           installment_group_id, installment_index, installment_total,
           updated_at, deleted_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
        [
          newId,
          effectiveUserId,
          row.amount,
          row.type,
          row.dateIso,
          row.description,
          safeTagId,
          safeCardId,
          now,
        ]
      );

      insertedIds.push(newId);
      if (row.externalId) {
        addedRefs[row.externalId] = newId;
      }
    }

    if (Object.keys(addedRefs).length > 0) {
      const existingRefRows = await db.query<{ value: string }>(
        'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
        [IMPORTED_STATEMENT_REFS_KEY]
      );
      const existingRefs = parseImportedStatementRefs(existingRefRows[0]?.value);
      const mergedRefs = mergeImportedStatementRefs(existingRefs, addedRefs);
      await setConfigValue(IMPORTED_STATEMENT_REFS_KEY, JSON.stringify(mergedRefs), null);
    }
  });

  return {
    insertedIds,
    insertedCount: insertedIds.length,
  };
}
