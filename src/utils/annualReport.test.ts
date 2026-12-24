import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { computeAnnualReport, formatAnnualSummaryMarkdown } from './annualReport';

function makeTag(overrides: Partial<Tag> & { id: string; name: string }): Tag {
  return {
    color: '#F59E0B',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
    ...overrides,
  };
}

function makeTx(
  overrides: Partial<Transaction> & {
    id: string;
    amount: number;
    type: Transaction['type'];
    date: string;
  },
): Transaction {
  return {
    tagId: '',
    isRecurring: false,
    description: '',
    ...overrides,
  };
}

describe('computeAnnualReport', () => {
  it('returns an empty report with 12 zeroed months when no transactions match the year', () => {
    const otherYearTx = makeTx({
      id: 'tx-prev',
      amount: 5000,
      type: 'income',
      date: '2025-12-20',
      description: 'Previous year salary',
    });

    const report = computeAnnualReport({
      year: 2026,
      transactions: [otherYearTx],
      tags: [],
      creditCards: [],
    });

    expect(report.year).toBe(2026);
    expect(report.hasActivity).toBe(false);
    expect(report.totalIncome).toBe(0);
    expect(report.totalSpending).toBe(0);
    expect(report.totalSaved).toBe(0);
    expect(report.netResult).toBe(0);
    expect(report.savingsRatePercent).toBeNull();
    expect(report.bestMonth).toBeNull();
    expect(report.heaviestSpendingMonth).toBeNull();
    expect(report.topTags).toEqual([]);
    expect(report.months).toHaveLength(12);
    expect(report.months[0]).toEqual({
      monthIndex: 0,
      monthKey: '2026-01',
      income: 0,
      spending: 0,
      saved: 0,
      net: 0,
    });
    expect(report.months[11].monthKey).toBe('2026-12');
  });

  it('aggregates multi-month income, spending (expense/daily/credit with card cycles), savings, and savingsRatePercent using integer cents', () => {
    const card: CreditCard = {
      id: 'card-1',
      name: 'Nubank',
      closingDay: 10,
      dueDay: 17,
      color: '#8B5CF6',
    };

    const transactions: Transaction[] = [
      makeTx({ id: 'inc-1', amount: 5000, type: 'income', date: '2026-01-05' }),
      makeTx({ id: 'inc-2', amount: 5000, type: 'income', date: '2026-02-05' }),
      // Floating-point edge cases: 0.1 + 0.2 = 0.30 exactly
      makeTx({ id: 'exp-1', amount: 1200.1, type: 'expense', date: '2026-01-10' }),
      makeTx({ id: 'day-1', amount: 300.2, type: 'daily', date: '2026-01-12' }),
      // Credit card purchase on Jan 15 (after closingDay 10) -> shifts to Feb 17 statement due date
      makeTx({
        id: 'crd-1',
        amount: 500,
        type: 'credit',
        date: '2026-01-15',
        cardId: 'card-1',
      }),
      makeTx({ id: 'sav-1', amount: 1500, type: 'savings', date: '2026-01-20' }),
      makeTx({ id: 'sav-2', amount: 1000, type: 'savings', date: '2026-02-20' }),
    ];

    const report = computeAnnualReport({
      year: 2026,
      transactions,
      tags: [],
      creditCards: [card],
    });

    expect(report.hasActivity).toBe(true);
    expect(report.totalIncome).toBe(10000);
    expect(report.totalSpending).toBe(2000.3);
    expect(report.totalSaved).toBe(2500);
    expect(report.netResult).toBe(5499.7);
    expect(report.savingsRatePercent).toBe(25);

    // Jan: income 5000, spending 1500.30 (card shifted to Feb), saved 1500 -> net 1999.70
    expect(report.months[0]).toMatchObject({
      monthKey: '2026-01',
      income: 5000,
      spending: 1500.3,
      saved: 1500,
      net: 1999.7,
    });
    // Feb: income 5000, spending 500 (shifted card), saved 1000 -> net 3500
    expect(report.months[1]).toMatchObject({
      monthKey: '2026-02',
      income: 5000,
      spending: 500,
      saved: 1000,
      net: 3500,
    });
  });

  it('expands recurring transactions across the target year respecting start date and fixed counts', () => {
    const transactions: Transaction[] = [
      // Started in 2025, indefinite monthly -> occurs all 12 months of 2026
      makeTx({
        id: 'rec-salary',
        amount: 4000,
        type: 'income',
        date: '2025-11-05',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      // Started in Mar 2026 for 4 occurrences (Mar, Apr, May, Jun)
      makeTx({
        id: 'rec-course',
        amount: 500,
        type: 'expense',
        date: '2026-03-10',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 4,
      }),
    ];

    const report = computeAnnualReport({
      year: 2026,
      transactions,
      tags: [],
      creditCards: [],
    });

    expect(report.totalIncome).toBe(48000);
    expect(report.totalSpending).toBe(2000);
    expect(report.netResult).toBe(46000);
    expect(report.months[1].spending).toBe(0); // Feb
    expect(report.months[2].spending).toBe(500); // Mar
    expect(report.months[5].spending).toBe(500); // Jun
    expect(report.months[6].spending).toBe(0); // Jul
  });

  it('identifies bestMonth (highest net with activity) and heaviestSpendingMonth (highest spending > 0)', () => {
    const transactions: Transaction[] = [
      // Jan: net = 4000 - 1000 = 3000
      makeTx({ id: 't1', amount: 4000, type: 'income', date: '2026-01-05' }),
      makeTx({ id: 't2', amount: 1000, type: 'expense', date: '2026-01-12' }),
      // May: net = 8000 - 2500 = 5500 (best net AND highest spending? Let's separate them!)
      makeTx({ id: 't3', amount: 8000, type: 'income', date: '2026-05-05' }),
      makeTx({ id: 't4', amount: 2000, type: 'expense', date: '2026-05-12' }),
      // Dec: net = 4000 - 3800 = 200, spending = 3800 (heaviest spending)
      makeTx({ id: 't5', amount: 4000, type: 'income', date: '2026-12-05' }),
      makeTx({ id: 't6', amount: 3800, type: 'daily', date: '2026-12-18' }),
    ];

    const report = computeAnnualReport({
      year: 2026,
      transactions,
      tags: [],
    });

    expect(report.bestMonth?.monthKey).toBe('2026-05');
    expect(report.bestMonth?.net).toBe(6000);
    expect(report.heaviestSpendingMonth?.monthKey).toBe('2026-12');
    expect(report.heaviestSpendingMonth?.spending).toBe(3800);
  });

  it('returns top 5 spending tags sorted descending with untagged bucket and share percentages', () => {
    const tags: Tag[] = [
      makeTag({ id: 't-housing', name: 'Moradia', color: '#4F46E5' }),
      makeTag({ id: 't-food', name: 'Alimentação', color: '#059669' }),
      makeTag({ id: 't-transport', name: 'Transporte', color: '#0284C7' }),
      makeTag({ id: 't-health', name: 'Saúde', color: '#E11D48' }),
      makeTag({ id: 't-leisure', name: 'Lazer', color: '#7C3AED' }),
      makeTag({ id: 't-small', name: 'Outros', color: '#64748B' }),
    ];

    // Total spending = 400 + 250 + 150 + 100 + 60 + 40 = 1000
    const transactions: Transaction[] = [
      makeTx({ id: 's1', amount: 400, type: 'expense', date: '2026-04-01', tagId: 't-housing' }),
      makeTx({ id: 's2', amount: 250, type: 'daily', date: '2026-04-02', tagId: 't-food' }),
      // Untagged (empty tagId) -> 150 (15%)
      makeTx({ id: 's3', amount: 150, type: 'credit', date: '2026-04-03', tagId: '' }),
      makeTx({ id: 's4', amount: 100, type: 'daily', date: '2026-04-04', tagId: 't-transport' }),
      makeTx({ id: 's5', amount: 60, type: 'expense', date: '2026-04-05', tagId: 't-health' }),
      makeTx({ id: 's6', amount: 40, type: 'daily', date: '2026-04-06', tagId: 't-leisure' }),
      // Income & savings should not count toward spending tags
      makeTx({ id: 'inc', amount: 9000, type: 'income', date: '2026-04-01', tagId: 't-small' }),
      makeTx({ id: 'sav', amount: 2000, type: 'savings', date: '2026-04-02', tagId: 't-small' }),
    ];

    const report = computeAnnualReport({
      year: 2026,
      transactions,
      tags,
      untaggedLabel: 'Untagged',
    });

    expect(report.totalSpending).toBe(1000);
    expect(report.topTags).toHaveLength(5);
    expect(report.topTags).toEqual([
      { tagId: 't-housing', name: 'Moradia', color: '#4F46E5', amount: 400, sharePercent: 40 },
      { tagId: 't-food', name: 'Alimentação', color: '#059669', amount: 250, sharePercent: 25 },
      { tagId: null, name: 'Untagged', color: null, amount: 150, sharePercent: 15 },
      { tagId: 't-transport', name: 'Transporte', color: '#0284C7', amount: 100, sharePercent: 10 },
      { tagId: 't-health', name: 'Saúde', color: '#E11D48', amount: 60, sharePercent: 6 },
    ]);
  });

  it('formats a clean Markdown summary in both Portuguese and English, including empty years', () => {
    const emptyReport = computeAnnualReport({ year: 2024, transactions: [], tags: [] });
    const emptyPt = formatAnnualSummaryMarkdown(emptyReport, 'pt');
    const emptyEn = formatAnnualSummaryMarkdown(emptyReport, 'en');

    expect(emptyPt).toContain('# Resumo Anual 2024');
    expect(emptyPt).toContain('Nenhum lançamento registrado neste ano.');
    expect(emptyEn).toContain('# 2024 Annual Financial Wrap-Up');
    expect(emptyEn).toContain('No transactions recorded in this year.');

    const populatedReport = computeAnnualReport({
      year: 2026,
      transactions: [
        makeTx({ id: 'i1', amount: 10000, type: 'income', date: '2026-06-05' }),
        makeTx({ id: 'e1', amount: 3000, type: 'expense', date: '2026-06-10', tagId: 'tag-rent' }),
        makeTx({ id: 's1', amount: 2000, type: 'savings', date: '2026-06-15' }),
      ],
      tags: [makeTag({ id: 'tag-rent', name: 'Aluguel', color: '#4F46E5' })],
    });

    const mdPt = formatAnnualSummaryMarkdown(populatedReport, 'pt');
    expect(mdPt).toContain('# Resumo Anual 2026');
    expect(mdPt).toContain('Resultado líquido');
    expect(mdPt).toContain('20%');
    expect(mdPt).toContain('Aluguel');
    expect(mdPt).toContain('| Mês | Entradas | Gastos | Economizado | Líquido |');

    const mdEn = formatAnnualSummaryMarkdown(populatedReport, 'en');
    expect(mdEn).toContain('# 2026 Annual Financial Wrap-Up');
    expect(mdEn).toContain('Savings rate');
    expect(mdEn).toContain('20%');
    expect(mdEn).toContain('Top Categories');
    expect(mdEn).toContain('| Month | Income | Spending | Saved | Net |');
  });
});
