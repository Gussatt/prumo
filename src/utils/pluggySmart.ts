import type { Tag } from '../db/db';
import { parseDateKey } from './dateKey';
import {
  isPluggyBillPayment,
  type PluggyAccountSummary,
  type PluggyItemSummary,
  type PluggyRawTransaction,
  type StoredPluggyItem,
} from './pluggyPassport';

export const PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY = 'pluggy_accounts_snapshot_v1';
export const MAX_SNAPSHOT_ACCOUNTS = 50;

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
  balance: number; // finite, rounded to cents
  currencyCode: string; // default 'BRL'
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
  accounts: PluggyAccountsSnapshotAccountV1[]; // capped at 50
  duplicateItemIds: string[];
  totalBankBalance: number; // deduplicated, cents
  totalCreditBalance: number; // deduplicated abs owed, cents
  totalCreditLimit: number; // deduplicated sum, cents
  totalAvailableCreditLimit: number; // deduplicated sum, cents
}

export interface DuplicatePluggyItemsResult {
  duplicateItemIds: string[];
  duplicateOfMap: Record<string, string>;
}

export type PluggyFeeKind = 'iof' | 'tarifa' | 'overdraft' | null;

export interface PluggyTxClassification {
  isSamePersonTransfer: boolean;
  isBankFeeAlert: boolean;
  feeKind: PluggyFeeKind;
  isYieldOrRedemption: boolean;
}

export interface CrossAccountMirrorCandidate {
  key?: string;
  accountId: string;
  dateYmd: string;
  amount: number;
  direction: 'inflow' | 'outflow';
  externalId?: string | null;
  counterpartyKey?: string | null;
  isThirdPartyMerchant?: boolean;
}

function normalizeText(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const MAX_SAFE_AMOUNT = Math.floor(Number.MAX_SAFE_INTEGER / 100);

function isSafeAmount(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && Math.abs(val) <= MAX_SAFE_AMOUNT;
}

function toCents(amount: number): number {
  const cents = Math.round(amount * 100);
  return cents === 0 ? 0 : cents;
}

function roundToCents(amount: number): number {
  const rounded = Math.round(amount * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function addSafeCents(total: number, delta: number): number {
  const next = total + delta;
  if (Number.isSafeInteger(next)) return next;
  return next > 0 ? Number.MAX_SAFE_INTEGER : -Number.MAX_SAFE_INTEGER;
}

function safeFiniteOrNull(val: unknown): number | null {
  return isSafeAmount(val) ? roundToCents(val) : null;
}

function setOwnRecordValue(record: Record<string, string>, key: string, value: string): void {
  Object.defineProperty(record, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function getOwnRecordValue(record: Record<string, string>, key: string): string | null {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : null;
}

function safeStringOrNull(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed ? trimmed : null;
}

function normalizeAccountNumber(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 4) {
    return digits.slice(-4);
  }
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const BR_BANK_RULES: readonly { name: string; pattern: RegExp }[] = [
  { name: 'Nubank', pattern: /\b(?:nubank|nu pagamentos|nuconta|roxinho|ultravioleta)\b/ },
  { name: 'Mercado Pago', pattern: /\b(?:mercado pago|mercadopago|mercado livre|mercadolivre)\b/ },
  { name: 'RecargaPay', pattern: /\b(?:recargapay|recarga pay)\b/ },
  { name: 'PagBank', pattern: /\b(?:pagbank|pag bank|pagseguro|pag seguro)\b/ },
  { name: 'Santander', pattern: /\b(?:santander)\b/ },
  { name: 'Itaú', pattern: /\b(?:itau|personnalite|uniclass)\b/ },
  { name: 'Bradesco', pattern: /\b(?:bradesco|bradescard)\b/ },
  { name: 'Inter', pattern: /\b(?:banco inter|intermedium|inter)\b/ },
  { name: 'C6', pattern: /\b(?:c6 bank|c6bank|c6)\b/ },
  { name: 'BTG', pattern: /\b(?:btg pactual|btg|pactual)\b/ },
  { name: 'Banco do Brasil', pattern: /\b(?:banco do brasil|ourocard|bb estilo)\b/ },
  { name: 'Caixa', pattern: /\b(?:caixa economica|caixa|cef)\b/ },
  { name: 'XP', pattern: /\b(?:xp investimentos|xp)\b/ },
  { name: 'PicPay', pattern: /\b(?:picpay|pic pay)\b/ },
  { name: 'Neon', pattern: /\b(?:neon)\b/ },
  { name: 'Original', pattern: /\b(?:banco original|original)\b/ },
  { name: 'Pan', pattern: /\b(?:banco pan|pan)\b/ },
  { name: 'Safra', pattern: /\b(?:safra)\b/ },
  { name: 'Sicoob', pattern: /\b(?:sicoob)\b/ },
  { name: 'Sicredi', pattern: /\b(?:sicredi)\b/ },
];

function matchBankToken(rawText: string): string | null {
  const norm = normalizeText(rawText);
  if (!norm) return null;
  for (const rule of BR_BANK_RULES) {
    if (rule.pattern.test(norm)) {
      return rule.name;
    }
  }
  return null;
}

/**
 * Infer the real Brazilian bank name for a Pluggy connection from user nickname,
 * account metadata (marketingName, name, creditData.brand, creditData.level),
 * or finally the connector name (avoiding raw "MeuPluggy" whenever possible).
 */
export function inferPluggyBankName(
  item: Pick<PluggyItemSummary, 'connector'> | null | undefined,
  accounts: readonly Pick<PluggyAccountSummary, 'marketingName' | 'name' | 'creditData'>[],
  nickname?: string | null,
): string {
  const trimmedNickname = safeStringOrNull(nickname);
  if (trimmedNickname) return trimmedNickname;

  const accountHaystacks: string[] = [];
  for (const acc of accounts) {
    if (acc.marketingName) accountHaystacks.push(acc.marketingName);
    if (acc.name) accountHaystacks.push(acc.name);
    if (acc.creditData?.brand) accountHaystacks.push(acc.creditData.brand);
    if (acc.creditData?.level) accountHaystacks.push(acc.creditData.level);
  }

  for (const field of accountHaystacks) {
    const matched = matchBankToken(field);
    if (matched) return matched;
  }

  const connectorName = safeStringOrNull(item?.connector?.name);
  if (connectorName) {
    const matchedConnector = matchBankToken(connectorName);
    if (matchedConnector) return matchedConnector;
    return connectorName;
  }

  return 'Pluggy';
}

const GENERIC_ACCOUNT_LABELS = new Set([
  'conta',
  'conta corrente',
  'conta digital',
  'conta poupanca',
  'conta salario',
  'conta pagamento',
  'conta de pagamento',
  'poupanca',
  'cartao',
  'cartao de credito',
  'cartao pre pago',
  'checking',
  'checking account',
  'savings',
  'savings account',
  'credit card',
  'prepaid card',
  'wallet',
  'carteira',
  'investimentos',
  'investments',
]);

interface AccountFingerprint {
  type: 'BANK' | 'CREDIT';
  subtype: string;
  number: string;
  label: string;
  rawMarketing: string;
  balanceCents: number | null;
}

function toAccountFingerprint(
  acc: Pick<
    PluggyAccountSummary,
    'type' | 'subtype' | 'number' | 'name' | 'marketingName' | 'balance'
  >,
): AccountFingerprint {
  return {
    type: acc.type,
    subtype: normalizeText(acc.subtype),
    number: normalizeAccountNumber(acc.number),
    label: normalizeText(acc.marketingName || acc.name),
    rawMarketing: normalizeText(acc.marketingName),
    balanceCents: isSafeAmount(acc.balance) ? toCents(acc.balance) : null,
  };
}

function fingerprintsMatchStrongly(a: AccountFingerprint, b: AccountFingerprint): boolean {
  if (a.type !== b.type || a.balanceCents === null || b.balanceCents === null) {
    return false;
  }
  if (a.balanceCents !== b.balanceCents) {
    return false;
  }
  // If both have normalized account/card numbers, they must match.
  // Distinct explicit numbers (e.g. '1111' vs '2222') must never match by name.
  if (a.number.length > 0 && b.number.length > 0) {
    return a.number === b.number;
  }
  // Strong match 2: both have identical non-empty marketingName/name AND matching non-empty subtype
  const labelA = a.rawMarketing || a.label;
  const labelB = b.rawMarketing || b.label;
  if (
    labelA.length >= 3 &&
    labelB.length >= 3 &&
    labelA === labelB &&
    a.subtype.length > 0 &&
    b.subtype.length > 0 &&
    a.subtype === b.subtype
  ) {
    // Guard against generic placeholder names at zero balance with no matching account number
    if (a.balanceCents === 0 && GENERIC_ACCOUNT_LABELS.has(labelA)) {
      return false;
    }
    return true;
  }
  return false;
}

function accountSetsMirror(
  setA: readonly AccountFingerprint[],
  setB: readonly AccountFingerprint[],
): boolean {
  if (setA.length === 0 || setA.length !== setB.length) return false;
  const used = new Array<boolean>(setB.length).fill(false);

  const matchFrom = (idx: number): boolean => {
    if (idx === setA.length) return true;
    const fpA = setA[idx];
    for (let j = 0; j < setB.length; j += 1) {
      if (used[j]) continue;
      if (fingerprintsMatchStrongly(fpA, setB[j])) {
        used[j] = true;
        if (matchFrom(idx + 1)) return true;
        used[j] = false;
      }
    }
    return false;
  };

  return matchFrom(0);
}

/**
 * Detect duplicate Pluggy connections (e.g. RecargaPay #2 mirroring #1) by comparing
 * account-set fingerprints across distinct itemIds while guarding against false positives
 * on unrelated zero-balance accounts.
 */
export function detectDuplicatePluggyItems(
  items: readonly Pick<PluggyItemSummary, 'id' | 'status' | 'lastUpdatedAt'>[],
  accounts: readonly Pick<
    PluggyAccountSummary,
    'id' | 'itemId' | 'type' | 'subtype' | 'number' | 'name' | 'marketingName' | 'balance'
  >[],
): DuplicatePluggyItemsResult {
  const accountsByItem = new Map<string, AccountFingerprint[]>();
  for (const acc of accounts) {
    if (typeof acc.itemId !== 'string') continue;
    const key = acc.itemId.trim().toLowerCase();
    if (!key) continue;
    const list = accountsByItem.get(key) ?? [];
    list.push(toAccountFingerprint(acc));
    accountsByItem.set(key, list);
  }

  // Sort candidates so the canonical item is preferred:
  // 1) UPDATED status, 2) newer lastUpdatedAt, 3) original input order.
  const ranked = items
    .map((item, index) => {
      const id = typeof item.id === 'string' ? item.id.trim().toLowerCase() : '';
      const isUpdated = String(item.status || '').toUpperCase() === 'UPDATED' ? 1 : 0;
      const updatedMs = item.lastUpdatedAt ? new Date(item.lastUpdatedAt).getTime() : NaN;
      return {
        id,
        index,
        isUpdated,
        updatedMs: Number.isFinite(updatedMs) ? updatedMs : -1,
        fingerprints: accountsByItem.get(id) ?? [],
      };
    })
    .filter((entry) => entry.id.length > 0);

  ranked.sort((a, b) => {
    if (b.isUpdated !== a.isUpdated) return b.isUpdated - a.isUpdated;
    if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
    return a.index - b.index;
  });

  const canonicals: typeof ranked = [];
  const duplicateItemIds: string[] = [];
  const duplicateOfMap: Record<string, string> = {};

  for (const candidate of ranked) {
    if (candidate.fingerprints.length === 0) {
      canonicals.push(candidate);
      continue;
    }

    const match = canonicals.find(
      (canon) =>
        canon.id !== candidate.id && accountSetsMirror(canon.fingerprints, candidate.fingerprints),
    );

    if (match) {
      duplicateItemIds.push(candidate.id);
      setOwnRecordValue(duplicateOfMap, candidate.id, match.id);
    } else {
      canonicals.push(candidate);
    }
  }

  return { duplicateItemIds, duplicateOfMap };
}

function computeSnapshotTotals(
  accounts: readonly PluggyAccountsSnapshotAccountV1[],
  duplicateItemIds: readonly string[],
): {
  totalBankBalance: number;
  totalCreditBalance: number;
  totalCreditLimit: number;
  totalAvailableCreditLimit: number;
} {
  const dupSet = new Set(duplicateItemIds.map((id) => id.trim().toLowerCase()));
  let bankCents = 0;
  let creditBalanceCents = 0;
  let creditLimitCents = 0;
  let creditAvailableCents = 0;

  for (const acc of accounts) {
    if (dupSet.has(acc.itemId.trim().toLowerCase())) continue;
    if (!isSafeAmount(acc.balance)) continue;
    if (acc.type === 'BANK') {
      bankCents = addSafeCents(bankCents, toCents(acc.balance));
    } else {
      creditBalanceCents = addSafeCents(creditBalanceCents, toCents(Math.abs(acc.balance)));
      if (isSafeAmount(acc.creditData?.creditLimit) && acc.creditData.creditLimit > 0) {
        creditLimitCents = addSafeCents(creditLimitCents, toCents(acc.creditData.creditLimit));
      }
      if (
        isSafeAmount(acc.creditData?.availableCreditLimit) &&
        acc.creditData.availableCreditLimit >= 0
      ) {
        creditAvailableCents = addSafeCents(
          creditAvailableCents,
          toCents(acc.creditData.availableCreditLimit),
        );
      }
    }
  }

  return {
    totalBankBalance: bankCents === 0 ? 0 : bankCents / 100,
    totalCreditBalance: creditBalanceCents === 0 ? 0 : creditBalanceCents / 100,
    totalCreditLimit: creditLimitCents === 0 ? 0 : creditLimitCents / 100,
    totalAvailableCreditLimit: creditAvailableCents === 0 ? 0 : creditAvailableCents / 100,
  };
}

/**
 * Build the versioned `pluggy_accounts_snapshot_v1` payload for local offline hydration.
 * Capped at 50 accounts and deduplicates mirrored items in totals using integer cents.
 */
export function buildPluggyAccountsSnapshot(
  items: readonly PluggyItemSummary[],
  accounts: readonly PluggyAccountSummary[],
  storedItems: readonly StoredPluggyItem[],
  syncedAt: string = new Date().toISOString(),
): PluggyAccountsSnapshotV1 {
  const safeSyncedAt = safeStringOrNull(syncedAt) ?? new Date().toISOString();
  const nicknameById = new Map<string, string>();
  for (const entry of storedItems) {
    if (typeof entry.itemId !== 'string') continue;
    const id = entry.itemId.trim().toLowerCase();
    const nick = safeStringOrNull(entry.nickname);
    if (id && nick) nicknameById.set(id, nick);
  }

  const { duplicateItemIds, duplicateOfMap } = detectDuplicatePluggyItems(items, accounts);

  const accountsByItem = new Map<string, PluggyAccountSummary[]>();
  for (const acc of accounts) {
    if (typeof acc.itemId !== 'string') continue;
    const id = acc.itemId.trim().toLowerCase();
    const list = accountsByItem.get(id) ?? [];
    list.push(acc);
    accountsByItem.set(id, list);
  }

  const inferredBankByItem = new Map<string, string>();
  const snapshotItems: PluggyAccountsSnapshotItemV1[] = items.map((item) => {
    const itemIdLower = item.id.trim().toLowerCase();
    const itemAccounts = accountsByItem.get(itemIdLower) ?? [];
    const nickname = nicknameById.get(itemIdLower) ?? null;
    const inferredBankName = inferPluggyBankName(item, itemAccounts, nickname);
    inferredBankByItem.set(itemIdLower, inferredBankName);

    return {
      id: item.id,
      nickname,
      inferredBankName,
      connectorName: safeStringOrNull(item.connector?.name),
      status: String(item.status || 'UNKNOWN'),
      executionStatus: safeStringOrNull(item.executionStatus),
      lastUpdatedAt: safeStringOrNull(item.lastUpdatedAt),
      consentExpiresAt: safeStringOrNull(item.consentExpiresAt),
      isDuplicateOfItemId: getOwnRecordValue(duplicateOfMap, itemIdLower),
    };
  });

  const snapshotAccounts: PluggyAccountsSnapshotAccountV1[] = [];
  for (const acc of accounts) {
    if (snapshotAccounts.length >= MAX_SNAPSHOT_ACCOUNTS) break;
    if (acc.type !== 'BANK' && acc.type !== 'CREDIT') continue;
    const rawBalance = isSafeAmount(acc.balance) ? acc.balance : 0;
    const itemIdLower = acc.itemId.trim().toLowerCase();
    const inferredBankName =
      inferredBankByItem.get(itemIdLower) ?? inferPluggyBankName(null, [acc], nicknameById.get(itemIdLower));

    const creditData = acc.creditData
      ? {
          level: safeStringOrNull(acc.creditData.level),
          brand: safeStringOrNull(acc.creditData.brand),
          balanceCloseDate: safeStringOrNull(acc.creditData.balanceCloseDate),
          balanceDueDate: safeStringOrNull(acc.creditData.balanceDueDate),
          availableCreditLimit: safeFiniteOrNull(acc.creditData.availableCreditLimit),
          creditLimit: safeFiniteOrNull(acc.creditData.creditLimit),
          minimumPayment: safeFiniteOrNull(acc.creditData.minimumPayment),
        }
      : null;

    snapshotAccounts.push({
      id: acc.id,
      itemId: acc.itemId,
      inferredBankName,
      type: acc.type,
      subtype: safeStringOrNull(acc.subtype),
      number: safeStringOrNull(acc.number),
      name: safeStringOrNull(acc.name) ?? safeStringOrNull(acc.marketingName) ?? inferredBankName,
      marketingName: safeStringOrNull(acc.marketingName),
      balance: roundToCents(rawBalance),
      currencyCode: safeStringOrNull(acc.currencyCode)?.toUpperCase() || 'BRL',
      updatedAt: safeStringOrNull(acc.updatedAt),
      creditData,
    });
  }

  const totals = computeSnapshotTotals(snapshotAccounts, duplicateItemIds);

  return {
    version: 1,
    syncedAt: safeSyncedAt,
    items: snapshotItems,
    accounts: snapshotAccounts,
    duplicateItemIds,
    ...totals,
  };
}

/**
 * Defensively parse and validate `pluggy_accounts_snapshot_v1` JSON from SQLite `config`.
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
  if (typeof obj.syncedAt !== 'string' || !obj.syncedAt.trim()) return null;
  if (!Array.isArray(obj.items) || !Array.isArray(obj.accounts)) return null;

  const items: PluggyAccountsSnapshotItemV1[] = [];
  for (const rawItem of obj.items) {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
    const it = rawItem as Record<string, unknown>;
    if (typeof it.id !== 'string' || !it.id.trim()) continue;
    if (typeof it.inferredBankName !== 'string' || !it.inferredBankName.trim()) continue;
    if (typeof it.status !== 'string' || !it.status.trim()) continue;

    items.push({
      id: it.id.trim(),
      nickname: safeStringOrNull(it.nickname),
      inferredBankName: it.inferredBankName.trim(),
      connectorName: safeStringOrNull(it.connectorName),
      status: it.status.trim(),
      executionStatus: safeStringOrNull(it.executionStatus),
      lastUpdatedAt: safeStringOrNull(it.lastUpdatedAt),
      consentExpiresAt: safeStringOrNull(it.consentExpiresAt),
      isDuplicateOfItemId: safeStringOrNull(it.isDuplicateOfItemId),
    });
  }

  const accounts: PluggyAccountsSnapshotAccountV1[] = [];
  for (const rawAcc of obj.accounts) {
    if (accounts.length >= MAX_SNAPSHOT_ACCOUNTS) break;
    if (!rawAcc || typeof rawAcc !== 'object' || Array.isArray(rawAcc)) continue;
    const acc = rawAcc as Record<string, unknown>;
    if (typeof acc.id !== 'string' || !acc.id.trim()) continue;
    if (typeof acc.itemId !== 'string' || !acc.itemId.trim()) continue;
    if (acc.type !== 'BANK' && acc.type !== 'CREDIT') continue;
    if (!isSafeAmount(acc.balance)) continue;
    if (typeof acc.name !== 'string' || !acc.name.trim()) continue;

    const rawCd =
      acc.creditData && typeof acc.creditData === 'object' && !Array.isArray(acc.creditData)
        ? (acc.creditData as Record<string, unknown>)
        : null;

    accounts.push({
      id: acc.id.trim(),
      itemId: acc.itemId.trim(),
      inferredBankName:
        safeStringOrNull(acc.inferredBankName) ?? safeStringOrNull(acc.marketingName) ?? acc.name.trim(),
      type: acc.type,
      subtype: safeStringOrNull(acc.subtype),
      number: safeStringOrNull(acc.number),
      name: acc.name.trim(),
      marketingName: safeStringOrNull(acc.marketingName),
      balance: roundToCents(acc.balance),
      currencyCode: safeStringOrNull(acc.currencyCode)?.toUpperCase() || 'BRL',
      updatedAt: safeStringOrNull(acc.updatedAt),
      creditData: rawCd
        ? {
            level: safeStringOrNull(rawCd.level),
            brand: safeStringOrNull(rawCd.brand),
            balanceCloseDate: safeStringOrNull(rawCd.balanceCloseDate),
            balanceDueDate: safeStringOrNull(rawCd.balanceDueDate),
            availableCreditLimit: safeFiniteOrNull(rawCd.availableCreditLimit),
            creditLimit: safeFiniteOrNull(rawCd.creditLimit),
            minimumPayment: safeFiniteOrNull(rawCd.minimumPayment),
          }
        : null,
    });
  }

  const duplicateItemIds = Array.isArray(obj.duplicateItemIds)
    ? Array.from(
        new Set(
          obj.duplicateItemIds
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
            .map((id) => id.trim().toLowerCase()),
        ),
      )
    : [];

  const totals = computeSnapshotTotals(accounts, duplicateItemIds);

  return {
    version: 1,
    syncedAt: obj.syncedAt.trim(),
    items,
    accounts,
    duplicateItemIds,
    ...totals,
  };
}

const REFUND_REGEX = /\b(?:estorno|estornado|devolucao|reembolso|refund|chargeback)\b/;
const SAME_PERSON_CATEGORY_REGEX =
  /\b(?:same person transfer|transferencia mesma titularidade|transferencia entre contas proprias)\b/;
const SAME_PERSON_DESC_REGEX =
  /\b(?:mesma titularidade|conta propria|same person transfer|entre contas proprias|entre minhas contas|mesmo cpf|transferencia interna)\b/;
const YIELD_CATEGORY_REGEX =
  /\b(?:proceeds interests and dividends|fixed income|investments|mutual funds|dividends|yield)\b/;
const YIELD_OP_REGEX =
  /^(?:RENDIMENTO|RESGATE|APLICACAO|RESGATE_APLIC_FINANCEIRA|APLICACAO_FINANCEIRA|TRANSFERENCIA_SALDO_RESERVADO|DIVIDENDOS|JCP|JUROS_CAPITAL_PROPRIO)$/;
const YIELD_DESC_REGEX =
  /\b(?:rendimento|dinheiro\s+(?:reservado|retirado)|resgate\s+(?:cdb|rdb|lci|lca|fundo|aplic|auto|automatico|poupanca)|aplicacao\s+(?:cdb|rdb|lci|lca|auto|automatica|fundo)|juros\s+sobre\s+capital|dividendos|proventos|jcp)\b/;
const RESERVE_MOVE_DESC_REGEX = /\bdinheiro\s+(?:reservado|retirado)\b/;
const IOF_REGEX = /\b(?:iof|tax on financial operations|imposto sobre operacoes financeiras)\b/;
const OVERDRAFT_REGEX =
  /\b(?:cheque especial|limite da conta|juros de mora|juros rotativo|juros cheque|encargos rotativo|encargo financeiro|overdraft|rotativo cartao)\b/;
const TARIFA_OP_REGEX = /^(?:TARIFA|TARIFA_BANCARIA|ANUIDADE|COBRANCA_TARIFA|TAXA_MANUTENCAO)$/;
const TARIFA_DESC_REGEX =
  /\b(?:tarifa\s+(?:bancaria|mensal|pacote|manutencao|saque|ted|doc|pix|conta|avulsa|administracao)|anuidade|cesta de servicos|manutencao de conta|taxa de manutencao|pacote de servicos|multa por atraso|bank fee|monthly fee|maintenance fee)\b/;

/**
 * Classify a Pluggy transaction for transfer shielding, fee/IOF/overdraft pills,
 * and yield/redemption detection. Never flags PAGAMENTO_FATURA or ESTORNO as fees.
 */
export function classifyPluggyTransaction(
  tx: Pick<PluggyRawTransaction, 'description' | 'descriptionRaw' | 'category' | 'operationType'>,
): PluggyTxClassification {
  const op = typeof tx.operationType === 'string' ? tx.operationType.trim().toUpperCase() : '';
  const normCategory = normalizeText(tx.category);
  const normText = normalizeText(`${tx.description ?? ''} ${tx.descriptionRaw ?? ''}`);
  const combined = `${normCategory} ${normText}`.trim();

  const isBillPayment = isPluggyBillPayment({
    id: '',
    accountId: '',
    description: tx.description,
    descriptionRaw: tx.descriptionRaw,
    category: tx.category,
    amount: 0,
    date: '',
    operationType: tx.operationType,
  });
  const isRefund =
    op === 'ESTORNO' ||
    op.startsWith('ESTORNO_') ||
    op === 'DEVOLUCAO' ||
    op === 'REFUND' ||
    REFUND_REGEX.test(normText);

  const isReserveMove =
    op === 'TRANSFERENCIA_SALDO_RESERVADO' || RESERVE_MOVE_DESC_REGEX.test(normText);

  const isSamePersonTransfer =
    !isBillPayment &&
    !isReserveMove &&
    (SAME_PERSON_CATEGORY_REGEX.test(normCategory) ||
      op === 'TRANSFERENCIA_MESMA_TITULARIDADE' ||
      op === 'SAME_PERSON_TRANSFER' ||
      SAME_PERSON_DESC_REGEX.test(normText));

  const isYieldOrRedemption =
    isReserveMove ||
    YIELD_CATEGORY_REGEX.test(normCategory) ||
    YIELD_OP_REGEX.test(op) ||
    YIELD_DESC_REGEX.test(normText);

  let feeKind: PluggyFeeKind = null;
  if (!isBillPayment && !isRefund) {
    if (IOF_REGEX.test(combined) || op === 'IOF') {
      feeKind = 'iof';
    } else if (OVERDRAFT_REGEX.test(combined) || op === 'CHEQUE_ESPECIAL') {
      feeKind = 'overdraft';
    } else if (TARIFA_OP_REGEX.test(op) || TARIFA_DESC_REGEX.test(normText)) {
      feeKind = 'tarifa';
    }
  }

  return {
    isSamePersonTransfer,
    isBankFeeAlert: feeKind !== null,
    feeKind,
    isYieldOrRedemption,
  };
}

function dateKeyToEpochDay(dateYmd: string): number | null {
  const dt = parseDateKey(dateYmd);
  if (Number.isNaN(dt.getTime())) return null;
  return Math.floor(Date.UTC(dt.getFullYear(), dt.getMonth(), dt.getDate()) / 86_400_000);
}

function resolveCandidateId(row: CrossAccountMirrorCandidate): string | null {
  const key = safeStringOrNull(row.key);
  if (key) return key;
  return safeStringOrNull(row.externalId);
}

function counterpartiesCompatible(a: string, b: string): boolean {
  if (!a || !b) return true;
  if (a === b) return true;
  return a.includes(b) || b.includes(a);
}

/**
 * Find (inflow, outflow) mirror pairs across DIFFERENT accountIds with identical
 * amountCents and |dateDiffDays| <= 1 (timezone-safe via `parseDateKey`).
 * Returns a Set of row keys (or externalIds if key omitted) to shield.
 */
export function detectCrossAccountMirrorPairs(
  rows: readonly CrossAccountMirrorCandidate[],
): Set<string> {
  const shielded = new Set<string>();
  const inflows: {
    id: string;
    accountId: string;
    day: number;
    amountCents: number;
    counterpartyKey: string;
    index: number;
  }[] = [];
  const outflows: {
    id: string;
    accountId: string;
    day: number;
    amountCents: number;
    counterpartyKey: string;
    index: number;
  }[] = [];

  rows.forEach((row, index) => {
    if (row.isThirdPartyMerchant) return;
    const id = resolveCandidateId(row);
    const accountId = safeStringOrNull(row.accountId);
    const day = dateKeyToEpochDay(row.dateYmd);
    if (!id || !accountId || day === null) return;
    if (!isSafeAmount(row.amount)) return;
    const amountCents = toCents(Math.abs(row.amount));
    if (amountCents <= 0) return;

    const counterpartyKey = normalizeText(row.counterpartyKey);
    const entry = { id, accountId, day, amountCents, counterpartyKey, index };
    if (row.direction === 'inflow') {
      inflows.push(entry);
    } else {
      outflows.push(entry);
    }
  });

  if (inflows.length === 0 || outflows.length === 0) {
    return shielded;
  }

  // Group inflows by amountCents for fast lookup.
  const inflowsByAmount = new Map<number, typeof inflows>();
  for (const inf of inflows) {
    const list = inflowsByAmount.get(inf.amountCents) ?? [];
    list.push(inf);
    inflowsByAmount.set(inf.amountCents, list);
  }

  const matchedInflows = new Set<number>();

  // Pass 1: exact same-day pairs (diff === 0); Pass 2: +/- 1 day pairs (diff === 1).
  for (const maxDiff of [0, 1]) {
    for (const out of outflows) {
      if (shielded.has(out.id)) continue;
      const candidates = inflowsByAmount.get(out.amountCents);
      if (!candidates) continue;

      const partner = candidates.find(
        (inf) =>
          !matchedInflows.has(inf.index) &&
          inf.accountId !== out.accountId &&
          Math.abs(inf.day - out.day) === maxDiff &&
          counterpartiesCompatible(out.counterpartyKey, inf.counterpartyKey),
      );

      if (partner) {
        matchedInflows.add(partner.index);
        shielded.add(out.id);
        shielded.add(partner.id);
      }
    }
  }

  return shielded;
}

const PLUGGY_CATEGORY_SYNONYMS: readonly { pattern: RegExp; synonyms: readonly string[] }[] = [
  {
    pattern: /^(?:same person transfer|transfer same person)$/,
    synonyms: ['transferencia', 'transfer', 'entre contas', 'mesma titularidade', 'self transfer'],
  },
  {
    pattern: /^(?:taxi and ride hailing|ride hailing|taxi)$/,
    synonyms: ['transporte', 'uber', '99', 'taxi', 'mobilidade', 'transport', 'ride'],
  },
  {
    pattern: /^pharmacy$/,
    synonyms: ['farmacia', 'drogaria', 'medicamentos', 'remedios', 'saude', 'pharmacy', 'health'],
  },
  {
    pattern: /^shopping$/,
    synonyms: ['compras', 'shopping', 'varejo', 'lojas', 'consumo', 'diversos'],
  },
  {
    pattern: /^bookstore$/,
    synonyms: ['livraria', 'livros', 'leitura', 'educacao', 'estudos', 'books', 'bookstore', 'education'],
  },
  {
    pattern: /^clothing$/,
    synonyms: ['roupas', 'vestuario', 'moda', 'calcados', 'acessorios', 'clothing', 'fashion', 'apparel'],
  },
  {
    pattern: /^electronics$/,
    synonyms: ['eletronicos', 'tecnologia', 'informatica', 'tech', 'gadgets', 'electronics'],
  },
  {
    pattern: /^houseware$/,
    synonyms: ['casa', 'lar', 'utilidades', 'decoracao', 'moveis', 'moradia', 'houseware', 'home', 'household'],
  },
  {
    pattern: /^digital services$/,
    synonyms: ['assinaturas', 'servicos digitais', 'streaming', 'software', 'apps', 'digital', 'subscriptions'],
  },
  {
    pattern: /^public transportation$/,
    synonyms: ['transporte', 'transporte publico', 'metro', 'onibus', 'trem', 'bilhete', 'mobilidade', 'transport', 'transit'],
  },
  {
    pattern: /^(?:accomodation|accommodation|lodging|hotels?)$/,
    synonyms: ['viagem', 'hospedagem', 'hotel', 'viagens', 'turismo', 'lazer', 'travel', 'lodging', 'accommodation'],
  },
  {
    pattern: /^sports goods$/,
    synonyms: ['esportes', 'esporte', 'academia', 'fitness', 'saude', 'sports', 'gym'],
  },
  {
    pattern: /^office supplies$/,
    synonyms: ['escritorio', 'papelaria', 'trabalho', 'material', 'office', 'work'],
  },
  {
    pattern: /^tax on financial operations$/,
    synonyms: ['impostos', 'iof', 'taxas', 'tarifas', 'tributos', 'taxes', 'tax', 'fees'],
  },
  {
    pattern: /^proceeds interests and dividends$/,
    synonyms: ['investimentos', 'rendimentos', 'dividendos', 'proventos', 'receita', 'renda', 'investments', 'dividends', 'yield', 'income'],
  },
  {
    pattern: /^(?:groceries|supermarket)$/,
    synonyms: ['mercado', 'supermercado', 'alimentacao', 'compras', 'groceries', 'food'],
  },
  {
    pattern: /^(?:eating out|restaurants?|food)$/,
    synonyms: ['restaurante', 'restaurantes', 'alimentacao', 'delivery', 'ifood', 'comida', 'food', 'dining'],
  },
  {
    pattern: /^(?:telecommunications|internet|phone)$/,
    synonyms: ['internet', 'telefone', 'celular', 'telecom', 'contas', 'utilities'],
  },
  {
    pattern: /^(?:utilities|energy|water|gas)$/,
    synonyms: ['contas', 'moradia', 'casa', 'energia', 'agua', 'luz', 'utilities', 'bills'],
  },
  {
    pattern: /^(?:health|healthcare|medical)$/,
    synonyms: ['saude', 'medico', 'clinica', 'health', 'medical'],
  },
  {
    pattern: /^(?:entertainment|leisure)$/,
    synonyms: ['lazer', 'entretenimento', 'diversao', 'cinema', 'entertainment', 'leisure'],
  },
  {
    pattern: /^(?:gas stations|automotive|fuel)$/,
    synonyms: ['combustivel', 'gasolina', 'posto', 'carro', 'transporte', 'fuel', 'auto'],
  },
  {
    pattern: /^education$/,
    synonyms: ['educacao', 'curso', 'faculdade', 'escola', 'estudos', 'education'],
  },
  {
    pattern: /^(?:salary|income)$/,
    synonyms: ['salario', 'renda', 'receita', 'salary', 'income'],
  },
  {
    pattern: /^(?:rent|housing)$/,
    synonyms: ['aluguel', 'moradia', 'casa', 'condominio', 'rent', 'housing'],
  },
  {
    pattern: /^insurance$/,
    synonyms: ['seguro', 'seguros', 'protecao', 'insurance'],
  },
];

/**
 * Map English Pluggy categories (including typos like "Accomodation") to the user's
 * PT-BR or EN tag names. Returns the matching `tag.name` or null if no tag fits.
 */
export function resolvePluggyCategoryHintToTagName(
  rawCategory: string | null | undefined,
  tags: readonly Pick<Tag, 'id' | 'name'>[],
): string | null {
  const normCategory = normalizeText(rawCategory);
  if (!normCategory || tags.length === 0) return null;

  const normalizedTags = tags.map((tag) => ({
    name: tag.name,
    norm: normalizeText(tag.name),
  }));

  // 1. Direct normalized exact match against user's tag names.
  for (const tag of normalizedTags) {
    if (tag.norm && tag.norm === normCategory) {
      return tag.name;
    }
  }

  // 2. Dictionary lookup from Pluggy English categories to PT-BR/EN synonyms.
  const entry = PLUGGY_CATEGORY_SYNONYMS.find((rule) => rule.pattern.test(normCategory));
  if (entry) {
    // 2a. Exact normalized synonym match (respecting synonym priority order).
    for (const syn of entry.synonyms) {
      const normSyn = normalizeText(syn);
      const exact = normalizedTags.find((tag) => tag.norm === normSyn);
      if (exact) return exact.name;
    }
    // 2b. Substring fallback for non-trivial synonyms/tags (>= 4 chars).
    for (const syn of entry.synonyms) {
      const normSyn = normalizeText(syn);
      if (normSyn.length < 4) continue;
      const partial = normalizedTags.find(
        (tag) => tag.norm.length >= 4 && (tag.norm.includes(normSyn) || normSyn.includes(tag.norm)),
      );
      if (partial) return partial.name;
    }
  }

  return null;
}

/**
 * Run an async worker over items with bounded concurrency (default 2).
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(Math.trunc(concurrency) || 1, items.length));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const current = cursor;
      cursor += 1;
      if (current >= items.length) break;
      results[current] = await worker(items[current], current);
    }
  });

  await Promise.all(runners);
  return results;
}
