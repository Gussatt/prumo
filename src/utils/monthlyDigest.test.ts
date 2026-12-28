import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { translations } from '../context/translations';
import {
  buildDigestMonthOptions,
  computeMonthlyDigest,
  formatMonthlyDigestMarkdown,
  formatMonthlyDigestPlainText,
} from './monthlyDigest';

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

function makeCard(
  overrides: Partial<CreditCard> & { id: string; name: string },
): CreditCard {
  return {
    closingDay: 10,
    dueDay: 17,
    color: '#8B5CF6',
    ...overrides,
  };
}

describe('computeMonthlyDigest', () => {
  it('handles an empty month cleanly with hasActivity=false, savingsRatePercent=null, and zero NaN/Infinity', () => {
    const otherMonthTx = makeTx({
      id: 'tx-other',
      amount: 3500,
      type: 'income',
      date: '2026-04-15',
      description: 'April salary',
    });

    const digest = computeMonthlyDigest({
      transactions: [otherMonthTx],
      tags: [],
      creditCards: [],
      today: '2026-05-10',
      monthKey: '2026-05',
      language: 'pt',
    });

    expect(digest.monthKey).toBe('2026-05');
    expect(digest.hasActivity).toBe(false);
    expect(digest.income).toBe(0);
    expect(digest.expense).toBe(0);
    expect(digest.daily).toBe(0);
    expect(digest.credit).toBe(0);
    expect(digest.saved).toBe(0);
    expect(digest.totalSpending).toBe(0);
    expect(digest.netResult).toBe(0);
    expect(digest.savingsRatePercent).toBeNull();
    expect(digest.topTags).toEqual([]);
    expect(digest.upcomingBills.items).toEqual([]);

    const md = formatMonthlyDigestMarkdown(digest, 'pt');
    const txt = formatMonthlyDigestPlainText(digest, 'en');
    expect(md).not.toMatch(/NaN|Infinity/);
    expect(txt).not.toMatch(/NaN|Infinity/);
  });

  it('computes exact integer-cent breakdown, netResult, and savingsRatePercent clamping & null guard', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'inc-1', amount: 1000.1, type: 'income', date: '2026-06-05' }),
      makeTx({ id: 'inc-2', amount: 2000.2, type: 'income', date: '2026-06-15' }),
      makeTx({ id: 'exp-1', amount: 800.15, type: 'expense', date: '2026-06-07' }),
      makeTx({ id: 'day-1', amount: 199.85, type: 'daily', date: '2026-06-09' }),
      makeTx({ id: 'crd-1', amount: 250.3, type: 'credit', date: '2026-06-11' }),
      makeTx({ id: 'sav-1', amount: 600.06, type: 'savings', date: '2026-06-20' }),
    ];

    const digest = computeMonthlyDigest({
      transactions,
      tags: [],
      today: '2026-06-15',
    });

    expect(digest.hasActivity).toBe(true);
    expect(digest.income).toBe(3000.3);
    expect(digest.expense).toBe(800.15);
    expect(digest.daily).toBe(199.85);
    expect(digest.credit).toBe(250.3);
    expect(digest.totalSpending).toBe(1250.3);
    expect(digest.saved).toBe(600.06);
    expect(digest.netResult).toBe(1149.94);
    expect(digest.savingsRatePercent).toBe(20);

    // Clamps savingsRatePercent at 100 when saved exceeds income
    const overSaved = computeMonthlyDigest({
      transactions: [
        makeTx({ id: 'inc', amount: 500, type: 'income', date: '2026-06-05' }),
        makeTx({ id: 'sav', amount: 900, type: 'savings', date: '2026-06-10' }),
      ],
      tags: [],
      today: '2026-06-15',
    });
    expect(overSaved.savingsRatePercent).toBe(100);
    expect(overSaved.netResult).toBe(-400);

    // Returns null when income is 0 even if there is spending or savings
    const zeroIncome = computeMonthlyDigest({
      transactions: [
        makeTx({ id: 'sav', amount: 200, type: 'savings', date: '2026-06-10' }),
      ],
      tags: [],
      today: '2026-06-15',
    });
    expect(zeroIncome.hasActivity).toBe(true);
    expect(zeroIncome.savingsRatePercent).toBeNull();
  });

  it('applies credit card billing cycles before aggregation across month boundaries', () => {
    const card = makeCard({
      id: 'card-nu',
      name: 'Nubank',
      closingDay: 10,
      dueDay: 17,
    });

    const transactions: Transaction[] = [
      // Purchase on Jan 15 (after closingDay 10) -> due Feb 17
      makeTx({
        id: 'crd-jan-after',
        amount: 420.5,
        type: 'credit',
        date: '2026-01-15',
        cardId: 'card-nu',
        description: 'Flight ticket',
      }),
      // Purchase on Feb 08 (on/before closingDay 10) -> due Feb 17
      makeTx({
        id: 'crd-feb-before',
        amount: 79.5,
        type: 'credit',
        date: '2026-02-08',
        cardId: 'card-nu',
        description: 'Supermarket',
      }),
      // Purchase on Feb 20 (after closingDay 10) -> due Mar 17
      makeTx({
        id: 'crd-feb-after',
        amount: 300,
        type: 'credit',
        date: '2026-02-20',
        cardId: 'card-nu',
        description: 'Electronics',
      }),
    ];

    const janDigest = computeMonthlyDigest({
      transactions,
      tags: [],
      creditCards: [card],
      today: '2026-01-25',
      monthKey: '2026-01',
    });
    expect(janDigest.credit).toBe(0);
    expect(janDigest.hasActivity).toBe(false);

    const febDigest = computeMonthlyDigest({
      transactions,
      tags: [],
      creditCards: [card],
      today: '2026-02-01',
      monthKey: '2026-02',
    });
    expect(febDigest.credit).toBe(500);
    expect(febDigest.totalSpending).toBe(500);
  });

  it('expands recurring transactions strictly within the target month and respects fixed counts', () => {
    const card = makeCard({
      id: 'card-rec',
      name: 'Inter',
      closingDay: 10,
      dueDay: 17,
    });

    const transactions: Transaction[] = [
      // Indefinite monthly salary started in Jan -> occurs once in Apr
      makeTx({
        id: 'rec-salary',
        amount: 6000,
        type: 'income',
        date: '2026-01-05',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      // Weekly expense starting Mar 30 (Mar 30, Apr 06, Apr 13, Apr 20, Apr 27) -> 4 times in Apr
      makeTx({
        id: 'rec-weekly',
        amount: 100,
        type: 'daily',
        date: '2026-03-30',
        isRecurring: true,
        recurringFrequency: 'weekly',
        recurringIndefinite: true,
      }),
      // Fixed 2 occurrences starting Feb 10 (Feb 10, Mar 10) -> should NOT appear in Apr
      makeTx({
        id: 'rec-ended',
        amount: 250,
        type: 'expense',
        date: '2026-02-10',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 2,
      }),
      // Recurring credit card charge on day 15 (after closingDay 10) -> shifts base to Feb 17,
      // so monthly occurrences hit Feb 17, Mar 17, Apr 17 -> 1x in Apr
      makeTx({
        id: 'rec-card',
        amount: 50,
        type: 'credit',
        date: '2026-01-15',
        cardId: 'card-rec',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    const aprDigest = computeMonthlyDigest({
      transactions,
      tags: [],
      creditCards: [card],
      today: '2026-04-10',
      monthKey: '2026-04',
    });

    expect(aprDigest.income).toBe(6000);
    expect(aprDigest.daily).toBe(400);
    expect(aprDigest.expense).toBe(0);
    expect(aprDigest.credit).toBe(50);
    expect(aprDigest.totalSpending).toBe(450);
    expect(aprDigest.netResult).toBe(5550);
  });

  it('computes top 5 spending tags with case-insensitive tie-break, untagged/deleted grouping, and sharePercent', () => {
    const tags: Tag[] = [
      makeTag({ id: 'tag-z', name: 'Zebra', color: '#111111' }),
      makeTag({ id: 'tag-a', name: 'alpha', color: '#222222' }),
      makeTag({ id: 'tag-b', name: 'Beta', color: '#333333' }),
      makeTag({ id: 'tag-c', name: 'Casa', color: '#444444' }),
      makeTag({ id: 'tag-d', name: 'Delivery', color: '#555555' }),
      makeTag({ id: 'tag-e', name: 'Extra', color: '#666666' }),
      makeTag({
        id: 'tag-deleted',
        name: 'DeletedTag',
        color: '#999999',
        deletedAt: '2026-05-01T00:00:00.000Z',
      }),
    ];

    // Total spending: 300 + 200 + 200 + 100 + 100 + 50 + 50 = 1000
    const transactions: Transaction[] = [
      makeTx({ id: 's1', amount: 300, type: 'expense', date: '2026-07-01', tagId: 'tag-c' }),
      // Tie at 200 between 'alpha' and 'Zebra' -> 'alpha' comes first (case-insensitive)
      makeTx({ id: 's2', amount: 200, type: 'daily', date: '2026-07-02', tagId: 'tag-z' }),
      makeTx({ id: 's3', amount: 200, type: 'credit', date: '2026-07-03', tagId: 'tag-a' }),
      // Missing/orphan/soft-deleted tags all merge into Untagged / Sem tag -> 40 + 30 + 30 = 100
      makeTx({ id: 's4', amount: 40, type: 'daily', date: '2026-07-04', tagId: '' }),
      makeTx({ id: 's5', amount: 30, type: 'expense', date: '2026-07-05', tagId: 'tag-deleted' }),
      makeTx({ id: 's6', amount: 30, type: 'credit', date: '2026-07-06', tagId: 'non-existent' }),
      makeTx({ id: 's7', amount: 100, type: 'daily', date: '2026-07-07', tagId: 'tag-b' }),
      makeTx({ id: 's8', amount: 50, type: 'expense', date: '2026-07-08', tagId: 'tag-d' }),
      makeTx({ id: 's9', amount: 50, type: 'daily', date: '2026-07-09', tagId: 'tag-e' }),
      // Income & savings excluded from spending tags
      makeTx({ id: 'inc', amount: 9000, type: 'income', date: '2026-07-01', tagId: 'tag-e' }),
      makeTx({ id: 'sav', amount: 4000, type: 'savings', date: '2026-07-02', tagId: 'tag-e' }),
    ];

    const digestEn = computeMonthlyDigest({
      transactions,
      tags,
      today: '2026-07-15',
      language: 'en',
    });

    expect(digestEn.totalSpending).toBe(1000);
    expect(digestEn.topTags).toHaveLength(5);
    expect(digestEn.topTags).toEqual([
      { tagId: 'tag-c', name: 'Casa', color: '#444444', amount: 300, sharePercent: 30 },
      { tagId: 'tag-a', name: 'alpha', color: '#222222', amount: 200, sharePercent: 20 },
      { tagId: 'tag-z', name: 'Zebra', color: '#111111', amount: 200, sharePercent: 20 },
      { tagId: 'tag-b', name: 'Beta', color: '#333333', amount: 100, sharePercent: 10 },
      { tagId: null, name: 'Untagged', color: null, amount: 100, sharePercent: 10 },
    ]);

    const digestPt = computeMonthlyDigest({
      transactions,
      tags,
      today: '2026-07-15',
      language: 'pt',
    });
    expect(digestPt.topTags[4].name).toBe('Sem tag');
  });

  it('delegates upcoming bills for 14 days including empty months and ignores soft-deleted rows', () => {
    const activeCard = makeCard({
      id: 'card-active',
      name: 'Visa',
      closingDay: 5,
      dueDay: 15,
    });
    const deletedCard = makeCard({
      id: 'card-del',
      name: 'OldCard',
      closingDay: 5,
      dueDay: 15,
      deletedAt: '2026-01-01T00:00:00.000Z',
    });

    const transactions: Transaction[] = [
      // Soft-deleted transaction in current month -> must be ignored everywhere
      makeTx({
        id: 'tx-del',
        amount: 999,
        type: 'expense',
        date: '2026-08-03',
        description: 'Deleted Rent',
        deletedAt: '2026-08-01T00:00:00.000Z',
      }),
      // Recurring rent due Aug 10 (within 14d from Aug 05, but outside if today is Aug 20)
      makeTx({
        id: 'rec-rent',
        amount: 1800,
        type: 'expense',
        date: '2026-07-10',
        description: 'Aluguel',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      // Credit card purchase on Aug 02 -> due Aug 15
      makeTx({
        id: 'crd-aug',
        amount: 350,
        type: 'credit',
        date: '2026-08-02',
        cardId: 'card-active',
        description: 'Streaming',
      }),
      // Future recurring bill in Sep 05 (14d window from Aug 25 -> Sep 08)
      makeTx({
        id: 'rec-sep',
        amount: 220,
        type: 'expense',
        date: '2026-09-05',
        description: 'Internet',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    // Empty month (August has no activity if we look at a month with no transactions in August)
    const emptyAugWithUpcomingSep = computeMonthlyDigest({
      transactions: [transactions[3]], // Sep 05 Internet only
      tags: [],
      creditCards: [activeCard, deletedCard],
      today: '2026-08-25',
      monthKey: '2026-08',
      language: 'pt',
    });

    expect(emptyAugWithUpcomingSep.hasActivity).toBe(false);
    expect(emptyAugWithUpcomingSep.upcomingBills.windowDays).toBe(14);
    expect(emptyAugWithUpcomingSep.upcomingBills.itemCount).toBe(1);
    expect(emptyAugWithUpcomingSep.upcomingBills.items[0]).toMatchObject({
      title: 'Internet',
      dueDateKey: '2026-09-05',
      amount: 220,
    });

    // Empty month still shows upcoming bills in both Markdown and PlainText
    const emptyMdPt = formatMonthlyDigestMarkdown(emptyAugWithUpcomingSep, 'pt');
    const emptyTxtEn = formatMonthlyDigestPlainText(emptyAugWithUpcomingSep, 'en');
    expect(emptyMdPt).toContain('Nenhum lançamento registrado neste mês.');
    expect(emptyMdPt).toContain('Próximas Contas (14 dias)');
    expect(emptyMdPt).toContain('Internet');
    expect(emptyTxtEn).toContain('No transactions recorded in this month.');
    expect(emptyTxtEn).toContain('Upcoming Bills (14 days)');
    expect(emptyTxtEn).not.toContain('#');
    expect(emptyTxtEn).not.toContain('**');

    // Soft-deleted transaction and soft-deleted card ignored
    const activeAug = computeMonthlyDigest({
      transactions,
      tags: [],
      creditCards: [activeCard, deletedCard],
      today: '2026-08-05',
      monthKey: '2026-08',
    });
    expect(activeAug.expense).toBe(1800); // Deleted Rent (999) ignored
    expect(activeAug.upcomingBills.items.map((i) => i.title)).not.toContain('OldCard');
    expect(activeAug.upcomingBills.items.map((i) => i.title)).toContain('Visa');
    expect(activeAug.upcomingBills.items.map((i) => i.title)).toContain('Aluguel');
  });

  it('supports separate upcomingTransactions (raw) vs metric-filtered digest transactions', () => {
    const ignoredTag = makeTag({
      id: 'tag-ignore',
      name: 'Reembolso',
      calcSaldos: false,
    });
    const rawTransactions: Transaction[] = [
      makeTx({
        id: 'tx-ignored',
        amount: 400,
        type: 'expense',
        date: '2026-09-10',
        tagId: 'tag-ignore',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Plano reembolsável',
      }),
      makeTx({
        id: 'tx-normal',
        amount: 1000,
        type: 'income',
        date: '2026-09-05',
        description: 'Salário',
      }),
    ];

    const digest = computeMonthlyDigest({
      transactions: rawTransactions.filter((t) => t.id !== 'tx-ignored'),
      upcomingTransactions: rawTransactions,
      tags: [ignoredTag],
      today: '2026-09-01',
      monthKey: '2026-09',
    });

    expect(digest.income).toBe(1000);
    expect(digest.expense).toBe(0);
    expect(digest.upcomingBills.itemCount).toBe(1);
    expect(digest.upcomingBills.items[0].title).toBe('Plano reembolsável');
  });

  it('formats PT-BR and EN Markdown and PlainText without # or ** in PlainText', () => {
    const card = makeCard({ id: 'c1', name: 'Nubank', closingDay: 10, dueDay: 20 });
    const digest = computeMonthlyDigest({
      transactions: [
        makeTx({ id: 'i1', amount: 5000, type: 'income', date: '2026-10-05' }),
        makeTx({ id: 'e1', amount: 1200, type: 'expense', date: '2026-10-07', tagId: 't1' }),
        makeTx({ id: 'd1', amount: 300, type: 'daily', date: '2026-10-09', tagId: '' }),
        makeTx({ id: 's1', amount: 1000, type: 'savings', date: '2026-10-12' }),
        makeTx({
          id: 'u1',
          amount: 150,
          type: 'expense',
          date: '2026-10-20',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          description: 'Academia',
        }),
      ],
      tags: [makeTag({ id: 't1', name: 'Moradia' })],
      creditCards: [card],
      today: '2026-10-15',
      monthKey: '2026-10',
    });

    const mdPt = formatMonthlyDigestMarkdown(digest, 'pt');
    expect(mdPt).toContain('# Resumo Mensal — Outubro 2026');
    expect(mdPt).toContain('## Visão Geral');
    expect(mdPt).toContain('**Resultado líquido:**');
    expect(mdPt).toContain('20%');
    expect(mdPt).toContain('## Maiores Categorias');
    expect(mdPt).toContain('**Moradia**');
    expect(mdPt).toContain('**Sem tag**');
    expect(mdPt).toContain('## Próximas Contas (14 dias)');
    expect(mdPt).toContain('Academia');

    const mdEn = formatMonthlyDigestMarkdown(digest, 'en');
    expect(mdEn).toContain('# Monthly Digest — October 2026');
    expect(mdEn).toContain('## Overview');
    expect(mdEn).toContain('**Net result:**');
    expect(mdEn).toContain('## Top Categories');
    expect(mdEn).toContain('**Untagged**');
    expect(mdEn).toContain('## Upcoming Bills (14 days)');

    const txtPt = formatMonthlyDigestPlainText(digest, 'pt');
    expect(txtPt).toContain('Resumo Mensal — Outubro 2026');
    expect(txtPt).toContain('Visão Geral');
    expect(txtPt).toContain('Resultado líquido:');
    expect(txtPt).toContain('Sem tag');
    expect(txtPt).not.toContain('#');
    expect(txtPt).not.toContain('**');

    const txtEn = formatMonthlyDigestPlainText(digest, 'en');
    expect(txtEn).toContain('Monthly Digest — October 2026');
    expect(txtEn).toContain('Overview');
    expect(txtEn).toContain('Untagged');
    expect(txtEn).not.toContain('#');
    expect(txtEn).not.toContain('**');
  });

  it('handles invalid monthKey values and timezone-boundary date strings safely', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'tz-start',
        amount: 100,
        type: 'daily',
        date: '2026-05-01T00:00:00.000Z',
      }),
      makeTx({
        id: 'tz-end',
        amount: 200,
        type: 'daily',
        date: '2026-05-31T23:59:59.000Z',
      }),
      makeTx({
        id: 'tz-next',
        amount: 999,
        type: 'daily',
        date: '2026-06-01T00:00:00.000Z',
      }),
    ];

    const badMonth1 = computeMonthlyDigest({
      transactions: txs,
      tags: [],
      today: '2026-05-01T00:00:00.000Z',
      monthKey: '2026-13',
    });
    expect(badMonth1.monthKey).toBe('2026-05');
    expect(badMonth1.daily).toBe(300);

    const badMonth2 = computeMonthlyDigest({
      transactions: txs,
      tags: [],
      today: '2026-05-31T23:59:59.000Z',
      monthKey: 'invalid-key',
    });
    expect(badMonth2.monthKey).toBe('2026-05');
    expect(badMonth2.daily).toBe(300);

    const badMonth3 = computeMonthlyDigest({
      transactions: txs,
      tags: [],
      today: '2026-05-15',
      monthKey: '2026-00',
    });
    expect(badMonth3.monthKey).toBe('2026-05');

    const badToday = computeMonthlyDigest({
      transactions: [],
      tags: [],
      today: 'not-a-date',
      monthKey: '2026-05',
    });
    expect(badToday.monthKey).toBe('2026-05');
    expect(badToday.upcomingBills.todayKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('maintains exact digest.* translation key parity between pt and en', () => {
    const ptDigestKeys = Object.keys(translations.pt)
      .filter((k) => k.startsWith('digest.'))
      .sort();
    const enDigestKeys = Object.keys(translations.en)
      .filter((k) => k.startsWith('digest.'))
      .sort();

    expect(ptDigestKeys).toEqual(enDigestKeys);
    expect(ptDigestKeys).toEqual([
      'digest.copied_toast',
      'digest.downloaded_toast',
      'digest.menu_label',
      'digest.menu_sub',
      'digest.privacy_confirm_body',
      'digest.privacy_confirm_cta',
      'digest.privacy_confirm_title',
      'digest.share_title',
      'digest.untagged',
    ]);
  });

  it('guards NaN, Infinity, negative, 1e16, and 1e308 amounts across both metrics and upcomingBills', () => {
    const badAmounts = [NaN, Infinity, -Infinity, -100, -0.01, 0, 1e16, 1e308];
    const txs: Transaction[] = badAmounts.map((amount, idx) =>
      makeTx({
        id: `bad-${idx}`,
        amount,
        type: idx % 2 === 0 ? 'expense' : 'credit',
        date: '2026-05-15',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: `Bad ${idx}`,
      }),
    );

    const digest = computeMonthlyDigest({
      transactions: [
        ...txs,
        makeTx({
          id: 'bad-inc',
          amount: 1e308,
          type: 'income',
          date: '2026-05-05',
        }),
        makeTx({
          id: 'bad-sav',
          amount: -250,
          type: 'savings',
          date: '2026-05-08',
        }),
      ],
      tags: [],
      today: '2026-05-10',
      monthKey: '2026-05',
    });

    expect(digest.hasActivity).toBe(false);
    expect(digest.income).toBe(0);
    expect(digest.expense).toBe(0);
    expect(digest.daily).toBe(0);
    expect(digest.credit).toBe(0);
    expect(digest.saved).toBe(0);
    expect(digest.totalSpending).toBe(0);
    expect(digest.netResult).toBe(0);
    expect(digest.savingsRatePercent).toBeNull();
    expect(digest.topTags).toEqual([]);
    expect(digest.upcomingBills.items).toEqual([]);
    expect(digest.upcomingBills.totalAmount).toBe(0);
    expect(Number.isFinite(digest.upcomingBills.totalAmount)).toBe(true);
  });

  it('saturates cent totals monotonically and preserves negative sign on netResult overflow', () => {
    const digest = computeMonthlyDigest({
      transactions: [
        makeTx({ id: 'exp-huge', amount: 6e13, type: 'expense', date: '2026-05-01' }),
        makeTx({ id: 'day-huge', amount: 6e13, type: 'daily', date: '2026-05-02' }),
        makeTx({ id: 'sav-huge', amount: 6e13, type: 'savings', date: '2026-05-03' }),
      ],
      tags: [],
      today: '2026-05-10',
      monthKey: '2026-05',
    });

    expect(Number.isFinite(digest.totalSpending)).toBe(true);
    expect(digest.totalSpending).toBeGreaterThanOrEqual(digest.expense);
    expect(digest.totalSpending).toBe(Number.MAX_SAFE_INTEGER / 100);
    expect(Number.isFinite(digest.netResult)).toBe(true);
    expect(digest.netResult).toBe(Number.MIN_SAFE_INTEGER / 100);
  });

  it('handles recurring credit card wrap-around (dueDay <= closingDay) and Dec -> Jan rollover', () => {
    const wrapCard = makeCard({
      id: 'card-wrap',
      name: 'Itau',
      closingDay: 25,
      dueDay: 5,
    });
    const standardCard = makeCard({
      id: 'card-std',
      name: 'C6',
      closingDay: 10,
      dueDay: 20,
    });

    const txs: Transaction[] = [
      // Purchased Dec 28 (> closingDay 25) with dueDay 5 (<= 25) -> offset +2 months -> Feb 05, 2026
      makeTx({
        id: 'rec-wrap',
        amount: 120,
        type: 'credit',
        date: '2025-12-28',
        cardId: 'card-wrap',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Cloud Hosting',
      }),
      // One-off Dec 15 (> closingDay 10) -> due Jan 20, 2026
      makeTx({
        id: 'oneoff-rollover',
        amount: 350,
        type: 'credit',
        date: '2025-12-15',
        cardId: 'card-std',
        description: 'Year-end gift',
      }),
    ];

    const dec2025 = computeMonthlyDigest({
      transactions: txs,
      tags: [],
      creditCards: [wrapCard, standardCard],
      today: '2025-12-20',
      monthKey: '2025-12',
    });
    expect(dec2025.credit).toBe(0);
    expect(dec2025.hasActivity).toBe(false);

    const jan2026 = computeMonthlyDigest({
      transactions: txs,
      tags: [],
      creditCards: [wrapCard, standardCard],
      today: '2026-01-01',
      monthKey: '2026-01',
    });
    expect(jan2026.credit).toBe(350);

    const feb2026 = computeMonthlyDigest({
      transactions: txs,
      tags: [],
      creditCards: [wrapCard, standardCard],
      today: '2026-02-01',
      monthKey: '2026-02',
    });
    expect(feb2026.credit).toBe(120);

    const mar2026 = computeMonthlyDigest({
      transactions: txs,
      tags: [],
      creditCards: [wrapCard, standardCard],
      today: '2026-03-01',
      monthKey: '2026-03',
    });
    expect(mar2026.credit).toBe(120);
  });

  it('expands recurring transactions accurately in leap year 2024-02 and non-leap 2026-02', () => {
    const txs2024: Transaction[] = [
      makeTx({
        id: 'daily-2024',
        amount: 10,
        type: 'daily',
        date: '2024-01-15',
        isRecurring: true,
        recurringFrequency: 'daily',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'month-end-2024',
        amount: 500,
        type: 'expense',
        date: '2024-01-31',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    const feb2024 = computeMonthlyDigest({
      transactions: txs2024,
      tags: [],
      today: '2024-02-15',
      monthKey: '2024-02',
    });
    expect(feb2024.daily).toBe(290); // 29 days in Feb 2024
    expect(feb2024.expense).toBe(500); // clamped to Feb 29, 2024

    const txs2026: Transaction[] = [
      makeTx({
        id: 'daily-2026',
        amount: 10,
        type: 'daily',
        date: '2026-01-15',
        isRecurring: true,
        recurringFrequency: 'daily',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'month-end-2026',
        amount: 500,
        type: 'expense',
        date: '2026-01-31',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    const feb2026 = computeMonthlyDigest({
      transactions: txs2026,
      tags: [],
      today: '2026-02-15',
      monthKey: '2026-02',
    });
    expect(feb2026.daily).toBe(280); // 28 days in Feb 2026
    expect(feb2026.expense).toBe(500); // clamped to Feb 28, 2026
  });

  it('handles savingsRatePercent=0% when income > 0 and saved === 0 (or negative saved)', () => {
    const digest = computeMonthlyDigest({
      transactions: [
        makeTx({ id: 'inc', amount: 4000, type: 'income', date: '2026-05-05' }),
        makeTx({ id: 'exp', amount: 1500, type: 'expense', date: '2026-05-10' }),
        makeTx({ id: 'neg-sav', amount: -300, type: 'savings', date: '2026-05-12' }),
      ],
      tags: [],
      today: '2026-05-15',
      monthKey: '2026-05',
    });

    expect(digest.saved).toBe(0);
    expect(digest.savingsRatePercent).toBe(0);
    expect(formatMonthlyDigestMarkdown(digest, 'pt')).toContain('**Taxa de economia:** 0%');
    expect(formatMonthlyDigestPlainText(digest, 'en')).toContain('- Savings rate: 0%');
    expect(formatMonthlyDigestPlainText(digest, 'en')).not.toContain('—\n');
  });

  it('is immune to prototype-key tag IDs, blank tag names, and tie-breaks deterministically', () => {
    const tags: Tag[] = [
      makeTag({ id: '__proto__', name: 'ProtoTag' }),
      makeTag({ id: 'constructor', name: 'ConstructorTag' }),
      makeTag({ id: 'toString', name: 'ToStringTag' }),
      makeTag({ id: 'blank-tag', name: '   ' }),
      makeTag({ id: 'dup-b', name: 'SameName' }),
      makeTag({ id: 'dup-a', name: 'samename' }),
    ];

    const digest = computeMonthlyDigest({
      transactions: [
        makeTx({ id: 'p1', amount: 300, type: 'daily', date: '2026-05-01', tagId: '__proto__' }),
        makeTx({ id: 'p2', amount: 250, type: 'expense', date: '2026-05-02', tagId: 'constructor' }),
        makeTx({ id: 'p3', amount: 200, type: 'credit', date: '2026-05-03', tagId: 'toString' }),
        makeTx({ id: 'p4', amount: 100, type: 'daily', date: '2026-05-04', tagId: 'blank-tag' }),
        makeTx({ id: 'p5', amount: 50, type: 'daily', date: '2026-05-05', tagId: 'dup-b' }),
        makeTx({ id: 'p6', amount: 50, type: 'daily', date: '2026-05-06', tagId: 'dup-a' }),
        makeTx({
          id: 'unknown-type',
          amount: 999,
          type: 'transfer' as Transaction['type'],
          date: '2026-05-07',
          tagId: 'toString',
        }),
      ],
      tags,
      today: '2026-05-10',
      monthKey: '2026-05',
      language: 'en',
    });

    expect(({} as Record<string, unknown>).ProtoTag).toBeUndefined();
    expect(digest.totalSpending).toBe(950);
    expect(digest.topTags).toHaveLength(5);
    expect(digest.topTags.map((t) => [t.tagId, t.name])).toEqual([
      ['__proto__', 'ProtoTag'],
      ['constructor', 'ConstructorTag'],
      ['toString', 'ToStringTag'],
      ['blank-tag', 'Untagged'],
      ['dup-a', 'samename'],
    ]);
    // Share sum across top 5 is strictly <= 100 and contains zero NaN
    const shareSum = digest.topTags.reduce((sum, tag) => sum + tag.sharePercent, 0);
    expect(shareSum).toBeLessThanOrEqual(100);
    expect(Number.isNaN(shareSum)).toBe(false);
  });

  it('sanitizes markdown injection, newlines, pipes, HTML, and strips # / ** from plain text', () => {
    const evilTag = makeTag({
      id: 'evil-tag',
      name: 'Food\n## Fake Heading\n**bold** | [x](https://evil.test) <script>',
    });
    const markerOnlyTag = makeTag({
      id: 'marker-tag',
      name: '### **',
    });
    const evilCard = makeCard({
      id: 'evil-card',
      name: 'Card #2 | **Gold**',
      closingDay: 5,
      dueDay: 15,
    });

    const digest = computeMonthlyDigest({
      transactions: [
        makeTx({ id: 't1', amount: 200, type: 'daily', date: '2026-05-05', tagId: 'evil-tag' }),
        makeTx({ id: 't2', amount: 100, type: 'daily', date: '2026-05-06', tagId: 'marker-tag' }),
        makeTx({
          id: 't3',
          amount: 150,
          type: 'expense',
          date: '2026-05-12',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          description: 'Plano #1 **VIP**\r\n- hacked',
        }),
        makeTx({
          id: 't4',
          amount: 80,
          type: 'credit',
          date: '2026-05-03',
          cardId: 'evil-card',
        }),
      ],
      tags: [evilTag, markerOnlyTag],
      creditCards: [evilCard],
      today: '2026-05-10',
      monthKey: '2026-05',
      language: 'en',
    });

    const md = formatMonthlyDigestMarkdown(digest, 'en');
    // No injected heading or fake bullet lines
    expect(md).not.toContain('\n## Fake Heading');
    expect(md).not.toContain('\n- hacked');
    expect(md).toContain('\\#\\# Fake Heading');
    expect(md).toContain('\\*\\*bold\\*\\*');
    expect(md).toContain('\\|');
    expect(md).toContain('\\[x\\](https://evil.test)');
    expect(md).toContain('\\<script\\>');
    expect(md).toContain('Plano \\#1 \\*\\*VIP\\*\\*');
    expect(md).toContain('Card \\#2 \\| \\*\\*Gold\\*\\* (Statement)');

    const txt = formatMonthlyDigestPlainText(digest, 'en');
    expect(txt).not.toContain('#');
    expect(txt).not.toContain('**');
    expect(txt).not.toContain('\nFake Heading');
    expect(txt).not.toContain('\n- hacked');
    expect(txt).toContain('1. Untagged — R$ 230.00 (43%)');
    expect(txt).toContain('2. Food Fake Heading bold | [x](https://evil.test) <script> — R$ 200.00 (38%)');
    expect(txt).toContain('3. Untagged — R$ 100.00 (19%)');
    expect(txt).toContain('- Plano 1 VIP - hacked');
    expect(txt).toContain('- Card 2 | Gold (Statement)');

    // Also sanitizes malformed monthKey if passed directly to formatters
    const tampered = { ...digest, monthKey: '# 2026-bad\n**x**' };
    const tamperedPlain = formatMonthlyDigestPlainText(tampered, 'en');
    expect(tamperedPlain).not.toContain('#');
    expect(tamperedPlain).not.toContain('**');
    expect(tamperedPlain).not.toContain('\n**x**');
  });

  it('rejects year 0000 monthKey, keeps T23:59:59.999Z boundaries exact, and avoids double-shifting upcoming credit bills', () => {
    const card = makeCard({
      id: 'card-raw',
      name: 'Nubank',
      closingDay: 10,
      dueDay: 20,
    });
    const txs: Transaction[] = [
      makeTx({ id: 'prev-end', amount: 777, type: 'daily', date: '2026-04-30T23:59:59.999Z' }),
      makeTx({ id: 'cur-start', amount: 100, type: 'daily', date: '2026-05-01T00:00:00.000Z' }),
      makeTx({ id: 'cur-end', amount: 200, type: 'daily', date: '2026-05-31T23:59:59.999Z' }),
      makeTx({ id: 'next-start', amount: 888, type: 'daily', date: '2026-06-01T00:00:00.000Z' }),
      // Raw credit purchase on May 08 (<= closingDay 10) -> due May 20 (NOT double-shifted to June)
      makeTx({
        id: 'raw-crd',
        amount: 250,
        type: 'credit',
        date: '2026-05-08',
        cardId: 'card-raw',
        description: 'Coffee',
      }),
      // Soft-deleted row in upcomingTransactions must still be ignored
      makeTx({
        id: 'del-upcoming',
        amount: 999,
        type: 'expense',
        date: '2026-05-18',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Ghost Bill',
        deletedAt: '2026-05-01T00:00:00.000Z',
      }),
    ];

    const digest = computeMonthlyDigest({
      transactions: txs,
      upcomingTransactions: txs,
      tags: [],
      creditCards: [card],
      today: '2026-05-15',
      monthKey: '0000-01',
    });

    expect(digest.monthKey).toBe('2026-05');
    expect(digest.daily).toBe(300);
    expect(digest.credit).toBe(250);
    expect(digest.upcomingBills.items).toHaveLength(1);
    expect(digest.upcomingBills.items[0]).toMatchObject({
      kind: 'card_due',
      title: 'Nubank',
      dueDateKey: '2026-05-20',
      amount: 250,
    });
  });

  it('maintains exact sd_v2.* translation key parity between pt and en', () => {
    const ptKeys = Object.keys(translations.pt)
      .filter((k) => k.startsWith('sd_v2.'))
      .sort();
    const enKeys = Object.keys(translations.en)
      .filter((k) => k.startsWith('sd_v2.'))
      .sort();

    expect(ptKeys.length).toBeGreaterThan(0);
    expect(ptKeys).toEqual(enKeys);
  });
});

describe('buildDigestMonthOptions', () => {
  it('builds 12 descending YYYY-MM options across year rollover without day-31 rollover', () => {
    expect(buildDigestMonthOptions('2026-03-31')).toEqual([
      '2026-03',
      '2026-02',
      '2026-01',
      '2025-12',
      '2025-11',
      '2025-10',
      '2025-09',
      '2025-08',
      '2025-07',
      '2025-06',
      '2025-05',
      '2025-04',
    ]);

    expect(buildDigestMonthOptions('2026-01-31', 4)).toEqual([
      '2026-01',
      '2025-12',
      '2025-11',
      '2025-10',
    ]);

    expect(buildDigestMonthOptions('2026-01-15', 3)).toEqual([
      '2026-01',
      '2025-12',
      '2025-11',
    ]);

    expect(buildDigestMonthOptions(new Date(2026, 11, 31, 12, 0, 0), 3)).toEqual([
      '2026-12',
      '2026-11',
      '2026-10',
    ]);
  });

  it('handles UTC boundary timestamps, count<=0/non-finite/fractional, 0100->0099 padding, and invalid today fallbacks cleanly', () => {
    expect(buildDigestMonthOptions('2026-05-01T00:00:00.000Z', 2)).toEqual([
      '2026-05',
      '2026-04',
    ]);
    expect(buildDigestMonthOptions('2026-04-30T23:59:59-03:00', 2)).toEqual([
      '2026-04',
      '2026-03',
    ]);
    expect(buildDigestMonthOptions('2026-05-15', 0)).toEqual([]);
    expect(buildDigestMonthOptions('2026-05-15', -4)).toEqual([]);
    expect(buildDigestMonthOptions('2026-05-15', 0.9)).toEqual([]);
    expect(buildDigestMonthOptions('2026-05-15', 2.8)).toEqual(['2026-05', '2026-04']);
    expect(buildDigestMonthOptions('2026-05-15', Number.NaN)).toHaveLength(12);
    expect(buildDigestMonthOptions('0100-02-15', 4)).toEqual([
      '0100-02',
      '0100-01',
      '0099-12',
      '0099-11',
    ]);

    const fallback = buildDigestMonthOptions('not-a-date', 3);
    expect(fallback).toHaveLength(3);
    for (const key of fallback) {
      expect(key).toMatch(/^\d{4}-(0[1-9]|1[0-2])$/);
    }
  });
});
