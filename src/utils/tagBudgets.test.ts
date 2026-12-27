import { describe, it, expect } from 'vitest';
import type { Transaction } from '../db/db';
import { toLocalNoonDate } from './dateKey';
import {
  TAG_BUDGETS_CONFIG_KEY,
  parseTagBudgetsConfig,
  serializeTagBudgetsConfig,
  computeTagBudgetsProgress,
} from './tagBudgets';

const makeTx = (overrides: Partial<Transaction>): Transaction => ({
  id: 'tx-1',
  amount: 100,
  type: 'expense',
  date: '2026-05-10T12:00:00.000Z',
  tagId: 'tag-food',
  isRecurring: false,
  description: 'Groceries',
  ...overrides,
});

describe('tagBudgets config helpers', () => {
  it('uses the expected config key', () => {
    expect(TAG_BUDGETS_CONFIG_KEY).toBe('tag_budgets_v1');
  });

  it('parses valid caps, rounds cents, and ignores invalid entries', () => {
    expect(parseTagBudgetsConfig(null)).toEqual({});
    expect(parseTagBudgetsConfig(undefined)).toEqual({});
    expect(parseTagBudgetsConfig('')).toEqual({});
    expect(parseTagBudgetsConfig('not-json')).toEqual({});
    expect(parseTagBudgetsConfig('[100, 200]')).toEqual({});

    const parsed = parseTagBudgetsConfig(
      JSON.stringify({
        'tag-food': 500.126,
        'tag-transport': '250.5',
        'tag-zero': 0,
        'tag-neg': -40,
        'tag-tiny': 0.001,
        'tag-nan': 'abc',
        'tag-bool': true,
        '': 100,
      }),
    );

    expect(parsed).toEqual({
      'tag-food': 500.13,
      'tag-transport': 250.5,
    });
  });

  it('serializes caps with deterministic sorted keys, cent rounding, and filtering', () => {
    const serialized = serializeTagBudgetsConfig({
      'tag-z': 120.556,
      'tag-a': 300,
      'tag-zero': 0,
      'tag-neg': -10,
      'tag-nan': Number.NaN,
      'tag-inf': Number.POSITIVE_INFINITY,
    });

    expect(serialized).toBe('{"tag-a":300,"tag-z":120.56}');
  });
});

describe('computeTagBudgetsProgress', () => {
  const anchorMay = toLocalNoonDate('2026-05-15');

  it('returns empty map when no valid caps are configured', () => {
    const result = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-a': 0, 'tag-b': -50 },
      transactions: [makeTx({ tagId: 'tag-a', amount: 100 })],
      anchorMonth: anchorMay,
    });
    expect(result).toEqual({});
  });

  it('counts only active outflow transactions (expense, daily, credit) in anchorMonth', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'e1', type: 'expense', amount: 120.5, date: '2026-05-02' }),
      makeTx({ id: 'd1', type: 'daily', amount: 30.25, date: '2026-05-10' }),
      makeTx({ id: 'c1', type: 'credit', amount: 49.25, date: '2026-05-31' }),
      // Excluded types
      makeTx({ id: 'i1', type: 'income', amount: 1000, date: '2026-05-05' }),
      makeTx({ id: 's1', type: 'savings', amount: 500, date: '2026-05-06' }),
      // Excluded deleted, virtual, non-positive, other month, untagged
      makeTx({ id: 'del1', type: 'expense', amount: 99, deletedAt: '2026-05-12T00:00:00.000Z' }),
      makeTx({ id: 'virtual-daily-1', type: 'daily', amount: 50, date: '2026-05-15' }),
      makeTx({ id: 'z1', type: 'expense', amount: 0, date: '2026-05-09' }),
      makeTx({ id: 'n1', type: 'expense', amount: -25, date: '2026-05-09' }),
      makeTx({ id: 'apr1', type: 'expense', amount: 300, date: '2026-04-30' }),
      makeTx({ id: 'jun1', type: 'expense', amount: 300, date: '2026-06-01' }),
      makeTx({ id: 'other-tag', type: 'expense', tagId: 'tag-other', amount: 200 }),
    ];

    const result = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-food': 400, 'tag-idle': 150 },
      transactions,
      anchorMonth: anchorMay,
    });

    expect(result['tag-food']).toEqual({
      tagId: 'tag-food',
      monthlyCap: 400,
      spentAmount: 200,
      remainingAmount: 200,
      overAmount: 0,
      ratio: 0.5,
      percent: 50,
      clampedPercent: 50,
      status: 'under',
    });

    expect(result['tag-idle']).toEqual({
      tagId: 'tag-idle',
      monthlyCap: 150,
      spentAmount: 0,
      remainingAmount: 150,
      overAmount: 0,
      ratio: 0,
      percent: 0,
      clampedPercent: 0,
      status: 'under',
    });
  });

  it('expands monthly recurring transactions inside anchorMonth', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'rec-rent',
        type: 'expense',
        tagId: 'tag-home',
        amount: 900,
        date: '2026-02-05',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'rec-ended',
        type: 'expense',
        tagId: 'tag-home',
        amount: 200,
        date: '2026-02-10',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 2, // Only Feb and Mar
      }),
    ];

    const result = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-home': 1000 },
      transactions,
      anchorMonth: anchorMay,
    });

    expect(result['tag-home']).toEqual({
      tagId: 'tag-home',
      monthlyCap: 1000,
      spentAmount: 900,
      remainingAmount: 100,
      overAmount: 0,
      ratio: 0.9,
      percent: 90,
      clampedPercent: 90,
      status: 'warning',
    });
  });

  it('classifies under (< 80%), warning (>= 80% and <= 100%), and over (> 100%) with cent precision', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'u1', tagId: 'tag-under', amount: 79.99, date: '2026-05-01' }),
      makeTx({ id: 'w1', tagId: 'tag-warn-80', amount: 80, date: '2026-05-01' }),
      makeTx({ id: 'w2', tagId: 'tag-warn-100', amount: 33.33, date: '2026-05-01' }),
      makeTx({ id: 'w3', tagId: 'tag-warn-100', amount: 66.67, date: '2026-05-02' }),
      makeTx({ id: 'o1', tagId: 'tag-over-cent', amount: 100.01, date: '2026-05-01' }),
      makeTx({ id: 'o2', tagId: 'tag-over-big', amount: 0.1, date: '2026-05-01' }),
      makeTx({ id: 'o3', tagId: 'tag-over-big', amount: 124.9, date: '2026-05-02' }),
    ];

    const result = computeTagBudgetsProgress({
      budgetsByTagId: {
        'tag-under': 100,
        'tag-warn-80': 100,
        'tag-warn-100': 100,
        'tag-over-cent': 100,
        'tag-over-big': 100,
      },
      transactions,
      anchorMonth: anchorMay,
    });

    expect(result['tag-under'].status).toBe('under');
    expect(result['tag-under'].remainingAmount).toBe(20.01);

    expect(result['tag-warn-80'].status).toBe('warning');
    expect(result['tag-warn-80'].percent).toBe(80);
    expect(result['tag-warn-80'].clampedPercent).toBe(80);

    expect(result['tag-warn-100'].status).toBe('warning');
    expect(result['tag-warn-100'].spentAmount).toBe(100);
    expect(result['tag-warn-100'].remainingAmount).toBe(0);
    expect(result['tag-warn-100'].overAmount).toBe(0);
    expect(result['tag-warn-100'].percent).toBe(100);

    expect(result['tag-over-cent'].status).toBe('over');
    expect(result['tag-over-cent'].overAmount).toBe(0.01);
    expect(result['tag-over-cent'].remainingAmount).toBe(0);
    expect(result['tag-over-cent'].clampedPercent).toBe(100);

    expect(result['tag-over-big'].status).toBe('over');
    expect(result['tag-over-big'].spentAmount).toBe(125);
    expect(result['tag-over-big'].overAmount).toBe(25);
    expect(result['tag-over-big'].remainingAmount).toBe(0);
    expect(result['tag-over-big'].percent).toBe(125);
    expect(result['tag-over-big'].clampedPercent).toBe(100);
    expect(result['tag-over-big'].ratio).toBe(1.25);
  });
});
