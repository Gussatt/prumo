import { useState, useEffect, useMemo, useRef } from 'react';
import * as Crypto from 'expo-crypto';
import { db, dbEvents, nowIso } from '../db/db';
import type { Transaction } from '../db/db';
import { supabase } from '../lib/supabase';
import { findMatchingTagId } from '../utils/autoTag';
import { parseDateKey, toLocalNoonDate, toLocalNoonIso } from '../utils/dateKey';
import {
  computeUpdatedInstallmentRows,
  generateInstallmentTransactions,
  stripInstallmentSuffix,
  type InstallmentAmountMode,
  type InstallmentEditScope,
} from '../utils/installments';
import type { BatchRowUpdate } from '../utils/batchTransactions';

async function getCurrentUserId(): Promise<string | null> {
  if (!supabase) return null;
  const { data: sessionData } = await supabase.auth
    .getSession()
    .catch(() => ({ data: { session: null } }));
  return sessionData.session?.user?.id ?? null;
}

export async function restoreTransactions(ids: string[]): Promise<void> {
  const uniqueIds = Array.from(new Set(ids.filter((rowId) => Boolean(rowId))));
  if (uniqueIds.length === 0) return;

  const now = nowIso();
  await db.withTransactionAsync(async () => {
    for (const rowId of uniqueIds) {
      await db.exec(
        'UPDATE transactions SET deleted_at = NULL, updated_at = ? WHERE id = ?',
        [now, rowId]
      );
    }
  });
}

export async function softDeleteTransactions(ids: string[]): Promise<void> {
  const uniqueIds = Array.from(new Set(ids.filter((rowId) => Boolean(rowId))));
  if (uniqueIds.length === 0) return;

  const now = nowIso();
  await db.withTransactionAsync(async () => {
    for (const rowId of uniqueIds) {
      await db.exec(
        'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [now, now, rowId]
      );
    }
  });
}

function normalizeBatchRowId(rawId: unknown): string | null {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (!trimmed || trimmed.startsWith('virtual-') || trimmed.includes('__occ_')) {
    return null;
  }
  return trimmed;
}

/**
 * Soft-delete currently active (non-deleted) rows matching `ids` atomically and return
 * only the IDs that were active when deleted so Undo never resurrects rows deleted concurrently.
 */
export async function softDeleteActiveTransactions(ids: string[]): Promise<string[]> {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of ids) {
    const id = normalizeBatchRowId(rawId);
    if (id && !seen.has(id)) {
      seen.add(id);
      uniqueIds.push(id);
    }
  }
  if (uniqueIds.length === 0) return [];

  const initialActiveRows = await db.query<{ id: string }>(
    'SELECT id FROM transactions WHERE deleted_at IS NULL'
  );
  const initialActiveSet = new Set(initialActiveRows.map((row) => row.id));
  const candidateIds = uniqueIds.filter((rowId) => initialActiveSet.has(rowId));
  if (candidateIds.length === 0) return [];

  const now = nowIso();
  const deletedIds: string[] = [];
  await db.withTransactionAsync(async () => {
    const activeRows = await db.query<{ id: string }>(
      'SELECT id FROM transactions WHERE deleted_at IS NULL'
    );
    const activeSet = new Set(activeRows.map((row) => row.id));
    for (const rowId of candidateIds) {
      if (!activeSet.has(rowId)) continue;
      await db.exec(
        'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [now, now, rowId]
      );
      deletedIds.push(rowId);
    }
  });
  return deletedIds;
}

export async function applyBatchTransactionUpdates(rows: BatchRowUpdate[]): Promise<void> {
  const deduped = new Map<string, BatchRowUpdate>();
  for (const row of rows) {
    const id = normalizeBatchRowId(row?.id);
    if (!id) {
      continue;
    }
    deduped.set(id, { ...row, id });
  }
  const uniqueRows = Array.from(deduped.values());
  if (uniqueRows.length === 0) return;

  const now = nowIso();
  await db.withTransactionAsync(async () => {
    for (const row of uniqueRows) {
      await db.exec(
        'UPDATE transactions SET tag_id = ?, type = ?, card_id = ?, date = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [row.tagId || null, row.type, row.cardId ?? null, row.date, now, row.id]
      );
    }
  });
}

export interface QuickTransactionInput {
  amount: number;
  description: string;
  dateYmd: string;
  type: Transaction['type'];
  tagId?: string | null;
  cardId?: string | null;
  installments?: number | null;
}

export async function createQuickTransaction(input: QuickTransactionInput): Promise<string[]> {
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('Invalid quick transaction amount');
  }

  const parsedDate = parseDateKey(input.dateYmd);
  if (Number.isNaN(parsedDate.getTime())) {
    throw new Error('Invalid quick transaction date');
  }

  const currentUserId = await getCurrentUserId();
  const now = nowIso();
  const cleanDescription = input.description.trim();
  const tagId = input.tagId || null;
  const cardId = input.type === 'credit' ? (input.cardId || null) : null;

  if (input.installments && input.installments >= 2) {
    const count = Math.min(48, Math.trunc(input.installments));
    const groupId = Crypto.randomUUID();
    const generated = generateInstallmentTransactions({
      amount,
      count,
      mode: 'total',
      startDate: parsedDate,
      type: input.type,
      description: cleanDescription,
      tagId,
      groupId,
      idGenerator: () => Crypto.randomUUID(),
    });

    await db.withTransactionAsync(async () => {
      for (const tx of generated) {
        await db.exec(
          `INSERT INTO transactions (
             id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
             recurring_frequency, recurring_indefinite, recurring_count,
             installment_group_id, installment_index, installment_total,
             updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, ?, ?, ?, ?, NULL)`,
          [
            tx.id,
            currentUserId,
            tx.amount,
            tx.type,
            tx.date instanceof Date ? tx.date.toISOString() : tx.date,
            tx.description,
            tx.tagId || null,
            cardId,
            tx.installmentGroupId,
            tx.installmentIndex,
            tx.installmentTotal,
            now,
          ]
        );
      }
    });

    return generated.map((tx) => tx.id);
  }

  const newId = Crypto.randomUUID();
  const dateIso = toLocalNoonIso(parsedDate);

  await db.exec(
    `INSERT INTO transactions (
       id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
       recurring_frequency, recurring_indefinite, recurring_count,
       installment_group_id, installment_index, installment_total,
       updated_at, deleted_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
    [
      newId,
      currentUserId,
      amount,
      input.type,
      dateIso,
      cleanDescription,
      tagId,
      cardId,
      now,
    ]
  );

  return [newId];
}

export async function duplicateTransaction(data: Partial<Transaction>): Promise<string> {
  const newId = Crypto.randomUUID();
  const type: Transaction['type'] = data.type ?? 'expense';
  const amount = Number(data.amount) || 0;
  const dateIso = toLocalNoonIso(new Date());
  const description = stripInstallmentSuffix(data.description || '').trim();
  const tagId = data.tagId || null;
  const cardId = type === 'credit' ? (data.cardId || null) : null;
  const now = nowIso();
  const currentUserId = await getCurrentUserId();

  await db.exec(
    `INSERT INTO transactions (
       id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
       recurring_frequency, recurring_indefinite, recurring_count,
       installment_group_id, installment_index, installment_total,
       updated_at, deleted_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
    [
      newId,
      currentUserId,
      amount,
      type,
      dateIso,
      description,
      tagId,
      cardId,
      now,
    ]
  );

  return newId;
}

export interface InstallmentSubmission {
  count: number;
  mode: InstallmentAmountMode;
}

interface UseTransactionReturn {
  initialData: Partial<Transaction> | undefined;
  loading: boolean;
  saveTransaction: (
    data: Partial<Transaction>,
    installments?: InstallmentSubmission,
    editScope?: InstallmentEditScope
  ) => Promise<void>;
  deleteTransaction: (scope?: 'single' | 'all') => Promise<string[]>;
  restoreTransactions: (ids: string[]) => Promise<void>;
  duplicateTransaction: (data: Partial<Transaction>) => Promise<string>;
}

export const useTransaction = (
  id?: string,
  typeParam?: string | null,
  dateParam?: string | null
): UseTransactionReturn => {
  const [loadedRecord, setLoadedRecord] = useState<{
    loadedForId: string | undefined;
    data: Partial<Transaction> | undefined;
  }>({
    loadedForId: undefined,
    data: undefined,
  });
  const requestIdRef = useRef(0);

  if (!id && loadedRecord.loadedForId !== undefined) {
    setLoadedRecord({ loadedForId: undefined, data: undefined });
  }

  useEffect(() => {
    if (!id) {
      requestIdRef.current += 1;
      return;
    }

    let cancelled = false;

    const fetchRow = async () => {
      const reqId = ++requestIdRef.current;
      try {
        const rows = await db.query<Transaction>(
          'SELECT * FROM transactions WHERE id = ? AND deleted_at IS NULL',
          [id]
        );
        if (!cancelled && reqId === requestIdRef.current) {
          setLoadedRecord({
            loadedForId: id,
            data:
              rows.length > 0
                ? {
                    ...rows[0],
                    date: toLocalNoonDate(rows[0].date),
                  }
                : undefined,
          });
        }
      } catch {
        if (!cancelled && reqId === requestIdRef.current) {
          setLoadedRecord({ loadedForId: id, data: undefined });
        }
      }
    };

    void fetchRow();

    const subscription = dbEvents.subscribe(() => {
      void fetchRow();
    }, ['transactions']);

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [id]);

  const dbData = id && loadedRecord.loadedForId === id ? loadedRecord.data : undefined;
  const loading = Boolean(id && loadedRecord.loadedForId !== id);

  const initialData = useMemo(() => {
    if (id) return dbData;

    const initialDate = dateParam ? parseDateKey(dateParam) : toLocalNoonDate(new Date());

    if (typeParam || dateParam) {
      return {
        type: (typeParam as Transaction['type']) || 'expense',
        date: initialDate,
        amount: 0,
        description: '',
        tagId: '',
        isRecurring: false,
      };
    }
    return undefined;
  }, [id, dbData, typeParam, dateParam]);

  const saveTransaction = async (
    data: Partial<Transaction>,
    installments?: InstallmentSubmission,
    editScope?: InstallmentEditScope
  ) => {
    if (!data.type) return;

    let resolvedTagId = data.tagId || '';
    if (!id && !resolvedTagId) {
      const description = (data.description || '').trim();
      if (description) {
        const keywords = await db.query<{ tagId: string; keyword: string }>(
          `SELECT tag_keywords.tag_id AS tag_id, keyword
           FROM tag_keywords
           JOIN tags ON tag_keywords.tag_id = tags.id
           WHERE tag_keywords.deleted_at IS NULL AND tags.deleted_at IS NULL
           ORDER BY tags.name ASC`
        );
        const matchId = findMatchingTagId(description, keywords);
        if (matchId) resolvedTagId = matchId;
      }
    }

    const amount = Number(data.amount) || 0;
    const dateToStore = toLocalNoonDate(data.date ?? new Date());
    const now = nowIso();
    const currentUserId = await getCurrentUserId();

    // New installment purchase (Compra Parcelada): generate N monthly transactions atomically
    if (!id && installments && installments.count >= 2) {
      const groupId = Crypto.randomUUID();
      const generated = generateInstallmentTransactions({
        amount,
        count: installments.count,
        mode: installments.mode,
        startDate: dateToStore,
        type: data.type,
        description: data.description || '',
        tagId: resolvedTagId || null,
        groupId,
        idGenerator: () => Crypto.randomUUID(),
      });

      await db.withTransactionAsync(async () => {
        for (const tx of generated) {
          await db.exec(
            `INSERT INTO transactions (
               id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
               recurring_frequency, recurring_indefinite, recurring_count,
               installment_group_id, installment_index, installment_total,
               updated_at, deleted_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, ?, ?, ?, ?, NULL)`,
            [
              tx.id,
              currentUserId,
              tx.amount,
              tx.type,
              tx.date instanceof Date ? tx.date.toISOString() : tx.date,
              tx.description,
              tx.tagId || null,
              data.cardId || null,
              tx.installmentGroupId,
              tx.installmentIndex,
              tx.installmentTotal,
              now,
            ]
          );
        }
      });
      return;
    }

    if (id && dbData?.installmentGroupId) {
      const groupRows = await db.query<Transaction>(
        'SELECT * FROM transactions WHERE installment_group_id = ? AND deleted_at IS NULL ORDER BY installment_index ASC',
        [dbData.installmentGroupId]
      );
      const updatedRows = computeUpdatedInstallmentRows({
        groupRows,
        editedRowId: id,
        scope: editScope ?? 'single',
        patch: {
          amount,
          type: data.type,
          description: data.description || '',
          date: dateToStore,
          tagId: resolvedTagId || null,
          cardId: data.cardId || null,
        },
      });

      if (updatedRows.length > 0) {
        await db.withTransactionAsync(async () => {
          for (const row of updatedRows) {
            await db.exec(
              `UPDATE transactions
               SET user_id = COALESCE(?, user_id), amount = ?, type = ?, date = ?, description = ?,
                   tag_id = ?, card_id = ?, is_recurring = 0,
                   recurring_frequency = NULL, recurring_indefinite = 1, recurring_count = NULL,
                   updated_at = ?, deleted_at = NULL
               WHERE id = ?`,
              [
                currentUserId,
                row.amount,
                row.type,
                row.date instanceof Date ? row.date.toISOString() : row.date,
                row.description || '',
                row.tagId || null,
                row.cardId || null,
                now,
                row.id,
              ]
            );
          }
        });
        return;
      }
    }

    const params = [
      amount,
      data.type,
      dateToStore.toISOString(),
      (data.description || '').trim(),
      resolvedTagId || null,
      data.cardId || null,
      Boolean(data.isRecurring),
      data.isRecurring ? (data.recurringFrequency || 'monthly') : null,
      data.recurringIndefinite ?? true,
      data.isRecurring && data.recurringIndefinite === false ? (data.recurringCount || 2) : null,
      now,
    ];

    if (id) {
      await db.exec(
        `UPDATE transactions
         SET user_id = COALESCE(?, user_id), amount = ?, type = ?, date = ?, description = ?, tag_id = ?, card_id = ?, is_recurring = ?,
             recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?,
             updated_at = ?, deleted_at = NULL
         WHERE id = ?`,
        [currentUserId, ...params, id]
      );
    } else {
      const newId = Crypto.randomUUID();
      await db.exec(
        `INSERT INTO transactions (id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
                                   recurring_frequency, recurring_indefinite, recurring_count,
                                   updated_at, deleted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [newId, currentUserId, ...params]
      );
    }
  };

  const deleteTransaction = async (scope: 'single' | 'all' = 'single'): Promise<string[]> => {
    if (!id) return [];
    const now = nowIso();
    if (scope === 'all' && dbData?.installmentGroupId) {
      const activeRows = await db.query<{ id: string }>(
        'SELECT id FROM transactions WHERE installment_group_id = ? AND deleted_at IS NULL',
        [dbData.installmentGroupId]
      );
      const deletedIds = activeRows.map((row) => row.id);
      if (deletedIds.length > 0) {
        await db.exec(
          'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE installment_group_id = ? AND deleted_at IS NULL',
          [now, now, dbData.installmentGroupId]
        );
      }
      return deletedIds;
    }

    const activeRows = await db.query<{ id: string }>(
      'SELECT id FROM transactions WHERE id = ? AND deleted_at IS NULL',
      [id]
    );
    const deletedIds = activeRows.map((row) => row.id);
    if (deletedIds.length > 0) {
      await db.exec(
        'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        [now, now, id]
      );
    }
    return deletedIds;
  };

  return {
    initialData,
    loading,
    saveTransaction,
    deleteTransaction,
    restoreTransactions,
    duplicateTransaction,
  };
};
