import { describe, it, expect } from 'vitest';
import type { Transaction } from '../db/db';
import { toLocalNoonDate } from './dateKey';
import {
  TAG_BUDGETS_CONFIG_KEY,
  parseTagBudgetsConfig,
  serializeTagBudgetsConfig,
  computeTagBudgetsProgress,
  roundSuggestedBudgetCap,
  computeSuggestedTagBudgetCap,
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

describe('roundSuggestedBudgetCap', () => {
  it('returns 0 for non-finite, non-positive, and unsafe-cent overflowing inputs', () => {
    expect(roundSuggestedBudgetCap(0)).toBe(0);
    expect(roundSuggestedBudgetCap(-0)).toBe(0);
    expect(roundSuggestedBudgetCap(-100)).toBe(0);
    expect(roundSuggestedBudgetCap(Number.NaN)).toBe(0);
    expect(roundSuggestedBudgetCap(Number.POSITIVE_INFINITY)).toBe(0);
    expect(roundSuggestedBudgetCap(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(roundSuggestedBudgetCap(1e16)).toBe(0);
    expect(roundSuggestedBudgetCap(1e308)).toBe(0);
    expect(roundSuggestedBudgetCap(Number.MAX_SAFE_INTEGER)).toBe(0);
    // Rounds up to 90071992547450, whose * 100 exceeds Number.MAX_SAFE_INTEGER
    expect(roundSuggestedBudgetCap(90071992547425)).toBe(0);
    // Largest safe-cent value rounds down to 90071992547400 (still safe in cents)
    expect(roundSuggestedBudgetCap(90071992547409.9)).toBe(90071992547400);
  });

  it('rounds deterministically across all magnitude brackets with a minimum of 5', () => {
    // < 50 -> nearest 5, floor 5
    expect(roundSuggestedBudgetCap(0.001)).toBe(5);
    expect(roundSuggestedBudgetCap(0.01)).toBe(5);
    expect(roundSuggestedBudgetCap(2.49)).toBe(5);
    expect(roundSuggestedBudgetCap(7.4)).toBe(5);
    expect(roundSuggestedBudgetCap(7.5)).toBe(10);
    expect(roundSuggestedBudgetCap(47.4)).toBe(45);
    expect(roundSuggestedBudgetCap(47.5)).toBe(50);

    // 50..500 -> nearest 10
    expect(roundSuggestedBudgetCap(50)).toBe(50);
    expect(roundSuggestedBudgetCap(54)).toBe(50);
    expect(roundSuggestedBudgetCap(55)).toBe(60);
    expect(roundSuggestedBudgetCap(243.5)).toBe(240);
    expect(roundSuggestedBudgetCap(496)).toBe(500);
    expect(roundSuggestedBudgetCap(500)).toBe(500);

    // 500..2000 -> nearest 25
    expect(roundSuggestedBudgetCap(501)).toBe(500);
    expect(roundSuggestedBudgetCap(513)).toBe(525);
    expect(roundSuggestedBudgetCap(1240)).toBe(1250);
    expect(roundSuggestedBudgetCap(2000)).toBe(2000);

    // > 2000 -> nearest 50
    expect(roundSuggestedBudgetCap(2001)).toBe(2000);
    expect(roundSuggestedBudgetCap(2026)).toBe(2050);
    expect(roundSuggestedBudgetCap(3480)).toBe(3500);
  });
});

describe('computeSuggestedTagBudgetCap', () => {
  const anchorMay = toLocalNoonDate('2026-05-15');

  it('rejects empty, blank, and prototype-polluting tagIds', () => {
    const txs = [makeTx({ tagId: 'tag-food', amount: 200, date: '2026-04-10' })];
    expect(computeSuggestedTagBudgetCap({ tagId: '', transactions: txs, anchorMonth: anchorMay })).toBeNull();
    expect(computeSuggestedTagBudgetCap({ tagId: '   ', transactions: txs, anchorMonth: anchorMay })).toBeNull();
    expect(computeSuggestedTagBudgetCap({ tagId: '__proto__', transactions: txs, anchorMonth: anchorMay })).toBeNull();
    expect(computeSuggestedTagBudgetCap({ tagId: 'constructor', transactions: txs, anchorMonth: anchorMay })).toBeNull();
    expect(computeSuggestedTagBudgetCap({ tagId: 'prototype', transactions: txs, anchorMonth: anchorMay })).toBeNull();
  });

  it('returns null when only excluded transactions exist', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'inc', type: 'income', amount: 500, date: '2026-04-10' }),
      makeTx({ id: 'sav', type: 'savings', amount: 400, date: '2026-04-11' }),
      makeTx({ id: 'del', type: 'expense', amount: 300, date: '2026-04-12', deletedAt: '2026-04-13T00:00:00.000Z' }),
      makeTx({ id: 'virtual-1', type: 'daily', amount: 250, date: '2026-04-12' }),
      makeTx({ id: 'zero', type: 'expense', amount: 0, date: '2026-04-12' }),
      makeTx({ id: 'neg', type: 'expense', amount: -40, date: '2026-04-12' }),
      makeTx({ id: 'other', type: 'expense', tagId: 'tag-other', amount: 300, date: '2026-04-12' }),
      makeTx({ id: 'future', type: 'expense', amount: 300, date: '2026-06-12' }),
      makeTx({ id: 'too-old', type: 'expense', amount: 300, date: '2026-01-12' }),
    ];

    expect(
      computeSuggestedTagBudgetCap({
        tagId: 'tag-food',
        transactions: txs,
        anchorMonth: anchorMay,
      }),
    ).toBeNull();
  });

  it('averages the 3 completed months preceding anchorMonth and ignores current month when prior spend exists', () => {
    const txs: Transaction[] = [
      // Outside 3-month window (Jan 2026) -> ignored
      makeTx({ id: 'jan', type: 'expense', amount: 1000, date: '2026-01-15' }),
      // Feb 2026: 120.50 + 79.50 = 200
      makeTx({ id: 'feb-1', type: 'expense', amount: 120.5, date: '2026-02-05' }),
      makeTx({ id: 'feb-2', type: 'daily', amount: 79.5, date: '2026-02-20' }),
      // Mar 2026: 310
      makeTx({ id: 'mar-1', type: 'credit', amount: 310, date: '2026-03-10' }),
      // Apr 2026: 250
      makeTx({ id: 'apr-1', type: 'expense', amount: 250, date: '2026-04-22' }),
      // Current month May 2026: 9999 -> must NOT be included since prior months have spend
      makeTx({ id: 'may-1', type: 'expense', amount: 9999, date: '2026-05-03' }),
    ];

    const suggestion = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: txs,
      anchorMonth: anchorMay,
    });

    // (200 + 310 + 250) / 3 = 253.333... -> monthlyAverage = 253.33 -> nearest 10 = 250
    expect(suggestion).toEqual({
      tagId: 'tag-food',
      suggestedCap: 250,
      monthlyAverage: 253.33,
      monthsWithSpend: 3,
      windowMonths: 3,
    });
  });

  it('divides only by monthsWithSpend when some prior months had zero spend', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'feb', type: 'expense', amount: 100, date: '2026-02-10' }),
      // Mar has 0 spend
      makeTx({ id: 'apr', type: 'credit', amount: 200, date: '2026-04-10' }),
    ];

    const suggestion = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: txs,
      anchorMonth: anchorMay,
    });

    expect(suggestion).toEqual({
      tagId: 'tag-food',
      suggestedCap: 150,
      monthlyAverage: 150,
      monthsWithSpend: 2,
      windowMonths: 3,
    });
  });

  it('falls back to current anchorMonth only when all prior months in the window have zero spend', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'may-a', type: 'expense', amount: 180.25, date: '2026-05-02' }),
      makeTx({ id: 'may-b', type: 'daily', amount: 63.25, date: '2026-05-11' }),
    ];

    const suggestion = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: txs,
      anchorMonth: anchorMay,
    });

    // 180.25 + 63.25 = 243.50 -> nearest 10 = 240
    expect(suggestion).toEqual({
      tagId: 'tag-food',
      suggestedCap: 240,
      monthlyAverage: 243.5,
      monthsWithSpend: 1,
      windowMonths: 3,
    });
  });

  it('expands recurring transactions across the rolling window and clamps windowMonths to 1..12', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'rec-monthly',
        type: 'expense',
        tagId: 'tag-home',
        amount: 600,
        date: '2026-01-31',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'one-off-apr',
        type: 'expense',
        tagId: 'tag-home',
        amount: 150,
        date: '2026-04-12',
      }),
    ];

    // Window clamped from 0 -> 1 (only Apr 2026: 600 + 150 = 750)
    const oneMonth = computeSuggestedTagBudgetCap({
      tagId: 'tag-home',
      transactions: txs,
      anchorMonth: anchorMay,
      windowMonths: 0,
    });
    expect(oneMonth).toEqual({
      tagId: 'tag-home',
      suggestedCap: 750,
      monthlyAverage: 750,
      monthsWithSpend: 1,
      windowMonths: 1,
    });

    // Window clamped from 24 -> 12 (Jan, Feb, Mar = 600 each, Apr = 750 -> 2550 / 4 = 637.5 -> 650)
    const twelveMonths = computeSuggestedTagBudgetCap({
      tagId: 'tag-home',
      transactions: txs,
      anchorMonth: anchorMay,
      windowMonths: 24,
    });
    expect(twelveMonths).toEqual({
      tagId: 'tag-home',
      suggestedCap: 650,
      monthlyAverage: 637.5,
      monthsWithSpend: 4,
      windowMonths: 12,
    });
  });

  it('handles timezone-safe month boundaries and year transitions cleanly', () => {
    const txs: Transaction[] = [
      // Nov 2025 (2 months before Jan 2026)
      makeTx({ id: 'nov-late', amount: 30, date: '2025-11-30T23:59:59.000Z' }),
      // Dec 2025 (1 month before Jan 2026)
      makeTx({ id: 'dec-early', amount: 15, date: '2025-12-01T00:00:00.000Z' }),
      makeTx({ id: 'dec-late', amount: 25, date: '2025-12-31T23:59:59.000Z' }),
      // Jan 2026 (anchorMonth) -> ignored because Nov & Dec have spend
      makeTx({ id: 'jan-early', amount: 900, date: '2026-01-01T00:00:00.000Z' }),
    ];

    const suggestion = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: txs,
      anchorMonth: toLocalNoonDate('2026-01-15'),
      windowMonths: 3,
    });

    // Nov = 30, Dec = 40 -> avg = 35 -> nearest 5 = 35
    expect(suggestion).toEqual({
      tagId: 'tag-food',
      suggestedCap: 35,
      monthlyAverage: 35,
      monthsWithSpend: 2,
      windowMonths: 3,
    });
  });

  it('looks back across Oct-Dec when anchored in January', () => {
    const txs: Transaction[] = [
      // Sep 2025 -> outside 3-month window
      makeTx({ id: 'sep', amount: 900, date: '2025-09-15' }),
      // Oct, Nov, Dec 2025 -> inside 3-month window
      makeTx({ id: 'oct', amount: 120, date: '2025-10-10' }),
      makeTx({ id: 'nov', amount: 180, date: '2025-11-15' }),
      makeTx({ id: 'dec', amount: 240, date: '2025-12-20' }),
    ];

    const suggestion = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: txs,
      anchorMonth: toLocalNoonDate('2026-01-05'),
      windowMonths: 3,
    });

    // (120 + 180 + 240) / 3 = 180
    expect(suggestion).toEqual({
      tagId: 'tag-food',
      suggestedCap: 180,
      monthlyAverage: 180,
      monthsWithSpend: 3,
      windowMonths: 3,
    });
  });

  it('handles non-finite, -0, huge, and sub-cent amounts safely without overflow', () => {
    const invalidOnly: Transaction[] = [
      makeTx({ id: 'nan', amount: Number.NaN, date: '2026-04-01' }),
      makeTx({ id: 'inf', amount: Number.POSITIVE_INFINITY, date: '2026-04-02' }),
      makeTx({ id: 'ninf', amount: Number.NEGATIVE_INFINITY, date: '2026-04-03' }),
      makeTx({ id: 'nzero', amount: -0, date: '2026-04-04' }),
      makeTx({ id: 'e16', amount: 1e16, date: '2026-04-05' }),
      makeTx({ id: 'e308', amount: 1e308, date: '2026-04-06' }),
      makeTx({ id: 'maxsafe', amount: Number.MAX_SAFE_INTEGER, date: '2026-04-07' }),
      makeTx({ id: 'subcent-drop', amount: 0.004, date: '2026-04-08' }),
    ];
    expect(
      computeSuggestedTagBudgetCap({
        tagId: 'tag-food',
        transactions: invalidOnly,
        anchorMonth: anchorMay,
      }),
    ).toBeNull();

    // Sub-cent >= 0.005 rounds to 1 cent -> floor suggestedCap = 5
    const subCentKeep = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: [makeTx({ id: 'subcent-keep', amount: 0.005, date: '2026-04-08' })],
      anchorMonth: anchorMay,
    });
    expect(subCentKeep).toEqual({
      tagId: 'tag-food',
      suggestedCap: 5,
      monthlyAverage: 0.01,
      monthsWithSpend: 1,
      windowMonths: 3,
    });

    // Overflowing sum across two valid safe-cent transactions -> null
    const halfMax = 50_000_000_000_000; // 5e15 cents (safe individually, sum > MAX_SAFE_INTEGER)
    expect(
      computeSuggestedTagBudgetCap({
        tagId: 'tag-food',
        transactions: [
          makeTx({ id: 'big-1', amount: halfMax, date: '2026-04-01' }),
          makeTx({ id: 'big-2', amount: halfMax, date: '2026-04-02' }),
        ],
        anchorMonth: anchorMay,
      }),
    ).toBeNull();

    // Single transaction just above MAX_SAFE_INTEGER / 100 -> null
    expect(
      computeSuggestedTagBudgetCap({
        tagId: 'tag-food',
        transactions: [makeTx({ id: 'over-max', amount: 90071992547410, date: '2026-04-01' })],
        anchorMonth: anchorMay,
      }),
    ).toBeNull();
  });

  it('distinguishes empty/whitespace deletedAt from ISO tombstones and skips synthetic __occ_ rows', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'active-empty', amount: 100, date: '2026-04-05', deletedAt: '' }),
      makeTx({ id: 'active-space', amount: 50, date: '2026-04-06', deletedAt: '   ' }),
      makeTx({ id: 'deleted-iso', amount: 500, date: '2026-04-07', deletedAt: '2026-04-08T00:00:00.000Z' }),
      makeTx({ id: 'rec-base__occ_2026-04-10', amount: 400, date: '2026-04-10' }),
    ];

    const suggestion = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: txs,
      anchorMonth: anchorMay,
    });

    expect(suggestion).toEqual({
      tagId: 'tag-food',
      suggestedCap: 150,
      monthlyAverage: 150,
      monthsWithSpend: 1,
      windowMonths: 3,
    });
  });

  it('falls back gracefully for non-finite windowMonths and invalid anchorMonth', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'feb', amount: 100, date: '2026-02-10' }),
      makeTx({ id: 'mar', amount: 200, date: '2026-03-10' }),
      makeTx({ id: 'apr', amount: 300, date: '2026-04-10' }),
    ];

    expect(
      computeSuggestedTagBudgetCap({
        tagId: 'tag-food',
        transactions: txs,
        anchorMonth: anchorMay,
        windowMonths: Number.NaN,
      })?.windowMonths,
    ).toBe(3);

    expect(
      computeSuggestedTagBudgetCap({
        tagId: 'tag-food',
        transactions: txs,
        anchorMonth: anchorMay,
        windowMonths: Number.POSITIVE_INFINITY,
      })?.windowMonths,
    ).toBe(3);

    const fractional = computeSuggestedTagBudgetCap({
      tagId: 'tag-food',
      transactions: txs,
      anchorMonth: anchorMay,
      windowMonths: 2.9,
    });
    // Window floored to 2 (Mar + Apr: (200 + 300) / 2 = 250)
    expect(fractional).toEqual({
      tagId: 'tag-food',
      suggestedCap: 250,
      monthlyAverage: 250,
      monthsWithSpend: 2,
      windowMonths: 2,
    });

    // Invalid anchorMonth should not throw
    expect(() =>
      computeSuggestedTagBudgetCap({
        tagId: 'tag-food',
        transactions: txs,
        anchorMonth: new Date('invalid'),
      }),
    ).not.toThrow();
  });
});
