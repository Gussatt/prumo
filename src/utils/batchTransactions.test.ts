import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import type { ExpandedTransaction } from './recurrence';
import {
  extractRealSourceIds,
  planBatchAssignTag,
  planBatchChangeType,
  planBatchShiftDate,
  summarizeBatchSelection,
} from './batchTransactions';

function makeTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'tx-1',
    amount: 50,
    type: 'expense',
    date: '2026-05-10T12:00:00.000Z',
    tagId: 'tag-food',
    isRecurring: false,
    description: 'Almoço',
    cardId: null,
    deletedAt: null,
    ...overrides,
  };
}

describe('batchTransactions', () => {
  describe('extractRealSourceIds', () => {
    it('extracts deduplicated sourceIds from expanded recurring items and skips virtual/deleted/__occ_ items', () => {
      const items: ExpandedTransaction[] = [
        { ...makeTx({ id: 'rec-1', isRecurring: true }), sourceId: 'rec-1' },
        {
          ...makeTx({ id: 'rec-1__occ_2026-05-17', isRecurring: true }),
          sourceId: 'rec-1',
          isOccurrence: true,
        },
        {
          ...makeTx({ id: 'virtual-daily-2026-05-10', type: 'daily' }),
          sourceId: 'virtual-daily-2026-05-10',
        },
        {
          ...makeTx({ id: 'tx-del', deletedAt: '2026-05-09T00:00:00.000Z' }),
          sourceId: 'tx-del',
        },
        {
          ...makeTx({ id: 'tx-2' }),
          sourceId: 'tx-2',
        },
      ];

      const extracted = extractRealSourceIds([
        ...items,
        'tx-2',
        '  tx-2  ',
        'tx-3__occ_2026-05-10',
        '  tx-3__occ_2026-05-10  ',
        'virtual-123',
        '  virtual-123  ',
        '',
        '   ',
        { id: 'orphan__occ_2026-05-10' },
        { id: 'virtual-2026-05-10', sourceId: 'real-hidden-behind-virtual' },
        { id: 'tx-4', sourceId: 'virtual-99' },
        { id: 'tx-5', sourceId: 'tx-5__occ_2026-05-10' },
        { id: 'tx-6__occ_2026-05-10', sourceId: '   ' },
      ]);

      expect(extracted).toEqual(['rec-1', 'tx-2']);
    });
  });

  describe('summarizeBatchSelection', () => {
    it('computes cent-accurate totals and detects recurring and partial installments', () => {
      const allTransactions: Transaction[] = [
        makeTx({ id: 'inc-1', type: 'income', amount: 100.1 }),
        makeTx({ id: 'exp-1', type: 'expense', amount: 33.34 }),
        makeTx({ id: 'rec-1', type: 'daily', amount: 12.26, isRecurring: true }),
        makeTx({
          id: 'inst-1',
          type: 'credit',
          amount: 50,
          cardId: 'card-1',
          installmentGroupId: 'grp-1',
          installmentIndex: 1,
          installmentTotal: 3,
        }),
        makeTx({
          id: 'inst-2',
          type: 'credit',
          amount: 50,
          cardId: 'card-1',
          installmentGroupId: 'grp-1',
          installmentIndex: 2,
          installmentTotal: 3,
        }),
        makeTx({
          id: 'inst-3',
          type: 'credit',
          amount: 50,
          cardId: 'card-1',
          installmentGroupId: 'grp-1',
          installmentIndex: 3,
          installmentTotal: 3,
        }),
        makeTx({ id: 'del-1', amount: 999, deletedAt: '2026-05-01T00:00:00.000Z' }),
      ];

      const summary = summarizeBatchSelection(allTransactions, [
        'inc-1',
        'exp-1',
        'rec-1',
        'inst-1',
        'inst-1', // duplicate
        'del-1', // deleted
        'virtual-daily-1', // synthetic
        'rec-1__occ_2026-05-20', // synthetic occurrence ID
      ]);

      expect(summary).toEqual({
        selectedIds: ['inc-1', 'exp-1', 'rec-1', 'inst-1'],
        count: 4,
        totalAmount: 195.7,
        netAmount: 4.5,
        incomeTotal: 100.1,
        expenseTotal: 95.6,
        hasRecurring: true,
        recurringCount: 1,
        hasInstallments: true,
        hasPartialInstallments: true,
        partialInstallmentCount: 1,
      });
    });

    it('reports hasPartialInstallments false when all active installments of a group are selected', () => {
      const allTransactions: Transaction[] = [
        makeTx({
          id: 'inst-1',
          installmentGroupId: 'grp-2',
          installmentIndex: 1,
          installmentTotal: 2,
        }),
        makeTx({
          id: 'inst-2',
          installmentGroupId: 'grp-2',
          installmentIndex: 2,
          installmentTotal: 2,
        }),
      ];

      const summary = summarizeBatchSelection(allTransactions, ['inst-1', 'inst-2']);
      expect(summary.hasInstallments).toBe(true);
      expect(summary.hasPartialInstallments).toBe(false);
      expect(summary.partialInstallmentCount).toBe(0);
    });

    it('returns empty summary for empty, deleted-only, or synthetic-only selections', () => {
      const allTransactions = [
        makeTx({ id: 'del-1', amount: 80, deletedAt: '2026-05-01T00:00:00.000Z' }),
      ];

      const empty = {
        selectedIds: [],
        count: 0,
        totalAmount: 0,
        netAmount: 0,
        incomeTotal: 0,
        expenseTotal: 0,
        hasRecurring: false,
        recurringCount: 0,
        hasInstallments: false,
        hasPartialInstallments: false,
        partialInstallmentCount: 0,
      };
      expect(summarizeBatchSelection(allTransactions, [])).toEqual(empty);
      expect(summarizeBatchSelection(allTransactions, ['del-1', 'virtual-1', 'x__occ_2026-05-01'])).toEqual(empty);
    });

    it('deduplicates repeated active rows in installment counts, ignores deleted siblings, and handles non-finite amounts', () => {
      const inst1 = makeTx({
        id: 'inst-1',
        type: 'savings',
        amount: 25.1,
        installmentGroupId: 'grp-dedupe',
      });
      const allTransactions: Transaction[] = [
        inst1,
        inst1, // duplicate row object must not inflate activeByGroup
        makeTx({
          id: 'inst-2',
          installmentGroupId: 'grp-dedupe',
          deletedAt: '2026-05-02T00:00:00.000Z',
        }),
        makeTx({ id: 'nan-tx', type: 'expense', amount: Number.NaN }),
        makeTx({ id: 'inf-tx', type: 'income', amount: Number.POSITIVE_INFINITY }),
        makeTx({ id: 'dec-tx', type: 'income', amount: 0.1 + 0.2 }),
      ];

      const summary = summarizeBatchSelection(allTransactions, [
        ' inst-1 ',
        'nan-tx',
        'inf-tx',
        'dec-tx',
      ]);

      expect(summary).toEqual({
        selectedIds: ['inst-1', 'nan-tx', 'inf-tx', 'dec-tx'],
        count: 4,
        totalAmount: 25.4,
        netAmount: -24.8,
        incomeTotal: 0.3,
        expenseTotal: 25.1,
        hasRecurring: false,
        recurringCount: 0,
        hasInstallments: true,
        hasPartialInstallments: false,
        partialInstallmentCount: 0,
      });
    });

    it('counts partial installments across multiple groups accurately', () => {
      const allTransactions: Transaction[] = [
        makeTx({ id: 'g1-1', installmentGroupId: 'g1' }),
        makeTx({ id: 'g1-2', installmentGroupId: 'g1' }),
        makeTx({ id: 'g2-1', installmentGroupId: 'g2' }),
        makeTx({ id: 'g2-2', installmentGroupId: 'g2' }),
        makeTx({ id: 'g2-3', installmentGroupId: 'g2' }),
      ];

      const summary = summarizeBatchSelection(allTransactions, ['g1-1', 'g2-1', 'g2-2']);
      expect(summary.hasPartialInstallments).toBe(true);
      expect(summary.partialInstallmentCount).toBe(3);
    });
  });

  describe('planBatchAssignTag', () => {
    it('assigns or clears tagId while preserving type, cardId, and exact raw date string', () => {
      const allTransactions: Transaction[] = [
        makeTx({
          id: 'tx-a',
          type: 'credit',
          cardId: 'card-nu',
          tagId: '',
          date: '2026-05-03T03:00:00.000Z',
        }),
        makeTx({
          id: 'tx-b',
          type: 'expense',
          cardId: null,
          tagId: 'tag-old',
          date: '2026-05-04',
        }),
        makeTx({
          id: 'tx-tz',
          type: 'expense',
          cardId: null,
          tagId: 'tag-old',
          date: '2026-05-10T23:30:00-03:00',
        }),
        makeTx({
          id: 'tx-del',
          deletedAt: '2026-05-01T00:00:00.000Z',
        }),
      ];

      const assignPlan = planBatchAssignTag(
        allTransactions,
        ['tx-a', ' tx-a ', 'tx-b', 'tx-tz', 'tx-del', 'virtual-1'],
        '  tag-new  '
      );
      expect(assignPlan.updates).toEqual([
        {
          id: 'tx-a',
          tagId: 'tag-new',
          type: 'credit',
          cardId: 'card-nu',
          date: '2026-05-03T03:00:00.000Z',
        },
        {
          id: 'tx-b',
          tagId: 'tag-new',
          type: 'expense',
          cardId: null,
          date: '2026-05-04',
        },
        {
          id: 'tx-tz',
          tagId: 'tag-new',
          type: 'expense',
          cardId: null,
          date: '2026-05-10T23:30:00-03:00',
        },
      ]);
      expect(assignPlan.beforeSnapshot).toEqual([
        {
          id: 'tx-a',
          tagId: null,
          type: 'credit',
          cardId: 'card-nu',
          date: '2026-05-03T03:00:00.000Z',
        },
        {
          id: 'tx-b',
          tagId: 'tag-old',
          type: 'expense',
          cardId: null,
          date: '2026-05-04',
        },
        {
          id: 'tx-tz',
          tagId: 'tag-old',
          type: 'expense',
          cardId: null,
          date: '2026-05-10T23:30:00-03:00',
        },
      ]);

      const clearEmpty = planBatchAssignTag(allTransactions, ['tx-b'], '');
      expect(clearEmpty.updates[0].tagId).toBeNull();
      const clearWhitespace = planBatchAssignTag(allTransactions, ['tx-b'], '   ');
      expect(clearWhitespace.updates[0].tagId).toBeNull();
      const clearNull = planBatchAssignTag(allTransactions, ['tx-b'], null);
      expect(clearNull.updates[0].tagId).toBeNull();
    });
  });

  describe('planBatchChangeType', () => {
    it('clears cardId when changing away from credit and retains original cardId and tz date in beforeSnapshot', () => {
      const allTransactions: Transaction[] = [
        makeTx({
          id: 'tx-cc',
          type: 'credit',
          cardId: 'card-nu',
          tagId: 'tag-shop',
          date: '2026-05-11T22:15:00-03:00',
        }),
        makeTx({
          id: 'tx-daily',
          type: 'daily',
          cardId: null,
          tagId: '',
          date: new Date('2026-05-12T12:00:00.000Z'),
        }),
        makeTx({
          id: 'tx-del',
          type: 'credit',
          cardId: 'card-old',
          deletedAt: '2026-05-09T00:00:00.000Z',
        }),
      ];

      for (const nonCredit of ['expense', 'income', 'daily', 'savings'] as const) {
        const plan = planBatchChangeType(allTransactions, ['tx-cc', 'tx-del'], nonCredit);
        expect(plan.updates).toHaveLength(1);
        expect(plan.updates[0].type).toBe(nonCredit);
        expect(plan.updates[0].cardId).toBeNull();
        expect(plan.updates[0].date).toBe('2026-05-11T22:15:00-03:00');
        expect(plan.beforeSnapshot[0]).toEqual({
          id: 'tx-cc',
          tagId: 'tag-shop',
          type: 'credit',
          cardId: 'card-nu',
          date: '2026-05-11T22:15:00-03:00',
        });
      }

      const toExpense = planBatchChangeType(allTransactions, ['tx-cc', 'tx-daily'], 'expense');
      expect(toExpense.updates[1]).toEqual({
        id: 'tx-daily',
        tagId: null,
        type: 'expense',
        cardId: null,
        date: '2026-05-12T12:00:00.000Z',
      });
      expect(toExpense.beforeSnapshot[1]).toEqual({
        id: 'tx-daily',
        tagId: null,
        type: 'daily',
        cardId: null,
        date: '2026-05-12T12:00:00.000Z',
      });

      const keepCredit = planBatchChangeType(allTransactions, ['tx-cc', 'tx-daily'], 'credit');
      expect(keepCredit.updates[0].cardId).toBe('card-nu');
      expect(keepCredit.updates[1].cardId).toBeNull();
    });
  });

  describe('planBatchShiftDate', () => {
    it('rejects 0, -0, fractional-to-zero, non-finite, and out-of-range deltas', () => {
      const txs = [makeTx({ id: 'tx-1' })];
      const empty = { updates: [], beforeSnapshot: [] };
      expect(planBatchShiftDate(txs, ['tx-1'], 0)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], -0)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], 0.8)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], -0.9)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], Number.NaN)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], Number.POSITIVE_INFINITY)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], Number.NEGATIVE_INFINITY)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], 366)).toEqual(empty);
      expect(planBatchShiftDate(txs, ['tx-1'], -366)).toEqual(empty);
    });

    it('shifts each selected row independently across month/leap boundaries, skips invalid dates, and preserves raw tz strings in snapshot', () => {
      const allTransactions: Transaction[] = [
        makeTx({
          id: 'inst-1',
          date: '2026-01-31T02:00:00.000Z',
          installmentGroupId: 'grp-1',
          installmentIndex: 1,
          installmentTotal: 3,
        }),
        makeTx({
          id: 'inst-2',
          date: '2026-02-28T12:00:00.000Z',
          installmentGroupId: 'grp-1',
          installmentIndex: 2,
          installmentTotal: 3,
        }),
        makeTx({
          id: 'tz-1',
          date: '2026-05-10T23:30:00-03:00',
        }),
        makeTx({
          id: 'tz-2',
          date: '2026-05-11T01:15:00+02:00',
        }),
        makeTx({
          id: 'leap-1',
          date: '2024-02-29T00:00:00-03:00',
        }),
        makeTx({
          id: 'bad-date',
          date: 'not-a-real-date',
        }),
      ];

      // Truncates 2.9 -> 2 and shifts only selected rows independently
      const plan = planBatchShiftDate(allTransactions, ['inst-1', 'inst-2', 'bad-date'], 2.9);
      expect(plan.updates).toEqual([
        {
          id: 'inst-1',
          tagId: 'tag-food',
          type: 'expense',
          cardId: null,
          date: '2026-02-02T12:00:00.000Z',
        },
        {
          id: 'inst-2',
          tagId: 'tag-food',
          type: 'expense',
          cardId: null,
          date: '2026-03-02T12:00:00.000Z',
        },
      ]);
      expect(plan.beforeSnapshot).toEqual([
        {
          id: 'inst-1',
          tagId: 'tag-food',
          type: 'expense',
          cardId: null,
          date: '2026-01-31T02:00:00.000Z',
        },
        {
          id: 'inst-2',
          tagId: 'tag-food',
          type: 'expense',
          cardId: null,
          date: '2026-02-28T12:00:00.000Z',
        },
      ]);

      // Preserves exact ISO string + timezone offset in beforeSnapshot
      const tzPlan = planBatchShiftDate(allTransactions, ['tz-1', 'tz-2'], 1);
      expect(tzPlan.updates.map((u) => u.date)).toEqual([
        '2026-05-11T12:00:00.000Z',
        '2026-05-12T12:00:00.000Z',
      ]);
      expect(tzPlan.beforeSnapshot.map((s) => s.date)).toEqual([
        '2026-05-10T23:30:00-03:00',
        '2026-05-11T01:15:00+02:00',
      ]);

      // Boundary values -365.9 -> -365 and +365.9 -> +365 are accepted (incl. leap day)
      const minusYear = planBatchShiftDate(allTransactions, ['leap-1'], -365.9);
      expect(minusYear.updates[0].date).toBe('2023-03-01T12:00:00.000Z');
      expect(minusYear.beforeSnapshot[0].date).toBe('2024-02-29T00:00:00-03:00');
      const plusYear = planBatchShiftDate(allTransactions, ['leap-1'], 365.9);
      expect(plusYear.updates[0].date).toBe('2025-02-28T12:00:00.000Z');
    });
  });
});
