import type { CreditCard } from '../db/db';
import type { CreditCardStatementBreakdown } from './creditCardCycle';
import {
  extractPluggyTransactionDateYmd,
  suggestCreditCardForPluggyAccount,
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

function toCents(value: number): number {
  return Math.round(value * 100);
}

function centsToAmount(cents: number): number {
  return cents / 100;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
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
    availableCreditLimit: asFiniteNumber(obj.availableCreditLimit),
    creditLimit: asFiniteNumber(obj.creditLimit),
    minimumPayment: asFiniteNumber(obj.minimumPayment),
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
  for (const rawAcc of obj.accounts) {
    if (!rawAcc || typeof rawAcc !== 'object' || Array.isArray(rawAcc)) continue;
    const entry = rawAcc as Record<string, unknown>;
    const id = asOptionalString(entry.id);
    const itemId = asOptionalString(entry.itemId);
    const name = asOptionalString(entry.name);
    const type = entry.type;
    const balance = asFiniteNumber(entry.balance);
    if (!id || !itemId || !name || balance === null) continue;
    if (type !== 'BANK' && type !== 'CREDIT') continue;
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

  return {
    version: 1,
    syncedAt,
    items,
    accounts,
    duplicateItemIds,
    totalBankBalance: asFiniteNumber(obj.totalBankBalance) ?? totals.totalBankBalance,
    totalCreditBalance: asFiniteNumber(obj.totalCreditBalance) ?? totals.totalCreditBalance,
    totalCreditLimit: asFiniteNumber(obj.totalCreditLimit) ?? totals.totalCreditLimit,
    totalAvailableCreditLimit:
      asFiniteNumber(obj.totalAvailableCreditLimit) ?? totals.totalAvailableCreditLimit,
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
    if (acc.type === 'BANK') {
      bankCents += toCents(acc.balance);
      continue;
    }
    creditBalanceCents += toCents(acc.balance);
    const limit = asFiniteNumber(acc.creditData?.creditLimit);
    if (limit !== null && limit > 0) {
      creditLimitCents += toCents(limit);
    }
    const available = asFiniteNumber(acc.creditData?.availableCreditLimit);
    if (available !== null) {
      availableLimitCents += toCents(available);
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

  const duplicateSet = new Set(snapshot.duplicateItemIds.map(normalizeId));
  const itemById = new Map<string, PluggyAccountsSnapshotItemV1>();
  for (const item of snapshot.items) {
    itemById.set(normalizeId(item.id), item);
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

  const usedCardIds = new Set<string>();
  const rows: CardReconciliationRow[] = [];

  for (const account of snapshot.accounts) {
    if (account.type !== 'CREDIT') continue;
    if (duplicateSet.has(normalizeId(account.itemId))) continue;

    const item = itemById.get(normalizeId(account.itemId)) ?? null;
    const suggestedId = suggestCreditCardForPluggyAccount(account, allCards);
    const matchedCardId =
      suggestedId && !usedCardIds.has(suggestedId) ? suggestedId : null;
    if (matchedCardId) {
      usedCardIds.add(matchedCardId);
    }

    const matchedBreakdown = matchedCardId
      ? breakdownByCardId.get(matchedCardId) ?? null
      : null;
    const matchedCard = matchedBreakdown?.card ?? null;

    const isOverpaid = account.balance < 0;
    const pluggyBalanceCents = toCents(Math.abs(account.balance));
    const pluggyBalance = centsToAmount(pluggyBalanceCents);

    const prumoBalanceCents = matchedBreakdown
      ? toCents(matchedBreakdown.utilization.activeBalance)
      : null;
    const prumoBalance =
      prumoBalanceCents !== null ? centsToAmount(prumoBalanceCents) : null;

    const driftCents =
      prumoBalanceCents !== null ? pluggyBalanceCents - prumoBalanceCents : null;
    const drift = driftCents !== null ? centsToAmount(driftCents) : null;
    const hasDrift = driftCents !== null && Math.abs(driftCents) >= 1;

    const rawLimit = asFiniteNumber(account.creditData?.creditLimit);
    const pluggyCreditLimit =
      rawLimit !== null && rawLimit > 0 ? centsToAmount(toCents(rawLimit)) : null;

    const rawAvailable = asFiniteNumber(account.creditData?.availableCreditLimit);
    const pluggyAvailableLimit =
      rawAvailable !== null ? centsToAmount(toCents(rawAvailable)) : null;

    const rawMinPayment = asFiniteNumber(account.creditData?.minimumPayment);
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
      ? asFiniteNumber(limitsByCardId[matchedCard.id])
      : null;
    const prumoLimit =
      rawPrumoLimit !== null && rawPrumoLimit > 0
        ? centsToAmount(toCents(rawPrumoLimit))
        : null;

    const limitDiffers = Boolean(
      matchedCard &&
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
      utilizationPercent = Math.round((usedCents / limitCents) * 1000) / 10;
    }

    rows.push({
      account,
      item,
      matchedCard,
      matchedBreakdown,
      pluggyBalanceRaw: account.balance,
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
  const nextLimitsMap: Record<string, number> = { ...limitsByCardId };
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

  if (row.pluggyCreditLimit !== null && row.pluggyCreditLimit > 0) {
    nextLimitsMap[row.matchedCard.id] = centsToAmount(toCents(row.pluggyCreditLimit));
  }

  return {
    cardId: row.matchedCard.id,
    nextDueDay,
    nextClosingDay,
    nextLimitsMap,
    changed: row.limitDiffers || row.dueDayDiffers || row.closingDayDiffers,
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

  const items: PluggyAccountsSnapshotItemV1[] = [];
  const inferredByItemId = new Map<string, string>();
  const duplicateItemIds: string[] = [];
  const seenDuplicates = new Set<string>();

  for (const rawItem of res.items) {
    const normId = normalizeId(rawItem.id);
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

  const accounts: PluggyAccountsSnapshotAccountV1[] = res.accounts.map((acc) => {
    const inferredBankName =
      inferredByItemId.get(normalizeId(acc.itemId)) ??
      prevAccountBankById.get(normalizeId(acc.id)) ??
      'Banco';
    return {
      id: acc.id,
      itemId: acc.itemId,
      inferredBankName,
      type: acc.type,
      subtype: asOptionalString(acc.subtype),
      number: asOptionalString(acc.number),
      name: acc.name,
      marketingName: asOptionalString(acc.marketingName),
      balance: asFiniteNumber(acc.balance) ?? 0,
      currencyCode: asOptionalString(acc.currencyCode) ?? 'BRL',
      updatedAt: asOptionalString(acc.updatedAt),
      creditData: acc.creditData
        ? {
            level: asOptionalString(acc.creditData.level),
            brand: asOptionalString(acc.creditData.brand),
            balanceCloseDate: asOptionalString(acc.creditData.balanceCloseDate),
            balanceDueDate: asOptionalString(acc.creditData.balanceDueDate),
            availableCreditLimit: asFiniteNumber(acc.creditData.availableCreditLimit),
            creditLimit: asFiniteNumber(acc.creditData.creditLimit),
            minimumPayment: asFiniteNumber(acc.creditData.minimumPayment),
          }
        : null,
    };
  });

  const totals = computeSnapshotTotals(accounts, duplicateItemIds);

  return {
    version: 1,
    syncedAt: res.syncedAt,
    items,
    accounts,
    duplicateItemIds,
    ...totals,
  };
}
