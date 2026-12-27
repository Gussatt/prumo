import type { Tag, Transaction } from '../db/db';
import { findMatchingTagId, type KeywordEntry } from './autoTag';
import { getDateKey } from './dateKey';
import { stripInstallmentSuffix } from './installments';

export interface TagSuggestionCluster {
  keyword: string;
  displayMerchant: string;
  count: number;
  totalAmount: number;
  lastDateKey: string;
  transactionIds: string[];
  sampleDescriptions: string[];
  matchedExistingTagId: string | null;
}

export interface TagSuggestionInput {
  transactions: Transaction[];
  tags: Pick<Tag, 'id'>[];
  tagKeywords: KeywordEntry[];
  minCount?: number;
  limit?: number;
}

export interface RetroactiveTagUndoEntry {
  id: string;
  tagId: string | null;
}

export interface RetroactiveTagUndoSnapshot {
  createdKeywordId: string | null;
  entries: RetroactiveTagUndoEntry[];
}

const DEFAULT_MIN_COUNT = 2;
const DEFAULT_LIMIT = 6;
const MAX_SAMPLE_DESCRIPTIONS = 3;

const DATE_OR_TIME_TOKEN_RE =
  /\b(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}[/-]\d{4}|\d{1,2}:\d{2}(?::\d{2})?)\b/g;

const LEADING_NOISE_RE =
  /^(?:(?:mp|pg|pag)\s*\*|(?:pix|compra|pagto|deb)(?:\s+|$|(?=[*:\-–—]))|[*\-–—:/.]+\s*)+/;

const STOP_WORDS = new Set([
  'para',
  'pelo',
  'pela',
  'pelos',
  'pelas',
  'com',
  'sem',
  'dos',
  'das',
  'nos',
  'nas',
  'uma',
  'uns',
  'umas',
  'the',
  'and',
  'for',
  'from',
  'with',
  'cartao',
  'credito',
  'debito',
  'transf',
  'transferencia',
  'enviado',
  'enviada',
  'recebido',
  'recebida',
  'pagamento',
]);

function isRawDbTransaction(tx: Transaction): boolean {
  return (
    !tx.deletedAt &&
    typeof tx.id === 'string' &&
    tx.id.length > 0 &&
    !tx.id.startsWith('virtual-') &&
    !tx.id.includes('__occ_')
  );
}

function isUntaggedTransaction(tx: Transaction, validTagIds: ReadonlySet<string>): boolean {
  return !tx.tagId || !validTagIds.has(tx.tagId);
}

function formatDisplayMerchant(keyword: string): string {
  if (!keyword) return '';
  return keyword.charAt(0).toUpperCase() + keyword.slice(1);
}

/**
 * Extract a stable lowercase merchant keyword (>= 3 chars) from a raw transaction
 * description by stripping installment suffixes, dates/times, leading bank/Pix
 * noise prefixes, diacritics, punctuation, and standalone numbers.
 * Returns `''` when no stable keyword can be extracted.
 */
export function extractMerchantKeyword(description: string): string {
  if (typeof description !== 'string') return '';
  const withoutInstallments = stripInstallmentSuffix(description);
  let normalized = withoutInstallments
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

  if (!normalized) return '';

  normalized = normalized.replace(DATE_OR_TIME_TOKEN_RE, ' ').trim();
  normalized = normalized.replace(LEADING_NOISE_RE, '').trim();
  normalized = normalized
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!normalized) return '';

  const tokens = normalized
    .split(' ')
    .filter((tok) => tok.length >= 3 && !/^\d+$/.test(tok));

  if (tokens.length === 0) return '';

  const meaningful = tokens.find((tok) => !STOP_WORDS.has(tok));
  return meaningful ?? tokens[0];
}

/**
 * Cluster untagged raw DB transactions by extracted merchant keyword, surfacing
 * clusters that already match an existing keyword rule (`matchedExistingTagId`)
 * as well as unmapped recurring merchants ready for rule creation.
 */
export function computeTagSuggestions(input: TagSuggestionInput): TagSuggestionCluster[] {
  const { transactions, tags, tagKeywords, minCount = DEFAULT_MIN_COUNT, limit = DEFAULT_LIMIT } =
    input;

  const safeMinCount =
    typeof minCount === 'number' && Number.isFinite(minCount)
      ? Math.max(1, Math.floor(minCount))
      : DEFAULT_MIN_COUNT;
  const safeLimit =
    typeof limit === 'number' && Number.isFinite(limit)
      ? Math.max(0, Math.floor(limit))
      : DEFAULT_LIMIT;

  if (safeLimit === 0 || !transactions || transactions.length === 0) {
    return [];
  }

  const validTagIds = new Set((tags ?? []).map((tg) => tg.id));
  const validKeywords = (tagKeywords ?? []).filter((kw) => validTagIds.has(kw.tagId));

  interface ClusterAccumulator {
    keyword: string;
    count: number;
    totalCents: number;
    lastDateKey: string;
    transactionIds: string[];
    rawDescriptions: string[];
    sampleDescriptions: string[];
    sampleSet: Set<string>;
  }

  const buckets = new Map<string, ClusterAccumulator>();

  for (const tx of transactions) {
    if (!isRawDbTransaction(tx)) continue;
    if (!isUntaggedTransaction(tx, validTagIds)) continue;

    const rawDesc = typeof tx.description === 'string' ? tx.description.trim() : '';
    const keyword = extractMerchantKeyword(rawDesc);
    if (!keyword) continue;

    const numAmount = Number(tx.amount);
    const cents = Number.isFinite(numAmount) ? Math.round(Math.abs(numAmount) * 100) : 0;
    const dateKey = getDateKey(tx.date);

    let bucket = buckets.get(keyword);
    if (!bucket) {
      bucket = {
        keyword,
        count: 0,
        totalCents: 0,
        lastDateKey: dateKey,
        transactionIds: [],
        rawDescriptions: [],
        sampleDescriptions: [],
        sampleSet: new Set<string>(),
      };
      buckets.set(keyword, bucket);
    }

    bucket.count += 1;
    bucket.totalCents += cents;
    if (dateKey && (!bucket.lastDateKey || dateKey > bucket.lastDateKey)) {
      bucket.lastDateKey = dateKey;
    }
    bucket.transactionIds.push(tx.id);
    bucket.rawDescriptions.push(rawDesc);
    if (
      rawDesc &&
      !bucket.sampleSet.has(rawDesc) &&
      bucket.sampleDescriptions.length < MAX_SAMPLE_DESCRIPTIONS
    ) {
      bucket.sampleSet.add(rawDesc);
      bucket.sampleDescriptions.push(rawDesc);
    }
  }

  const clusters: TagSuggestionCluster[] = [];

  for (const bucket of buckets.values()) {
    if (bucket.count < safeMinCount) continue;

    let matchedExistingTagId: string | null = findMatchingTagId(bucket.keyword, validKeywords);
    if (!matchedExistingTagId) {
      const votes = new Map<string, number>();
      for (const rawDesc of bucket.rawDescriptions) {
        const match = findMatchingTagId(rawDesc, validKeywords);
        if (match && validTagIds.has(match)) {
          votes.set(match, (votes.get(match) ?? 0) + 1);
        }
      }
      let bestVotes = 0;
      for (const [tagId, count] of votes.entries()) {
        if (count > bestVotes) {
          bestVotes = count;
          matchedExistingTagId = tagId;
        }
      }
    }

    clusters.push({
      keyword: bucket.keyword,
      displayMerchant: formatDisplayMerchant(bucket.keyword),
      count: bucket.count,
      totalAmount: bucket.totalCents / 100,
      lastDateKey: bucket.lastDateKey,
      transactionIds: bucket.transactionIds,
      sampleDescriptions: bucket.sampleDescriptions,
      matchedExistingTagId,
    });
  }

  clusters.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (b.totalAmount !== a.totalAmount) return b.totalAmount - a.totalAmount;
    if (b.lastDateKey !== a.lastDateKey) return b.lastDateKey.localeCompare(a.lastDateKey);
    return a.displayMerchant.localeCompare(b.displayMerchant);
  });

  return clusters.slice(0, safeLimit);
}

/**
 * Capture an undo snapshot before applying a retroactive tag batch so Undo can
 * soft-delete a newly created keyword rule (if any) and restore each transaction's
 * previous `tagId` (`null` when previously untagged).
 */
export function buildRetroactiveTagUndoSnapshot(
  transactions: Transaction[],
  targetIds: readonly string[],
  createdKeywordId: string | null,
): RetroactiveTagUndoSnapshot {
  const rawById = new Map<string, Transaction>();
  for (const tx of transactions ?? []) {
    if (isRawDbTransaction(tx)) {
      rawById.set(tx.id, tx);
    }
  }

  const seenIds = new Set<string>();
  const entries: RetroactiveTagUndoEntry[] = [];

  for (const id of targetIds ?? []) {
    if (typeof id !== 'string' || !id || seenIds.has(id)) continue;
    seenIds.add(id);
    const existing = rawById.get(id);
    entries.push({
      id,
      tagId: existing?.tagId ? existing.tagId : null,
    });
  }

  return {
    createdKeywordId: createdKeywordId || null,
    entries,
  };
}

/**
 * Count how many untagged raw DB transactions match a given keyword under
 * the same normalization rules as `findMatchingTagId`.
 */
export function countMatchingUntagged(
  transactions: Transaction[],
  validTagIds: ReadonlySet<string>,
  keyword: string,
): number {
  const trimmedKeyword = typeof keyword === 'string' ? keyword.trim() : '';
  if (!trimmedKeyword || !transactions || transactions.length === 0) {
    return 0;
  }

  const probe: KeywordEntry[] = [{ tagId: '__probe__', keyword: trimmedKeyword }];
  let count = 0;

  for (const tx of transactions) {
    if (!isRawDbTransaction(tx)) continue;
    if (!isUntaggedTransaction(tx, validTagIds)) continue;
    if (findMatchingTagId(tx.description || '', probe) !== null) {
      count += 1;
    }
  }

  return count;
}
