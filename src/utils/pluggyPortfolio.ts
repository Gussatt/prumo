import { extractPluggyTransactionDateYmd } from './pluggyPassport';
import type { SavingsGoal, SavingsGoalTransactionInput } from './savingsGoals';

export const PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY = 'pluggy_portfolio_snapshot_v1';
export const MAX_PORTFOLIO_INVESTMENTS = 200;
export const MAX_PORTFOLIO_LOANS = 50;
export const DEFAULT_INVESTMENTS_GOAL_NAME = 'Investimentos (Open Finance)';

/**
 * Snapshot representation of an Open Finance investment.
 * All monetary fields (`balance`, `amountOriginal`, `amountWithdrawal`) are integer cents.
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
  balance: number; // finite, cents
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
 * All monetary fields (`contractAmount`, `outstandingBalance`, `nextInstallmentAmount`) are integer cents.
 */
export interface PluggyLoanSnapshotV1 {
  id: string;
  itemId: string;
  institutionName: string;
  contractName: string;
  type?: string | null;
  contractAmount?: number | null;
  outstandingBalance: number; // finite, cents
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
  totalInvestedBalance: number; // cents
  totalLoanOutstanding: number; // cents
  netWorthDelta: number; // totalInvestedBalance - totalLoanOutstanding, cents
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
  subtotalCents: number;
}

export interface ApplyInvestedToGoalResult {
  goals: SavingsGoal[];
  updatedGoal: SavingsGoal;
  created: boolean;
}

const DEFAULT_CURRENCY = 'BRL';
const FALLBACK_INSTITUTION = 'Open Finance';
const MAX_SAFE_CENTS = Number.MAX_SAFE_INTEGER;

function addSafeCents(a: number, b: number): number {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) {
    return sum > 0 ? MAX_SAFE_CENTS : -MAX_SAFE_CENTS;
  }
  return sum;
}

function toSafeReaisToCents(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const cents = Math.round(raw * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

function toSafeIntegerCents(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const cents = Math.round(raw);
  if (!Number.isSafeInteger(cents)) return null;
  return cents;
}

function toOptionalFiniteNumber(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function toOptionalNonNegativeInt(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const truncated = Math.trunc(raw);
  return truncated >= 0 ? truncated : null;
}

function toCleanString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().replace(/\s+/g, ' ');
  return trimmed.length > 0 ? trimmed : null;
}

function toOptionalDateYmd(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const ymd = extractPluggyTransactionDateYmd(raw);
  return ymd || null;
}

/**
 * Convert integer cents to decimal reais for display (`usePrivacy().formatMoney`) or `SavingsGoal` math.
 */
export function centsToReais(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Math.round(cents) / 100;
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

function buildInvestmentMirrorKey(inv: PluggyInvestmentSnapshotV1): string {
  return [
    normalizeMirrorText(inv.name),
    normalizeMirrorText(inv.issuer),
    String(inv.balance),
    inv.dueDate ?? '',
  ].join('|');
}

function buildLoanMirrorKey(loan: PluggyLoanSnapshotV1): string {
  return [
    normalizeMirrorText(loan.contractName),
    String(loan.outstandingBalance),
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
    const idKey = inv.id.trim().toLowerCase();
    if (!idKey) continue;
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
    const idKey = loan.id.trim().toLowerCase();
    if (!idKey) continue;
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

function normalizeRawInvestment(
  raw: PluggyRawInvestment,
  institutionNamesByItemId?: Record<string, string>,
): PluggyInvestmentSnapshotV1 | null {
  const id = toCleanString(raw.id);
  const itemId = toCleanString(raw.itemId)?.toLowerCase() ?? '';
  if (!id || !itemId) return null;

  const balanceCents = toSafeReaisToCents(raw.balance) ?? toSafeReaisToCents(raw.amount) ?? 0;
  const issuer = toCleanString(raw.issuer);
  const mappedInst = toCleanString(institutionNamesByItemId?.[itemId]);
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
    balance: balanceCents,
    amountOriginal: toSafeReaisToCents(raw.amountOriginal),
    amountWithdrawal: toSafeReaisToCents(raw.amountWithdrawal),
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
  const id = toCleanString(raw.id);
  const itemId = toCleanString(raw.itemId)?.toLowerCase() ?? '';
  if (!id || !itemId) return null;

  const outstandingCents = toSafeReaisToCents(raw.outstandingBalance) ?? 0;
  const mappedInst = toCleanString(institutionNamesByItemId?.[itemId]);
  const institutionName = toCleanString(raw.institutionName) ?? mappedInst ?? FALLBACK_INSTITUTION;

  return {
    id,
    itemId,
    institutionName,
    contractName: toCleanString(raw.contractName) ?? 'Loan',
    type: toCleanString(raw.type),
    contractAmount: toSafeReaisToCents(raw.contractAmount),
    outstandingBalance: outstandingCents,
    paidInstallments: toOptionalNonNegativeInt(raw.paidInstallments),
    totalInstallments: toOptionalNonNegativeInt(raw.totalInstallments),
    dueDate: toOptionalDateYmd(raw.dueDate),
    nextDueDate: toOptionalDateYmd(raw.nextDueDate),
    nextInstallmentAmount: toSafeReaisToCents(raw.nextInstallmentAmount),
    interestRatePercent: toOptionalFiniteNumber(raw.interestRatePercent),
    currencyCode: toCleanString(raw.currencyCode)?.toUpperCase() ?? DEFAULT_CURRENCY,
  };
}

/**
 * Normalize, deduplicate, cap, and aggregate a raw `sync_portfolio` payload
 * into the `pluggy_portfolio_snapshot_v1` contract using integer-cent math.
 */
export function buildPluggyPortfolioSnapshot(params: {
  investments: readonly PluggyRawInvestment[];
  loans: readonly PluggyRawLoan[];
  syncedItemCount: number;
  failedItemIds?: readonly string[];
  syncedAt?: string;
  institutionNamesByItemId?: Record<string, string>;
}): PluggyPortfolioSnapshotV1 {
  const normalizedInvs = params.investments
    .map((entry) => normalizeRawInvestment(entry, params.institutionNamesByItemId))
    .filter((entry): entry is PluggyInvestmentSnapshotV1 => entry !== null);

  const normalizedLoans = params.loans
    .map((entry) => normalizeRawLoan(entry, params.institutionNamesByItemId))
    .filter((entry): entry is PluggyLoanSnapshotV1 => entry !== null);

  const { investments, duplicateInvestmentsSkipped } = dedupePluggyInvestments(normalizedInvs);
  const { loans, duplicateLoansSkipped } = dedupePluggyLoans(normalizedLoans);

  const totalInvestedBalance = investments.reduce(
    (sum, inv) => addSafeCents(sum, inv.balance),
    0,
  );
  const totalLoanOutstanding = loans.reduce(
    (sum, loan) => addSafeCents(sum, loan.outstandingBalance),
    0,
  );
  const netWorthDelta = addSafeCents(totalInvestedBalance, -totalLoanOutstanding);

  const failedSet = new Set<string>();
  for (const id of params.failedItemIds ?? []) {
    const clean = toCleanString(id)?.toLowerCase();
    if (clean) failedSet.add(clean);
  }

  return {
    version: 1,
    syncedAt: toCleanString(params.syncedAt) ?? new Date().toISOString(),
    investments,
    loans,
    duplicateInvestmentsSkipped,
    duplicateLoansSkipped,
    totalInvestedBalance,
    totalLoanOutstanding,
    netWorthDelta,
    syncedItemCount: Math.max(0, Math.trunc(params.syncedItemCount)),
    failedItemIds: Array.from(failedSet),
  };
}

function groupInvestmentsByKey(
  investments: readonly PluggyInvestmentSnapshotV1[],
  getLabel: (inv: PluggyInvestmentSnapshotV1) => string,
): PluggyInvestmentGroup[] {
  const map = new Map<string, PluggyInvestmentGroup>();
  for (const inv of investments) {
    const label = getLabel(inv);
    const key = normalizeMirrorText(label) || 'other';
    const existing = map.get(key);
    if (existing) {
      existing.items.push(inv);
      existing.subtotalCents = addSafeCents(existing.subtotalCents, inv.balance);
    } else {
      map.set(key, {
        key,
        label,
        items: [inv],
        subtotalCents: inv.balance,
      });
    }
  }
  const groups = Array.from(map.values());
  for (const group of groups) {
    group.items.sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
  }
  groups.sort((a, b) => b.subtotalCents - a.subtotalCents || a.label.localeCompare(b.label));
  return groups;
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
  const safeCents =
    typeof totalInvested === 'number' && Number.isFinite(totalInvested) && totalInvested > 0
      ? Math.round(totalInvested * 100)
      : 0;
  const safeReais = safeCents / 100;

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
  const id = toCleanString(obj.id);
  const itemId = toCleanString(obj.itemId);
  const name = toCleanString(obj.name);
  const balance = toSafeIntegerCents(obj.balance);
  if (!id || !itemId || !name || balance === null) return null;

  return {
    id,
    itemId,
    institutionName: toCleanString(obj.institutionName) ?? FALLBACK_INSTITUTION,
    name,
    type: toCleanString(obj.type) ?? 'OTHER',
    subtype: toCleanString(obj.subtype),
    issuer: toCleanString(obj.issuer),
    code: toCleanString(obj.code),
    isin: toCleanString(obj.isin),
    balance,
    amountOriginal: toSafeIntegerCents(obj.amountOriginal),
    amountWithdrawal: toSafeIntegerCents(obj.amountWithdrawal),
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
  const id = toCleanString(obj.id);
  const itemId = toCleanString(obj.itemId);
  const contractName = toCleanString(obj.contractName);
  const outstandingBalance = toSafeIntegerCents(obj.outstandingBalance);
  if (!id || !itemId || !contractName || outstandingBalance === null) return null;

  return {
    id,
    itemId,
    institutionName: toCleanString(obj.institutionName) ?? FALLBACK_INSTITUTION,
    contractName,
    type: toCleanString(obj.type),
    contractAmount: toSafeIntegerCents(obj.contractAmount),
    outstandingBalance,
    paidInstallments: toOptionalNonNegativeInt(obj.paidInstallments),
    totalInstallments: toOptionalNonNegativeInt(obj.totalInstallments),
    dueDate: toOptionalDateYmd(obj.dueDate),
    nextDueDate: toOptionalDateYmd(obj.nextDueDate),
    nextInstallmentAmount: toSafeIntegerCents(obj.nextInstallmentAmount),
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

    const totalInvestedBalance =
      toSafeIntegerCents(obj.totalInvestedBalance) ??
      investments.reduce((sum, inv) => addSafeCents(sum, inv.balance), 0);
    const totalLoanOutstanding =
      toSafeIntegerCents(obj.totalLoanOutstanding) ??
      loans.reduce((sum, loan) => addSafeCents(sum, loan.outstandingBalance), 0);
    const netWorthDelta =
      toSafeIntegerCents(obj.netWorthDelta) ??
      addSafeCents(totalInvestedBalance, -totalLoanOutstanding);

    const failedItemIds = Array.isArray(obj.failedItemIds)
      ? obj.failedItemIds
          .map((id) => toCleanString(id)?.toLowerCase() ?? null)
          .filter((id): id is string => id !== null)
      : [];

    return {
      version: 1,
      syncedAt,
      investments,
      loans,
      duplicateInvestmentsSkipped: toOptionalNonNegativeInt(obj.duplicateInvestmentsSkipped) ?? 0,
      duplicateLoansSkipped: toOptionalNonNegativeInt(obj.duplicateLoansSkipped) ?? 0,
      totalInvestedBalance,
      totalLoanOutstanding,
      netWorthDelta,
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
