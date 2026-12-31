import { endOfMonth, startOfMonth, subMonths } from 'date-fns';
import type { Tag, Transaction } from '../db/db';
import type { Language } from '../context/translations';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { formatCurrency, formatMonthShort } from './format';
import { expandRecurringTransactions } from './recurrence';

export interface ChartMonthBucket {
  /** YYYY-MM */
  monthKey: string;
  year: number;
  /** 1-12 */
  month: number;
  /** YYYY-MM-01 */
  startDateKey: string;
  /** YYYY-MM-DD (last calendar day of the month) */
  endDateKey: string;
}

export type TagSparklineTrend = 'up' | 'down' | 'flat' | 'none';

export interface TagSparklineSeries {
  tagId: string;
  months: ChartMonthBucket[];
  values: number[];
  total: number;
  currentMonthValue: number;
  previousMonthValue: number;
  maxValue: number;
  minValue: number;
  hasActivity: boolean;
  trendDirection: TagSparklineTrend;
}

export interface TagSparklinesInput {
  transactions: Transaction[];
  tags: Tag[];
  anchorMonth: Date;
  monthsCount?: number;
}

export interface TagSparklinesResult {
  months: ChartMonthBucket[];
  byTagId: Record<string, TagSparklineSeries>;
}

export type ComparisonSeriesKey = 'income' | 'expense' | 'daily' | 'credit';

export interface MonthlyComparisonPoint {
  monthKey: string;
  year: number;
  month: number;
  startDateKey: string;
  income: number;
  expense: number;
  daily: number;
  credit: number;
  totalSpending: number;
  net: number;
}

export interface SixMonthComparisonInput {
  transactions: Transaction[];
  tags: Tag[];
  anchorMonth: Date;
  monthsCount?: number;
}

export interface SixMonthComparisonResult {
  months: MonthlyComparisonPoint[];
  maxBarValue: number;
  axisMax: number;
  yAxisTicks: number[];
  totalIncome: number;
  totalSpending: number;
  hasActivity: boolean;
}

export interface SparklinePoint {
  x: number;
  y: number;
  value: number;
  index: number;
}

export interface SparklinePadding {
  top?: number;
  right?: number;
  bottom?: number;
  left?: number;
}

export interface SparklineGeometry {
  points: SparklinePoint[];
  linePath: string;
  areaPath: string;
  baselineY: number;
  isFlat: boolean;
  hasActivity: boolean;
}

export interface BarRect {
  x: number;
  y: number;
  width: number;
  height: number;
  value: number;
}

export interface StackedBarSegment extends BarRect {
  series: 'expense' | 'daily' | 'credit';
  isTopSegment: boolean;
}

export interface StackedBarColumnLayout {
  monthKey: string;
  index: number;
  x: number;
  width: number;
  incomeRect: BarRect | null;
  spendingSegments: StackedBarSegment[];
  visibleSpendingTotal: number;
}

export interface StackedBarLayout {
  axisMax: number;
  yAxisTicks: number[];
  columns: StackedBarColumnLayout[];
}

export interface FormatSparklineA11yParams {
  tagName: string;
  series: TagSparklineSeries;
  language: Language;
  hideBalances?: boolean;
}

export interface FormatComparisonMonthA11yParams {
  point: MonthlyComparisonPoint;
  language: Language;
  isSelected?: boolean;
  hideBalances?: boolean;
}

type SpendingTxType = 'expense' | 'daily' | 'credit';

const DEFAULT_MONTHS_COUNT = 6;
const SPENDING_STACK_ORDER: readonly SpendingTxType[] = ['expense', 'daily', 'credit'];
const MIN_VISIBLE_BAR_PX = 2;
const SEGMENT_GAP_PX = 1;
const PLOT_TOP_HEADROOM_PX = 4;

/**
 * Contrast-safe Light-mode stroke replacements for TagEditorModal pastel swatches.
 * Dark mode keeps the bright pastel tones which already exceed 6:1 contrast on dark cards.
 */
const PASTEL_SPARKLINE_LIGHT_MAP: Record<string, string> = {
  '#CBD5E1': '#475569',
  '#BAE6FD': '#0284C7',
  '#FDE68A': '#B45309',
  '#A7F3D0': '#059669',
  '#FECDD3': '#E11D48',
  '#C7D2FE': '#4F46E5',
  '#E9D5FF': '#7C3AED',
  '#E7E5E4': '#57534E',
};

function toPositiveCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.round(num * 100);
}

function toCurrency(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function isSpendingType(type: Transaction['type']): type is SpendingTxType {
  return type === 'expense' || type === 'daily' || type === 'credit';
}

function roundCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function formatTrimmedDecimal(value: number, maxDecimals: number, decimalSep: string): string {
  const fixed = value.toFixed(maxDecimals);
  const trimmed = maxDecimals > 0 ? fixed.replace(/\.0+$/, '').replace(/(\.\d*?[1-9])0+$/, '$1') : fixed;
  return decimalSep === '.' ? trimmed : trimmed.replace('.', decimalSep);
}

/**
 * Build chronological trailing calendar-month buckets ending on `anchorMonth`.
 * Uses local-noon normalization via `dateKey.ts` so timezone offsets never shift boundaries.
 */
export function buildTrailingMonthBuckets(
  anchorMonth: Date,
  monthsCount: number = DEFAULT_MONTHS_COUNT,
): ChartMonthBucket[] {
  const rawAnchor = toLocalNoonDate(anchorMonth);
  const safeAnchor = Number.isNaN(rawAnchor.getTime()) ? toLocalNoonDate(new Date()) : rawAnchor;
  const count =
    typeof monthsCount === 'number' && Number.isFinite(monthsCount) && monthsCount >= 1
      ? Math.floor(monthsCount)
      : DEFAULT_MONTHS_COUNT;

  const anchorStart = toLocalNoonDate(startOfMonth(safeAnchor));
  const buckets: ChartMonthBucket[] = [];

  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const monthStart = toLocalNoonDate(startOfMonth(subMonths(anchorStart, offset)));
    const monthEnd = toLocalNoonDate(endOfMonth(monthStart));
    const startDateKey = toDateKey(monthStart);
    const endDateKey = toDateKey(monthEnd);
    buckets.push({
      monthKey: startDateKey.slice(0, 7),
      year: monthStart.getFullYear(),
      month: monthStart.getMonth() + 1,
      startDateKey,
      endDateKey,
    });
  }

  return buckets;
}

/**
 * Compute per-tag 6-month spending series (expense | daily | credit) in integer cents.
 * Performs a single recurrence expansion pass across the full trailing window.
 */
export function computeTagSpendingSparklines(input: TagSparklinesInput): TagSparklinesResult {
  const months = buildTrailingMonthBuckets(input.anchorMonth, input.monthsCount);
  const safeTags = Array.isArray(input.tags) ? input.tags : [];
  const safeTxs = Array.isArray(input.transactions) ? input.transactions : [];

  const monthIndexByKey = new Map<string, number>();
  months.forEach((bucket, index) => {
    monthIndexByKey.set(bucket.monthKey, index);
  });

  const centsByTag = new Map<string, number[]>();
  for (const tag of safeTags) {
    if (tag && typeof tag.id === 'string' && !centsByTag.has(tag.id)) {
      centsByTag.set(tag.id, new Array<number>(months.length).fill(0));
    }
  }

  if (months.length > 0 && centsByTag.size > 0 && safeTxs.length > 0) {
    const windowStart = parseDateKey(months[0].startDateKey);
    const windowEnd = parseDateKey(months[months.length - 1].endDateKey);
    const expanded = expandRecurringTransactions(safeTxs, windowStart, windowEnd);

    for (const tx of expanded) {
      if (!isSpendingType(tx.type) || !tx.tagId) continue;
      const tagBuckets = centsByTag.get(tx.tagId);
      if (!tagBuckets) continue;
      const cents = toPositiveCents(tx.amount);
      if (cents <= 0) continue;
      const dateKey = getDateKey(tx.date);
      if (!dateKey) continue;
      const monthIndex = monthIndexByKey.get(dateKey.slice(0, 7));
      if (monthIndex === undefined) continue;
      tagBuckets[monthIndex] += cents;
    }
  }

  const byTagId: Record<string, TagSparklineSeries> = {};
  for (const [tagId, bucketCents] of centsByTag.entries()) {
    const values = bucketCents.map(toCurrency);
    let totalCents = 0;
    let maxCents = 0;
    let minCents = bucketCents.length > 0 ? bucketCents[0] : 0;

    for (const c of bucketCents) {
      totalCents += c;
      if (c > maxCents) maxCents = c;
      if (c < minCents) minCents = c;
    }

    const currentCents = bucketCents.length > 0 ? bucketCents[bucketCents.length - 1] : 0;
    const previousCents = bucketCents.length >= 2 ? bucketCents[bucketCents.length - 2] : 0;

    let trendDirection: TagSparklineTrend;
    if (currentCents === 0 && previousCents === 0) {
      trendDirection = 'none';
    } else if (previousCents === 0) {
      trendDirection = 'up';
    } else if (currentCents === previousCents) {
      trendDirection = 'flat';
    } else {
      const relativeChange = Math.abs(currentCents - previousCents) / previousCents;
      if (relativeChange < 0.01) {
        trendDirection = 'flat';
      } else {
        trendDirection = currentCents > previousCents ? 'up' : 'down';
      }
    }

    byTagId[tagId] = {
      tagId,
      months,
      values,
      total: toCurrency(totalCents),
      currentMonthValue: toCurrency(currentCents),
      previousMonthValue: toCurrency(previousCents),
      maxValue: toCurrency(maxCents),
      minValue: toCurrency(minCents),
      hasActivity: totalCents > 0,
      trendDirection,
    };
  }

  return { months, byTagId };
}

/**
 * Compute clean human-friendly Y-axis ticks using 1 / 2 / 2.5 / 5 × 10^n intervals.
 */
export function computeNiceAxisScale(
  rawMax: number,
  tickIntervals: number = 3,
): { axisMax: number; ticks: number[] } {
  if (!Number.isFinite(rawMax) || rawMax <= 0) {
    return { axisMax: 0, ticks: [0] };
  }

  const intervals =
    typeof tickIntervals === 'number' && Number.isFinite(tickIntervals) && tickIntervals >= 1
      ? Math.floor(tickIntervals)
      : 3;

  const roughStep = rawMax / intervals;
  const magnitude = Math.pow(10, Math.floor(Math.log10(roughStep)));
  const normalized = roughStep / magnitude;

  let niceNormalized: number;
  if (normalized <= 1) {
    niceNormalized = 1;
  } else if (normalized <= 2) {
    niceNormalized = 2;
  } else if (normalized <= 2.5) {
    niceNormalized = 2.5;
  } else if (normalized <= 5) {
    niceNormalized = 5;
  } else {
    niceNormalized = 10;
  }

  const step = niceNormalized * magnitude;
  const stepsNeeded = Math.max(1, Math.ceil(rawMax / step));

  const ticks: number[] = [];
  for (let i = 0; i <= stepsNeeded; i += 1) {
    const tick = Number((i * step).toPrecision(10));
    ticks.push(tick === 0 ? 0 : tick);
  }

  return {
    axisMax: ticks[ticks.length - 1],
    ticks,
  };
}

/**
 * Format Y-axis values compactly for PT/EN (`0`, `500`, `1,5K`, `1,2M`).
 */
export function formatCompactAxisValue(value: number, language: Language = 'pt'): string {
  const num = Number(value);
  if (!Number.isFinite(num) || Math.abs(num) < 0.005) {
    return '0';
  }

  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  const decimalSep = language === 'pt' ? ',' : '.';

  if (abs >= 1_000_000) {
    const m = abs / 1_000_000;
    const decimals = m >= 100 ? 0 : 1;
    return `${sign}${formatTrimmedDecimal(m, decimals, decimalSep)}M`;
  }

  if (abs >= 1_000) {
    const k = abs / 1_000;
    const decimals = k >= 100 ? 0 : 1;
    const roundedK = Number(k.toFixed(decimals));
    if (roundedK >= 1_000) {
      return `${sign}1M`;
    }
    return `${sign}${formatTrimmedDecimal(k, decimals, decimalSep)}K`;
  }

  if (abs >= 10 || Math.abs(abs - Math.round(abs)) < 1e-6) {
    return `${sign}${Math.round(abs)}`;
  }

  return `${sign}${formatTrimmedDecimal(abs, 1, decimalSep)}`;
}

/**
 * Compute 6-month Income vs stacked Spending (Expense + Daily + Card) comparison data.
 * Filters by `calcPerformance` (matching PerformanceScreen's Movements card) and excludes savings/virtual daily.
 */
export function computeSixMonthComparison(
  input: SixMonthComparisonInput,
): SixMonthComparisonResult {
  const buckets = buildTrailingMonthBuckets(input.anchorMonth, input.monthsCount);
  const safeTags = Array.isArray(input.tags) ? input.tags : [];
  const safeTxs = Array.isArray(input.transactions) ? input.transactions : [];

  const tagMap = new Map<string, Tag>();
  for (const tag of safeTags) {
    if (tag && typeof tag.id === 'string') {
      tagMap.set(tag.id, tag);
    }
  }

  const monthIndexByKey = new Map<string, number>();
  buckets.forEach((bucket, index) => {
    monthIndexByKey.set(bucket.monthKey, index);
  });

  const accumulators = buckets.map(() => ({
    incomeCents: 0,
    expenseCents: 0,
    dailyCents: 0,
    creditCents: 0,
  }));

  if (buckets.length > 0 && safeTxs.length > 0) {
    const windowStart = parseDateKey(buckets[0].startDateKey);
    const windowEnd = parseDateKey(buckets[buckets.length - 1].endDateKey);
    const expanded = expandRecurringTransactions(safeTxs, windowStart, windowEnd);

    for (const tx of expanded) {
      if (tx.tagId) {
        const tag = tagMap.get(tx.tagId);
        if (tag && !tag.calcPerformance) continue;
      }

      const cents = toPositiveCents(tx.amount);
      if (cents <= 0) continue;

      const dateKey = getDateKey(tx.date);
      if (!dateKey) continue;

      const monthIndex = monthIndexByKey.get(dateKey.slice(0, 7));
      if (monthIndex === undefined) continue;

      const acc = accumulators[monthIndex];
      if (tx.type === 'income') {
        acc.incomeCents += cents;
      } else if (tx.type === 'expense') {
        acc.expenseCents += cents;
      } else if (tx.type === 'daily') {
        acc.dailyCents += cents;
      } else if (tx.type === 'credit') {
        acc.creditCents += cents;
      }
      // `savings` is intentionally excluded from the Income vs Spending bar chart.
    }
  }

  let maxBarCents = 0;
  let totalIncomeCents = 0;
  let totalSpendingCents = 0;

  const months: MonthlyComparisonPoint[] = buckets.map((bucket, index) => {
    const acc = accumulators[index];
    const spendingCents = acc.expenseCents + acc.dailyCents + acc.creditCents;
    const netCents = acc.incomeCents - spendingCents;

    totalIncomeCents += acc.incomeCents;
    totalSpendingCents += spendingCents;
    if (acc.incomeCents > maxBarCents) maxBarCents = acc.incomeCents;
    if (spendingCents > maxBarCents) maxBarCents = spendingCents;

    return {
      monthKey: bucket.monthKey,
      year: bucket.year,
      month: bucket.month,
      startDateKey: bucket.startDateKey,
      income: toCurrency(acc.incomeCents),
      expense: toCurrency(acc.expenseCents),
      daily: toCurrency(acc.dailyCents),
      credit: toCurrency(acc.creditCents),
      totalSpending: toCurrency(spendingCents),
      net: toCurrency(netCents),
    };
  });

  const maxBarValue = toCurrency(maxBarCents);
  const { axisMax, ticks: yAxisTicks } = computeNiceAxisScale(maxBarValue, 3);

  return {
    months,
    maxBarValue,
    axisMax,
    yAxisTicks,
    totalIncome: toCurrency(totalIncomeCents),
    totalSpending: toCurrency(totalSpendingCents),
    hasActivity: totalIncomeCents > 0 || totalSpendingCents > 0,
  };
}

/**
 * Pure SVG coordinate & path builder for compact sparklines.
 * Zero-anchored (`[0, maxValue]`) so peaks represent true magnitude without baseline distortion;
 * constant non-zero series sit cleanly at vertical midpoint.
 */
export function buildSparklineGeometry(
  values: number[],
  width: number,
  height: number,
  padding?: SparklinePadding,
): SparklineGeometry {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 64;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : 24;

  const padTop = padding?.top ?? 4;
  const padRight = padding?.right ?? 4;
  const padBottom = padding?.bottom ?? 4;
  const padLeft = padding?.left ?? 3;

  const plotLeft = Math.min(padLeft, safeWidth / 2);
  const plotRight = Math.max(plotLeft, safeWidth - padRight);
  const plotTop = Math.min(padTop, safeHeight / 2);
  const plotBottom = Math.max(plotTop, safeHeight - padBottom);
  const baselineY = roundCoord(plotBottom);

  if (!Array.isArray(values) || values.length === 0) {
    return {
      points: [],
      linePath: '',
      areaPath: '',
      baselineY,
      isFlat: true,
      hasActivity: false,
    };
  }

  const sanitized = values.map((v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
  });

  const maxVal = Math.max(...sanitized);
  const minVal = Math.min(...sanitized);
  const hasActivity = maxVal > 0;
  const isFlat = maxVal === minVal;
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;
  const midpointY = plotTop + plotH / 2;

  const points: SparklinePoint[] = sanitized.map((value, index) => {
    const x =
      sanitized.length === 1
        ? plotLeft + plotW / 2
        : plotLeft + (index / (sanitized.length - 1)) * plotW;

    let y: number;
    if (!hasActivity) {
      y = plotBottom;
    } else if (isFlat) {
      y = midpointY;
    } else {
      y = plotBottom - (value / maxVal) * plotH;
    }

    return {
      x: roundCoord(x),
      y: roundCoord(y),
      value,
      index,
    };
  });

  const linePath = points
    .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`)
    .join(' ');

  const areaPath =
    hasActivity && points.length >= 2
      ? `${linePath} L ${points[points.length - 1].x} ${baselineY} L ${points[0].x} ${baselineY} Z`
      : '';

  return {
    points,
    linePath,
    areaPath,
    baselineY,
    isFlat,
    hasActivity,
  };
}

/**
 * Pure SVG bar-coordinate layout for paired [Income] vs [Stacked: Expense + Daily + Card] bars.
 * Dynamically rescales Y-axis when legend series are toggled off and centers single-side bars.
 */
export function buildStackedBarLayout(
  months: MonthlyComparisonPoint[],
  hiddenSeries: ReadonlySet<ComparisonSeriesKey>,
  plotWidth: number,
  plotHeight: number,
): StackedBarLayout {
  if (!Array.isArray(months) || months.length === 0) {
    return { axisMax: 0, yAxisTicks: [0], columns: [] };
  }

  const safeW = Number.isFinite(plotWidth) && plotWidth > 0 ? plotWidth : 280;
  const safeH = Number.isFinite(plotHeight) && plotHeight > 0 ? plotHeight : 164;
  const usableH = Math.max(1, safeH - PLOT_TOP_HEADROOM_PX);

  const showIncome = !hiddenSeries.has('income');
  const visibleSpendingKeys = SPENDING_STACK_ORDER.filter((key) => !hiddenSeries.has(key));
  const showSpending = visibleSpendingKeys.length > 0;

  let rawMax = 0;
  const visibleSpendingTotals = months.map((m) => {
    const inc = showIncome && m.income > 0 ? m.income : 0;
    let spend = 0;
    for (const key of visibleSpendingKeys) {
      const val = m[key];
      if (Number.isFinite(val) && val > 0) spend += val;
    }
    if (inc > rawMax) rawMax = inc;
    if (spend > rawMax) rawMax = spend;
    return spend;
  });

  const { axisMax, ticks: yAxisTicks } = computeNiceAxisScale(rawMax, 3);

  const colW = safeW / months.length;
  const clusterPadding = Math.max(4, Math.min(12, colW * 0.16));
  const clusterW = Math.max(8, colW - clusterPadding * 2);
  const bothSidesVisible = showIncome && showSpending;
  const barGap = bothSidesVisible ? Math.max(3, Math.min(6, clusterW * 0.12)) : 0;

  const barW = bothSidesVisible
    ? Math.max(4, Math.min(22, (clusterW - barGap) / 2))
    : Math.max(6, Math.min(28, clusterW * 0.65));

  const columns: StackedBarColumnLayout[] = months.map((month, index) => {
    const colX = index * colW;
    let incomeX: number;
    let spendingX: number;

    if (bothSidesVisible) {
      const totalClusterW = barW * 2 + barGap;
      const startX = colX + (colW - totalClusterW) / 2;
      incomeX = startX;
      spendingX = startX + barW + barGap;
    } else {
      const centeredX = colX + (colW - barW) / 2;
      incomeX = centeredX;
      spendingX = centeredX;
    }

    let incomeRect: BarRect | null = null;
    if (showIncome && month.income > 0 && axisMax > 0) {
      const h = Math.min(usableH, Math.max(MIN_VISIBLE_BAR_PX, (month.income / axisMax) * usableH));
      incomeRect = {
        x: roundCoord(incomeX),
        y: roundCoord(safeH - h),
        width: roundCoord(barW),
        height: roundCoord(h),
        value: month.income,
      };
    }

    const activeSegments: { series: SpendingTxType; value: number }[] = [];
    if (showSpending && axisMax > 0) {
      for (const key of visibleSpendingKeys) {
        const val = month[key];
        if (Number.isFinite(val) && val > 0) {
          activeSegments.push({ series: key, value: val });
        }
      }
    }

    const spendingSegments: StackedBarSegment[] = [];
    if (activeSegments.length > 0 && axisMax > 0) {
      const totalGaps = (activeSegments.length - 1) * SEGMENT_GAP_PX;
      const maxStackH = Math.max(1, usableH - totalGaps);
      const rawHeights = activeSegments.map((seg) =>
        Math.max(MIN_VISIBLE_BAR_PX, (seg.value / axisMax) * usableH),
      );
      const sumHeights = rawHeights.reduce((sum, h) => sum + h, 0);
      const scale = sumHeights > maxStackH ? maxStackH / sumHeights : 1;

      let cursorY = safeH;
      activeSegments.forEach((seg, segIdx) => {
        const segH = Math.max(0.5, rawHeights[segIdx] * scale);
        const segY = Math.max(0, cursorY - segH);
        spendingSegments.push({
          series: seg.series,
          x: roundCoord(spendingX),
          y: roundCoord(segY),
          width: roundCoord(barW),
          height: roundCoord(cursorY - segY),
          value: seg.value,
          isTopSegment: segIdx === activeSegments.length - 1,
        });
        cursorY = segY - (segIdx < activeSegments.length - 1 ? SEGMENT_GAP_PX : 0);
      });
    }

    return {
      monthKey: month.monthKey,
      index,
      x: roundCoord(colX),
      width: roundCoord(colW),
      incomeRect,
      spendingSegments,
      visibleSpendingTotal: visibleSpendingTotals[index],
    };
  });

  return { axisMax, yAxisTicks, columns };
}

function parseHexRgb(hex: string): { r: number; g: number; b: number } | null {
  const trimmed = hex.trim();
  const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split('').map((ch) => parseInt(ch + ch, 16));
    return { r, g, b };
  }
  const longMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (longMatch) {
    const raw = longMatch[1];
    return {
      r: parseInt(raw.slice(0, 2), 16),
      g: parseInt(raw.slice(2, 4), 16),
      b: parseInt(raw.slice(4, 6), 16),
    };
  }
  return null;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n: number) => clamp(n).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * WCAG 2.1 relative luminance in [0, 1].
 */
export function getHexRelativeLuminance(hex: string): number | null {
  const rgb = parseHexRgb(hex);
  if (!rgb) return null;
  const linearize = (channel: number) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linearize(rgb.r) + 0.7152 * linearize(rgb.g) + 0.0722 * linearize(rgb.b);
}

/**
 * Resolve a readable stroke color for tag sparklines in both Light and Dark modes.
 * Light pastels from TagEditorModal are mapped to saturated high-contrast strokes in Light mode.
 */
export function resolveSparklineStrokeColor(
  tagColor: string | null | undefined,
  isDark: boolean,
  fallbackColor: string,
): string {
  if (!tagColor || typeof tagColor !== 'string') {
    return fallbackColor;
  }

  const rgb = parseHexRgb(tagColor);
  if (!rgb) {
    return fallbackColor;
  }

  const normalizedHex = rgbToHex(rgb.r, rgb.g, rgb.b);
  if (!isDark && PASTEL_SPARKLINE_LIGHT_MAP[normalizedHex]) {
    return PASTEL_SPARKLINE_LIGHT_MAP[normalizedHex];
  }

  const luminance = getHexRelativeLuminance(normalizedHex);
  if (luminance === null) return fallbackColor;

  if (!isDark && luminance > 0.45) {
    // Darken bright custom hexes proportionally to maintain >= 3:1 contrast on #FFFFFF cards.
    const factor = 0.52;
    return rgbToHex(rgb.r * factor, rgb.g * factor, rgb.b * factor);
  }

  if (isDark && luminance < 0.18) {
    // Lighten very dark custom hexes so they stay clearly visible on dark cards.
    const lift = 0.5;
    return rgbToHex(
      rgb.r + (255 - rgb.r) * lift,
      rgb.g + (255 - rgb.g) * lift,
      rgb.b + (255 - rgb.b) * lift,
    );
  }

  return normalizedHex;
}

/**
 * Build a concise, localized screen-reader description for a tag's 6-month sparkline.
 */
export function formatSparklineA11yLabel({
  tagName,
  series,
  language,
  hideBalances = false,
}: FormatSparklineA11yParams): string {
  const count = series.values.length || DEFAULT_MONTHS_COUNT;
  if (!series.hasActivity) {
    return language === 'pt'
      ? `Sem gastos em ${tagName} nos últimos ${count} meses`
      : `No spending for ${tagName} in the last ${count} months`;
  }

  const totalFmt = hideBalances ? '•••' : formatCurrency(series.total, language);
  const currentFmt = hideBalances ? '•••' : formatCurrency(series.currentMonthValue, language);

  const trendText =
    language === 'pt'
      ? series.trendDirection === 'up'
        ? 'em alta'
        : series.trendDirection === 'down'
          ? 'em queda'
          : 'estável'
      : series.trendDirection === 'up'
        ? 'trending up'
        : series.trendDirection === 'down'
          ? 'trending down'
          : 'steady';

  return language === 'pt'
    ? `${tagName}: ${currentFmt} neste mês, ${totalFmt} em ${count} meses, tendência ${trendText}`
    : `${tagName}: ${currentFmt} this month, ${totalFmt} over ${count} months, ${trendText}`;
}

/**
 * Build a detailed, localized screen-reader label for one month column in the 6-month bar chart.
 */
export function formatComparisonMonthA11yLabel({
  point,
  language,
  isSelected = false,
  hideBalances = false,
}: FormatComparisonMonthA11yParams): string {
  const monthLabel = formatMonthShort(parseDateKey(point.startDateKey), language);
  const incFmt = hideBalances ? '•••' : formatCurrency(point.income, language);
  const spendFmt = hideBalances ? '•••' : formatCurrency(point.totalSpending, language);
  const expFmt = hideBalances ? '•••' : formatCurrency(point.expense, language);
  const dailyFmt = hideBalances ? '•••' : formatCurrency(point.daily, language);
  const creditFmt = hideBalances ? '•••' : formatCurrency(point.credit, language);
  const netFmt = hideBalances ? '•••' : formatCurrency(point.net, language);

  if (language === 'pt') {
    const suffix = isSelected ? ', selecionado' : '';
    return `${monthLabel}: Entradas ${incFmt}, Gastos ${spendFmt} (Saídas ${expFmt}, Diário ${dailyFmt}, Cartão ${creditFmt}), Saldo ${netFmt}${suffix}`;
  }

  const suffix = isSelected ? ', selected' : '';
  return `${monthLabel}: Income ${incFmt}, Spending ${spendFmt} (Expenses ${expFmt}, Daily ${dailyFmt}, Card ${creditFmt}), Net ${netFmt}${suffix}`;
}
