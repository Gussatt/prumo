import { endOfMonth } from 'date-fns';
import type { CreditCard, Tag, Transaction } from '../db/db';
import type { Language } from '../context/translations';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { formatCurrency, formatMonthLong } from './format';
import { expandRecurringTransactions } from './recurrence';
import {
  aggregateUpcomingBills,
  type UpcomingBillItem,
  type UpcomingBillsSummary,
} from './upcomingBills';

export interface MonthlyDigestInput {
  transactions: Transaction[];
  tags: Tag[];
  creditCards?: CreditCard[];
  /** Raw active transactions for upcoming bills (before metric filtering). Defaults to `transactions`. */
  upcomingTransactions?: Transaction[];
  today?: Date | string;
  monthKey?: string;
  language?: Language;
  untaggedLabel?: string;
}

export interface MonthlyDigestTopTag {
  tagId: string | null;
  name: string;
  color: string | null;
  amount: number;
  sharePercent: number;
}

export interface MonthlyDigest {
  monthKey: string;
  income: number;
  expense: number;
  daily: number;
  credit: number;
  saved: number;
  totalSpending: number;
  netResult: number;
  savingsRatePercent: number | null;
  topTags: MonthlyDigestTopTag[];
  upcomingBills: UpcomingBillsSummary;
  hasActivity: boolean;
}

const MONTH_KEY_REGEX = /^[1-9]\d{3}-(0[1-9]|1[0-2])$/;
const MAX_TOP_TAGS = 5;
const UPCOMING_WINDOW_DAYS = 14;

function toPositiveCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  if (!Number.isFinite(cents) || !Number.isSafeInteger(cents) || cents <= 0) {
    return 0;
  }
  return cents;
}

function addSafeCents(acc: number, delta: number): number {
  if (!Number.isSafeInteger(delta)) return acc;
  const next = acc + delta;
  if (Number.isSafeInteger(next)) return next;
  return delta >= 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER;
}

function centsToAmount(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return cents / 100;
}

function resolveDefaultUntaggedLabel(language?: Language): string {
  return language === 'en' ? 'Untagged' : 'Sem tag';
}

function isSpendingType(type: Transaction['type']): boolean {
  return type === 'expense' || type === 'daily' || type === 'credit';
}

/**
 * Compute a monthly financial digest for a single calendar month (`YYYY-MM`)
 * plus upcoming bills over the next 14 days from `today`.
 *
 * Applies credit card billing cycles before expanding recurring transactions,
 * delegates upcoming bills to `aggregateUpcomingBills` with raw active transactions,
 * and performs all currency totals in integer cents.
 */
export function computeMonthlyDigest(input: MonthlyDigestInput): MonthlyDigest {
  const parsedToday = toLocalNoonDate(input.today ?? new Date());
  const safeToday = Number.isNaN(parsedToday.getTime())
    ? toLocalNoonDate(new Date())
    : parsedToday;

  const derivedMonthKey = toDateKey(safeToday).slice(0, 7);
  const candidateMonthKey =
    typeof input.monthKey === 'string' ? input.monthKey.trim() : '';
  const monthKey = MONTH_KEY_REGEX.test(candidateMonthKey)
    ? candidateMonthKey
    : derivedMonthKey;

  const untaggedLabel =
    typeof input.untaggedLabel === 'string' && input.untaggedLabel.trim().length > 0
      ? input.untaggedLabel.trim()
      : resolveDefaultUntaggedLabel(input.language);

  const safeTransactions = Array.isArray(input.transactions)
    ? input.transactions.filter((tx) => tx != null && tx.deletedAt == null)
    : [];
  const rawUpcomingSource = Array.isArray(input.upcomingTransactions)
    ? input.upcomingTransactions
    : safeTransactions;
  // Filter invalid/unsafe amounts before delegating to aggregateUpcomingBills (which lacks safe-int guards)
  const rawUpcomingTransactions = rawUpcomingSource.filter(
    (tx) => tx != null && tx.deletedAt == null && toPositiveCents(tx.amount) > 0,
  );
  const safeTags = Array.isArray(input.tags)
    ? input.tags.filter((tag) => tag != null && tag.deletedAt == null)
    : [];
  const safeCards = Array.isArray(input.creditCards)
    ? input.creditCards.filter((card) => card != null && card.deletedAt == null)
    : [];

  const tagMap = new Map<string, Tag>();
  for (const tag of safeTags) {
    tagMap.set(tag.id, tag);
  }

  let incomeCents = 0;
  let expenseCents = 0;
  let dailyCents = 0;
  let creditCents = 0;
  let savedCents = 0;

  const tagSpendingCents = new Map<string | null, number>();

  if (safeTransactions.length > 0) {
    const rangeStart = parseDateKey(`${monthKey}-01`);
    const rangeEnd = toLocalNoonDate(endOfMonth(rangeStart));

    if (!Number.isNaN(rangeStart.getTime()) && !Number.isNaN(rangeEnd.getTime())) {
      // Credit card cycles MUST run before recurring expansion
      const cycled = applyCreditCardCycles(safeTransactions, safeCards);
      const expanded = expandRecurringTransactions(cycled, rangeStart, rangeEnd);

      for (const tx of expanded) {
        const cents = toPositiveCents(tx.amount);
        if (cents <= 0) continue;

        const dateKey = getDateKey(tx.date);
        if (!dateKey || dateKey.slice(0, 7) !== monthKey) continue;

        if (tx.type === 'income') {
          incomeCents = addSafeCents(incomeCents, cents);
        } else if (tx.type === 'expense') {
          expenseCents = addSafeCents(expenseCents, cents);
        } else if (tx.type === 'daily') {
          dailyCents = addSafeCents(dailyCents, cents);
        } else if (tx.type === 'credit') {
          creditCents = addSafeCents(creditCents, cents);
        } else if (tx.type === 'savings') {
          savedCents = addSafeCents(savedCents, cents);
        }

        if (isSpendingType(tx.type)) {
          const resolvedTagId = tx.tagId && tagMap.has(tx.tagId) ? tx.tagId : null;
          tagSpendingCents.set(
            resolvedTagId,
            addSafeCents(tagSpendingCents.get(resolvedTagId) ?? 0, cents),
          );
        }
      }
    }
  }

  const totalSpendingCents = addSafeCents(
    addSafeCents(expenseCents, dailyCents),
    creditCents,
  );
  const rawNetCents = incomeCents - totalSpendingCents - savedCents;
  const netResultCents = Number.isSafeInteger(rawNetCents)
    ? rawNetCents
    : rawNetCents < 0
      ? Number.MIN_SAFE_INTEGER
      : Number.MAX_SAFE_INTEGER;

  const savingsRatePercent =
    incomeCents > 0 && Number.isFinite(savedCents / incomeCents)
      ? Math.max(0, Math.min(100, Math.round((savedCents / incomeCents) * 100)))
      : null;

  const topTags: MonthlyDigestTopTag[] = Array.from(tagSpendingCents.entries())
    .filter(([, cents]) => cents > 0)
    .map(([tagId, cents]) => {
      const tag = tagId !== null ? tagMap.get(tagId) ?? null : null;
      const cleanName = tag && typeof tag.name === 'string' ? tag.name.trim() : '';
      return {
        tagId,
        name: cleanName || untaggedLabel,
        color: tag ? tag.color : null,
        cents,
      };
    })
    .sort((a, b) => {
      if (b.cents !== a.cents) return b.cents - a.cents;
      const nameCmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      if (nameCmp !== 0) return nameCmp;
      return (a.tagId ?? '').localeCompare(b.tagId ?? '');
    })
    .slice(0, MAX_TOP_TAGS)
    .map((entry) => ({
      tagId: entry.tagId,
      name: entry.name,
      color: entry.color,
      amount: centsToAmount(entry.cents),
      sharePercent:
        totalSpendingCents > 0
          ? Math.round((entry.cents / totalSpendingCents) * 100)
          : 0,
    }));

  const upcomingBills = aggregateUpcomingBills({
    transactions: rawUpcomingTransactions,
    creditCards: safeCards,
    today: safeToday,
    windowDays: UPCOMING_WINDOW_DAYS,
  });

  const hasActivity = incomeCents > 0 || totalSpendingCents > 0 || savedCents > 0;

  return {
    monthKey,
    income: centsToAmount(incomeCents),
    expense: centsToAmount(expenseCents),
    daily: centsToAmount(dailyCents),
    credit: centsToAmount(creditCents),
    saved: centsToAmount(savedCents),
    totalSpending: centsToAmount(totalSpendingCents),
    netResult: centsToAmount(netResultCents),
    savingsRatePercent,
    topTags,
    upcomingBills,
    hasActivity,
  };
}

function collapseSingleLine(raw: string): string {
  // Replace control characters (including \r, \n, \t) with spaces so user strings cannot inject new lines/blocks
  return raw.replace(/\p{Cc}+/gu, ' ').replace(/\s{2,}/g, ' ').trim();
}

function sanitizeDigestText(raw: string, markdown: boolean): string {
  const singleLine = collapseSingleLine(typeof raw === 'string' ? raw : '');
  if (!singleLine) return '';
  if (markdown) {
    return singleLine.replace(/([\\*_`[\]<>|#])/g, '\\$1');
  }
  return singleLine
    .replace(/#+/g, '')
    .replace(/\*{2,}/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatMonthTitle(monthKey: string, language: Language, markdown: boolean): string {
  const parsed = parseDateKey(`${monthKey}-01`);
  if (Number.isNaN(parsed.getTime())) {
    return sanitizeDigestText(monthKey, markdown);
  }
  const monthName = formatMonthLong(parsed, language);
  const year = monthKey.slice(0, 4);
  return `${monthName} ${year}`;
}

function resolveTagDisplayName(tag: MonthlyDigestTopTag, language: Language): string {
  if (tag.tagId === null && (tag.name === 'Sem tag' || tag.name === 'Untagged')) {
    return resolveDefaultUntaggedLabel(language);
  }
  return tag.name;
}

function formatShortDueDate(dateKey: string, language: Language, markdown: boolean): string {
  if (dateKey.length !== 10) return sanitizeDigestText(dateKey, markdown);
  const mm = dateKey.slice(5, 7);
  const dd = dateKey.slice(8, 10);
  return language === 'en' ? `${mm}/${dd}` : `${dd}/${mm}`;
}

function formatUpcomingWhen(daysUntil: number, language: Language): string {
  if (daysUntil <= 0) return language === 'en' ? 'Today' : 'Hoje';
  if (daysUntil === 1) return language === 'en' ? 'Tomorrow' : 'Amanhã';
  return language === 'en' ? `In ${daysUntil}d` : `Em ${daysUntil}d`;
}

function formatUpcomingItemTitle(
  item: UpcomingBillItem,
  language: Language,
  markdown: boolean,
): string {
  const isEn = language === 'en';
  const fallbackTitle =
    item.kind === 'card_due'
      ? isEn
        ? 'Card'
        : 'Cartão'
      : isEn
        ? 'Bill'
        : 'Conta';
  const baseTitle = sanitizeDigestText(item.title, markdown) || fallbackTitle;

  if (item.kind === 'card_due') {
    return isEn ? `${baseTitle} (Statement)` : `${baseTitle} (Fatura)`;
  }
  if (
    item.kind === 'installment' &&
    item.installmentIndex != null &&
    item.installmentTotal != null
  ) {
    return `${baseTitle} (${item.installmentIndex}/${item.installmentTotal})`;
  }
  return baseTitle;
}

function formatBillCountLabel(count: number, language: Language): string {
  if (language === 'en') {
    return count === 1 ? '1 bill' : `${count} bills`;
  }
  return count === 1 ? '1 conta' : `${count} contas`;
}

function formatMonthlyDigestText(
  digest: MonthlyDigest,
  language: Language,
  markdown: boolean,
): string {
  const isEn = language === 'en';
  const fmt = (value: number) => formatCurrency(value, language);
  const titleText = formatMonthTitle(digest.monthKey, language, markdown);
  const lines: string[] = [];

  const heading = (level: 1 | 2, text: string) => {
    if (!markdown) return text;
    return `${'#'.repeat(level)} ${text}`;
  };

  const labelLine = (label: string, value: string, indent = '') => {
    if (markdown) {
      return `${indent}- **${label}:** ${value}`;
    }
    return `${indent}- ${label}: ${value}`;
  };

  lines.push(
    heading(
      1,
      isEn ? `Monthly Digest — ${titleText}` : `Resumo Mensal — ${titleText}`,
    ),
  );
  lines.push('');

  if (!digest.hasActivity) {
    const emptyMsg = isEn
      ? 'No transactions recorded in this month.'
      : 'Nenhum lançamento registrado neste mês.';
    lines.push(markdown ? `_${emptyMsg}_` : emptyMsg);
  } else {
    lines.push(heading(2, isEn ? 'Overview' : 'Visão Geral'));
    lines.push(labelLine(isEn ? 'Net result' : 'Resultado líquido', fmt(digest.netResult)));
    lines.push(labelLine(isEn ? 'Income' : 'Entradas', fmt(digest.income)));
    lines.push(labelLine(isEn ? 'Total spending' : 'Total de gastos', fmt(digest.totalSpending)));
    lines.push(labelLine(isEn ? 'Fixed expenses' : 'Saídas fixas', fmt(digest.expense), '  '));
    lines.push(labelLine(isEn ? 'Daily' : 'Diário', fmt(digest.daily), '  '));
    lines.push(labelLine(isEn ? 'Card' : 'Cartão', fmt(digest.credit), '  '));
    lines.push(labelLine(isEn ? 'Saved' : 'Economizado', fmt(digest.saved)));
    lines.push(
      labelLine(
        isEn ? 'Savings rate' : 'Taxa de economia',
        digest.savingsRatePercent !== null ? `${digest.savingsRatePercent}%` : '—',
      ),
    );

    if (digest.topTags.length > 0) {
      lines.push('');
      lines.push(heading(2, isEn ? 'Top Categories' : 'Maiores Categorias'));
      digest.topTags.forEach((tag, index) => {
        const rawDisplayName = resolveTagDisplayName(tag, language);
        const displayName =
          sanitizeDigestText(rawDisplayName, markdown) ||
          sanitizeDigestText(resolveDefaultUntaggedLabel(language), markdown);
        const formattedName = markdown ? `**${displayName}**` : displayName;
        lines.push(
          `${index + 1}. ${formattedName} — ${fmt(tag.amount)} (${tag.sharePercent}%)`,
        );
      });
    }
  }

  if (digest.upcomingBills.items.length > 0) {
    lines.push('');
    lines.push(
      heading(
        2,
        isEn
          ? `Upcoming Bills (${digest.upcomingBills.windowDays} days)`
          : `Próximas Contas (${digest.upcomingBills.windowDays} dias)`,
      ),
    );
    lines.push(
      labelLine(
        isEn ? 'Scheduled total' : 'Total previsto',
        `${fmt(digest.upcomingBills.totalAmount)} (${formatBillCountLabel(digest.upcomingBills.itemCount, language)})`,
      ),
    );

    for (const item of digest.upcomingBills.items) {
      const itemTitle = formatUpcomingItemTitle(item, language, markdown);
      const whenLabel = formatUpcomingWhen(item.daysUntil, language);
      const dateLabel = formatShortDueDate(item.dueDateKey, language, markdown);
      const formattedTitle = markdown ? `**${itemTitle}**` : itemTitle;
      lines.push(`- ${formattedTitle} (${whenLabel} · ${dateLabel}) — ${fmt(item.amount)}`);
    }
  }

  return lines.join('\n');
}

/**
 * Format a MonthlyDigest into a clean, copyable Markdown summary.
 */
export function formatMonthlyDigestMarkdown(
  digest: MonthlyDigest,
  language: Language = 'pt',
): string {
  return formatMonthlyDigestText(digest, language, true);
}

/**
 * Format a MonthlyDigest into clean plain text without `#` or `**` Markdown markers.
 */
export function formatMonthlyDigestPlainText(
  digest: MonthlyDigest,
  language: Language = 'pt',
): string {
  return formatMonthlyDigestText(digest, language, false);
}

/**
 * Build an ordered list of `count` recent calendar month keys (`YYYY-MM`),
 * starting from `today`'s month and stepping backwards using integer
 * year/month arithmetic (zero day-31 rollover, zero `.toISOString()`).
 */
export function buildDigestMonthOptions(
  today?: Date | string,
  count = 12,
): string[] {
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 12;
  if (safeCount === 0) return [];

  const parsed = toLocalNoonDate(today ?? new Date());
  const safeToday = Number.isNaN(parsed.getTime())
    ? toLocalNoonDate(new Date())
    : parsed;
  const todayKey = toDateKey(safeToday);
  if (!todayKey || todayKey.length < 7) return [];

  const baseYear = Number(todayKey.slice(0, 4));
  const baseMonth = Number(todayKey.slice(5, 7));
  if (
    !Number.isInteger(baseYear) ||
    !Number.isInteger(baseMonth) ||
    baseMonth < 1 ||
    baseMonth > 12
  ) {
    return [];
  }

  const options: string[] = [];
  for (let i = 0; i < safeCount; i++) {
    const totalMonths = baseYear * 12 + (baseMonth - 1) - i;
    if (totalMonths < 12) break;
    const year = Math.floor(totalMonths / 12);
    const month = (totalMonths % 12) + 1;
    if (year < 1 || year > 9999) continue;
    const monthStr = month < 10 ? `0${month}` : String(month);
    options.push(`${String(year).padStart(4, '0')}-${monthStr}`);
  }
  return options;
}

