import { differenceInCalendarDays } from 'date-fns';
import type { Transaction } from '../db/db';
import { getDateKey, parseDateKey } from './dateKey';

export const IGNORED_DUPLICATES_CONFIG_KEY = 'ignored_duplicates_v1';

const FORBIDDEN_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface DuplicateDetectionOptions {
  /** Maximum difference in integer cents to consider amounts matching. Default: 1 (R$0.01). */
  amountToleranceCents?: number;
  /** Maximum difference in calendar days to consider dates matching. Default: 1 (±1 day). */
  maxDayDiff?: number;
  /** Unordered transaction pair keys (from `makeDuplicatePairKey`) to exclude from clustering together. */
  ignoredPairKeys?: Iterable<string>;
}

export interface DuplicateCluster {
  id: string;
  keep: Transaction;
  duplicates: Transaction[];
  type: Transaction['type'];
  amount: number;
  dateKey: string;
  totalWastedAmount: number;
}

export interface DuplicateDetectionResult {
  clusters: DuplicateCluster[];
  duplicateCount: number;
  potentialSavings: number;
}

interface CandidateEntry {
  tx: Transaction;
  cents: number;
  dateKey: string;
  parsedDate: Date;
  normalizedDesc: string;
  tokens: Set<string>;
  trimmedDescLength: number;
}

interface WorkingCluster {
  anchor: CandidateEntry;
  members: CandidateEntry[];
}

export function makeDuplicatePairKey(idA: string, idB: string): string {
  const encA = encodeURIComponent(idA);
  const encB = encodeURIComponent(idB);
  return encA <= encB ? `${encA}::${encB}` : `${encB}::${encA}`;
}

function canonicalizeDuplicatePairKey(rawKey: unknown): string | null {
  if (typeof rawKey !== 'string') return null;
  const trimmed = rawKey.trim();
  if (!trimmed || FORBIDDEN_CONFIG_KEYS.has(trimmed)) return null;
  const parts = trimmed.split('::');
  if (parts.length !== 2) return null;
  const [rawA, rawB] = parts;
  if (!rawA || !rawB) return null;
  if (FORBIDDEN_CONFIG_KEYS.has(rawA) || FORBIDDEN_CONFIG_KEYS.has(rawB)) return null;

  let decA: string;
  let decB: string;
  try {
    decA = decodeURIComponent(rawA);
    decB = decodeURIComponent(rawB);
  } catch {
    return null;
  }

  if (!decA.trim() || !decB.trim()) return null;
  if (decA === decB) return null;
  if (FORBIDDEN_CONFIG_KEYS.has(decA) || FORBIDDEN_CONFIG_KEYS.has(decB)) return null;

  return makeDuplicatePairKey(decA, decB);
}

export function getClusterPairKeys(
  cluster: Pick<DuplicateCluster, 'keep' | 'duplicates'>,
): string[] {
  const ids = Array.from(
    new Set([cluster.keep.id, ...cluster.duplicates.map((dup) => dup.id)].filter(Boolean)),
  );
  const keys = new Set<string>();
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      keys.add(makeDuplicatePairKey(ids[i], ids[j]));
    }
  }
  return Array.from(keys).sort();
}

export function getClusterMemberKey(
  cluster: Pick<DuplicateCluster, 'keep' | 'duplicates'>,
): string {
  const encodedIds = Array.from(
    new Set([cluster.keep.id, ...cluster.duplicates.map((dup) => dup.id)].filter(Boolean)),
  )
    .map((id) => encodeURIComponent(id))
    .sort();
  return encodedIds.join('::');
}

export function parseIgnoredDuplicatesConfig(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = new Set<string>();
    for (const item of parsed) {
      const canonical = canonicalizeDuplicatePairKey(item);
      if (canonical) {
        valid.add(canonical);
      }
    }
    return Array.from(valid).sort();
  } catch {
    return [];
  }
}

export function serializeIgnoredDuplicatesConfig(keys: Iterable<string>): string {
  if (!keys || typeof keys[Symbol.iterator] !== 'function') return '[]';
  const valid = new Set<string>();
  for (const key of keys) {
    const canonical = canonicalizeDuplicatePairKey(key);
    if (canonical) {
      valid.add(canonical);
    }
  }
  return JSON.stringify(Array.from(valid).sort());
}

export function normalizeDuplicateDescription(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeNormalized(normalized: string): Set<string> {
  if (!normalized) return new Set();
  return new Set(normalized.split(' ').filter(Boolean));
}

function containsWholePhrase(haystack: string, needle: string): boolean {
  if (!needle || needle.length > haystack.length) return false;
  return ` ${haystack} `.includes(` ${needle} `);
}

function areDescriptionsSimilar(
  descA: string,
  tokensA: Set<string>,
  descB: string,
  tokensB: Set<string>,
): boolean {
  if (!descA || !descB) return false;
  if (descA === descB) return true;

  const shorterLen = Math.min(descA.length, descB.length);
  if (
    shorterLen >= 5 &&
    (containsWholePhrase(descA, descB) || containsWholePhrase(descB, descA))
  ) {
    return true;
  }

  if (tokensA.size === 0 || tokensB.size === 0) return false;
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection += 1;
    }
  }
  const union = tokensA.size + tokensB.size - intersection;
  if (union === 0) return false;

  // Token Jaccard >= 0.6 (3/5) using exact integer multiplication
  return intersection * 5 >= union * 3;
}

function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareCandidateOrder(a: CandidateEntry, b: CandidateEntry): number {
  const typeCmp = compareStrings(a.tx.type, b.tx.type);
  if (typeCmp !== 0) return typeCmp;

  if (a.cents !== b.cents) return a.cents - b.cents;

  const dateCmp = compareStrings(a.dateKey, b.dateKey);
  if (dateCmp !== 0) return dateCmp;

  return compareStrings(a.tx.id, b.tx.id);
}

/**
 * Prefer richest metadata for the `keep` transaction:
 * 1. Has non-empty tagId
 * 2. Has non-empty cardId
 * 3. Longest trimmed description
 * 4. Earliest dateKey
 * 5. Deterministic lexicographically smallest id
 */
function compareKeepPriority(a: CandidateEntry, b: CandidateEntry): number {
  const aHasTag = Boolean(a.tx.tagId && a.tx.tagId.trim());
  const bHasTag = Boolean(b.tx.tagId && b.tx.tagId.trim());
  if (aHasTag !== bHasTag) return aHasTag ? -1 : 1;

  const aHasCard = Boolean(a.tx.cardId && a.tx.cardId.trim());
  const bHasCard = Boolean(b.tx.cardId && b.tx.cardId.trim());
  if (aHasCard !== bHasCard) return aHasCard ? -1 : 1;

  if (a.trimmedDescLength !== b.trimmedDescLength) {
    return b.trimmedDescLength - a.trimmedDescLength;
  }

  const dateCmp = compareStrings(a.dateKey, b.dateKey);
  if (dateCmp !== 0) return dateCmp;

  return compareStrings(a.tx.id, b.tx.id);
}

function isExcludedTransaction(tx: Transaction): boolean {
  if (!tx || !tx.id) return true;
  if (tx.deletedAt) return true;
  if (tx.id.startsWith('virtual-')) return true;
  if (tx.id.includes('__occ_')) return true;
  if ((tx as { isOccurrence?: boolean }).isOccurrence) return true;
  if (tx.isRecurring) return true;
  if (tx.installmentGroupId) return true;
  return false;
}

export function detectDuplicateTransactions(
  transactions: Transaction[],
  options?: DuplicateDetectionOptions,
): DuplicateDetectionResult {
  const rawTol = options?.amountToleranceCents ?? 1;
  const amountToleranceCents = Number.isFinite(rawTol) ? Math.max(0, Math.round(rawTol)) : 1;

  const rawMaxDayDiff = options?.maxDayDiff ?? 1;
  const maxDayDiff = Number.isFinite(rawMaxDayDiff) ? Math.max(0, Math.floor(rawMaxDayDiff)) : 1;

  const ignoredSet = new Set<string>();
  if (options?.ignoredPairKeys && typeof options.ignoredPairKeys[Symbol.iterator] === 'function') {
    for (const rawKey of options.ignoredPairKeys) {
      const canonical = canonicalizeDuplicatePairKey(rawKey);
      if (canonical) {
        ignoredSet.add(canonical);
      }
    }
  }

  const candidates: CandidateEntry[] = [];

  for (const tx of transactions) {
    if (isExcludedTransaction(tx)) continue;

    const amount = Number(tx.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const cents = Math.round(amount * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) continue;

    const dateKey = tx.date ? getDateKey(tx.date) : '';
    if (!dateKey) continue;
    const parsedDate = parseDateKey(dateKey);
    if (Number.isNaN(parsedDate.getTime())) continue;

    const trimmedDesc = typeof tx.description === 'string' ? tx.description.trim() : '';
    const normalizedDesc = normalizeDuplicateDescription(trimmedDesc);
    if (!normalizedDesc) continue;

    candidates.push({
      tx,
      cents,
      dateKey,
      parsedDate,
      normalizedDesc,
      tokens: tokenizeNormalized(normalizedDesc),
      trimmedDescLength: trimmedDesc.length,
    });
  }

  if (candidates.length < 2) {
    return {
      clusters: [],
      duplicateCount: 0,
      potentialSavings: 0,
    };
  }

  candidates.sort(compareCandidateOrder);

  const completedClusters: WorkingCluster[] = [];
  let activeClusters: WorkingCluster[] = [];
  let currentType: Transaction['type'] | null = null;

  for (const candidate of candidates) {
    if (candidate.tx.type !== currentType) {
      for (const cluster of activeClusters) {
        if (cluster.members.length > 1) {
          completedClusters.push(cluster);
        }
      }
      activeClusters = [];
      currentType = candidate.tx.type;
    }

    const stillActive: WorkingCluster[] = [];
    let matchedCluster: WorkingCluster | null = null;

    for (const cluster of activeClusters) {
      // Candidates are sorted by cents ascending within the same type.
      if (candidate.cents - cluster.anchor.cents > amountToleranceCents) {
        if (cluster.members.length > 1) {
          completedClusters.push(cluster);
        }
        continue;
      }

      stillActive.push(cluster);

      if (matchedCluster !== null) continue;

      const dayDiff = Math.abs(
        differenceInCalendarDays(candidate.parsedDate, cluster.anchor.parsedDate),
      );
      if (dayDiff > maxDayDiff) continue;

      if (
        areDescriptionsSimilar(
          candidate.normalizedDesc,
          candidate.tokens,
          cluster.anchor.normalizedDesc,
          cluster.anchor.tokens,
        )
      ) {
        if (ignoredSet.size > 0) {
          let hasIgnoredPair = false;
          for (const member of cluster.members) {
            if (ignoredSet.has(makeDuplicatePairKey(candidate.tx.id, member.tx.id))) {
              hasIgnoredPair = true;
              break;
            }
          }
          if (hasIgnoredPair) continue;
        }
        matchedCluster = cluster;
      }
    }

    activeClusters = stillActive;

    if (matchedCluster) {
      matchedCluster.members.push(candidate);
    } else {
      activeClusters.push({
        anchor: candidate,
        members: [candidate],
      });
    }
  }

  for (const cluster of activeClusters) {
    if (cluster.members.length > 1) {
      completedClusters.push(cluster);
    }
  }

  const clusters: DuplicateCluster[] = [];
  let duplicateCount = 0;
  let totalWastedCents = 0;

  for (const working of completedClusters) {
    const ordered = [...working.members].sort(compareKeepPriority);
    const keepEntry = ordered[0];
    const duplicateEntries = ordered
      .slice(1)
      .sort((a, b) => {
        const dateCmp = compareStrings(a.dateKey, b.dateKey);
        if (dateCmp !== 0) return dateCmp;
        return compareStrings(a.tx.id, b.tx.id);
      });

    let clusterWastedCents = 0;
    for (const dup of duplicateEntries) {
      clusterWastedCents += dup.cents;
    }

    duplicateCount += duplicateEntries.length;
    totalWastedCents += clusterWastedCents;

    clusters.push({
      id: `dupe-${keepEntry.tx.id}`,
      keep: keepEntry.tx,
      duplicates: duplicateEntries.map((entry) => entry.tx),
      type: keepEntry.tx.type,
      amount: keepEntry.tx.amount,
      dateKey: keepEntry.dateKey,
      totalWastedAmount: clusterWastedCents / 100,
    });
  }

  clusters.sort((a, b) => {
    const dateCmp = compareStrings(b.dateKey, a.dateKey);
    if (dateCmp !== 0) return dateCmp;
    if (b.totalWastedAmount !== a.totalWastedAmount) {
      return b.totalWastedAmount - a.totalWastedAmount;
    }
    return compareStrings(a.id, b.id);
  });

  return {
    clusters,
    duplicateCount,
    potentialSavings: totalWastedCents / 100,
  };
}
