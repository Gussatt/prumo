import {
  addDays,
  differenceInCalendarDays,
  endOfMonth,
  getDaysInMonth,
  startOfMonth,
  subDays,
  subMonths,
} from 'date-fns';
import type { BudgetCategory, CreditCard, Tag, Transaction } from '../db/db';
import { calculateDailyBudget } from './budgetCalc';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { stripInstallmentSuffix } from './installments';
import { calculateOpeningBalance, expandRecurringTransactions } from './recurrence';
import { parseTagBudgetsConfig, TAG_BUDGETS_CONFIG_KEY } from './tagBudgets';
import { aggregateUpcomingBills, resolveUpcomingCardDueDates } from './upcomingBills';

export interface McpSafeToSpendInput {
  todayYmd: string;
  transactions: Transaction[];
  tags: Tag[];
  creditCards: CreditCard[];
  budgetCategories?: BudgetCategory[];
  config?: ReadonlyArray<{ key: string; value: string }>;
  dailyTargetOverride?: number;
  simulateSpendToday?: number;
}

export interface McpSafeToSpendResult {
  today: string;
  month: string;
  days_remaining_in_month: number;
  spent_today: number;
  daily_target: number;
  upcoming_bills_remaining: number;
  safe_to_spend_today: number;
  safe_to_spend_tomorrow: number;
  simulated_tomorrow_allowance?: number;
  status: 'on_track' | 'caution' | 'over_budget' | 'no_target';
}

export interface McpSpendingBreakdownInput {
  month: string;
  topLimit?: number;
  transactions: Transaction[];
  tags: Tag[];
  creditCards: CreditCard[];
  config?: ReadonlyArray<{ key: string; value: string }>;
}

export interface McpSpendingTagItem {
  tag_id: string | null;
  tag_name: string;
  color: string | null;
  amount: number;
  share_percent: number;
  transaction_count: number;
  monthly_budget: number | null;
  budget_usage_percent: number | null;
  budget_status: 'under' | 'warning' | 'over' | null;
}

export interface McpSpendingMerchantItem {
  merchant: string;
  amount: number;
  share_percent: number;
  transaction_count: number;
}

export interface McpOverBudgetTagItem {
  tag_id: string;
  tag_name: string;
  monthly_budget: number;
  spent_amount: number;
  over_amount: number;
  budget_usage_percent: number;
}

export interface McpSpendingBreakdownResult {
  month: string;
  total_spent: number;
  previous_month_spent: number;
  delta_percent: number | null;
  top_tags: McpSpendingTagItem[];
  top_merchants: McpSpendingMerchantItem[];
  over_budget_tags: McpOverBudgetTagItem[];
}

export interface MatchedBillCandidate {
  kind: 'recurring' | 'card_due' | 'installment';
  title: string;
  dueDate: string;
  status: 'overdue' | 'due_today' | 'upcoming';
  daysUntil: number;
  expectedAmount: number;
  sourceId: string;
  cardId: string | null;
  cardName: string | null;
  tagId: string | null;
  paymentDescription: string;
  score: number;
}

export type MatchBillResult =
  | { ok: true; match: MatchedBillCandidate }
  | { ok: false; code: 'bill_not_found'; error: string };

function toPositiveCents(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : 0;
}

function centsToAmount(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return Math.round(cents) / 100;
}

function normalizeMatchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAlnum(value: string): string {
  return normalizeMatchText(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripMerchantSuffixes(description: string): string {
  return stripInstallmentSuffix(description)
    .replace(/\s*\[div\.[^\]]+\]\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSettledBillPaymentMatch(
  billTitle: string,
  kind: 'recurring' | 'card_due' | 'installment',
  cardName: string | undefined,
  settledNonRecurringExpenses: ReadonlyArray<{ normDesc: string; dateKey: string }>,
  minDateKey: string,
  maxDateKey: string,
): boolean {
  const billNorm = normalizeAlnum(billTitle);
  const cardNorm = cardName ? normalizeAlnum(cardName) : '';
  for (const paid of settledNonRecurringExpenses) {
    if (paid.dateKey < minDateKey || paid.dateKey > maxDateKey) continue;
    if (kind === 'card_due' && cardNorm) {
      if (
        paid.normDesc === cardNorm ||
        paid.normDesc === `fatura ${cardNorm}` ||
        paid.normDesc === `pagamento fatura ${cardNorm}` ||
        (paid.normDesc.includes('fatura') && paid.normDesc.includes(cardNorm))
      ) {
        return true;
      }
    } else if (billNorm) {
      if (
        paid.normDesc === billNorm ||
        paid.normDesc === `pagamento ${billNorm}` ||
        paid.normDesc.includes(billNorm) ||
        (paid.normDesc.length >= 3 && billNorm.includes(paid.normDesc))
      ) {
        return true;
      }
    }
  }
  return false;
}

export function computeMcpSafeToSpend(input: McpSafeToSpendInput): McpSafeToSpendResult {
  const todayDate = parseDateKey(input.todayYmd);
  const safeToday = Number.isNaN(todayDate.getTime()) ? toLocalNoonDate(new Date()) : todayDate;
  const todayYmd = toDateKey(safeToday);
  const month = todayYmd.slice(0, 7);

  const monthStart = toLocalNoonDate(startOfMonth(safeToday));
  const monthEnd = toLocalNoonDate(endOfMonth(safeToday));
  const monthStartKey = toDateKey(monthStart);
  const monthEndKey = toDateKey(monthEnd);
  const daysInMonth = getDaysInMonth(monthStart);
  const dayOfMonth = safeToday.getDate();
  const daysRemainingInMonth = Math.max(1, daysInMonth - dayOfMonth + 1);
  const daysAfterToday = Math.max(0, daysInMonth - dayOfMonth);

  const activeTags = (input.tags ?? []).filter((t) => t && t.deletedAt == null);
  const tagMap = new Map<string, Tag>();
  for (const tag of activeTags) {
    tagMap.set(tag.id, tag);
  }

  const activeCards = (input.creditCards ?? []).filter((c) => c && c.deletedAt == null);
  const activeTransactions = (input.transactions ?? []).filter((tx) => {
    if (!tx || tx.deletedAt != null) return false;
    if (typeof tx.id === 'string' && (tx.id.startsWith('virtual-') || tx.id.includes('__occ_'))) {
      return false;
    }
    if (tx.tagId) {
      const tag = tagMap.get(tx.tagId);
      if (tag && tag.calcSaldos === false) return false;
    }
    return true;
  });

  const divisorEntry = (input.config ?? []).find((c) => c.key === 'daily_divisor');
  const parsedDivisor = divisorEntry ? Number(divisorEntry.value) : 30;
  const dailyDivisor =
    Number.isFinite(parsedDivisor) && parsedDivisor >= 1 ? parsedDivisor : 30;

  let dailyTargetCents = 0;
  if (input.dailyTargetOverride !== undefined && Number.isFinite(input.dailyTargetOverride)) {
    dailyTargetCents = Math.max(0, Math.round(input.dailyTargetOverride * 100));
  } else {
    const activeBudgets = (input.budgetCategories ?? []).filter((b) => b && b.deletedAt == null);
    if (activeBudgets.length > 0) {
      dailyTargetCents = Math.max(
        0,
        Math.round(calculateDailyBudget(activeBudgets, dailyDivisor).daily * 100),
      );
    }
  }

  const cycled = applyCreditCardCycles(activeTransactions, activeCards);
  const expanded = expandRecurringTransactions(cycled, monthStart, monthEnd);
  const openingBalanceCents = Math.round(calculateOpeningBalance(cycled, monthStart) * 100);

  const settledNonRecurringExpenses: Array<{ normDesc: string; dateKey: string }> = [];
  for (const tx of activeTransactions) {
    if (tx.type === 'expense' && !tx.isRecurring && !tx.installmentGroupId) {
      const dk = getDateKey(tx.date);
      if (dk && dk >= monthStartKey && dk <= todayYmd) {
        const normDesc = normalizeAlnum(tx.description ?? '');
        if (normDesc) settledNonRecurringExpenses.push({ normDesc, dateKey: dk });
      }
    }
  }

  const settledCardIds = new Set<string>();
  for (const card of activeCards) {
    if (
      isSettledBillPaymentMatch(
        card.name,
        'card_due',
        card.name,
        settledNonRecurringExpenses,
        monthStartKey,
        todayYmd,
      )
    ) {
      settledCardIds.add(card.id);
    }
  }

  const upcomingSummary = aggregateUpcomingBills({
    transactions: activeTransactions,
    creditCards: activeCards,
    today: safeToday,
    windowDays: daysAfterToday,
  });

  let upcomingBillsRemainingCents = 0;
  const upcomingUnpaidTodayIds = new Set<string>();

  for (const bill of upcomingSummary.items) {
    if (bill.dueDateKey < todayYmd || bill.dueDateKey > monthEndKey) continue;
    const cents = toPositiveCents(bill.amount);
    if (cents <= 0) continue;

    const settled = isSettledBillPaymentMatch(
      bill.title,
      bill.kind,
      bill.cardName,
      settledNonRecurringExpenses,
      monthStartKey,
      todayYmd,
    );
    if (settled) continue;

    upcomingBillsRemainingCents += cents;
    if (bill.dueDateKey === todayYmd) {
      upcomingUnpaidTodayIds.add(bill.sourceId ?? bill.id);
      if (bill.kind === 'card_due' && bill.cardId) {
        upcomingUnpaidTodayIds.add(`card_due:${bill.cardId}`);
      }
    }
  }

  let spentTodayCents = 0;
  let spentBeforeTodayDailyCents = 0;
  let scheduledFutureDailyCents = 0;
  let monthIncomeCents = 0;
  let monthSavingsCents = 0;
  let settledNonDailyOutflowsCents = 0;

  for (const tx of expanded) {
    const dk = getDateKey(tx.date);
    if (!dk || dk < monthStartKey || dk > monthEndKey) continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;

    if (tx.type === 'income') {
      monthIncomeCents += cents;
    } else if (tx.type === 'savings') {
      monthSavingsCents += cents;
    } else if (tx.type === 'daily') {
      if (dk === todayYmd) {
        spentTodayCents += cents;
      } else if (dk < todayYmd) {
        spentBeforeTodayDailyCents += cents;
      } else {
        scheduledFutureDailyCents += cents;
      }
    } else if (tx.type === 'expense' || tx.type === 'credit') {
      if (dk <= todayYmd) {
        if (tx.type === 'credit' && tx.cardId && settledCardIds.has(tx.cardId)) {
          continue;
        }
        if (tx.type === 'expense' && (tx.isRecurring || Boolean(tx.installmentGroupId))) {
          const rawTitle = (tx.description ?? '').trim();
          const billTitle = tx.installmentGroupId
            ? stripInstallmentSuffix(rawTitle) || rawTitle
            : rawTitle;
          if (
            isSettledBillPaymentMatch(
              billTitle,
              tx.installmentGroupId ? 'installment' : 'recurring',
              undefined,
              settledNonRecurringExpenses,
              monthStartKey,
              todayYmd,
            )
          ) {
            continue;
          }
        }
      }

      if (dk < todayYmd) {
        settledNonDailyOutflowsCents += cents;
      } else if (dk === todayYmd) {
        const isInUpcomingToday =
          upcomingUnpaidTodayIds.has(tx.sourceId) ||
          upcomingUnpaidTodayIds.has(tx.id) ||
          (tx.type === 'credit' && tx.cardId && upcomingUnpaidTodayIds.has(`card_due:${tx.cardId}`));
        if (!isInUpcomingToday) {
          settledNonDailyOutflowsCents += cents;
        }
      } else if (
        tx.type === 'expense' &&
        !tx.isRecurring &&
        !tx.installmentGroupId
      ) {
        // Standalone one-off future expense in the same month counts as upcoming bill
        upcomingBillsRemainingCents += cents;
      }
    }
  }

  const cashPoolBeforeTodayCents =
    openingBalanceCents +
    monthIncomeCents -
    monthSavingsCents -
    settledNonDailyOutflowsCents -
    upcomingBillsRemainingCents -
    spentBeforeTodayDailyCents -
    scheduledFutureDailyCents;

  const hasCashflowContext = monthIncomeCents > 0 || openingBalanceCents > 0;
  const monthlyDailyTargetCents = dailyTargetCents * daysInMonth;
  const budgetPoolBeforeTodayCents = Math.min(
    daysRemainingInMonth * dailyTargetCents,
    monthlyDailyTargetCents - spentBeforeTodayDailyCents - scheduledFutureDailyCents,
  );

  let poolBeforeTodayCents = 0;
  if (dailyTargetCents > 0 && hasCashflowContext) {
    poolBeforeTodayCents = Math.min(budgetPoolBeforeTodayCents, cashPoolBeforeTodayCents);
  } else if (dailyTargetCents > 0) {
    poolBeforeTodayCents = budgetPoolBeforeTodayCents;
  } else if (hasCashflowContext) {
    poolBeforeTodayCents = cashPoolBeforeTodayCents;
  }

  const todayGrossAllowanceCents = Math.max(
    0,
    Math.floor(poolBeforeTodayCents / daysRemainingInMonth),
  );
  const safeToSpendTodayCents = Math.max(0, todayGrossAllowanceCents - spentTodayCents);
  const remainingPoolAfterTodayCents = poolBeforeTodayCents - spentTodayCents;

  const safeToSpendTomorrowCents =
    daysAfterToday > 0
      ? Math.max(0, Math.floor(remainingPoolAfterTodayCents / daysAfterToday))
      : dailyTargetCents;

  let simulatedTomorrowAllowance: number | undefined;
  if (input.simulateSpendToday !== undefined && Number.isFinite(input.simulateSpendToday)) {
    const simCents = Math.max(0, Math.round(input.simulateSpendToday * 100));
    simulatedTomorrowAllowance =
      daysAfterToday > 0
        ? centsToAmount(Math.max(0, Math.floor((remainingPoolAfterTodayCents - simCents) / daysAfterToday)))
        : centsToAmount(dailyTargetCents);
  }

  let status: McpSafeToSpendResult['status'];
  if (dailyTargetCents === 0 && !hasCashflowContext) {
    status = 'no_target';
  } else if (remainingPoolAfterTodayCents <= 0 || safeToSpendTodayCents <= 0) {
    status = 'over_budget';
  } else if (dailyTargetCents > 0 && safeToSpendTodayCents < Math.round(dailyTargetCents * 0.5)) {
    status = 'caution';
  } else {
    status = 'on_track';
  }

  return {
    today: todayYmd,
    month,
    days_remaining_in_month: daysRemainingInMonth,
    spent_today: centsToAmount(spentTodayCents),
    daily_target: centsToAmount(dailyTargetCents),
    upcoming_bills_remaining: centsToAmount(upcomingBillsRemainingCents),
    safe_to_spend_today: centsToAmount(safeToSpendTodayCents),
    safe_to_spend_tomorrow: centsToAmount(safeToSpendTomorrowCents),
    ...(simulatedTomorrowAllowance !== undefined
      ? { simulated_tomorrow_allowance: simulatedTomorrowAllowance }
      : {}),
    status,
  };
}

export function computeMcpSpendingBreakdown(
  input: McpSpendingBreakdownInput,
): McpSpendingBreakdownResult {
  const monthStart = parseDateKey(`${input.month}-01`);
  const safeMonthStart = Number.isNaN(monthStart.getTime())
    ? toLocalNoonDate(startOfMonth(new Date()))
    : monthStart;
  const month = toDateKey(safeMonthStart).slice(0, 7);
  const monthEnd = toLocalNoonDate(endOfMonth(safeMonthStart));

  const prevMonthStart = toLocalNoonDate(startOfMonth(subMonths(safeMonthStart, 1)));
  const prevMonthEnd = toLocalNoonDate(endOfMonth(prevMonthStart));
  const prevMonth = toDateKey(prevMonthStart).slice(0, 7);

  const topLimit =
    typeof input.topLimit === 'number' && Number.isInteger(input.topLimit) && input.topLimit >= 1
      ? Math.min(25, input.topLimit)
      : 5;

  const activeTags = (input.tags ?? []).filter((t) => t && t.deletedAt == null);
  const tagMap = new Map<string, Tag>();
  for (const tag of activeTags) {
    tagMap.set(tag.id, tag);
  }
  const activeCards = (input.creditCards ?? []).filter((c) => c && c.deletedAt == null);
  const activeTransactions = (input.transactions ?? []).filter(
    (tx) =>
      tx &&
      tx.deletedAt == null &&
      !(typeof tx.id === 'string' && (tx.id.startsWith('virtual-') || tx.id.includes('__occ_'))),
  );

  const cycled = applyCreditCardCycles(activeTransactions, activeCards);
  const currentExpanded = expandRecurringTransactions(cycled, safeMonthStart, monthEnd);
  const prevExpanded = expandRecurringTransactions(cycled, prevMonthStart, prevMonthEnd);

  const budgetsConfigEntry = (input.config ?? []).find((c) => c.key === TAG_BUDGETS_CONFIG_KEY);
  const budgetsByTagId = parseTagBudgetsConfig(budgetsConfigEntry?.value);

  let totalSpentCents = 0;
  let prevSpentCents = 0;

  const tagBuckets = new Map<
    string,
    { tagId: string | null; tagName: string; color: string | null; cents: number; count: number }
  >();
  const merchantBuckets = new Map<
    string,
    { merchant: string; cents: number; count: number }
  >();

  for (const tx of currentExpanded) {
    if (tx.type !== 'expense' && tx.type !== 'daily' && tx.type !== 'credit') continue;
    const dk = getDateKey(tx.date);
    if (!dk || dk.slice(0, 7) !== month) continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;

    totalSpentCents += cents;

    const matchedTag = tx.tagId ? tagMap.get(tx.tagId) ?? null : null;
    const tagKey = matchedTag ? `tag:${matchedTag.id}` : '__untagged__';
    const existingTagBucket = tagBuckets.get(tagKey);
    if (existingTagBucket) {
      existingTagBucket.cents += cents;
      existingTagBucket.count += 1;
    } else {
      tagBuckets.set(tagKey, {
        tagId: matchedTag?.id ?? null,
        tagName: matchedTag?.name ?? 'Sem tag',
        color: matchedTag?.color ?? null,
        cents,
        count: 1,
      });
    }

    const baseMerchant = stripMerchantSuffixes(tx.description ?? '') || 'Compra';
    const merchantKey = normalizeMatchText(baseMerchant) || 'compra';
    const existingMerchant = merchantBuckets.get(merchantKey);
    if (existingMerchant) {
      existingMerchant.cents += cents;
      existingMerchant.count += 1;
    } else {
      merchantBuckets.set(merchantKey, {
        merchant: baseMerchant,
        cents,
        count: 1,
      });
    }
  }

  for (const tx of prevExpanded) {
    if (tx.type !== 'expense' && tx.type !== 'daily' && tx.type !== 'credit') continue;
    const dk = getDateKey(tx.date);
    if (!dk || dk.slice(0, 7) !== prevMonth) continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;
    prevSpentCents += cents;
  }

  const deltaPercent =
    prevSpentCents > 0
      ? Math.round(((totalSpentCents - prevSpentCents) / prevSpentCents) * 1000) / 10
      : null;

  const isWarningSpend = (spentCents: number, capCents: number): boolean =>
    spentCents <= Number.MAX_SAFE_INTEGER / 5 && capCents <= Number.MAX_SAFE_INTEGER / 4
      ? spentCents * 5 >= capCents * 4
      : spentCents / capCents >= 0.8;

  const allTagItems: McpSpendingTagItem[] = Array.from(tagBuckets.values())
    .map((bucket) => {
      const cap =
        bucket.tagId && Object.hasOwn(budgetsByTagId, bucket.tagId)
          ? budgetsByTagId[bucket.tagId]
          : undefined;
      const capCents = cap ? Math.round(cap * 100) : 0;
      const usagePercent =
        capCents > 0 ? Math.round((bucket.cents / capCents) * 1000) / 10 : null;
      let budgetStatus: McpSpendingTagItem['budget_status'] = null;
      if (capCents > 0 && Number.isSafeInteger(capCents)) {
        if (bucket.cents > capCents) budgetStatus = 'over';
        else if (isWarningSpend(bucket.cents, capCents)) budgetStatus = 'warning';
        else budgetStatus = 'under';
      }
      return {
        tag_id: bucket.tagId,
        tag_name: bucket.tagName,
        color: bucket.color,
        amount: centsToAmount(bucket.cents),
        share_percent:
          totalSpentCents > 0
            ? Math.round((bucket.cents / totalSpentCents) * 1000) / 10
            : 0,
        transaction_count: bucket.count,
        monthly_budget: capCents > 0 && Number.isSafeInteger(capCents) ? centsToAmount(capCents) : null,
        budget_usage_percent: usagePercent,
        budget_status: budgetStatus,
      };
    })
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return a.tag_name.localeCompare(b.tag_name);
    });

  const topMerchants: McpSpendingMerchantItem[] = Array.from(merchantBuckets.values())
    .map((m) => ({
      merchant: m.merchant,
      amount: centsToAmount(m.cents),
      share_percent:
        totalSpentCents > 0 ? Math.round((m.cents / totalSpentCents) * 1000) / 10 : 0,
      transaction_count: m.count,
    }))
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return a.merchant.localeCompare(b.merchant);
    })
    .slice(0, topLimit);

  const overBudgetTags: McpOverBudgetTagItem[] = [];
  for (const [tagId, cap] of Object.entries(budgetsByTagId)) {
    const capCents = Math.round(cap * 100);
    if (!Number.isSafeInteger(capCents) || capCents <= 0) continue;
    const tag = tagMap.get(tagId);
    if (!tag) continue;
    const bucket = tagBuckets.get(`tag:${tagId}`);
    const spentCents = bucket?.cents ?? 0;
    if (spentCents > capCents) {
      overBudgetTags.push({
        tag_id: tagId,
        tag_name: tag.name,
        monthly_budget: centsToAmount(capCents),
        spent_amount: centsToAmount(spentCents),
        over_amount: centsToAmount(spentCents - capCents),
        budget_usage_percent: Math.round((spentCents / capCents) * 1000) / 10,
      });
    }
  }
  overBudgetTags.sort((a, b) => b.over_amount - a.over_amount);

  return {
    month,
    total_spent: centsToAmount(totalSpentCents),
    previous_month_spent: centsToAmount(prevSpentCents),
    delta_percent: deltaPercent,
    top_tags: allTagItems.slice(0, topLimit),
    top_merchants: topMerchants,
    over_budget_tags: overBudgetTags,
  };
}

function scoreBillMatch(queryNorm: string, targetNorm: string): number {
  if (!queryNorm || !targetNorm) return 0;
  if (targetNorm === queryNorm) return 100;
  if (
    queryNorm === `fatura ${targetNorm}` ||
    queryNorm === `fatura do ${targetNorm}` ||
    queryNorm === `fatura da ${targetNorm}` ||
    queryNorm === `cartao ${targetNorm}` ||
    queryNorm === `conta ${targetNorm}` ||
    queryNorm === `conta da ${targetNorm}` ||
    queryNorm === `conta de ${targetNorm}`
  ) {
    return 95;
  }
  if (targetNorm.startsWith(queryNorm)) return 85;
  if (targetNorm.includes(queryNorm)) return 75;
  if (queryNorm.includes(targetNorm) && targetNorm.length >= 3) return 70;

  const qTokens = queryNorm.split(' ').filter((t) => t.length >= 2);
  const tTokens = new Set(targetNorm.split(' ').filter((t) => t.length >= 2));
  if (qTokens.length === 0 || tTokens.size === 0) return 0;
  let hits = 0;
  for (const qt of qTokens) {
    if (tTokens.has(qt)) hits += 1;
  }
  if (hits === 0) return 0;
  return Math.round((hits / Math.max(qTokens.length, tTokens.size)) * 60);
}

export function matchBillForPayment(input: {
  billQuery: string;
  todayYmd: string;
  transactions: Transaction[];
  creditCards: CreditCard[];
}): MatchBillResult {
  const queryNorm = normalizeAlnum(input.billQuery);
  if (!queryNorm) {
    return {
      ok: false,
      code: 'bill_not_found',
      error: 'bill_query must contain searchable characters',
    };
  }

  const todayDate = parseDateKey(input.todayYmd);
  const safeToday = Number.isNaN(todayDate.getTime()) ? toLocalNoonDate(new Date()) : todayDate;
  const todayYmd = toDateKey(safeToday);

  const windowStart = toLocalNoonDate(subDays(safeToday, 30));
  const windowEnd = toLocalNoonDate(addDays(safeToday, 45));

  const activeCards = (input.creditCards ?? []).filter((c) => c && c.deletedAt == null);
  const activeTransactions = (input.transactions ?? []).filter(
    (tx) =>
      tx &&
      tx.deletedAt == null &&
      !(typeof tx.id === 'string' && (tx.id.startsWith('virtual-') || tx.id.includes('__occ_'))),
  );

  const settledNonRecurringExpenses: Array<{ normDesc: string; dateKey: string }> = [];
  for (const tx of activeTransactions) {
    if (tx.type === 'expense' && !tx.isRecurring && !tx.installmentGroupId) {
      const dk = getDateKey(tx.date);
      if (dk) {
        const normDesc = normalizeAlnum(tx.description ?? '');
        if (normDesc) settledNonRecurringExpenses.push({ normDesc, dateKey: dk });
      }
    }
  }

  const cycled = applyCreditCardCycles(activeTransactions, activeCards);
  const expanded = expandRecurringTransactions(cycled, windowStart, windowEnd);

  const candidates: MatchedBillCandidate[] = [];

  // 1. Active credit cards
  for (const card of activeCards) {
    const score = scoreBillMatch(queryNorm, normalizeAlnum(card.name));
    if (score <= 0) continue;

    const cardDueWindow = resolveUpcomingCardDueDates(card, windowStart, windowEnd);
    let chosenDueKey = todayYmd;
    let chosenDaysUntil = 0;
    let statementCents = 0;

    if (cardDueWindow.length > 0) {
      const scoredDues = cardDueWindow.map((occ) => {
        let sumCents = 0;
        for (const tx of expanded) {
          if (tx.type !== 'credit' || tx.cardId !== card.id) continue;
          if (getDateKey(tx.date) !== occ.dueDateKey) continue;
          sumCents += toPositiveCents(tx.amount);
        }
        const daysUntil = differenceInCalendarDays(occ.dueDate, safeToday);
        return { occ, sumCents, daysUntil };
      });

      scoredDues.sort((a, b) => {
        const aHasBal = a.sumCents > 0 ? 0 : 1;
        const bHasBal = b.sumCents > 0 ? 0 : 1;
        if (aHasBal !== bHasBal) return aHasBal - bHasBal;
        const absDiff = Math.abs(a.daysUntil) - Math.abs(b.daysUntil);
        if (absDiff !== 0) return absDiff;
        return b.daysUntil - a.daysUntil;
      });

      const best = scoredDues[0];
      chosenDueKey = best.occ.dueDateKey;
      chosenDaysUntil = best.daysUntil;
      statementCents = best.sumCents;
    }

    candidates.push({
      kind: 'card_due',
      title: card.name,
      dueDate: chosenDueKey,
      status: chosenDaysUntil < 0 ? 'overdue' : chosenDaysUntil === 0 ? 'due_today' : 'upcoming',
      daysUntil: chosenDaysUntil,
      expectedAmount: centsToAmount(statementCents),
      sourceId: card.id,
      cardId: card.id,
      cardName: card.name,
      tagId: null,
      paymentDescription: `Fatura ${card.name}`,
      score,
    });
  }

  // 2. Recurring bills & installments in window
  const matchedSourceIds = new Set<string>();
  const occCandidatesBySource = new Map<
    string,
    Array<{
      kind: 'recurring' | 'installment';
      title: string;
      dueDateKey: string;
      daysUntil: number;
      cents: number;
      sourceId: string;
      tagId: string | null;
      cardId: string | null;
      score: number;
      alreadySettled: boolean;
    }>
  >();

  for (const tx of expanded) {
    if (tx.type !== 'expense' && tx.type !== 'credit') continue;
    const isInstallment =
      Boolean(tx.installmentGroupId) ||
      (tx.installmentIndex != null && tx.installmentTotal != null);
    const isRecurring = Boolean(tx.isRecurring && tx.recurringFrequency);
    if (!isInstallment && !isRecurring) continue;
    if (isInstallment && tx.type === 'credit' && tx.cardId) continue;

    const rawTitle = (tx.description ?? '').trim();
    const title = isInstallment ? stripInstallmentSuffix(rawTitle) || rawTitle : rawTitle;
    const score = scoreBillMatch(queryNorm, normalizeAlnum(title));
    if (score <= 0) continue;

    const dueDateKey = getDateKey(tx.date);
    if (!dueDateKey) continue;
    const dueDate = parseDateKey(dueDateKey);
    const daysUntil = differenceInCalendarDays(dueDate, safeToday);
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;

    const monthPrefix = dueDateKey.slice(0, 7);
    const alreadySettled = isSettledBillPaymentMatch(
      title,
      isInstallment ? 'installment' : 'recurring',
      undefined,
      settledNonRecurringExpenses,
      `${monthPrefix}-01`,
      `${monthPrefix}-31`,
    );

    const list = occCandidatesBySource.get(tx.sourceId) ?? [];
    list.push({
      kind: isInstallment ? 'installment' : 'recurring',
      title,
      dueDateKey,
      daysUntil,
      cents,
      sourceId: tx.sourceId,
      tagId: tx.tagId ? tx.tagId : null,
      cardId: tx.cardId ?? null,
      score,
      alreadySettled,
    });
    occCandidatesBySource.set(tx.sourceId, list);
    matchedSourceIds.add(tx.sourceId);
  }

  for (const occs of occCandidatesBySource.values()) {
    occs.sort((a, b) => {
      if (a.alreadySettled !== b.alreadySettled) return a.alreadySettled ? 1 : -1;
      const absDiff = Math.abs(a.daysUntil) - Math.abs(b.daysUntil);
      if (absDiff !== 0) return absDiff;
      return b.daysUntil - a.daysUntil;
    });
    const best = occs[0];
    candidates.push({
      kind: best.kind,
      title: best.title,
      dueDate: best.dueDateKey,
      status: best.daysUntil < 0 ? 'overdue' : best.daysUntil === 0 ? 'due_today' : 'upcoming',
      daysUntil: best.daysUntil,
      expectedAmount: centsToAmount(best.cents),
      sourceId: best.sourceId,
      cardId: best.cardId,
      cardName: null,
      tagId: best.tagId,
      paymentDescription: best.title,
      score: best.score,
    });
  }

  // 3. Fallback: base recurring expense templates outside the 30/45d window
  for (const tx of activeTransactions) {
    if (!tx.isRecurring || tx.type !== 'expense' || matchedSourceIds.has(tx.id)) continue;
    const title = (tx.description ?? '').trim();
    const score = scoreBillMatch(queryNorm, normalizeAlnum(title));
    if (score <= 0) continue;
    const cents = toPositiveCents(tx.amount);
    if (cents <= 0) continue;
    const dueDateKey = getDateKey(tx.date) || todayYmd;
    const daysUntil = differenceInCalendarDays(parseDateKey(dueDateKey), safeToday);
    candidates.push({
      kind: 'recurring',
      title,
      dueDate: dueDateKey,
      status: daysUntil < 0 ? 'overdue' : daysUntil === 0 ? 'due_today' : 'upcoming',
      daysUntil,
      expectedAmount: centsToAmount(cents),
      sourceId: tx.id,
      cardId: null,
      cardName: null,
      tagId: tx.tagId ? tx.tagId : null,
      paymentDescription: title,
      score,
    });
  }

  if (candidates.length === 0) {
    return {
      ok: false,
      code: 'bill_not_found',
      error: `No matching recurring bill or credit card found for "${input.billQuery.trim()}"`,
    };
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const absDiff = Math.abs(a.daysUntil) - Math.abs(b.daysUntil);
    if (absDiff !== 0) return absDiff;
    return b.daysUntil - a.daysUntil;
  });

  return { ok: true, match: candidates[0] };
}
