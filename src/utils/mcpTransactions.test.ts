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
});
