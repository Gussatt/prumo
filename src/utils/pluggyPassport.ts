import type { CreditCard } from '../db/db';
import type {
  BankStatementParseResult,
  ParsedStatementRow,
  SkippedStatementRow,
} from './bankImport';
import { parseDateKey, toDateKey } from './dateKey';
import { formatInstallmentDescription } from './installments';
import { extractPluggyInstallmentInfo } from './pluggyInstallments';
import {
  cleanTransactionDescription,
  isCardIssuerBillPaymentText,
  type PluggyMerchantData,
  type PluggyPaymentData,
} from './transactionDescription';

export const PLUGGY_ITEMS_CONFIG_KEY = 'pluggy_passport_items_v1';
export const MAX_PLUGGY_ITEMS = 5;
export const PLUGGY_SYNC_RANGE_OPTIONS = [7, 30, 60, 90, 365] as const;
export type PluggySyncRangeDays = (typeof PLUGGY_SYNC_RANGE_OPTIONS)[number];

export interface StoredPluggyItem {
  itemId: string;
  nickname?: string;
}

export interface PluggyConnector {
  id: number;
  name: string;
  primaryColor?: string | null;
  type?: string | null;
  country?: string | null;
  imageUrl?: string | null;
}

export interface PluggyItemSummary {
  id: string;
  status: string;
  executionStatus?: string | null;
  connector?: PluggyConnector | null;
  lastUpdatedAt?: string | null;
  consentExpiresAt?: string | null;
  error?: {
    code?: string | null;
    message?: string | null;
  } | null;
}

export interface PluggyCreditData {
  level?: string | null;
  brand?: string | null;
  balanceCloseDate?: string | null;
  balanceDueDate?: string | null;
  availableCreditLimit?: number | null;
  creditLimit?: number | null;
  minimumPayment?: number | null;
}

export interface PluggyAccountSummary {
  id: string;
  itemId: string;
  type: 'BANK' | 'CREDIT';
  subtype?: string | null;
  number?: string | null;
  name: string;
  marketingName?: string | null;
  balance: number;
  currencyCode?: string | null;
  updatedAt?: string | null;
  creditData?: PluggyCreditData | null;
}

export interface PluggyCreditCardMetadata {
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  totalAmount?: number | null;
  payeeMCC?: number | null;
  purchaseDate?: string | null;
  cardNumber?: string | null;
}

export interface PluggyRawTransaction {
  id: string;
  accountId: string;
  description: string;
  descriptionRaw?: string | null;
  currencyCode?: string | null;
  amount: number;
  amountInAccountCurrency?: number | null;
  date: string;
  category?: string | null;
  type?: 'DEBIT' | 'CREDIT' | string | null;
  status?: 'PENDING' | 'POSTED' | string | null;
  operationType?: string | null;
  providerId?: string | null;
  creditCardMetadata?: PluggyCreditCardMetadata | null;
  paymentData?: PluggyPaymentData | null;
  merchant?: PluggyMerchantData | null;
}

export interface PluggyMapOptions {
  includePending?: boolean;
  defaultOutflowType?: 'daily' | 'expense' | 'credit';
  creditCardId?: string | null;
}

export interface PluggyMappedStatement {
  result: BankStatementParseResult;
  fallbackExternalIds: Record<string, string>;
  pendingSkippedCount: number;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_ONLY_REGEX = /^(\d{4}-\d{2}-\d{2})$/;
const MIDNIGHT_UTC_REGEX = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.000)?(?:Z|\+00:00)$/i;
const INSTALLMENT_SUFFIX_REGEX = /\(\s*\d{1,3}\s*\/\s*\d{1,3}\s*\)|\b\d{1,3}\s*\/\s*\d{1,3}\b/;
const BILL_PAYMENT_OP_TYPES = new Set([
  'PAGAMENTO_FATURA',
  'PAGAMENTO_CARTAO',
  'PAGAMENTO_CARTAO_CREDITO',
  'CREDIT_CARD_PAYMENT',
]);
const BILL_PAYMENT_CATEGORY_REGEX =
  /\b(?:credit\s+card\s+payment|pagamento\s+(?:de\s+)?(?:fatura|cartao))\b/;
const BILL_PAYMENT_REGEX =
  /\b(?:pagamento\s+(?:de\s+|do\s+)?(?:fatura|cartao(?:\s+de\s+credito)?)|pagto\.?\s*(?:de\s+|do\s+)?(?:fatura|cartao)|pgto\.?\s*(?:de\s+|do\s+)?(?:fatura|cartao)|pag\.?\s*(?:de\s+)?fatura|fatura\s+(?:paga|do\s+cartao|cartao|nubank|santander|itau|inter|bradesco|c6|btg|mercado\s+pago|recargapay|xp|bb|banco\s+do\s+brasil|caixa|sicoob|sicredi|picpay|pan|neon|original|next|will|digio)|deb(?:ito)?\.?\s*aut(?:omatico)?\.?\s*(?:de\s+|da\s+)?(?:fatura|cartao)|pagamento\s+efetuado.*(?:fatura|cartao|nu\s+pagamentos|nubank)|payment\s+received|credit\s+card\s+payment|card\s+bill\s+payment|pagamento\s+recebido)\b/;

const SAO_PAULO_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function isValidPluggyUuid(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return false;
  return UUID_REGEX.test(raw.trim());
}

/**
 * Deduplicate, lowercase, validate, and cap Pluggy item IDs at Pluggy Passport's
 * 5-connection personal limit.
 */
export function normalizePluggyItemIds(rawList: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of rawList) {
    if (typeof entry !== 'string') continue;
    const candidate = entry.trim().toLowerCase();
    if (!UUID_REGEX.test(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
    if (out.length >= MAX_PLUGGY_ITEMS) break;
  }
  return out;
}

export function parseStoredPluggyItems(rawJson: string | null | undefined): StoredPluggyItem[] {
  if (!rawJson || typeof rawJson !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: StoredPluggyItem[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { itemId?: unknown; nickname?: unknown };
      if (typeof obj.itemId !== 'string') continue;
      const id = obj.itemId.trim().toLowerCase();
      if (!UUID_REGEX.test(id) || seen.has(id)) continue;
      seen.add(id);
      const nickname =
        typeof obj.nickname === 'string' && obj.nickname.trim()
          ? obj.nickname.trim().slice(0, 48)
          : undefined;
      out.push(nickname ? { itemId: id, nickname } : { itemId: id });
      if (out.length >= MAX_PLUGGY_ITEMS) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function serializeStoredPluggyItems(items: readonly StoredPluggyItem[]): string {
  const normalized = parseStoredPluggyItems(JSON.stringify(items));
  return JSON.stringify(normalized);
}

/**
 * Compute inclusive YYYY-MM-DD sync window ending today (or `referenceDate`)
 * using local calendar math from `src/utils/dateKey.ts`.
 */
export function computePluggyDateRange(
  rangeDays: PluggySyncRangeDays,
  referenceDate: Date = new Date(),
): { dateFrom: string; dateTo: string } {
  const safeDays = Math.max(1, Math.min(365, Math.trunc(rangeDays)));
  const end = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
    12,
    0,
    0,
    0,
  );
  const start = new Date(end.getTime());
  start.setDate(start.getDate() - (safeDays - 1));
  return {
    dateFrom: toDateKey(start),
    dateTo: toDateKey(end),
  };
}

/**
 * Extract a timezone-safe YYYY-MM-DD key from a Pluggy transaction timestamp.
 * Date-only and exact midnight-UTC values keep their calendar date directly so
 * banks emitting `2026-12-29T00:00:00.000Z` never shift back to the 28th in BRT.
 * Non-midnight UTC timestamps convert to America/Sao_Paulo calendar day.
 */
export function extractPluggyTransactionDateYmd(isoString: string | null | undefined): string {
  if (!isoString || typeof isoString !== 'string') return '';
  const trimmed = isoString.trim();
  const dateOnlyMatch = DATE_ONLY_REGEX.exec(trimmed);
  if (dateOnlyMatch) {
    return Number.isNaN(parseDateKey(dateOnlyMatch[1]).getTime()) ? '' : dateOnlyMatch[1];
  }
  const midnightMatch = MIDNIGHT_UTC_REGEX.exec(trimmed);
  if (midnightMatch) {
    return Number.isNaN(parseDateKey(midnightMatch[1]).getTime()) ? '' : midnightMatch[1];
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    const prefix = trimmed.slice(0, 10);
    return Number.isNaN(parseDateKey(prefix).getTime()) ? '' : prefix;
  }

  const parts = SAO_PAULO_DATE_FMT.formatToParts(parsed);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) return toDateKey(parsed);
  const ymd = `${year}-${month}-${day}`;
  return Number.isNaN(parseDateKey(ymd).getTime()) ? '' : ymd;
}

/**
 * Build a stable external ID for deduplication against `imported_statement_refs`.
 * Prefers Open Finance `providerId` so reconnecting the same bank does not duplicate rows.
 */
export function buildPluggyExternalIds(tx: Pick<PluggyRawTransaction, 'id' | 'providerId'>): {
  primaryExternalId: string;
  fallbackExternalId: string;
} {
  const cleanProvider =
    typeof tx.providerId === 'string' && tx.providerId.trim() ? tx.providerId.trim() : null;
  const fallbackExternalId = `pluggy:${tx.id.trim()}`;
  const primaryExternalId = cleanProvider ? `pluggy:${cleanProvider}` : fallbackExternalId;
  return { primaryExternalId, fallbackExternalId };
}

export function isPluggyBillPayment(
  tx: Pick<PluggyRawTransaction, 'description' | 'descriptionRaw' | 'operationType' | 'category'> &
    Partial<PluggyRawTransaction>,
): boolean {
  const op = typeof tx.operationType === 'string' ? tx.operationType.trim().toUpperCase() : '';
  if (op && BILL_PAYMENT_OP_TYPES.has(op)) {
    return true;
  }
  const normCategory = (tx.category ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  if (normCategory && BILL_PAYMENT_CATEGORY_REGEX.test(normCategory)) {
    return true;
  }
  const normText = `${tx.description ?? ''} ${tx.descriptionRaw ?? ''}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  return BILL_PAYMENT_REGEX.test(normText);
}

function roundToCents(raw: number): number {
  return Math.round(raw * 100) / 100;
}

function resolveDirection(
  accountType: PluggyAccountSummary['type'],
  tx: PluggyRawTransaction,
): 'inflow' | 'outflow' {
  const normalizedType = typeof tx.type === 'string' ? tx.type.trim().toUpperCase() : '';
  if (accountType === 'CREDIT') {
    if (normalizedType === 'CREDIT') return 'inflow';
    if (normalizedType === 'DEBIT') return 'outflow';
    // On Pluggy credit card accounts, positive amounts are usually charges (outflow)
    // and negative amounts represent refunds or bill payments (inflow).
    return tx.amount < 0 ? 'inflow' : 'outflow';
  }
  if (normalizedType === 'DEBIT') return 'outflow';
  if (normalizedType === 'CREDIT') return 'inflow';
  return tx.amount < 0 ? 'outflow' : 'inflow';
}

function formatPluggyDescription(
  tx: PluggyRawTransaction,
  direction?: 'inflow' | 'outflow',
): string {
  const raw = (tx.description || tx.descriptionRaw || 'Transação').trim().replace(/\s+/g, ' ');
  const cleaned = cleanTransactionDescription(raw, {
    paymentData: tx.paymentData,
    merchant: tx.merchant,
    direction,
    categoryHint: tx.category,
  });
  const base = cleaned || raw;
  const inst = tx.creditCardMetadata?.installmentNumber;
  const total = tx.creditCardMetadata?.totalInstallments;
  if (
    typeof inst === 'number' &&
    typeof total === 'number' &&
    Number.isInteger(inst) &&
    Number.isInteger(total) &&
    total > 1 &&
    inst >= 1 &&
    inst <= total &&
    !INSTALLMENT_SUFFIX_REGEX.test(base)
  ) {
    return `${base} (${inst}/${total})`.slice(0, 140);
  }
  return base.slice(0, 140);
}

/**
 * Convert Pluggy `/v2/transactions` records into Prumo's `BankStatementParseResult`
 * so the existing auto-tagger, deduplicator, and `commitBankImport` pipeline are reused cleanly.
 */
export function mapPluggyTransactionsToStatementResult(
  account: Pick<PluggyAccountSummary, 'id' | 'type' | 'name' | 'marketingName'>,
  transactions: readonly PluggyRawTransaction[],
  options: PluggyMapOptions = {},
): PluggyMappedStatement {
  const includePending = Boolean(options.includePending);
  const rows: ParsedStatementRow[] = [];
  const skipped: SkippedStatementRow[] = [];
  const fallbackExternalIds: Record<string, string> = {};
  let pendingSkippedCount = 0;

  transactions.forEach((tx, index) => {
    const status = typeof tx.status === 'string' ? tx.status.trim().toUpperCase() : 'POSTED';
    if (!includePending && status === 'PENDING') {
      pendingSkippedCount += 1;
      return;
    }

    const dateYmd = extractPluggyTransactionDateYmd(tx.date);
    if (!dateYmd) {
      skipped.push({
        lineNumber: index + 1,
        reason: 'invalid_date',
        rawPreview: String(tx.description || tx.id || ''),
      });
      return;
    }

    const rawAmount =
      typeof tx.amountInAccountCurrency === 'number' && Number.isFinite(tx.amountInAccountCurrency)
        ? tx.amountInAccountCurrency
        : tx.amount;

    if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount)) {
      skipped.push({
        lineNumber: index + 1,
        reason: 'invalid_amount',
        rawPreview: String(tx.description || tx.id || ''),
      });
      return;
    }

    const absAmount = roundToCents(Math.abs(rawAmount));
    if (absAmount <= 0) {
      skipped.push({
        lineNumber: index + 1,
        reason: 'zero_amount',
        rawPreview: String(tx.description || tx.id || ''),
      });
      return;
    }

    const direction = resolveDirection(account.type, { ...tx, amount: rawAmount });
    const { primaryExternalId, fallbackExternalId } = buildPluggyExternalIds(tx);
    if (primaryExternalId !== fallbackExternalId) {
      fallbackExternalIds[primaryExternalId] = fallbackExternalId;
    }

    const issuerCandidate = `${tx.description ?? ''} ${tx.descriptionRaw ?? ''} ${tx.paymentData?.receiver?.name ?? ''}`;
    const isBillPayment =
      isPluggyBillPayment(tx) ||
      (account.type === 'BANK' &&
        direction === 'outflow' &&
        isCardIssuerBillPaymentText(issuerCandidate));
    const explicitType =
      account.type === 'CREDIT'
        ? direction === 'outflow'
          ? 'credit'
          : null
        : options.defaultOutflowType && direction === 'outflow'
          ? options.defaultOutflowType
          : null;

    const installmentInfo =
      account.type === 'CREDIT' && direction === 'outflow' && !isBillPayment
        ? extractPluggyInstallmentInfo(tx, dateYmd, account.id)
        : null;

    const description = installmentInfo
      ? formatInstallmentDescription(
          cleanTransactionDescription(installmentInfo.baseDescription, {
            paymentData: tx.paymentData,
            merchant: tx.merchant,
            direction,
            categoryHint: tx.category,
          }) || installmentInfo.baseDescription,
          installmentInfo.installmentNumber,
          installmentInfo.totalInstallments,
        ).slice(0, 140)
      : formatPluggyDescription(tx, direction);

    const row: ParsedStatementRow = {
      rowIndex: index,
      dateYmd,
      amount: absAmount,
      direction,
      description,
      externalId: primaryExternalId,
      categoryHint: typeof tx.category === 'string' && tx.category.trim() ? tx.category.trim() : null,
      explicitType,
      explicitCardId: account.type === 'CREDIT' ? options.creditCardId ?? null : null,
      isBillPayment,
    };

    if (installmentInfo) {
      row.installmentNumber = installmentInfo.installmentNumber;
      row.totalInstallments = installmentInfo.totalInstallments;
      row.installmentGroupKey = installmentInfo.groupKey;
      row.installmentPurchaseDateYmd = installmentInfo.purchaseDateYmd;
    }

    rows.push(row);
  });

  const bankHint = (account.marketingName || account.name || 'Pluggy Passport').trim();
  const warnings: string[] = [];
  if (pendingSkippedCount > 0) {
    warnings.push(`${pendingSkippedCount} pending skipped`);
  }

  return {
    result: {
      format: 'ofx',
      statementKind: account.type === 'CREDIT' ? 'credit_card' : 'bank',
      bankHint,
      rows,
      skipped,
      warnings,
    },
    fallbackExternalIds,
    pendingSkippedCount,
  };
}

/**
 * Compute days remaining until a Pluggy consent expires. Returns null if unknown.
 */
export function getConsentDaysRemaining(
  consentExpiresAt: string | null | undefined,
  referenceDate: Date = new Date(),
): number | null {
  if (!consentExpiresAt || typeof consentExpiresAt !== 'string') return null;
  const expiresMs = new Date(consentExpiresAt).getTime();
  if (Number.isNaN(expiresMs)) return null;
  const diffMs = expiresMs - referenceDate.getTime();
  return Math.ceil(diffMs / 86_400_000);
}

/**
 * Suggest the closest existing Prumo CreditCard for a Pluggy credit card account.
 */
export function suggestCreditCardForPluggyAccount(
  account: Pick<PluggyAccountSummary, 'type' | 'name' | 'marketingName' | 'number' | 'creditData'>,
  creditCards: readonly Pick<CreditCard, 'id' | 'name'>[],
): string | null {
  if (account.type !== 'CREDIT' || creditCards.length === 0) return null;
  if (creditCards.length === 1) return creditCards[0].id;

  const haystack = [
    account.marketingName,
    account.name,
    account.creditData?.brand,
    account.creditData?.level,
    account.number,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const last4Match = /\b(\d{4})\b/.exec(account.number ?? '');
  const last4 = last4Match ? last4Match[1] : null;

  let bestId: string | null = null;
  let bestScore = 0;

  for (const card of creditCards) {
    const nameLower = card.name.toLowerCase();
    const tokens = nameLower.split(/[^a-z0-9]+/).filter((tok) => tok.length >= 3);
    let score = 0;
    if (last4 && nameLower.includes(last4)) score += 10;
    if (haystack.includes(nameLower) && nameLower.length >= 3) score += 8;
    for (const tok of tokens) {
      if (haystack.includes(tok)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestId = card.id;
    }
  }

  return bestScore >= 2 ? bestId : null;
}
