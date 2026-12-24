import type { CreditCard, Tag, Transaction } from '../db/db';
import type { Language } from '../context/translations';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey } from './dateKey';
import { formatCurrency, formatMonthLong } from './format';
import { expandRecurringTransactions } from './recurrence';

export interface AnnualReportInput {
  year: number;
  transactions: Transaction[];
  tags: Tag[];
  creditCards?: CreditCard[];
  untaggedLabel?: string;
}

export interface AnnualMonthSummary {
  /** 0 (Jan) through 11 (Dec) */
  monthIndex: number;
  /** YYYY-MM */
  monthKey: string;
  income: number;
  spending: number;
  saved: number;
  net: number;
}

export interface AnnualTopTag {
  tagId: string | null;
  name: string;
  color: string | null;
  amount: number;
  sharePercent: number;
}

export interface AnnualReport {
  year: number;
  totalIncome: number;
  totalSpending: number;
  totalSaved: number;
  netResult: number;
  savingsRatePercent: number | null;
  months: AnnualMonthSummary[];
  bestMonth: AnnualMonthSummary | null;
  heaviestSpendingMonth: AnnualMonthSummary | null;
  topTags: AnnualTopTag[];
  hasActivity: boolean;
}

const DEFAULT_UNTAGGED_LABEL = 'Sem tag';
const MAX_TOP_TAGS = 5;

function toPositiveCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100);
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function padTwo(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function isSpendingType(type: Transaction['type']): boolean {
  return type === 'expense' || type === 'daily' || type === 'credit';
}

/**
 * Compute the full annual financial wrap-up for a calendar year (Jan 1 – Dec 31).
 * Applies credit card billing cycles before expanding recurring transactions,
 * and computes all totals in integer cents to prevent floating-point drift.
 */
export function computeAnnualReport(input: AnnualReportInput): AnnualReport {
  const safeYear =
    typeof input.year === 'number' && Number.isFinite(input.year)
      ? Math.trunc(input.year)
      : new Date().getFullYear();
  const yearStr = String(safeYear).padStart(4, '0');
  const untaggedLabel =
    typeof input.untaggedLabel === 'string' && input.untaggedLabel.trim().length > 0
      ? input.untaggedLabel.trim()
      : DEFAULT_UNTAGGED_LABEL;

  const safeTransactions = Array.isArray(input.transactions)
    ? input.transactions.filter((tx) => tx != null && tx.deletedAt == null)
    : [];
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

  const monthBuckets = Array.from({ length: 12 }, (_, idx) => ({
    monthIndex: idx,
    monthKey: `${yearStr}-${padTwo(idx + 1)}`,
    incomeCents: 0,
    spendingCents: 0,
    savedCents: 0,
  }));

  const tagSpendingCents = new Map<string | null, number>();

  if (safeTransactions.length > 0) {
    const cycled = applyCreditCardCycles(safeTransactions, safeCards);
    const rangeStart = parseDateKey(`${yearStr}-01-01`);
    const rangeEnd = parseDateKey(`${yearStr}-12-31`);
    const expanded = expandRecurringTransactions(cycled, rangeStart, rangeEnd);

    for (const tx of expanded) {
      const cents = toPositiveCents(tx.amount);
      if (cents <= 0) continue;

      const dateKey = getDateKey(tx.date);
      if (!dateKey || dateKey.slice(0, 4) !== yearStr) continue;

      const monthIndex = Number(dateKey.slice(5, 7)) - 1;
      if (monthIndex < 0 || monthIndex > 11) continue;

      const bucket = monthBuckets[monthIndex];
      if (tx.type === 'income') {
        bucket.incomeCents += cents;
      } else if (isSpendingType(tx.type)) {
        bucket.spendingCents += cents;
        const resolvedTagId = tx.tagId && tagMap.has(tx.tagId) ? tx.tagId : null;
        tagSpendingCents.set(resolvedTagId, (tagSpendingCents.get(resolvedTagId) ?? 0) + cents);
      } else if (tx.type === 'savings') {
        bucket.savedCents += cents;
      }
    }
  }

  let totalIncomeCents = 0;
  let totalSpendingCents = 0;
  let totalSavedCents = 0;

  let bestMonth: AnnualMonthSummary | null = null;
  let bestMonthNetCents = Number.NEGATIVE_INFINITY;
  let heaviestSpendingMonth: AnnualMonthSummary | null = null;
  let heaviestSpendingCents = 0;

  const months: AnnualMonthSummary[] = monthBuckets.map((bucket) => {
    totalIncomeCents += bucket.incomeCents;
    totalSpendingCents += bucket.spendingCents;
    totalSavedCents += bucket.savedCents;

    const netCents = bucket.incomeCents - bucket.spendingCents - bucket.savedCents;
    const summary: AnnualMonthSummary = {
      monthIndex: bucket.monthIndex,
      monthKey: bucket.monthKey,
      income: centsToAmount(bucket.incomeCents),
      spending: centsToAmount(bucket.spendingCents),
      saved: centsToAmount(bucket.savedCents),
      net: centsToAmount(netCents),
    };

    const monthHasActivity =
      bucket.incomeCents > 0 || bucket.spendingCents > 0 || bucket.savedCents > 0;

    if (monthHasActivity && netCents > bestMonthNetCents) {
      bestMonthNetCents = netCents;
      bestMonth = summary;
    }

    if (bucket.spendingCents > heaviestSpendingCents) {
      heaviestSpendingCents = bucket.spendingCents;
      heaviestSpendingMonth = summary;
    }

    return summary;
  });

  const netResultCents = totalIncomeCents - totalSpendingCents - totalSavedCents;
  const savingsRatePercent =
    totalIncomeCents > 0
      ? Math.max(0, Math.min(100, Math.round((totalSavedCents / totalIncomeCents) * 100)))
      : null;

  const topTags: AnnualTopTag[] = Array.from(tagSpendingCents.entries())
    .filter(([, cents]) => cents > 0)
    .map(([tagId, cents]) => {
      const tag = tagId !== null ? tagMap.get(tagId) ?? null : null;
      return {
        tagId,
        name: tag ? tag.name : untaggedLabel,
        color: tag ? tag.color : null,
        cents,
      };
    })
    .sort((a, b) => {
      if (b.cents !== a.cents) return b.cents - a.cents;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    })
    .slice(0, MAX_TOP_TAGS)
    .map((entry) => ({
      tagId: entry.tagId,
      name: entry.name,
      color: entry.color,
      amount: centsToAmount(entry.cents),
      sharePercent:
        totalSpendingCents > 0 ? Math.round((entry.cents / totalSpendingCents) * 100) : 0,
    }));

  const hasActivity = totalIncomeCents > 0 || totalSpendingCents > 0 || totalSavedCents > 0;

  return {
    year: safeYear,
    totalIncome: centsToAmount(totalIncomeCents),
    totalSpending: centsToAmount(totalSpendingCents),
    totalSaved: centsToAmount(totalSavedCents),
    netResult: centsToAmount(netResultCents),
    savingsRatePercent,
    months,
    bestMonth,
    heaviestSpendingMonth,
    topTags,
    hasActivity,
  };
}

/**
 * Format an AnnualReport into a clean, copyable Markdown summary.
 */
export function formatAnnualSummaryMarkdown(
  report: AnnualReport,
  language: Language = 'pt',
): string {
  const isEn = language === 'en';
  const lines: string[] = [];

  lines.push(isEn ? `# ${report.year} Annual Financial Wrap-Up` : `# Resumo Anual ${report.year}`);
  lines.push('');

  if (!report.hasActivity) {
    lines.push(
      isEn
        ? '_No transactions recorded in this year._'
        : '_Nenhum lançamento registrado neste ano._',
    );
    return lines.join('\n');
  }

  const fmt = (value: number) => formatCurrency(value, language);
  const monthLabel = (monthKey: string) => {
    const parsed = parseDateKey(`${monthKey}-01`);
    return Number.isNaN(parsed.getTime()) ? monthKey : formatMonthLong(parsed, language);
  };

  lines.push(isEn ? '## Overview' : '## Visão Geral');
  lines.push(`- **${isEn ? 'Net result' : 'Resultado líquido'}:** ${fmt(report.netResult)}`);
  lines.push(`- **${isEn ? 'Total income' : 'Total de entradas'}:** ${fmt(report.totalIncome)}`);
  lines.push(`- **${isEn ? 'Total spending' : 'Total de gastos'}:** ${fmt(report.totalSpending)}`);
  lines.push(`- **${isEn ? 'Total saved' : 'Total economizado'}:** ${fmt(report.totalSaved)}`);
  lines.push(
    `- **${isEn ? 'Savings rate' : 'Taxa de economia'}:** ${
      report.savingsRatePercent !== null ? `${report.savingsRatePercent}%` : '—'
    }`,
  );

  if (report.bestMonth || report.heaviestSpendingMonth) {
    lines.push('');
    lines.push(isEn ? '## Highlights' : '## Destaques');
    if (report.bestMonth) {
      lines.push(
        `- **${isEn ? 'Best month' : 'Melhor mês'}:** ${monthLabel(report.bestMonth.monthKey)} (${fmt(report.bestMonth.net)})`,
      );
    }
    if (report.heaviestSpendingMonth) {
      lines.push(
        `- **${isEn ? 'Heaviest spending month' : 'Mês com mais gastos'}:** ${monthLabel(report.heaviestSpendingMonth.monthKey)} (${fmt(report.heaviestSpendingMonth.spending)})`,
      );
    }
  }

  if (report.topTags.length > 0) {
    lines.push('');
    lines.push(isEn ? '## Top Categories' : '## Maiores Categorias');
    report.topTags.forEach((tag, index) => {
      lines.push(`${index + 1}. **${tag.name}** — ${fmt(tag.amount)} (${tag.sharePercent}%)`);
    });
  }

  const activeMonths = report.months.filter(
    (m) => m.income > 0 || m.spending > 0 || m.saved > 0,
  );
  if (activeMonths.length > 0) {
    lines.push('');
    lines.push(isEn ? '## Monthly Breakdown' : '## Evolução Mensal');
    lines.push(
      isEn
        ? '| Month | Income | Spending | Saved | Net |'
        : '| Mês | Entradas | Gastos | Economizado | Líquido |',
    );
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const m of activeMonths) {
      lines.push(
        `| ${monthLabel(m.monthKey)} | ${fmt(m.income)} | ${fmt(m.spending)} | ${fmt(m.saved)} | ${fmt(m.net)} |`,
      );
    }
  }

  return lines.join('\n');
}
