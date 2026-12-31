import { describe, expect, it } from 'vitest';
import type { Tag, Transaction } from '../db/db';
import { translations } from '../context/translations';
import {
  buildSparklineGeometry,
  buildStackedBarLayout,
  buildTrailingMonthBuckets,
  computeNiceAxisScale,
  computeSixMonthComparison,
  computeTagSpendingSparklines,
  formatCompactAxisValue,
  formatComparisonMonthA11yLabel,
  formatSparklineA11yLabel,
  getHexRelativeLuminance,
  resolveSparklineStrokeColor,
  type ComparisonSeriesKey,
  type MonthlyComparisonPoint,
} from './spendingCharts';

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

describe('buildTrailingMonthBuckets', () => {
  it('builds 6 chronological buckets across a year rollover', () => {
    const buckets = buildTrailingMonthBuckets(new Date(2026, 1, 15, 12, 0, 0));
    expect(buckets).toHaveLength(6);
    expect(buckets.map((b) => b.monthKey)).toEqual([
      '2025-09',
      '2025-10',
      '2025-11',
      '2025-12',
      '2026-01',
      '2026-02',
    ]);
    expect(buckets[0]).toEqual({
      monthKey: '2025-09',
      year: 2025,
      month: 9,
      startDateKey: '2025-09-01',
      endDateKey: '2025-09-30',
    });
    expect(buckets[5]).toEqual({
      monthKey: '2026-02',
      year: 2026,
      month: 2,
      startDateKey: '2026-02-01',
      endDateKey: '2026-02-28',
    });
  });

  it('handles leap-year February accurately', () => {
    const buckets = buildTrailingMonthBuckets(new Date(2024, 1, 29, 12, 0, 0));
    expect(buckets[5].monthKey).toBe('2024-02');
    expect(buckets[5].endDateKey).toBe('2024-02-29');
  });

  it('falls back cleanly when given an invalid anchor date', () => {
    const buckets = buildTrailingMonthBuckets(new Date(NaN));
    expect(buckets).toHaveLength(6);
    expect(buckets[0].startDateKey).toMatch(/^\d{4}-\d{2}-01$/);
    expect(buckets[5].endDateKey).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('computeTagSpendingSparklines', () => {
  it('aggregates spending outflows only (expense, daily, credit) and excludes income/savings', () => {
    const tags = [
      makeTag({ id: 'food', name: 'Alimentação', color: '#FDE68A' }),
      makeTag({ id: 'salary', name: 'Salário', color: '#A7F3D0' }),
      makeTag({ id: 'ignored', name: 'Viagem', color: '#BAE6FD', calcCustoVida: false }),
    ];

    const transactions = [
      makeTx({ id: '1', type: 'expense', amount: 120.1, date: '2026-01-10', tagId: 'food' }),
      makeTx({ id: '2', type: 'daily', amount: 30.2, date: '2026-01-20', tagId: 'food' }),
      makeTx({ id: '3', type: 'credit', amount: 50, date: '2026-06-05', tagId: 'food' }),
      makeTx({ id: '4', type: 'income', amount: 5000, date: '2026-06-01', tagId: 'salary' }),
      makeTx({ id: '5', type: 'savings', amount: 800, date: '2026-06-02', tagId: 'salary' }),
      // Tag with calcCustoVida=false should still render sparkline on Tags screen
      makeTx({ id: '6', type: 'credit', amount: 400, date: '2026-05-10', tagId: 'ignored' }),
      // Outside 6-month window (Dec 2025 when anchor is Jun 2026)
      makeTx({ id: '7', type: 'expense', amount: 999, date: '2025-12-31', tagId: 'food' }),
    ];

    const result = computeTagSpendingSparklines({
      transactions,
      tags,
      anchorMonth: new Date(2026, 5, 15, 12, 0, 0), // Jun 2026 => Jan..Jun 2026
    });

    expect(result.months.map((m) => m.monthKey)).toEqual([
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
    ]);

    const food = result.byTagId.food;
    expect(food.values).toEqual([150.3, 0, 0, 0, 0, 50]);
    expect(food.total).toBe(200.3);
    expect(food.currentMonthValue).toBe(50);
    expect(food.previousMonthValue).toBe(0);
    expect(food.maxValue).toBe(150.3);
    expect(food.minValue).toBe(0);
    expect(food.hasActivity).toBe(true);
    expect(food.trendDirection).toBe('up');

    const salary = result.byTagId.salary;
    expect(salary.values).toEqual([0, 0, 0, 0, 0, 0]);
    expect(salary.hasActivity).toBe(false);
    expect(salary.trendDirection).toBe('none');

    const ignored = result.byTagId.ignored;
    expect(ignored.values).toEqual([0, 0, 0, 0, 400, 0]);
    expect(ignored.hasActivity).toBe(true);
    expect(ignored.trendDirection).toBe('down');
  });

  it('expands recurring transactions across all 6 months with timezone-safe UTC midnight dates', () => {
    const tags = [makeTag({ id: 'subs', name: 'Assinaturas' })];
    const transactions = [
      // Monthly recurring starting before the window
      makeTx({
        id: 'rent-sub',
        type: 'expense',
        amount: 49.9,
        date: '2025-11-01T00:00:00.000Z',
        tagId: 'subs',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      // Finite recurring (2 occurrences: May and Jun 2026)
      makeTx({
        id: 'course',
        type: 'credit',
        amount: 100,
        date: '2026-05-01T00:00:00.000Z',
        tagId: 'subs',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 2,
      }),
    ];

    const result = computeTagSpendingSparklines({
      transactions,
      tags,
      anchorMonth: new Date(2026, 5, 10, 12, 0, 0),
    });

    const subs = result.byTagId.subs;
    expect(subs.values).toEqual([49.9, 49.9, 49.9, 49.9, 149.9, 149.9]);
    expect(subs.total).toBe(499.4);
    expect(subs.trendDirection).toBe('flat');
  });

  it('prevents floating-point drift using integer cents and ignores invalid amounts', () => {
    const tags = [makeTag({ id: 'coffee', name: 'Café' })];
    const transactions = [
      makeTx({ id: 'a', type: 'daily', amount: 0.1, date: '2026-06-01', tagId: 'coffee' }),
      makeTx({ id: 'b', type: 'daily', amount: 0.2, date: '2026-06-02', tagId: 'coffee' }),
      makeTx({ id: 'c', type: 'daily', amount: -50, date: '2026-06-03', tagId: 'coffee' }),
      makeTx({ id: 'd', type: 'daily', amount: Number.NaN, date: '2026-06-04', tagId: 'coffee' }),
      makeTx({
        id: 'e',
        type: 'daily',
        amount: Number.POSITIVE_INFINITY,
        date: '2026-06-05',
        tagId: 'coffee',
      }),
    ];

    const result = computeTagSpendingSparklines({
      transactions,
      tags,
      anchorMonth: new Date(2026, 5, 15, 12, 0, 0),
    });

    expect(result.byTagId.coffee.values[5]).toBe(0.3);
    expect(result.byTagId.coffee.total).toBe(0.3);
  });
});

describe('computeSixMonthComparison', () => {
  it('computes paired Income vs stacked Expense/Daily/Card, respects calcPerformance, and excludes savings', () => {
    const tags = [
      makeTag({ id: 'work', name: 'Trabalho', calcPerformance: true }),
      makeTag({ id: 'home', name: 'Casa', calcPerformance: true }),
      makeTag({ id: 'excluded', name: 'Reembolso', calcPerformance: false }),
    ];

    const transactions = [
      makeTx({
        id: 'sal',
        type: 'income',
        amount: 5000,
        date: '2026-01-05',
        tagId: 'work',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({ id: 'rent', type: 'expense', amount: 2000, date: '2026-06-01', tagId: 'home' }),
      makeTx({ id: 'groceries', type: 'daily', amount: 650.5, date: '2026-06-12', tagId: '' }),
      makeTx({ id: 'card', type: 'credit', amount: 849.5, date: '2026-06-18', tagId: 'home' }),
      // Savings must be excluded from spending bars
      makeTx({ id: 'sav', type: 'savings', amount: 1200, date: '2026-06-20', tagId: '' }),
      // Excluded by calcPerformance=false
      makeTx({ id: 'excl-inc', type: 'income', amount: 900, date: '2026-06-10', tagId: 'excluded' }),
      makeTx({ id: 'excl-exp', type: 'expense', amount: 900, date: '2026-06-11', tagId: 'excluded' }),
    ];

    const res = computeSixMonthComparison({
      transactions,
      tags,
      anchorMonth: new Date(2026, 5, 15, 12, 0, 0),
    });

    expect(res.hasActivity).toBe(true);
    expect(res.months).toHaveLength(6);

    const june = res.months[5];
    expect(june.monthKey).toBe('2026-06');
    expect(june.income).toBe(5000);
    expect(june.expense).toBe(2000);
    expect(june.daily).toBe(650.5);
    expect(june.credit).toBe(849.5);
    expect(june.totalSpending).toBe(3500);
    expect(june.net).toBe(1500);

    // Jan..May each have recurring 5000 income
    expect(res.totalIncome).toBe(30000);
    expect(res.totalSpending).toBe(3500);
    expect(res.maxBarValue).toBe(5000);
    expect(res.axisMax).toBeGreaterThanOrEqual(5000);
    expect(res.yAxisTicks[0]).toBe(0);
    expect(res.yAxisTicks[res.yAxisTicks.length - 1]).toBe(res.axisMax);
  });

  it('returns clean empty state when no transactions exist', () => {
    const res = computeSixMonthComparison({
      transactions: [],
      tags: [],
      anchorMonth: new Date(2026, 5, 15, 12, 0, 0),
    });

    expect(res.hasActivity).toBe(false);
    expect(res.months).toHaveLength(6);
    expect(res.maxBarValue).toBe(0);
    expect(res.axisMax).toBe(0);
    expect(res.yAxisTicks).toEqual([0]);
    expect(res.totalIncome).toBe(0);
    expect(res.totalSpending).toBe(0);
  });
});

describe('computeNiceAxisScale & formatCompactAxisValue', () => {
  it('produces clean ascending ticks covering rawMax', () => {
    expect(computeNiceAxisScale(0)).toEqual({ axisMax: 0, ticks: [0] });

    const s1 = computeNiceAxisScale(1000, 3);
    expect(s1.axisMax).toBe(1000);
    expect(s1.ticks).toEqual([0, 500, 1000]);

    const s2 = computeNiceAxisScale(4200, 3);
    expect(s2.axisMax).toBe(6000);
    expect(s2.ticks).toEqual([0, 2000, 4000, 6000]);

    const s3 = computeNiceAxisScale(240, 3);
    expect(s3.axisMax).toBe(300);
    expect(s3.ticks).toEqual([0, 100, 200, 300]);
  });

  it('formats compact axis values cleanly in PT and EN', () => {
    expect(formatCompactAxisValue(0, 'pt')).toBe('0');
    expect(formatCompactAxisValue(500, 'pt')).toBe('500');
    expect(formatCompactAxisValue(1000, 'pt')).toBe('1K');
    expect(formatCompactAxisValue(2500, 'pt')).toBe('2,5K');
    expect(formatCompactAxisValue(2500, 'en')).toBe('2.5K');
    expect(formatCompactAxisValue(1_200_000, 'pt')).toBe('1,2M');
    expect(formatCompactAxisValue(1_200_000, 'en')).toBe('1.2M');
    expect(formatCompactAxisValue(999_990, 'en')).toBe('1M');
  });
});

describe('buildSparklineGeometry', () => {
  it('handles all-zero series as a flat bottom baseline', () => {
    const geom = buildSparklineGeometry([0, 0, 0, 0, 0, 0], 64, 24);
    expect(geom.hasActivity).toBe(false);
    expect(geom.isFlat).toBe(true);
    expect(geom.points).toHaveLength(6);
    expect(geom.areaPath).toBe('');
    for (const pt of geom.points) {
      expect(pt.y).toBe(geom.baselineY);
    }
  });

  it('places constant non-zero series at vertical midpoint without NaN', () => {
    const geom = buildSparklineGeometry([100, 100, 100, 100, 100, 100], 64, 24);
    expect(geom.hasActivity).toBe(true);
    expect(geom.isFlat).toBe(true);
    expect(geom.points[0].y).toBe(12);
    expect(geom.points[5].y).toBe(12);
    expect(geom.linePath).not.toContain('NaN');
    expect(geom.areaPath).toContain('Z');
  });

  it('anchors zero at baseline and max at top padding for single-spike series', () => {
    const geom = buildSparklineGeometry([0, 0, 0, 0, 0, 250], 64, 24, {
      top: 4,
      right: 4,
      bottom: 4,
      left: 4,
    });
    expect(geom.hasActivity).toBe(true);
    expect(geom.isFlat).toBe(false);
    expect(geom.points[0].y).toBe(20);
    expect(geom.points[4].y).toBe(20);
    expect(geom.points[5].y).toBe(4);
    expect(geom.points[0].x).toBe(4);
    expect(geom.points[5].x).toBe(60);
  });
});

describe('buildStackedBarLayout', () => {
  const sampleMonths: MonthlyComparisonPoint[] = [
    {
      monthKey: '2026-01',
      year: 2026,
      month: 1,
      startDateKey: '2026-01-01',
      income: 5000,
      expense: 2000,
      daily: 500,
      credit: 20, // tiny segment to verify minimum visible height
      totalSpending: 2520,
      net: 2480,
    },
    {
      monthKey: '2026-02',
      year: 2026,
      month: 2,
      startDateKey: '2026-02-01',
      income: 0,
      expense: 0,
      daily: 300,
      credit: 0,
      totalSpending: 300,
      net: -300,
    },
  ];

  it('lays out paired bars with non-overlapping stacked segments and min height for tiny values', () => {
    const layout = buildStackedBarLayout(sampleMonths, new Set(), 300, 164);
    expect(layout.columns).toHaveLength(2);
    expect(layout.axisMax).toBeGreaterThanOrEqual(5000);

    const col0 = layout.columns[0];
    expect(col0.incomeRect).not.toBeNull();
    expect(col0.spendingSegments).toHaveLength(3);
    expect(col0.spendingSegments.map((s) => s.series)).toEqual(['expense', 'daily', 'credit']);
    expect(col0.spendingSegments[0].isTopSegment).toBe(false);
    expect(col0.spendingSegments[1].isTopSegment).toBe(false);
    expect(col0.spendingSegments[2].isTopSegment).toBe(true);

    // Tiny credit value (20 out of 5000) still gets >= 2px visible height
    expect(col0.spendingSegments[2].height).toBeGreaterThanOrEqual(2);

    // Strict bottom-to-top non-overlapping stack order
    const [expSeg, dailySeg, creditSeg] = col0.spendingSegments;
    expect(dailySeg.y + dailySeg.height).toBeLessThanOrEqual(expSeg.y + 0.01);
    expect(creditSeg.y + creditSeg.height).toBeLessThanOrEqual(dailySeg.y + 0.01);
    expect(creditSeg.y).toBeGreaterThanOrEqual(0);

    // Income bar is to the left of spending bar
    expect(col0.incomeRect!.x + col0.incomeRect!.width).toBeLessThan(expSeg.x);
  });

  it('dynamically rescales Y-axis and centers remaining bar when one side is hidden', () => {
    const hiddenIncome = new Set<ComparisonSeriesKey>(['income', 'expense']);
    const layout = buildStackedBarLayout(sampleMonths, hiddenIncome, 300, 164);

    // Only daily (500) + credit (20) = 520 max visible -> axisMax rescales well below 5000
    expect(layout.axisMax).toBeLessThan(1000);
    expect(layout.axisMax).toBeGreaterThanOrEqual(520);

    const col0 = layout.columns[0];
    expect(col0.incomeRect).toBeNull();
    expect(col0.spendingSegments.map((s) => s.series)).toEqual(['daily', 'credit']);

    // Centered horizontally within its column
    const seg = col0.spendingSegments[0];
    const segCenter = seg.x + seg.width / 2;
    const colCenter = col0.x + col0.width / 2;
    expect(Math.abs(segCenter - colCenter)).toBeLessThan(0.5);
  });
});

describe('resolveSparklineStrokeColor, a11y labels & translation parity', () => {
  it('darkens pastel TagEditorModal swatches in Light mode and keeps bright tones in Dark mode', () => {
    const pastelYellowLight = resolveSparklineStrokeColor('#FDE68A', false, '#111111');
    const pastelYellowDark = resolveSparklineStrokeColor('#FDE68A', true, '#FFFFFF');

    expect(pastelYellowLight).toBe('#B45309');
    expect(pastelYellowDark).toBe('#FDE68A');

    // Light mode stroke must have much lower relative luminance than raw pastel for contrast on #FFF
    expect(getHexRelativeLuminance(pastelYellowLight)!).toBeLessThan(0.25);

    // Custom bright hex gets darkened in Light mode; very dark hex gets lightened in Dark mode
    const customBrightLight = resolveSparklineStrokeColor('#ADE695', false, '#111111');
    expect(getHexRelativeLuminance(customBrightLight)!).toBeLessThan(0.3);

    const customDarkOnDark = resolveSparklineStrokeColor('#111827', true, '#FFFFFF');
    expect(getHexRelativeLuminance(customDarkOnDark)!).toBeGreaterThan(0.25);

    // Invalid input falls back safely
    expect(resolveSparklineStrokeColor(null, false, '#4E8C65')).toBe('#4E8C65');
    expect(resolveSparklineStrokeColor('not-a-hex', true, '#73B389')).toBe('#73B389');
  });

  it('generates localized PT and EN accessibility labels for sparklines and comparison bars', () => {
    const months = buildTrailingMonthBuckets(new Date(2026, 5, 15, 12, 0, 0));
    const emptyLabelPt = formatSparklineA11yLabel({
      tagName: 'Lazer',
      language: 'pt',
      series: {
        tagId: '1',
        months,
        values: [0, 0, 0, 0, 0, 0],
        total: 0,
        currentMonthValue: 0,
        previousMonthValue: 0,
        maxValue: 0,
        minValue: 0,
        hasActivity: false,
        trendDirection: 'none',
      },
    });
    expect(emptyLabelPt).toContain('Sem gastos em Lazer');

    const activeLabelEn = formatSparklineA11yLabel({
      tagName: 'Food',
      language: 'en',
      series: {
        tagId: '2',
        months,
        values: [100, 120, 150, 180, 200, 250],
        total: 1000,
        currentMonthValue: 250,
        previousMonthValue: 200,
        maxValue: 250,
        minValue: 100,
        hasActivity: true,
        trendDirection: 'up',
      },
    });
    expect(activeLabelEn).toContain('Food');
    expect(activeLabelEn).toContain('trending up');
    expect(activeLabelEn).toContain('250.00');

    const barLabelPt = formatComparisonMonthA11yLabel({
      point: {
        monthKey: '2026-06',
        year: 2026,
        month: 6,
        startDateKey: '2026-06-01',
        income: 5000,
        expense: 2000,
        daily: 500,
        credit: 300,
        totalSpending: 2800,
        net: 2200,
      },
      language: 'pt',
      isSelected: true,
    });
    expect(barLabelPt).toContain('Entradas');
    expect(barLabelPt).toContain('Gastos');
    expect(barLabelPt).toContain('selecionado');

    const barLabelEn = formatComparisonMonthA11yLabel({
      point: {
        monthKey: '2026-06',
        year: 2026,
        month: 6,
        startDateKey: '2026-06-01',
        income: 5000,
        expense: 2000,
        daily: 500,
        credit: 300,
        totalSpending: 2800,
        net: 2200,
      },
      language: 'en',
      isSelected: false,
    });
    expect(barLabelEn).toContain('Income');
    expect(barLabelEn).toContain('Spending');
    expect(barLabelEn).not.toContain('selected');
  });

  it('masks monetary values in sparkline and comparison a11y labels when hideBalances is true', () => {
    const months = buildTrailingMonthBuckets(new Date(2026, 5, 15, 12, 0, 0));
    const series = {
      tagId: '2',
      months,
      values: [100, 120, 150, 180, 200, 250],
      total: 1000,
      currentMonthValue: 250,
      previousMonthValue: 200,
      maxValue: 250,
      minValue: 100,
      hasActivity: true,
      trendDirection: 'up' as const,
    };

    const hiddenSparkPt = formatSparklineA11yLabel({
      tagName: 'Alimentação',
      series,
      language: 'pt',
      hideBalances: true,
    });
    expect(hiddenSparkPt).toContain('Alimentação');
    expect(hiddenSparkPt).toContain('•••');
    expect(hiddenSparkPt).toContain('em alta');
    expect(hiddenSparkPt).not.toContain('250');
    expect(hiddenSparkPt).not.toContain('1.000');
    expect(hiddenSparkPt).not.toContain('R$');

    const hiddenSparkEn = formatSparklineA11yLabel({
      tagName: 'Food',
      series,
      language: 'en',
      hideBalances: true,
    });
    expect(hiddenSparkEn).toContain('Food');
    expect(hiddenSparkEn).toContain('•••');
    expect(hiddenSparkEn).toContain('trending up');
    expect(hiddenSparkEn).not.toContain('250');
    expect(hiddenSparkEn).not.toContain('1,000');
    expect(hiddenSparkEn).not.toContain('R$');

    const point = {
      monthKey: '2026-06',
      year: 2026,
      month: 6,
      startDateKey: '2026-06-01',
      income: 5432.1,
      expense: 2109.87,
      daily: 567.89,
      credit: 345.67,
      totalSpending: 3023.43,
      net: 2408.67,
    };

    const hiddenBarPt = formatComparisonMonthA11yLabel({
      point,
      language: 'pt',
      isSelected: true,
      hideBalances: true,
    });
    expect(hiddenBarPt).toContain('Entradas •••');
    expect(hiddenBarPt).toContain('Gastos •••');
    expect(hiddenBarPt).toContain('Saídas •••');
    expect(hiddenBarPt).toContain('Diário •••');
    expect(hiddenBarPt).toContain('Cartão •••');
    expect(hiddenBarPt).toContain('Saldo •••');
    expect(hiddenBarPt).toContain('selecionado');
    expect(hiddenBarPt).not.toContain('R$');
    expect(hiddenBarPt).not.toMatch(/5\.?432|2\.?109|567|345|3\.?023|2\.?408/);

    const hiddenBarEn = formatComparisonMonthA11yLabel({
      point,
      language: 'en',
      isSelected: false,
      hideBalances: true,
    });
    expect(hiddenBarEn).toContain('Income •••');
    expect(hiddenBarEn).toContain('Spending •••');
    expect(hiddenBarEn).toContain('Expenses •••');
    expect(hiddenBarEn).toContain('Daily •••');
    expect(hiddenBarEn).toContain('Card •••');
    expect(hiddenBarEn).toContain('Net •••');
    expect(hiddenBarEn).not.toContain('selected');
    expect(hiddenBarEn).not.toContain('R$');
    expect(hiddenBarEn).not.toMatch(/5,?432|2,?109|567|345|3,?023|2,?408/);
  });

  it('keeps all charts.* translation keys in strict PT/EN parity', () => {
    const ptChartKeys = Object.keys(translations.pt).filter((k) => k.startsWith('charts.')).sort();
    const enChartKeys = Object.keys(translations.en).filter((k) => k.startsWith('charts.')).sort();

    expect(ptChartKeys.length).toBeGreaterThan(0);
    expect(ptChartKeys).toEqual(enChartKeys);

    for (const key of ptChartKeys) {
      expect(translations.pt[key as keyof typeof translations.pt].trim().length).toBeGreaterThan(0);
      expect(translations.en[key as keyof typeof translations.en].trim().length).toBeGreaterThan(0);
    }
  });
});
