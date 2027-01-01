import { describe, expect, it } from 'vitest';
import type { BudgetCategory, CreditCard, Tag, TagKeyword, Transaction } from '../db/db';
import {
  buildAiChatSystemPrompt,
  computeSafeToSpendToday,
  computeSpendingBreakdown,
  matchBillPaymentIntent,
  parseAiChatStructuredResponse,
  runLocalAssistantTurn,
  simulateTomorrowAfterSpend,
  splitCompoundPurchaseText,
  type AiAssistantContext,
} from './aiFinanceAssistant';
import {
  buildBankSnapshotSummary,
  parseAccountsSnapshotForAi,
  parsePortfolioSnapshotForAi,
} from './pluggyAiContext';

const TAGS: Tag[] = [
  {
    id: 'tag-food',
    name: 'Alimentação',
    color: '#A7F3D0',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-transport',
    name: 'Transporte',
    color: '#BAE6FD',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
  {
    id: 'tag-bills',
    name: 'Contas',
    color: '#FDE68A',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
];

const KEYWORDS: TagKeyword[] = [
  { id: 'kw-1', tagId: 'tag-transport', keyword: 'uber' },
  { id: 'kw-2', tagId: 'tag-food', keyword: 'padaria' },
  { id: 'kw-3', tagId: 'tag-food', keyword: 'bakery' },
  { id: 'kw-4', tagId: 'tag-food', keyword: 'cafe' },
  { id: 'kw-5', tagId: 'tag-bills', keyword: 'claro' },
];

const CARDS: CreditCard[] = [
  { id: 'card-nu', name: 'Nubank', closingDay: 10, dueDay: 17, color: '#8A05BE' },
  { id: 'card-itau', name: 'Itaú', closingDay: 5, dueDay: 12, color: '#EC7000' },
];

const BUDGETS: BudgetCategory[] = [
  { id: 'bc-1', name: 'Alimentação', monthlyAmount: 500 },
  { id: 'bc-2', name: 'Transporte', monthlyAmount: 300 },
];

function makeContext(overrides: Partial<AiAssistantContext> = {}): AiAssistantContext {
  return {
    transactions: [],
    tags: TAGS,
    tagKeywords: KEYWORDS,
    creditCards: CARDS,
    budgetCategories: BUDGETS,
    dailyTarget: 100,
    todayYmd: '2026-12-15',
    language: 'pt',
    ...overrides,
  };
}

describe('splitCompoundPurchaseText', () => {
  it('splits compound PT-BR and EN purchases with multiple amounts', () => {
    expect(splitCompoundPurchaseText('gastei 32 no uber e 18 na padaria')).toEqual([
      'gastei 32 no uber',
      '18 na padaria',
    ]);
    expect(splitCompoundPurchaseText('uber 32, padaria 18 e cafe 12')).toEqual([
      'uber 32',
      'padaria 18',
      'cafe 12',
    ]);
    expect(splitCompoundPurchaseText('spent 32 on uber and 18 at bakery')).toEqual([
      'spent 32 on uber',
      '18 at bakery',
    ]);
  });

  it('preserves Brazilian decimal commas while splitting multiple purchases', () => {
    expect(splitCompoundPurchaseText('gastei 32,50 no uber e 18,90 na padaria')).toEqual([
      'gastei 32,50 no uber',
      '18,90 na padaria',
    ]);
    expect(splitCompoundPurchaseText('uber 32,50, padaria 18,90 e cafe 12,00')).toEqual([
      'uber 32,50',
      'padaria 18,90',
      'cafe 12,00',
    ]);
  });

  it('does NOT split compound item names that share a single monetary amount', () => {
    expect(splitCompoundPurchaseText('Pão e Queijo 25')).toEqual(['Pão e Queijo 25']);
    expect(splitCompoundPurchaseText('Netflix e Spotify 55')).toEqual(['Netflix e Spotify 55']);
    expect(splitCompoundPurchaseText('Arroz, feijão e carne 120')).toEqual([
      'Arroz, feijão e carne 120',
    ]);
  });
});

describe('computeSafeToSpendToday & simulateTomorrowAfterSpend', () => {
  it('computes today allowance, excludes virtual/duplicate __occ_ rows, and simulates tomorrow', () => {
    const txs: Transaction[] = [
      {
        id: 'tx-salary',
        amount: 6000,
        type: 'income',
        date: '2026-12-01T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Salário',
      },
      {
        id: 'tx-today-1',
        amount: 30,
        type: 'daily',
        date: '2026-12-15T12:00:00.000Z',
        tagId: 'tag-transport',
        isRecurring: false,
        description: 'Uber',
      },
      {
        id: 'virtual-2026-12-15',
        amount: 100,
        type: 'daily',
        date: '2026-12-15T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Virtual',
      },
      {
        id: 'tx-rec-claro',
        amount: 100,
        type: 'expense',
        date: '2026-11-20T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Claro',
      },
      {
        id: 'tx-rec-claro__occ_2026-12-15',
        amount: 100,
        type: 'expense',
        date: '2026-12-15T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: false,
        description: 'Claro duplicate occ',
      },
    ];

    const summary = computeSafeToSpendToday(
      makeContext({ transactions: txs, dailyTarget: 100, todayYmd: '2026-12-15' }),
    );

    expect(summary.todayYmd).toBe('2026-12-15');
    expect(summary.monthKey).toBe('2026-12');
    expect(summary.daysRemainingInMonth).toBe(17); // Dec 15..31 inclusive
    expect(summary.daysRemainingAfterToday).toBe(16);
    expect(summary.spentToday).toBe(30);
    expect(summary.dailyTarget).toBe(100);
    expect(summary.safeToSpendToday).toBe(70);
    expect(summary.upcomingBillsRemainingTotal).toBe(100); // Claro due Dec 20
    expect(summary.upcomingBillsCount).toBe(1);
    expect(summary.status).toBe('comfortable');

    // Spending 0 more today leaves 1670 / 16 = 104.38 tomorrow
    expect(summary.safeToSpendTomorrow).toBe(104.38);

    // Spending 70 more today hits exact daily target -> 100.00/day tomorrow
    const exactSim = summary.simulateTomorrowAfterSpend(70);
    expect(exactSim).toEqual({
      spendToday: 70,
      remainingToday: 0,
      tomorrowAllowance: 100,
    });

    // Exported pure helper matches method output
    const directSim = simulateTomorrowAfterSpend(150, summary);
    expect(directSim.remainingToday).toBe(0);
    expect(directSim.tomorrowAllowance).toBe(95);
  });

  it('derives dailyTarget from remaining balance when dailyTarget and budgets are absent', () => {
    const txs: Transaction[] = [
      {
        id: 'inc-1',
        amount: 3100,
        type: 'income',
        date: '2026-12-01T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Salário',
      },
      {
        id: 'exp-1',
        amount: 1100,
        type: 'expense',
        date: '2026-12-05T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: false,
        description: 'Aluguel',
      },
    ];

    const summary = computeSafeToSpendToday(
      makeContext({
        transactions: txs,
        budgetCategories: [],
        dailyTarget: undefined,
        todayYmd: '2026-12-12', // 20 days left in Dec (12..31)
      }),
    );

    expect(summary.projectedMonthEndBalance).toBe(2000);
    expect(summary.dailyTarget).toBe(100);
    expect(summary.safeToSpendToday).toBe(100);
    expect(Number.isFinite(summary.safeToSpendTomorrow)).toBe(true);
  });

  it('marks status as over when today spending exceeds target and clamps safeToSpendToday >= 0', () => {
    const summary = computeSafeToSpendToday(
      makeContext({
        dailyTarget: 50,
        todayYmd: '2026-12-31',
        transactions: [
          {
            id: 'tx-1',
            amount: 85,
            type: 'daily',
            date: '2026-12-31T12:00:00.000Z',
            tagId: 'tag-food',
            isRecurring: false,
            description: 'Jantar',
          },
        ],
      }),
    );

    expect(summary.safeToSpendToday).toBe(0);
    expect(summary.status).toBe('over');
    expect(summary.daysRemainingInMonth).toBe(1);
    expect(summary.daysRemainingAfterToday).toBe(0);
    expect(summary.safeToSpendTomorrow).toBe(15);
  });

  it('does not double-count recurring bills due today in both spentToday and upcomingBillsRemainingTotal', () => {
    const txs: Transaction[] = [
      {
        id: 'tx-salary',
        amount: 4000,
        type: 'income',
        date: '2026-12-01T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Salário',
      },
      {
        id: 'tx-daily',
        amount: 30,
        type: 'daily',
        date: '2026-12-15T12:00:00.000Z',
        tagId: 'tag-transport',
        isRecurring: false,
        description: 'Uber',
      },
      {
        id: 'tx-claro-today',
        amount: 100,
        type: 'expense',
        date: '2026-11-15T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Claro Internet',
      },
    ];

    // With explicit dailyTarget: unpaid bill due today belongs in Contas restantes, not Gasto hoje
    const unpaidWithTarget = computeSafeToSpendToday(
      makeContext({ transactions: txs, dailyTarget: 100, todayYmd: '2026-12-15' }),
    );
    expect(unpaidWithTarget.spentToday).toBe(30);
    expect(unpaidWithTarget.upcomingBillsRemainingTotal).toBe(100);
    expect(unpaidWithTarget.upcomingBillsCount).toBe(1);
    expect(unpaidWithTarget.safeToSpendToday).toBe(70);

    // Without explicit dailyTarget: derived daily target must not be inflated by adding back unpaid bill
    const unpaidDerived = computeSafeToSpendToday(
      makeContext({
        transactions: txs,
        budgetCategories: [],
        dailyTarget: undefined,
        todayYmd: '2026-12-15',
      }),
    );
    expect(unpaidDerived.spentToday).toBe(30);
    expect(unpaidDerived.upcomingBillsRemainingTotal).toBe(100);
    // Nov 15 (-100) + Dec 1 (+4000) - Dec 15 daily (-30) - Dec 15 Claro (-100) = 3770
    expect(unpaidDerived.projectedMonthEndBalance).toBe(3770);
    // Pool = 3770 + 30 = 3800 over 17 days = 223.53/day
    expect(unpaidDerived.dailyTarget).toBe(223.53);
    expect(unpaidDerived.safeToSpendToday).toBe(193.53);

    // Once confirmed paid via confirmed_bills_v1, it leaves Contas restantes and moves into Gasto hoje (conserved)
    const confirmed = computeSafeToSpendToday(
      makeContext({
        transactions: txs,
        dailyTarget: 100,
        todayYmd: '2026-12-15',
        confirmedBillKeys: { 'recurring:tx-claro-today:2026-12-15': '2026-12-15' },
      }),
    );
    expect(confirmed.upcomingBillsRemainingTotal).toBe(0);
    expect(confirmed.upcomingBillsCount).toBe(0);
    expect(confirmed.spentToday).toBe(130);
  });
});

describe('computeSpendingBreakdown', () => {
  it('computes topTags with budget limits, topMerchants, and month-over-month delta', () => {
    const txs: Transaction[] = [
      // Previous month (Nov)
      {
        id: 'nov-1',
        amount: 500,
        type: 'daily',
        date: '2026-11-10T12:00:00.000Z',
        tagId: 'tag-food',
        isRecurring: false,
        description: 'Padaria',
      },
      // Current month (Dec)
      {
        id: 'dec-1',
        amount: 400,
        type: 'daily',
        date: '2026-12-03T12:00:00.000Z',
        tagId: 'tag-food',
        isRecurring: false,
        description: 'Supermercado',
      },
      {
        id: 'dec-2',
        amount: 200,
        type: 'credit',
        date: '2026-12-04T12:00:00.000Z',
        tagId: 'tag-food',
        cardId: 'card-nu',
        isRecurring: false,
        description: 'Padaria (1/2)',
      },
      {
        id: 'dec-3',
        amount: 150,
        type: 'daily',
        date: '2026-12-05T12:00:00.000Z',
        tagId: 'tag-transport',
        isRecurring: false,
        description: 'Uber',
      },
      {
        id: 'dec-4',
        amount: 50,
        type: 'daily',
        date: '2026-12-06T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Farmácia',
      },
      {
        id: 'dec-inc',
        amount: 3000,
        type: 'income',
        date: '2026-12-01T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Salário',
      },
    ];

    const breakdown = computeSpendingBreakdown(makeContext({ transactions: txs }), '2026-12');

    expect(breakdown.monthKey).toBe('2026-12');
    expect(breakdown.totalSpent).toBe(800);
    expect(breakdown.previousMonthSpent).toBe(500);
    expect(breakdown.deltaPercent).toBe(60);

    expect(breakdown.topTags[0]).toMatchObject({
      tagId: 'tag-food',
      name: 'Alimentação',
      amount: 600,
      sharePercent: 75,
      count: 2,
      budgetLimit: 500,
      budgetPercent: 120,
      overBudget: true,
    });
    expect(breakdown.overBudgetTags).toHaveLength(1);
    expect(breakdown.topTags.some((t) => t.name === 'Sem tag' && t.amount === 50)).toBe(true);
    expect(breakdown.topMerchants[0]).toEqual({ name: 'Supermercado', amount: 400, count: 1 });
    expect(breakdown.topMerchants[1]).toEqual({ name: 'Padaria', amount: 200, count: 1 });
  });
});

describe('matchBillPaymentIntent', () => {
  it('matches upcoming and overdue recurring bills and returns a non-mutating confirmation draft', () => {
    const txs: Transaction[] = [
      {
        id: 'bill-claro',
        amount: 89.9,
        type: 'expense',
        date: '2026-11-18T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Claro Internet',
      },
      {
        id: 'bill-rent',
        amount: 1800,
        type: 'expense',
        date: '2026-11-10T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Aluguel',
      },
    ];

    const matchClaro = matchBillPaymentIntent(
      'paguei a Claro agora',
      makeContext({ transactions: txs, todayYmd: '2026-12-15' }),
    );
    expect(matchClaro.matched).toBe(true);
    expect(matchClaro.bestMatch?.title).toBe('Claro Internet');
    expect(matchClaro.bestMatch?.overdue).toBe(false);
    expect(matchClaro.bestMatch?.draft).toMatchObject({
      description: 'Claro Internet',
      amount: 89.9,
      type: 'expense',
      date: '2026-12-15',
      tagId: 'tag-bills',
      sourceBillId: 'bill-claro',
    });

    // Overdue bill (Aluguel due Dec 10, today is Dec 15) + explicit amount override
    const matchRent = matchBillPaymentIntent(
      'já paguei o aluguel 1850',
      makeContext({ transactions: txs, todayYmd: '2026-12-15' }),
    );
    expect(matchRent.matched).toBe(true);
    expect(matchRent.bestMatch?.title).toBe('Aluguel');
    expect(matchRent.bestMatch?.overdue).toBe(true);
    expect(matchRent.bestMatch?.draft.amount).toBe(1850);
  });

  it('matches credit card bills accent-insensitively', () => {
    const txs: Transaction[] = [
      {
        id: 'cc-1',
        amount: 420,
        type: 'credit',
        date: '2026-12-01T12:00:00.000Z',
        tagId: '',
        cardId: 'card-itau',
        isRecurring: false,
        description: 'Mercado',
      },
    ];

    const matchCard = matchBillPaymentIntent(
      'quitei itau',
      makeContext({ transactions: txs, todayYmd: '2026-12-10' }),
    );
    expect(matchCard.matched).toBe(true);
    expect(matchCard.bestMatch?.kind).toBe('card_due');
    expect(matchCard.bestMatch?.amount).toBe(420);
    expect(matchCard.bestMatch?.draft.cardId).toBe('card-itau');
    expect(matchCard.bestMatch?.draft.type).toBe('expense');
  });

  it('applies amountOverride only to bestMatch without clobbering unrelated candidate amounts', () => {
    const txs: Transaction[] = [
      {
        id: 'bill-rent',
        amount: 1800,
        type: 'expense',
        date: '2026-11-10T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Aluguel',
      },
      {
        id: 'bill-claro',
        amount: 89.9,
        type: 'expense',
        date: '2026-11-18T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Claro Internet',
      },
      {
        id: 'cc-itau',
        amount: 420,
        type: 'credit',
        date: '2026-12-01T12:00:00.000Z',
        tagId: '',
        cardId: 'card-itau',
        isRecurring: false,
        description: 'Mercado',
      },
    ];

    const matchRent = matchBillPaymentIntent(
      'já paguei o aluguel 1850',
      makeContext({ transactions: txs, todayYmd: '2026-12-15' }),
    );
    expect(matchRent.matched).toBe(true);
    expect(matchRent.bestMatch?.title).toBe('Aluguel');
    expect(matchRent.bestMatch?.amount).toBe(1850);
    expect(matchRent.bestMatch?.draft.amount).toBe(1850);

    const claroCand = matchRent.candidates.find((c) => c.title === 'Claro Internet');
    const itauCand = matchRent.candidates.find((c) => c.title === 'Itaú');
    expect(claroCand?.amount).toBe(89.9);
    expect(claroCand?.draft.amount).toBe(89.9);
    expect(itauCand?.amount).toBe(420);
    expect(itauCand?.draft.amount).toBe(420);

    // When no bill matches, amountOverride must not clobber any candidate
    const unmatched = matchBillPaymentIntent(
      'paguei 500',
      makeContext({ transactions: txs, todayYmd: '2026-12-15' }),
    );
    expect(unmatched.matched).toBe(false);
    expect(unmatched.bestMatch).toBeNull();
    expect(unmatched.candidates.find((c) => c.title === 'Aluguel')?.amount).toBe(1800);
    expect(unmatched.candidates.find((c) => c.title === 'Claro Internet')?.amount).toBe(89.9);
    expect(unmatched.candidates.find((c) => c.title === 'Itaú')?.amount).toBe(420);
  });

  it('respects amountOverride on a matched card with zero open balance without altering other bills', () => {
    const txs: Transaction[] = [
      {
        id: 'bill-claro',
        amount: 89.9,
        type: 'expense',
        date: '2026-11-18T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Claro Internet',
      },
    ];

    const res = matchBillPaymentIntent(
      'paguei itau 500',
      makeContext({ transactions: txs, todayYmd: '2026-12-15' }),
    );
    expect(res.matched).toBe(true);
    expect(res.bestMatch?.title).toBe('Itaú');
    expect(res.bestMatch?.amount).toBe(500);
    expect(res.candidates.find((c) => c.title === 'Claro Internet')?.amount).toBe(89.9);
  });

  it('excludes already confirmed bills due today or overdue when confirmedBillKeys is supplied', () => {
    const txs: Transaction[] = [
      {
        id: 'bill-rent',
        amount: 1800,
        type: 'expense',
        date: '2026-11-10T12:00:00.000Z',
        tagId: 'tag-bills',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        description: 'Aluguel',
      },
    ];

    const res = matchBillPaymentIntent(
      'paguei o aluguel',
      makeContext({
        transactions: txs,
        todayYmd: '2026-12-15',
        confirmedBillKeys: { 'recurring:bill-rent:2026-12-10': '2026-12-12' },
      }),
    );
    expect(res.candidates.some((c) => c.dueDateKey === '2026-12-10')).toBe(false);
  });
});

describe('runLocalAssistantTurn', () => {
  it('logs compound purchases with auto-tagged drafts', () => {
    const reply = runLocalAssistantTurn(
      'gastei 32 no uber e 18 na padaria',
      makeContext(),
    );

    expect(reply.intent).toBe('add_purchase');
    expect(reply.requiresConfirmation).toBe(true);
    expect(reply.drafts).toHaveLength(2);
    expect(reply.drafts[0]).toMatchObject({
      description: 'Uber',
      amount: 32,
      type: 'daily',
      tagId: 'tag-transport',
      date: '2026-12-15',
    });
    expect(reply.drafts[1]).toMatchObject({
      description: 'Padaria',
      amount: 18,
      type: 'daily',
      tagId: 'tag-food',
      date: '2026-12-15',
    });
  });

  it('handles installments, recurring bills, bill splits, and Pix/receipt text', () => {
    const inst = runLocalAssistantTurn('tenis 300 em 3x no nubank', makeContext());
    expect(inst.intent).toBe('add_purchase');
    expect(inst.drafts[0]).toMatchObject({
      amount: 300,
      installments: 3,
      type: 'credit',
      cardId: 'card-nu',
    });

    const rec = runLocalAssistantTurn('academia 120 todo mês', makeContext());
    expect(rec.intent).toBe('add_purchase');
    expect(rec.drafts[0]).toMatchObject({
      amount: 120,
      type: 'expense',
      isRecurring: true,
      recurringFrequency: 'monthly',
    });

    const split = runLocalAssistantTurn('jantar 120 dividido por 2', makeContext());
    expect(split.intent).toBe('add_purchase');
    expect(split.drafts[0].amount).toBe(60);
    expect(split.drafts[0].splitNote).toContain('1/2');

    const pix = runLocalAssistantTurn(
      'Compra aprovada no cartão Nubank no valor de R$ 45,90 em PADARIA ESTRELA no dia 15/12/2026',
      makeContext(),
    );
    expect(pix.intent).toBe('add_purchase');
    expect(pix.drafts[0]).toMatchObject({
      amount: 45.9,
      type: 'credit',
      cardId: 'card-nu',
      tagId: 'tag-food',
      date: '2026-12-15',
    });
  });

  it('routes safe-to-spend, spending-breakdown, bill-payment, undo, and help intents', () => {
    const safeReply = runLocalAssistantTurn('quanto posso gastar hoje?', makeContext());
    expect(safeReply.intent).toBe('safe_to_spend');
    expect(safeReply.safeToSpend?.safeToSpendToday).toBe(100);

    const simReply = runLocalAssistantTurn('e se eu gastar 40 hoje?', makeContext());
    expect(simReply.intent).toBe('safe_to_spend');
    expect(simReply.simulation?.spendToday).toBe(40);
    expect(simReply.simulation?.remainingToday).toBe(60);

    const breakdownReply = runLocalAssistantTurn('onde eu tô gastando mais?', makeContext());
    expect(breakdownReply.intent).toBe('spending_breakdown');
    expect(breakdownReply.spendingBreakdown).toBeDefined();

    const ctxWithBill = makeContext({
      transactions: [
        {
          id: 'bill-claro',
          amount: 99.9,
          type: 'expense',
          date: '2026-11-20T12:00:00.000Z',
          tagId: 'tag-bills',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          description: 'Claro',
        },
      ],
    });
    const billReply = runLocalAssistantTurn('paguei a Claro agora', ctxWithBill);
    expect(billReply.intent).toBe('confirm_bill_paid');
    expect(billReply.requiresConfirmation).toBe(true);
    expect(billReply.drafts[0].amount).toBe(99.9);

    const undoReply = runLocalAssistantTurn('desfazer', makeContext());
    expect(undoReply.intent).toBe('undo');

    const helpReply = runLocalAssistantTurn('oi, tudo bem?', makeContext());
    expect(helpReply.intent).toBe('help');
  });
});

describe('buildAiChatSystemPrompt & parseAiChatStructuredResponse', () => {
  it('builds a compact prompt with user tags, cards, and snapshots without leaking raw tx lists', () => {
    const prompt = buildAiChatSystemPrompt(makeContext());
    expect(prompt).toContain('Alimentação');
    expect(prompt).toContain('Nubank');
    expect(prompt).toContain('2026-12-15');
    expect(prompt).toContain('safeToday=100.00');
  });

  it('grounds LLM safe_to_spend and spending_breakdown replies with real deterministic numbers', () => {
    const ctx = makeContext({
      dailyTarget: 120,
      transactions: [
        {
          id: 'tx-1',
          amount: 45,
          type: 'daily',
          date: '2026-12-15T12:00:00.000Z',
          tagId: 'tag-food',
          isRecurring: false,
          description: 'Almoço',
        },
      ],
    });

    const parsedSafe = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'safe_to_spend',
        message: 'Hoje você ainda tem margem.',
        simulateSpendToday: 25,
      }),
      ctx,
    );
    expect(parsedSafe.intent).toBe('safe_to_spend');
    expect(parsedSafe.safeToSpend?.safeToSpendToday).toBe(75);
    expect(parsedSafe.simulation?.remainingToday).toBe(50);

    const parsedAdd = parseAiChatStructuredResponse(
      '```json\n{"intent":"add_purchase","message":"Pronto!","drafts":[{"amount":"32,50","description":"Uber","type":"daily","date":"2026-12-15","suggestedTagName":"Transporte"}]}\n```',
      ctx,
    );
    expect(parsedAdd.intent).toBe('add_purchase');
    expect(parsedAdd.requiresConfirmation).toBe(true);
    expect(parsedAdd.drafts[0]).toMatchObject({
      amount: 32.5,
      description: 'Uber',
      tagId: 'tag-transport',
      tagName: 'Transporte',
    });

    const parsedSetting = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'change_setting',
        message: 'Atualizando sua aparência.',
        settingChanges: [
          { key: 'theme', value: 'dark' },
          { key: 'colorScheme', value: 'cobalt' },
          { key: 'privacy', value: true },
          { key: 'dailyDivisor', value: 99 },
          { key: 'tagBudget', tagName: 'Alimentação', limit: 750 },
        ],
      }),
      ctx,
    );
    expect(parsedSetting.intent).toBe('change_setting');
    expect(parsedSetting.settingChanges).toEqual([
      { key: 'theme', value: 'dark' },
      { key: 'colorScheme', value: 'cobalt' },
      { key: 'privacy', value: true },
      { key: 'tagBudget', tagId: 'tag-food', tagName: 'Alimentação', limit: 750 },
    ]);
  });

  it('handles offline PT/EN app setting commands without false positives on purchases', () => {
    const ctx = makeContext();

    const ptRes = runLocalAssistantTurn(
      'Coloca no modo escuro, ativa privacidade e muda idioma pra inglês',
      ctx,
    );
    expect(ptRes.intent).toBe('change_setting');
    expect(ptRes.settingChanges).toEqual([
      { key: 'theme', value: 'dark' },
      { key: 'language', value: 'en' },
      { key: 'privacy', value: true },
    ]);

    expect(runLocalAssistantTurn('muda a paleta pra framboesa', ctx).settingChanges).toEqual([
      { key: 'colorScheme', value: 'berry' },
    ]);
    expect(runLocalAssistantTurn('ajusta divisor diário pra 31', ctx).settingChanges).toEqual([
      { key: 'dailyDivisor', value: 31 },
    ]);
    expect(runLocalAssistantTurn('ativa modo compacto', ctx).settingChanges).toEqual([
      { key: 'compactDays', value: true },
    ]);
    expect(runLocalAssistantTurn('desativa modo compacto', ctx).settingChanges).toEqual([
      { key: 'compactDays', value: false },
    ]);
    expect(runLocalAssistantTurn('muda meu nome pra Gustavo', ctx).settingChanges).toEqual([
      { key: 'userName', value: 'Gustavo' },
    ]);

    expect(
      runLocalAssistantTurn('define limite de 600 pra Alimentação', ctx).settingChanges,
    ).toEqual([{ key: 'tagBudget', tagId: 'tag-food', tagName: 'Alimentação', limit: 600 }]);
    expect(
      runLocalAssistantTurn('set Transporte budget to 450', { ...ctx, language: 'en' })
        .settingChanges,
    ).toEqual([{ key: 'tagBudget', tagId: 'tag-transport', tagName: 'Transporte', limit: 450 }]);

    expect(runLocalAssistantTurn('mostra meus saldos', ctx).settingChanges).toEqual([
      { key: 'privacy', value: false },
    ]);

    expect(runLocalAssistantTurn('gastei 50 no mercado', ctx).intent).toBe('add_purchase');
    expect(runLocalAssistantTurn('comprei capa tema escuro 45', ctx).intent).toBe('add_purchase');

    // Natural PT/EN "tema"/"theme" phrasing paired with all 5 color palette names
    expect(runLocalAssistantTurn('muda o tema para manga', ctx).settingChanges).toEqual([
      { key: 'colorScheme', value: 'mango' },
    ]);
    expect(
      runLocalAssistantTurn('switch theme to mango', { ...ctx, language: 'en' }).settingChanges,
    ).toEqual([{ key: 'colorScheme', value: 'mango' }]);
    expect(runLocalAssistantTurn('trocar tema pro berry', ctx).settingChanges).toEqual([
      { key: 'colorScheme', value: 'berry' },
    ]);
    expect(
      runLocalAssistantTurn('set theme to berry', { ...ctx, language: 'en' }).settingChanges,
    ).toEqual([{ key: 'colorScheme', value: 'berry' }]);
    expect(runLocalAssistantTurn('coloca o tema terracota', ctx).settingChanges).toEqual([
      { key: 'colorScheme', value: 'terracotta' },
    ]);
    expect(
      runLocalAssistantTurn('change theme to terracotta', { ...ctx, language: 'en' }).settingChanges,
    ).toEqual([{ key: 'colorScheme', value: 'terracotta' }]);
    expect(runLocalAssistantTurn('muda o tema para cobalto', ctx).settingChanges).toEqual([
      { key: 'colorScheme', value: 'cobalt' },
    ]);
    expect(
      runLocalAssistantTurn('switch theme to cobalt', { ...ctx, language: 'en' }).settingChanges,
    ).toEqual([{ key: 'colorScheme', value: 'cobalt' }]);
    expect(runLocalAssistantTurn('muda o tema para matcha', ctx).settingChanges).toEqual([
      { key: 'colorScheme', value: 'matcha' },
    ]);
    expect(
      runLocalAssistantTurn('use matcha theme', { ...ctx, language: 'en' }).settingChanges,
    ).toEqual([{ key: 'colorScheme', value: 'matcha' }]);

    // Ensure dark/light theme phrasing and unrelated "tema"/"theme" messages do NOT trigger false-positive palette changes
    expect(runLocalAssistantTurn('modo escuro', ctx).settingChanges).toEqual([
      { key: 'theme', value: 'dark' },
    ]);
    expect(
      runLocalAssistantTurn('dark theme', { ...ctx, language: 'en' }).settingChanges,
    ).toEqual([{ key: 'theme', value: 'dark' }]);
    expect(runLocalAssistantTurn('tema escuro', ctx).settingChanges).toEqual([
      { key: 'theme', value: 'dark' },
    ]);
    expect(runLocalAssistantTurn('modo claro', ctx).settingChanges).toEqual([
      { key: 'theme', value: 'light' },
    ]);
    expect(runLocalAssistantTurn('tema claro', ctx).settingChanges).toEqual([
      { key: 'theme', value: 'light' },
    ]);
    expect(
      runLocalAssistantTurn('light theme', { ...ctx, language: 'en' }).settingChanges,
    ).toEqual([{ key: 'theme', value: 'light' }]);
    expect(runLocalAssistantTurn('qual o tema da reuniao?', ctx).settingChanges).toBeUndefined();
    expect(
      runLocalAssistantTurn('what is the theme of the budget?', { ...ctx, language: 'en' })
        .settingChanges,
    ).toBeUndefined();
  });

  it('guards against index-desync, bad types, 0.004, prototype keys, unknown card/tag, and hallucinated numbers', () => {
    const ctx = makeContext({
      dailyTarget: 120,
      transactions: [
        {
          id: 'tx-1',
          amount: 45,
          type: 'daily',
          date: '2026-12-15T12:00:00.000Z',
          tagId: 'tag-food',
          isRecurring: false,
          description: 'Almoço',
        },
        {
          id: 'bill-claro',
          amount: 89.9,
          type: 'expense',
          date: '2026-11-18T12:00:00.000Z',
          tagId: 'tag-bills',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          description: 'Claro',
        },
      ],
    });

    // Hallucinated safe_to_spend numeric message must be replaced with deterministic calculation
    const hallucinatedSafe = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'safe_to_spend',
        message: 'Você pode gastar R$ 9.999,00 hoje!',
        simulateSpendToday: '0.004',
      }),
      ctx,
    );
    expect(hallucinatedSafe.safeToSpend?.safeToSpendToday).toBe(75);
    expect(hallucinatedSafe.simulation).toBeUndefined();
    expect(hallucinatedSafe.message).not.toContain('9.999');
    expect(hallucinatedSafe.message).toContain('75,00');

    // Index-desync + invalid amounts + unknown card/tag + prototype keys
    const untrustedAdd = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'add_purchase',
        message: 'Lancei R$ 999,00!',
        drafts: [
          { amount: -50, description: 'Negative', isRecurring: true, recurringFrequency: 'yearly' },
          { amount: '0.004', description: 'Tiny cafe' },
          { amount: 1e15, description: 'Huge' },
          {
            amount: 'R$ 1.200,50',
            description: 'Assinatura',
            type: 'expense',
            date: '2026-12-15',
            suggestedTagName: '__proto__',
            suggestedCardName: 'constructor',
            isRecurring: true,
            recurringFrequency: 'yearly',
          },
        ],
      }),
      ctx,
    );
    expect(untrustedAdd.intent).toBe('add_purchase');
    expect(untrustedAdd.drafts).toHaveLength(1);
    expect(untrustedAdd.drafts[0]).toMatchObject({
      description: 'Assinatura',
      amount: 1200.5,
      type: 'expense',
      tagId: null,
      cardId: null,
      isRecurring: true,
      recurringFrequency: 'yearly',
    });
    expect(untrustedAdd.message).not.toContain('999');
    expect(untrustedAdd.message).toContain('1.200,50');

    // Prototype key intent falls back to help
    const protoIntent = parseAiChatStructuredResponse('{"intent":"__proto__","message":"ok"}', ctx);
    expect(protoIntent.intent).toBe('help');

    // Hallucinated confirm_bill_paid message overridden; sub-cent billAmount ignored
    const billRes = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'confirm_bill_paid',
        message: 'Paguei R$ 500,00!',
        billQuery: 'Claro',
        billAmount: '0.004',
      }),
      ctx,
    );
    expect(billRes.intent).toBe('confirm_bill_paid');
    expect(billRes.drafts[0].amount).toBe(89.9);
    expect(billRes.message).not.toContain('500');
    expect(billRes.message).toContain('89,90');
  });
});

describe('adversarial edge cases & invariants', () => {
  it('handles 0.004, R$ 0,00, R$ 1.200,50, Oxford comma, NFD accents, and empty/whitespace input', () => {
    expect(splitCompoundPurchaseText('')).toEqual([]);
    expect(splitCompoundPurchaseText('   ')).toEqual([]);
    expect(splitCompoundPurchaseText('uber 32 e cafe 0.004')).toEqual(['uber 32 e cafe 0.004']);
    expect(splitCompoundPurchaseText('gastei R$ 0,00 no nada e R$ 18,00 na padaria')).toEqual([
      'gastei R$ 0,00 no nada e R$ 18,00 na padaria',
    ]);
    expect(splitCompoundPurchaseText('gastei 32 no uber, e 18 na padaria')).toEqual([
      'gastei 32 no uber',
      '18 na padaria',
    ]);
    expect(
      splitCompoundPurchaseText('gastei R$ 1.200,50 no mercado e R$ 18,90 na padaria'),
    ).toEqual(['gastei R$ 1.200,50 no mercado', 'R$ 18,90 na padaria']);

    // Standalone "cafe 0.004" must never fabricate R$ 4,00
    const tinyReply = runLocalAssistantTurn('cafe 0.004', makeContext());
    expect(tinyReply.intent).toBe('help');
    expect(tinyReply.drafts).toEqual([]);

    // NFD decomposed Portuguese accents
    const nfdText = 'gastei 25 no café'.normalize('NFD');
    const nfdReply = runLocalAssistantTurn(nfdText, makeContext());
    expect(nfdReply.intent).toBe('add_purchase');
    expect(nfdReply.drafts[0]).toMatchObject({ amount: 25, tagId: 'tag-food' });

    // Brazilian thousands in what-if simulation
    const simReply = runLocalAssistantTurn('e se eu gastar R$ 1.200,50 hoje?', makeContext({ dailyTarget: 2000 }));
    expect(simReply.intent).toBe('safe_to_spend');
    expect(simReply.simulation?.spendToday).toBe(1200.5);
    expect(simReply.simulation?.remainingToday).toBe(799.5);
  });

  it('handles leap year 2024-02-29, NaN/Infinity/-0/huge inputs, soft-deleted budgets, credit cycle shift, and caller non-mutation', () => {
    const txs: Transaction[] = [
      {
        id: 'inc-feb',
        amount: 3000,
        type: 'income',
        date: '2024-02-01T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Salário',
      },
      {
        id: 'bad-neg',
        amount: -500,
        type: 'daily',
        date: '2024-02-10T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Negative',
      },
      {
        id: 'bad-nan',
        amount: Number.NaN,
        type: 'daily',
        date: '2024-02-29T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'NaN',
      },
      {
        id: 'bad-inf',
        amount: Number.POSITIVE_INFINITY,
        type: 'income',
        date: '2024-02-29T12:00:00.000Z',
        tagId: '',
        isRecurring: false,
        description: 'Inf',
      },
      {
        id: 'cc-shift',
        amount: 100,
        type: 'credit',
        date: '2024-02-29T12:00:00.000Z',
        tagId: '',
        cardId: 'card-nu', // closingDay 10, dueDay 17 -> shifts to Mar 2024
        isRecurring: false,
        description: 'Shifted card charge',
      },
    ];
    const txSnapshot = JSON.stringify(txs);

    const leapSummary = computeSafeToSpendToday(
      makeContext({
        transactions: txs,
        dailyTarget: undefined,
        budgetCategories: [
          { id: 'bc-del', name: 'Deleted', monthlyAmount: 9000, deletedAt: '2024-01-01T00:00:00.000Z' },
        ],
        todayYmd: '2024-02-29',
      }),
    );
    expect(leapSummary.todayYmd).toBe('2024-02-29');
    expect(leapSummary.daysRemainingInMonth).toBe(1);
    expect(leapSummary.daysRemainingAfterToday).toBe(0);
    expect(leapSummary.projectedMonthEndBalance).toBe(3000);
    expect(leapSummary.spentToday).toBe(100);
    // Must not inflate pool by adding shifted cc-shift charge back on top of 3000
    expect(leapSummary.dailyTarget).toBe(3000);
    expect(leapSummary.safeToSpendToday).toBe(2900);
    expect(JSON.stringify(txs)).toBe(txSnapshot);

    const weirdSim = simulateTomorrowAfterSpend(Number.NaN, {
      dailyTarget: 100,
      spentToday: -0,
      safeToSpendToday: 100,
      daysRemainingInMonth: Number.POSITIVE_INFINITY,
      daysRemainingAfterToday: Number.POSITIVE_INFINITY,
      projectedMonthEndBalance: Number.NaN,
    });
    expect(Number.isFinite(weirdSim.spendToday)).toBe(true);
    expect(Object.is(weirdSim.spendToday, -0)).toBe(false);
    expect(Number.isFinite(weirdSim.remainingToday)).toBe(true);
    expect(Number.isFinite(weirdSim.tomorrowAllowance)).toBe(true);
    expect(simulateTomorrowAfterSpend(1e16, leapSummary).spendToday).toBe(0);
  });

  it('handles year boundary 2026-01 vs 2025-12, zero previous month, prototype tag IDs, and no-bill safety', () => {
    const txs: Transaction[] = [
      {
        id: 'dec-prev',
        amount: 200,
        type: 'daily',
        date: '2025-12-20T12:00:00.000Z',
        tagId: 'tag-food',
        isRecurring: false,
        description: 'Jantar Dez',
      },
      {
        id: 'jan-curr',
        amount: 300,
        type: 'daily',
        date: '2026-01-05T12:00:00.000Z',
        tagId: '__proto__',
        isRecurring: false,
        description: 'constructor',
      },
    ];

    const yearBoundary = computeSpendingBreakdown(
      makeContext({
        transactions: txs,
        tagBudgetsByTagId: { __proto__: 100 } as Record<string, number>,
      }),
      '2026-01',
    );
    expect(yearBoundary.previousMonthSpent).toBe(200);
    expect(yearBoundary.totalSpent).toBe(300);
    expect(yearBoundary.deltaPercent).toBe(50);

    const zeroPrev = computeSpendingBreakdown(
      makeContext({
        transactions: [txs[1]],
      }),
      '2026-01',
    );
    expect(zeroPrev.previousMonthSpent).toBe(0);
    expect(zeroPrev.deltaPercent).toBeNull();

    // No bills & soft-deleted tag/keyword hygiene in matchBillPaymentIntent
    const noBills = matchBillPaymentIntent(
      'paguei claro',
      makeContext({ transactions: [], creditCards: [] }),
    );
    expect(noBills.matched).toBe(false);
    expect(noBills.bestMatch).toBeNull();
    expect(noBills.candidates).toEqual([]);

    const withDeletedTag = matchBillPaymentIntent(
      'paguei a Claro 0.004',
      makeContext({
        tags: [
          {
            ...TAGS[2],
            deletedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        transactions: [
          {
            id: 'bill-claro',
            amount: 89.9,
            type: 'expense',
            date: '2026-11-18T12:00:00.000Z',
            tagId: 'tag-bills',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: true,
            description: 'Claro',
          },
        ],
      }),
    );
    expect(withDeletedTag.matched).toBe(true);
    expect(withDeletedTag.bestMatch?.draft.amount).toBe(89.9);
    expect(withDeletedTag.bestMatch?.draft.tagId).toBeNull();
  });
});

describe('owner-only bank_snapshot integration', () => {
  const OWNER_BANK_UUID = '11111111-2222-4333-8444-555555555555';
  const bankContext = buildBankSnapshotSummary(
    parseAccountsSnapshotForAi(
      JSON.stringify({
        version: 1,
        syncedAt: '2026-12-20T12:00:00.000Z',
        duplicateItemIds: [],
        accounts: [
          {
            id: 'acc-1',
            itemId: OWNER_BANK_UUID,
            inferredBankName: 'Nubank',
            type: 'BANK',
            number: '99887766',
            name: 'Conta Corrente',
            balance: 4500,
            currencyCode: 'BRL',
          },
          {
            id: 'card-1',
            itemId: OWNER_BANK_UUID,
            inferredBankName: 'Nubank',
            type: 'CREDIT',
            number: '44332211',
            name: 'Cartão',
            balance: 700,
            currencyCode: 'BRL',
            creditData: {
              availableCreditLimit: 9300,
              creditLimit: 10000,
            },
          },
        ],
        totalBankBalance: 4500,
        totalCreditBalance: 700,
        totalCreditLimit: 10000,
        totalAvailableCreditLimit: 9300,
      }),
    ),
    parsePortfolioSnapshotForAi(
      JSON.stringify({
        version: 1,
        syncedAt: '2026-12-20T12:15:00.000Z',
        investments: [
          {
            id: 'inv-1',
            itemId: OWNER_BANK_UUID,
            institutionName: 'BTG',
            name: 'CDB',
            type: 'FIXED_INCOME',
            balance: 15000,
          },
        ],
        loans: [
          {
            id: 'loan-1',
            itemId: OWNER_BANK_UUID,
            institutionName: 'Itaú',
            contractName: 'CDC',
            outstandingBalance: 2500,
            paidInstallments: 5,
            totalInstallments: 12,
          },
        ],
        duplicateInvestmentsSkipped: 0,
        duplicateLoansSkipped: 0,
        totalInvestedBalance: 15000,
        totalLoanOutstanding: 2500,
        netWorthDelta: 12500,
        syncedItemCount: 1,
        failedItemIds: [],
      }),
    ),
    3000,
  );

  it('routes all 5 PT-BR and EN bank queries to bank_snapshot for owners before safe_to_spend/spending_breakdown', () => {
    const ownerCtx = makeContext({ bankContext, language: 'pt' });

    const qBanks = runLocalAssistantTurn('Qual meu saldo real nos bancos?', ownerCtx);
    expect(qBanks.intent).toBe('bank_snapshot');
    expect(qBanks.bankSnapshotFocus).toBe('banks');
    expect(qBanks.bankSnapshot?.totalBankBalance).toBe(4500);

    const qInv = runLocalAssistantTurn('Quanto tenho investido?', ownerCtx);
    expect(qInv.intent).toBe('bank_snapshot');
    expect(qInv.bankSnapshotFocus).toBe('investments');
    expect(qInv.message).toContain('15.000,00');

    const qCards = runLocalAssistantTurn('Qual limite livre dos meus cartões?', ownerCtx);
    expect(qCards.intent).toBe('bank_snapshot');
    expect(qCards.bankSnapshotFocus).toBe('cards');
    expect(qCards.message).toContain('9.300,00');

    const qLoans = runLocalAssistantTurn('Como tá meu empréstimo?', ownerCtx);
    expect(qLoans.intent).toBe('bank_snapshot');
    expect(qLoans.bankSnapshotFocus).toBe('loans');
    expect(qLoans.message).toContain('2.500,00');

    const qOut = runLocalAssistantTurn('Quanto dinheiro tenho fora do Prumo?', ownerCtx);
    expect(qOut.intent).toBe('bank_snapshot');
    expect(qOut.bankSnapshotFocus).toBe('outside_prumo');
    expect(qOut.bankSnapshot?.outsidePrumoDelta).toBe(13300);

    const enCtx = makeContext({ bankContext, language: 'en' });
    expect(runLocalAssistantTurn('What is my real bank balance?', enCtx).bankSnapshotFocus).toBe('banks');
    expect(runLocalAssistantTurn('How much do I have invested?', enCtx).bankSnapshotFocus).toBe('investments');
    expect(runLocalAssistantTurn('What is my available credit limit?', enCtx).bankSnapshotFocus).toBe('cards');
    expect(runLocalAssistantTurn('How is my loan?', enCtx).bankSnapshotFocus).toBe('loans');
    expect(runLocalAssistantTurn('How much money do I have outside Prumo?', enCtx).bankSnapshotFocus).toBe('outside_prumo');
  });

  it('gives non-owners zero bank routing, zero prompt footprint, and rejects bank_snapshot from LLM', () => {
    const nonOwnerCtx = makeContext({ bankContext: null });

    expect(runLocalAssistantTurn('Qual meu saldo real nos bancos?', nonOwnerCtx).intent).toBe('help');
    expect(runLocalAssistantTurn('Quanto tenho investido?', nonOwnerCtx).intent).not.toBe('bank_snapshot');

    const nonOwnerPrompt = buildAiChatSystemPrompt(nonOwnerCtx);
    expect(nonOwnerPrompt).not.toContain('bank_snapshot');
    expect(nonOwnerPrompt).not.toContain('Open Finance');
    expect(nonOwnerPrompt).not.toContain('banksTotal=');

    const rejectedLlm = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'bank_snapshot',
        bankSnapshotFocus: 'banks',
        message: 'Você tem R$ 999.999,00 no banco!',
      }),
      nonOwnerCtx,
    );
    expect(rejectedLlm.intent).toBe('help');
    expect(rejectedLlm.bankSnapshot).toBeUndefined();
    expect(rejectedLlm.message).not.toContain('999.999');
  });

  it('enriches owner prompt without PII and always overrides LLM bank_snapshot text deterministically', () => {
    const ownerCtx = makeContext({ bankContext, language: 'pt' });
    const ownerPrompt = buildAiChatSystemPrompt(ownerCtx);
    expect(ownerPrompt).toContain('bank_snapshot');
    expect(ownerPrompt).toContain('Snapshot Open Finance (local, PII-free)');
    expect(ownerPrompt).toContain('banksTotal=4500.00');
    expect(ownerPrompt).not.toContain(OWNER_BANK_UUID);
    expect(ownerPrompt).not.toContain('99887766');
    expect(ownerPrompt).not.toContain('44332211');

    const hallucinated = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'bank_snapshot',
        bankSnapshotFocus: 'banks',
        message: 'Seu saldo no banco é R$ 1,00 e está tudo ótimo!',
      }),
      ownerCtx,
    );
    expect(hallucinated.intent).toBe('bank_snapshot');
    expect(hallucinated.bankSnapshot?.totalBankBalance).toBe(4500);
    expect(hallucinated.message).toContain('4.500,00');
    expect(hallucinated.message).not.toContain('R$ 1,00');

    // Even a numberless LLM message is replaced deterministically
    const vague = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'bank_snapshot',
        bankSnapshotFocus: 'investments',
        message: 'Você tem ótimos investimentos!',
      }),
      ownerCtx,
    );
    expect(vague.intent).toBe('bank_snapshot');
    expect(vague.message).toContain('15.000,00');
    expect(vague.message).not.toContain('ótimos investimentos');

    // Invalid/prototype bankSnapshotFocus falls back safely to overview
    const protoFocus = parseAiChatStructuredResponse(
      JSON.stringify({
        intent: 'bank_snapshot',
        bankSnapshotFocus: '__proto__',
        message: 'Resumo genérico',
      }),
      ownerCtx,
    );
    expect(protoFocus.intent).toBe('bank_snapshot');
    expect(protoFocus.bankSnapshotFocus).toBe('overview');

    // Real purchase, bill, safe-to-spend, and setting prompts must not be hijacked
    expect(runLocalAssistantTurn('gastei 50 no cartão', ownerCtx).intent).toBe('add_purchase');
    expect(runLocalAssistantTurn('quanto posso gastar hoje?', ownerCtx).intent).toBe('safe_to_spend');
    expect(runLocalAssistantTurn('paguei a Claro', ownerCtx).intent).toBe('confirm_bill_paid');
    expect(runLocalAssistantTurn('muda o tema para escuro', ownerCtx).intent).toBe('change_setting');

    // Full owner system prompt stays well under prumo-ai-chat's 12,000 char cap
    expect(ownerPrompt.length).toBeLessThan(12000);
  });

  it('keeps buildAiChatSystemPrompt safely under 12000 chars with large tags/cards and a full 5-bank snapshot', () => {
    const largeTags: Tag[] = Array.from({ length: 50 }, (_, i) => ({
      id: `tag-${i}`,
      name: `Categoria Mensal Detalhada ${i + 1}`,
      color: '#A7F3D0',
      calcSaldos: true,
      calcPerformance: true,
      calcEconomizado: true,
      calcCustoVida: true,
      calcDiarioMedio: true,
    }));
    const largeCards: CreditCard[] = Array.from({ length: 12 }, (_, i) => ({
      id: `card-${i}`,
      name: `Cartão Banco Principal ${i + 1}`,
      closingDay: 10,
      dueDay: 17,
      color: '#8A05BE',
    }));
    const largeTxs: Transaction[] = Array.from({ length: 12 }, (_, i) => ({
      id: `bill-${i}`,
      amount: 150 + i * 25,
      type: 'expense',
      date: '2026-12-20T12:00:00.000Z',
      tagId: largeTags[i].id,
      isRecurring: true,
      recurringFrequency: 'monthly',
      recurringIndefinite: true,
      description: `Assinatura ou Conta Fixa Mensal ${i + 1}`,
    }));

    const fiveBankSummary = buildBankSnapshotSummary(
      parseAccountsSnapshotForAi(
        JSON.stringify({
          version: 1,
          syncedAt: '2026-12-20T12:00:00.000Z',
          duplicateItemIds: [OWNER_BANK_UUID],
          accounts: [
            ...Array.from({ length: 5 }, (_, i) => ({
              id: `b-${i}`,
              itemId: `live-item-${i}`,
              inferredBankName: `Instituição Bancária ${i + 1} Brasil S.A.`,
              type: 'BANK',
              name: `Conta Corrente Principal ${i + 1}`,
              balance: 12500.5 * (i + 1),
            })),
            ...Array.from({ length: 5 }, (_, i) => ({
              id: `c-${i}`,
              itemId: `live-item-${i}`,
              inferredBankName: `Cartão Platinum Infinite ${i + 1} Banco`,
              type: 'CREDIT',
              name: `Cartão ${i + 1}`,
              balance: 2300.75 * (i + 1),
              creditData: {
                availableCreditLimit: 18500.25,
                creditLimit: 25000,
              },
            })),
          ],
          totalBankBalance: 0,
          totalCreditBalance: 0,
          totalCreditLimit: 0,
          totalAvailableCreditLimit: 0,
        }),
      ),
      parsePortfolioSnapshotForAi(
        JSON.stringify({
          version: 1,
          syncedAt: '2026-12-20T12:15:00.000Z',
          investments: Array.from({ length: 5 }, (_, i) => ({
            id: `inv-${i}`,
            itemId: `live-item-${i}`,
            institutionName: `Corretora de Investimentos ${i + 1} Brasil`,
            name: `CDB Pós-Fixado Liquidez ${i + 1}`,
            type: 'FIXED_INCOME',
            balance: 42000.33 * (i + 1),
          })),
          loans: Array.from({ length: 4 }, (_, i) => ({
            id: `loan-${i}`,
            itemId: `live-item-${i}`,
            institutionName: `Banco Financiamento ${i + 1} Nacional`,
            contractName: `Financiamento Imobiliário Residencial ${i + 1}`,
            outstandingBalance: 120000.45 + i * 5000,
            paidInstallments: 24 + i,
            totalInstallments: 360,
          })),
          duplicateInvestmentsSkipped: 3,
          duplicateLoansSkipped: 1,
          totalInvestedBalance: 0,
          totalLoanOutstanding: 0,
          netWorthDelta: 0,
          syncedItemCount: 5,
          failedItemIds: [],
        }),
      ),
      15000,
    );

    expect(fiveBankSummary.duplicateItemsExcluded).toBe(1);
    expect(fiveBankSummary.duplicateEntriesExcluded).toBe(4);

    const prompt = buildAiChatSystemPrompt(
      makeContext({
        tags: largeTags,
        creditCards: largeCards,
        transactions: largeTxs,
        bankContext: fiveBankSummary,
        language: 'pt',
      }),
    );

    expect(prompt.length).toBeLessThan(12000);
    expect(prompt).toContain('Snapshot Open Finance (local, PII-free)');
    expect(prompt).not.toContain(OWNER_BANK_UUID);
  });
});
