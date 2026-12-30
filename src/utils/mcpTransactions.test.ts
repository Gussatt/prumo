import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import type { KeywordEntry } from './autoTag';
import {
  buildBatchTransactionPlan,
  buildInstallmentTransactionInputs,
  buildRecurringTransactionInput,
  buildSingleTransactionInput,
  buildSplitTransactionInputs,
  buildTransactionUpdatePatch,
  type McpTransactionContext,
} from './mcpTransactions';

function makeTag(overrides: Partial<Tag> = {}): Tag {
  return {
    id: 'tag-food',
    name: 'Alimentação',
    color: '#ff6600',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
    deletedAt: null,
    ...overrides,
  };
}

function makeCard(overrides: Partial<CreditCard> = {}): CreditCard {
  return {
    id: 'card-nubank',
    name: 'Cartão Nubank',
    closingDay: 10,
    dueDay: 17,
    color: '#820ad1',
    deletedAt: null,
    ...overrides,
  };
}

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-existing-1',
    amount: 42.5,
    type: 'daily',
    date: '2026-05-10T12:00:00.000Z',
    tagId: 'tag-food',
    isRecurring: false,
    description: 'Almoço Executivo',
    cardId: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeContext(overrides: Partial<McpTransactionContext> = {}): McpTransactionContext {
  let seq = 0;
  return {
    tags: [
      makeTag({ id: 'tag-food', name: 'Alimentação' }),
      makeTag({ id: 'tag-transport', name: 'Transporte' }),
      makeTag({ id: 'tag-deleted', name: 'Alimentacao', deletedAt: '2026-01-01T00:00:00.000Z' }),
      makeTag({ id: 'tag-deleted-kw', name: 'Lazer Antigo', deletedAt: '2026-01-01T00:00:00.000Z' }),
    ],
    tagKeywords: [
      { tagId: 'tag-deleted-kw', keyword: 'uber' } as KeywordEntry,
      { tagId: 'tag-transport', keyword: 'uber' },
      { tagId: 'tag-food', keyword: 'padaria' },
    ],
    creditCards: [
      makeCard({ id: 'card-nubank', name: 'Cartão Nubank', closingDay: 10, dueDay: 17 }),
      makeCard({ id: 'card-inter', name: 'Inter Black', closingDay: 25, dueDay: 5 }),
      makeCard({
        id: 'card-deleted',
        name: 'Cartão Cancelado',
        closingDay: 1,
        dueDay: 10,
        deletedAt: '2026-02-01T00:00:00.000Z',
      }),
    ],
    existingTransactions: [],
    todayYmd: '2026-05-15',
    nowIso: '2026-05-15T15:30:00.000Z',
    language: 'pt',
    idGenerator: () => `gen-${++seq}`,
    ...overrides,
  };
}

describe('mcpTransactions', () => {
  describe('buildSingleTransactionInput', () => {
    it('builds a normalized single transaction with defaulted date and exact tag/card resolution by ID', () => {
      const ctx = makeContext();
      const res = buildSingleTransactionInput(
        {
          amount: 129.9,
          type: 'credit',
          description: '  Compra Mercado  ',
          tagId: '  tag-food  ',
          cardId: '  card-nubank  ',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.warnings).toEqual([]);
      expect(res.value).toEqual({
        id: 'gen-1',
        amount: 129.9,
        type: 'credit',
        date: '2026-05-15',
        dateIso: '2026-05-15T12:00:00.000Z',
        description: 'Compra Mercado',
        tagId: 'tag-food',
        tagName: 'Alimentação',
        cardId: 'card-nubank',
        cardName: 'Cartão Nubank',
        isRecurring: false,
        installmentGroupId: null,
        installmentIndex: null,
        installmentTotal: null,
      });
    });

    it('resolves accented tag and card names case/accent-insensitively and ignores deleted rows', () => {
      const ctx = makeContext();
      const res = buildSingleTransactionInput(
        {
          amount: 55,
          type: 'credit',
          date: '2026-05-14',
          description: 'Restaurante',
          tagName: 'alimentacao',
          cardName: 'cartao nubank',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.tagId).toBe('tag-food');
      expect(res.value.tagName).toBe('Alimentação');
      expect(res.value.cardId).toBe('card-nubank');
      expect(res.value.cardName).toBe('Cartão Nubank');
    });

    it('uses auto-tag keyword matching when tag omitted and ignores keywords pointing to deleted tags', () => {
      const ctx = makeContext();
      const res = buildSingleTransactionInput(
        {
          amount: 24.5,
          type: 'daily',
          description: 'Uber para o centro',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.tagId).toBe('tag-transport');
      expect(res.value.tagName).toBe('Transporte');
    });

    it('respects autoTag: false and coerces blank tagId to null', () => {
      const ctx = makeContext();
      const res = buildSingleTransactionInput(
        {
          amount: 15,
          type: 'daily',
          description: 'Padaria do João',
          tagId: '   ',
          autoTag: false,
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.tagId).toBeNull();
      expect(res.value.tagName).toBeNull();
    });

    it('strips cardId/cardName on non-credit transaction types with a warning', () => {
      const ctx = makeContext();
      const res = buildSingleTransactionInput(
        {
          amount: 80,
          type: 'expense',
          description: 'Conta de luz',
          cardId: 'card-nubank',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.cardId).toBeNull();
      expect(res.value.cardName).toBeNull();
      expect(res.warnings.length).toBe(1);
    });

    it('ignores deleted tagId / deleted cardName and emits warnings', () => {
      const ctx = makeContext();
      const res = buildSingleTransactionInput(
        {
          amount: 90,
          type: 'credit',
          description: 'Compra',
          tagId: 'tag-deleted',
          cardName: 'Cartão Cancelado',
          autoTag: false,
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.tagId).toBeNull();
      expect(res.value.cardId).toBeNull();
      expect(res.warnings).toHaveLength(2);
    });

    it('rejects invalid amounts: NaN, Infinity, -0, 0, negative, > max, 1e16', () => {
      const ctx = makeContext();
      const badAmounts = [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        -0,
        0,
        -10,
        0.001,
        10_000_000_000,
        1e16,
      ];

      for (const amount of badAmounts) {
        const res = buildSingleTransactionInput(
          { amount, type: 'daily', description: 'Teste' },
          ctx,
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe('invalid_amount');
        }
      }

      const maxOk = buildSingleTransactionInput(
        { amount: 9_999_999_999.99, type: 'income', description: 'Max' },
        ctx,
      );
      expect(maxOk.ok).toBe(true);
    });

    it('rejects invalid calendar dates strictly and allows leap-year Feb 29', () => {
      const ctx = makeContext();
      const badDates = ['2026-02-30', '2026-02-29', '2026-13-01', '2026-5-1', 'not-a-date', '2026-05-10T12:00:00Z'];
      for (const date of badDates) {
        const res = buildSingleTransactionInput(
          { amount: 10, type: 'daily', description: 'Teste', date },
          ctx,
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.code).toBe('invalid_date');
        }
      }

      const leapRes = buildSingleTransactionInput(
        { amount: 10, type: 'daily', description: 'Leap', date: '2024-02-29' },
        ctx,
      );
      expect(leapRes.ok).toBe(true);
      if (leapRes.ok) {
        expect(leapRes.value.date).toBe('2024-02-29');
        expect(leapRes.value.dateIso).toBe('2024-02-29T12:00:00.000Z');
      }
    });

    it('rejects invalid types, empty/too-long descriptions, and prototype keys', () => {
      const ctx = makeContext();

      const badType = buildSingleTransactionInput(
        { amount: 10, type: 'transfer' as Transaction['type'], description: 'Pix' },
        ctx,
      );
      expect(badType).toMatchObject({ ok: false, code: 'invalid_type' });

      const emptyDesc = buildSingleTransactionInput(
        { amount: 10, type: 'daily', description: '   ' },
        ctx,
      );
      expect(emptyDesc).toMatchObject({ ok: false, code: 'invalid_params' });

      const longDesc = buildSingleTransactionInput(
        { amount: 10, type: 'daily', description: 'a'.repeat(201) },
        ctx,
      );
      expect(longDesc).toMatchObject({ ok: false, code: 'invalid_params' });

      for (const key of ['__proto__', 'constructor', 'prototype']) {
        const protoTag = buildSingleTransactionInput(
          { amount: 10, type: 'daily', description: 'Test', tagId: key },
          ctx,
        );
        expect(protoTag).toMatchObject({ ok: false, code: 'invalid_params' });

        const protoCard = buildSingleTransactionInput(
          { amount: 10, type: 'credit', description: 'Test', cardName: key },
          ctx,
        );
        expect(protoCard).toMatchObject({ ok: false, code: 'invalid_params' });

        const parsedObj = JSON.parse(`{"amount":10,"type":"daily","description":"Test","${key}":"x"}`);
        const protoProp = buildSingleTransactionInput(parsedObj, ctx);
        expect(protoProp).toMatchObject({ ok: false, code: 'invalid_params' });
      }
    });
  });

  describe('buildRecurringTransactionInput', () => {
    it('defaults to indefinite when count is omitted and computes 3 nextDates for month-end', () => {
      const ctx = makeContext();
      const res = buildRecurringTransactionInput(
        {
          amount: 1200,
          type: 'expense',
          date: '2026-01-31',
          description: 'Aluguel',
          frequency: 'monthly',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.draft.isRecurring).toBe(true);
      expect(res.value.draft.recurringFrequency).toBe('monthly');
      expect(res.value.draft.recurringIndefinite).toBe(true);
      expect(res.value.draft.recurringCount).toBeUndefined();
      expect(res.value.nextDates).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
    });

    it('handles leap-year yearly nextDates clamping cleanly', () => {
      const ctx = makeContext();
      const res = buildRecurringTransactionInput(
        {
          amount: 500,
          type: 'expense',
          date: '2024-02-29',
          description: 'Seguro Anual',
          frequency: 'yearly',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.nextDates).toEqual(['2024-02-29', '2025-02-28', '2026-02-28']);
    });

    it('supports finite recurring counts 2..360 and limits nextDates to count when count=2', () => {
      const ctx = makeContext();
      const res = buildRecurringTransactionInput(
        {
          amount: 49.9,
          type: 'credit',
          date: '2026-05-01',
          description: 'Academia',
          frequency: 'weekly',
          indefinite: false,
          count: 2,
          cardName: 'Cartão Nubank',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.draft.recurringIndefinite).toBe(false);
      expect(res.value.draft.recurringCount).toBe(2);
      expect(res.value.draft.cardId).toBe('card-nubank');
      expect(res.value.nextDates).toEqual(['2026-05-01', '2026-05-08']);
    });

    it('rejects invalid recurring counts (1, 361, 2.5) and missing count when indefinite=false', () => {
      const ctx = makeContext();

      expect(
        buildRecurringTransactionInput(
          {
            amount: 10,
            type: 'expense',
            description: 'Sub',
            frequency: 'monthly',
            indefinite: false,
            count: 1,
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildRecurringTransactionInput(
          {
            amount: 10,
            type: 'expense',
            description: 'Sub',
            frequency: 'monthly',
            indefinite: false,
            count: 361,
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildRecurringTransactionInput(
          {
            amount: 10,
            type: 'expense',
            description: 'Sub',
            frequency: 'monthly',
            indefinite: false,
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });
    });
  });

  describe('buildInstallmentTransactionInputs', () => {
    it('splits total mode with remainder cents on first installment, attaches cardId, and computes cycle dueDates', () => {
      const ctx = makeContext();
      // Nubank closingDay=10, dueDay=17 (dueDay > closingDay => same month if <=10, next month if >10)
      const res = buildInstallmentTransactionInputs(
        {
          amount: 100,
          type: 'credit',
          date: '2026-01-31',
          description: 'Notebook',
          cardName: 'Cartão Nubank',
          tagName: 'Transporte',
          count: 3,
          mode: 'total',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.mode).toBe('total');
      expect(res.value.count).toBe(3);
      expect(res.value.totalAmount).toBe(100);
      expect(res.value.perInstallment).toBe(33.33);
      expect(res.value.remainderCents).toBe(1);
      expect(res.value.drafts).toHaveLength(3);

      expect(res.value.drafts.map((d) => d.amount)).toEqual([33.34, 33.33, 33.33]);
      expect(res.value.drafts.map((d) => d.date)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
      expect(res.value.drafts.map((d) => d.description)).toEqual([
        'Notebook (1/3)',
        'Notebook (2/3)',
        'Notebook (3/3)',
      ]);
      expect(res.value.drafts.every((d) => d.cardId === 'card-nubank')).toBe(true);
      expect(res.value.drafts.every((d) => d.tagId === 'tag-transport')).toBe(true);
      expect(res.value.drafts.every((d) => d.installmentGroupId === res.value.groupId)).toBe(true);

      // 2026-01-31 (>10) -> 2026-02-17; 2026-02-28 (>10) -> 2026-03-17; 2026-03-31 (>10) -> 2026-04-17
      expect(res.value.dueDates).toEqual(['2026-02-17', '2026-03-17', '2026-04-17']);
    });

    it('supports per_installment mode and keeps purchase date as dueDate for non-credit types', () => {
      const ctx = makeContext();
      const res = buildInstallmentTransactionInputs(
        {
          amount: 150,
          type: 'expense',
          date: '2026-05-05',
          description: 'Curso',
          count: 4,
          mode: 'per_installment',
          cardId: 'card-nubank',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.totalAmount).toBe(600);
      expect(res.value.perInstallment).toBe(150);
      expect(res.value.remainderCents).toBe(0);
      expect(res.value.drafts.every((d) => d.cardId === null)).toBe(true);
      expect(res.value.dueDates).toEqual([
        '2026-05-05',
        '2026-06-05',
        '2026-07-05',
        '2026-08-05',
      ]);
      expect(res.warnings.length).toBe(1);
    });

    it('rejects installment counts outside 2..48', () => {
      const ctx = makeContext();
      expect(
        buildInstallmentTransactionInputs(
          { amount: 100, type: 'credit', description: 'Item', count: 1 },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildInstallmentTransactionInputs(
          { amount: 100, type: 'credit', description: 'Item', count: 49 },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });
    });
  });

  describe('buildSplitTransactionInputs', () => {
    it('builds equal split storing userShare and split note in Portuguese', () => {
      const ctx = makeContext({ language: 'pt' });
      const res = buildSplitTransactionInputs(
        {
          amount: 100,
          type: 'daily',
          description: 'Jantar',
          mode: 'equal',
          peopleCount: 3,
          counterparties: ['Ana', 'Beto'],
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.groupId).toBeNull();
      expect(res.value.split.userShare).toBe(33.34);
      expect(res.value.splitNote).toBe('[div. 1/3 de R$ 100,00]');
      expect(res.value.drafts).toHaveLength(1);
      expect(res.value.drafts[0].amount).toBe(33.34);
      expect(res.value.drafts[0].description).toBe('Jantar (Ana, Beto) [div. 1/3 de R$ 100,00]');
    });

    it('builds custom_amount and custom_percent splits', () => {
      const ctx = makeContext({ language: 'en' });

      const customAmt = buildSplitTransactionInputs(
        {
          amount: 200,
          type: 'expense',
          description: 'Internet',
          mode: 'custom_amount',
          userAmount: 75,
        },
        ctx,
      );
      expect(customAmt.ok).toBe(true);
      if (customAmt.ok) {
        expect(customAmt.value.split.userShare).toBe(75);
        expect(customAmt.value.drafts[0].amount).toBe(75);
        expect(customAmt.value.splitNote).toBe('[split R$ 200.00]');
      }

      const customPct = buildSplitTransactionInputs(
        {
          amount: 250,
          type: 'credit',
          description: 'Hotel',
          mode: 'custom_percent',
          userPercent: '40%',
          cardName: 'Inter Black',
        },
        ctx,
      );
      expect(customPct.ok).toBe(true);
      if (customPct.ok) {
        expect(customPct.value.split.userShare).toBe(100);
        expect(customPct.value.drafts[0].amount).toBe(100);
        expect(customPct.value.drafts[0].cardId).toBe('card-inter');
        expect(customPct.value.splitNote).toBe('[split 40% of R$ 250.00]');
      }
    });

    it('combines bill split with installments delegating userShare', () => {
      const ctx = makeContext({ language: 'pt' });
      const res = buildSplitTransactionInputs(
        {
          amount: 600,
          type: 'credit',
          date: '2026-05-08',
          description: 'Passagem Aérea',
          cardId: 'card-nubank',
          mode: 'equal',
          peopleCount: 2,
          installments: 3,
          installmentMode: 'total',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.groupId).toBeTruthy();
      expect(res.value.split.userShare).toBe(300);
      expect(res.value.drafts).toHaveLength(3);
      expect(res.value.drafts.map((d) => d.amount)).toEqual([100, 100, 100]);
      expect(res.value.drafts[0].description).toBe(
        'Passagem Aérea [div. 1/2 de R$ 600,00] (1/3)',
      );
      expect(res.value.drafts.every((d) => d.cardId === 'card-nubank')).toBe(true);
    });

    it('rejects invalid split parameters (peopleCount=51, userAmount > total, percent > 100)', () => {
      const ctx = makeContext();

      expect(
        buildSplitTransactionInputs(
          { amount: 100, type: 'daily', description: 'Pizza', mode: 'equal', peopleCount: 51 },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildSplitTransactionInputs(
          {
            amount: 100,
            type: 'daily',
            description: 'Pizza',
            mode: 'custom_amount',
            userAmount: 150,
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildSplitTransactionInputs(
          {
            amount: 100,
            type: 'daily',
            description: 'Pizza',
            mode: 'custom_percent',
            userPercent: 120,
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });
    });
  });

  describe('buildBatchTransactionPlan', () => {
    it('routes mixed kinds, rejects invalid items per-index, and detects existing + intra-batch duplicates', () => {
      const ctx = makeContext({
        existingTransactions: [
          makeTx({
            id: 'existing-almoco',
            amount: 42.5,
            type: 'daily',
            date: '2026-05-10T12:00:00.000Z',
            description: 'Almoço Executivo',
          }),
        ],
      });

      const res = buildBatchTransactionPlan(
        [
          {
            kind: 'single',
            amount: 42.5,
            type: 'daily',
            date: '2026-05-11',
            description: 'Almoco Executivo',
          },
          {
            kind: 'single',
            amount: -5,
            type: 'daily',
            description: 'Inválido',
          },
          {
            kind: 'recurring',
            amount: 39.9,
            type: 'credit',
            description: 'Streaming',
            frequency: 'monthly',
            cardName: 'Cartão Nubank',
          },
          {
            kind: 'installment',
            amount: 200,
            type: 'credit',
            description: 'Tênis',
            count: 2,
            cardId: 'card-nubank',
          },
          {
            kind: 'split',
            amount: 80,
            type: 'daily',
            description: 'Uber Aeroporto',
            mode: 'equal',
            peopleCount: 2,
          },
          {
            // Intra-batch duplicate of item #4's split draft (40.00 daily on 2026-05-15)
            kind: 'single',
            amount: 40,
            type: 'daily',
            date: '2026-05-15',
            description: 'Uber Aeroporto',
          },
        ],
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;

      // 1 (single) + 0 (rejected) + 1 (recurring) + 2 (installments) + 1 (split) + 1 (single) = 6 drafts
      expect(res.value.drafts).toHaveLength(6);
      expect(res.value.rejected).toHaveLength(1);
      expect(res.value.rejected[0]).toMatchObject({ index: 1, code: 'invalid_amount' });

      expect(res.value.duplicateWarnings).toHaveLength(2);
      expect(res.value.duplicateWarnings[0]).toMatchObject({
        index: 0,
        matchedId: 'existing-almoco',
        matchedDate: '2026-05-10',
        amount: 42.5,
      });
      expect(res.value.duplicateWarnings[1]).toMatchObject({
        index: 5,
        matchedDate: '2026-05-15',
        amount: 40,
      });
    });

    it('rejects empty array and caps batch size at 50 items with limit_exceeded', () => {
      const ctx = makeContext();

      expect(buildBatchTransactionPlan([], ctx)).toMatchObject({
        ok: false,
        code: 'invalid_params',
      });

      const items51 = Array.from({ length: 51 }, (_, i) => ({
        amount: 10 + i,
        type: 'daily' as const,
        description: `Item ${i + 1}`,
      }));

      expect(buildBatchTransactionPlan(items51, ctx)).toMatchObject({
        ok: false,
        code: 'limit_exceeded',
      });
    });
  });

  describe('buildTransactionUpdatePatch', () => {
    it('updates provided fields only, preserves existing dateKey, and clears cardId when switching off credit', () => {
      const ctx = makeContext();
      const existing = makeTx({
        id: 'tx-credit-1',
        amount: 150,
        type: 'credit',
        date: '2026-05-12T12:00:00.000Z',
        description: 'Farmácia',
        tagId: 'tag-food',
        cardId: 'card-nubank',
      });

      const res = buildTransactionUpdatePatch(
        existing,
        {
          type: 'expense',
          amount: 160.5,
          tagName: 'transporte',
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.id).toBe('tx-credit-1');
      expect(res.value.dateKey).toBe('2026-05-12');
      expect(res.value.updatedFields).toEqual({
        type: 'expense',
        amount: 160.5,
        tagId: 'tag-transport',
        cardId: null,
        updatedAt: '2026-05-15T15:30:00.000Z',
      });
    });

    it('rejects virtual-, __occ_, and deleted transactions', () => {
      const ctx = makeContext();

      expect(
        buildTransactionUpdatePatch(
          makeTx({ id: 'virtual-daily-2026-05-10' }),
          { amount: 20 },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildTransactionUpdatePatch(
          makeTx({ id: 'rec-1__occ_2026-05-17' }),
          { amount: 20 },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildTransactionUpdatePatch(
          makeTx({ id: 'tx-del-1', deletedAt: '2026-05-01T00:00:00.000Z' }),
          { amount: 20 },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });
    });

    it('updates date, card on credit, and recurrence fields cleanly', () => {
      const ctx = makeContext();
      const existing = makeTx({
        id: 'tx-1',
        type: 'credit',
        cardId: 'card-nubank',
        date: '2026-05-01T12:00:00.000Z',
        isRecurring: false,
      });

      const res = buildTransactionUpdatePatch(
        existing,
        {
          date: '2026-06-15',
          cardName: 'Inter Black',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: false,
          recurringCount: 12,
        },
        ctx,
      );

      expect(res.ok).toBe(true);
      if (!res.ok) return;
      expect(res.value.dateKey).toBe('2026-06-15');
      expect(res.value.updatedFields).toEqual({
        date: '2026-06-15T12:00:00.000Z',
        cardId: 'card-inter',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 12,
        updatedAt: '2026-05-15T15:30:00.000Z',
      });
    });

    it('rejects empty patch and invalid update values', () => {
      const ctx = makeContext();
      const existing = makeTx({ id: 'tx-1' });

      expect(buildTransactionUpdatePatch(existing, {}, ctx)).toMatchObject({
        ok: false,
        code: 'invalid_params',
      });

      expect(
        buildTransactionUpdatePatch(existing, { date: '2026-02-30' }, ctx),
      ).toMatchObject({
        ok: false,
        code: 'invalid_date',
      });

      expect(
        buildTransactionUpdatePatch(existing, { amount: -1 }, ctx),
      ).toMatchObject({
        ok: false,
        code: 'invalid_amount',
      });
    });
  });

  describe('timezone-safe date stability', () => {
    it('preserves exact YYYY-MM-DD and T12:00:00.000Z across single, recurring, installment, and update builders', () => {
      const ctx = makeContext({ todayYmd: '2026-03-31' });

      const single = buildSingleTransactionInput(
        { amount: 50, type: 'daily', description: 'Café' },
        ctx,
      );
      expect(single.ok && single.value.date).toBe('2026-03-31');
      expect(single.ok && single.value.dateIso).toBe('2026-03-31T12:00:00.000Z');

      const rec = buildRecurringTransactionInput(
        {
          amount: 50,
          type: 'expense',
          date: '2026-01-01',
          description: 'Mensalidade',
          frequency: 'monthly',
        },
        ctx,
      );
      expect(rec.ok && rec.value.nextDates).toEqual([
        '2026-01-01',
        '2026-02-01',
        '2026-03-01',
      ]);

      const inst = buildInstallmentTransactionInputs(
        {
          amount: 300,
          type: 'credit',
          date: '2026-01-31',
          description: 'Monitor',
          count: 3,
          cardId: 'card-inter',
        },
        ctx,
      );
      expect(inst.ok && inst.value.drafts.map((d) => d.date)).toEqual([
        '2026-01-31',
        '2026-02-28',
        '2026-03-31',
      ]);
      // Inter closingDay=25, dueDay=5 (dueDay <= closingDay => +1 month, plus +1 if purchase > 25)
      expect(inst.ok && inst.value.dueDates).toEqual([
        '2026-03-05',
        '2026-04-05',
        '2026-05-05',
      ]);
    });
  });

  describe('adversarial review edge cases', () => {
    it('rejects sub-cent floats, overflow values, and accepts exact IEEE-754 cent sums', () => {
      const ctx = makeContext();
      const rejectedAmounts = [
        0.004,
        0.005,
        1.005,
        10.123,
        10.129,
        10.000001,
        9_999_999_999.985,
        1e308,
        Number.MIN_VALUE,
      ];

      for (const amount of rejectedAmounts) {
        expect(
          buildSingleTransactionInput({ amount, type: 'daily', description: 'Sub-cent' }, ctx),
        ).toMatchObject({ ok: false, code: 'invalid_amount' });
      }

      for (const amount of [0.1 + 0.2, 1.15, 19.99, 9_999_999_999.99]) {
        const res = buildSingleTransactionInput(
          { amount, type: 'income', description: 'Exact float' },
          ctx,
        );
        expect(res.ok).toBe(true);
      }
      const sumRes = buildSingleTransactionInput(
        { amount: 0.1 + 0.2, type: 'income', description: 'Sum' },
        ctx,
      );
      expect(sumRes.ok && sumRes.value.amount).toBe(0.3);
    });

    it('rejects 2-digit JS year remap (0000-0099) and century non-leap dates, handles 2000-02-29, DST 2018-11-03, and 9999-12-31', () => {
      const ctx = makeContext();
      for (const bad of ['0000-01-01', '0050-05-10', '1900-02-29', '2025-02-29']) {
        expect(
          buildSingleTransactionInput({ amount: 10, type: 'daily', description: 'Date', date: bad }, ctx),
        ).toMatchObject({ ok: false, code: 'invalid_date' });
      }

      const y2k = buildSingleTransactionInput(
        { amount: 10, type: 'daily', description: 'Y2K', date: '2000-02-29' },
        ctx,
      );
      expect(y2k.ok && y2k.value.date).toBe('2000-02-29');

      // Historical Brazil DST spring-forward boundary (2018-11-04 midnight)
      const dstRec = buildRecurringTransactionInput(
        { amount: 20, type: 'expense', description: 'DST', date: '2018-11-03', frequency: 'daily' },
        ctx,
      );
      expect(dstRec.ok && dstRec.value.nextDates).toEqual(['2018-11-03', '2018-11-04', '2018-11-05']);

      expect(
        buildRecurringTransactionInput(
          { amount: 20, type: 'expense', description: 'Overflow', date: '9999-12-31', frequency: 'yearly' },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_date' });

      const maxYearRec = buildRecurringTransactionInput(
        { amount: 20, type: 'expense', description: 'MaxYear', date: '9990-12-31', frequency: 'yearly' },
        ctx,
      );
      expect(maxYearRec.ok && maxYearRec.value.nextDates).toEqual([
        '9990-12-31',
        '9991-12-31',
        '9992-12-31',
      ]);
    });

    it('rejects non-plain objects and non-enumerable prototype keys, accepts null-prototype inputs', () => {
      const ctx = makeContext();
      for (const badObj of [new Date(), new Map(), []]) {
        expect(
          buildSingleTransactionInput(badObj as unknown as Parameters<typeof buildSingleTransactionInput>[0], ctx),
        ).toMatchObject({ ok: false, code: 'invalid_params' });
      }

      const nonEnumCtor = { amount: 10, type: 'daily', description: 'X' };
      Object.defineProperty(nonEnumCtor, 'constructor', { value: 'evil', enumerable: false });
      expect(
        buildSingleTransactionInput(nonEnumCtor as unknown as Parameters<typeof buildSingleTransactionInput>[0], ctx),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      const nullProtoBad = Object.create(null);
      nullProtoBad.amount = 10;
      nullProtoBad.type = 'daily';
      nullProtoBad.description = 'X';
      nullProtoBad.__proto__ = { polluted: true };
      expect(buildSingleTransactionInput(nullProtoBad, ctx)).toMatchObject({
        ok: false,
        code: 'invalid_params',
      });

      const nullProtoGood = Object.create(null);
      nullProtoGood.amount = 12.5;
      nullProtoGood.type = 'daily';
      nullProtoGood.description = 'Clean';
      expect(buildSingleTransactionInput(nullProtoGood, ctx).ok).toBe(true);
    });

    it('rejects untrusted runtime types without throwing across single, installment, split, batch, and update builders', () => {
      const ctx = makeContext();

      // Non-string tag/card fields
      expect(
        buildSingleTransactionInput(
          { amount: 10, type: 'daily', description: 'X', tagId: 123 as unknown as string },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildSingleTransactionInput(
          { amount: 10, type: 'credit', description: 'X', cardName: {} as unknown as string },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      // Null modes must be rejected instead of silently defaulting
      expect(
        buildInstallmentTransactionInputs(
          { amount: 100, type: 'credit', description: 'X', count: 2, mode: null as unknown as 'total' },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildSplitTransactionInputs(
          { amount: 100, type: 'daily', description: 'X', mode: null as unknown as 'equal' },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      expect(
        buildSplitTransactionInputs(
          {
            amount: 100,
            type: 'credit',
            description: 'X',
            mode: 'equal',
            peopleCount: 2,
            installments: 2,
            installmentMode: null as unknown as 'total',
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      // Previously threw TypeError inside billSplit.parseSplitPercent
      for (const badPercent of [{ foo: 1 }, ['40%'], true, -0, 'a'.repeat(33), '__proto__']) {
        expect(
          buildSplitTransactionInputs(
            {
              amount: 100,
              type: 'daily',
              description: 'Hotel',
              mode: 'custom_percent',
              userPercent: badPercent as unknown as string,
            },
            ctx,
          ),
        ).toMatchObject({ ok: false, code: 'invalid_params' });
      }

      // Sub-cent userAmount in custom_amount split
      for (const badUserAmount of [0.005, 10.129]) {
        expect(
          buildSplitTransactionInputs(
            {
              amount: 100,
              type: 'daily',
              description: 'Conta',
              mode: 'custom_amount',
              userAmount: badUserAmount,
            },
            ctx,
          ),
        ).toMatchObject({ ok: false, code: 'invalid_params' });
      }

      // Unbounded counterparties array
      expect(
        buildSplitTransactionInputs(
          {
            amount: 100,
            type: 'daily',
            description: 'Festa',
            mode: 'equal',
            peopleCount: 2,
            counterparties: Array.from({ length: 51 }, (_, i) => `P${i}`),
          },
          ctx,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      // Equal split with userAbsorbsRemainder: false sums exactly to total cents
      const noRemainderRes = buildSplitTransactionInputs(
        {
          amount: 100,
          type: 'daily',
          description: 'Pizza',
          mode: 'equal',
          peopleCount: 3,
          userAbsorbsRemainder: false,
        },
        ctx,
      );
      expect(noRemainderRes.ok).toBe(true);
      if (noRemainderRes.ok) {
        const shareCentsSum = noRemainderRes.value.split.shares.reduce(
          (acc, s) => acc + Math.round(s * 100),
          0,
        );
        expect(shareCentsSum).toBe(10000);
        expect(noRemainderRes.value.split.userShare).toBe(33.33);
        expect(
          Math.round(noRemainderRes.value.split.userShare * 100) +
            Math.round(noRemainderRes.value.split.othersTotal * 100),
        ).toBe(10000);
      }
    });

    it('keeps installment and split+installment descriptions within 200 chars without cutting split notes', () => {
      const ctx = makeContext({ language: 'pt' });
      const inst = buildInstallmentTransactionInputs(
        {
          amount: 1200,
          type: 'credit',
          description: 'A'.repeat(200),
          count: 12,
        },
        ctx,
      );
      expect(inst.ok).toBe(true);
      if (inst.ok) {
        expect(inst.value.drafts.every((d) => d.description.length <= 200)).toBe(true);
        expect(inst.value.drafts[11].description.endsWith('(12/12)')).toBe(true);
        expect(inst.warnings.some((w) => w.includes('shortened'))).toBe(true);
      }

      const splitInst = buildSplitTransactionInputs(
        {
          amount: 1200,
          type: 'credit',
          description: 'B'.repeat(195),
          mode: 'equal',
          peopleCount: 3,
          installments: 12,
        },
        ctx,
      );
      expect(splitInst.ok).toBe(true);
      if (splitInst.ok) {
        expect(splitInst.value.drafts.every((d) => d.description.length <= 200)).toBe(true);
        expect(splitInst.value.drafts[11].description).toContain(splitInst.value.splitNote);
        expect(splitInst.value.drafts[11].description.endsWith('(12/12)')).toBe(true);
      }
    });

    it('guards update patches against immutable field corruption, accidental tag/card wipes, and inconsistent recurrence clears', () => {
      const ctxNoNow = makeContext({ nowIso: undefined });
      const existing = makeTx({
        id: 'tx-credit-rec',
        type: 'credit',
        tagId: 'tag-food',
        cardId: 'card-nubank',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 6,
        updatedAt: '2026-01-01T00:00:00.000Z',
      });

      // Immutable/system fields are warned and excluded; updatedAt refreshed even without ctx.nowIso
      const immRes = buildTransactionUpdatePatch(
        existing,
        {
          amount: 99,
          id: 'evil-id',
          userId: 'evil-user',
          deletedAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2020-01-01T00:00:00.000Z',
          installmentGroupId: 'grp-evil',
          installmentIndex: 9,
          installmentTotal: 9,
          debtId: 'debt-evil',
        } as unknown as Parameters<typeof buildTransactionUpdatePatch>[1],
        ctxNoNow,
      );
      expect(immRes.ok).toBe(true);
      if (immRes.ok) {
        expect(immRes.value.updatedFields.amount).toBe(99);
        expect(immRes.value.updatedFields.id).toBeUndefined();
        expect(immRes.value.updatedFields.userId).toBeUndefined();
        expect(immRes.value.updatedFields.deletedAt).toBeUndefined();
        expect(immRes.value.updatedFields.installmentGroupId).toBeUndefined();
        expect(immRes.value.updatedFields.installmentIndex).toBeUndefined();
        expect(immRes.value.updatedFields.installmentTotal).toBeUndefined();
        expect(immRes.value.updatedFields.debtId).toBeUndefined();
        expect(immRes.value.updatedFields.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(immRes.value.updatedFields.updatedAt).not.toBe('2020-01-01T00:00:00.000Z');
        expect(immRes.warnings.length).toBeGreaterThanOrEqual(8);
      }

      // Only updatedAt is rejected as no editable fields
      expect(
        buildTransactionUpdatePatch(
          existing,
          { updatedAt: '2020-01-01T00:00:00.000Z' } as unknown as Parameters<typeof buildTransactionUpdatePatch>[1],
          ctxNoNow,
        ),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      // Non-string tagId/cardId rejected instead of wiping existing values
      expect(
        buildTransactionUpdatePatch(existing, { tagId: 123 as unknown as string }, ctxNoNow),
      ).toMatchObject({ ok: false, code: 'invalid_params' });
      expect(
        buildTransactionUpdatePatch(existing, { cardId: {} as unknown as string }, ctxNoNow),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      // Unresolved non-empty tag/card preserves existing values with warning
      const keepRes = buildTransactionUpdatePatch(
        existing,
        { amount: 50, tagName: 'NaoExiste', cardId: 'card-deleted' },
        ctxNoNow,
      );
      expect(keepRes.ok).toBe(true);
      if (keepRes.ok) {
        expect('tagId' in keepRes.value.updatedFields).toBe(false);
        expect('cardId' in keepRes.value.updatedFields).toBe(false);
        expect(keepRes.warnings.some((w) => w.includes('Existing tag was kept'))).toBe(true);
        expect(keepRes.warnings.some((w) => w.includes('Existing credit card was kept'))).toBe(true);
      }

      // Lone unresolved tag fails cleanly instead of wiping
      expect(
        buildTransactionUpdatePatch(existing, { tagId: 'tag-deleted' }, ctxNoNow),
      ).toMatchObject({ ok: false, code: 'invalid_params' });

      // Explicit null/blank clears tagId to '' and cardId to null
      const clearRes = buildTransactionUpdatePatch(
        existing,
        { tagId: '   ', cardId: null },
        ctxNoNow,
      );
      expect(clearRes.ok).toBe(true);
      if (clearRes.ok) {
        expect(clearRes.value.updatedFields.tagId).toBe('');
        expect(clearRes.value.updatedFields.cardId).toBeNull();
      }

      // Cannot clear recurringFrequency while isRecurring stays true or recurringCount while finite
      expect(
        buildTransactionUpdatePatch(existing, { recurringFrequency: null }, ctxNoNow),
      ).toMatchObject({ ok: false, code: 'invalid_params' });
      expect(
        buildTransactionUpdatePatch(existing, { recurringCount: null }, ctxNoNow),
      ).toMatchObject({ ok: false, code: 'invalid_params' });
    });

    it('handles batch null kind, sparse arrays, duplicate installment groups, max 50 items, and frozen context arrays', () => {
      const frozenExisting = Object.freeze([Object.freeze(makeTx({ id: 'frz-1' }))]) as Transaction[];
      const frozenTags = Object.freeze([Object.freeze(makeTag({ id: 'tag-food', name: 'Alimentação' }))]) as Tag[];
      const frozenCards = Object.freeze([Object.freeze(makeCard({ id: 'card-nubank', name: 'Cartão Nubank' }))]) as CreditCard[];
      const ctx = makeContext({
        tags: frozenTags,
        creditCards: frozenCards,
        existingTransactions: frozenExisting,
      });

      const sparse: Array<Parameters<typeof buildBatchTransactionPlan>[0][number]> = [
        { kind: null as unknown as 'single', amount: 10, type: 'daily', description: 'Null kind' },
        { kind: 'installment', amount: 100, type: 'credit', date: '2026-05-15', description: 'Bike', count: 3 },
        { kind: 'installment', amount: 100, type: 'credit', date: '2026-05-15', description: 'Bike', count: 3 },
      ];
      sparse[4] = { kind: 'single', amount: 15, type: 'daily', description: 'After hole' };

      const res = buildBatchTransactionPlan(sparse, ctx);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.value.rejected.map((r) => r.index)).toEqual([0, 3]);
        expect(res.value.duplicateWarnings).toHaveLength(1);
        expect(res.value.duplicateWarnings[0].index).toBe(2);
      }

      const items50 = Array.from({ length: 50 }, (_, i) => ({
        amount: 10 + i,
        type: 'daily' as const,
        date: `2026-05-${String((i % 28) + 1).padStart(2, '0')}`,
        description: `Unique Item ${i + 1}`,
      }));
      const res50 = buildBatchTransactionPlan(items50, ctx);
      expect(res50.ok && res50.value.drafts).toHaveLength(50);
    });
  });
});
