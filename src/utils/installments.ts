import { addMonths } from 'date-fns';
import type { Transaction } from '../db/db';
import { getDateKey, toLocalNoonDate, toLocalNoonIso } from './dateKey';

export type InstallmentAmountMode = 'total' | 'per_installment';
export type InstallmentEditScope = 'single' | 'future' | 'all';

export interface InstallmentRowPatch {
  amount: number;
  type: Transaction['type'];
  description: string;
  date: Date | string;
  tagId: string | null;
  cardId: string | null;
}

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

/**
 * Strip a trailing `(i/N)` suffix from an installment description so base descriptions
 * can be cleanly rewritten across sibling installments without doubling `(2/6) (3/6)`.
 */
export function stripInstallmentSuffix(description: string): string {
  return (description || '').replace(/\s*\(\d+\/\d+\)\s*$/, '').trim();
}

export function formatInstallmentDescription(
  baseDescription: string,
  index: number,
  total: number
): string {
  const clean = stripInstallmentSuffix(baseDescription);
  const suffix = `(${index}/${total})`;
  return clean ? `${clean} ${suffix}` : suffix;
}

/**
 * Compute updated transaction rows for an installment group edit (`single` | `future` | `all`).
 * Preserves month-end clamped dates on sibling rows when the edited row's calendar date was not changed;
 * when the edited row's date WAS changed, shifts targeted sibling rows monthly from the new date.
 * Likewise preserves each row's individual cent-accurate amount on `'all' | 'future'` edits when
 * the edited row's amount was not modified.
 */
export function computeUpdatedInstallmentRows(params: {
  groupRows: Transaction[];
  editedRowId: string;
  scope: InstallmentEditScope;
  patch: InstallmentRowPatch;
}): Transaction[] {
  const { groupRows, editedRowId, scope, patch } = params;
  const targetRow = groupRows.find((r) => r.id === editedRowId);
  if (!targetRow) return [];

  const editedDate = toLocalNoonDate(patch.date);
  if (Number.isNaN(editedDate.getTime())) return [];

  const sorted = [...groupRows].sort(
    (a, b) => (a.installmentIndex ?? 0) - (b.installmentIndex ?? 0)
  );
  const targetIdx = targetRow.installmentIndex ?? 1;
  const totalCount = targetRow.installmentTotal ?? sorted.length;
  const dateChanged = getDateKey(editedDate) !== getDateKey(targetRow.date);
  const amountChanged =
    Math.round(patch.amount * 100) !== Math.round(Number(targetRow.amount) * 100);

  if (scope === 'single') {
    const desc =
      targetRow.installmentIndex && targetRow.installmentTotal
        ? formatInstallmentDescription(
            patch.description,
            targetRow.installmentIndex,
            targetRow.installmentTotal
          )
        : (patch.description || '').trim();

    return [
      {
        ...targetRow,
        amount: patch.amount,
        type: patch.type,
        description: desc,
        date: toLocalNoonIso(editedDate),
        tagId: patch.tagId || '',
        cardId: patch.cardId ?? null,
        isRecurring: false,
      },
    ];
  }

  const targeted =
    scope === 'all'
      ? sorted
      : sorted.filter((row) => {
          if (row.installmentIndex != null && targetRow.installmentIndex != null) {
            return row.installmentIndex >= targetRow.installmentIndex;
          }
          return toLocalNoonDate(row.date).getTime() >= toLocalNoonDate(targetRow.date).getTime();
        });

  return targeted.map((row) => {
    const rowIdx = row.installmentIndex ?? targetIdx;
    const rowTotal = row.installmentTotal ?? totalCount;
    const nextDate = dateChanged
      ? toLocalNoonIso(addMonths(editedDate, rowIdx - targetIdx))
      : toLocalNoonIso(row.date);

    return {
      ...row,
      amount: amountChanged ? patch.amount : Number(row.amount),
      type: patch.type,
      description: formatInstallmentDescription(patch.description, rowIdx, rowTotal),
      date: nextDate,
      tagId: patch.tagId || '',
      cardId: patch.cardId ?? null,
      isRecurring: false,
    };
  });
}
