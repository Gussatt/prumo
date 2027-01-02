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

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeValidUuid(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return UUID_REGEX.test(trimmed) ? trimmed : null;
}

export interface CommitProjectedInstallmentRow {
  dateYmd: string;
  amount: number;
  description: string;
  installmentIndex: number;
  installmentTotal: number;
}

export interface RolledOverRecurringSnapshot {
  id: string;
  isRecurring: boolean;
  recurringFrequency: Transaction['recurringFrequency'] | null;
  recurringIndefinite: boolean | null;
  recurringCount: number | null;
}

export interface CommitBankImportRow {
  dateYmd: string;
  amount: number;
  type: Transaction['type'];
  description: string;
  tagId?: string | null;
  cardId?: string | null;
  externalId?: string | null;
  installmentGroupId?: string | null;
  installmentGroupKey?: string | null;
  installmentIndex?: number | null;
  installmentTotal?: number | null;
  reconcileTargetId?: string | null;
  projectedFutureRows?: CommitProjectedInstallmentRow[];
  isRecurring?: boolean;
  recurringFrequency?: Transaction['recurringFrequency'] | null;
  recurringIndefinite?: boolean | null;
  rolloverRecurringSourceId?: string | null;
  rolloverRecurringCapCount?: number | null;
}

export interface CommitBankImportOptions {
  userId?: string | null;
}

export interface CommitBankImportResult {
  insertedIds: string[];
  updatedIds: string[];
  insertedCount: number;
  updatedCount: number;
  rolledOverRules: RolledOverRecurringSnapshot[];
}

export async function loadImportedStatementRefs(): Promise<Record<string, string>> {
  const rows = await db.query<{ value: string }>(
    'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
    [IMPORTED_STATEMENT_REFS_KEY]
  );
  return parseImportedStatementRefs(rows[0]?.value);
}

/**
 * Atomically insert (and/or reconcile in-place) selected bank statement rows into local SQLite
 * with RFC-4122 UUIDs, local-noon ISO dates, FK validation for tagId/cardId, effectiveUserId
 * ownership, optional installment projection siblings, and bounded externalId deduplication refs.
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

      const instIdx =
        typeof item.installmentIndex === 'number' &&
        Number.isInteger(item.installmentIndex) &&
        item.installmentIndex >= 1
          ? item.installmentIndex
          : null;
      const instTotal =
        typeof item.installmentTotal === 'number' &&
        Number.isInteger(item.installmentTotal) &&
        item.installmentTotal >= 2
          ? item.installmentTotal
          : null;
      const hasInstallmentPair = instIdx !== null && instTotal !== null && instIdx <= instTotal;

      const validProjected = Array.isArray(item.projectedFutureRows)
        ? item.projectedFutureRows
            .map((proj) => {
              const pAmount = Math.round(Number(proj.amount) * 100) / 100;
              const pDateIso = toLocalNoonIso(proj.dateYmd);
              const pIdx =
                typeof proj.installmentIndex === 'number' && Number.isInteger(proj.installmentIndex)
                  ? proj.installmentIndex
                  : null;
              const pTotal =
                typeof proj.installmentTotal === 'number' && Number.isInteger(proj.installmentTotal)
                  ? proj.installmentTotal
                  : null;
              if (
                !Number.isFinite(pAmount) ||
                pAmount <= 0 ||
                pAmount > MAX_AMOUNT_ABS ||
                !pDateIso ||
                pIdx === null ||
                pTotal === null ||
                pTotal < 2 ||
                pIdx < 1 ||
                pIdx > pTotal
              ) {
                return null;
              }
              return {
                amount: pAmount,
                dateIso: pDateIso,
                description: (proj.description || '').trim() || 'Lançamento bancário',
                installmentIndex: pIdx,
                installmentTotal: pTotal,
              };
            })
            .filter((p): p is NonNullable<typeof p> => p !== null)
        : [];

      return {
        amount,
        type,
        dateIso,
        description: (item.description || '').trim() || 'Lançamento bancário',
        tagId: item.tagId || null,
        cardId: item.cardId || null,
        externalId: item.externalId?.trim() || null,
        installmentGroupId: normalizeValidUuid(item.installmentGroupId),
        installmentGroupKey: item.installmentGroupKey?.trim() || null,
        installmentIndex: hasInstallmentPair ? instIdx : null,
        installmentTotal: hasInstallmentPair ? instTotal : null,
        reconcileTargetId: item.reconcileTargetId?.trim() || null,
        projectedFutureRows: validProjected,
        isRecurring: !hasInstallmentPair && Boolean(item.isRecurring),
        recurringFrequency:
          !hasInstallmentPair && item.isRecurring
            ? (item.recurringFrequency ?? 'monthly')
            : null,
        recurringIndefinite:
          !hasInstallmentPair && item.isRecurring
            ? item.recurringIndefinite !== false
              ? 1
              : 0
            : 1,
        rolloverRecurringSourceId:
          !hasInstallmentPair && item.isRecurring
            ? item.rolloverRecurringSourceId?.trim() || null
            : null,
        rolloverRecurringCapCount:
          !hasInstallmentPair &&
          item.isRecurring &&
          typeof item.rolloverRecurringCapCount === 'number' &&
          Number.isInteger(item.rolloverRecurringCapCount) &&
          item.rolloverRecurringCapCount >= 1
            ? item.rolloverRecurringCapCount
            : null,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);

  if (validRows.length === 0) {
    return {
      insertedIds: [],
      updatedIds: [],
      insertedCount: 0,
      updatedCount: 0,
      rolledOverRules: [],
    };
  }

  const now = nowIso();
  const insertedIds: string[] = [];
  const updatedIds: string[] = [];
  const rolledOverRules: RolledOverRecurringSnapshot[] = [];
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

    // Pre-fetch reconcile targets and resolve one shared RFC-4122 UUID per installmentGroupKey
    // so multiple installments from the same purchase in a single batch (e.g. 1/6 + 2/6)
    // share one group UUID and never duplicate each other or projected siblings.
    const existingTargetByRowIdx = new Map<
      number,
      { id: string; installmentGroupId: string | null }
    >();
    const groupUuidByKey = new Map<string, string>();

    for (let i = 0; i < validRows.length; i += 1) {
      const row = validRows[i];
      let targetGroupUuid: string | null = null;
      if (row.reconcileTargetId) {
        const existingTarget = await db.query<{ id: string; installmentGroupId?: string | null }>(
          'SELECT id, installment_group_id FROM transactions WHERE id = ? AND deleted_at IS NULL',
          [row.reconcileTargetId]
        );
        if (existingTarget.length > 0) {
          targetGroupUuid = normalizeValidUuid(existingTarget[0].installmentGroupId);
          existingTargetByRowIdx.set(i, {
            id: existingTarget[0].id,
            installmentGroupId: targetGroupUuid,
          });
        }
      }

      if (row.installmentGroupKey && !groupUuidByKey.has(row.installmentGroupKey)) {
        const existingUuid = targetGroupUuid ?? row.installmentGroupId;
        if (existingUuid) {
          groupUuidByKey.set(row.installmentGroupKey, existingUuid);
        }
      }
    }

    for (const row of validRows) {
      if (!row.installmentGroupKey || groupUuidByKey.has(row.installmentGroupKey)) continue;
      const needsGroupUuid =
        (row.installmentIndex !== null && row.installmentTotal !== null) ||
        row.projectedFutureRows.length > 0;
      if (needsGroupUuid) {
        groupUuidByKey.set(row.installmentGroupKey, Crypto.randomUUID());
      }
    }

    const pendingProjections: {
      row: (typeof validRows)[number];
      safeTagId: string | null;
      safeCardId: string | null;
      groupUuid: string;
    }[] = [];

    // Pass 1: Reconcile or insert all primary rows first so every batch installment
    // is present in SQLite before any future projections are generated.
    for (let i = 0; i < validRows.length; i += 1) {
      const row = validRows[i];
      const safeTagId = row.tagId && validTagIds.has(row.tagId) ? row.tagId : null;
      const safeCardId =
        row.type === 'credit' && row.cardId && validCardIds.has(row.cardId) ? row.cardId : null;

      const existingTarget = existingTargetByRowIdx.get(i);
      const sharedKeyUuid = row.installmentGroupKey
        ? (groupUuidByKey.get(row.installmentGroupKey) ?? null)
        : null;
      const needsGroupUuid =
        (row.installmentIndex !== null && row.installmentTotal !== null) ||
        row.projectedFutureRows.length > 0;

      let resolvedGroupId: string | null;

      if (existingTarget) {
        resolvedGroupId =
          existingTarget.installmentGroupId ??
          sharedKeyUuid ??
          row.installmentGroupId ??
          (row.projectedFutureRows.length > 0 ? Crypto.randomUUID() : null);

        if (!existingTarget.installmentGroupId && resolvedGroupId) {
          await db.exec(
            'UPDATE transactions SET amount = ?, date = ?, description = ?, installment_group_id = ?, updated_at = ? WHERE id = ?',
            [row.amount, row.dateIso, row.description, resolvedGroupId, now, existingTarget.id]
          );
        } else {
          await db.exec(
            'UPDATE transactions SET amount = ?, date = ?, description = ?, updated_at = ? WHERE id = ?',
            [row.amount, row.dateIso, row.description, now, existingTarget.id]
          );
        }

        updatedIds.push(existingTarget.id);
        if (row.externalId) {
          addedRefs[row.externalId] = existingTarget.id;
        }
      } else {
        const newId = Crypto.randomUUID();
        resolvedGroupId = needsGroupUuid
          ? (sharedKeyUuid ?? row.installmentGroupId ?? Crypto.randomUUID())
          : null;

        await db.exec(
          `INSERT INTO transactions (
             id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
             recurring_frequency, recurring_indefinite, recurring_count,
             installment_group_id, installment_index, installment_total,
             updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL)`,
          [
            newId,
            effectiveUserId,
            row.amount,
            row.type,
            row.dateIso,
            row.description,
            safeTagId,
            safeCardId,
            row.isRecurring ? 1 : 0,
            row.recurringFrequency,
            row.recurringIndefinite,
            resolvedGroupId,
            row.installmentIndex,
            row.installmentTotal,
            now,
          ]
        );

        insertedIds.push(newId);
        if (row.externalId) {
          addedRefs[row.externalId] = newId;
        }
      }

      if (
        row.isRecurring &&
        row.rolloverRecurringSourceId &&
        row.rolloverRecurringCapCount !== null &&
        row.rolloverRecurringCapCount >= 1 &&
        !rolledOverRules.some((r) => r.id === row.rolloverRecurringSourceId)
      ) {
        const prevRows = await db.query<{
          isRecurring: number | boolean;
          recurringFrequency: string | null;
          rawIndefinite: number | boolean | null;
          rawCount: number | null;
        }>(
          'SELECT is_recurring, recurring_frequency, recurring_indefinite AS raw_indefinite, recurring_count AS raw_count FROM transactions WHERE id = ? AND deleted_at IS NULL',
          [row.rolloverRecurringSourceId]
        );
        const prev = prevRows[0];
        if (prev && Boolean(prev.isRecurring)) {
          const rawCountNum =
            prev.rawCount === null || prev.rawCount === undefined ? null : Number(prev.rawCount);
          rolledOverRules.push({
            id: row.rolloverRecurringSourceId,
            isRecurring: true,
            recurringFrequency: (prev.recurringFrequency as Transaction['recurringFrequency']) ?? null,
            recurringIndefinite:
              prev.rawIndefinite === null || prev.rawIndefinite === undefined
                ? null
                : Boolean(prev.rawIndefinite),
            recurringCount: rawCountNum !== null && Number.isFinite(rawCountNum) ? rawCountNum : null,
          });
          if (row.rolloverRecurringCapCount === 1) {
            await db.exec(
              'UPDATE transactions SET is_recurring = 0, recurring_frequency = NULL, recurring_indefinite = 1, recurring_count = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
              [now, row.rolloverRecurringSourceId]
            );
          } else {
            await db.exec(
              'UPDATE transactions SET recurring_indefinite = 0, recurring_count = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
              [row.rolloverRecurringCapCount, now, row.rolloverRecurringSourceId]
            );
          }
        }
      }

      if (row.projectedFutureRows.length > 0) {
        pendingProjections.push({
          row,
          safeTagId,
          safeCardId,
          groupUuid: resolvedGroupId ?? Crypto.randomUUID(),
        });
      }
    }

    // Pass 2: Insert projected future rows, skipping any installment index already present
    // in SQLite for that groupUuid (including siblings inserted in Pass 1 or earlier in Pass 2).
    for (const { row, safeTagId, safeCardId, groupUuid } of pendingProjections) {
      const existingSiblings = await db.query<{ installmentIndex?: number | null }>(
        'SELECT installment_index FROM transactions WHERE installment_group_id = ? AND deleted_at IS NULL',
        [groupUuid]
      );
      const existingIndices = new Set<number>();
      for (const sib of existingSiblings) {
        if (typeof sib.installmentIndex === 'number') {
          existingIndices.add(sib.installmentIndex);
        }
      }

      for (const proj of row.projectedFutureRows) {
        if (existingIndices.has(proj.installmentIndex)) continue;
        existingIndices.add(proj.installmentIndex);

        const projId = Crypto.randomUUID();
        await db.exec(
          `INSERT INTO transactions (
             id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
             recurring_frequency, recurring_indefinite, recurring_count,
             installment_group_id, installment_index, installment_total,
             updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, ?, ?, ?, ?, NULL)`,
          [
            projId,
            effectiveUserId,
            proj.amount,
            row.type,
            proj.dateIso,
            proj.description,
            safeTagId,
            safeCardId,
            groupUuid,
            proj.installmentIndex,
            proj.installmentTotal,
            now,
          ]
        );
        insertedIds.push(projId);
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
    updatedIds,
    insertedCount: insertedIds.length,
    updatedCount: updatedIds.length,
    rolledOverRules,
  };
}

/**
 * Losslessly restore recurring rules that were capped during a bank import rollover.
 */
export async function rollbackBankImportRollovers(
  snapshots: readonly RolledOverRecurringSnapshot[],
): Promise<void> {
  if (!snapshots || snapshots.length === 0) return;
  const now = nowIso();
  await db.withTransactionAsync(async () => {
    for (const snap of snapshots) {
      await db.exec(
        'UPDATE transactions SET is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [
          snap.isRecurring ? 1 : 0,
          snap.recurringFrequency,
          snap.recurringIndefinite,
          snap.recurringCount,
          now,
          snap.id,
        ]
      );
    }
  });
}
