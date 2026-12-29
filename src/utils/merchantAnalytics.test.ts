import { describe, expect, it, vi } from 'vitest';

vi.mock('../context/ThemeContext', () => ({ useTheme: vi.fn() }));

import type { Tag, Transaction } from '../db/db';
import { translations } from '../context/translations';
import { COLOR_SCHEME_LIST } from '../styles/theme';
import { ensureBadgeTextTone, getContrastRatio } from './color';
import { computeTopMerchants } from './merchantAnalytics';

function makeTag(overrides: Partial<Tag> & { id: string; name: string }): Tag {
  return {
    color: '#A7F3D0',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
    ...overrides,
  };
}

function makeTx(
  overrides: Partial<Transaction> & {
    id: string;
    amount: number;
    type: Transaction['type'];
    date: Date | string;
  },
): Transaction {
  return {
    tagId: '',
    isRecurring: false,
    description: overrides.id,
    ...overrides,
  };
}

describe('computeTopMerchants', () => {
  it('clusters fuzzy merchant variants and picks displayLabel deterministically', () => {
    const transactions: Transaction[] = [
      makeTx({
        id: 'u1',
        type: 'daily',
        amount: 24.5,
        date: '2026-05-02',
        description: 'PAG*Uber',
      }),
      makeTx({
        id: 'u2',
        type: 'daily',
        amount: 30,
        date: '2026-05-04',
        description: 'PIX Uber',
      }),
      makeTx({
        id: 'u3',
        type: 'credit',
        amount: 45,
        date: '2026-05-06',
        description: 'Uber (2/3)',
      }),
      makeTx({
        id: 'u4',
        type: 'credit',
        amount: 20,
        date: '2026-05-08',
        description: 'Uber [div. 1/2 de R$ 40,00]',
      }),
      // Accented + uppercase variant clustering
      makeTx({
        id: 'c1',
        type: 'daily',
        amount: 15,
        date: '2026-05-01',
        description: 'cafe sao paulo',
      }),
      makeTx({
        id: 'c2',
        type: 'daily',
        amount: 18,
        date: '2026-05-07',
        description: 'Café São Paulo',
      }),
    ];

    const result = computeTopMerchants({
      transactions,
      monthDate: new Date(2026, 4, 15, 12, 0, 0),
      today: new Date(2026, 4, 15, 12, 0, 0),
    });

    expect(result.hasActivity).toBe(true);
    expect(result.merchantCount).toBe(2);
    expect(result.totalTrackedSpend).toBe(152.5);
    expect(result.items[0]).toMatchObject({
      merchantKey: 'uber',
      displayLabel: 'Uber', // appears 2x after stripping (2/3) and [div. ...]
      totalAmount: 119.5,
      visitCount: 4,
      avgTicket: 29.88, // Math.round(11950 / 4) / 100 = 2988 / 100
      dominantType: 'credit', // 65.00 credit vs 54.50 daily
      sharePercent: 78.4,
      latestDateKey: '2026-05-08',
      direction: 'new',
      momDeltaPercent: null,
    });
    expect(result.items[0].transactions.map((t) => t.id)).toEqual(['u4', 'u3', 'u2', 'u1']);

    // Cafe tie (1x each): tie-breaks by latestDateKey (2026-05-07 > 2026-05-01)
    expect(result.items[1]).toMatchObject({
      merchantKey: 'cafe sao paulo',
      displayLabel: 'Café São Paulo',
      totalAmount: 33,
      visitCount: 2,
      avgTicket: 16.5,
    });

    // Lexicographic tie-break when both count and latestDateKey match
    const lexResult = computeTopMerchants({
      transactions: [
        makeTx({ id: 'l1', type: 'daily', amount: 10, date: '2026-05-05', description: 'ifood' }),
        makeTx({ id: 'l2', type: 'daily', amount: 10, date: '2026-05-05', description: 'iFood' }),
      ],
      monthDate: '2026-05-05',
      today: '2026-05-05',
    });
    expect(lexResult.items[0].displayLabel).toBe('iFood'); // 'iFood' < 'ifood' in UTF-16
  });

  it('safely handles prototype-polluting descriptions without polluting Object.prototype', () => {
    const transactions: Transaction[] = [
      makeTx({ id: 'p1', type: 'daily', amount: 50, date: '2026-05-01', description: '__proto__' }),
      makeTx({ id: 'p2', type: 'daily', amount: 60, date: '2026-05-02', description: 'constructor' }),
      makeTx({ id: 'p3', type: 'daily', amount: 70, date: '2026-05-03', description: 'prototype' }),
      makeTx({ id: 'p4', type: 'daily', amount: 40, date: '2026-05-04', description: 'toString' }),
      makeTx({ id: 'p5', type: 'daily', amount: 25, date: '2026-05-05', description: 'Padaria' }),
    ];

    const result = computeTopMerchants({
      transactions,
      monthDate: '2026-05-10',
      today: '2026-05-10',
    });

    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(result, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'polluted')).toBe(false);
    const keys = result.items.map((item) => item.merchantKey);
    expect(keys).not.toContain('__proto__');
    expect(keys).not.toContain('constructor');
    expect(keys).not.toContain('prototype');
    expect(keys).toEqual(['tostring', 'padaria']);
    expect(result.totalTrackedSpend).toBe(65);
  });

  it('computes pace-adjusted MoM on day 3 and handles Jan->Dec rollover and Feb clamping', () => {
    const day3Result = computeTopMerchants({
      transactions: [
        // May 1-3 (included)
        makeTx({ id: 'm1', type: 'daily', amount: 60, date: '2026-05-01', description: 'Mercado' }),
        makeTx({ id: 'm2', type: 'daily', amount: 58, date: '2026-05-03', description: 'Mercado' }),
        // April 1-3 (included in pace window) vs April 4 (excluded from pace window)
        makeTx({ id: 'a1', type: 'daily', amount: 100, date: '2026-04-02', description: 'Mercado' }),
        makeTx({ id: 'a2', type: 'daily', amount: 300, date: '2026-04-04', description: 'Mercado' }),
        // Flat band check (< 1% delta): 100.40 vs 100.00 = +0.4% -> 'flat'
        makeTx({ id: 'f1', type: 'daily', amount: 100.4, date: '2026-05-02', description: 'Padaria' }),
        makeTx({ id: 'f2', type: 'daily', amount: 100, date: '2026-04-01', description: 'Padaria' }),
        // Down check: 88 vs 100 = -12% -> 'down'
        makeTx({ id: 'd1', type: 'daily', amount: 88, date: '2026-05-02', description: 'Farmacia' }),
        makeTx({ id: 'd2', type: 'daily', amount: 100, date: '2026-04-01', description: 'Farmacia' }),
      ],
      monthDate: '2026-05-15',
      today: '2026-05-03',
    });

    expect(day3Result.isPaceAdjusted).toBe(true);
    expect(day3Result.cutoffDay).toBe(3);

    const mercado = day3Result.items.find((i) => i.merchantKey === 'mercado')!;
    expect(mercado.totalAmount).toBe(118);
    expect(mercado.prevWindowAmount).toBe(100);
    expect(mercado.momDeltaAmount).toBe(18);
    expect(mercado.momDeltaPercent).toBe(18);
    expect(mercado.direction).toBe('up');

    const padaria = day3Result.items.find((i) => i.merchantKey === 'padaria')!;
    expect(padaria.direction).toBe('flat');
    expect(padaria.momDeltaPercent).toBe(0.4);

    const farmacia = day3Result.items.find((i) => i.merchantKey === 'farmacia')!;
    expect(farmacia.direction).toBe('down');
    expect(farmacia.momDeltaPercent).toBe(-12);

    // Jan -> Dec rollover
    const janRollover = computeTopMerchants({
      transactions: [
        makeTx({ id: 'j1', type: 'expense', amount: 150, date: '2026-01-05', description: 'Luz' }),
        makeTx({ id: 'd1', type: 'expense', amount: 100, date: '2025-12-05', description: 'Luz' }),
        makeTx({ id: 'd2', type: 'expense', amount: 200, date: '2025-12-20', description: 'Luz' }),
      ],
      monthDate: '2026-01-10',
      today: '2026-01-10',
    });
    expect(janRollover.monthKey).toBe('2026-01');
    expect(janRollover.items[0]).toMatchObject({
      prevWindowAmount: 100,
      momDeltaAmount: 50,
      momDeltaPercent: 50,
      direction: 'up',
    });

    // March 30 -> Feb 28 (non-leap year 2026) vs Feb 29 (leap year 2024)
    const mar2026 = computeTopMerchants({
      transactions: [
        makeTx({ id: 'm30', type: 'daily', amount: 120, date: '2026-03-30', description: 'Gas' }),
        makeTx({ id: 'f28', type: 'daily', amount: 100, date: '2026-02-28', description: 'Gas' }),
      ],
      monthDate: '2026-03-30',
      today: '2026-03-30',
    });
    expect(mar2026.cutoffDay).toBe(30);
    expect(mar2026.items[0]).toMatchObject({
      prevWindowAmount: 100,
      momDeltaAmount: 20,
      momDeltaPercent: 20,
      direction: 'up',
    });

    const mar2024Leap = computeTopMerchants({
      transactions: [
        makeTx({ id: 'm30', type: 'daily', amount: 150, date: '2024-03-30', description: 'Gas' }),
        makeTx({ id: 'f29', type: 'daily', amount: 100, date: '2024-02-29', description: 'Gas' }),
      ],
      monthDate: '2024-03-30',
      today: '2024-03-30',
    });
    expect(mar2024Leap.items[0]).toMatchObject({
      prevWindowAmount: 100,
      momDeltaAmount: 50,
      momDeltaPercent: 50,
      direction: 'up',
    });

    // Past month compares full months without pace adjustment
    const pastMonth = computeTopMerchants({
      transactions: [
        makeTx({ id: 'p1', type: 'daily', amount: 200, date: '2026-02-28', description: 'Agua' }),
        makeTx({ id: 'p2', type: 'daily', amount: 100, date: '2026-01-31', description: 'Agua' }),
      ],
      monthDate: '2026-02-01',
      today: '2026-05-10',
    });
    expect(pastMonth.isPaceAdjusted).toBe(false);
    expect(pastMonth.cutoffDay).toBe(28);
    expect(pastMonth.items[0]).toMatchObject({
      prevWindowAmount: 100,
      momDeltaAmount: 100,
      momDeltaPercent: 100,
      direction: 'up',
    });
  });

  it('sets direction none, prevWindowAmount 0, momDeltaPercent null for future months', () => {
    const result = computeTopMerchants({
      transactions: [
        makeTx({ id: 'f1', type: 'expense', amount: 1200, date: '2026-08-05', description: 'Aluguel' }),
        makeTx({ id: 'p1', type: 'expense', amount: 1200, date: '2026-07-05', description: 'Aluguel' }),
      ],
      monthDate: '2026-08-01',
      today: '2026-05-10',
    });

    expect(result.isPaceAdjusted).toBe(false);
    expect(result.cutoffDay).toBe(0);
    expect(result.hasActivity).toBe(true);
    expect(result.items[0]).toMatchObject({
      merchantKey: 'aluguel',
      totalAmount: 1200,
      prevWindowAmount: 0,
      momDeltaAmount: 0,
      momDeltaPercent: null,
      direction: 'none',
    });
  });

  it('excludes deleted, non-outflow, invalid/overflow amounts, empty descriptions, and calcCustoVida=false tags', () => {
    const tags: Tag[] = [
      makeTag({ id: 'ok', name: 'Ok', calcCustoVida: true }),
      makeTag({ id: 'excluded', name: 'Excluded', calcCustoVida: false }),
      makeTag({ id: 'del-tag', name: 'Deleted', calcCustoVida: false, deletedAt: '2026-05-01' }),
    ];

    const transactions: Transaction[] = [
      makeTx({ id: 'valid1', type: 'credit', amount: 10.1, date: '2026-05-02', tagId: 'ok', description: 'Spotify' }),
      makeTx({ id: 'valid2', type: 'credit', amount: 20.2, date: '2026-05-03', tagId: 'del-tag', description: 'Spotify' }),
      makeTx({ id: 'inc', type: 'income', amount: 5000, date: '2026-05-01', tagId: 'ok', description: 'Salario' }),
      makeTx({ id: 'sav', type: 'savings', amount: 1000, date: '2026-05-01', tagId: 'ok', description: 'Reserva' }),
      makeTx({ id: 'del', type: 'daily', amount: 99, date: '2026-05-04', deletedAt: '2026-05-05', description: 'Spotify' }),
      makeTx({ id: 'tag-off', type: 'expense', amount: 400, date: '2026-05-04', tagId: 'excluded', description: 'Transferencia' }),
      makeTx({ id: 'nan', type: 'daily', amount: Number.NaN, date: '2026-05-04', description: 'Bad' }),
      makeTx({ id: 'inf', type: 'daily', amount: Number.POSITIVE_INFINITY, date: '2026-05-04', description: 'Bad' }),
      makeTx({ id: 'ninf', type: 'daily', amount: Number.NEGATIVE_INFINITY, date: '2026-05-04', description: 'Bad' }),
      makeTx({ id: 'neg', type: 'daily', amount: -25, date: '2026-05-04', description: 'Bad' }),
      makeTx({ id: 'zero', type: 'daily', amount: 0, date: '2026-05-04', description: 'Bad' }),
      makeTx({ id: 'unsafe', type: 'daily', amount: 1e20, date: '2026-05-04', description: 'Bad' }),
      makeTx({ id: 'empty1', type: 'daily', amount: 45, date: '2026-05-04', description: '' }),
      makeTx({ id: 'empty2', type: 'daily', amount: 45, date: '2026-05-04', description: '--- !!! ---' }),
      null as unknown as Transaction,
    ];

    const result = computeTopMerchants({
      transactions,
      tags,
      monthDate: '2026-05-10',
      today: '2026-05-10',
    });

    expect(result.merchantCount).toBe(1);
    expect(result.totalTrackedSpend).toBe(30.3);
    expect(result.items[0]).toMatchObject({
      merchantKey: 'spotify',
      totalAmount: 30.3,
      visitCount: 2,
      avgTicket: 15.15,
    });

    // Empty-description-only ledger produces hasActivity: false
    const onlyEmpty = computeTopMerchants({
      transactions: [makeTx({ id: 'e1', type: 'daily', amount: 50, date: '2026-05-01', description: '   ' })],
      monthDate: '2026-05-10',
      today: '2026-05-10',
    });
    expect(onlyEmpty.hasActivity).toBe(false);
    expect(onlyEmpty.merchantCount).toBe(0);
    expect(onlyEmpty.items).toEqual([]);
  });

  it('guards safe-integer summation overflow, clamps limit to [1, 50], and caps transactions at 50 newest-first', () => {
    const hugeCentsAmount = Math.floor(Number.MAX_SAFE_INTEGER / 100) - 10;
    const overflowRes = computeTopMerchants({
      transactions: [
        makeTx({ id: 'h1', type: 'expense', amount: hugeCentsAmount, date: '2026-05-01', description: 'BigCo' }),
        makeTx({ id: 'h2', type: 'expense', amount: hugeCentsAmount, date: '2026-05-02', description: 'BigCo' }),
      ],
      monthDate: '2026-05-10',
      today: '2026-05-10',
    });
    expect(Number.isSafeInteger(Math.round(overflowRes.totalTrackedSpend * 100))).toBe(true);

    // 60 distinct merchants -> limit clamping
    const manyMerchants = Array.from({ length: 60 }, (_, idx) =>
      makeTx({
        id: `m-${idx}`,
        type: 'daily',
        amount: 100 + idx,
        date: '2026-05-05',
        description: `Store ${idx}`,
      }),
    );

    const minClamped = computeTopMerchants({
      transactions: manyMerchants,
      monthDate: '2026-05-10',
      today: '2026-05-10',
      limit: 0,
    });
    expect(minClamped.items).toHaveLength(1);
    expect(minClamped.merchantCount).toBe(60);

    const maxClamped = computeTopMerchants({
      transactions: manyMerchants,
      monthDate: '2026-05-10',
      today: '2026-05-10',
      limit: 120,
    });
    expect(maxClamped.items).toHaveLength(50);
    expect(maxClamped.merchantCount).toBe(60);

    // 65 transactions for a single merchant -> capped at 50 newest-first
    const manyVisits = Array.from({ length: 65 }, (_, idx) => {
      const day = String((idx % 28) + 1).padStart(2, '0');
      return makeTx({
        id: `v-${String(idx).padStart(2, '0')}`,
        type: 'daily',
        amount: 10 + idx,
        date: `2026-05-${day}`,
        description: 'Coffee Shop',
      });
    });

    const cappedTxs = computeTopMerchants({
      transactions: manyVisits,
      monthDate: '2026-05-28',
      today: '2026-05-28',
    });
    expect(cappedTxs.items[0].visitCount).toBe(65);
    expect(cappedTxs.items[0].transactions).toHaveLength(50);
    for (let i = 1; i < cappedTxs.items[0].transactions.length; i++) {
      expect(cappedTxs.items[0].transactions[i - 1].dateKey >= cappedTxs.items[0].transactions[i].dateKey).toBe(true);
    }
  });

  it('keeps purchase month for credit transactions and expands recurring entries', () => {
    const result = computeTopMerchants({
      transactions: [
        makeTx({
          id: 'cc1',
          type: 'credit',
          amount: 250,
          date: '2026-05-28',
          cardId: 'card-1',
          description: 'Amazon',
        }),
        makeTx({
          id: 'rec1',
          type: 'expense',
          amount: 55.9,
          date: '2026-03-10',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          description: 'Netflix',
        }),
      ],
      monthDate: '2026-05-29',
      today: '2026-05-29',
    });

    expect(result.items.map((i) => i.merchantKey)).toEqual(['amazon', 'netflix']);
    const netflix = result.items[1];
    expect(netflix.transactions[0]).toMatchObject({
      sourceId: 'rec1',
      dateKey: '2026-05-10',
      amount: 55.9,
    });
    expect(netflix.prevWindowAmount).toBe(55.9);
    expect(netflix.direction).toBe('flat');
  });

  it('preserves month-boundary midnight ISO dates under TZ=America/Sao_Paulo', () => {
    const result = computeTopMerchants({
      transactions: [
        makeTx({
          id: 'may-midnight',
          type: 'daily',
          amount: 80,
          date: '2026-05-01T00:00:00.000Z',
          description: 'Supermercado',
        }),
        makeTx({
          id: 'apr-late',
          type: 'daily',
          amount: 40,
          date: '2026-04-30T23:59:59.000Z',
          description: 'Supermercado',
        }),
      ],
      monthDate: '2026-05-01T00:00:00.000Z',
      today: '2026-05-05T00:00:00.000Z',
    });

    expect(result.monthKey).toBe('2026-05');
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      totalAmount: 80,
      prevWindowAmount: 0, // April 30 is outside days 1..5 pace window
      direction: 'new',
    });
    expect(result.items[0].transactions[0].dateKey).toBe('2026-05-01');
  });

  it('achieves WCAG AA contrast for MoM chip tones across all 10 palettes and has pt/en key parity', () => {
    for (const scheme of COLOR_SCHEME_LIST) {
      for (const mode of ['light', 'dark'] as const) {
        const isDark = mode === 'dark';
        const surface = scheme[mode].surface;
        const candidates = [
          isDark ? scheme.status.redDark : scheme.status.red,
          isDark ? scheme.status.greenDark : scheme.status.green,
          isDark ? scheme[mode].brand : scheme[mode].brandText,
          scheme[mode].textSecondary,
        ];
        for (const raw of candidates) {
          const tuned = ensureBadgeTextTone(raw, surface, isDark);
          expect(getContrastRatio(tuned, surface)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    const ptKeys = Object.keys(translations.pt).filter((k) => k.startsWith('merchants.')).sort();
    const enKeys = Object.keys(translations.en).filter((k) => k.startsWith('merchants.')).sort();
    expect(ptKeys.length).toBeGreaterThan(0);
    expect(ptKeys).toEqual(enKeys);
  });
});
