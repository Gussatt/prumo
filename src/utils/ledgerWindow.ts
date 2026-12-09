import type { Transaction } from '../db/db';

const ALL_ROW_TYPES: readonly Transaction['type'][] = [
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
];

export function shouldMountMonthBody(
  monthIndex: number,
  visibleMonthIndex: number,
  todayMonthIndex: number
): boolean {
  if (monthIndex < 0) return false;
  return (
    (monthIndex >= visibleMonthIndex - 1 && monthIndex <= visibleMonthIndex + 2) ||
    (todayMonthIndex >= 0 && monthIndex === todayMonthIndex)
  );
}

export function getVisibleRowTypes(params: {
  filter: string;
  compactMode: boolean;
  totals: Record<Transaction['type'], number>;
  hasVirtualDaily: boolean;
}): Transaction['type'][] {
  const { filter, compactMode, totals, hasVirtualDaily } = params;
  if (filter !== 'all') {
    return [filter as Transaction['type']];
  }
  if (!compactMode) {
    return [...ALL_ROW_TYPES];
  }
  return ALL_ROW_TYPES.filter(
    (type) => totals[type] !== 0 || (type === 'daily' && hasVirtualDaily)
  );
}
