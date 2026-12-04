import { describe, it, expect } from 'vitest';
import {
  calculateInstallmentPreview,
  computeUpdatedInstallmentRows,
  formatInstallmentDescription,
  generateInstallmentTransactions,
  stripInstallmentSuffix,
} from './installments';

describe('installments', () => {
  it('splits total amount with exact cent remainder on first installment', () => {
    const preview = calculateInstallmentPreview(100, 3, 'total');
    expect(preview.firstInstallment).toBe(33.34);
    expect(preview.perInstallment).toBe(33.33);
    expect(preview.totalAmount).toBe(100);
    expect(Number((preview.firstInstallment + preview.perInstallment * 2).toFixed(2))).toBe(100);
  });

  it('computes total cleanly when entering per-installment value', () => {
    const preview = calculateInstallmentPreview(125.5, 10, 'per_installment');
    expect(preview.perInstallment).toBe(125.5);
    expect(preview.firstInstallment).toBe(125.5);
    expect(preview.totalAmount).toBe(1255);
  });

  it('generates N monthly transactions with labels, group id, and month-end clamping', () => {
    const txs = generateInstallmentTransactions({
      amount: 1000,
      count: 3,
      mode: 'total',
      startDate: '2026-01-31T12:00:00.000Z',
      type: 'credit',
      description: 'Notebook',
      tagId: 'tag-tech',
      groupId: 'grp-1',
      idGenerator: (idx) => `tx-${idx}`,
    });

    expect(txs).toHaveLength(3);
    expect(txs.map((t) => t.description)).toEqual([
      'Notebook (1/3)',
      'Notebook (2/3)',
      'Notebook (3/3)',
    ]);
    expect(txs.map((t) => t.amount)).toEqual([333.34, 333.33, 333.33]);
    expect(txs.map((t) => new Date(t.date).getDate())).toEqual([31, 28, 31]);
    expect(txs.every((t) => t.installmentGroupId === 'grp-1' && t.installmentTotal === 3)).toBe(true);
    expect(txs.map((t) => t.installmentIndex)).toEqual([1, 2, 3]);
  });

  it('handles count <= 1 cleanly without silently splitting into 2', () => {
    const p1 = calculateInstallmentPreview(150, 1, 'total');
    expect(p1).toEqual({
      perInstallment: 150,
      firstInstallment: 150,
      totalAmount: 150,
      count: 1,
    });

    const p0 = calculateInstallmentPreview(150, 0, 'total');
    expect(p0.count).toBe(1);
    expect(p0.totalAmount).toBe(150);

    const txs = generateInstallmentTransactions({
      amount: 150,
      count: 1,
      mode: 'total',
      startDate: '2026-03-15T00:00:00.000Z',
      type: 'expense',
      description: 'Single',
      groupId: 'grp-single',
      idGenerator: (idx) => `s-${idx}`,
    });
    expect(txs).toHaveLength(1);
    expect(txs[0].amount).toBe(150);
    expect(txs[0].date).toBe('2026-03-15T12:00:00.000Z');
  });

  it('strips and formats installment suffixes idempotently', () => {
    expect(stripInstallmentSuffix('Notebook (2/6)')).toBe('Notebook');
    expect(stripInstallmentSuffix('(2/6)')).toBe('');
    expect(stripInstallmentSuffix('MacBook Pro')).toBe('MacBook Pro');
    expect(formatInstallmentDescription('MacBook (2/6)', 3, 6)).toBe('MacBook (3/6)');
    expect(formatInstallmentDescription('', 1, 4)).toBe('(1/4)');
  });

  it('updates single, future, and all installments while preserving clamped dates when date is unchanged', () => {
    const group = generateInstallmentTransactions({
      amount: 900,
      count: 3,
      mode: 'total',
      startDate: '2026-01-31T12:00:00.000Z',
      type: 'credit',
      description: 'Notebook',
      tagId: 'tag-old',
      groupId: 'grp-edit',
      idGenerator: (idx) => `inst-${idx}`,
    });

    // 1. Single scope: only inst-2 changes
    const single = computeUpdatedInstallmentRows({
      groupRows: group,
      editedRowId: 'inst-2',
      scope: 'single',
      patch: {
        amount: 350,
        type: 'credit',
        description: 'MacBook (2/3)',
        date: '2026-02-28T12:00:00.000Z',
        tagId: 'tag-new',
        cardId: 'card-1',
      },
    });
    expect(single).toHaveLength(1);
    expect(single[0].id).toBe('inst-2');
    expect(single[0].amount).toBe(350);
    expect(single[0].description).toBe('MacBook (2/3)');
    expect(single[0].cardId).toBe('card-1');

    // 2. All scope with unchanged date: preserves Jan 31, Feb 28, Mar 31 and rewrites (1/3)..(3/3)
    const allSameDate = computeUpdatedInstallmentRows({
      groupRows: group,
      editedRowId: 'inst-2',
      scope: 'all',
      patch: {
        amount: 400,
        type: 'credit',
        description: 'MacBook (2/3)',
        date: '2026-02-28T12:00:00.000Z',
        tagId: 'tag-new',
        cardId: 'card-1',
      },
    });
    expect(allSameDate).toHaveLength(3);
    expect(allSameDate.map((r) => r.description)).toEqual([
      'MacBook (1/3)',
      'MacBook (2/3)',
      'MacBook (3/3)',
    ]);
    expect(allSameDate.map((r) => new Date(r.date).getDate())).toEqual([31, 28, 31]);
    expect(allSameDate.every((r) => r.amount === 400 && r.tagId === 'tag-new' && r.cardId === 'card-1')).toBe(
      true
    );

    // 3. Future scope with shifted date (Feb 28 -> Feb 20): updates inst-2 (Feb 20) & inst-3 (Mar 20) only
    const futureShifted = computeUpdatedInstallmentRows({
      groupRows: group,
      editedRowId: 'inst-2',
      scope: 'future',
      patch: {
        amount: 320,
        type: 'expense',
        description: 'MacBook Air',
        date: '2026-02-20T12:00:00.000Z',
        tagId: null,
        cardId: null,
      },
    });
    expect(futureShifted.map((r) => r.id)).toEqual(['inst-2', 'inst-3']);
    expect(futureShifted.map((r) => r.description)).toEqual([
      'MacBook Air (2/3)',
      'MacBook Air (3/3)',
    ]);
    expect(futureShifted.map((r) => r.date)).toEqual([
      '2026-02-20T12:00:00.000Z',
      '2026-03-20T12:00:00.000Z',
    ]);
    expect(futureShifted.every((r) => r.type === 'expense' && r.amount === 320)).toBe(true);
  });

  it('preserves cent-remainder amounts on all/future edits when amount is unchanged and overwrites when changed', () => {
    const group = generateInstallmentTransactions({
      amount: 100,
      count: 3,
      mode: 'total',
      startDate: '2026-04-10T12:00:00.000Z',
      type: 'credit',
      description: 'Compra',
      tagId: 'tag-old',
      groupId: 'grp-cents',
      idGenerator: (idx) => `cent-${idx}`,
    });
    expect(group.map((r) => r.amount)).toEqual([33.34, 33.33, 33.33]);

    // Editing tag/card/description from installment 2/3 (33.33) with scope 'all' without changing amount
    const allUnchangedFromSecond = computeUpdatedInstallmentRows({
      groupRows: group,
      editedRowId: 'cent-2',
      scope: 'all',
      patch: {
        amount: 33.33,
        type: 'credit',
        description: 'Compra Atualizada (2/3)',
        date: '2026-05-10T12:00:00.000Z',
        tagId: 'tag-new',
        cardId: 'card-1',
      },
    });
    expect(allUnchangedFromSecond.map((r) => r.amount)).toEqual([33.34, 33.33, 33.33]);
    expect(allUnchangedFromSecond.every((r) => r.tagId === 'tag-new' && r.cardId === 'card-1')).toBe(true);

    // Editing tag/description from installment 1/3 (33.34) with scope 'future' without changing amount
    const futureUnchangedFromFirst = computeUpdatedInstallmentRows({
      groupRows: group,
      editedRowId: 'cent-1',
      scope: 'future',
      patch: {
        amount: 33.34,
        type: 'credit',
        description: 'Compra Futura (1/3)',
        date: '2026-04-10T12:00:00.000Z',
        tagId: 'tag-future',
        cardId: 'card-2',
      },
    });
    expect(futureUnchangedFromFirst.map((r) => r.amount)).toEqual([33.34, 33.33, 33.33]);

    // Explicitly changing amount on installment 2/3 (33.33 -> 45.00) with scope 'all' updates all rows
    const allChangedAmount = computeUpdatedInstallmentRows({
      groupRows: group,
      editedRowId: 'cent-2',
      scope: 'all',
      patch: {
        amount: 45,
        type: 'credit',
        description: 'Compra Reajustada (2/3)',
        date: '2026-05-10T12:00:00.000Z',
        tagId: 'tag-new',
        cardId: 'card-1',
      },
    });
    expect(allChangedAmount.map((r) => r.amount)).toEqual([45, 45, 45]);

    // Explicitly changing amount on installment 2/3 (33.33 -> 40.00) with scope 'future' updates cent-2..3
    const futureChangedAmount = computeUpdatedInstallmentRows({
      groupRows: group,
      editedRowId: 'cent-2',
      scope: 'future',
      patch: {
        amount: 40,
        type: 'credit',
        description: 'Compra Reajustada (2/3)',
        date: '2026-05-10T12:00:00.000Z',
        tagId: 'tag-new',
        cardId: 'card-1',
      },
    });
    expect(futureChangedAmount.map((r) => ({ id: r.id, amount: r.amount }))).toEqual([
      { id: 'cent-2', amount: 40 },
      { id: 'cent-3', amount: 40 },
    ]);
  });
});
