import { parseDateKey } from './dateKey';
import { formatCurrency } from './format';

export type PluggyAiLanguage = 'pt' | 'en';

export type BankSnapshotFocus =
  | 'banks'
  | 'investments'
  | 'cards'
  | 'loans'
  | 'outside_prumo'
  | 'overview';

export const PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY = 'pluggy_accounts_snapshot_v1';
export const PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY = 'pluggy_portfolio_snapshot_v1';

export interface PluggyCreditDataForAi {
  availableCreditLimit?: number | null;
  creditLimit?: number | null;
  balanceDueDate?: string | null;
  minimumPayment?: number | null;
  balanceCloseDate?: string | null;
}

export interface PluggyAccountEntryForAi {
  id?: string;
  itemId?: string;
  inferredBankName?: string;
  type?: string;
  subtype?: string;
  number?: string;
  name?: string;
  marketingName?: string;
  balance: number;
  currencyCode?: string;
  creditData?: PluggyCreditDataForAi | null;
}

export interface PluggyAccountsSnapshotForAi {
  version: 1;
  syncedAt: string | null;
  accounts: PluggyAccountEntryForAi[];
  duplicateItemIds: string[];
  totalBankBalance: number;
  totalCreditBalance: number;
  totalCreditLimit: number;
  totalAvailableCreditLimit: number;
}

export interface PluggyInvestmentEntryForAi {
  id?: string;
  itemId?: string;
  institutionName?: string;
  name?: string;
  type?: string;
  balance: number;
}

export interface PluggyLoanEntryForAi {
  id?: string;
  itemId?: string;
  institutionName?: string;
  contractName?: string;
  outstandingBalance: number;
  paidInstallments?: number | null;
  totalInstallments?: number | null;
  nextDueDate?: string | null;
  nextInstallmentAmount?: number | null;
}

export interface PluggyPortfolioSnapshotForAi {
  version: 1;
  syncedAt: string | null;
  investments: PluggyInvestmentEntryForAi[];
  loans: PluggyLoanEntryForAi[];
  duplicateInvestmentsSkipped: number;
  duplicateLoansSkipped: number;
  totalInvestedBalance: number;
  totalLoanOutstanding: number;
  netWorthDelta: number;
  syncedItemCount: number;
  failedItemIds: string[];
}

export interface AiBankAccountItem {
  bankName: string;
  label: string;
  balance: number;
}

export interface AiBankCreditCardItem {
  bankName: string;
  label: string;
  balance: number;
  availableCreditLimit: number;
  creditLimit: number;
  balanceDueDate: string | null;
}

export interface AiBankInstitutionItem {
  name: string;
  balance: number;
}

export interface AiBankLoanItem {
  institutionName: string;
  contractName: string;
  outstandingBalance: number;
  paidInstallments: number | null;
  totalInstallments: number | null;
  nextDueDate: string | null;
  nextInstallmentAmount: number | null;
}

/**
 * Sanitized, PII-free bank snapshot summary safe for UI cards, deterministic replies,
 * and optional LLM prompt context. Never contains account numbers, UUIDs, or itemIds.
 */
export interface AiBankSnapshotSummary {
  syncedAt: string | null;
  hasAccountsData: boolean;
  hasPortfolioData: boolean;
  duplicateItemsExcluded: number;
  duplicateEntriesExcluded: number;
  bankAccounts: AiBankAccountItem[];
  creditCards: AiBankCreditCardItem[];
  topInstitutions: AiBankInstitutionItem[];
  loans: AiBankLoanItem[];
  totalBankBalance: number;
  totalCreditBalance: number;
  totalCreditLimit: number;
  totalAvailableCreditLimit: number;
  totalInvestedBalance: number;
  investmentCount: number;
  totalLoanOutstanding: number;
  loanCount: number;
  netLiquidCash: number;
  totalNetWorth: number;
  prumoProjectedBalance: number | null;
  outsidePrumoDelta: number | null;
}

const VALID_FOCUS_SET = new Set<BankSnapshotFocus>([
  'banks',
  'investments',
  'cards',
  'loans',
  'outside_prumo',
  'overview',
]);

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const COMPACT_HEX_ID_RE =
  /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{16,}\b/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const CPF_CNPJ_RE =
  /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b|\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g;
const ACCT_HINT_RE =
  /\b(?:ag(?:[eê]ncia)?|conta(?:\s+corrente)?|cc|acct|account|final|n[uú]mero|n[°º]\.?)\s*[:#]?\s*[\d*xX•.-]+/gi;
const MASKED_DIGITS_RE =
  /[*•]{2,}\s*[\d*•xX.-]*|[xX]{2,}\s*\d[\d*•xX.-]*|\b[xX]{4,}\b/g;
const LONG_DIGITS_RE = /\b\d{4,}(?:[-/]\d+)+\b|\b\d{5,}\b/g;
const BIDI_OVERRIDE_RE = /[\u202A-\u202E\u2066-\u2069]/g;
const EM_EN_DASH_RE = /[—–]/g;

function stripControlAndBidiChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    out += input[i];
  }
  return out.replace(BIDI_OVERRIDE_RE, '');
}

function normalizeText(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function toOptionalFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function toSafeCentsOrNull(value: unknown): number | null {
  const num = toOptionalFiniteNumber(value);
  if (num === null) return null;
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return cents === 0 ? 0 : cents;
}

function toCents(value: unknown): number {
  return toSafeCentsOrNull(value) ?? 0;
}

function toFiniteNumber(value: unknown): number {
  const num = toOptionalFiniteNumber(value);
  if (num === null) return 0;
  return num === 0 ? 0 : num;
}

function toNonNegativeIntOrNull(value: unknown): number | null {
  const num = toOptionalFiniteNumber(value);
  if (num === null || num < 0 || !Number.isSafeInteger(Math.floor(num))) return null;
  return Math.floor(num);
}

function centsToAmount(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return cents / 100;
}

function safeAddCents(a: number, b: number): number {
  const sum = a + b;
  if (Number.isSafeInteger(sum)) return sum === 0 ? 0 : sum;
  if (sum > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  if (sum < Number.MIN_SAFE_INTEGER) return Number.MIN_SAFE_INTEGER;
  return a;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeSafeLabel(raw: unknown, fallback: string, maxLen = 48): string {
  if (typeof raw !== 'string') return fallback;
  let cleaned = stripControlAndBidiChars(raw.replace(/[\r\n\t]+/g, ' '))
    .replace(EM_EN_DASH_RE, '-')
    .replace(UUID_RE, ' ')
    .replace(COMPACT_HEX_ID_RE, ' ')
    .replace(EMAIL_RE, ' ')
    .replace(CPF_CNPJ_RE, ' ')
    .replace(ACCT_HINT_RE, ' ')
    .replace(MASKED_DIGITS_RE, ' ')
    .replace(LONG_DIGITS_RE, ' ')
    .replace(/[()[\]{}]+/g, ' ')
    .replace(/\s*[-:|/]+\s*$/g, '')
    .replace(/^\s*[-:|/]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return fallback;
  if (cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen).trim();
  }
  return cleaned || fallback;
}

function sanitizeIsoDateOnly(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
  if (!match) return null;
  const parsed = parseDateKey(match[1]);
  return Number.isNaN(parsed.getTime()) ? null : match[1];
}

function sanitizeSyncedAt(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return sanitizeIsoDateOnly(trimmed);
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? trimmed : null;
}

function normalizeIdKey(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Defensive inline parser for `pluggy_accounts_snapshot_v1`.
 * Returns `null` when JSON is missing, invalid, or has the wrong schema version.
 */
export function parseAccountsSnapshotForAi(
  rawJson: string | null | undefined,
): PluggyAccountsSnapshotForAi | null {
  if (typeof rawJson !== 'string') return null;
  const trimmed = rawJson.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || parsed.version !== 1) return null;

  const rawAccounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
  const accounts: PluggyAccountEntryForAi[] = [];

  for (const entry of rawAccounts) {
    if (!isRecord(entry)) continue;
    const balanceCents = toSafeCentsOrNull(entry.balance);
    if (balanceCents === null) continue;
    const balance = centsToAmount(balanceCents);

    let creditData: PluggyCreditDataForAi | null = null;
    if (isRecord(entry.creditData)) {
      creditData = {
        availableCreditLimit: toOptionalFiniteNumber(entry.creditData.availableCreditLimit),
        creditLimit: toOptionalFiniteNumber(entry.creditData.creditLimit),
        balanceDueDate: sanitizeIsoDateOnly(entry.creditData.balanceDueDate),
        minimumPayment: toOptionalFiniteNumber(entry.creditData.minimumPayment),
        balanceCloseDate: sanitizeIsoDateOnly(entry.creditData.balanceCloseDate),
      };
    }

    accounts.push({
      id: typeof entry.id === 'string' ? entry.id : undefined,
      itemId: typeof entry.itemId === 'string' ? entry.itemId : undefined,
      inferredBankName:
        typeof entry.inferredBankName === 'string' ? entry.inferredBankName : undefined,
      type: typeof entry.type === 'string' ? entry.type : undefined,
      subtype: typeof entry.subtype === 'string' ? entry.subtype : undefined,
      number: typeof entry.number === 'string' ? entry.number : undefined,
      name: typeof entry.name === 'string' ? entry.name : undefined,
      marketingName:
        typeof entry.marketingName === 'string' ? entry.marketingName : undefined,
      balance,
      currencyCode: typeof entry.currencyCode === 'string' ? entry.currencyCode : undefined,
      creditData,
    });
  }

  const duplicateItemIds: string[] = Array.isArray(parsed.duplicateItemIds)
    ? parsed.duplicateItemIds
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : [];

  return {
    version: 1,
    syncedAt: sanitizeSyncedAt(parsed.syncedAt),
    accounts,
    duplicateItemIds,
    totalBankBalance: toFiniteNumber(parsed.totalBankBalance),
    totalCreditBalance: toFiniteNumber(parsed.totalCreditBalance),
    totalCreditLimit: toFiniteNumber(parsed.totalCreditLimit),
    totalAvailableCreditLimit: toFiniteNumber(parsed.totalAvailableCreditLimit),
  };
}

/**
 * Defensive inline parser for `pluggy_portfolio_snapshot_v1`.
 * Returns `null` when JSON is missing, invalid, or has the wrong schema version.
 */
export function parsePortfolioSnapshotForAi(
  rawJson: string | null | undefined,
): PluggyPortfolioSnapshotForAi | null {
  if (typeof rawJson !== 'string') return null;
  const trimmed = rawJson.trim();
  if (!trimmed) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || parsed.version !== 1) return null;

  const rawInvestments = Array.isArray(parsed.investments) ? parsed.investments : [];
  const investments: PluggyInvestmentEntryForAi[] = [];
  for (const entry of rawInvestments) {
    if (!isRecord(entry)) continue;
    const balanceCents = toSafeCentsOrNull(entry.balance);
    if (balanceCents === null) continue;
    const balance = centsToAmount(balanceCents);
    investments.push({
      id: typeof entry.id === 'string' ? entry.id : undefined,
      itemId: typeof entry.itemId === 'string' ? entry.itemId : undefined,
      institutionName:
        typeof entry.institutionName === 'string' ? entry.institutionName : undefined,
      name: typeof entry.name === 'string' ? entry.name : undefined,
      type: typeof entry.type === 'string' ? entry.type : undefined,
      balance,
    });
  }

  const rawLoans = Array.isArray(parsed.loans) ? parsed.loans : [];
  const loans: PluggyLoanEntryForAi[] = [];
  for (const entry of rawLoans) {
    if (!isRecord(entry)) continue;
    const outstandingCents = toSafeCentsOrNull(entry.outstandingBalance);
    if (outstandingCents === null) continue;
    const outstandingBalance = centsToAmount(outstandingCents);
    loans.push({
      id: typeof entry.id === 'string' ? entry.id : undefined,
      itemId: typeof entry.itemId === 'string' ? entry.itemId : undefined,
      institutionName:
        typeof entry.institutionName === 'string' ? entry.institutionName : undefined,
      contractName: typeof entry.contractName === 'string' ? entry.contractName : undefined,
      outstandingBalance,
      paidInstallments: toNonNegativeIntOrNull(entry.paidInstallments),
      totalInstallments: toNonNegativeIntOrNull(entry.totalInstallments),
      nextDueDate: sanitizeIsoDateOnly(entry.nextDueDate),
      nextInstallmentAmount: toOptionalFiniteNumber(entry.nextInstallmentAmount),
    });
  }

  const failedItemIds: string[] = Array.isArray(parsed.failedItemIds)
    ? parsed.failedItemIds
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim())
    : [];

  return {
    version: 1,
    syncedAt: sanitizeSyncedAt(parsed.syncedAt),
    investments,
    loans,
    duplicateInvestmentsSkipped: Math.max(
      0,
      toNonNegativeIntOrNull(parsed.duplicateInvestmentsSkipped) ?? 0,
    ),
    duplicateLoansSkipped: Math.max(
      0,
      toNonNegativeIntOrNull(parsed.duplicateLoansSkipped) ?? 0,
    ),
    totalInvestedBalance: toFiniteNumber(parsed.totalInvestedBalance),
    totalLoanOutstanding: toFiniteNumber(parsed.totalLoanOutstanding),
    netWorthDelta: toFiniteNumber(parsed.netWorthDelta),
    syncedItemCount: Math.max(0, toNonNegativeIntOrNull(parsed.syncedItemCount) ?? 0),
    failedItemIds,
  };
}

function pickMostRecentIso(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  const msA = Date.parse(a);
  const msB = Date.parse(b);
  if (!Number.isFinite(msA)) return b;
  if (!Number.isFinite(msB)) return a;
  return msB >= msA ? b : a;
}

function defaultAccountLabel(account: PluggyAccountEntryForAi): string {
  const subtype = (account.subtype || '').toUpperCase();
  const type = (account.type || '').toUpperCase();
  if (type === 'CREDIT') return 'Cartão';
  if (subtype === 'SAVINGS_ACCOUNT') return 'Poupança';
  if (subtype === 'CHECKING_ACCOUNT') return 'Conta corrente';
  return 'Conta';
}

/**
 * Build a PII-free summary from accounts + portfolio snapshots, excluding any
 * entries belonging to `duplicateItemIds`. Uses integer-cent math throughout.
 */
export function buildBankSnapshotSummary(
  accountsSnap: PluggyAccountsSnapshotForAi | null | undefined,
  portfolioSnap: PluggyPortfolioSnapshotForAi | null | undefined,
  prumoProjectedBalance?: number | null,
): AiBankSnapshotSummary {
  const duplicateSet = new Set<string>();
  for (const rawId of accountsSnap?.duplicateItemIds ?? []) {
    const key = normalizeIdKey(rawId);
    if (key) duplicateSet.add(key);
  }

  const duplicateItemsExcluded = duplicateSet.size;
  let duplicateEntriesExcluded = 0;
  const bankAccounts: AiBankAccountItem[] = [];
  const creditCards: AiBankCreditCardItem[] = [];

  let totalBankCents = 0;
  let totalCreditCents = 0;
  let totalCreditLimitCents = 0;
  let totalAvailableCreditCents = 0;

  if (accountsSnap) {
    if (accountsSnap.accounts.length > 0) {
      for (const acc of accountsSnap.accounts) {
        const itemKey = normalizeIdKey(acc.itemId);
        if (itemKey && duplicateSet.has(itemKey)) {
          continue;
        }
        const typeUpper = (acc.type || '').toUpperCase();
        const bankName = sanitizeSafeLabel(acc.inferredBankName, 'Banco', 36);
        const labelCandidate = acc.marketingName || acc.name;
        const label = sanitizeSafeLabel(labelCandidate, defaultAccountLabel(acc), 44);
        const balCents = toCents(acc.balance);

        if (typeUpper === 'CREDIT') {
          const limitCents = Math.max(0, toCents(acc.creditData?.creditLimit));
          const availCents = Math.max(0, toCents(acc.creditData?.availableCreditLimit));
          totalCreditCents = safeAddCents(totalCreditCents, balCents);
          totalCreditLimitCents = safeAddCents(totalCreditLimitCents, limitCents);
          totalAvailableCreditCents = safeAddCents(totalAvailableCreditCents, availCents);
          creditCards.push({
            bankName,
            label,
            balance: centsToAmount(balCents),
            availableCreditLimit: centsToAmount(availCents),
            creditLimit: centsToAmount(limitCents),
            balanceDueDate: sanitizeIsoDateOnly(acc.creditData?.balanceDueDate),
          });
        } else {
          totalBankCents = safeAddCents(totalBankCents, balCents);
          bankAccounts.push({
            bankName,
            label,
            balance: centsToAmount(balCents),
          });
        }
      }
    } else if (duplicateSet.size === 0) {
      totalBankCents = toCents(accountsSnap.totalBankBalance);
      totalCreditCents = toCents(accountsSnap.totalCreditBalance);
      totalCreditLimitCents = Math.max(0, toCents(accountsSnap.totalCreditLimit));
      totalAvailableCreditCents = Math.max(0, toCents(accountsSnap.totalAvailableCreditLimit));
    }
  }

  bankAccounts.sort((a, b) => b.balance - a.balance);
  creditCards.sort((a, b) => b.availableCreditLimit - a.availableCreditLimit);

  let totalInvestedCents = 0;
  let investmentCount = 0;
  const institutionCentsMap = new Map<string, { display: string; cents: number }>();

  let totalLoanCents = 0;
  const loans: AiBankLoanItem[] = [];

  if (portfolioSnap) {
    const rawEntriesSkipped =
      portfolioSnap.duplicateInvestmentsSkipped + portfolioSnap.duplicateLoansSkipped;
    duplicateEntriesExcluded = Number.isSafeInteger(rawEntriesSkipped)
      ? Math.max(0, rawEntriesSkipped)
      : Number.MAX_SAFE_INTEGER;

    if (portfolioSnap.investments.length > 0) {
      for (const inv of portfolioSnap.investments) {
        const itemKey = normalizeIdKey(inv.itemId);
        if (itemKey && duplicateSet.has(itemKey)) {
          continue;
        }
        const balCents = toCents(inv.balance);
        totalInvestedCents = safeAddCents(totalInvestedCents, balCents);
        investmentCount += 1;

        const instName = sanitizeSafeLabel(inv.institutionName, 'Instituição', 40);
        const instKey = normalizeText(instName) || 'instituicao';
        const existing = institutionCentsMap.get(instKey);
        if (existing) {
          existing.cents = safeAddCents(existing.cents, balCents);
        } else {
          institutionCentsMap.set(instKey, { display: instName, cents: balCents });
        }
      }
    } else if (duplicateSet.size === 0) {
      totalInvestedCents = toCents(portfolioSnap.totalInvestedBalance);
    }

    if (portfolioSnap.loans.length > 0) {
      for (const loan of portfolioSnap.loans) {
        const itemKey = normalizeIdKey(loan.itemId);
        if (itemKey && duplicateSet.has(itemKey)) {
          continue;
        }
        const outCents = Math.max(0, toCents(loan.outstandingBalance));
        totalLoanCents = safeAddCents(totalLoanCents, outCents);
        const nextAmtCents =
          loan.nextInstallmentAmount !== null && loan.nextInstallmentAmount !== undefined
            ? Math.max(0, toCents(loan.nextInstallmentAmount))
            : null;

        loans.push({
          institutionName: sanitizeSafeLabel(loan.institutionName, 'Instituição', 36),
          contractName: sanitizeSafeLabel(loan.contractName, 'Empréstimo', 44),
          outstandingBalance: centsToAmount(outCents),
          paidInstallments: toNonNegativeIntOrNull(loan.paidInstallments),
          totalInstallments: toNonNegativeIntOrNull(loan.totalInstallments),
          nextDueDate: sanitizeIsoDateOnly(loan.nextDueDate),
          nextInstallmentAmount: nextAmtCents !== null ? centsToAmount(nextAmtCents) : null,
        });
      }
    } else if (duplicateSet.size === 0) {
      totalLoanCents = Math.max(0, toCents(portfolioSnap.totalLoanOutstanding));
    }
  }

  loans.sort((a, b) => b.outstandingBalance - a.outstandingBalance);

  const topInstitutions: AiBankInstitutionItem[] = Array.from(institutionCentsMap.values())
    .sort((a, b) => b.cents - a.cents)
    .slice(0, 5)
    .map((entry) => ({
      name: entry.display,
      balance: centsToAmount(entry.cents),
    }));

  const netLiquidCashCents = safeAddCents(totalBankCents, -totalCreditCents);
  const totalNetWorthCents = safeAddCents(
    safeAddCents(netLiquidCashCents, totalInvestedCents),
    -totalLoanCents,
  );

  const prumoProjectedCents =
    typeof prumoProjectedBalance === 'number'
      ? toSafeCentsOrNull(prumoProjectedBalance)
      : null;
  const outsidePrumoDeltaCents =
    prumoProjectedCents !== null
      ? safeAddCents(totalNetWorthCents, -prumoProjectedCents)
      : null;

  return {
    syncedAt: pickMostRecentIso(accountsSnap?.syncedAt ?? null, portfolioSnap?.syncedAt ?? null),
    hasAccountsData: Boolean(accountsSnap),
    hasPortfolioData: Boolean(portfolioSnap),
    duplicateItemsExcluded,
    duplicateEntriesExcluded,
    bankAccounts,
    creditCards,
    topInstitutions,
    loans,
    totalBankBalance: centsToAmount(totalBankCents),
    totalCreditBalance: centsToAmount(totalCreditCents),
    totalCreditLimit: centsToAmount(totalCreditLimitCents),
    totalAvailableCreditLimit: centsToAmount(totalAvailableCreditCents),
    totalInvestedBalance: centsToAmount(totalInvestedCents),
    investmentCount,
    totalLoanOutstanding: centsToAmount(totalLoanCents),
    loanCount: loans.length,
    netLiquidCash: centsToAmount(netLiquidCashCents),
    totalNetWorth: centsToAmount(totalNetWorthCents),
    prumoProjectedBalance:
      prumoProjectedCents !== null ? centsToAmount(prumoProjectedCents) : null,
    outsidePrumoDelta:
      outsidePrumoDeltaCents !== null ? centsToAmount(outsidePrumoDeltaCents) : null,
  };
}

export function isValidBankSnapshotFocus(value: unknown): value is BankSnapshotFocus {
  return typeof value === 'string' && VALID_FOCUS_SET.has(value as BankSnapshotFocus);
}

/**
 * Detect which Open Finance bank snapshot topic the user is asking about (PT-BR & EN).
 * Returns `null` for ordinary purchase logging, settings, and unrelated queries.
 */
export function detectBankSnapshotFocus(query: string): BankSnapshotFocus | null {
  const norm = normalizeText(query);
  if (!norm) return null;

  // Never intercept purchase logging statements like "gastei 50 no cartao" or "investi 200 hoje"
  if (
    /\b(?:gastei|comprei|paguei|quitei|recebi|guardei|spent|bought|paid|received|saved)\b/.test(
      norm,
    )
  ) {
    return null;
  }
  if (/\binvesti\s+(?:r\$\s*|\$\s*)?\d/.test(norm)) {
    return null;
  }

  // 1. Outside Prumo comparison
  if (
    /\b(?:fora\s+do\s+prumo|fora\s+do\s+app|outside\s+prumo|outside\s+the\s+app|saldo\s+real\s+vs\s+prumo|real\s+vs\s+prumo|diferenca\s+(?:entre\s+)?(?:bancos?|open\s+finance)\s+(?:e|vs)\s+prumo)\b/.test(
      norm,
    )
  ) {
    return 'outside_prumo';
  }

  // 2. Loans / financing
  if (
    /\b(?:emprestimo|emprestimos|financiamento|financiamentos|saldo\s+devedor|parcelas?\s+do\s+emprestimo|my\s+loans?|loan\s+balance|how\s+is\s+my\s+loan|how\s+are\s+my\s+loans|outstanding\s+(?:loan|debt)|financing)\b/.test(
      norm,
    )
  ) {
    return 'loans';
  }

  // 3. Credit card limits / balances
  if (
    /\b(?:limite\s+(?:livre|disponivel|dos?\s+(?:meus?\s+)?cart(?:ao|oes)|de\s+credito|no\s+cartao)|meus\s+cartoes|saldo\s+dos?\s+(?:meus?\s+)?cart(?:ao|oes)|fatura\s+dos?\s+cartoes?|available\s+(?:credit\s+)?limit|credit\s+card\s+limit|card\s+limits?|credit\s+card\s+balances?|how\s+much\s+limit)\b/.test(
      norm,
    )
  ) {
    return 'cards';
  }

  // 4. Investments / portfolio
  if (
    /\b(?:quanto\s+(?:eu\s+)?tenho\s+investid[oa]|meus\s+investimentos|saldo\s+investido|total\s+investido|carteira\s+de\s+investimentos|investimentos\s+no\s+banco|how\s+much\s+(?:do\s+i\s+have\s+)?invested|my\s+investments|investment\s+balance|total\s+invested|portfolio\s+balance|my\s+portfolio)\b/.test(
      norm,
    )
  ) {
    return 'investments';
  }

  // 5. Real bank balances
  if (
    /\b(?:saldo\s+real|saldo\s+nos?\s+bancos?|saldo\s+bancario|quanto\s+(?:eu\s+)?tenho\s+nos?\s+bancos?|quanto\s+dinheiro\s+(?:eu\s+)?tenho\s+nos?\s+bancos?|minhas\s+contas\s+bancarias|contas\s+no\s+open\s+finance|real\s+bank\s+balance|bank\s+balances?|how\s+much\s+(?:money\s+)?(?:do\s+i\s+have\s+)?in\s+(?:my\s+)?banks?|my\s+bank\s+accounts?|checking\s+balance)\b/.test(
      norm,
    )
  ) {
    return 'banks';
  }

  // 6. General Open Finance / net worth overview
  if (
    /\b(?:open\s+finance|pluggy|meu\s+patrimonio|patrimonio\s+total|patrimonio\s+liquido|resumo\s+bancario|resumo\s+open\s+finance|total\s+net\s+worth|my\s+net\s+worth|net\s+worth|bank\s+overview|bank\s+summary)\b/.test(
      norm,
    )
  ) {
    return 'overview';
  }

  return null;
}

/**
 * Deterministic bilingual reply grounded strictly in `summary`.
 * Concise, zero em dashes, zero PII.
 */
export function formatBankSnapshotReply(
  summary: AiBankSnapshotSummary,
  focus: BankSnapshotFocus,
  lang: PluggyAiLanguage = 'pt',
): string {
  const money = (value: number) => formatCurrency(value, lang);

  if (focus === 'banks') {
    const bankNames = summary.bankAccounts
      .slice(0, 3)
      .map((acc) => `${acc.bankName} (${money(acc.balance)})`)
      .join(', ');
    if (lang === 'en') {
      const detail = bankNames ? ` Main accounts: ${bankNames}.` : '';
      return `Real bank balance: ${money(summary.totalBankBalance)} (net cash after cards: ${money(summary.netLiquidCash)}).${detail}`;
    }
    const detail = bankNames ? ` Principais contas: ${bankNames}.` : '';
    return `Saldo real nos bancos: ${money(summary.totalBankBalance)} (caixa líquido após cartões: ${money(summary.netLiquidCash)}).${detail}`;
  }

  if (focus === 'investments') {
    const topInst = summary.topInstitutions
      .slice(0, 3)
      .map((inst) => `${inst.name} (${money(inst.balance)})`)
      .join(', ');
    if (lang === 'en') {
      if (summary.totalInvestedBalance <= 0 && summary.investmentCount === 0) {
        return 'No investments found in your latest local Open Finance snapshot.';
      }
      const detail = topInst ? ` Top institutions: ${topInst}.` : '';
      return `Total invested: ${money(summary.totalInvestedBalance)} across ${summary.investmentCount} position(s).${detail}`;
    }
    if (summary.totalInvestedBalance <= 0 && summary.investmentCount === 0) {
      return 'Nenhum investimento encontrado no seu último snapshot local do Open Finance.';
    }
    const detail = topInst ? ` Principais instituições: ${topInst}.` : '';
    return `Total investido: ${money(summary.totalInvestedBalance)} em ${summary.investmentCount} posição(ões).${detail}`;
  }

  if (focus === 'cards') {
    const topCards = summary.creditCards
      .slice(0, 3)
      .map((c) => `${c.bankName} (${money(c.availableCreditLimit)})`)
      .join(', ');
    if (lang === 'en') {
      if (summary.creditCards.length === 0 && summary.totalCreditLimit <= 0) {
        return 'No credit cards found in your latest local Open Finance snapshot.';
      }
      const detail = topCards ? ` Available by card: ${topCards}.` : '';
      return `Available credit limit: ${money(summary.totalAvailableCreditLimit)} of ${money(summary.totalCreditLimit)} (current balance: ${money(summary.totalCreditBalance)}).${detail}`;
    }
    if (summary.creditCards.length === 0 && summary.totalCreditLimit <= 0) {
      return 'Nenhum cartão encontrado no seu último snapshot local do Open Finance.';
    }
    const detail = topCards ? ` Livre por cartão: ${topCards}.` : '';
    return `Limite livre nos cartões: ${money(summary.totalAvailableCreditLimit)} de ${money(summary.totalCreditLimit)} (fatura atual: ${money(summary.totalCreditBalance)}).${detail}`;
  }

  if (focus === 'loans') {
    if (summary.loanCount === 0 && summary.totalLoanOutstanding <= 0) {
      return lang === 'en'
        ? 'No active loans found in your latest local Open Finance snapshot.'
        : 'Nenhum empréstimo ativo encontrado no seu último snapshot local do Open Finance.';
    }
    const primary = summary.loans[0];
    if (primary) {
      const instProgress =
        primary.paidInstallments !== null && primary.totalInstallments !== null
          ? lang === 'en'
            ? ` (${primary.paidInstallments}/${primary.totalInstallments} installments paid)`
            : ` (${primary.paidInstallments}/${primary.totalInstallments} parcelas pagas)`
          : '';
      const nextPart =
        primary.nextInstallmentAmount !== null && primary.nextDueDate
          ? lang === 'en'
            ? ` Next installment: ${money(primary.nextInstallmentAmount)} on ${primary.nextDueDate}.`
            : ` Próxima parcela: ${money(primary.nextInstallmentAmount)} em ${primary.nextDueDate}.`
          : '';
      if (lang === 'en') {
        return `Outstanding loans: ${money(summary.totalLoanOutstanding)} across ${summary.loanCount} contract(s). Main: ${primary.institutionName} ${primary.contractName}${instProgress}.${nextPart}`;
      }
      return `Saldo devedor em empréstimos: ${money(summary.totalLoanOutstanding)} em ${summary.loanCount} contrato(s). Principal: ${primary.institutionName} ${primary.contractName}${instProgress}.${nextPart}`;
    }
    return lang === 'en'
      ? `Outstanding loans: ${money(summary.totalLoanOutstanding)}.`
      : `Saldo devedor em empréstimos: ${money(summary.totalLoanOutstanding)}.`;
  }

  if (focus === 'outside_prumo') {
    if (summary.outsidePrumoDelta === null || summary.prumoProjectedBalance === null) {
      return lang === 'en'
        ? `Total net worth in Open Finance: ${money(summary.totalNetWorth)} (banks ${money(summary.totalBankBalance)}, investments ${money(summary.totalInvestedBalance)}).`
        : `Patrimônio líquido no Open Finance: ${money(summary.totalNetWorth)} (bancos ${money(summary.totalBankBalance)}, investimentos ${money(summary.totalInvestedBalance)}).`;
    }
    if (lang === 'en') {
      return `Outside Prumo (Open Finance net worth minus Prumo projection): ${money(summary.outsidePrumoDelta)}. Open Finance net worth is ${money(summary.totalNetWorth)} vs ${money(summary.prumoProjectedBalance)} projected in Prumo.`;
    }
    return `Fora do Prumo (patrimônio Open Finance menos projeção do Prumo): ${money(summary.outsidePrumoDelta)}. Patrimônio Open Finance de ${money(summary.totalNetWorth)} contra ${money(summary.prumoProjectedBalance)} projetados no Prumo.`;
  }

  if (lang === 'en') {
    return `Open Finance snapshot: banks ${money(summary.totalBankBalance)}, invested ${money(summary.totalInvestedBalance)}, credit balance ${money(summary.totalCreditBalance)}, loans ${money(summary.totalLoanOutstanding)}. Net worth: ${money(summary.totalNetWorth)}.`;
  }
  return `Resumo Open Finance: bancos ${money(summary.totalBankBalance)}, investido ${money(summary.totalInvestedBalance)}, cartões ${money(summary.totalCreditBalance)}, empréstimos ${money(summary.totalLoanOutstanding)}. Patrimônio líquido: ${money(summary.totalNetWorth)}.`;
}

export const MAX_BANK_PROMPT_BLOCK_CHARS = 1500;

interface PromptListSection {
  prefix: string;
  items: string[];
  separator: string;
  omitted: number;
}

function formatPromptListLine(section: PromptListSection): string {
  if (section.items.length === 0) {
    return section.omitted > 0
      ? `${section.prefix}: (+${section.omitted} more).`
      : `${section.prefix}: (none).`;
  }
  const suffix = section.omitted > 0 ? ` (+${section.omitted} more)` : '';
  return `${section.prefix}: ${section.items.join(section.separator)}${suffix}.`;
}

/**
 * Compact, strictly PII-free system prompt block appended only for the owner when
 * local Open Finance snapshots exist. Never includes itemIds, accountIds, or numbers.
 * Gracefully truncates trailing list items so total length never exceeds `maxChars`.
 */
export function buildBankSnapshotPromptBlock(
  summary: AiBankSnapshotSummary,
  maxChars = MAX_BANK_PROMPT_BLOCK_CHARS,
): string {
  const safeMaxChars =
    Number.isFinite(maxChars) && maxChars > 0
      ? Math.floor(maxChars)
      : MAX_BANK_PROMPT_BLOCK_CHARS;

  const outsidePart =
    summary.outsidePrumoDelta !== null
      ? `, outsidePrumoDelta=${summary.outsidePrumoDelta.toFixed(2)}`
      : '';
  const header = `Snapshot Open Finance (local, PII-free): banksTotal=${summary.totalBankBalance.toFixed(2)}, creditBalance=${summary.totalCreditBalance.toFixed(2)}, creditAvailable=${summary.totalAvailableCreditLimit.toFixed(2)}/${summary.totalCreditLimit.toFixed(2)}, invested=${summary.totalInvestedBalance.toFixed(2)} (${summary.investmentCount}), loans=${summary.totalLoanOutstanding.toFixed(2)} (${summary.loanCount}), netLiquidCash=${summary.netLiquidCash.toFixed(2)}, netWorth=${summary.totalNetWorth.toFixed(2)}${outsidePart}.`;

  const bankItemsAll = summary.bankAccounts
    .slice(0, 5)
    .map((a) => `${sanitizeSafeLabel(a.bankName, 'Bank', 32)}=${a.balance.toFixed(2)}`);
  const cardItemsAll = summary.creditCards
    .slice(0, 5)
    .map(
      (c) =>
        `${sanitizeSafeLabel(c.bankName, 'Card', 32)} avail=${c.availableCreditLimit.toFixed(2)}/limit=${c.creditLimit.toFixed(2)} bal=${c.balance.toFixed(2)}`,
    );
  const instItemsAll = summary.topInstitutions
    .slice(0, 5)
    .map((i) => `${sanitizeSafeLabel(i.name, 'Institution', 32)}=${i.balance.toFixed(2)}`);
  const loanItemsAll = summary.loans.slice(0, 4).map((l) => {
    const prog =
      l.paidInstallments !== null && l.totalInstallments !== null
        ? ` ${l.paidInstallments}/${l.totalInstallments}`
        : '';
    return `${sanitizeSafeLabel(l.institutionName, 'Bank', 28)} ${sanitizeSafeLabel(l.contractName, 'Loan', 28)}=${l.outstandingBalance.toFixed(2)}${prog}`;
  });

  const sections: PromptListSection[] = [
    {
      prefix: 'Open Finance banks',
      items: bankItemsAll,
      separator: ', ',
      omitted: Math.max(0, summary.bankAccounts.length - bankItemsAll.length),
    },
    {
      prefix: 'Open Finance cards',
      items: cardItemsAll,
      separator: '; ',
      omitted: Math.max(0, summary.creditCards.length - cardItemsAll.length),
    },
    {
      prefix: 'Open Finance top investment institutions',
      items: instItemsAll,
      separator: ', ',
      omitted: Math.max(0, summary.topInstitutions.length - instItemsAll.length),
    },
    {
      prefix: 'Open Finance loans',
      items: loanItemsAll,
      separator: '; ',
      omitted: Math.max(0, summary.loans.length - loanItemsAll.length),
    },
  ];

  const render = () => [header, ...sections.map(formatPromptListLine)].join('\n');

  let result = render();
  while (result.length > safeMaxChars) {
    let target: PromptListSection | null = null;
    let longestLen = -1;
    for (const section of sections) {
      if (section.items.length === 0) continue;
      const lineLen = formatPromptListLine(section).length;
      if (lineLen > longestLen) {
        longestLen = lineLen;
        target = section;
      }
    }
    if (!target) {
      break;
    }
    target.items.pop();
    target.omitted += 1;
    result = render();
  }

  if (result.length <= safeMaxChars) {
    return result;
  }
  return header.length <= safeMaxChars ? header : header.slice(0, safeMaxChars).trimEnd();
}
