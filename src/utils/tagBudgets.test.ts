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

  it('parses valid caps, rounds cents, and ignores malformed JSON and invalid values', () => {
    expect(parseTagBudgetsConfig(null)).toEqual({});
    expect(parseTagBudgetsConfig(undefined)).toEqual({});
    expect(parseTagBudgetsConfig('')).toEqual({});
    expect(parseTagBudgetsConfig('not-json')).toEqual({});
    expect(parseTagBudgetsConfig('{"tag-food":')).toEqual({});
    expect(parseTagBudgetsConfig('[100, 200]')).toEqual({});
    expect(parseTagBudgetsConfig('123')).toEqual({});
    expect(parseTagBudgetsConfig('"hello"')).toEqual({});
    expect(parseTagBudgetsConfig('true')).toEqual({});
    expect(parseTagBudgetsConfig('null')).toEqual({});

    const parsed = parseTagBudgetsConfig(
      JSON.stringify({
        'tag-food': 500.126,
        'tag-transport': '250.5',
        'tag-spaced': ' 99.99 ',
        'tag-zero': 0,
        'tag-neg-zero': -0,
        'tag-neg': -40,
        'tag-neg-str': '-10.50',
        'tag-tiny': 0.001,
        'tag-tiny-4': 0.004,
        'tag-overflow': 1e308,
        'tag-unsafe': 1e16,
        'tag-nan': 'abc',
        'tag-blank': '   ',
        'tag-bool': true,
        'tag-null': null,
        'tag-obj': { value: 50 },
        'tag-arr': [50],
        '': 100,
        '   ': 200,
      }),
    );

    expect(parsed).toEqual({
      'tag-food': 500.13,
      'tag-transport': 250.5,
      'tag-spaced': 99.99,
    });
  });

  it('ignores prototype keys during parseTagBudgetsConfig without polluting Object.prototype', () => {
    const raw =
      '{"__proto__":500,"constructor":200,"prototype":300,"tag-safe":150.25}';
    const parsed = parseTagBudgetsConfig(raw);

    expect(parsed).toEqual({ 'tag-safe': 150.25 });
    expect(Object.prototype.hasOwnProperty.call(parsed, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(parsed, 'prototype')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(parsed.constructor).toBe(Object);
  });

  it('serializes caps with deterministic sorted keys, cent rounding, and filtering', () => {
    const input: Record<string, number> = {
      'tag-z': 120.556,
      'tag-m': 50,
      'tag-a': 300,
      'tag-zero': 0,
      'tag-neg-zero': -0,
      'tag-neg': -10,
      'tag-tiny': 0.004,
      'tag-nan': Number.NaN,
      'tag-inf': Number.POSITIVE_INFINITY,
      'tag-neg-inf': Number.NEGATIVE_INFINITY,
      'tag-overflow': 1e308,
      'tag-unsafe': 1e16,
      '   ': 100,
      constructor: 200,
      prototype: 300,
    };
    Object.defineProperty(input, '__proto__', {
      value: 400,
      enumerable: true,
    });

    const serialized = serializeTagBudgetsConfig(input);
    expect(serialized).toBe('{"tag-a":300,"tag-m":50,"tag-z":120.56}');
    expect(parseTagBudgetsConfig(serialized)).toEqual({
      'tag-a': 300,
      'tag-m': 50,
      'tag-z': 120.56,
    });
    expect(serializeTagBudgetsConfig(null as unknown as Record<string, number>)).toBe('{}');
    expect(serializeTagBudgetsConfig([] as unknown as Record<string, number>)).toBe('{}');
  });
});

describe('computeTagBudgetsProgress', () => {
  const anchorMay = toLocalNoonDate('2026-05-15');

  it('returns empty map when no valid caps are configured', () => {
    const result = computeTagBudgetsProgress({
      budgetsByTagId: {
        'tag-a': 0,
        'tag-b': -50,
        'tag-c': Number.POSITIVE_INFINITY,
        'tag-d': 1e308,
        constructor: 100,
        prototype: 100,
      },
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
      // Excluded deleted tombstones, virtual rows, non-positive, untagged, other tag
      makeTx({ id: 'del1', type: 'expense', amount: 99, deletedAt: '2026-05-12T00:00:00.000Z' }),
      makeTx({ id: 'virtual-daily-1', type: 'daily', amount: 50, date: '2026-05-15' }),
      makeTx({ id: 'virtual-rec-1', type: 'expense', amount: 75, date: '2026-05-15' }),
      makeTx({ id: 'z1', type: 'expense', amount: 0, date: '2026-05-09' }),
      makeTx({ id: 'n1', type: 'expense', amount: -25, date: '2026-05-09' }),
      makeTx({ id: 'untagged', type: 'expense', tagId: '', amount: 80 }),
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

  it('respects timezone-safe month boundaries and leap-year February dates', () => {
    const mayTxs: Transaction[] = [
      makeTx({ id: 'apr-late', amount: 300, date: '2026-04-30T23:59:59.000Z' }),
      makeTx({ id: 'may-early', amount: 40, date: '2026-05-01T00:00:00.000Z' }),
      makeTx({ id: 'may-late', amount: 60, date: '2026-05-31T23:59:59.000Z' }),
      makeTx({ id: 'jun-early', amount: 500, date: '2026-06-01T00:00:00.000Z' }),
    ];

    const mayResult = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-food': 200 },
      transactions: mayTxs,
      anchorMonth: toLocalNoonDate('2026-05-31'),
    });
    expect(mayResult['tag-food'].spentAmount).toBe(100);
    expect(mayResult['tag-food'].remainingAmount).toBe(100);
    expect(mayResult['tag-food'].status).toBe('under');

    const leapTxs: Transaction[] = [
      makeTx({ id: 'feb-29', amount: 85, date: '2024-02-29T00:00:00.000Z' }),
      makeTx({ id: 'mar-01', amount: 40, date: '2024-03-01T00:00:00.000Z' }),
    ];
    const leapResult = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-food': 100 },
      transactions: leapTxs,
      anchorMonth: toLocalNoonDate('2024-02-01'),
    });
    expect(leapResult['tag-food'].spentAmount).toBe(85);
    expect(leapResult['tag-food'].status).toBe('warning');
  });

  it('expands monthly and weekly recurring transactions cleanly within anchorMonth', () => {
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
      makeTx({
        id: 'rec-deleted',
        type: 'expense',
        tagId: 'tag-home',
        amount: 500,
        date: '2026-02-01',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        deletedAt: '2026-04-01T00:00:00.000Z',
      }),
      makeTx({
        id: 'rec-future',
        type: 'expense',
        tagId: 'tag-home',
        amount: 400,
        date: '2026-06-01',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'rec-weekly',
        type: 'daily',
        tagId: 'tag-coffee',
        amount: 25,
        date: '2026-05-04',
        isRecurring: true,
        recurringFrequency: 'weekly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'rec-jan31',
        type: 'expense',
        tagId: 'tag-bill',
        amount: 50,
        date: '2026-01-31',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
    ];

    const mayResult = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-home': 1000, 'tag-coffee': 100 },
      transactions,
      anchorMonth: anchorMay,
    });

    expect(mayResult['tag-home']).toEqual({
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

    // Weekly on May 4, 11, 18, 25 -> 4 occurrences * 25 = 100
    expect(mayResult['tag-coffee'].spentAmount).toBe(100);
    expect(mayResult['tag-coffee'].status).toBe('warning');
    expect(mayResult['tag-coffee'].percent).toBe(100);

    // Jan 31 monthly recurrence clamps into Feb 28 in non-leap year 2026
    const febResult = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-bill': 100 },
      transactions,
      anchorMonth: toLocalNoonDate('2026-02-15'),
    });
    expect(febResult['tag-bill'].spentAmount).toBe(50);
    expect(febResult['tag-bill'].status).toBe('under');
  });

  it('does not collide with Object.prototype keys in transaction tagIds', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'proto-1', tagId: 'toString', amount: 50, date: '2026-05-05' }),
      makeTx({ id: 'proto-2', tagId: 'constructor', amount: 50, date: '2026-05-06' }),
      makeTx({ id: 'proto-3', tagId: '__proto__', amount: 50, date: '2026-05-07' }),
      makeTx({ id: 'ok-1', tagId: 'tag-food', amount: 25, date: '2026-05-08' }),
    ];

    const resultWithoutProtoCap = computeTagBudgetsProgress({
      budgetsByTagId: { 'tag-food': 100 },
      transactions,
      anchorMonth: anchorMay,
    });
    expect(resultWithoutProtoCap['tag-food'].spentAmount).toBe(25);
    expect(Object.keys(resultWithoutProtoCap)).toEqual(['tag-food']);

    const resultWithToStringCap = computeTagBudgetsProgress({
      budgetsByTagId: { toString: 100, constructor: 100 },
      transactions,
      anchorMonth: anchorMay,
    });
    expect(Object.prototype.hasOwnProperty.call(resultWithToStringCap, 'toString')).toBe(true);
    expect(resultWithToStringCap['toString'].spentAmount).toBe(50);
    expect(Object.prototype.hasOwnProperty.call(resultWithToStringCap, 'constructor')).toBe(false);
  });

  it('classifies 0%, 79.9%, 80.0%, 100.0%, and 100.01% boundaries with exact cent precision', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'u-799', tagId: 'tag-under-799', amount: 79.9, date: '2026-05-01' }),
      makeTx({ id: 'u-7999', tagId: 'tag-under-7999', amount: 79.99, date: '2026-05-01' }),
      makeTx({ id: 'w-80', tagId: 'tag-warn-80', amount: 80, date: '2026-05-01' }),
      makeTx({ id: 'w-small-u', tagId: 'tag-small-under', amount: 2.39, date: '2026-05-01' }),
      makeTx({ id: 'w-small-w', tagId: 'tag-small-warn', amount: 2.4, date: '2026-05-01' }),
      makeTx({ id: 'w-100-a', tagId: 'tag-warn-100', amount: 33.33, date: '2026-05-01' }),
      makeTx({ id: 'w-100-b', tagId: 'tag-warn-100', amount: 66.67, date: '2026-05-02' }),
      makeTx({ id: 'fp-a', tagId: 'tag-fp', amount: 0.1, date: '2026-05-01' }),
      makeTx({ id: 'fp-b', tagId: 'tag-fp', amount: 0.2, date: '2026-05-02' }),
      makeTx({ id: 'o-cent', tagId: 'tag-over-cent', amount: 100.01, date: '2026-05-01' }),
      makeTx({ id: 'o-big-a', tagId: 'tag-over-big', amount: 0.1, date: '2026-05-01' }),
      makeTx({ id: 'o-big-b', tagId: 'tag-over-big', amount: 124.9, date: '2026-05-02' }),
    ];

    const result = computeTagBudgetsProgress({
      budgetsByTagId: {
        'tag-zero': 100,
        'tag-under-799': 100,
        'tag-under-7999': 100,
        'tag-warn-80': 100,
        'tag-small-under': 3,
        'tag-small-warn': 3,
        'tag-warn-100': 100,
        'tag-fp': 0.3,
        'tag-over-cent': 100,
        'tag-over-big': 100,
      },
      transactions,
      anchorMonth: anchorMay,
    });

    expect(result['tag-zero']).toEqual({
      tagId: 'tag-zero',
      monthlyCap: 100,
      spentAmount: 0,
      remainingAmount: 100,
      overAmount: 0,
      ratio: 0,
      percent: 0,
      clampedPercent: 0,
      status: 'under',
    });

    expect(result['tag-under-799'].status).toBe('under');
    expect(result['tag-under-799'].ratio).toBeCloseTo(0.799, 6);
    expect(result['tag-under-799'].remainingAmount).toBe(20.1);
    expect(result['tag-under-799'].overAmount).toBe(0);

    expect(result['tag-under-7999'].status).toBe('under');
    expect(result['tag-under-7999'].remainingAmount).toBe(20.01);

    expect(result['tag-warn-80'].status).toBe('warning');
    expect(result['tag-warn-80'].percent).toBe(80);
    expect(result['tag-warn-80'].clampedPercent).toBe(80);
    expect(result['tag-warn-80'].remainingAmount).toBe(20);

    expect(result['tag-small-under'].status).toBe('under');
    expect(result['tag-small-warn'].status).toBe('warning');

    expect(result['tag-warn-100'].status).toBe('warning');
    expect(result['tag-warn-100'].spentAmount).toBe(100);
    expect(result['tag-warn-100'].remainingAmount).toBe(0);
    expect(result['tag-warn-100'].overAmount).toBe(0);
    expect(result['tag-warn-100'].percent).toBe(100);

    expect(result['tag-fp'].status).toBe('warning');
    expect(result['tag-fp'].spentAmount).toBe(0.3);
    expect(result['tag-fp'].remainingAmount).toBe(0);
    expect(result['tag-fp'].overAmount).toBe(0);

    expect(result['tag-over-cent'].status).toBe('over');
    expect(result['tag-over-cent'].spentAmount).toBe(100.01);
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
