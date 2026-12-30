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
  });
});
