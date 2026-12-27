import { addDays } from 'date-fns';
import type { Transaction } from '../db/db';
import { toLocalNoonDate, toLocalNoonIso } from './dateKey';
import type { ExpandedTransaction } from './recurrence';

export type BatchTxType = Transaction['type'];

export interface BatchRowUpdate {
  id: string;
  tagId: string | null;
  type: BatchTxType;
  cardId: string | null;
  date: string;
}

export type BatchTransactionSnapshotRow = BatchRowUpdate;

export interface BatchSelectionSummary {
  selectedIds: string[];
  count: number;
  totalAmount: number;
  netAmount: number;
  incomeTotal: number;
  expenseTotal: number;
  hasRecurring: boolean;
  recurringCount: number;
  hasInstallments: boolean;
  hasPartialInstallments: boolean;
  partialInstallmentCount: number;
}

export interface BatchPlanResult {
  updates: BatchRowUpdate[];
  beforeSnapshot: BatchTransactionSnapshotRow[];
}

export type BatchSelectableItem =
  | string
  | Pick<ExpandedTransaction, 'id' | 'sourceId' | 'deletedAt'>
  | (Pick<Transaction, 'id' | 'deletedAt'> & { sourceId?: string });

function isValidRealId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  const trimmed = id.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('virtual-')) return false;
  if (trimmed.includes('__occ_')) return false;
  return true;
}

function serializeRawDate(value: Date | string): string {
  if (typeof value === 'string') return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString();
  }
  return '';
}

function toSnapshotRow(row: Transaction): BatchTransactionSnapshotRow {
  return {
    id: row.id,
    tagId: row.tagId || null,
    type: row.type,
    cardId: row.cardId ?? null,
    date: serializeRawDate(row.date),
  };
}

function resolveTargetRows(
  allTransactions: ReadonlyArray<Transaction>,
  sourceIds: Iterable<string>
): Transaction[] {
  const uniqueIds = new Set<string>();
  for (const rawId of sourceIds) {
    if (isValidRealId(rawId)) {
      uniqueIds.add(rawId.trim());
    }
  }
  if (uniqueIds.size === 0) return [];

  const byId = new Map<string, Transaction>();
  for (const row of allTransactions) {
    if (!row || row.deletedAt != null) continue;
    if (!isValidRealId(row.id)) continue;
    if (uniqueIds.has(row.id) && !byId.has(row.id)) {
      byId.set(row.id, row);
    }
  }

  const resolved: Transaction[] = [];
  for (const id of uniqueIds) {
    const row = byId.get(id);
    if (row) resolved.push(row);
  }
  return resolved;
}

/**
 * Extract unique, non-deleted, non-synthetic database transaction IDs (`sourceId`)
 * from expanded ledger items or raw transaction IDs.
 */
export function extractRealSourceIds(items: ReadonlyArray<BatchSelectableItem>): string[] {
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item === 'string') {
      if (isValidRealId(item)) {
        seen.add(item.trim());
      }
      continue;
    }
    if (!item || item.deletedAt != null) continue;
    if (typeof item.id === 'string' && item.id.trim().startsWith('virtual-')) continue;
    const candidate = item.sourceId || item.id;
    if (isValidRealId(candidate)) {
      seen.add(candidate.trim());
    }
  }
  return Array.from(seen);
}

/**
 * Summarize the currently selected real transactions against the raw transaction list,
 * computing cent-accurate totals and detecting recurring or partial installment selections.
 */
export function summarizeBatchSelection(
  allTransactions: ReadonlyArray<Transaction>,
  sourceIds: Iterable<string>
): BatchSelectionSummary {
  const targets = resolveTargetRows(allTransactions, sourceIds);
  if (targets.length === 0) {
    return {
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
  }

  const activeByGroup = new Map<string, number>();
  const seenActiveIds = new Set<string>();
  for (const row of allTransactions) {
    if (!row || row.deletedAt != null || !isValidRealId(row.id)) continue;
    if (seenActiveIds.has(row.id)) continue;
    seenActiveIds.add(row.id);
    if (row.installmentGroupId) {
      activeByGroup.set(
        row.installmentGroupId,
        (activeByGroup.get(row.installmentGroupId) ?? 0) + 1
      );
    }
  }

  const selectedByGroup = new Map<string, number>();
  let incomeCents = 0;
  let outflowCents = 0;
  let recurringCount = 0;
  let installmentRowCount = 0;

  for (const row of targets) {
    const rawAmount = Number(row.amount);
    const cents = Number.isFinite(rawAmount) ? Math.round(rawAmount * 100) : 0;
    if (row.type === 'income') {
      incomeCents += cents;
    } else {
      outflowCents += cents;
    }
    if (row.isRecurring) {
      recurringCount += 1;
    }
    if (row.installmentGroupId) {
      installmentRowCount += 1;
      selectedByGroup.set(
        row.installmentGroupId,
        (selectedByGroup.get(row.installmentGroupId) ?? 0) + 1
      );
    }
  }

  let partialInstallmentCount = 0;
  for (const [groupId, selectedCount] of selectedByGroup.entries()) {
    const totalActive = activeByGroup.get(groupId) ?? selectedCount;
    if (selectedCount < totalActive) {
      partialInstallmentCount += selectedCount;
    }
  }

  const totalCents = incomeCents + outflowCents;
  const netCents = incomeCents - outflowCents;

  return {
    selectedIds: targets.map((r) => r.id),
    count: targets.length,
    totalAmount: totalCents === 0 ? 0 : totalCents / 100,
    netAmount: netCents === 0 ? 0 : netCents / 100,
    incomeTotal: incomeCents === 0 ? 0 : incomeCents / 100,
    expenseTotal: outflowCents === 0 ? 0 : outflowCents / 100,
    hasRecurring: recurringCount > 0,
    recurringCount,
    hasInstallments: installmentRowCount > 0,
    hasPartialInstallments: partialInstallmentCount > 0,
    partialInstallmentCount,
  };
}

/**
 * Plan a batch tag assignment (or tag removal when `tagId` is empty/null)
 * while preserving each row's type, cardId, and exact raw date.
 */
export function planBatchAssignTag(
  allTransactions: ReadonlyArray<Transaction>,
  sourceIds: Iterable<string>,
  tagId: string | null | undefined
): BatchPlanResult {
  const targets = resolveTargetRows(allTransactions, sourceIds);
  const normalizedTagId = typeof tagId === 'string' && tagId.trim() ? tagId.trim() : null;
  const updates: BatchRowUpdate[] = [];
  const beforeSnapshot: BatchTransactionSnapshotRow[] = [];

  for (const row of targets) {
    const snap = toSnapshotRow(row);
    beforeSnapshot.push(snap);
    updates.push({
      ...snap,
      tagId: normalizedTagId,
    });
  }

  return { updates, beforeSnapshot };
}

/**
 * Plan a batch transaction type change.
 * Clears `cardId` when `nextType !== 'credit'`, preserves `row.cardId ?? null` when `'credit'`,
 * and records original `cardId` in `beforeSnapshot` for lossless Undo.
 */
export function planBatchChangeType(
  allTransactions: ReadonlyArray<Transaction>,
  sourceIds: Iterable<string>,
  nextType: BatchTxType
): BatchPlanResult {
  const targets = resolveTargetRows(allTransactions, sourceIds);
  const updates: BatchRowUpdate[] = [];
  const beforeSnapshot: BatchTransactionSnapshotRow[] = [];

  for (const row of targets) {
    const snap = toSnapshotRow(row);
    beforeSnapshot.push(snap);
    updates.push({
      ...snap,
      type: nextType,
      cardId: nextType === 'credit' ? (row.cardId ?? null) : null,
    });
  }

  return { updates, beforeSnapshot };
}

/**
 * Plan a batch date shift by `deltaDays` (truncated integer in [-365, 365], excluding 0).
 * Shifts each selected row independently using timezone-safe local noon dates.
 */
export function planBatchShiftDate(
  allTransactions: ReadonlyArray<Transaction>,
  sourceIds: Iterable<string>,
  deltaDays: number
): BatchPlanResult {
  if (!Number.isFinite(deltaDays)) {
    return { updates: [], beforeSnapshot: [] };
  }
  const delta = Math.trunc(deltaDays);
  if (delta === 0 || delta < -365 || delta > 365) {
    return { updates: [], beforeSnapshot: [] };
  }

  const targets = resolveTargetRows(allTransactions, sourceIds);
  const updates: BatchRowUpdate[] = [];
  const beforeSnapshot: BatchTransactionSnapshotRow[] = [];

  for (const row of targets) {
    const localNoon = toLocalNoonDate(row.date);
    if (Number.isNaN(localNoon.getTime())) continue;
    const shiftedDate = toLocalNoonIso(addDays(localNoon, delta));
    if (!shiftedDate) continue;

    const snap = toSnapshotRow(row);
    beforeSnapshot.push(snap);
    updates.push({
      ...snap,
      date: shiftedDate,
    });
  }

  return { updates, beforeSnapshot };
}
