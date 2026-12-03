import { describe, it, expect } from 'vitest';
import {
  calculateInstallmentPreview,
  generateInstallmentTransactions,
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
});
