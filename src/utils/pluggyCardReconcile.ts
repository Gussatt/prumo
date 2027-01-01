import type { CreditCard } from '../db/db';
import type { CreditCardStatementBreakdown } from './creditCardCycle';
import {
  extractPluggyTransactionDateYmd,
  type PluggyAccountSummary,
  type PluggyItemSummary,
} from './pluggyPassport';

export const PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY = 'pluggy_accounts_snapshot_v1';

export interface PluggyAccountsSnapshotItemV1 {
  id: string;
  nickname?: string | null;
  inferredBankName: string;
  connectorName?: string | null;
  status: string;
  executionStatus?: string | null;
  lastUpdatedAt?: string | null;
  consentExpiresAt?: string | null;
  isDuplicateOfItemId?: string | null;
}

export interface PluggyAccountsSnapshotAccountV1 {
  id: string;
  itemId: string;
  inferredBankName: string;
  type: 'BANK' | 'CREDIT';
  subtype?: string | null;
  number?: string | null;
  name: string;
  marketingName?: string | null;
  balance: number;
  currencyCode: string;
  updatedAt?: string | null;
  creditData?: {
    level?: string | null;
    brand?: string | null;
    balanceCloseDate?: string | null;
    balanceDueDate?: string | null;
    availableCreditLimit?: number | null;
    creditLimit?: number | null;
    minimumPayment?: number | null;
  } | null;
}

export interface PluggyAccountsSnapshotV1 {
  version: 1;
  syncedAt: string;
  items: PluggyAccountsSnapshotItemV1[];
  accounts: PluggyAccountsSnapshotAccountV1[];
  duplicateItemIds: string[];
  totalBankBalance: number;
  totalCreditBalance: number;
  totalCreditLimit: number;
  totalAvailableCreditLimit: number;
}

export interface CardReconciliationRow {
  account: PluggyAccountsSnapshotAccountV1;
  item: PluggyAccountsSnapshotItemV1 | null;
  matchedCard: CreditCard | null;
  matchedBreakdown: CreditCardStatementBreakdown | null;
  pluggyBalanceRaw: number;
  pluggyBalance: number;
  prumoBalance: number | null;
  drift: number | null;
  driftCents: number | null;
  isOverpaid: boolean;
  hasDrift: boolean;
  pluggyCreditLimit: number | null;
  pluggyAvailableLimit: number | null;
  pluggyMinimumPayment: number | null;
  pluggyCloseDateYmd: string | null;
  pluggyDueDateYmd: string | null;
  pluggyClosingDay: number | null;
  pluggyDueDay: number | null;
  prumoLimit: number | null;
  limitDiffers: boolean;
  dueDayDiffers: boolean;
  closingDayDiffers: boolean;
  canSyncConfig: boolean;
  utilizationPercent: number | null;
  brandLevelLabel: string | null;
}

export interface BuildCardReconciliationInput {
  snapshot: PluggyAccountsSnapshotV1 | null | undefined;
  cardBreakdowns: readonly CreditCardStatementBreakdown[];
  limitsByCardId: Record<string, number>;
}

export interface CardSyncPayload {
  cardId: string;
  nextDueDay: number | null;
  nextClosingDay: number | null;
  nextLimitsMap: Record<string, number>;
  changed: boolean;
}

export interface PluggySyncItemsPayloadLike {
  items: readonly PluggyItemSummary[];
  accounts: readonly PluggyAccountSummary[];
  syncedAt: string;
}

const MAX_SAFE_AMOUNT = Math.floor(Number.MAX_SAFE_INTEGER / 100);
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function asSafeAmount(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (Math.abs(value) > MAX_SAFE_AMOUNT) return null;
  return normalizeZero(value);
}

function toCents(value: number): number {
  return normalizeZero(Math.round(value * 100));
}

function centsToAmount(cents: number): number {
  return normalizeZero(cents / 100);
}

function addSafeCents(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    return sum < 0 ? -Number.MAX_SAFE_INTEGER : Number.MAX_SAFE_INTEGER;
  }
  return normalizeZero(sum);
}

function isSafeRecordKey(key: string): boolean {
  return key.length > 0 && !UNSAFE_OBJECT_KEYS.has(key);
}

function getOwnNumber(
  record: Record<string, number> | null | undefined,
  key: string,
): number | null {
  if (!record || !isSafeRecordKey(key)) return null;
  if (!Object.prototype.hasOwnProperty.call(record, key)) return null;
  return asSafeAmount(record[key]);
}

function asOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeId(id: string): string {
  return id.trim().toLowerCase();
}

function parseCreditData(
  raw: unknown,
): PluggyAccountsSnapshotAccountV1['creditData'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  return {
    level: asOptionalString(obj.level),
    brand: asOptionalString(obj.brand),
    balanceCloseDate: asOptionalString(obj.balanceCloseDate),
    balanceDueDate: asOptionalString(obj.balanceDueDate),
    availableCreditLimit: asSafeAmount(obj.availableCreditLimit),
    creditLimit: asSafeAmount(obj.creditLimit),
    minimumPayment: asSafeAmount(obj.minimumPayment),
  };
}

/**
 * Defensive inline parser for the shared `pluggy_accounts_snapshot_v1` config payload.
 * Returns `null` on missing, malformed, or version-mismatched data.
 */
export function parsePluggyAccountsSnapshot(
  rawJson: string | null | undefined,
): PluggyAccountsSnapshotV1 | null {
  if (!rawJson || typeof rawJson !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return null;
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.version !== 1) return null;

  const syncedAt = asOptionalString(obj.syncedAt);
  if (!syncedAt || !Array.isArray(obj.items) || !Array.isArray(obj.accounts)) {
    return null;
  }

  const items: PluggyAccountsSnapshotItemV1[] = [];
  for (const rawItem of obj.items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
    const entry = rawItem as Record<string, unknown>;
    const id = asOptionalString(entry.id);
    const status = asOptionalString(entry.status);
    if (!id || !status) continue;
    const connectorName = asOptionalString(entry.connectorName);
    const inferredBankName =
      asOptionalString(entry.inferredBankName) ?? connectorName ?? 'Banco';
    items.push({
      id,
      nickname: asOptionalString(entry.nickname),
      inferredBankName,
      connectorName,
      status,
      executionStatus: asOptionalString(entry.executionStatus),
      lastUpdatedAt: asOptionalString(entry.lastUpdatedAt),
      consentExpiresAt: asOptionalString(entry.consentExpiresAt),
      isDuplicateOfItemId: asOptionalString(entry.isDuplicateOfItemId),
    });
  }

  const accounts: PluggyAccountsSnapshotAccountV1[] = [];
  const seenAccountIds = new Set<string>();
  for (const rawAcc of obj.accounts) {
    if (!rawAcc || typeof rawAcc !== 'object' || Array.isArray(rawAcc)) continue;
    const entry = rawAcc as Record<string, unknown>;
    const id = asOptionalString(entry.id);
    const itemId = asOptionalString(entry.itemId);
    const name = asOptionalString(entry.name);
    const type = entry.type;
    const balance = asSafeAmount(entry.balance);
    if (!id || !itemId || !name || balance === null) continue;
    if (type !== 'BANK' && type !== 'CREDIT') continue;
    const normAccountId = normalizeId(id);
    if (seenAccountIds.has(normAccountId)) continue;
    seenAccountIds.add(normAccountId);
    accounts.push({
      id,
      itemId,
      inferredBankName: asOptionalString(entry.inferredBankName) ?? 'Banco',
      type,
      subtype: asOptionalString(entry.subtype),
      number: asOptionalString(entry.number),
      name,
      marketingName: asOptionalString(entry.marketingName),
      balance,
      currencyCode: asOptionalString(entry.currencyCode) ?? 'BRL',
      updatedAt: asOptionalString(entry.updatedAt),
      creditData: parseCreditData(entry.creditData),
    });
  }

  const duplicateItemIds: string[] = [];
  const seenDuplicates = new Set<string>();
  if (Array.isArray(obj.duplicateItemIds)) {
    for (const rawId of obj.duplicateItemIds) {
      const cleaned = asOptionalString(rawId);
      if (!cleaned) continue;
      const norm = normalizeId(cleaned);
      if (seenDuplicates.has(norm)) continue;
      seenDuplicates.add(norm);
      duplicateItemIds.push(cleaned);
    }
  }

  const totals = computeSnapshotTotals(accounts, duplicateItemIds);
  const parsedTotalCreditLimit = asSafeAmount(obj.totalCreditLimit);

  return {
    version: 1,
    syncedAt,
    items,
    accounts,
    duplicateItemIds,
    totalBankBalance: asSafeAmount(obj.totalBankBalance) ?? totals.totalBankBalance,
    totalCreditBalance: asSafeAmount(obj.totalCreditBalance) ?? totals.totalCreditBalance,
    totalCreditLimit:
      parsedTotalCreditLimit !== null && parsedTotalCreditLimit >= 0
        ? parsedTotalCreditLimit
        : totals.totalCreditLimit,
    totalAvailableCreditLimit:
      asSafeAmount(obj.totalAvailableCreditLimit) ?? totals.totalAvailableCreditLimit,
  };
}

function computeSnapshotTotals(
  accounts: readonly PluggyAccountsSnapshotAccountV1[],
  duplicateItemIds: readonly string[],
): Pick<
  PluggyAccountsSnapshotV1,
  | 'totalBankBalance'
  | 'totalCreditBalance'
  | 'totalCreditLimit'
  | 'totalAvailableCreditLimit'
> {
  const duplicateSet = new Set(duplicateItemIds.map(normalizeId));
  let bankCents = 0;
  let creditBalanceCents = 0;
  let creditLimitCents = 0;
  let availableLimitCents = 0;

  for (const acc of accounts) {
    if (duplicateSet.has(normalizeId(acc.itemId))) continue;
    const safeBalance = asSafeAmount(acc.balance);
    if (safeBalance === null) continue;
    if (acc.type === 'BANK') {
      bankCents = addSafeCents(bankCents, toCents(safeBalance));
      continue;
    }
    creditBalanceCents = addSafeCents(creditBalanceCents, toCents(safeBalance));
    const limit = asSafeAmount(acc.creditData?.creditLimit);
    if (limit !== null && limit > 0) {
      creditLimitCents = addSafeCents(creditLimitCents, toCents(limit));
    }
    const available = asSafeAmount(acc.creditData?.availableCreditLimit);
    if (available !== null) {
      availableLimitCents = addSafeCents(availableLimitCents, toCents(available));
    }
  }

  return {
    totalBankBalance: centsToAmount(bankCents),
    totalCreditBalance: centsToAmount(creditBalanceCents),
    totalCreditLimit: centsToAmount(creditLimitCents),
    totalAvailableCreditLimit: centsToAmount(availableLimitCents),
  };
}

/**
 * Extract the calendar day-of-month (1..31) from a Pluggy ISO date string without
 * shifting midnight-UTC timestamps (`2027-01-10T00:00:00.000Z` -> `10`) in BRT.
 */
export function extractPluggyDayOfMonth(
  dateStr: string | null | undefined,
): number | null {
  const ymd = extractPluggyTransactionDateYmd(dateStr);
  if (!ymd || ymd.length < 10) return null;
  const day = Number(ymd.slice(8, 10));
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  return day;
}

function formatBrandLevelLabel(
  creditData: PluggyAccountsSnapshotAccountV1['creditData'],
): string | null {
  const brand = asOptionalString(creditData?.brand);
  const level = asOptionalString(creditData?.level);
  const parts = [brand, level].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}

const CARD_MATCH_STOPWORDS = new Set([
  'cartao',
  'card',
  'credito',
  'credit',
  'banco',
  'bank',
  'conta',
  'platinum',
  'black',
  'gold',
  'infinite',
  'mastercard',
  'visa',
  'elo',
  'amex',
  'internacional',
  'international',
  'meu',
  'minha',
]);

function normalizeMatchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function extractLast4(numberStr: string | null | undefined): string | null {
  if (!numberStr || typeof numberStr !== 'string') return null;
  const match = /(\d{4})\D*$/.exec(numberStr.trim());
  return match ? match[1] : null;
}

function scoreAccountCardPair(
  account: PluggyAccountsSnapshotAccountV1,
  card: Pick<CreditCard, 'id' | 'name'>,
): number {
  if (account.type !== 'CREDIT') return 0;
  const cardNameNorm = normalizeMatchText(card.name);
  if (!cardNameNorm) return 0;

  const haystack = normalizeMatchText(
    [
      account.marketingName,
      account.name,
      account.inferredBankName,
      account.creditData?.brand,
      account.creditData?.level,
      account.number,
    ]
      .filter(Boolean)
      .join(' '),
  );
  if (!haystack) return 0;

  const last4 = extractLast4(account.number);
  const tokens = cardNameNorm
    .split(/[^a-z0-9]+/)
    .filter((tok) => tok.length >= 3 && !CARD_MATCH_STOPWORDS.has(tok));

  let score = 0;
  if (last4 && cardNameNorm.includes(last4)) score += 10;
  if (cardNameNorm.length >= 3 && haystack.includes(cardNameNorm)) score += 8;
  for (const tok of tokens) {
    if (haystack.includes(tok)) score += 2;
  }
  return score;
}

function matchPluggyAccountsToCards(
  accounts: readonly PluggyAccountsSnapshotAccountV1[],
  cards: readonly CreditCard[],
): Map<number, string> {
  const candidates: Array<{
    accountIdx: number;
    cardIdx: number;
    cardId: string;
    score: number;
  }> = [];

  for (let accountIdx = 0; accountIdx < accounts.length; accountIdx += 1) {
    const account = accounts[accountIdx];
    for (let cardIdx = 0; cardIdx < cards.length; cardIdx += 1) {
      const card = cards[cardIdx];
      const score = scoreAccountCardPair(account, card);
      if (score >= 2) {
        candidates.push({ accountIdx, cardIdx, cardId: card.id, score });
      }
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.accountIdx !== b.accountIdx) return a.accountIdx - b.accountIdx;
    return a.cardIdx - b.cardIdx;
  });

  const assigned = new Map<number, string>();
  const usedCardIds = new Set<string>();
  for (const cand of candidates) {
    if (assigned.has(cand.accountIdx) || usedCardIds.has(cand.cardId)) continue;
    assigned.set(cand.accountIdx, cand.cardId);
    usedCardIds.add(cand.cardId);
  }
  return assigned;
}

/**
 * Reconcile live Pluggy credit accounts against local Prumo credit cards,
 * excluding duplicate Pluggy items and preventing two Pluggy accounts from
 * colliding onto the same Prumo card.
 */
export function buildCardReconciliationRows({
  snapshot,
  cardBreakdowns,
  limitsByCardId,
}: BuildCardReconciliationInput): CardReconciliationRow[] {
  if (!snapshot || !Array.isArray(snapshot.accounts)) return [];

  const duplicateSet = new Set(
    Array.isArray(snapshot.duplicateItemIds)
      ? snapshot.duplicateItemIds.map(normalizeId)
      : [],
  );
  const itemById = new Map<string, PluggyAccountsSnapshotItemV1>();
  if (Array.isArray(snapshot.items)) {
    for (const item of snapshot.items) {
      if (!item || typeof item.id !== 'string') continue;
      itemById.set(normalizeId(item.id), item);
    }
  }

  const activeBreakdowns = cardBreakdowns.filter(
    (item) => item && item.card && item.card.deletedAt == null,
  );
  const breakdownByCardId = new Map<string, CreditCardStatementBreakdown>();
  const allCards: CreditCard[] = [];
  for (const bd of activeBreakdowns) {
    breakdownByCardId.set(bd.card.id, bd);
    allCards.push(bd.card);
  }

  const eligibleAccounts: Array<{
    account: PluggyAccountsSnapshotAccountV1;
    item: PluggyAccountsSnapshotItemV1 | null;
    safeBalance: number;
  }> = [];
  const seenAccountIds = new Set<string>();

  for (const account of snapshot.accounts) {
    if (!account || account.type !== 'CREDIT') continue;
    const normItemId = normalizeId(account.itemId);
    const item = itemById.get(normItemId) ?? null;
    if (duplicateSet.has(normItemId) || Boolean(item?.isDuplicateOfItemId)) continue;
    const normAccountId = normalizeId(account.id);
    if (seenAccountIds.has(normAccountId)) continue;
    const safeBalance = asSafeAmount(account.balance);
    if (safeBalance === null) continue;
    seenAccountIds.add(normAccountId);
    eligibleAccounts.push({ account, item, safeBalance });
  }

  const matches = matchPluggyAccountsToCards(
    eligibleAccounts.map((entry) => entry.account),
    allCards,
  );

  const rows: CardReconciliationRow[] = [];

  for (let idx = 0; idx < eligibleAccounts.length; idx += 1) {
    const { account, item, safeBalance } = eligibleAccounts[idx];
    const matchedCardId = matches.get(idx) ?? null;
    const matchedBreakdown = matchedCardId
      ? breakdownByCardId.get(matchedCardId) ?? null
      : null;
    const matchedCard = matchedBreakdown?.card ?? null;

    const signedPluggyCents = toCents(safeBalance);
    const isOverpaid = signedPluggyCents < 0;
    const pluggyBalanceCents = Math.abs(signedPluggyCents);
    const pluggyBalance = centsToAmount(pluggyBalanceCents);

    const rawPrumoBalance = matchedBreakdown
      ? asSafeAmount(matchedBreakdown.utilization.activeBalance)
      : null;
    const prumoBalanceCents =
      rawPrumoBalance !== null ? toCents(rawPrumoBalance) : null;
    const prumoBalance =
      prumoBalanceCents !== null ? centsToAmount(prumoBalanceCents) : null;

    const rawDriftCents =
      prumoBalanceCents !== null ? signedPluggyCents - prumoBalanceCents : null;
    const driftCents =
      rawDriftCents !== null && Number.isSafeInteger(rawDriftCents)
        ? normalizeZero(rawDriftCents)
        : null;
    const drift = driftCents !== null ? centsToAmount(driftCents) : null;
    const hasDrift = driftCents !== null && Math.abs(driftCents) >= 1;

    const rawLimit = asSafeAmount(account.creditData?.creditLimit);
    const pluggyCreditLimit =
      rawLimit !== null && rawLimit > 0 ? centsToAmount(toCents(rawLimit)) : null;

    const rawAvailable = asSafeAmount(account.creditData?.availableCreditLimit);
    const pluggyAvailableLimit =
      rawAvailable !== null ? centsToAmount(toCents(rawAvailable)) : null;

    const rawMinPayment = asSafeAmount(account.creditData?.minimumPayment);
    const pluggyMinimumPayment =
      rawMinPayment !== null && rawMinPayment > 0
        ? centsToAmount(toCents(rawMinPayment))
        : null;

    const pluggyCloseDateRaw = account.creditData?.balanceCloseDate ?? null;
    const pluggyDueDateRaw = account.creditData?.balanceDueDate ?? null;
    const pluggyCloseDateYmd =
      extractPluggyTransactionDateYmd(pluggyCloseDateRaw) || null;
    const pluggyDueDateYmd =
      extractPluggyTransactionDateYmd(pluggyDueDateRaw) || null;
    const pluggyClosingDay = extractPluggyDayOfMonth(pluggyCloseDateRaw);
    const pluggyDueDay = extractPluggyDayOfMonth(pluggyDueDateRaw);

    const rawPrumoLimit = matchedCard
      ? getOwnNumber(limitsByCardId, matchedCard.id)
      : null;
    const prumoLimit =
      rawPrumoLimit !== null && rawPrumoLimit > 0
        ? centsToAmount(toCents(rawPrumoLimit))
        : null;

    const limitDiffers = Boolean(
      matchedCard &&
        isSafeRecordKey(matchedCard.id) &&
        pluggyCreditLimit !== null &&
        (prumoLimit === null || toCents(pluggyCreditLimit) !== toCents(prumoLimit)),
    );
    const dueDayDiffers = Boolean(
      matchedCard &&
        pluggyDueDay !== null &&
        (matchedCard.dueDay ?? null) !== pluggyDueDay,
    );
    const closingDayDiffers = Boolean(
      matchedCard &&
        pluggyClosingDay !== null &&
        (matchedCard.closingDay ?? null) !== pluggyClosingDay,
    );

    let utilizationPercent: number | null = null;
    if (pluggyCreditLimit !== null && pluggyCreditLimit > 0) {
      const limitCents = toCents(pluggyCreditLimit);
      const usedCents =
        pluggyAvailableLimit !== null
          ? Math.max(0, limitCents - toCents(pluggyAvailableLimit))
          : isOverpaid
            ? 0
            : pluggyBalanceCents;
      const pct = Math.round((usedCents / limitCents) * 1000) / 10;
      utilizationPercent = Number.isFinite(pct) ? normalizeZero(pct) : null;
    }

    rows.push({
      account,
      item,
      matchedCard,
      matchedBreakdown,
      pluggyBalanceRaw: safeBalance,
      pluggyBalance,
      prumoBalance,
      drift,
      driftCents,
      isOverpaid,
      hasDrift,
      pluggyCreditLimit,
      pluggyAvailableLimit,
      pluggyMinimumPayment,
      pluggyCloseDateYmd,
      pluggyDueDateYmd,
      pluggyClosingDay,
      pluggyDueDay,
      prumoLimit,
      limitDiffers,
      dueDayDiffers,
      closingDayDiffers,
      canSyncConfig: limitDiffers || dueDayDiffers || closingDayDiffers,
      utilizationPercent,
      brandLevelLabel: formatBrandLevelLabel(account.creditData),
    });
  }

  return rows;
}

/**
 * Build the atomic update payload for syncing a matched Prumo card's due day,
 * closing day, and credit limit config without mutating input objects or other cards.
 */
export function buildCardSyncPayload(
  row: CardReconciliationRow,
  limitsByCardId: Record<string, number>,
): CardSyncPayload {
  const nextLimitsMap: Record<string, number> = {};
  if (limitsByCardId && typeof limitsByCardId === 'object') {
    for (const key of Object.keys(limitsByCardId)) {
      if (!isSafeRecordKey(key)) continue;
      const safe = getOwnNumber(limitsByCardId, key);
      if (safe !== null && safe > 0) {
        nextLimitsMap[key] = centsToAmount(toCents(safe));
      }
    }
  }

  if (!row.matchedCard) {
    return {
      cardId: '',
      nextDueDay: null,
      nextClosingDay: null,
      nextLimitsMap,
      changed: false,
    };
  }

  const nextDueDay =
    row.pluggyDueDay !== null ? row.pluggyDueDay : row.matchedCard.dueDay ?? null;
  const nextClosingDay =
    row.pluggyClosingDay !== null
      ? row.pluggyClosingDay
      : row.matchedCard.closingDay ?? null;

  const safeCardKey = isSafeRecordKey(row.matchedCard.id);
  const safeLimit = asSafeAmount(row.pluggyCreditLimit);
  if (safeCardKey && safeLimit !== null && safeLimit > 0) {
    nextLimitsMap[row.matchedCard.id] = centsToAmount(toCents(safeLimit));
  }

  const existingSafeLimit = safeCardKey
    ? getOwnNumber(nextLimitsMap, row.matchedCard.id)
    : null;
  const prevLimit = safeCardKey ? getOwnNumber(limitsByCardId, row.matchedCard.id) : null;
  const limitChanged =
    safeCardKey &&
    safeLimit !== null &&
    safeLimit > 0 &&
    (prevLimit === null ||
      prevLimit <= 0 ||
      existingSafeLimit === null ||
      toCents(prevLimit) !== toCents(existingSafeLimit));
  const dueChanged = nextDueDay !== (row.matchedCard.dueDay ?? null);
  const closingChanged = nextClosingDay !== (row.matchedCard.closingDay ?? null);

  return {
    cardId: row.matchedCard.id,
    nextDueDay,
    nextClosingDay,
    nextLimitsMap,
    changed: Boolean(limitChanged || dueChanged || closingChanged),
  };
}

/**
 * Build an updated `PluggyAccountsSnapshotV1` after an explicit `syncPluggyItems`
 * refresh, preserving `inferredBankName`, `nickname`, and duplicate markings from
 * `previousSnapshot` for matching `itemId`s.
 */
export function buildRefreshedAccountsSnapshot(
  res: PluggySyncItemsPayloadLike,
  previousSnapshot?: PluggyAccountsSnapshotV1 | null,
): PluggyAccountsSnapshotV1 {
  const prevItemById = new Map<string, PluggyAccountsSnapshotItemV1>();
  const prevDuplicateSet = new Set<string>();

  if (previousSnapshot) {
    for (const item of previousSnapshot.items) {
      prevItemById.set(normalizeId(item.id), item);
    }
    for (const dupId of previousSnapshot.duplicateItemIds) {
      prevDuplicateSet.add(normalizeId(dupId));
    }
  }

  const rawItems = Array.isArray(res?.items) ? res.items : [];
  const rawAccounts = Array.isArray(res?.accounts) ? res.accounts : [];

  const items: PluggyAccountsSnapshotItemV1[] = [];
  const seenItemIds = new Set<string>();
  const inferredByItemId = new Map<string, string>();
  const duplicateItemIds: string[] = [];
  const seenDuplicates = new Set<string>();

  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem.id !== 'string') continue;
    const normId = normalizeId(rawItem.id);
    if (seenItemIds.has(normId)) continue;
    seenItemIds.add(normId);
    const prev = prevItemById.get(normId);
    const connectorName = asOptionalString(rawItem.connector?.name) ?? prev?.connectorName ?? null;
    const inferredBankName = prev?.inferredBankName ?? connectorName ?? 'Banco';
    inferredByItemId.set(normId, inferredBankName);

    const isDuplicateOfItemId = prev?.isDuplicateOfItemId ?? null;
    items.push({
      id: rawItem.id,
      nickname: prev?.nickname ?? null,
      inferredBankName,
      connectorName,
      status: rawItem.status,
      executionStatus: asOptionalString(rawItem.executionStatus),
      lastUpdatedAt: asOptionalString(rawItem.lastUpdatedAt),
      consentExpiresAt: asOptionalString(rawItem.consentExpiresAt),
      isDuplicateOfItemId,
    });

    if ((prevDuplicateSet.has(normId) || isDuplicateOfItemId) && !seenDuplicates.has(normId)) {
      seenDuplicates.add(normId);
      duplicateItemIds.push(rawItem.id);
    }
  }

  const prevAccountBankById = new Map<string, string>();
  if (previousSnapshot) {
    for (const acc of previousSnapshot.accounts) {
      prevAccountBankById.set(normalizeId(acc.id), acc.inferredBankName);
    }
  }

  const accounts: PluggyAccountsSnapshotAccountV1[] = [];
  const seenAccountIds = new Set<string>();
  for (const acc of rawAccounts) {
    if (!acc || typeof acc.id !== 'string' || typeof acc.itemId !== 'string') continue;
    if (acc.type !== 'BANK' && acc.type !== 'CREDIT') continue;
    const normAccId = normalizeId(acc.id);
    if (seenAccountIds.has(normAccId)) continue;
    seenAccountIds.add(normAccId);

    const normItemId = normalizeId(acc.itemId);
    if (prevDuplicateSet.has(normItemId) && !seenDuplicates.has(normItemId)) {
      seenDuplicates.add(normItemId);
      duplicateItemIds.push(acc.itemId);
    }

    const inferredBankName =
      inferredByItemId.get(normItemId) ??
      prevAccountBankById.get(normAccId) ??
      'Banco';
    accounts.push({
      id: acc.id,
      itemId: acc.itemId,
      inferredBankName,
      type: acc.type,
      subtype: asOptionalString(acc.subtype),
      number: asOptionalString(acc.number),
      name: acc.name,
      marketingName: asOptionalString(acc.marketingName),
      balance: asSafeAmount(acc.balance) ?? 0,
      currencyCode: asOptionalString(acc.currencyCode) ?? 'BRL',
      updatedAt: asOptionalString(acc.updatedAt),
      creditData: acc.creditData
        ? {
            level: asOptionalString(acc.creditData.level),
            brand: asOptionalString(acc.creditData.brand),
            balanceCloseDate: asOptionalString(acc.creditData.balanceCloseDate),
            balanceDueDate: asOptionalString(acc.creditData.balanceDueDate),
            availableCreditLimit: asSafeAmount(acc.creditData.availableCreditLimit),
            creditLimit: asSafeAmount(acc.creditData.creditLimit),
            minimumPayment: asSafeAmount(acc.creditData.minimumPayment),
          }
        : null,
    });
  }

  const totals = computeSnapshotTotals(accounts, duplicateItemIds);
  const syncedAt = asOptionalString(res?.syncedAt) ?? new Date().toISOString();

  return {
    version: 1,
    syncedAt,
    items,
    accounts,
    duplicateItemIds,
    ...totals,
  };
}
