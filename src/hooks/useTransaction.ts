import { useState, useEffect, useMemo } from 'react';
import * as Crypto from 'expo-crypto';
import { db, nowIso } from '../db/db';
import type { Transaction } from '../db/db';
import { supabase } from '../lib/supabase';
import { findMatchingTagId } from '../utils/autoTag';
import { parseDateKey, toLocalNoonDate } from '../utils/dateKey';
import {
  generateInstallmentTransactions,
  type InstallmentAmountMode,
} from '../utils/installments';

export interface InstallmentSubmission {
  count: number;
  mode: InstallmentAmountMode;
}

interface UseTransactionReturn {
  initialData: Partial<Transaction> | undefined;
  loading: boolean;
  saveTransaction: (
    data: Partial<Transaction>,
    installments?: InstallmentSubmission
  ) => Promise<void>;
  deleteTransaction: (scope?: 'single' | 'all') => Promise<void>;
}

export const useTransaction = (
  id?: string,
  typeParam?: string | null,
  dateParam?: string | null
): UseTransactionReturn => {
  const [dbData, setDbData] = useState<Partial<Transaction> | undefined>(undefined);
  const [dbLoading, setDbLoading] = useState(!!id);

  useEffect(() => {
    let cancelled = false;
    if (id) {
      setDbLoading(true);
      db.query<Transaction>('SELECT * FROM transactions WHERE id = ? AND deleted_at IS NULL', [id])
        .then((rows) => {
          if (cancelled) return;
          if (rows.length > 0) {
            setDbData({
              ...rows[0],
              date: toLocalNoonDate(rows[0].date),
            });
          } else {
            setDbData(undefined);
          }
          setDbLoading(false);
        })
        .catch(() => {
          if (!cancelled) setDbLoading(false);
        });
    } else {
      setDbData(undefined);
      setDbLoading(false);
    }
    return () => {
      cancelled = true;
    };
  }, [id]);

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
    installments?: InstallmentSubmission
  ) => {
    if (!data.type) return;

    let resolvedTagId = data.tagId || '';
    if (!resolvedTagId) {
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
    let currentUserId: string | null = null;
    if (supabase) {
      const { data: sessionData } = await supabase.auth.getSession().catch(() => ({ data: { session: null } }));
      currentUserId = sessionData.session?.user?.id ?? null;
    }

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

  const deleteTransaction = async (scope: 'single' | 'all' = 'single') => {
    if (!id) return;
    const now = nowIso();
    if (scope === 'all' && dbData?.installmentGroupId) {
      await db.exec(
        'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE installment_group_id = ?',
        [now, now, dbData.installmentGroupId]
      );
      return;
    }
    await db.exec(
      'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ?',
      [now, now, id]
    );
  };

  return { initialData, loading: id ? dbLoading : false, saveTransaction, deleteTransaction };
};
