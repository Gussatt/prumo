import type { CreditCard, Tag, Transaction } from '../db/db';
import { getDateKey } from './dateKey';
import {
  normalizeSearchText,
  parseSearchFilters,
  type AmountFilter,
} from './searchFilterParser';

export { normalizeSearchText };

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

function buildAmountSearchTokens(amount: number): string {
  const numeric = Number(amount);
  const abs = Number.isFinite(numeric) ? Math.abs(numeric) : 0;
  const raw = String(abs);
  const fixedDot = abs.toFixed(2);
  const fixedComma = fixedDot.replace('.', ',');
  const intPart = String(Math.trunc(abs));
  return `${raw} ${fixedDot} ${fixedComma} ${intPart}`;
}

function matchesAmountFilter(amountCents: number, filter: AmountFilter): boolean {
  switch (filter.op) {
    case '>':
      return amountCents > filter.cents;
    case '>=':
      return amountCents >= filter.cents;
    case '<':
      return amountCents < filter.cents;
    case '<=':
      return amountCents <= filter.cents;
    case '=':
      return amountCents === filter.cents;
  }
}

export function searchTransactions(params: {
  query: string;
  transactions: Transaction[];
  tags: Tag[];
  creditCards: CreditCard[];
  limit?: number;
}): TransactionSearchHit[] {
  const { query, transactions, tags, creditCards, limit = 25 } = params;
  if (!query.trim() || limit <= 0) {
    return [];
  }

  const parsed = parseSearchFilters(query);
  if (parsed.hasInvalidFilter) {
    return [];
  }

  if (
    !parsed.hasFilters &&
    parsed.freeTextTokens.length === 0 &&
    parsed.quotedPhrases.length === 0
  ) {
    return [];
  }

  const tagMap = new Map<string, Tag>();
  for (const tag of tags) {
    if (tag.deletedAt) continue;
    tagMap.set(tag.id, tag);
  }

  const cardMap = new Map<string, CreditCard>();
  for (const card of creditCards) {
    if (card.deletedAt) continue;
    cardMap.set(card.id, card);
  }

  const needTextMatch = parsed.freeTextTokens.length > 0 || parsed.quotedPhrases.length > 0;
  const matched: { hit: TransactionSearchHit; dateKey: string }[] = [];

  for (const tx of transactions) {
    if (!tx.id || tx.id.startsWith('virtual-')) continue;

    if (parsed.untagged && tx.tagId && tagMap.has(tx.tagId)) {
      continue;
    }

    if (
      parsed.typeFilters.length > 0 &&
      !parsed.typeFilters.every((expectedType) => tx.type === expectedType)
    ) {
      continue;
    }

    const dateKey = getDateKey(tx.date);
    if (
      parsed.monthFilters.length > 0 &&
      !parsed.monthFilters.every((month) => dateKey.slice(0, 7) === month)
    ) {
      continue;
    }

    if (parsed.amountFilters.length > 0) {
      const numericAmount = Number(tx.amount);
      const amountCents = Number.isFinite(numericAmount)
        ? Math.round(Math.abs(numericAmount) * 100)
        : 0;
      if (!parsed.amountFilters.every((filter) => matchesAmountFilter(amountCents, filter))) {
        continue;
      }
    }

    const tag = tx.tagId ? tagMap.get(tx.tagId) : undefined;
    const tagName = tag?.name ?? '';
    const normalizedTagName = normalizeSearchText(tagName);

    if (
      parsed.tagFilters.length > 0 &&
      !parsed.tagFilters.every((tagFilter) => normalizedTagName.includes(tagFilter))
    ) {
      continue;
    }

    const card = tx.cardId ? cardMap.get(tx.cardId) : undefined;
    const tagColor = tag?.color ?? null;
    const cardName = card?.name ?? '';

    if (needTextMatch) {
      const haystack = [
        normalizeSearchText(tx.description ?? ''),
        normalizedTagName,
        normalizeSearchText(cardName),
        TYPE_KEYWORDS[tx.type] ?? '',
        buildAmountSearchTokens(tx.amount),
      ].join(' ');

      let allMatch = true;
      for (const phrase of parsed.quotedPhrases) {
        if (!haystack.includes(phrase)) {
          allMatch = false;
          break;
        }
      }
      if (allMatch) {
        for (const token of parsed.freeTextTokens) {
          if (!haystack.includes(token)) {
            allMatch = false;
            break;
          }
        }
      }
      if (!allMatch) {
        continue;
      }
    }

    matched.push({
      hit: {
        transaction: tx,
        tagName,
        tagColor,
        cardName,
      },
      dateKey,
    });
  }

  matched.sort((a, b) => {
    const dateCmp = b.dateKey.localeCompare(a.dateKey);
    if (dateCmp !== 0) return dateCmp;
    return b.hit.transaction.id.localeCompare(a.hit.transaction.id);
  });

  return matched.slice(0, limit).map((item) => item.hit);
}
