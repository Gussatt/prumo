import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import { getVisibleRowTypes, shouldMountMonthBody } from './ledgerWindow';

type Totals = Record<Transaction['type'], number>;

const ZERO_TOTALS: Totals = {
  income: 0,
  expense: 0,
  daily: 0,
  savings: 0,
  credit: 0,
};

describe('shouldMountMonthBody', () => {
  it('mounts visibleMonthIndex - 1 through visibleMonthIndex + 2', () => {
    expect(shouldMountMonthBody(1, 3, -1)).toBe(false);
    expect(shouldMountMonthBody(2, 3, -1)).toBe(true);
    expect(shouldMountMonthBody(3, 3, -1)).toBe(true);
    expect(shouldMountMonthBody(4, 3, -1)).toBe(true);
    expect(shouldMountMonthBody(5, 3, -1)).toBe(true);
    expect(shouldMountMonthBody(6, 3, -1)).toBe(false);
  });

  it('always mounts todayMonthIndex even when outside the visible window', () => {
    expect(shouldMountMonthBody(0, 5, 0)).toBe(true);
    expect(shouldMountMonthBody(10, 2, 10)).toBe(true);
    expect(shouldMountMonthBody(1, 5, 0)).toBe(false);
  });

  it('does not mount negative month indices when todayMonthIndex is -1', () => {
    expect(shouldMountMonthBody(-1, 5, -1)).toBe(false);
  });
});

describe('getVisibleRowTypes', () => {
  it('returns all 5 types in expanded mode when filter is all', () => {
    expect(
      getVisibleRowTypes({
        filter: 'all',
        compactMode: false,
        totals: ZERO_TOTALS,
        hasVirtualDaily: false,
      })
    ).toEqual(['income', 'expense', 'daily', 'savings', 'credit']);
  });

  it('returns only non-zero or virtual-daily types in compact mode', () => {
    expect(
      getVisibleRowTypes({
        filter: 'all',
        compactMode: true,
        totals: { ...ZERO_TOTALS, income: 1200, credit: 45 },
        hasVirtualDaily: false,
      })
    ).toEqual(['income', 'credit']);
  });

  it('keeps daily when hasVirtualDaily is true even if daily total is 0 or positive', () => {
    expect(
      getVisibleRowTypes({
        filter: 'all',
        compactMode: true,
        totals: ZERO_TOTALS,
        hasVirtualDaily: true,
      })
    ).toEqual(['daily']);

    expect(
      getVisibleRowTypes({
        filter: 'all',
        compactMode: true,
        totals: { ...ZERO_TOTALS, daily: 50 },
        hasVirtualDaily: true,
      })
    ).toEqual(['daily']);
  });

  it('returns [] on all-zero days without virtual daily in compact mode', () => {
    expect(
      getVisibleRowTypes({
        filter: 'all',
        compactMode: true,
        totals: ZERO_TOTALS,
        hasVirtualDaily: false,
      })
    ).toEqual([]);
  });

  it('returns [filter] when filter is not all (both compact and expanded)', () => {
    expect(
      getVisibleRowTypes({
        filter: 'expense',
        compactMode: true,
        totals: ZERO_TOTALS,
        hasVirtualDaily: false,
      })
    ).toEqual(['expense']);

    expect(
      getVisibleRowTypes({
        filter: 'savings',
        compactMode: false,
        totals: ZERO_TOTALS,
        hasVirtualDaily: true,
      })
    ).toEqual(['savings']);
  });
});
