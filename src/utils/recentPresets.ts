import type { Transaction } from '../db/db';
import { getDateKey } from './dateKey';
import { stripInstallmentSuffix } from './installments';

export interface TransactionPreset {
  key: string;
  description: string;
  amount: number;
  type: Transaction['type'];
  tagId: string;
  cardId: string | null;
  count: number;
  lastDate: string;
}

function normalizePresetText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function computeRecentPresets(params: {
  transactions: Transaction[];
  validTagIds: ReadonlySet<string>;
  validCardIds: ReadonlySet<string>;
  limit?: number;
}): TransactionPreset[] {
  const { transactions, validTagIds, validCardIds, limit = 5 } = params;
  if (!transactions || transactions.length === 0 || limit <= 0) {
    return [];
  }

  const buckets = new Map<string, TransactionPreset>();

  for (const tx of transactions) {
    if (!tx || typeof tx.id !== 'string' || tx.id.startsWith('virtual-') || tx.deletedAt) {
      continue;
    }

    const cleanDescription = stripInstallmentSuffix(tx.description || '').trim();
    if (!cleanDescription) {
      continue;
    }

    const normalized = normalizePresetText(cleanDescription);
    if (!normalized) {
      continue;
    }

    const key = `${normalized}::${tx.type}`;
    const dateKey = getDateKey(tx.date);
    const amount = Number(tx.amount) || 0;
    const tagId = tx.tagId && validTagIds.has(tx.tagId) ? tx.tagId : '';
    const cardId = tx.cardId && validCardIds.has(tx.cardId) ? tx.cardId : null;

    const existing = buckets.get(key);
    if (!existing) {
      buckets.set(key, {
        key,
        description: cleanDescription,
        amount,
        type: tx.type,
        tagId,
        cardId,
        count: 1,
        lastDate: dateKey,
      });
    } else {
      existing.count += 1;
      if (dateKey > existing.lastDate) {
        existing.description = cleanDescription;
        existing.amount = amount;
        existing.tagId = tagId;
        existing.cardId = cardId;
        existing.lastDate = dateKey;
      }
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (b.lastDate !== a.lastDate) return b.lastDate.localeCompare(a.lastDate);
      return a.description.localeCompare(b.description);
    })
    .slice(0, limit);
}
