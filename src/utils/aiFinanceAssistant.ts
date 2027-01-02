import {
  addDays,
  differenceInCalendarDays,
  endOfMonth,
  getDaysInMonth,
  startOfMonth,
  subMonths,
} from 'date-fns';
import type {
  BudgetCategory,
  CreditCard,
  Tag,
  TagKeyword,
  Transaction,
} from '../db/db';
import { findMatchingTagId } from './autoTag';
import { calculateBillSplit, formatSplitNote } from './billSplit';
import { calculateDailyBudget } from './budgetCalc';
import { applyCreditCardCycles, computeCardStatementBreakdown } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { formatCurrency } from './format';
import { stripInstallmentSuffix } from './installments';
import { parsePastedReceiptText } from './receiptTextParser';
import { calculateOpeningBalance, expandRecurringTransactions } from './recurrence';
import {
  parseAiReceiptResponse,
  parseFlexibleAmount,
  parseQuickTextPurchase,
  resolveTagAndCard,
  type ExtractedPurchaseItem,
} from './telegramReceipt';
import {
  buildBankSnapshotPromptBlock,
  detectBankSnapshotFocus,
  formatBankSnapshotReply,
  isValidBankSnapshotFocus,
  MAX_BANK_PROMPT_BLOCK_CHARS,
  type AiBankSnapshotSummary,
  type BankSnapshotFocus,
} from './pluggyAiContext';
import type { AgentTurnSummary } from './aiAgentTools';
import { aggregateUpcomingBills, makeBillConfirmationKey } from './upcomingBills';

export type AiLanguage = 'pt' | 'en';
export type AiTransactionType = Transaction['type'];

export interface AiAssistantContext {
  transactions: readonly Transaction[];
  tags: readonly Tag[];
  tagKeywords: readonly TagKeyword[];
  creditCards: readonly CreditCard[];
  budgetCategories?: readonly BudgetCategory[];
  tagBudgetsByTagId?: Record<string, number>;
  dailyTarget?: number;
  startingBalance?: number;
  todayYmd?: string;
  language?: AiLanguage;
  confirmedBillKeys?: Readonly<Record<string, string>> | ReadonlySet<string>;
  bankContext?: AiBankSnapshotSummary | null;
}

export type AiSettingChange =
  | { key: 'theme'; value: 'light' | 'dark' }
  | { key: 'colorScheme'; value: 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha' }
  | { key: 'language'; value: 'pt' | 'en' }
  | { key: 'privacy'; value: boolean }
  | { key: 'dailyDivisor'; value: 28 | 30 | 31 }
  | { key: 'compactDays'; value: boolean }
  | { key: 'userName'; value: string }
  | { key: 'tagBudget'; tagId: string; tagName: string; limit: number };

export type AiAssistantIntent =
  | 'add_purchase'
  | 'safe_to_spend'
  | 'spending_breakdown'
  | 'confirm_bill_paid'
  | 'change_setting'
  | 'bank_snapshot'
  | 'agent_actions'
  | 'undo'
  | 'help';

export interface AiTransactionDraft {
  id: string;
  description: string;
  amount: number;
  type: AiTransactionType;
  date: string;
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  installments: number | null;
  isRecurring: boolean;
  recurringFrequency?: Transaction['recurringFrequency'];
  splitNote?: string | null;
  sourceBillId?: string | null;
  confidence: 'high' | 'medium' | 'low';
}

export interface TomorrowSpendSimulation {
  spendToday: number;
  remainingToday: number;
  tomorrowAllowance: number;
}

export type SafeToSpendStatus = 'comfortable' | 'tight' | 'over';

export interface SafeToSpendBaseline {
  dailyTarget: number;
  spentToday: number;
  safeToSpendToday: number;
  daysRemainingInMonth: number;
  daysRemainingAfterToday: number;
  projectedMonthEndBalance: number;
}

export interface SafeToSpendSummary extends SafeToSpendBaseline {
  todayYmd: string;
  monthKey: string;
  upcomingBillsRemainingTotal: number;
  upcomingBillsCount: number;
  currentMonthIncome: number;
  currentMonthOutflow: number;
  safeToSpendTomorrow: number;
  status: SafeToSpendStatus;
  simulateTomorrowAfterSpend: (extraSpendToday: number) => TomorrowSpendSimulation;
}

export interface TagSpendingItem {
  tagId: string | null;
  name: string;
  color: string | null;
  amount: number;
  sharePercent: number;
  count: number;
  budgetLimit: number | null;
  budgetPercent: number | null;
  overBudget: boolean;
}

export interface MerchantSpendingItem {
  name: string;
  amount: number;
  count: number;
}

export interface SpendingBreakdownSummary {
  monthKey: string;
  totalSpent: number;
  previousMonthSpent: number;
  deltaPercent: number | null;
  topTags: TagSpendingItem[];
  topMerchants: MerchantSpendingItem[];
  overBudgetTags: TagSpendingItem[];
}

export interface BillPaymentCandidate {
  id: string;
  sourceBillId: string;
  kind: 'recurring' | 'card_due' | 'installment';
  title: string;
  amount: number;
  dueDateKey: string;
  daysUntil: number;
  overdue: boolean;
  score: number;
  draft: AiTransactionDraft;
}

export interface BillPaymentMatchResult {
  matched: boolean;
  query: string;
  bestMatch: BillPaymentCandidate | null;
  candidates: BillPaymentCandidate[];
}

export interface AiAssistantReply {
  intent: AiAssistantIntent;
  message: string;
  drafts: AiTransactionDraft[];
  safeToSpend?: SafeToSpendSummary;
  spendingBreakdown?: SpendingBreakdownSummary;
  billMatch?: BillPaymentMatchResult;
  simulation?: TomorrowSpendSimulation;
  settingChanges?: AiSettingChange[];
  bankSnapshot?: AiBankSnapshotSummary;
  bankSnapshotFocus?: BankSnapshotFocus;
  agentSummary?: AgentTurnSummary;
  requiresConfirmation: boolean;
}

const VALID_INTENTS = new Set<AiAssistantIntent>([
  'add_purchase',
  'safe_to_spend',
  'spending_breakdown',
  'confirm_bill_paid',
  'change_setting',
  'bank_snapshot',
  'agent_actions',
  'undo',
  'help',
]);

const VALID_TYPES = new Set<AiTransactionType>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

const VALID_FREQUENCIES = new Set<NonNullable<Transaction['recurringFrequency']>>([
  'daily',
  'weekly',
  'monthly',
  'yearly',
]);

const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const SPLIT_NOTE_STRIP_RE =
  /\s*\[(?:div\.|split)\s+(?:(?:\d+\/\d+|\d+(?:[.,]\d+)?%)\s+(?:de|of)\s+[^\]\n]+|[^\]\n]*R\$\s*\d[^\]\n]*)\]\s*/gi;

function normalizeText(value: string): string {
  return (value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function getLang(ctx: AiAssistantContext): AiLanguage {
  return ctx.language === 'en' ? 'en' : 'pt';
}

const MAX_SAFE_AMOUNT = 9_999_999_999.99;

function toCents(value: unknown): number {
  if (typeof value === 'boolean' || value === null || value === undefined || value === '') {
    return 0;
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const cents = Math.round(num * 100);
  return Number.isSafeInteger(cents) ? cents : 0;
}

function toPositiveCents(value: unknown): number {
  const cents = toCents(value);
  return cents > 0 ? cents : 0;
}

function safeAddCents(a: number, b: number): number {
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : a;
}

function centsToAmount(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return cents / 100;
}

/**
 * Guard around telegramReceipt.parseFlexibleAmount that rejects tiny sub-cent
 * decimals like "0.004"/"0,004" (which upstream can misread as thousands),
 * negative values, scientific notation, and out-of-range amounts.
 */
function parseSafeAmount(raw: unknown): number | null {
  if (typeof raw === 'string') {
    const compact = raw.replace(/R\$/gi, '').replace(/\s+/g, '');
    if (!compact) return null;
    if (/^-?0[.,]\d{3,}$/.test(compact)) return null;
    if (compact.startsWith('-') || /^\d+(?:[.,]\d+)?e[+-]?\d+$/i.test(compact)) {
      return null;
    }
    if (/^\d+[.,]\d{4,}$/.test(compact)) {
      const decimal = Number(compact.replace(',', '.'));
      if (!Number.isFinite(decimal) || decimal <= 0 || decimal > MAX_SAFE_AMOUNT) return null;
      const rounded = Math.round(decimal * 100) / 100;
      return rounded > 0 ? rounded : null;
    }
  }
  const parsed = parseFlexibleAmount(raw);
  if (parsed === null || !Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_SAFE_AMOUNT) {
    return null;
  }
  const rounded = Math.round(parsed * 100) / 100;
  const cents = Math.round(rounded * 100);
  return rounded > 0 && Number.isSafeInteger(cents) ? rounded : null;
}

function resolveAnchorDate(todayYmd?: string): Date {
  if (todayYmd) {
    const parsed = parseDateKey(todayYmd.trim().slice(0, 10));
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return toLocalNoonDate(new Date());
}

function getActiveBaseTransactions(transactions: readonly Transaction[]): Transaction[] {
  const result: Transaction[] = [];
  for (const tx of transactions ?? []) {
    if (!tx || tx.deletedAt != null) continue;
    if (typeof tx.id === 'string') {
      if (tx.id.startsWith('virtual-') || tx.id.includes('__occ_')) {
        continue;
      }
    }
    result.push(tx);
  }
  return result;
}

function getActiveCreditCards(creditCards: readonly CreditCard[]): CreditCard[] {
  return (creditCards ?? []).filter((c) => c != null && c.deletedAt == null);
}

function isSpendingOutflowType(type: Transaction['type']): boolean {
  return type === 'daily' || type === 'expense' || type === 'credit';
}

function isCashOutflowType(type: Transaction['type']): boolean {
  return type === 'daily' || type === 'expense' || type === 'credit' || type === 'savings';
}

function capitalizeFirst(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function hasMonetaryAmount(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return false;

  const currencyMatches = Array.from(
    trimmed.matchAll(/R\$\s*(-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|-?\d+(?:[.,]\d+)?)/gi),
  );
  for (const match of currencyMatches) {
    if (parseSafeAmount(match[1]) !== null) {
      return true;
    }
  }

  const withoutCurrencyInstDates = trimmed
    .replace(/R\$\s*-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?(?![\d.,])/gi, ' ')
    .replace(/R\$\s*-?\d+(?:[.,]\d+)?(?![\d.,])/gi, ' ')
    .replace(/\b\d{1,2}x\b/gi, ' ')
    .replace(/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const matches = withoutCurrencyInstDates.match(
    /(?:^|\s)(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d+)?)(?=\s|$|[.,;!?])/g,
  );
  if (!matches || matches.length === 0) return false;
  for (const token of matches) {
    if (parseSafeAmount(token.trim()) !== null) {
      return true;
    }
  }
  return false;
}

function isPureModifierSegment(segment: string): boolean {
  const norm = normalizeText(segment);
  if (!norm) return true;
  if (/^\d{1,2}\s*x$/.test(norm)) return true;
  return (
    /^(?:no\s+cartao|no\s+credito|cartao|credito|credit|debito|pix|dinheiro|todo\s+mes|mensal|semanal|anual|hoje|ontem|today|yesterday)(?:\s+.*)?$/.test(
      norm,
    ) && !hasMonetaryAmount(segment)
  );
}

/**
 * Split compound purchase sentences into individual purchase clauses while
 * keeping compound item names (e.g. "Pão e Queijo 25", "Arroz, feijão e carne 120")
 * and decimal commas (e.g. "32,50") intact.
 */
export function splitCompoundPurchaseText(text: string): string[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return [];

  // Split into alternating [part, separator, part, separator, ...]
  // Comma separator requires whitespace after it so Brazilian decimals like "32,50" are never split.
  const SEP_RE = /(\s*;\s*|\s*\n+\s*|,\s+|\s+(?:e|and)\s+)/i;
  const tokens = trimmed.split(SEP_RE).filter((t) => t.length > 0);

  const parts: string[] = [];
  const seps: string[] = [];
  for (const tok of tokens) {
    if (SEP_RE.test(tok) && parts.length > seps.length) {
      seps.push(tok);
    } else if (parts.length === seps.length) {
      parts.push(tok.trim());
    } else {
      parts[parts.length - 1] = `${parts[parts.length - 1]}${tok}`.trim();
    }
  }

  if (parts.length <= 1) {
    return [trimmed];
  }

  const amountFlags = parts.map((p) => hasMonetaryAmount(p));
  const amountCount = amountFlags.filter(Boolean).length;
  if (amountCount <= 1) {
    return [trimmed];
  }

  const merged: string[] = [];
  let pendingPrefix = '';

  for (let i = 0; i < parts.length; i += 1) {
    const rawPart = parts[i];
    const part =
      i > 0 && /,\s*/.test(seps[i - 1] ?? '')
        ? rawPart.replace(/^(?:e|and)\s+/i, '').trim()
        : rawPart;
    const hasAmt = amountFlags[i];
    const sepBefore = i > 0 ? seps[i - 1] : '';
    const hasFutureAmount = amountFlags.slice(i + 1).some(Boolean);

    if (!hasAmt) {
      if (merged.length > 0 && (!hasFutureAmount || isPureModifierSegment(part))) {
        merged[merged.length - 1] = `${merged[merged.length - 1]}${sepBefore}${part}`.trim();
      } else {
        pendingPrefix = pendingPrefix
          ? `${pendingPrefix}${sepBefore}${part}`.trim()
          : part;
      }
      continue;
    }

    if (pendingPrefix) {
      const prevSep = i > 0 ? seps[i - 1] : ' ';
      merged.push(`${pendingPrefix}${prevSep}${part}`.trim());
      pendingPrefix = '';
    } else {
      merged.push(part);
    }
  }

  if (pendingPrefix) {
    if (merged.length > 0) {
      merged[merged.length - 1] = `${merged[merged.length - 1]} ${pendingPrefix}`.trim();
    } else {
      merged.push(pendingPrefix);
    }
  }

  return merged.filter((item) => item.length > 0);
}

/**
 * Simulate remaining allowance today and projected daily allowance tomorrow
 * if the user spends `extraSpendToday` more today.
 */
export function simulateTomorrowAfterSpend(
  extraSpendToday: number,
  baseline: SafeToSpendBaseline | AiAssistantContext,
): TomorrowSpendSimulation {
  const safeBaseline: SafeToSpendBaseline =
    'transactions' in baseline ? computeSafeToSpendToday(baseline) : baseline;

  const extraCents = Math.max(0, toPositiveCents(extraSpendToday));
  const safeTodayCents = Math.max(0, toCents(safeBaseline.safeToSpendToday));
  const dailyTargetCents = Math.max(0, toCents(safeBaseline.dailyTarget));
  const spentTodayCents = Math.max(0, toCents(safeBaseline.spentToday));

  const rawDaysRemaining = Number(safeBaseline.daysRemainingInMonth);
  const daysRemaining = Number.isFinite(rawDaysRemaining)
    ? Math.max(1, Math.min(31, Math.floor(rawDaysRemaining)))
    : 1;
  const rawDaysAfter = Number(safeBaseline.daysRemainingAfterToday);
  const daysAfterToday = Number.isFinite(rawDaysAfter)
    ? Math.max(0, Math.min(30, Math.floor(rawDaysAfter)))
    : 0;

  const remainingTodayCents = Math.max(0, safeTodayCents - extraCents);

  let tomorrowAllowanceCents: number;
  if (daysAfterToday === 0) {
    const totalTodayCents = safeAddCents(spentTodayCents, extraCents);
    const overspendTodayCents = Math.max(0, totalTodayCents - dailyTargetCents);
    tomorrowAllowanceCents = Math.max(0, dailyTargetCents - overspendTodayCents);
  } else if (dailyTargetCents > 0) {
    const totalBudgetCents = dailyTargetCents * daysRemaining;
    if (!Number.isSafeInteger(totalBudgetCents)) {
      tomorrowAllowanceCents = 0;
    } else {
      const remainingPoolCents = totalBudgetCents - spentTodayCents - extraCents;
      tomorrowAllowanceCents = Math.max(0, Math.round(remainingPoolCents / daysAfterToday));
    }
  } else {
    const remainingMonthBalanceCents = toCents(safeBaseline.projectedMonthEndBalance) - extraCents;
    tomorrowAllowanceCents = Math.max(0, Math.round(remainingMonthBalanceCents / daysAfterToday));
  }

  return {
    spendToday: centsToAmount(extraCents),
    remainingToday: centsToAmount(remainingTodayCents),
    tomorrowAllowance: centsToAmount(tomorrowAllowanceCents),
  };
}

/**
 * Compute timezone-safe Safe-to-Spend metrics for today and tomorrow.
 */
export function computeSafeToSpendToday(ctx: AiAssistantContext): SafeToSpendSummary {
  const anchorDate = resolveAnchorDate(ctx.todayYmd);
  const todayYmd = toDateKey(anchorDate);
  const monthKey = todayYmd.slice(0, 7);

  const monthStart = toLocalNoonDate(startOfMonth(anchorDate));
  const monthEnd = toLocalNoonDate(endOfMonth(anchorDate));
  const monthStartKey = toDateKey(monthStart);
  const monthEndKey = toDateKey(monthEnd);
  const daysInMonth = getDaysInMonth(anchorDate);
  const daysRemainingInMonth = Math.max(1, daysInMonth - anchorDate.getDate() + 1);
  const daysRemainingAfterToday = Math.max(0, daysRemainingInMonth - 1);

  const activeTxs = getActiveBaseTransactions(ctx.transactions).filter(
    (tx) => toPositiveCents(tx.amount) > 0,
  );
  const activeCards = getActiveCreditCards(ctx.creditCards);

  // Upcoming bills due from today through end of month (computed first to prevent
  // double-counting bills due today in both spentToday and upcomingBillsRemainingTotal).
  const upcomingSummary = aggregateUpcomingBills({
    transactions: activeTxs,
    creditCards: activeCards,
    today: anchorDate,
    windowDays: daysRemainingAfterToday,
    confirmedBillKeys: ctx.confirmedBillKeys,
  });
  const upcomingBillsRemainingTotalCents = toPositiveCents(upcomingSummary.totalAmount);
  const upcomingBillsCount = upcomingSummary.items.filter(
    (item) => toPositiveCents(item.amount) > 0,
  ).length;
  const upcomingDueTodaySourceIds = new Set<string>();
  for (const item of upcomingSummary.items) {
    if (
      item.dueDateKey === todayYmd &&
      item.sourceId &&
      toPositiveCents(item.amount) > 0 &&
      (item.kind === 'recurring' || item.kind === 'installment')
    ) {
      upcomingDueTodaySourceIds.add(item.sourceId);
    }
  }

  // Today's actual spending (based on transaction date, before cycle shifting),
  // excluding unpaid recurring/installment bills due today that are already in Contas restantes.
  const todayExpanded = expandRecurringTransactions(activeTxs, anchorDate, anchorDate);
  let spentTodayCents = 0;
  for (const tx of todayExpanded) {
    if (!isSpendingOutflowType(tx.type)) continue;
    if (getDateKey(tx.date) !== todayYmd) continue;
    if (
      tx.sourceId && upcomingDueTodaySourceIds.has(tx.sourceId)
    ) {
      continue;
    }
    spentTodayCents = safeAddCents(spentTodayCents, toPositiveCents(tx.amount));
  }

  // Monthly cashflow projection (with credit card cycle shifting aligned with ledgerEngine)
  const shiftedTxs = applyCreditCardCycles(activeTxs, activeCards);
  const openingBaseCents = toCents(ctx.startingBalance ?? 0);
  const priorBalanceCents = toCents(calculateOpeningBalance(shiftedTxs, monthStart));
  const monthExpanded = expandRecurringTransactions(shiftedTxs, monthStart, monthEnd);

  let currentMonthIncomeCents = 0;
  let currentMonthOutflowCents = 0;
  let spentTodayInMonthCents = 0;

  for (const tx of monthExpanded) {
    const txKey = getDateKey(tx.date);
    if (!txKey || txKey < monthStartKey || txKey > monthEndKey) continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;
    if (tx.type === 'income') {
      currentMonthIncomeCents = safeAddCents(currentMonthIncomeCents, cents);
    } else if (isCashOutflowType(tx.type)) {
      currentMonthOutflowCents = safeAddCents(currentMonthOutflowCents, cents);
      if (txKey === todayYmd && isSpendingOutflowType(tx.type)) {
        if (!(tx.sourceId && upcomingDueTodaySourceIds.has(tx.sourceId))) {
          spentTodayInMonthCents = safeAddCents(spentTodayInMonthCents, cents);
        }
      }
    }
  }

  const rawProjectedCents =
    openingBaseCents + priorBalanceCents + currentMonthIncomeCents - currentMonthOutflowCents;
  const projectedMonthEndBalanceCents = Number.isSafeInteger(rawProjectedCents)
    ? rawProjectedCents
    : 0;

  // Daily target: explicit ctx.dailyTarget > active budgetCategories > derived from month balance
  let explicitDailyTargetCents = 0;
  if (typeof ctx.dailyTarget === 'number' && Number.isFinite(ctx.dailyTarget) && ctx.dailyTarget > 0) {
    explicitDailyTargetCents = toPositiveCents(ctx.dailyTarget);
  } else if (ctx.budgetCategories && ctx.budgetCategories.length > 0) {
    const activeBudgets = ctx.budgetCategories.filter(
      (cat) => cat != null && cat.deletedAt == null && toPositiveCents(cat.monthlyAmount) > 0,
    );
    if (activeBudgets.length > 0) {
      const calc = calculateDailyBudget(activeBudgets, daysInMonth);
      explicitDailyTargetCents = toPositiveCents(calc.daily);
    }
  }

  let dailyTargetCents: number;
  let safeToSpendTodayCents: number;

  if (explicitDailyTargetCents > 0) {
    dailyTargetCents = explicitDailyTargetCents;
    safeToSpendTodayCents = Math.max(0, dailyTargetCents - spentTodayCents);
  } else {
    // Only add back today's spending that was already deducted from currentMonthOutflowCents
    // so credit card charges shifted into next month do not artificially inflate today's pool.
    const discretionaryPoolCents = Math.max(
      0,
      safeAddCents(projectedMonthEndBalanceCents, spentTodayInMonthCents),
    );
    dailyTargetCents = Math.round(discretionaryPoolCents / daysRemainingInMonth);
    safeToSpendTodayCents = Math.max(0, dailyTargetCents - spentTodayCents);
  }

  const baseline: SafeToSpendBaseline = {
    dailyTarget: centsToAmount(dailyTargetCents),
    spentToday: centsToAmount(spentTodayCents),
    safeToSpendToday: centsToAmount(safeToSpendTodayCents),
    daysRemainingInMonth,
    daysRemainingAfterToday,
    projectedMonthEndBalance: centsToAmount(projectedMonthEndBalanceCents),
  };

  const simZero = simulateTomorrowAfterSpend(0, baseline);

  let status: SafeToSpendStatus;
  if (safeToSpendTodayCents === 0 || spentTodayCents > dailyTargetCents) {
    status = 'over';
  } else if (dailyTargetCents > 0 && safeToSpendTodayCents <= Math.round(dailyTargetCents * 0.25)) {
    status = 'tight';
  } else {
    status = 'comfortable';
  }

  return {
    todayYmd,
    monthKey,
    daysRemainingInMonth,
    daysRemainingAfterToday,
    spentToday: baseline.spentToday,
    dailyTarget: baseline.dailyTarget,
    upcomingBillsRemainingTotal: centsToAmount(upcomingBillsRemainingTotalCents),
    upcomingBillsCount,
    currentMonthIncome: centsToAmount(currentMonthIncomeCents),
    currentMonthOutflow: centsToAmount(currentMonthOutflowCents),
    projectedMonthEndBalance: baseline.projectedMonthEndBalance,
    safeToSpendToday: baseline.safeToSpendToday,
    safeToSpendTomorrow: simZero.tomorrowAllowance,
    status,
    simulateTomorrowAfterSpend: (extraSpendToday: number) =>
      simulateTomorrowAfterSpend(extraSpendToday, baseline),
  };
}

function normalizeMerchantKey(raw: string): { key: string; display: string } | null {
  let clean = (raw || '').trim();
  clean = stripInstallmentSuffix(clean);
  clean = clean.replace(SPLIT_NOTE_STRIP_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return null;
  }
  const key = normalizeText(clean);
  if (!key) {
    return null;
  }
  return {
    key,
    display: clean,
  };
}

/**
 * Compute monthly spending breakdown by top tags (with optional budget cap checks),
 * top normalized merchants, and month-over-month delta.
 */
export function computeSpendingBreakdown(
  ctx: AiAssistantContext,
  monthKey?: string,
): SpendingBreakdownSummary {
  const lang = getLang(ctx);
  const anchor = resolveAnchorDate(ctx.todayYmd);
  const targetAnchor =
    monthKey && MONTH_KEY_RE.test(monthKey.trim())
      ? parseDateKey(`${monthKey.trim()}-01`)
      : anchor;

  const monthStart = toLocalNoonDate(startOfMonth(targetAnchor));
  const monthEnd = toLocalNoonDate(endOfMonth(monthStart));
  const resolvedMonthKey = toDateKey(monthStart).slice(0, 7);

  const prevMonthStart = toLocalNoonDate(startOfMonth(subMonths(monthStart, 1)));
  const prevMonthEnd = toLocalNoonDate(endOfMonth(prevMonthStart));

  const activeTxs = getActiveBaseTransactions(ctx.transactions);
  const currentExpanded = expandRecurringTransactions(activeTxs, monthStart, monthEnd);
  const prevExpanded = expandRecurringTransactions(activeTxs, prevMonthStart, prevMonthEnd);

  const tagById = new Map<string, Tag>();
  for (const tag of ctx.tags ?? []) {
    if (tag && tag.deletedAt == null) {
      tagById.set(tag.id, tag);
    }
  }

  // Build budget cap lookup by tagId and normalized category name
  const budgetByTagId = new Map<string, number>();
  for (const [tid, limit] of Object.entries(ctx.tagBudgetsByTagId ?? {})) {
    const cents = toPositiveCents(limit);
    if (cents > 0) budgetByTagId.set(tid, cents);
  }
  const budgetByNormName = new Map<string, number>();
  for (const cat of ctx.budgetCategories ?? []) {
    if (!cat || cat.deletedAt != null) continue;
    const cents = toPositiveCents(cat.monthlyAmount);
    if (cents > 0) {
      const normCatName = normalizeText(cat.name);
      if (normCatName) {
        budgetByNormName.set(normCatName, cents);
      }
      if (!budgetByTagId.has(cat.id)) {
        budgetByTagId.set(cat.id, cents);
      }
    }
  }

  interface TagAcc {
    tagId: string | null;
    name: string;
    color: string | null;
    amountCents: number;
    count: number;
  }

  interface MerchantAcc {
    display: string;
    amountCents: number;
    count: number;
  }

  const tagBuckets = new Map<string, TagAcc>();
  const merchantBuckets = new Map<string, MerchantAcc>();
  let totalSpentCents = 0;

  for (const tx of currentExpanded) {
    if (!isSpendingOutflowType(tx.type)) continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;
    totalSpentCents = safeAddCents(totalSpentCents, cents);

    const matchedTag = tx.tagId ? tagById.get(tx.tagId) : undefined;
    const tagKey = matchedTag ? `tag:${matchedTag.id}` : 'untagged';
    let tagAcc = tagBuckets.get(tagKey);
    if (!tagAcc) {
      tagAcc = {
        tagId: matchedTag ? matchedTag.id : null,
        name: matchedTag ? matchedTag.name : lang === 'en' ? 'Untagged' : 'Sem tag',
        color: matchedTag ? matchedTag.color : null,
        amountCents: 0,
        count: 0,
      };
      tagBuckets.set(tagKey, tagAcc);
    }
    tagAcc.amountCents = safeAddCents(tagAcc.amountCents, cents);
    tagAcc.count += 1;

    const merchant = normalizeMerchantKey(tx.description);
    if (merchant) {
      let mAcc = merchantBuckets.get(merchant.key);
      if (!mAcc) {
        mAcc = { display: merchant.display, amountCents: 0, count: 0 };
        merchantBuckets.set(merchant.key, mAcc);
      }
      mAcc.amountCents = safeAddCents(mAcc.amountCents, cents);
      mAcc.count += 1;
    }
  }

  let previousMonthSpentCents = 0;
  for (const tx of prevExpanded) {
    if (!isSpendingOutflowType(tx.type)) continue;
    previousMonthSpentCents = safeAddCents(previousMonthSpentCents, toPositiveCents(tx.amount));
  }

  const deltaPercent =
    previousMonthSpentCents > 0
      ? Math.round(((totalSpentCents - previousMonthSpentCents) / previousMonthSpentCents) * 1000) / 10
      : null;

  const allTagItems: TagSpendingItem[] = Array.from(tagBuckets.values())
    .sort((a, b) => {
      if (b.amountCents !== a.amountCents) return b.amountCents - a.amountCents;
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name);
    })
    .map((acc) => {
      const normName = normalizeText(acc.name);
      const limitCents = acc.tagId
        ? (budgetByTagId.get(acc.tagId) ?? (normName ? budgetByNormName.get(normName) : undefined) ?? 0)
        : 0;
      const budgetLimit = limitCents > 0 ? centsToAmount(limitCents) : null;
      const budgetPercent =
        limitCents > 0 ? Math.round((acc.amountCents / limitCents) * 100) : null;
      const overBudget = limitCents > 0 ? acc.amountCents > limitCents : false;
      const sharePercent =
        totalSpentCents > 0
          ? Math.round((acc.amountCents / totalSpentCents) * 1000) / 10
          : 0;
      return {
        tagId: acc.tagId,
        name: acc.name,
        color: acc.color,
        amount: centsToAmount(acc.amountCents),
        sharePercent,
        count: acc.count,
        budgetLimit,
        budgetPercent,
        overBudget,
      };
    });

  const topTags = allTagItems.slice(0, 6);
  const overBudgetTags = allTagItems.filter((t) => t.overBudget);

  const topMerchants: MerchantSpendingItem[] = Array.from(merchantBuckets.values())
    .sort((a, b) => {
      if (b.amountCents !== a.amountCents) return b.amountCents - a.amountCents;
      if (b.count !== a.count) return b.count - a.count;
      return a.display.localeCompare(b.display);
    })
    .slice(0, 5)
    .map((m) => ({
      name: m.display,
      amount: centsToAmount(m.amountCents),
      count: m.count,
    }));

  return {
    monthKey: resolvedMonthKey,
    totalSpent: centsToAmount(totalSpentCents),
    previousMonthSpent: centsToAmount(previousMonthSpentCents),
    deltaPercent,
    topTags,
    topMerchants,
    overBudgetTags,
  };
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }

  let intersection = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      intersection += 1;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * intersection) / (a.length - 1 + (b.length - 1));
}

function scoreBillMatch(queryNorm: string, titleNorm: string): number {
  if (!queryNorm || !titleNorm) return 0;
  if (queryNorm === titleNorm) return 100;

  const titleWords = titleNorm.split(/\s+/).filter(Boolean);
  const queryWords = queryNorm.split(/\s+/).filter(Boolean);

  if (titleWords.includes(queryNorm) || titleNorm.startsWith(queryNorm)) return 90;
  if (titleNorm.includes(queryNorm)) return 80;
  if (queryNorm.includes(titleNorm) && titleNorm.length >= 3) return 75;

  let overlap = 0;
  for (const qw of queryWords) {
    if (qw.length < 2) continue;
    if (titleWords.some((tw) => tw === qw || tw.includes(qw) || qw.includes(tw))) {
      overlap += 1;
    }
  }
  if (overlap > 0 && queryWords.length > 0) {
    return Math.round(60 + (overlap / queryWords.length) * 20);
  }

  const sim = diceSimilarity(queryNorm, titleNorm);
  return sim >= 0.55 ? Math.round(sim * 75) : 0;
}

function extractBillQueryAndAmount(text: string): {
  query: string;
  amountOverride: number | null;
} {
  let working = text.trim();

  let amountOverride: number | null = null;
  const currencyMatch = working.match(
    /R\$\s*(-?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|-?\d+(?:[.,]\d+)?)/i,
  );
  if (currencyMatch) {
    amountOverride = parseSafeAmount(currencyMatch[1]);
    working = working.replace(currencyMatch[0], ' ');
  } else {
    const numMatch = working.match(
      /(?:^|\s)(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d+)?)(?=\s|$|[.,!?])/,
    );
    if (numMatch) {
      amountOverride = parseSafeAmount(numMatch[1]);
      working = working.replace(numMatch[0], ' ');
    }
  }

  const cleaned = normalizeText(working)
    .replace(
      /\b(?:ja\s+paguei|paguei|quitei|quitado|pago|paid|mark(?:ed)?|as\s+paid|fatura|conta|boleto|bill|statement|do|da|de|dos|das|no|na|nos|nas|the|my|meu|minha|a|o|as|os|agora|hoje|now|today|ontem|yesterday|por|de|em)\b/g,
      ' ',
    )
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return { query: cleaned, amountOverride };
}

function isBillConfirmedKey(
  key: string,
  confirmed?: Readonly<Record<string, string>> | ReadonlySet<string>,
): boolean {
  if (!confirmed) return false;
  if (confirmed instanceof Set) return confirmed.has(key);
  if (!Object.prototype.hasOwnProperty.call(confirmed, key)) return false;
  const val = (confirmed as Readonly<Record<string, string>>)[key];
  return typeof val === 'string' ? val.trim().length > 0 : Boolean(val);
}

/**
 * Match a natural-language bill payment confirmation ("paguei a Claro agora")
 * against upcoming/overdue recurring bills, installments, and credit cards.
 * Never mutates state — returns a ready draft for 1-tap confirmation.
 */
export function matchBillPaymentIntent(
  text: string,
  ctx: AiAssistantContext,
  explicitAmountOverride?: number | null,
): BillPaymentMatchResult {
  const lang = getLang(ctx);
  const anchorDate = resolveAnchorDate(ctx.todayYmd);
  const todayYmd = toDateKey(anchorDate);
  const activeTxs = getActiveBaseTransactions(ctx.transactions);
  const activeCards = getActiveCreditCards(ctx.creditCards);
  const activeTags = (ctx.tags ?? []).filter((t) => t != null && t.deletedAt == null);
  const activeKeywords = (ctx.tagKeywords ?? []).filter((k) => k != null && k.deletedAt == null);

  const extracted = extractBillQueryAndAmount(text);
  const query = extracted.query;
  const amountOverride =
    explicitAmountOverride !== undefined && explicitAmountOverride !== null
      ? parseSafeAmount(explicitAmountOverride)
      : extracted.amountOverride;

  // Look back 15 days (including recently overdue card statements) and forward 30 days.
  // Filter confirmed bills explicitly via makeBillConfirmationKey so overdue, due-today,
  // and already-confirmed upcoming items are all excluded consistently.
  const lookbackStart = toLocalNoonDate(addDays(anchorDate, -15));
  const summary = aggregateUpcomingBills({
    transactions: activeTxs,
    creditCards: activeCards,
    today: lookbackStart,
    windowDays: 45,
    confirmedBillKeys: ctx.confirmedBillKeys,
  });

  // Deduplicate recurring/card bills by source key, preferring closest due date to today
  const deduped = new Map<string, BillPaymentCandidate>();

  const upsertCandidate = (cand: BillPaymentCandidate, dedupKey: string) => {
    const existing = deduped.get(dedupKey);
    if (!existing) {
      deduped.set(dedupKey, cand);
      return;
    }
    const existingDist = Math.abs(existing.daysUntil);
    const nextDist = Math.abs(cand.daysUntil);
    if (nextDist < existingDist) {
      deduped.set(dedupKey, cand);
    }
  };

  for (const item of summary.items) {
    const confirmKey = makeBillConfirmationKey({
      kind: item.kind,
      sourceId: item.kind === 'card_due' ? undefined : item.sourceId,
      cardId: item.cardId,
      dueDateKey: item.dueDateKey,
    });
    if (isBillConfirmedKey(confirmKey, ctx.confirmedBillKeys)) {
      continue;
    }

    const dueDate = parseDateKey(item.dueDateKey);
    const daysUntil = Number.isNaN(dueDate.getTime())
      ? item.daysUntil
      : differenceInCalendarDays(dueDate, anchorDate);
    const overdue = daysUntil < 0;
    const title = item.title || item.cardName || '';
    if (!title) continue;

    // Keep each candidate's real amount; amountOverride is applied only to bestMatch below.
    let effectiveAmount = item.amount;
    if (item.kind === 'card_due' && effectiveAmount <= 0 && item.cardId) {
      const card = activeCards.find((c) => c.id === item.cardId);
      if (card) {
        const stmt = computeCardStatementBreakdown({
          card,
          transactions: activeTxs,
          today: anchorDate,
        });
        effectiveAmount = stmt.closedStatement?.total || stmt.openStatement.total || 0;
      }
    }

    const score = query ? scoreBillMatch(query, normalizeText(title)) : 0;
    const rawTagId =
      item.tagId && activeTags.some((t) => t.id === item.tagId)
        ? item.tagId
        : findMatchingTagId(
            title,
            activeKeywords
              .filter((k) => activeTags.some((t) => t.id === k.tagId))
              .map((k) => ({ tagId: k.tagId, keyword: k.keyword })),
          );
    const matchedTag = rawTagId ? activeTags.find((t) => t.id === rawTagId) : undefined;
    const tagId = matchedTag?.id ?? null;

    const draftDesc =
      item.kind === 'card_due'
        ? lang === 'en'
          ? `${title} bill payment`
          : `Fatura ${title}`
        : title;

    const candidate: BillPaymentCandidate = {
      id: item.id,
      sourceBillId: item.sourceId ?? item.cardId ?? item.id,
      kind: item.kind,
      title,
      amount: effectiveAmount,
      dueDateKey: item.dueDateKey,
      daysUntil,
      overdue,
      score,
      draft: {
        id: `bill-draft-${item.sourceId ?? item.cardId ?? item.id}`,
        description: draftDesc,
        amount: effectiveAmount,
        type: item.kind === 'card_due' ? 'expense' : (item.transactionType ?? 'expense'),
        date: todayYmd,
        tagId: tagId ?? null,
        tagName: matchedTag?.name ?? null,
        cardId: item.cardId ?? null,
        cardName: item.cardName ?? null,
        installments: null,
        isRecurring: false,
        sourceBillId: item.sourceId ?? item.cardId ?? item.id,
        confidence: score >= 80 ? 'high' : 'medium',
      },
    };

    const dedupKey =
      item.kind === 'card_due'
        ? `card:${item.cardId ?? title}`
        : `bill:${item.sourceId ?? title}`;
    upsertCandidate(candidate, dedupKey);
  }

  // Also ensure every active credit card is searchable even if dueDay isn't set
  for (const card of activeCards) {
    const dedupKey = `card:${card.id}`;
    if (deduped.has(dedupKey)) continue;
    const stmt = computeCardStatementBreakdown({
      card,
      transactions: activeTxs,
      today: anchorDate,
    });
    const stmtAmount = stmt.closedStatement?.total || stmt.openStatement.total || 0;
    const score = query ? scoreBillMatch(query, normalizeText(card.name)) : 0;
    const dueDateKey = stmt.dueCountdown?.dateKey ?? todayYmd;
    const daysUntil = stmt.dueCountdown?.daysUntil ?? 0;
    const cardConfirmKey = makeBillConfirmationKey({
      kind: 'card_due',
      cardId: card.id,
      dueDateKey,
    });
    if (isBillConfirmedKey(cardConfirmKey, ctx.confirmedBillKeys)) {
      continue;
    }

    deduped.set(dedupKey, {
      id: `card_due__${card.id}`,
      sourceBillId: card.id,
      kind: 'card_due',
      title: card.name,
      amount: stmtAmount,
      dueDateKey,
      daysUntil,
      overdue: false,
      score,
      draft: {
        id: `bill-draft-${card.id}`,
        description: lang === 'en' ? `${card.name} bill payment` : `Fatura ${card.name}`,
        amount: stmtAmount,
        type: 'expense',
        date: todayYmd,
        tagId: null,
        tagName: null,
        cardId: card.id,
        cardName: card.name,
        installments: null,
        isRecurring: false,
        sourceBillId: card.id,
        confidence: score >= 80 ? 'high' : 'medium',
      },
    });
  }

  const candidates = Array.from(deduped.values())
    .filter((c) => c.amount > 0 || c.score >= 50)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return Math.abs(a.daysUntil) - Math.abs(b.daysUntil);
    });

  const top = candidates[0] ?? null;
  const matched = Boolean(
    top && top.score >= 50 && (top.amount > 0 || (amountOverride !== null && amountOverride > 0)),
  );

  // Apply explicit amountOverride strictly to the matched bestMatch candidate so
  // unrelated alternative bill candidates keep their real amounts.
  const sliced = candidates.slice(0, 5);
  let bestMatch: BillPaymentCandidate | null = null;
  if (matched && top) {
    if (amountOverride !== null && amountOverride > 0) {
      bestMatch = {
        ...top,
        amount: amountOverride,
        draft: { ...top.draft, amount: amountOverride },
      };
      sliced[0] = bestMatch;
    } else {
      bestMatch = top;
    }
  }

  return {
    matched,
    query,
    bestMatch,
    candidates: sliced,
  };
}

function detectRelativeDateYmd(text: string, anchorDate: Date): {
  dateYmd: string;
  explicitDate: boolean;
  cleanedText: string;
} {
  let working = text;
  if (/\banteontem\b/i.test(working)) {
    working = working.replace(/\banteontem\b/gi, ' ');
    return {
      dateYmd: toDateKey(addDays(anchorDate, -2)),
      explicitDate: true,
      cleanedText: working,
    };
  }
  if (/\b(?:ontem|yesterday)\b/i.test(working)) {
    working = working.replace(/\b(?:ontem|yesterday)\b/gi, ' ');
    return {
      dateYmd: toDateKey(addDays(anchorDate, -1)),
      explicitDate: true,
      cleanedText: working,
    };
  }
  if (/\b(?:hoje|today|agora|now)\b/i.test(working)) {
    working = working.replace(/\b(?:hoje|today|agora|now)\b/gi, ' ');
    return {
      dateYmd: toDateKey(anchorDate),
      explicitDate: false,
      cleanedText: working,
    };
  }
  return {
    dateYmd: toDateKey(anchorDate),
    explicitDate: false,
    cleanedText: working,
  };
}

function detectRecurringClause(text: string): {
  isRecurring: boolean;
  recurringFrequency?: Transaction['recurringFrequency'];
  cleanedText: string;
} {
  const rules: {
    re: RegExp;
    freq: NonNullable<Transaction['recurringFrequency']>;
  }[] = [
    { re: /\b(?:tod[oa]\s+m[eê]s|mensal(?:mente)?|monthly|every\s+month|recorrente|recurring)\b/gi, freq: 'monthly' },
    { re: /\b(?:toda\s+semana|semanal(?:mente)?|weekly|every\s+week)\b/gi, freq: 'weekly' },
    { re: /\b(?:todo\s+ano|anual(?:mente)?|yearly|every\s+year|annual(?:ly)?)\b/gi, freq: 'yearly' },
    { re: /\b(?:todo\s+dia|todos\s+os\s+dias|di[aá]ri[oa](?:mente)?|daily|every\s+day)\b/gi, freq: 'daily' },
  ];

  for (const rule of rules) {
    if (rule.re.test(text)) {
      rule.re.lastIndex = 0;
      const cleaned = text.replace(rule.re, ' ').replace(/\s+/g, ' ').trim();
      return {
        isRecurring: true,
        recurringFrequency: rule.freq,
        cleanedText: cleaned,
      };
    }
  }

  return { isRecurring: false, cleanedText: text };
}

function detectBillSplitClause(text: string): {
  mode: 'equal' | 'custom_percent' | null;
  peopleCount?: number;
  percent?: number;
  cleanedText: string;
} {
  // "minha parte 40%" / "my share 40%"
  const pctMatch = text.match(
    /\b(?:minha\s+parte|my\s+share)\s+(?:de\s+|is\s+)?(\d+(?:[.,]\d+)?)\s*%/i,
  );
  if (pctMatch) {
    const pct = Number(pctMatch[1].replace(',', '.'));
    if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
      return {
        mode: 'custom_percent',
        percent: pct,
        cleanedText: text.replace(pctMatch[0], ' ').replace(/\s+/g, ' ').trim(),
      };
    }
  }

  // "dividido por 2", "dividido em 3", "rachar em 2", "rachado por 4", "split 2", "split by 3"
  const eqMatch = text.match(
    /\b(?:dividid[oa]\s+(?:por|em)|rachad[oa]\s+(?:por|em)|rachar\s+(?:por|em)|split(?:\s+(?:by|between|in))?)\s+(\d{1,2})\b/i,
  );
  if (eqMatch) {
    const count = Number.parseInt(eqMatch[1], 10);
    if (Number.isFinite(count) && count >= 2 && count <= 50) {
      return {
        mode: 'equal',
        peopleCount: count,
        cleanedText: text.replace(eqMatch[0], ' ').replace(/\s+/g, ' ').trim(),
      };
    }
  }

  return { mode: null, cleanedText: text };
}

function detectCardMention(
  text: string,
  creditCards: readonly CreditCard[],
): { cardName: string | null; cleanedText: string } {
  const normText = normalizeText(text);
  const sorted = [...creditCards].sort((a, b) => b.name.length - a.name.length);
  for (const card of sorted) {
    const cardNorm = normalizeText(card.name);
    if (!cardNorm) continue;
    if (normText.includes(cardNorm)) {
      const escaped = card.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const stripped = text
        .replace(new RegExp(`\\b(?:no|na|do|da|on|with|using)?\\s*(?:cartao|cartão|card)?\\s*${escaped}\\b`, 'gi'), ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return { cardName: card.name, cleanedText: stripped || text };
    }
  }
  return { cardName: null, cleanedText: text };
}

function cleanConversationalDescription(raw: string): string {
  let cleaned = raw
    .replace(/\b(?:gastei|paguei|comprei|recebi|guardei|spent|paid|bought|received|saved)\b/gi, ' ')
    .replace(/\b(?:no|na|nos|nas|em|por|de|para|com|at|on|for|in|from|with)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '')
    .trim();

  if (!cleaned) {
    cleaned = raw.replace(/\s+/g, ' ').trim();
  }
  return capitalizeFirst(cleaned).slice(0, 120);
}

function parseSingleNaturalPurchaseSegment(
  segment: string,
  ctx: AiAssistantContext,
  inheritedDateYmd: string,
  index: number,
): AiTransactionDraft | null {
  const lang = getLang(ctx);
  const activeCards = getActiveCreditCards(ctx.creditCards).filter((c) => c.name.trim().length > 0);
  const activeTags = (ctx.tags ?? []).filter(
    (t) => t != null && t.deletedAt == null && t.name.trim().length > 0,
  );
  const activeKeywords = (ctx.tagKeywords ?? []).filter(
    (k) => k != null && k.deletedAt == null && k.keyword.trim().length > 0,
  );

  // 1. If it looks like a bank/Pix/receipt notification, try receiptTextParser first
  if (
    /R\$/i.test(segment) &&
    segment.split(/\s+/).length >= 5 &&
    /(?:compra aprovada|pix\s+(?:enviado|recebido)|transferencia|boleto|estabelecimento|fatura|\d{2}\/\d{2}\/\d{4})/i.test(
      segment,
    )
  ) {
    const parsedReceipt = parsePastedReceiptText(segment, {
      todayYmd: inheritedDateYmd,
      defaultType: 'daily',
      tags: activeTags.map((t) => ({ id: t.id, name: t.name })),
      tagKeywords: activeKeywords.map((k) => ({ tagId: k.tagId, keyword: k.keyword })),
      creditCards: activeCards.map((c) => ({ id: c.id, name: c.name })),
    });
    if (parsedReceipt) {
      return {
        id: `draft-${index + 1}`,
        description: parsedReceipt.description,
        amount: parsedReceipt.amount,
        type: parsedReceipt.type,
        date: parsedReceipt.dateYmd,
        tagId: parsedReceipt.tagId,
        tagName: parsedReceipt.tagName,
        cardId: parsedReceipt.cardId,
        cardName: parsedReceipt.cardName,
        installments: parsedReceipt.installments,
        isRecurring: false,
        confidence: 'high',
      };
    }
  }

  // 2. Natural-language clause preprocessing
  const anchorDate = parseDateKey(inheritedDateYmd);
  const relDate = detectRelativeDateYmd(segment, anchorDate);
  const dateYmd = relDate.explicitDate ? relDate.dateYmd : inheritedDateYmd;

  const recurringInfo = detectRecurringClause(relDate.cleanedText);
  const splitInfo = detectBillSplitClause(recurringInfo.cleanedText);
  const cardInfo = detectCardMention(splitInfo.cleanedText, activeCards);

  const working = cardInfo.cleanedText
    .replace(/\b(\d{1,2})\s*(?:vezes|parcelas?)\b/gi, '$1x')
    .replace(/\bparcelad[oa]\s*(?:em)?\b/gi, ' ')
    .replace(/\b(?:em|de|in)\s+(?=\d{1,2}x\b)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!hasMonetaryAmount(working)) {
    return null;
  }

  // Detect explicit income / savings hints before cleaning verbs
  let inferredType: AiTransactionType = recurringInfo.isRecurring ? 'expense' : 'daily';
  if (/\b(?:recebi|salario|salário|reembolso|pix\s+recebido|income|received|salary)\b/i.test(segment)) {
    inferredType = 'income';
  } else if (/\b(?:caixinha|poupanca|poupança|investi|guardei|reserva|savings|saved)\b/i.test(segment)) {
    inferredType = 'savings';
  } else if (cardInfo.cardName) {
    inferredType = 'credit';
  }

  // Clean conversational filler verbs/prepositions while preserving amounts and descriptions
  // Wait: keep "99 pop" or "uber" intact, only strip leading verb or preposition before noun
  const quickInput = working
    .replace(/^(?:gastei|paguei|comprei|recebi|guardei|spent|paid|bought|received|saved)\s+/i, '')
    .trim();

  const parsed = parseQuickTextPurchase(quickInput || working, {
    todayYmd: dateYmd,
    defaultType: inferredType,
  });

  // Fallback to receiptTextParser if quick purchase failed (e.g. "R$ 45,00" with punctuation)
  if (!parsed) {
    const receiptFallback = parsePastedReceiptText(segment, {
      todayYmd: dateYmd,
      defaultType: inferredType,
      tags: activeTags.map((t) => ({ id: t.id, name: t.name })),
      tagKeywords: activeKeywords.map((k) => ({ tagId: k.tagId, keyword: k.keyword })),
      creditCards: activeCards.map((c) => ({ id: c.id, name: c.name })),
    });
    if (!receiptFallback) return null;
    return {
      id: `draft-${index + 1}`,
      description: receiptFallback.description,
      amount: receiptFallback.amount,
      type: receiptFallback.type,
      date: receiptFallback.dateYmd,
      tagId: receiptFallback.tagId,
      tagName: receiptFallback.tagName,
      cardId: receiptFallback.cardId,
      cardName: receiptFallback.cardName,
      installments: receiptFallback.installments,
      isRecurring: recurringInfo.isRecurring,
      recurringFrequency: recurringInfo.recurringFrequency,
      confidence: 'high',
    };
  }

  const cleanedDesc = cleanConversationalDescription(parsed.description);
  let finalAmount = parsed.amount;
  let splitNote: string | null = null;
  let finalDescription = cleanedDesc;

  if (splitInfo.mode === 'equal' && splitInfo.peopleCount) {
    const splitRes = calculateBillSplit({
      total: parsed.amount,
      mode: 'equal',
      peopleCount: splitInfo.peopleCount,
    });
    if (splitRes.valid) {
      finalAmount = splitRes.userShare;
      splitNote = formatSplitNote({
        mode: 'equal',
        totalAmount: parsed.amount,
        peopleCount: splitInfo.peopleCount,
        language: lang,
      });
      finalDescription = `${cleanedDesc} ${splitNote}`.trim();
    }
  } else if (splitInfo.mode === 'custom_percent' && splitInfo.percent) {
    const splitRes = calculateBillSplit({
      total: parsed.amount,
      mode: 'custom_percent',
      customPercent: splitInfo.percent,
    });
    if (splitRes.valid) {
      finalAmount = splitRes.userShare;
      splitNote = formatSplitNote({
        mode: 'custom_percent',
        totalAmount: parsed.amount,
        percent: splitInfo.percent,
        language: lang,
      });
      finalDescription = `${cleanedDesc} ${splitNote}`.trim();
    }
  }

  const itemForResolution: ExtractedPurchaseItem = {
    ...parsed,
    amount: finalAmount,
    description: finalDescription,
    date: dateYmd,
    suggestedCardName: cardInfo.cardName ?? parsed.suggestedCardName ?? null,
  };

  const resolved = resolveTagAndCard(itemForResolution, {
    tags: activeTags.map((t) => ({ id: t.id, name: t.name })),
    tagKeywords: activeKeywords.map((k) => ({ tagId: k.tagId, keyword: k.keyword })),
    creditCards: activeCards.map((c) => ({ id: c.id, name: c.name })),
  });

  // If description had split note and no keyword matched, try matching on cleanedDesc too
  let tagId = resolved.tagId;
  let tagName = resolved.tagName;
  if (!tagId && cleanedDesc !== finalDescription) {
    const fallbackTagId = findMatchingTagId(
      cleanedDesc,
      activeKeywords.map((k) => ({ tagId: k.tagId, keyword: k.keyword })),
    );
    if (fallbackTagId) {
      const found = activeTags.find((t) => t.id === fallbackTagId);
      if (found) {
        tagId = found.id;
        tagName = found.name;
      }
    }
  }

  const resolvedType: AiTransactionType =
    recurringInfo.isRecurring && resolved.resolvedType === 'daily'
      ? 'expense'
      : resolved.resolvedType;

  return {
    id: `draft-${index + 1}`,
    description: finalDescription,
    amount: finalAmount,
    type: resolvedType,
    date: dateYmd,
    tagId,
    tagName,
    cardId: resolved.cardId,
    cardName: resolved.cardName,
    installments: parsed.installments ?? null,
    isRecurring: recurringInfo.isRecurring,
    recurringFrequency: recurringInfo.recurringFrequency,
    splitNote,
    confidence: parsed.confidence,
  };
}

function formatSafeToSpendReply(
  summary: SafeToSpendSummary,
  lang: AiLanguage,
  simulation?: TomorrowSpendSimulation,
): string {
  if (simulation) {
    if (lang === 'en') {
      return `If you spend ${formatCurrency(simulation.spendToday, 'en')} today, you'll have ${formatCurrency(simulation.remainingToday, 'en')} left for today and ${formatCurrency(simulation.tomorrowAllowance, 'en')}/day projected for tomorrow.`;
    }
    return `Se você gastar ${formatCurrency(simulation.spendToday, 'pt')} hoje, ainda sobram ${formatCurrency(simulation.remainingToday, 'pt')} hoje e ${formatCurrency(simulation.tomorrowAllowance, 'pt')}/dia previstos para amanhã.`;
  }

  if (lang === 'en') {
    const statusNote =
      summary.status === 'over'
        ? 'Today’s daily limit is already used up.'
        : summary.status === 'tight'
          ? 'Tight budget for the rest of today.'
          : 'You are in a comfortable zone today.';
    return `Safe to spend today: ${formatCurrency(summary.safeToSpendToday, 'en')} (spent ${formatCurrency(summary.spentToday, 'en')} of ${formatCurrency(summary.dailyTarget, 'en')}). Tomorrow’s projected allowance: ${formatCurrency(summary.safeToSpendTomorrow, 'en')}. ${statusNote}`;
  }

  const statusNote =
    summary.status === 'over'
      ? 'Seu limite diário de hoje já foi atingido.'
      : summary.status === 'tight'
        ? 'Margem apertada para o resto de hoje.'
        : 'Você está em uma faixa confortável hoje.';
  return `Você pode gastar ${formatCurrency(summary.safeToSpendToday, 'pt')} hoje (já gastou ${formatCurrency(summary.spentToday, 'pt')} de ${formatCurrency(summary.dailyTarget, 'pt')}). Amanhã a previsão é de ${formatCurrency(summary.safeToSpendTomorrow, 'pt')}. ${statusNote}`;
}

function formatSpendingBreakdownReply(
  breakdown: SpendingBreakdownSummary,
  lang: AiLanguage,
): string {
  if (breakdown.totalSpent <= 0) {
    return lang === 'en'
      ? `No expenses recorded yet in ${breakdown.monthKey}.`
      : `Ainda não há gastos registrados em ${breakdown.monthKey}.`;
  }

  const topList = breakdown.topTags
    .slice(0, 3)
    .map((t) => `${t.name} (${formatCurrency(t.amount, lang)}, ${t.sharePercent}%)`)
    .join(', ');

  const deltaText =
    breakdown.deltaPercent === null
      ? ''
      : lang === 'en'
        ? ` (${breakdown.deltaPercent >= 0 ? '+' : ''}${breakdown.deltaPercent}% vs last month)`
        : ` (${breakdown.deltaPercent >= 0 ? '+' : ''}${breakdown.deltaPercent}% vs mês anterior)`;

  if (lang === 'en') {
    return `Total spent in ${breakdown.monthKey}: ${formatCurrency(breakdown.totalSpent, 'en')}${deltaText}. Top categories: ${topList}.`;
  }
  return `Total gasto em ${breakdown.monthKey}: ${formatCurrency(breakdown.totalSpent, 'pt')}${deltaText}. Maiores categorias: ${topList}.`;
}

function formatBillMatchReply(
  match: BillPaymentMatchResult,
  lang: AiLanguage,
): string {
  if (match.matched && match.bestMatch) {
    const b = match.bestMatch;
    if (lang === 'en') {
      return `Found "${b.title}" (${formatCurrency(b.amount, 'en')}, due ${b.dueDateKey}). Tap confirm below to mark it as paid.`;
    }
    return `Encontrei "${b.title}" (${formatCurrency(b.amount, 'pt')}, vencimento ${b.dueDateKey}). Toque em confirmar abaixo para marcar como paga.`;
  }

  if (lang === 'en') {
    return 'I couldn’t find an exact matching upcoming bill. Tell me the bill name and amount to log it.';
  }
  return 'Não encontrei uma conta pendente exata com esse nome. Me diga o nome e o valor para eu preparar o lançamento.';
}

function formatPurchaseDraftsReply(
  drafts: AiTransactionDraft[],
  lang: AiLanguage,
): string {
  const list = drafts
    .map((d) => `${d.description} (${formatCurrency(d.amount, lang)})`)
    .join(', ');
  if (lang === 'en') {
    return drafts.length === 1
      ? `Prepared draft: ${list}. Review and tap Save to record it.`
      : `Prepared ${drafts.length} drafts: ${list}. Review and tap Save to record them.`;
  }
  return drafts.length === 1
    ? `Rascunho pronto: ${list}. Confira e toque em Salvar.`
    : `Preparei ${drafts.length} rascunhos: ${list}. Confira e toque em Salvar.`;
}

const VALID_COLOR_SCHEMES = new Set<'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha'>([
  'mango',
  'berry',
  'terracotta',
  'cobalt',
  'matcha',
]);

const VALID_DIVISORS = new Set<number>([28, 30, 31]);

const PALETTE_LABELS: Record<'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha', { pt: string; en: string }> = {
  mango: { pt: 'Manga & Café', en: 'Mango & Espresso' },
  berry: { pt: 'Framboesa & Ameixa', en: 'Berry & Plum' },
  terracotta: { pt: 'Terracota & Areia', en: 'Terracotta & Sand' },
  cobalt: { pt: 'Cobalto & Limão', en: 'Cobalt & Citrus' },
  matcha: { pt: 'Matcha & Menta', en: 'Matcha & Mint' },
};

/**
 * Detect natural-language app setting changes (PT-BR & EN) with careful guards
 * so ordinary purchases (e.g. "gastei 50 no mercado") never trigger settings mutations.
 */
export function parseAppSettingsIntent(
  text: string,
  ctx: AiAssistantContext,
): AiSettingChange[] {
  const trimmed = (text || '').trim();
  if (!trimmed) return [];
  const norm = normalizeText(trimmed);
  const changes: AiSettingChange[] = [];
  const seenKeys = new Set<string>();

  const pushUnique = (change: AiSettingChange) => {
    const dedupeKey = change.key === 'tagBudget' ? `tagBudget:${change.tagId}` : change.key;
    if (seenKeys.has(dedupeKey)) return;
    seenKeys.add(dedupeKey);
    changes.push(change);
  };

  // Theme (dark / light) — guard against purchase verbs without explicit theme/mode wording
  const hasThemeWord = /\b(?:modo|tema|theme|mode|aparencia|appearance|dark\s+mode|light\s+mode)\b/.test(norm);
  const hasPurchaseOnlyCue = /\b(?:gastei|comprei|paguei|custou|spent|bought|paid)\b/.test(norm);
  if (hasThemeWord && !hasPurchaseOnlyCue) {
    if (/\b(?:escuro|dark|noturno|night)\b/.test(norm)) {
      pushUnique({ key: 'theme', value: 'dark' });
    } else if (/\b(?:claro|light|diurno|day)\b/.test(norm)) {
      pushUnique({ key: 'theme', value: 'light' });
    }
  }

  // Color scheme / palette
  const hasPaletteCue = /\b(?:paleta|palette|tema|theme|cor(?:es)?\s+do\s+app|esquema\s+de\s+cor|color\s+scheme|muda(?:r)?\s+(?:a\s+)?(?:paleta|cor)|troca(?:r)?\s+(?:a\s+)?(?:paleta|cor)|usa(?:r)?\s+(?:a\s+)?paleta|set\s+palette|switch\s+to\s+(?:mango|berry|terracotta|cobalt|matcha)|use\s+(?:mango|berry|terracotta|cobalt|matcha))\b/.test(norm);
  if (hasPaletteCue && !hasPurchaseOnlyCue) {
    if (/\b(?:framboesa|ameixa|berry|plum)\b/.test(norm)) {
      pushUnique({ key: 'colorScheme', value: 'berry' });
    } else if (/\b(?:terracota|terracotta|areia|sand)\b/.test(norm)) {
      pushUnique({ key: 'colorScheme', value: 'terracotta' });
    } else if (/\b(?:cobalto|cobalt|limao|citrus)\b/.test(norm)) {
      pushUnique({ key: 'colorScheme', value: 'cobalt' });
    } else if (/\b(?:matcha|menta|mint)\b/.test(norm)) {
      pushUnique({ key: 'colorScheme', value: 'matcha' });
    } else if (/\b(?:manga|mango|cafe|espresso)\b/.test(norm)) {
      pushUnique({ key: 'colorScheme', value: 'mango' });
    }
  }

  // Language (PT / EN)
  const hasLangCue = /\b(?:idioma|language|lingua|muda(?:r)?\s+(?:pro|para|o|a)?\s*(?:ingles|portugues|english|portuguese)|troca(?:r)?\s+(?:pro|para)?\s*(?:ingles|portugues|english|portuguese)|coloca(?:r)?\s+(?:em|no)?\s*(?:ingles|portugues|english|portuguese)|switch\s+to\s+(?:english|portuguese)|change\s+(?:app\s+)?language)\b/.test(norm);
  if (hasLangCue && !hasPurchaseOnlyCue) {
    if (/\b(?:ingles|english)\b/.test(norm)) {
      pushUnique({ key: 'language', value: 'en' });
    } else if (/\b(?:portugues|portuguese|pt-?br)\b/.test(norm)) {
      pushUnique({ key: 'language', value: 'pt' });
    }
  }

  // Privacy mode (hide / show balances)
  const hasPrivacyOff = /\b(?:desativa(?:r)?|desliga(?:r)?|tira(?:r)?|disable|turn\s+off|off)\b.*\b(?:privacidade|discreto|privacy)\b|\b(?:mostra(?:r)?|exibi(?:r)?|show|unhide|reveal)\b.*\b(?:saldos?|valores?|balances?|amounts?|money)\b/.test(norm);
  const hasPrivacyOn = /\b(?:ativa(?:r)?|liga(?:r)?|coloca(?:r)?|entra(?:r)?|enable|turn\s+on|on)\b.*\b(?:privacidade|discreto|privacy)\b|\b(?:esconde(?:r)?|oculta(?:r)?|hide|mask)\b.*\b(?:saldos?|valores?|balances?|amounts?|money)\b/.test(norm);
  if (hasPrivacyOff && !hasPurchaseOnlyCue) {
    pushUnique({ key: 'privacy', value: false });
  } else if (hasPrivacyOn && !hasPurchaseOnlyCue) {
    pushUnique({ key: 'privacy', value: true });
  }

  // Compact days toggle
  const hasCompactOff = /\b(?:desativa(?:r)?|desliga(?:r)?|tira(?:r)?|disable|turn\s+off)\b.*\b(?:compacto|compact)\b|\b(?:modo\s+expandido|expanded\s+mode)\b/.test(norm);
  const hasCompactOn = /\b(?:ativa(?:r)?|liga(?:r)?|coloca(?:r)?|enable|turn\s+on|use)\b.*\b(?:compacto|compact)\b|\b(?:dias\s+compactos|compact\s+days)\b/.test(norm);
  if (hasCompactOff && !hasPurchaseOnlyCue) {
    pushUnique({ key: 'compactDays', value: false });
  } else if (hasCompactOn && !hasPurchaseOnlyCue) {
    pushUnique({ key: 'compactDays', value: true });
  }

  // Daily divisor (28 / 30 / 31)
  const divisorMatch = norm.match(/\b(?:divisor(?:\s+diario)?|daily\s+divisor|dividir\s+por|divide\s+by)\b[^0-9]{0,18}(28|30|31)\b/);
  if (divisorMatch && !hasPurchaseOnlyCue) {
    const val = Number(divisorMatch[1]) as 28 | 30 | 31;
    if (VALID_DIVISORS.has(val)) {
      pushUnique({ key: 'dailyDivisor', value: val });
    }
  }

  // User display name
  const nameMatch = trimmed.match(/(?:muda(?:r)?\s+(?:o\s+)?meu\s+nome\s+(?:para|pra)|troca(?:r)?\s+(?:o\s+)?meu\s+nome\s+(?:para|pra)|meu\s+nome\s+(?:agora\s+)?(?:e|é)|change\s+my\s+name\s+to|set\s+my\s+name\s+to)\s+["']?([A-Za-zÀ-ÖØ-öø-ÿ0-9 .'-]{2,40})["']?/i);
  if (nameMatch && !hasPurchaseOnlyCue) {
    const cleanName = nameMatch[1].replace(/[.!?]+$/, '').trim();
    if (cleanName.length >= 2) {
      pushUnique({ key: 'userName', value: cleanName });
    }
  }

  // Tag monthly budget cap (e.g. "define limite de 600 pra Alimentação" or "set Food budget to 500")
  const activeTags = (ctx.tags ?? []).filter(
    (t) => t != null && t.deletedAt == null && t.name.trim().length > 0,
  );
  if (activeTags.length > 0 && !hasPurchaseOnlyCue) {
    const ptBudgetMatch = norm.match(
      /\b(?:defini(?:r)?|define|coloca(?:r)?|ajusta(?:r)?|muda(?:r)?|bota(?:r)?)\s+(?:o\s+|um\s+)?(?:limite|orcamento|teto|meta)(?:\s+mensal)?\s+(?:de\s+)?(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s+(?:para|pra|em|na|no)\s+(.+)$/i,
    );
    const enBudgetMatch = norm.match(
      /\b(?:set|change|update)\s+(.+?)\s+(?:budget|limit|cap)\s+to\s+(?:r\$\s*|\$\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
    );

    let rawAmount: string | null = null;
    let rawTagQuery: string | null = null;
    if (ptBudgetMatch) {
      rawAmount = ptBudgetMatch[1];
      rawTagQuery = ptBudgetMatch[2].replace(/[.!?]+$/, '').trim();
    } else if (enBudgetMatch) {
      rawTagQuery = enBudgetMatch[1].replace(/^(?:the|my)\s+/i, '').trim();
      rawAmount = enBudgetMatch[2];
    }

    if (rawAmount && rawTagQuery) {
      const parsedLimit = parseSafeAmount(rawAmount);
      if (parsedLimit !== null && parsedLimit > 0) {
        const matchTag =
          activeTags.find((t) => normalizeText(t.name) === rawTagQuery) ??
          activeTags.find((t) => normalizeText(t.name).includes(rawTagQuery!)) ??
          activeTags.find((t) => rawTagQuery!.includes(normalizeText(t.name)));
        if (matchTag) {
          pushUnique({
            key: 'tagBudget',
            tagId: matchTag.id,
            tagName: matchTag.name,
            limit: parsedLimit,
          });
        }
      }
    }
  }

  return changes;
}

function formatSettingChangeLabel(change: AiSettingChange, lang: AiLanguage): string {
  switch (change.key) {
    case 'theme':
      if (lang === 'en') {
        return change.value === 'dark' ? 'Dark mode enabled' : 'Light mode enabled';
      }
      return change.value === 'dark' ? 'Modo escuro ativado' : 'Modo claro ativado';
    case 'colorScheme': {
      const label = PALETTE_LABELS[change.value][lang];
      return lang === 'en' ? `Palette set to ${label}` : `Paleta alterada para ${label}`;
    }
    case 'language':
      if (lang === 'en') {
        return change.value === 'en' ? 'Language set to English' : 'Language set to Portuguese';
      }
      return change.value === 'en' ? 'Idioma alterado para inglês' : 'Idioma alterado para português';
    case 'privacy':
      if (lang === 'en') {
        return change.value ? 'Privacy mode enabled' : 'Privacy mode disabled';
      }
      return change.value ? 'Modo privacidade ativado' : 'Modo privacidade desativado';
    case 'compactDays':
      if (lang === 'en') {
        return change.value ? 'Compact days enabled' : 'Expanded days enabled';
      }
      return change.value ? 'Dias compactos ativados' : 'Dias expandidos ativados';
    case 'dailyDivisor':
      return lang === 'en'
        ? `Daily divisor set to ${change.value} days`
        : `Divisor diário ajustado para ${change.value} dias`;
    case 'userName':
      return lang === 'en'
        ? `Display name set to ${change.value}`
        : `Nome atualizado para ${change.value}`;
    case 'tagBudget':
      return lang === 'en'
        ? `Budget for ${change.tagName} set to ${formatCurrency(change.limit, 'en')}`
        : `Limite de ${change.tagName} definido para ${formatCurrency(change.limit, 'pt')}`;
  }
}

function formatSettingChangesReply(changes: AiSettingChange[], lang: AiLanguage): string {
  const parts = changes.map((c) => formatSettingChangeLabel(c, lang));
  if (lang === 'en') {
    return `Done! ${parts.join(' · ')}. Tap Undo if you want to revert.`;
  }
  return `Pronto! ${parts.join(' · ')}. Toque em Desfazer se quiser voltar atrás.`;
}

function normalizeLlmSettingChanges(
  rawList: unknown,
  ctx: AiAssistantContext,
): AiSettingChange[] {
  if (!Array.isArray(rawList)) return [];
  const activeTags = (ctx.tags ?? []).filter(
    (t) => t != null && t.deletedAt == null && t.name.trim().length > 0,
  );
  const out: AiSettingChange[] = [];
  const seen = new Set<string>();

  for (const item of rawList) {
    if (out.length >= 6) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const key = typeof obj.key === 'string' ? obj.key.trim() : '';

    if (key === 'theme' && (obj.value === 'light' || obj.value === 'dark')) {
      if (!seen.has('theme')) {
        seen.add('theme');
        out.push({ key: 'theme', value: obj.value });
      }
    } else if (
      key === 'colorScheme' &&
      typeof obj.value === 'string' &&
      VALID_COLOR_SCHEMES.has(obj.value as 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha')
    ) {
      if (!seen.has('colorScheme')) {
        seen.add('colorScheme');
        out.push({
          key: 'colorScheme',
          value: obj.value as 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha',
        });
      }
    } else if (key === 'language' && (obj.value === 'pt' || obj.value === 'en')) {
      if (!seen.has('language')) {
        seen.add('language');
        out.push({ key: 'language', value: obj.value });
      }
    } else if (key === 'privacy' && typeof obj.value === 'boolean') {
      if (!seen.has('privacy')) {
        seen.add('privacy');
        out.push({ key: 'privacy', value: obj.value });
      }
    } else if (key === 'compactDays' && typeof obj.value === 'boolean') {
      if (!seen.has('compactDays')) {
        seen.add('compactDays');
        out.push({ key: 'compactDays', value: obj.value });
      }
    } else if (key === 'dailyDivisor') {
      const n = Number(obj.value);
      if (VALID_DIVISORS.has(n) && !seen.has('dailyDivisor')) {
        seen.add('dailyDivisor');
        out.push({ key: 'dailyDivisor', value: n as 28 | 30 | 31 });
      }
    } else if (key === 'userName' && typeof obj.value === 'string') {
      const cleanName = sanitizePromptLabel(obj.value).slice(0, 40);
      if (cleanName.length >= 2 && !seen.has('userName')) {
        seen.add('userName');
        out.push({ key: 'userName', value: cleanName });
      }
    } else if (key === 'tagBudget') {
      const limit = parseSafeAmount(obj.limit ?? obj.value);
      const tagQuery = normalizeText(String(obj.tagName ?? ''));
      if (limit !== null && limit > 0 && tagQuery) {
        const matchTag =
          activeTags.find((t) => normalizeText(t.name) === tagQuery) ??
          activeTags.find((t) => normalizeText(t.name).includes(tagQuery));
        if (matchTag && !seen.has(`tagBudget:${matchTag.id}`)) {
          seen.add(`tagBudget:${matchTag.id}`);
          out.push({
            key: 'tagBudget',
            tagId: matchTag.id,
            tagName: matchTag.name,
            limit,
          });
        }
      }
    }
  }

  return out;
}

function buildHelpMessage(lang: AiLanguage): string {
  if (lang === 'en') {
    return 'I’m Prumo! Try: "spent 32 on uber and 18 at bakery", "how much can I spend today?", "paid Netflix", or "switch to dark mode".';
  }
  return 'Sou o Prumo! Tente: "gastei 32 no uber e 18 na padaria", "quanto posso gastar hoje?", "paguei a Claro agora" ou "coloca no modo escuro".';
}

function hasBillPaymentCue(norm: string): boolean {
  return /\b(?:ja\s+paguei|paguei|quitei|quitado|marcar\s+como\s+pago|paid|mark\s+.*paid)\b/.test(
    norm,
  );
}

/**
 * Deterministic offline financial & app-settings assistant router.
 * Works completely offline without network or LLM dependencies.
 */
export function runLocalAssistantTurn(
  text: string,
  ctx: AiAssistantContext,
): AiAssistantReply {
  const lang = getLang(ctx);
  const trimmed = (text || '').trim();
  if (!trimmed) {
    return {
      intent: 'help',
      message: buildHelpMessage(lang),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  const norm = normalizeText(trimmed);

  // 1. Undo
  if (/^(?:desfazer|undo|apagar\s+ultimo|cancelar\s+ultimo)\b/.test(norm)) {
    return {
      intent: 'undo',
      message:
        lang === 'en'
          ? 'Tap undo on the last action to revert it.'
          : 'Toque em desfazer na última ação para revertê-la.',
      drafts: [],
      requiresConfirmation: false,
    };
  }

  // 1.5 App settings control (theme, palette, language, privacy, compact days, divisor, name, tag budget)
  const settingChanges = parseAppSettingsIntent(trimmed, ctx);
  if (settingChanges.length > 0) {
    return {
      intent: 'change_setting',
      message: formatSettingChangesReply(settingChanges, lang),
      drafts: [],
      settingChanges,
      requiresConfirmation: false,
    };
  }

  // 2. Bill payment confirmation ("paguei a Claro agora", "paid rent", "paguei a fatura")
  if (hasBillPaymentCue(norm)) {
    const billMatch = matchBillPaymentIntent(trimmed, ctx);
    const explicitBillCue = /\b(?:fatura|conta|boleto|bill|statement|ja\s+paguei|quitei|quitado|agora|today|now)\b/.test(
      norm,
    );
    const hasAmt = hasMonetaryAmount(trimmed);

    if (billMatch.matched && billMatch.bestMatch) {
      return {
        intent: 'confirm_bill_paid',
        message: formatBillMatchReply(billMatch, lang),
        drafts: [billMatch.bestMatch.draft],
        billMatch,
        requiresConfirmation: true,
      };
    }

    if (!hasAmt || explicitBillCue) {
      return {
        intent: 'confirm_bill_paid',
        message: formatBillMatchReply(billMatch, lang),
        drafts: [],
        billMatch,
        requiresConfirmation: false,
      };
    }
  }

  // 2.5. Owner-only Open Finance bank snapshot queries (checked BEFORE safe_to_spend
  // and spending_breakdown so "limite livre dos meus cartões" never collides).
  if (ctx.bankContext) {
    const bankFocus = detectBankSnapshotFocus(trimmed);
    if (bankFocus) {
      return {
        intent: 'bank_snapshot',
        message: formatBankSnapshotReply(ctx.bankContext, bankFocus, lang),
        drafts: [],
        bankSnapshot: ctx.bankContext,
        bankSnapshotFocus: bankFocus,
        requiresConfirmation: false,
      };
    }
  }

  // 3. Safe to spend / What-if spend today simulation
  if (
    /\b(?:quanto\s+(?:eu\s+)?(?:posso|consigo|da\s+pra|sobra|tenho\s+pra)\s+gastar|quanto\s+sobra\s+hoje|limite\s+(?:de\s+)?hoje|limite\s+diario|posso\s+gastar|e\s+se\s+(?:eu\s+)?gastar|se\s+(?:eu\s+)?gastar|how\s+much\s+can\s+i\s+spend|safe\s+to\s+spend|daily\s+allowance|what\s+if\s+i\s+spend)\b/.test(
      norm,
    )
  ) {
    const safeToSpend = computeSafeToSpendToday(ctx);
    let simulation: TomorrowSpendSimulation | undefined;
    const simMatch = norm.match(
      /(?:e\s+se\s+(?:eu\s+)?gastar|se\s+(?:eu\s+)?gastar|posso\s+gastar|what\s+if\s+i\s+spend|if\s+i\s+spend)\s+(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d+)?)/i,
    );
    if (simMatch) {
      const simAmount = parseSafeAmount(simMatch[1]);
      if (simAmount !== null) {
        simulation = safeToSpend.simulateTomorrowAfterSpend(simAmount);
      }
    }
    return {
      intent: 'safe_to_spend',
      message: formatSafeToSpendReply(safeToSpend, lang, simulation),
      drafts: [],
      safeToSpend,
      simulation,
      requiresConfirmation: false,
    };
  }

  // 4. Spending breakdown ("onde eu tô gastando mais?", "where am i spending most?")
  if (
    /\b(?:onde\s+(?:eu\s+)?(?:to|estou|ando)?\s*gastando\s+mais|onde\s+gasto\s+mais|meus\s+maiores\s+gastos|maiores\s+gastos|resumo\s+do\s+mes|gastos\s+do\s+mes|where\s+am\s+i\s+spending|top\s+spending|spending\s+breakdown|biggest\s+expenses|month\s+summary)\b/.test(
      norm,
    )
  ) {
    const spendingBreakdown = computeSpendingBreakdown(ctx);
    return {
      intent: 'spending_breakdown',
      message: formatSpendingBreakdownReply(spendingBreakdown, lang),
      drafts: [],
      spendingBreakdown,
      requiresConfirmation: false,
    };
  }

  // 5. Purchase logging (single, compound, installment, recurring, split, or pasted receipt)
  const anchorDate = resolveAnchorDate(ctx.todayYmd);
  const wholeDate = detectRelativeDateYmd(trimmed, anchorDate);
  const segments = splitCompoundPurchaseText(trimmed);

  const drafts: AiTransactionDraft[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const draft = parseSingleNaturalPurchaseSegment(segments[i], ctx, wholeDate.dateYmd, i);
    if (draft) {
      drafts.push(draft);
    }
  }

  if (drafts.length > 0) {
    return {
      intent: 'add_purchase',
      message: formatPurchaseDraftsReply(drafts, lang),
      drafts,
      requiresConfirmation: true,
    };
  }

  // 6. Help fallback
  return {
    intent: 'help',
    message: buildHelpMessage(lang),
    drafts: [],
    requiresConfirmation: false,
  };
}

function sanitizePromptLabel(raw: string): string {
  return (raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

function hasNumericOrCurrencyClaim(message: string): boolean {
  return /R\$|\$|€|£|\d/.test(message);
}

/**
 * Build a compact, privacy-conscious system prompt for any LLM provider.
 * Includes tag names, card names, precomputed safe-to-spend and breakdown snapshots,
 * supported app settings, and strict JSON schema instructions.
 */
export function buildAiChatSystemPrompt(ctx: AiAssistantContext): string {
  const lang = getLang(ctx);
  const safe = computeSafeToSpendToday(ctx);
  const breakdown = computeSpendingBreakdown(ctx);
  const activeTags = (ctx.tags ?? []).filter(
    (t) => t != null && t.deletedAt == null && t.name.trim().length > 0,
  );
  const activeCards = getActiveCreditCards(ctx.creditCards).filter((c) => c.name.trim().length > 0);

  const upcoming = aggregateUpcomingBills({
    transactions: getActiveBaseTransactions(ctx.transactions),
    creditCards: activeCards,
    today: resolveAnchorDate(ctx.todayYmd),
    windowDays: 30,
    confirmedBillKeys: ctx.confirmedBillKeys,
  });

  const tagNames =
    activeTags.length > 0 ? activeTags.map((t) => sanitizePromptLabel(t.name)).join(', ') : '(none)';
  const cardNames =
    activeCards.length > 0 ? activeCards.map((c) => sanitizePromptLabel(c.name)).join(', ') : '(none)';
  const billNames =
    upcoming.items.length > 0
      ? upcoming.items
          .slice(0, 10)
          .map((b) => `${sanitizePromptLabel(b.title)} (${b.amount.toFixed(2)}, due ${b.dueDateKey})`)
          .join('; ')
      : '(none)';
  const topTagSummary =
    breakdown.topTags.length > 0
      ? breakdown.topTags
          .slice(0, 5)
          .map((t) => `${sanitizePromptLabel(t.name)}: ${t.amount.toFixed(2)}`)
          .join(', ')
      : '(none)';

  const bankLines = ctx.bankContext
    ? [buildBankSnapshotPromptBlock(ctx.bankContext, MAX_BANK_PROMPT_BLOCK_CHARS)]
    : [];
  const intentList = ctx.bankContext
    ? 'add_purchase | safe_to_spend | spending_breakdown | confirm_bill_paid | change_setting | bank_snapshot | undo | help'
    : 'add_purchase | safe_to_spend | spending_breakdown | confirm_bill_paid | change_setting | undo | help';
  const focusSchemaLine = ctx.bankContext
    ? ['  "bankSnapshotFocus": "banks | investments | cards | loans | outside_prumo | overview | null",']
    : [];

  return [
    'You are Prumo, a concise personal finance and app assistant inside the Prumo app.',
    `Preferred reply language: ${lang === 'en' ? 'English' : 'Portuguese (PT-BR)'}.`,
    `Today's date: ${safe.todayYmd}.`,
    `User tags: ${tagNames}.`,
    `User credit cards: ${cardNames}.`,
    `Snapshot safe-to-spend: dailyTarget=${safe.dailyTarget.toFixed(2)}, spentToday=${safe.spentToday.toFixed(2)}, safeToday=${safe.safeToSpendToday.toFixed(2)}, safeTomorrow=${safe.safeToSpendTomorrow.toFixed(2)}, upcomingBillsRemaining=${safe.upcomingBillsRemainingTotal.toFixed(2)}.`,
    `Snapshot month spending (${breakdown.monthKey}): total=${breakdown.totalSpent.toFixed(2)}, prevMonth=${breakdown.previousMonthSpent.toFixed(2)}, topTags=[${topTagSummary}].`,
    `Upcoming/open bills: ${billNames}.`,
    ...bankLines,
    'Supported app settings for intent="change_setting": theme ("light"|"dark"), colorScheme ("mango"|"berry"|"terracotta"|"cobalt"|"matcha"), language ("pt"|"en"), privacy (boolean), compactDays (boolean), dailyDivisor (28|30|31), userName (string), tagBudget ({ key: "tagBudget", tagName, limit }).',
    '',
    'Respond ONLY with a single valid JSON object matching this exact schema (no markdown fences):',
    '{',
    `  "intent": "${intentList}",`,
    '  "message": "Short helpful reply in user language",',
    '  "drafts": [',
    '    {',
    '      "amount": 32.0,',
    '      "description": "Uber",',
    '      "type": "daily | credit | expense | income | savings",',
    '      "date": "YYYY-MM-DD",',
    '      "suggestedTagName": "Exact tag name or null",',
    '      "suggestedCardName": "Exact card name or null",',
    '      "installments": null,',
    '      "isRecurring": false,',
    '      "recurringFrequency": "monthly | weekly | yearly | daily | null"',
    '    }',
    '  ],',
    '  "settingChanges": [',
    '    { "key": "theme", "value": "dark" }',
    '  ],',
    '  "billQuery": "Bill or card name if confirm_bill_paid else null",',
    '  "billAmount": null,',
    '  "monthKey": "YYYY-MM or null",',
    ...focusSchemaLine,
    '  "simulateSpendToday": null',
    '}',
  ].join('\n');
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const sliced: unknown = JSON.parse(candidate.slice(start, end + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Validate and enrich an LLM's JSON response against Prumo's deterministic domain engine
 * so financial math, tags, cards, bill matches, and app settings are always accurate and safe.
 */
export function parseAiChatStructuredResponse(
  rawText: string,
  ctx: AiAssistantContext,
): AiAssistantReply {
  const lang = getLang(ctx);
  const anchorDate = resolveAnchorDate(ctx.todayYmd);
  const todayYmd = toDateKey(anchorDate);
  const activeTags = (ctx.tags ?? []).filter(
    (t) => t != null && t.deletedAt == null && t.name.trim().length > 0,
  );
  const activeKeywords = (ctx.tagKeywords ?? []).filter(
    (k) => k != null && k.deletedAt == null && k.keyword.trim().length > 0,
  );
  const activeCards = getActiveCreditCards(ctx.creditCards).filter((c) => c.name.trim().length > 0);

  const parsed = extractJsonObject(rawText);
  if (!parsed) {
    const clean = (rawText || '').trim();
    if (!clean) {
      return runLocalAssistantTurn('', ctx);
    }
    return {
      intent: 'help',
      message: clean.slice(0, 600),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  const rawIntent = typeof parsed.intent === 'string' ? parsed.intent.trim() : '';
  const intent: AiAssistantIntent = VALID_INTENTS.has(rawIntent as AiAssistantIntent)
    ? (rawIntent as AiAssistantIntent)
    : 'help';

  const llmMessage =
    typeof parsed.message === 'string' && parsed.message.trim()
      ? parsed.message.trim().slice(0, 1000)
      : '';

  if (intent === 'bank_snapshot') {
    if (!ctx.bankContext) {
      return {
        intent: 'help',
        message: buildHelpMessage(lang),
        drafts: [],
        requiresConfirmation: false,
      };
    }
    const focus: BankSnapshotFocus = isValidBankSnapshotFocus(parsed.bankSnapshotFocus)
      ? parsed.bankSnapshotFocus
      : (detectBankSnapshotFocus(llmMessage) ?? 'overview');
    return {
      intent: 'bank_snapshot',
      message: formatBankSnapshotReply(ctx.bankContext, focus, lang),
      drafts: [],
      bankSnapshot: ctx.bankContext,
      bankSnapshotFocus: focus,
      requiresConfirmation: false,
    };
  }

  if (intent === 'change_setting') {
    const normalized = normalizeLlmSettingChanges(parsed.settingChanges, ctx);
    const changes = normalized.length > 0 ? normalized : parseAppSettingsIntent(llmMessage, ctx);
    if (changes.length > 0) {
      return {
        intent: 'change_setting',
        message:
          llmMessage && !hasNumericOrCurrencyClaim(llmMessage)
            ? llmMessage
            : formatSettingChangesReply(changes, lang),
        drafts: [],
        settingChanges: changes,
        requiresConfirmation: false,
      };
    }
    return {
      intent: 'help',
      message: llmMessage || buildHelpMessage(lang),
      drafts: [],
      requiresConfirmation: false,
    };
  }

  if (intent === 'safe_to_spend') {
    const safeToSpend = computeSafeToSpendToday(ctx);
    const simRaw = parsed.simulateSpendToday;
    const simAmount =
      simRaw !== null && simRaw !== undefined ? parseSafeAmount(simRaw) : null;
    const simulation =
      simAmount !== null ? safeToSpend.simulateTomorrowAfterSpend(simAmount) : undefined;
    const message =
      llmMessage && !hasNumericOrCurrencyClaim(llmMessage)
        ? llmMessage
        : formatSafeToSpendReply(safeToSpend, lang, simulation);
    return {
      intent,
      message,
      drafts: [],
      safeToSpend,
      simulation,
      requiresConfirmation: false,
    };
  }

  if (intent === 'spending_breakdown') {
    const rawMonth = typeof parsed.monthKey === 'string' ? parsed.monthKey.trim() : undefined;
    const validMonth = rawMonth && MONTH_KEY_RE.test(rawMonth) ? rawMonth : undefined;
    const spendingBreakdown = computeSpendingBreakdown(ctx, validMonth);
    const message =
      llmMessage && !hasNumericOrCurrencyClaim(llmMessage)
        ? llmMessage
        : formatSpendingBreakdownReply(spendingBreakdown, lang);
    return {
      intent,
      message,
      drafts: [],
      spendingBreakdown,
      requiresConfirmation: false,
    };
  }

  if (intent === 'confirm_bill_paid') {
    const billQuery =
      typeof parsed.billQuery === 'string' && parsed.billQuery.trim()
        ? parsed.billQuery.trim()
        : llmMessage;
    const billAmount =
      parsed.billAmount !== null && parsed.billAmount !== undefined
        ? parseSafeAmount(parsed.billAmount)
        : null;
    const billMatch = matchBillPaymentIntent(billQuery, ctx, billAmount);
    const hasMatch = Boolean(billMatch.matched && billMatch.bestMatch);
    const message =
      hasMatch && llmMessage && !hasNumericOrCurrencyClaim(llmMessage)
        ? llmMessage
        : formatBillMatchReply(billMatch, lang);
    return {
      intent,
      message,
      drafts: hasMatch && billMatch.bestMatch ? [billMatch.bestMatch.draft] : [],
      billMatch,
      requiresConfirmation: hasMatch,
    };
  }

  if (intent === 'add_purchase') {
    const rawEntries = Array.isArray(parsed.drafts)
      ? parsed.drafts
      : Array.isArray(parsed.items)
        ? parsed.items
        : [];
    const drafts: AiTransactionDraft[] = [];

    for (const entry of rawEntries) {
      if (drafts.length >= 25) break;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const rawObj = entry as Record<string, unknown>;
      const safeAmount = parseSafeAmount(rawObj.amount);
      if (safeAmount === null) continue;

      const singleNormalized = parseAiReceiptResponse(
        JSON.stringify({ items: [{ ...rawObj, amount: safeAmount }] }),
        { todayYmd, defaultType: 'daily' },
      );
      const item = singleNormalized.items[0];
      if (!item) continue;

      const resolved = resolveTagAndCard(item, {
        tags: activeTags.map((t) => ({ id: t.id, name: t.name })),
        tagKeywords: activeKeywords.map((k) => ({ tagId: k.tagId, keyword: k.keyword })),
        creditCards: activeCards.map((c) => ({ id: c.id, name: c.name })),
      });
      const isRecurring = rawObj.isRecurring === true;
      const rawFreq =
        typeof rawObj.recurringFrequency === 'string'
          ? rawObj.recurringFrequency.trim()
          : '';
      const recurringFrequency =
        isRecurring && VALID_FREQUENCIES.has(rawFreq as NonNullable<Transaction['recurringFrequency']>)
          ? (rawFreq as NonNullable<Transaction['recurringFrequency']>)
          : isRecurring
            ? 'monthly'
            : undefined;
      const rawType = typeof rawObj.type === 'string' ? rawObj.type.trim() : '';
      const resolvedType: AiTransactionType = VALID_TYPES.has(
        resolved.resolvedType as AiTransactionType,
      )
        ? resolved.resolvedType
        : VALID_TYPES.has(rawType as AiTransactionType)
          ? (rawType as AiTransactionType)
          : 'daily';

      drafts.push({
        id: `ai-draft-${drafts.length + 1}`,
        description: item.description,
        amount: safeAmount,
        type: resolvedType,
        date: item.date,
        tagId: resolved.tagId,
        tagName: resolved.tagName,
        cardId: resolved.cardId,
        cardName: resolved.cardName,
        installments: item.installments ?? null,
        isRecurring,
        recurringFrequency,
        confidence: item.confidence,
      });
    }

    const message =
      drafts.length > 0
        ? llmMessage && !hasNumericOrCurrencyClaim(llmMessage)
          ? llmMessage
          : formatPurchaseDraftsReply(drafts, lang)
        : llmMessage || buildHelpMessage(lang);

    return {
      intent: drafts.length > 0 ? 'add_purchase' : 'help',
      message,
      drafts,
      requiresConfirmation: drafts.length > 0,
    };
  }

  return {
    intent,
    message: llmMessage || buildHelpMessage(lang),
    drafts: [],
    requiresConfirmation: false,
  };
}
