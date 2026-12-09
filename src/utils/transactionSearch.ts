import type { CreditCard, Tag, Transaction } from '../db/db';
import { getDateKey } from './dateKey';

export interface TransactionSearchHit {
  transaction: Transaction;
  tagName: string;
  tagColor: string | null;
  cardName: string;
}

const TYPE_KEYWORDS: Record<Transaction['type'], string> = {
  income: 'entrada entradas income receita',
  expense: 'saida saidas expense expenses despesa',
  daily: 'diario daily',
  savings: 'economia economias savings investment investimento',
  credit: 'cartao cartoes credit card credito',
};

export function normalizeSearchText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function buildAmountSearchTokens(amount: number): string {
  const numeric = Number(amount);
  const abs = Number.isFinite(numeric) ? Math.abs(numeric) : 0;
  const raw = String(abs);
  const fixedDot = abs.toFixed(2);
  const fixedComma = fixedDot.replace('.', ',');
  const intPart = String(Math.trunc(abs));
  return `${raw} ${fixedDot} ${fixedComma} ${intPart}`;
}

export function searchTransactions(params: {
  query: string;
  transactions: Transaction[];
  tags: Tag[];
  creditCards: CreditCard[];
  limit?: number;
}): TransactionSearchHit[] {
  const { query, transactions, tags, creditCards, limit = 25 } = params;
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery || limit <= 0) {
    return [];
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return [];
  }

  const tagMap = new Map<string, Tag>();
  for (const tag of tags) {
    tagMap.set(tag.id, tag);
  }

  const cardMap = new Map<string, CreditCard>();
  for (const card of creditCards) {
    cardMap.set(card.id, card);
  }

  const matched: { hit: TransactionSearchHit; dateKey: string }[] = [];

  for (const tx of transactions) {
    if (!tx.id || tx.id.startsWith('virtual-')) continue;

    const tag = tx.tagId ? tagMap.get(tx.tagId) : undefined;
    const card = tx.cardId ? cardMap.get(tx.cardId) : undefined;
    const tagName = tag?.name ?? '';
    const tagColor = tag?.color ?? null;
    const cardName = card?.name ?? '';

    const haystack = [
      normalizeSearchText(tx.description ?? ''),
      normalizeSearchText(tagName),
      normalizeSearchText(cardName),
      TYPE_KEYWORDS[tx.type] ?? '',
      buildAmountSearchTokens(tx.amount),
    ].join(' ');

    let allMatch = true;
    for (const token of tokens) {
      if (!haystack.includes(token)) {
        allMatch = false;
        break;
      }
    }

    if (allMatch) {
      matched.push({
        hit: {
          transaction: tx,
          tagName,
          tagColor,
          cardName,
        },
        dateKey: getDateKey(tx.date),
      });
    }
  }

  matched.sort((a, b) => {
    const dateCmp = b.dateKey.localeCompare(a.dateKey);
    if (dateCmp !== 0) return dateCmp;
    return b.hit.transaction.id.localeCompare(a.hit.transaction.id);
  });

  return matched.slice(0, limit).map((item) => item.hit);
}
