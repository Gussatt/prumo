import { addMonths } from 'date-fns';
import type { Transaction } from '../db/db';
import { toLocalNoonDate, toLocalNoonIso } from './dateKey';

export type InstallmentAmountMode = 'total' | 'per_installment';

export interface InstallmentPlanInput {
  amount: number;
  count: number;
  mode: InstallmentAmountMode;
  startDate: Date | string;
  type: Transaction['type'];
  description: string;
  tagId?: string | null;
  groupId: string;
  idGenerator: (index: number) => string;
}

export interface InstallmentPreview {
  perInstallment: number;
  firstInstallment: number;
  totalAmount: number;
  count: number;
}

/**
 * Compute exact cent-accurate installment breakdown.
 * When splitting a total amount that doesn't divide evenly (e.g. R$ 100,00 / 3),
 * the remainder cents are absorbed by the first installment so the sum is exact.
 */
export function calculateInstallmentPreview(
  amount: number,
  count: number,
  mode: InstallmentAmountMode
): InstallmentPreview {
  const safeCount = Number.isFinite(count)
    ? Math.min(360, Math.max(1, Math.floor(count)))
    : 2;
  const numAmount = Number(amount);
  const safeAmount = Number.isFinite(numAmount) ? Math.max(0, numAmount) : 0;

  if (mode === 'per_installment') {
    const perCents = Math.round(safeAmount * 100);
    const totalCents = perCents * safeCount;
    return {
      perInstallment: perCents / 100,
      firstInstallment: perCents / 100,
      totalAmount: totalCents / 100,
      count: safeCount,
    };
  }

  const totalCents = Math.round(safeAmount * 100);
  const baseCents = Math.floor(totalCents / safeCount);
  const remainderCents = totalCents - baseCents * safeCount;

  return {
    perInstallment: baseCents / 100,
    firstInstallment: (baseCents + remainderCents) / 100,
    totalAmount: totalCents / 100,
    count: safeCount,
  };
}

/**
 * Generate N monthly installment transactions with exact cent totals,
 * month-end clamping via date-fns `addMonths`, and `(i/N)` description labels.
 */
export function generateInstallmentTransactions(input: InstallmentPlanInput): Transaction[] {
  const preview = calculateInstallmentPreview(input.amount, input.count, input.mode);
  const start = toLocalNoonDate(input.startDate);
  if (Number.isNaN(start.getTime())) {
    return [];
  }
  const baseDesc = (input.description || '').trim();
  const result: Transaction[] = [];

  for (let i = 0; i < preview.count; i++) {
    const installmentIndex = i + 1;
    const occDate = i === 0 ? start : addMonths(start, i);
    const amount = i === 0 ? preview.firstInstallment : preview.perInstallment;
    const suffix = `(${installmentIndex}/${preview.count})`;
    const description = baseDesc ? `${baseDesc} ${suffix}` : suffix;

    result.push({
      id: input.idGenerator(installmentIndex),
      amount,
      type: input.type,
      date: toLocalNoonIso(occDate),
      description,
      tagId: input.tagId || '',
      isRecurring: false,
      installmentGroupId: input.groupId,
      installmentIndex,
      installmentTotal: preview.count,
    });
  }

  return result;
}
