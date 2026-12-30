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
import { aggregateUpcomingBills } from './upcomingBills';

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
}

export type AiAssistantIntent =
  | 'add_purchase'
  | 'safe_to_spend'
  | 'spending_breakdown'
  | 'confirm_bill_paid'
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
  requiresConfirmation: boolean;
}

const VALID_INTENTS = new Set<AiAssistantIntent>([
  'add_purchase',
  'safe_to_spend',
  'spending_breakdown',
  'confirm_bill_paid',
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

function centsToAmount(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return cents / 100;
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

function stripAmountTokenCheck(segment: string): string {
  return segment
    .replace(/R\$\s*\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?/gi, ' ')
    .replace(/R\$\s*\d+(?:[.,]\d{1,2})?/gi, ' ')
    .replace(/\b\d{1,2}x\b/gi, ' ')
    .replace(/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasMonetaryAmount(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return false;
  if (/R\$\s*\d/i.test(trimmed)) return true;

  const withoutInstAndDates = stripAmountTokenCheck(trimmed);
  const matches = withoutInstAndDates.match(
    /(?:^|\s)(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$|[.,;!?])/g,
  );
  if (!matches || matches.length === 0) return false;
  for (const token of matches) {
    if (parseFlexibleAmount(token) !== null) {
      return true;
    }
  }
  return false;
}

function isPureModifierSegment(segment: string): boolean {
  const norm = normalizeText(segment);
  if (!norm) return true;
  if (/^\d{1,2}\s*x$/.test(norm)) return true;
  return /^(?:no\s+cartao|no\s+credito|cartao|credito|credit|debito|pix|dinheiro|todo\s+mes|mensal|semanal|anual|hoje|ontem|today|yesterday)(?:\s+.*)?$/.test(
    norm,
  ) && !hasMonetaryAmount(segment);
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
    const part = parts[i];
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
  const daysRemaining = Math.max(1, Math.floor(safeBaseline.daysRemainingInMonth || 1));
  const daysAfterToday = Math.max(0, Math.floor(safeBaseline.daysRemainingAfterToday || 0));

  const remainingTodayCents = Math.max(0, safeTodayCents - extraCents);

  let tomorrowAllowanceCents: number;
  if (daysAfterToday === 0) {
    const totalTodayCents = spentTodayCents + extraCents;
    const overspendTodayCents = Math.max(0, totalTodayCents - dailyTargetCents);
    tomorrowAllowanceCents = Math.max(0, dailyTargetCents - overspendTodayCents);
  } else if (dailyTargetCents > 0) {
    const remainingPoolCents = dailyTargetCents * daysRemaining - spentTodayCents - extraCents;
    tomorrowAllowanceCents = Math.max(0, Math.round(remainingPoolCents / daysAfterToday));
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

  const activeTxs = getActiveBaseTransactions(ctx.transactions);
  const activeCards = getActiveCreditCards(ctx.creditCards);

  // Today's actual spending (based on transaction date, before cycle shifting)
  const todayExpanded = expandRecurringTransactions(activeTxs, anchorDate, anchorDate);
  let spentTodayCents = 0;
  for (const tx of todayExpanded) {
    if (!isSpendingOutflowType(tx.type)) continue;
    if (getDateKey(tx.date) !== todayYmd) continue;
    spentTodayCents += toPositiveCents(tx.amount);
  }

  // Monthly cashflow projection (with credit card cycle shifting aligned with ledgerEngine)
  const shiftedTxs = applyCreditCardCycles(activeTxs, activeCards);
  const openingBaseCents = toCents(ctx.startingBalance ?? 0);
  const priorBalanceCents = Math.round(calculateOpeningBalance(shiftedTxs, monthStart) * 100);
  const monthExpanded = expandRecurringTransactions(shiftedTxs, monthStart, monthEnd);

  let currentMonthIncomeCents = 0;
  let currentMonthOutflowCents = 0;

  for (const tx of monthExpanded) {
    const txKey = getDateKey(tx.date);
    if (!txKey || txKey < monthStartKey || txKey > monthEndKey) continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;
    if (tx.type === 'income') {
      currentMonthIncomeCents += cents;
    } else if (isCashOutflowType(tx.type)) {
      currentMonthOutflowCents += cents;
    }
  }

  const projectedMonthEndBalanceCents =
    openingBaseCents + priorBalanceCents + currentMonthIncomeCents - currentMonthOutflowCents;

  // Upcoming bills due from today through end of month
  const upcomingSummary = aggregateUpcomingBills({
    transactions: activeTxs,
    creditCards: activeCards,
    today: anchorDate,
    windowDays: daysRemainingAfterToday,
  });
  const upcomingBillsRemainingTotalCents = toPositiveCents(upcomingSummary.totalAmount);
  const upcomingBillsCount = upcomingSummary.items.filter(
    (item) => toPositiveCents(item.amount) > 0,
  ).length;

  // Daily target: explicit ctx.dailyTarget > budgetCategories > derived from month balance
  let explicitDailyTargetCents = 0;
  if (typeof ctx.dailyTarget === 'number' && Number.isFinite(ctx.dailyTarget) && ctx.dailyTarget > 0) {
    explicitDailyTargetCents = toPositiveCents(ctx.dailyTarget);
  } else if (ctx.budgetCategories && ctx.budgetCategories.length > 0) {
    const calc = calculateDailyBudget([...ctx.budgetCategories], daysInMonth);
    explicitDailyTargetCents = toPositiveCents(calc.daily);
  }

  let dailyTargetCents: number;
  let safeToSpendTodayCents: number;

  if (explicitDailyTargetCents > 0) {
    dailyTargetCents = explicitDailyTargetCents;
    safeToSpendTodayCents = Math.max(0, dailyTargetCents - spentTodayCents);
  } else {
    const discretionaryPoolCents = Math.max(0, projectedMonthEndBalanceCents + spentTodayCents);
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

function normalizeMerchantKey(raw: string): { key: string; display: string } {
  let clean = (raw || '').trim();
  clean = stripInstallmentSuffix(clean);
  clean = clean.replace(SPLIT_NOTE_STRIP_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return { key: '__unknown__', display: '' };
  }
  return {
    key: normalizeText(clean),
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
      budgetByNormName.set(normalizeText(cat.name), cents);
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
    totalSpentCents += cents;

    const matchedTag = tx.tagId ? tagById.get(tx.tagId) : undefined;
    const tagKey = matchedTag ? matchedTag.id : '__untagged__';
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
    tagAcc.amountCents += cents;
    tagAcc.count += 1;

    const merchant = normalizeMerchantKey(tx.description);
    if (merchant.key !== '__unknown__') {
      let mAcc = merchantBuckets.get(merchant.key);
      if (!mAcc) {
        mAcc = { display: merchant.display, amountCents: 0, count: 0 };
        merchantBuckets.set(merchant.key, mAcc);
      }
      mAcc.amountCents += cents;
      mAcc.count += 1;
    }
  }

  let previousMonthSpentCents = 0;
  for (const tx of prevExpanded) {
    if (!isSpendingOutflowType(tx.type)) continue;
    previousMonthSpentCents += toPositiveCents(tx.amount);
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
      const limitCents = acc.tagId
        ? (budgetByTagId.get(acc.tagId) ?? budgetByNormName.get(normalizeText(acc.name)) ?? 0)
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
    /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
  );
  if (currencyMatch) {
    amountOverride = parseFlexibleAmount(currencyMatch[1]);
    working = working.replace(currencyMatch[0], ' ');
  } else {
    const numMatch = working.match(
      /(?:^|\s)(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$|[.,!?])/,
    );
    if (numMatch) {
      amountOverride = parseFlexibleAmount(numMatch[1]);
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

/**
 * Match a natural-language bill payment confirmation ("paguei a Claro agora")
 * against upcoming/overdue recurring bills, installments, and credit cards.
 * Never mutates state — returns a ready draft for 1-tap confirmation.
 */
export function matchBillPaymentIntent(
  text: string,
  ctx: AiAssistantContext,
): BillPaymentMatchResult {
  const lang = getLang(ctx);
  const anchorDate = resolveAnchorDate(ctx.todayYmd);
  const todayYmd = toDateKey(anchorDate);
  const activeTxs = getActiveBaseTransactions(ctx.transactions);
  const activeCards = getActiveCreditCards(ctx.creditCards);

  const { query, amountOverride } = extractBillQueryAndAmount(text);

  // Look back 15 days (overdue) and forward 30 days (upcoming)
  const lookbackStart = toLocalNoonDate(addDays(anchorDate, -15));
  const summary = aggregateUpcomingBills({
    transactions: activeTxs,
    creditCards: activeCards,
    today: lookbackStart,
    windowDays: 45,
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
    const dueDate = parseDateKey(item.dueDateKey);
    const daysUntil = Number.isNaN(dueDate.getTime())
      ? item.daysUntil
      : differenceInCalendarDays(dueDate, anchorDate);
    const overdue = daysUntil < 0;
    const resolvedAmount = amountOverride ?? item.amount;
    const title = item.title || item.cardName || '';
    if (!title) continue;

    // For card_due with 0 rolled-up charges and no amountOverride, check open statement
    let effectiveAmount = resolvedAmount;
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
    const tagId =
      item.tagId ??
      findMatchingTagId(
        title,
        ctx.tagKeywords.map((k) => ({ tagId: k.tagId, keyword: k.keyword })),
      );
    const matchedTag = tagId ? ctx.tags.find((t) => t.id === tagId) : undefined;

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
    const stmtAmount =
      amountOverride ?? (stmt.closedStatement?.total || stmt.openStatement.total || 0);
    const score = query ? scoreBillMatch(query, normalizeText(card.name)) : 0;
    const dueDateKey = stmt.dueCountdown?.dateKey ?? todayYmd;
    const daysUntil = stmt.dueCountdown?.daysUntil ?? 0;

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
  const matched = Boolean(top && top.score >= 50 && top.amount > 0);

  return {
    matched,
    query,
    bestMatch: matched ? top : null,
    candidates: candidates.slice(0, 5),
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
  const activeCards = getActiveCreditCards(ctx.creditCards);
  const activeTags = (ctx.tags ?? []).filter((t) => t != null && t.deletedAt == null);
  const activeKeywords = (ctx.tagKeywords ?? []).filter((k) => k != null && k.deletedAt == null);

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
      return `Found "${b.title}" (${formatCurrency(b.amount, 'en')}, due ${b.dueDateKey}). Tap confirm below to record this payment.`;
    }
    return `Encontrei "${b.title}" (${formatCurrency(b.amount, 'pt')}, vencimento ${b.dueDateKey}). Toque em confirmar abaixo para lançar o pagamento.`;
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

function buildHelpMessage(lang: AiLanguage): string {
  if (lang === 'en') {
    return 'Try: "spent 32 on uber and 18 at bakery", "how much can I spend today?", "where am I spending most?", or "paid Netflix".';
  }
  return 'Tente: "gastei 32 no uber e 18 na padaria", "quanto posso gastar hoje?", "onde eu tô gastando mais?" ou "paguei a Claro agora".';
}

function hasBillPaymentCue(norm: string): boolean {
  return /\b(?:ja\s+paguei|paguei|quitei|quitado|marcar\s+como\s+pago|paid|mark\s+.*paid)\b/.test(
    norm,
  );
}

/**
 * Deterministic offline financial assistant router.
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

  // 3. Safe to spend / What-if spend today simulation
  if (
    /\b(?:quanto\s+(?:eu\s+)?(?:posso|consigo|da\s+pra|sobra|tenho\s+pra)\s+gastar|quanto\s+sobra\s+hoje|limite\s+(?:de\s+)?hoje|limite\s+diario|posso\s+gastar|e\s+se\s+(?:eu\s+)?gastar|se\s+(?:eu\s+)?gastar|how\s+much\s+can\s+i\s+spend|safe\s+to\s+spend|daily\s+allowance|what\s+if\s+i\s+spend)\b/.test(
      norm,
    )
  ) {
    const safeToSpend = computeSafeToSpendToday(ctx);
    let simulation: TomorrowSpendSimulation | undefined;
    const simMatch = norm.match(
      /(?:e\s+se\s+(?:eu\s+)?gastar|se\s+(?:eu\s+)?gastar|posso\s+gastar|what\s+if\s+i\s+spend|if\s+i\s+spend)\s+(?:r\$\s*)?(\d+(?:[.,]\d{1,2})?)/i,
    );
    if (simMatch) {
      const simAmount = parseFlexibleAmount(simMatch[1]);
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

/**
 * Build a compact, privacy-conscious system prompt for any LLM provider.
 * Includes tag names, card names, precomputed safe-to-spend and breakdown snapshots,
 * and strict JSON schema instructions.
 */
export function buildAiChatSystemPrompt(ctx: AiAssistantContext): string {
  const lang = getLang(ctx);
  const safe = computeSafeToSpendToday(ctx);
  const breakdown = computeSpendingBreakdown(ctx);
  const activeTags = (ctx.tags ?? []).filter((t) => t != null && t.deletedAt == null);
  const activeCards = getActiveCreditCards(ctx.creditCards);

  const upcoming = aggregateUpcomingBills({
    transactions: getActiveBaseTransactions(ctx.transactions),
    creditCards: activeCards,
    today: resolveAnchorDate(ctx.todayYmd),
    windowDays: 30,
  });

  const tagNames = activeTags.length > 0 ? activeTags.map((t) => t.name).join(', ') : '(none)';
  const cardNames = activeCards.length > 0 ? activeCards.map((c) => c.name).join(', ') : '(none)';
  const billNames =
    upcoming.items.length > 0
      ? upcoming.items
          .slice(0, 10)
          .map((b) => `${b.title} (${b.amount.toFixed(2)}, due ${b.dueDateKey})`)
          .join('; ')
      : '(none)';
  const topTagSummary =
    breakdown.topTags.length > 0
      ? breakdown.topTags
          .slice(0, 5)
          .map((t) => `${t.name}: ${t.amount.toFixed(2)}`)
          .join(', ')
      : '(none)';

  return [
    'You are Prumo AI, a concise personal finance assistant inside the Prumo app.',
    `Preferred reply language: ${lang === 'en' ? 'English' : 'Portuguese (PT-BR)'}.`,
    `Today's date: ${safe.todayYmd}.`,
    `User tags: ${tagNames}.`,
    `User credit cards: ${cardNames}.`,
    `Snapshot safe-to-spend: dailyTarget=${safe.dailyTarget.toFixed(2)}, spentToday=${safe.spentToday.toFixed(2)}, safeToday=${safe.safeToSpendToday.toFixed(2)}, safeTomorrow=${safe.safeToSpendTomorrow.toFixed(2)}, upcomingBillsRemaining=${safe.upcomingBillsRemainingTotal.toFixed(2)}.`,
    `Snapshot month spending (${breakdown.monthKey}): total=${breakdown.totalSpent.toFixed(2)}, prevMonth=${breakdown.previousMonthSpent.toFixed(2)}, topTags=[${topTagSummary}].`,
    `Upcoming/open bills: ${billNames}.`,
    '',
    'Respond ONLY with a single valid JSON object matching this exact schema (no markdown fences):',
    '{',
    '  "intent": "add_purchase | safe_to_spend | spending_breakdown | confirm_bill_paid | undo | help",',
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
    '  "billQuery": "Bill or card name if confirm_bill_paid else null",',
    '  "billAmount": null,',
    '  "monthKey": "YYYY-MM or null",',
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
 * so financial math, tags, cards, and bill matches are always accurate and grounded.
 */
export function parseAiChatStructuredResponse(
  rawText: string,
  ctx: AiAssistantContext,
): AiAssistantReply {
  const lang = getLang(ctx);
  const anchorDate = resolveAnchorDate(ctx.todayYmd);
  const todayYmd = toDateKey(anchorDate);
  const activeTags = (ctx.tags ?? []).filter((t) => t != null && t.deletedAt == null);
  const activeKeywords = (ctx.tagKeywords ?? []).filter((k) => k != null && k.deletedAt == null);
  const activeCards = getActiveCreditCards(ctx.creditCards);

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
      ? parsed.message.trim()
      : '';

  if (intent === 'safe_to_spend') {
    const safeToSpend = computeSafeToSpendToday(ctx);
    const simRaw = parsed.simulateSpendToday;
    const simAmount =
      simRaw !== null && simRaw !== undefined ? parseFlexibleAmount(simRaw) : null;
    const simulation =
      simAmount !== null ? safeToSpend.simulateTomorrowAfterSpend(simAmount) : undefined;
    return {
      intent,
      message: llmMessage || formatSafeToSpendReply(safeToSpend, lang, simulation),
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
    return {
      intent,
      message: llmMessage || formatSpendingBreakdownReply(spendingBreakdown, lang),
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
        ? parseFlexibleAmount(parsed.billAmount)
        : null;
    const queryWithAmount =
      billAmount !== null ? `${billQuery} ${billAmount}` : billQuery;
    const billMatch = matchBillPaymentIntent(queryWithAmount, ctx);
    return {
      intent,
      message:
        billMatch.matched && billMatch.bestMatch
          ? llmMessage || formatBillMatchReply(billMatch, lang)
          : formatBillMatchReply(billMatch, lang),
      drafts: billMatch.matched && billMatch.bestMatch ? [billMatch.bestMatch.draft] : [],
      billMatch,
      requiresConfirmation: Boolean(billMatch.matched && billMatch.bestMatch),
    };
  }

  if (intent === 'add_purchase') {
    const normalizedPayload = parseAiReceiptResponse(
      JSON.stringify({ items: Array.isArray(parsed.drafts) ? parsed.drafts : parsed.items ?? [] }),
      { todayYmd, defaultType: 'daily' },
    );

    const rawDrafts = Array.isArray(parsed.drafts) ? parsed.drafts : [];
    const drafts: AiTransactionDraft[] = normalizedPayload.items.map((item, idx) => {
      const rawObj = (rawDrafts[idx] ?? {}) as Record<string, unknown>;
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

      return {
        id: `ai-draft-${idx + 1}`,
        description: item.description,
        amount: item.amount,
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
      };
    });

    return {
      intent: drafts.length > 0 ? 'add_purchase' : 'help',
      message:
        llmMessage ||
        (drafts.length > 0 ? formatPurchaseDraftsReply(drafts, lang) : buildHelpMessage(lang)),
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
