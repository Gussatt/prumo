import { extractPluggyTransactionDateYmd } from './pluggyPassport';
import type { SavingsGoal, SavingsGoalTransactionInput } from './savingsGoals';

export const PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY = 'pluggy_portfolio_snapshot_v1';
export const MAX_PORTFOLIO_INVESTMENTS = 200;
export const MAX_PORTFOLIO_LOANS = 50;
export const DEFAULT_INVESTMENTS_GOAL_NAME = 'Investimentos (Open Finance)';

/**
 * Snapshot representation of an Open Finance investment.
 * All persisted monetary fields (`balance`, `amountOriginal`, `amountWithdrawal`) are
 * finite reais rounded to 2 decimal places (integer-cent math is used internally).
 */
export interface PluggyInvestmentSnapshotV1 {
  id: string;
  itemId: string;
  institutionName: string;
  name: string;
  type: string;
  subtype?: string | null;
  issuer?: string | null;
  code?: string | null;
  isin?: string | null;
  balance: number; // finite reais rounded to 2 decimals
  amountOriginal?: number | null;
  amountWithdrawal?: number | null;
  annualRate?: number | null;
  rate?: number | null;
  rateType?: string | null;
  fixedAnnualRate?: number | null;
  dueDate?: string | null; // YYYY-MM-DD timezone-safe
  issueDate?: string | null; // YYYY-MM-DD
  status?: string | null;
  currencyCode: string; // default 'BRL'
}

/**
 * Snapshot representation of an Open Finance loan.
 * All persisted monetary fields (`contractAmount`, `outstandingBalance`, `nextInstallmentAmount`)
 * are finite reais rounded to 2 decimal places (integer-cent math is used internally).
 */
export interface PluggyLoanSnapshotV1 {
  id: string;
  itemId: string;
  institutionName: string;
  contractName: string;
  type?: string | null;
  contractAmount?: number | null;
  outstandingBalance: number; // finite reais rounded to 2 decimals
  paidInstallments?: number | null;
  totalInstallments?: number | null;
  dueDate?: string | null; // YYYY-MM-DD
  nextDueDate?: string | null; // YYYY-MM-DD
  nextInstallmentAmount?: number | null;
  interestRatePercent?: number | null;
  currencyCode: string; // default 'BRL'
}

export interface PluggyPortfolioSnapshotV1 {
  version: 1;
  syncedAt: string;
  investments: PluggyInvestmentSnapshotV1[]; // deduped, capped at 200
  loans: PluggyLoanSnapshotV1[]; // deduped, capped at 50
  duplicateInvestmentsSkipped: number;
  duplicateLoansSkipped: number;
  totalInvestedBalance: number; // reais rounded to 2 decimals
  totalLoanOutstanding: number; // reais rounded to 2 decimals
  netWorthDelta: number; // totalInvestedBalance - totalLoanOutstanding, reais rounded to 2 decimals
  syncedItemCount: number;
  failedItemIds: string[];
}

/** Raw investment row returned by `prumo-pluggy-passport` (`sync_portfolio`, monetary fields in reais). */
export interface PluggyRawInvestment {
  id: string;
  itemId: string;
  institutionName?: string | null;
  name?: string | null;
  type?: string | null;
  subtype?: string | null;
  issuer?: string | null;
  code?: string | null;
  isin?: string | null;
  balance?: number | null;
  amount?: number | null;
  amountOriginal?: number | null;
  amountWithdrawal?: number | null;
  annualRate?: number | null;
  rate?: number | null;
  rateType?: string | null;
  fixedAnnualRate?: number | null;
  dueDate?: string | null;
  issueDate?: string | null;
  status?: string | null;
  currencyCode?: string | null;
}

/** Raw loan row returned by `prumo-pluggy-passport` (`sync_portfolio`, monetary fields in reais). */
export interface PluggyRawLoan {
  id: string;
  itemId: string;
  institutionName?: string | null;
  contractName?: string | null;
  type?: string | null;
  contractAmount?: number | null;
  outstandingBalance?: number | null;
  paidInstallments?: number | null;
  totalInstallments?: number | null;
  dueDate?: string | null;
  nextDueDate?: string | null;
  nextInstallmentAmount?: number | null;
  interestRatePercent?: number | null;
  currencyCode?: string | null;
}

export interface PluggyInvestmentGroup {
  key: string;
  label: string;
  items: PluggyInvestmentSnapshotV1[];
  /** Group subtotal in reais rounded to 2 decimal places (summed via integer cents). */
  subtotal: number;
}

export interface ApplyInvestedToGoalResult {
  goals: SavingsGoal[];
  updatedGoal: SavingsGoal;
  created: boolean;
}

const DEFAULT_CURRENCY = 'BRL';
const FALLBACK_INSTITUTION = 'Open Finance';
// Largest multiple of 100 below Number.MAX_SAFE_INTEGER so dividing by 100 round-trips cleanly.
const MAX_SAFE_CENTS = Math.floor(Number.MAX_SAFE_INTEGER / 100) * 100;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function isSafeIdentifier(value: string): boolean {
  return value.length > 0 && !FORBIDDEN_KEYS.has(value.toLowerCase());
}

function addSafeCents(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    return sum > 0 ? MAX_SAFE_CENTS : -MAX_SAFE_CENTS;
  }
  if (sum > MAX_SAFE_CENTS) return MAX_SAFE_CENTS;
  if (sum < -MAX_SAFE_CENTS) return -MAX_SAFE_CENTS;
  return normalizeZero(sum);
}

function toSafeReaisToCents(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const cents = Math.round(raw * 100);
  if (!Number.isSafeInteger(cents) || Math.abs(cents) > MAX_SAFE_CENTS) return null;
  return normalizeZero(cents);
}

function toSafeReaisRounded(raw: unknown): number | null {
  const cents = toSafeReaisToCents(raw);
  if (cents === null) return null;
  return centsToReais(cents);
}

function toOptionalFiniteNumber(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return normalizeZero(raw);
}

function toOptionalNonNegativeInt(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const truncated = Math.trunc(raw);
  if (!Number.isSafeInteger(truncated) || truncated < 0) return null;
  return normalizeZero(truncated);
}

function toCleanString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  return trimmed.length > 0 ? trimmed : null;
}

function toSafeCleanId(raw: unknown): string | null {
  const cleaned = toCleanString(raw);
  if (!cleaned || !isSafeIdentifier(cleaned)) return null;
  return cleaned;
}

function toOptionalDateYmd(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ymd = extractPluggyTransactionDateYmd(raw);
  return ymd || null;
}

/**
 * Convert integer cents to decimal reais rounded to 2 decimal places (`-0` normalized to `0`).
 */
export function centsToReais(cents: number): number {
  if (typeof cents !== 'number' || !Number.isFinite(cents)) return 0;
  const rounded = Math.round(cents);
  if (!Number.isSafeInteger(rounded)) return 0;
  return normalizeZero(rounded / 100);
}

/**
 * Normalize strings for mirror-duplicate detection (lowercase, accent-stripped, collapsed spaces).
 */
export function normalizeMirrorText(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function formatBalanceKey(value: number): string {
  const cents = toSafeReaisToCents(value);
  return cents === null ? '0' : String(cents);
}

function buildInvestmentMirrorKey(inv: PluggyInvestmentSnapshotV1): string {
  return [
    normalizeMirrorText(inv.name),
    normalizeMirrorText(inv.issuer),
    formatBalanceKey(inv.balance),
    inv.dueDate ?? '',
  ].join('|');
}

function buildLoanMirrorKey(loan: PluggyLoanSnapshotV1): string {
  return [
    normalizeMirrorText(loan.contractName),
    formatBalanceKey(loan.outstandingBalance),
    loan.totalInstallments == null ? '' : String(loan.totalInstallments),
    loan.dueDate ?? '',
  ].join('|');
}

/**
 * Deduplicate investments first by `id`, then by composite mirror key
 * `(normalized name, normalized issuer, balanceCents, dueDate)`.
 * Capped at `MAX_PORTFOLIO_INVESTMENTS` (200).
 */
export function dedupePluggyInvestments(
  items: readonly PluggyInvestmentSnapshotV1[],
): { investments: PluggyInvestmentSnapshotV1[]; duplicateInvestmentsSkipped: number } {
  const seenIds = new Set<string>();
  const seenMirrors = new Set<string>();
  const out: PluggyInvestmentSnapshotV1[] = [];
  let duplicateInvestmentsSkipped = 0;

  for (const inv of items) {
    if (!inv || typeof inv !== 'object') continue;
    const idKey = typeof inv.id === 'string' ? inv.id.trim().toLowerCase() : '';
    if (!isSafeIdentifier(idKey)) continue;
    const mirrorKey = buildInvestmentMirrorKey(inv);
    if (seenIds.has(idKey) || seenMirrors.has(mirrorKey)) {
      duplicateInvestmentsSkipped += 1;
      continue;
    }
    seenIds.add(idKey);
    seenMirrors.add(mirrorKey);
    if (out.length < MAX_PORTFOLIO_INVESTMENTS) {
      out.push(inv);
    }
  }

  return { investments: out, duplicateInvestmentsSkipped };
}

/**
 * Deduplicate loans first by `id`, then by composite mirror key
 * `(normalized contractName, outstandingCents, totalInstallments, dueDate)`.
 * Capped at `MAX_PORTFOLIO_LOANS` (50).
 */
export function dedupePluggyLoans(
  items: readonly PluggyLoanSnapshotV1[],
): { loans: PluggyLoanSnapshotV1[]; duplicateLoansSkipped: number } {
  const seenIds = new Set<string>();
  const seenMirrors = new Set<string>();
  const out: PluggyLoanSnapshotV1[] = [];
  let duplicateLoansSkipped = 0;

  for (const loan of items) {
    if (!loan || typeof loan !== 'object') continue;
    const idKey = typeof loan.id === 'string' ? loan.id.trim().toLowerCase() : '';
    if (!isSafeIdentifier(idKey)) continue;
    const mirrorKey = buildLoanMirrorKey(loan);
    if (seenIds.has(idKey) || seenMirrors.has(mirrorKey)) {
      duplicateLoansSkipped += 1;
      continue;
    }
    seenIds.add(idKey);
    seenMirrors.add(mirrorKey);
    if (out.length < MAX_PORTFOLIO_LOANS) {
      out.push(loan);
    }
  }

  return { loans: out, duplicateLoansSkipped };
}

function getInstitutionOverride(
  map: Record<string, string> | undefined,
  itemId: string,
): string | null {
  if (!map || typeof map !== 'object' || !Object.prototype.hasOwnProperty.call(map, itemId)) {
    return null;
  }
  return toCleanString(map[itemId]);
}

function normalizeRawInvestment(
  raw: PluggyRawInvestment,
  institutionNamesByItemId?: Record<string, string>,
): PluggyInvestmentSnapshotV1 | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = toSafeCleanId(raw.id);
  const itemId = toSafeCleanId(raw.itemId)?.toLowerCase() ?? null;
  if (!id || !itemId) return null;

  const balance = toSafeReaisRounded(raw.balance) ?? toSafeReaisRounded(raw.amount) ?? 0;
  const issuer = toCleanString(raw.issuer);
  const mappedInst = getInstitutionOverride(institutionNamesByItemId, itemId);
  const institutionName =
    toCleanString(raw.institutionName) ?? mappedInst ?? issuer ?? FALLBACK_INSTITUTION;

  return {
    id,
    itemId,
    institutionName,
    name: toCleanString(raw.name) ?? 'Investment',
    type: (toCleanString(raw.type) ?? 'OTHER').toUpperCase(),
    subtype: toCleanString(raw.subtype),
    issuer,
    code: toCleanString(raw.code),
    isin: toCleanString(raw.isin),
    balance,
    amountOriginal: toSafeReaisRounded(raw.amountOriginal),
    amountWithdrawal: toSafeReaisRounded(raw.amountWithdrawal),
    annualRate: toOptionalFiniteNumber(raw.annualRate),
    rate: toOptionalFiniteNumber(raw.rate),
    rateType: toCleanString(raw.rateType),
    fixedAnnualRate: toOptionalFiniteNumber(raw.fixedAnnualRate),
    dueDate: toOptionalDateYmd(raw.dueDate),
    issueDate: toOptionalDateYmd(raw.issueDate),
    status: toCleanString(raw.status),
    currencyCode: toCleanString(raw.currencyCode)?.toUpperCase() ?? DEFAULT_CURRENCY,
  };
}

function normalizeRawLoan(
  raw: PluggyRawLoan,
  institutionNamesByItemId?: Record<string, string>,
): PluggyLoanSnapshotV1 | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = toSafeCleanId(raw.id);
  const itemId = toSafeCleanId(raw.itemId)?.toLowerCase() ?? null;
  if (!id || !itemId) return null;

  const outstandingBalance = toSafeReaisRounded(raw.outstandingBalance) ?? 0;
  const mappedInst = getInstitutionOverride(institutionNamesByItemId, itemId);
  const institutionName = toCleanString(raw.institutionName) ?? mappedInst ?? FALLBACK_INSTITUTION;

  return {
    id,
    itemId,
    institutionName,
    contractName: toCleanString(raw.contractName) ?? 'Loan',
    type: toCleanString(raw.type),
    contractAmount: toSafeReaisRounded(raw.contractAmount),
    outstandingBalance,
    paidInstallments: toOptionalNonNegativeInt(raw.paidInstallments),
    totalInstallments: toOptionalNonNegativeInt(raw.totalInstallments),
    dueDate: toOptionalDateYmd(raw.dueDate),
    nextDueDate: toOptionalDateYmd(raw.nextDueDate),
    nextInstallmentAmount: toSafeReaisRounded(raw.nextInstallmentAmount),
    interestRatePercent: toOptionalFiniteNumber(raw.interestRatePercent),
    currencyCode: toCleanString(raw.currencyCode)?.toUpperCase() ?? DEFAULT_CURRENCY,
  };
}

/**
 * Normalize, deduplicate, cap, and aggregate a raw `sync_portfolio` payload
 * into the `pluggy_portfolio_snapshot_v1` contract. All intermediate totals use
 * integer-cent math, and all persisted monetary fields are reais rounded to 2 decimal places.
 */
export function buildPluggyPortfolioSnapshot(params: {
  investments: readonly PluggyRawInvestment[];
  loans: readonly PluggyRawLoan[];
  syncedItemCount: number;
  failedItemIds?: readonly string[];
  syncedAt?: string;
  institutionNamesByItemId?: Record<string, string>;
}): PluggyPortfolioSnapshotV1 {
  const rawInvestments = Array.isArray(params.investments) ? params.investments : [];
  const rawLoans = Array.isArray(params.loans) ? params.loans : [];

  const normalizedInvs = rawInvestments
    .map((entry) => normalizeRawInvestment(entry, params.institutionNamesByItemId))
    .filter((entry): entry is PluggyInvestmentSnapshotV1 => entry !== null);

  const normalizedLoans = rawLoans
    .map((entry) => normalizeRawLoan(entry, params.institutionNamesByItemId))
    .filter((entry): entry is PluggyLoanSnapshotV1 => entry !== null);

  const { investments, duplicateInvestmentsSkipped } = dedupePluggyInvestments(normalizedInvs);
  const { loans, duplicateLoansSkipped } = dedupePluggyLoans(normalizedLoans);

  const totalInvestedCents = investments.reduce(
    (sum, inv) => addSafeCents(sum, toSafeReaisToCents(inv.balance) ?? 0),
    0,
  );
  const totalLoanCents = loans.reduce(
    (sum, loan) => addSafeCents(sum, toSafeReaisToCents(loan.outstandingBalance) ?? 0),
    0,
  );
  const netWorthDeltaCents = addSafeCents(totalInvestedCents, -totalLoanCents);

  const failedSet = new Set<string>();
  for (const id of params.failedItemIds ?? []) {
    const clean = toSafeCleanId(id)?.toLowerCase();
    if (clean) failedSet.add(clean);
  }

  return {
    version: 1,
    syncedAt: toCleanString(params.syncedAt) ?? new Date().toISOString(),
    investments,
    loans,
    duplicateInvestmentsSkipped,
    duplicateLoansSkipped,
    totalInvestedBalance: centsToReais(totalInvestedCents),
    totalLoanOutstanding: centsToReais(totalLoanCents),
    netWorthDelta: centsToReais(netWorthDeltaCents),
    syncedItemCount: toOptionalNonNegativeInt(params.syncedItemCount) ?? 0,
    failedItemIds: Array.from(failedSet),
  };
}

function groupInvestmentsByKey(
  investments: readonly PluggyInvestmentSnapshotV1[],
  getLabel: (inv: PluggyInvestmentSnapshotV1) => string,
): PluggyInvestmentGroup[] {
  const map = new Map<
    string,
    { key: string; label: string; items: PluggyInvestmentSnapshotV1[]; subtotalCents: number }
  >();
  for (const inv of investments) {
    const label = getLabel(inv);
    const key = normalizeMirrorText(label) || 'other';
    const invCents = toSafeReaisToCents(inv.balance) ?? 0;
    const existing = map.get(key);
    if (existing) {
      existing.items.push(inv);
      existing.subtotalCents = addSafeCents(existing.subtotalCents, invCents);
    } else {
      map.set(key, {
        key,
        label,
        items: [inv],
        subtotalCents: invCents,
      });
    }
  }
  const entries = Array.from(map.values());
  for (const entry of entries) {
    entry.items.sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
  }
  entries.sort((a, b) => b.subtotalCents - a.subtotalCents || a.label.localeCompare(b.label));
  return entries.map((entry) => ({
    key: entry.key,
    label: entry.label,
    items: entry.items,
    subtotal: centsToReais(entry.subtotalCents),
  }));
}

export function groupInvestmentsByInstitution(
  investments: readonly PluggyInvestmentSnapshotV1[],
): PluggyInvestmentGroup[] {
  return groupInvestmentsByKey(investments, (inv) => inv.institutionName || FALLBACK_INSTITUTION);
}

export function groupInvestmentsByType(
  investments: readonly PluggyInvestmentSnapshotV1[],
): PluggyInvestmentGroup[] {
  return groupInvestmentsByKey(investments, (inv) => inv.subtype || inv.type || 'OTHER');
}

/**
 * Sync an invested total (in reais, matching `SavingsGoal` units) into `savings_goals_v1`.
 * When `goalId` matches an existing goal, updates its `initialSaved`.
 * Otherwise creates `"Investimentos (Open Finance)"` with `targetAmount >= Math.max(totalInvested, 1)`.
 */
export function applyInvestedTotalToSavingsGoal(
  goals: readonly SavingsGoal[],
  goalId: string | null,
  totalInvested: number,
  options?: { newGoalId?: string; nowIso?: string; defaultName?: string },
): ApplyInvestedToGoalResult {
  const rawCents = toSafeReaisToCents(totalInvested);
  const safeCents = rawCents !== null && rawCents > 0 ? rawCents : 0;
  const safeReais = centsToReais(safeCents);

  if (goalId) {
    const idx = goals.findIndex((g) => g.id === goalId);
    if (idx !== -1) {
      const targetGoal = goals[idx];
      const updatedGoal: SavingsGoal = {
        ...targetGoal,
        initialSaved: safeReais,
      };
      const nextGoals = goals.map((g, i) => (i === idx ? updatedGoal : g));
      return { goals: nextGoals, updatedGoal, created: false };
    }
  }

  const nowIso = options?.nowIso ?? new Date().toISOString();
  const createdGoal: SavingsGoal = {
    id: options?.newGoalId ?? `open-finance-inv-${Date.now().toString(36)}`,
    name: options?.defaultName?.trim() || DEFAULT_INVESTMENTS_GOAL_NAME,
    targetAmount: Math.max(safeReais, 1),
    initialSaved: safeReais,
    tagId: null,
    color: null,
    createdAt: nowIso,
  };
  return {
    goals: [...goals, createdGoal],
    updatedGoal: createdGoal,
    created: true,
  };
}

/**
 * Count active non-virtual `savings` transactions that contribute to `goal`
 * (used to warn before overwriting `initialSaved` from Open Finance).
 */
export function countLinkedSavingsTransactions(
  goal: Pick<SavingsGoal, 'tagId'>,
  transactions: readonly SavingsGoalTransactionInput[],
): number {
  let count = 0;
  for (const tx of transactions) {
    if (!tx || tx.type !== 'savings') continue;
    if (tx.deletedAt != null) continue;
    if (tx.isOccurrence === true) continue;
    if (typeof tx.id !== 'string' || !tx.id || tx.id.startsWith('virtual-')) continue;
    if (typeof tx.amount !== 'number' || !Number.isFinite(tx.amount) || tx.amount <= 0) continue;
    if (goal.tagId && tx.tagId !== goal.tagId) continue;
    count += 1;
  }
  return count;
}

function parseSnapshotInvestment(entry: unknown): PluggyInvestmentSnapshotV1 | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const obj = entry as Record<string, unknown>;
  const id = toSafeCleanId(obj.id);
  const itemId = toSafeCleanId(obj.itemId)?.toLowerCase() ?? null;
  const name = toCleanString(obj.name);
  const balance = toSafeReaisRounded(obj.balance);
  if (!id || !itemId || !name || balance === null) return null;

  return {
    id,
    itemId,
    institutionName: toCleanString(obj.institutionName) ?? FALLBACK_INSTITUTION,
    name,
    type: (toCleanString(obj.type) ?? 'OTHER').toUpperCase(),
    subtype: toCleanString(obj.subtype),
    issuer: toCleanString(obj.issuer),
    code: toCleanString(obj.code),
    isin: toCleanString(obj.isin),
    balance,
    amountOriginal: toSafeReaisRounded(obj.amountOriginal),
    amountWithdrawal: toSafeReaisRounded(obj.amountWithdrawal),
    annualRate: toOptionalFiniteNumber(obj.annualRate),
    rate: toOptionalFiniteNumber(obj.rate),
    rateType: toCleanString(obj.rateType),
    fixedAnnualRate: toOptionalFiniteNumber(obj.fixedAnnualRate),
    dueDate: toOptionalDateYmd(obj.dueDate),
    issueDate: toOptionalDateYmd(obj.issueDate),
    status: toCleanString(obj.status),
    currencyCode: toCleanString(obj.currencyCode)?.toUpperCase() ?? DEFAULT_CURRENCY,
  };
}

function parseSnapshotLoan(entry: unknown): PluggyLoanSnapshotV1 | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const obj = entry as Record<string, unknown>;
  const id = toSafeCleanId(obj.id);
  const itemId = toSafeCleanId(obj.itemId)?.toLowerCase() ?? null;
  const contractName = toCleanString(obj.contractName);
  const outstandingBalance = toSafeReaisRounded(obj.outstandingBalance);
  if (!id || !itemId || !contractName || outstandingBalance === null) return null;

  return {
    id,
    itemId,
    institutionName: toCleanString(obj.institutionName) ?? FALLBACK_INSTITUTION,
    contractName,
    type: toCleanString(obj.type),
    contractAmount: toSafeReaisRounded(obj.contractAmount),
    outstandingBalance,
    paidInstallments: toOptionalNonNegativeInt(obj.paidInstallments),
    totalInstallments: toOptionalNonNegativeInt(obj.totalInstallments),
    dueDate: toOptionalDateYmd(obj.dueDate),
    nextDueDate: toOptionalDateYmd(obj.nextDueDate),
    nextInstallmentAmount: toSafeReaisRounded(obj.nextInstallmentAmount),
    interestRatePercent: toOptionalFiniteNumber(obj.interestRatePercent),
    currencyCode: toCleanString(obj.currencyCode)?.toUpperCase() ?? DEFAULT_CURRENCY,
  };
}

/**
 * Defensively parse a stored `pluggy_portfolio_snapshot_v1` JSON string.
 * Returns `null` on invalid JSON, wrong version, or missing required fields.
 */
export function parsePluggyPortfolioSnapshot(
  rawJson: string | null | undefined,
): PluggyPortfolioSnapshotV1 | null {
  if (!rawJson || typeof rawJson !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1) return null;
    const syncedAt = toCleanString(obj.syncedAt);
    if (!syncedAt || !Array.isArray(obj.investments) || !Array.isArray(obj.loans)) return null;

    const investments = obj.investments
      .map(parseSnapshotInvestment)
      .filter((entry): entry is PluggyInvestmentSnapshotV1 => entry !== null)
      .slice(0, MAX_PORTFOLIO_INVESTMENTS);

    const loans = obj.loans
      .map(parseSnapshotLoan)
      .filter((entry): entry is PluggyLoanSnapshotV1 => entry !== null)
      .slice(0, MAX_PORTFOLIO_LOANS);

    const computedInvestedCents = investments.reduce(
      (sum, inv) => addSafeCents(sum, toSafeReaisToCents(inv.balance) ?? 0),
      0,
    );
    const computedLoanCents = loans.reduce(
      (sum, loan) => addSafeCents(sum, toSafeReaisToCents(loan.outstandingBalance) ?? 0),
      0,
    );

    const totalInvestedCents = toSafeReaisToCents(obj.totalInvestedBalance) ?? computedInvestedCents;
    const totalLoanCents = toSafeReaisToCents(obj.totalLoanOutstanding) ?? computedLoanCents;
    const netWorthDeltaCents =
      toSafeReaisToCents(obj.netWorthDelta) ??
      addSafeCents(totalInvestedCents, -totalLoanCents);

    const failedItemIds = Array.isArray(obj.failedItemIds)
      ? obj.failedItemIds
          .map((id) => toSafeCleanId(id)?.toLowerCase() ?? null)
          .filter((id): id is string => id !== null)
      : [];

    return {
      version: 1,
      syncedAt,
      investments,
      loans,
      duplicateInvestmentsSkipped: toOptionalNonNegativeInt(obj.duplicateInvestmentsSkipped) ?? 0,
      duplicateLoansSkipped: toOptionalNonNegativeInt(obj.duplicateLoansSkipped) ?? 0,
      totalInvestedBalance: centsToReais(totalInvestedCents),
      totalLoanOutstanding: centsToReais(totalLoanCents),
      netWorthDelta: centsToReais(netWorthDeltaCents),
      syncedItemCount: toOptionalNonNegativeInt(obj.syncedItemCount) ?? 0,
      failedItemIds,
    };
  } catch {
    return null;
  }
}

export function serializePluggyPortfolioSnapshot(snapshot: PluggyPortfolioSnapshotV1): string {
  return JSON.stringify(snapshot);
}

/**
 * Format a `YYYY-MM-DD` string as `DD/MM/YYYY` without Date timezone conversion.
 */
export function formatIsoYmdDisplay(ymd: string | null | undefined): string {
  if (!ymd || typeof ymd !== 'string') return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!match) return ymd.trim();
  return `${match[3]}/${match[2]}/${match[1]}`;
}

/**
 * Format yield info for display (e.g. `100% CDI`, `IPCA + 6.0% a.a.`, `12.5% a.a.`).
 */
export function formatInvestmentYieldLabel(
  inv: Pick<PluggyInvestmentSnapshotV1, 'annualRate' | 'rate' | 'rateType' | 'fixedAnnualRate'>,
  language: 'pt' | 'en' = 'pt',
): string | null {
  const perYear = language === 'pt' ? 'a.a.' : 'p.a.';
  const fmt = (num: number) =>
    Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, '');

  const rateType = inv.rateType ? inv.rateType.toUpperCase() : null;
  const fixed =
    typeof inv.fixedAnnualRate === 'number' && Number.isFinite(inv.fixedAnnualRate)
      ? inv.fixedAnnualRate
      : null;
  const rate = typeof inv.rate === 'number' && Number.isFinite(inv.rate) ? inv.rate : null;
  const annual =
    typeof inv.annualRate === 'number' && Number.isFinite(inv.annualRate) ? inv.annualRate : null;

  if (rateType && rate !== null) {
    if (rateType.includes('IPCA') && fixed !== null) {
      return `IPCA + ${fmt(fixed)}% ${perYear}`;
    }
    return `${fmt(rate)}% ${rateType}`;
  }
  if (rateType && fixed !== null) {
    return `${rateType} + ${fmt(fixed)}% ${perYear}`;
  }
  if (annual !== null) {
    return `${fmt(annual)}% ${perYear}`;
  }
  if (fixed !== null) {
    return `${fmt(fixed)}% ${perYear}`;
  }
  return null;
}

/**
 * Compute loan installment progress clamped to [0, 1]. Returns `null` when totals are unavailable.
 */
export function computeLoanProgressRatio(
  loan: Pick<PluggyLoanSnapshotV1, 'paidInstallments' | 'totalInstallments'>,
): number | null {
  const total = loan.totalInstallments;
  const paid = loan.paidInstallments;
  if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return null;
  if (typeof paid !== 'number' || !Number.isFinite(paid) || paid < 0) return 0;
  return Math.max(0, Math.min(1, paid / total));
}
