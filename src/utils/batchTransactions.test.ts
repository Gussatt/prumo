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
        'tx-3__occ_2026-05-10',
        'virtual-123',
        '',
        { id: 'orphan__occ_2026-05-10' },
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
      ];

      const assignPlan = planBatchAssignTag(allTransactions, ['tx-a', 'tx-b'], 'tag-new');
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
      ]);

      const clearPlan = planBatchAssignTag(allTransactions, ['tx-b'], '');
      expect(clearPlan.updates[0].tagId).toBeNull();
    });
  });

  describe('planBatchChangeType', () => {
    it('clears cardId when changing away from credit and retains original cardId in beforeSnapshot', () => {
      const allTransactions: Transaction[] = [
        makeTx({
          id: 'tx-cc',
          type: 'credit',
          cardId: 'card-nu',
          tagId: 'tag-shop',
          date: '2026-05-11T12:00:00.000Z',
        }),
        makeTx({
          id: 'tx-daily',
          type: 'daily',
          cardId: null,
          tagId: '',
          date: '2026-05-12T12:00:00.000Z',
        }),
      ];

      const toExpense = planBatchChangeType(allTransactions, ['tx-cc', 'tx-daily'], 'expense');
      expect(toExpense.updates).toEqual([
        {
          id: 'tx-cc',
          tagId: 'tag-shop',
          type: 'expense',
          cardId: null,
          date: '2026-05-11T12:00:00.000Z',
        },
        {
          id: 'tx-daily',
          tagId: null,
          type: 'expense',
          cardId: null,
          date: '2026-05-12T12:00:00.000Z',
        },
      ]);
      expect(toExpense.beforeSnapshot).toEqual([
        {
          id: 'tx-cc',
          tagId: 'tag-shop',
          type: 'credit',
          cardId: 'card-nu',
          date: '2026-05-11T12:00:00.000Z',
        },
        {
          id: 'tx-daily',
          tagId: null,
          type: 'daily',
          cardId: null,
          date: '2026-05-12T12:00:00.000Z',
        },
      ]);

      const keepCredit = planBatchChangeType(allTransactions, ['tx-cc', 'tx-daily'], 'credit');
      expect(keepCredit.updates[0].cardId).toBe('card-nu');
      expect(keepCredit.updates[1].cardId).toBeNull();
    });
  });

  describe('planBatchShiftDate', () => {
    it('rejects 0, non-finite, and out-of-range deltas', () => {
      const txs = [makeTx({ id: 'tx-1' })];
      expect(planBatchShiftDate(txs, ['tx-1'], 0)).toEqual({ updates: [], beforeSnapshot: [] });
      expect(planBatchShiftDate(txs, ['tx-1'], 0.8)).toEqual({ updates: [], beforeSnapshot: [] });
      expect(planBatchShiftDate(txs, ['tx-1'], Number.NaN)).toEqual({ updates: [], beforeSnapshot: [] });
      expect(planBatchShiftDate(txs, ['tx-1'], Number.POSITIVE_INFINITY)).toEqual({
        updates: [],
        beforeSnapshot: [],
      });
      expect(planBatchShiftDate(txs, ['tx-1'], 366)).toEqual({ updates: [], beforeSnapshot: [] });
      expect(planBatchShiftDate(txs, ['tx-1'], -366)).toEqual({ updates: [], beforeSnapshot: [] });
    });

    it('shifts each selected row independently across month boundaries and preserves raw date in snapshot', () => {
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
          id: 'inst-3',
          date: '2026-03-31T12:00:00.000Z',
          installmentGroupId: 'grp-1',
          installmentIndex: 3,
          installmentTotal: 3,
        }),
      ];

      // Truncates 2.9 -> 2 and shifts only selected rows independently
      const plan = planBatchShiftDate(allTransactions, ['inst-1', 'inst-2'], 2.9);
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

      // Boundary values -365 and +365 are accepted
      const minusYear = planBatchShiftDate(allTransactions, ['inst-2'], -365);
      expect(minusYear.updates[0].date).toBe('2025-02-28T12:00:00.000Z');
      const plusYear = planBatchShiftDate(allTransactions, ['inst-2'], 365);
      expect(plusYear.updates[0].date).toBe('2027-02-28T12:00:00.000Z');
    });
  });
});
