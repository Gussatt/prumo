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
  tags: (Pick<Tag, 'id'> & { deletedAt?: string | null })[];
  tagKeywords: (KeywordEntry & { deletedAt?: string | null })[];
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
// Matches bankImport.ts MAX_AMOUNT_ABS so multiplying by 100 stays well inside MAX_SAFE_INTEGER.
const MAX_SAFE_TX_AMOUNT = 9_999_999_999.99;

const DATE_OR_TIME_TOKEN_RE =
  /\b(?:\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:[t ]\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?z?)?|\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2}[/-]\d{4}|\d{1,2}:\d{2}(?::\d{2})?)\b/g;

const LEADING_NOISE_RE =
  /^(?:(?:mp|pg|pag)\s*\*|(?:pix|ted|doc|tef|pgto|pagto|compra|deb|debito|credito|cartao|transf|transferencia)(?:\s+|$|(?=[*:\-–—_/.]))|[*\-–—:_/.]+\s*)+/;

const INSTALLMENT_MULTIPLIER_RE = /^\d{1,2}x$/;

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
  'pix',
  'ted',
  'doc',
  'tef',
  'deb',
  'pgto',
  'pagto',
  'compra',
  'boleto',
  'parc',
  'parcela',
  'parcelas',
  'cartao',
  'credito',
  'debito',
  'transf',
  'transferencia',
  'enviado',
  'enviada',
  'recebido',
  'recebida',
  'efetuado',
  'efetuada',
  'automatico',
  'automatica',
  'pagamento',
]);

/**
 * Normalize a keyword or description fragment for diacritic- and case-insensitive
 * rule deduplication and comparison.
 */
export function normalizeKeyword(value: string): string {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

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
 * noise prefixes, diacritics, punctuation, standalone numbers, and generic
 * banking stop-words. Returns `''` when no stable merchant keyword can be extracted.
 */
export function extractMerchantKeyword(description: string): string {
  if (typeof description !== 'string') return '';
  const withoutInstallments = stripInstallmentSuffix(description);
  let normalized = normalizeKeyword(withoutInstallments);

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
    .filter(
      (tok) => tok.length >= 3 && !/^\d+$/.test(tok) && !INSTALLMENT_MULTIPLIER_RE.test(tok),
    );

  if (tokens.length === 0) return '';

  return tokens.find((tok) => !STOP_WORDS.has(tok)) ?? '';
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

  const validTagIds = new Set(
    (tags ?? [])
      .filter((tg) => tg && !tg.deletedAt && typeof tg.id === 'string' && tg.id.length > 0)
      .map((tg) => tg.id),
  );
  const validKeywords = (tagKeywords ?? []).filter(
    (kw) => kw && !kw.deletedAt && typeof kw.tagId === 'string' && validTagIds.has(kw.tagId),
  );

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
    const cents =
      Number.isFinite(numAmount) && Math.abs(numAmount) <= MAX_SAFE_TX_AMOUNT
        ? Math.round(Math.abs(numAmount) * 100)
        : 0;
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
    const nextTotalCents = bucket.totalCents + cents;
    bucket.totalCents = Number.isSafeInteger(nextTotalCents)
      ? nextTotalCents
      : Number.MAX_SAFE_INTEGER;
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
    if (!matchedExistingTagId && bucket.rawDescriptions.length > 0) {
      // Only infer from raw descriptions when every row unanimously matches the same
      // active tag, preventing cross-merchant false positives (e.g. two different
      // "Supermercado ..." merchants where only one has a specific rule).
      let unanimousTagId: string | null = null;
      let unanimous = true;
      for (const rawDesc of bucket.rawDescriptions) {
        const match = findMatchingTagId(rawDesc, validKeywords);
        if (!match || !validTagIds.has(match)) {
          unanimous = false;
          break;
        }
        if (unanimousTagId === null) {
          unanimousTagId = match;
        } else if (unanimousTagId !== match) {
          unanimous = false;
          break;
        }
      }
      if (unanimous && unanimousTagId) {
        matchedExistingTagId = unanimousTagId;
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
    if (b.lastDateKey !== a.lastDateKey) return b.lastDateKey > a.lastDateKey ? 1 : -1;
    if (a.keyword !== b.keyword) return a.keyword < b.keyword ? -1 : 1;
    return 0;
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
    const prevTagId = existing?.tagId && existing.tagId.trim() ? existing.tagId : null;
    entries.push({
      id,
      tagId: prevTagId,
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
