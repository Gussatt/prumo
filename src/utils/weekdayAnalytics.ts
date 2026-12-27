import { eachDayOfInterval } from 'date-fns';
import type { Language } from '../context/translations';
import type { Transaction } from '../db/db';
import { toDateKey, toLocalNoonDate } from './dateKey';
import { formatCurrency } from './format';
import { expandRecurringTransactions } from './recurrence';
import { computeNiceAxisScale } from './spendingCharts';

/** 0 = Monday .. 6 = Sunday */
export type WeekdayIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export interface WeekdayBucket {
  index: WeekdayIndex;
  isWeekend: boolean;
  total: number;
  average: number;
  dayCount: number;
  transactionCount: number;
  sharePercent: number;
}

export interface WeekdayMonthIntensityCell {
  weekday: WeekdayIndex;
  total: number;
  average: number;
  dayCount: number;
  transactionCount: number;
  /** Normalized intensity in [0, 1] relative to maxCellAverage */
  intensity: number;
  /** Stepped intensity level (0 = none, 1..4 = quartile steps) */
  level: 0 | 1 | 2 | 3 | 4;
}

export interface WeekdayMonthIntensityRow {
  /** 1-12 */
  month: number;
  /** 0-11 */
  monthIndex: number;
  hasElapsedDays: boolean;
  total: number;
  cells: WeekdayMonthIntensityCell[];
}

export interface WeekdayAnalyticsResult {
  year: number;
  buckets: WeekdayBucket[];
  monthlyRows: WeekdayMonthIntensityRow[];
  totalSpending: number;
  weekdayAverage: number;
  weekendAverage: number;
  weekendToWeekdayRatio: number | null;
  peakDayIndex: WeekdayIndex | null;
  maxBucketAverage: number;
  axisMax: number;
  yAxisTicks: number[];
  maxCellAverage: number;
  elapsedDays: number;
  hasActivity: boolean;
}

export interface ComputeWeekdayAnalyticsInput {
  transactions: Transaction[];
  year: number;
  today?: Date;
}

const WEEKDAY_INDICES: readonly WeekdayIndex[] = [0, 1, 2, 3, 4, 5, 6];
const MONTH_COUNT = 12;

const SHORT_LABELS: Record<Language, readonly string[]> = {
  pt: ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'],
  en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
};

const LONG_LABELS: Record<Language, readonly string[]> = {
  pt: [
    'Segunda-feira',
    'Terça-feira',
    'Quarta-feira',
    'Quinta-feira',
    'Sexta-feira',
    'Sábado',
    'Domingo',
  ],
  en: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
};

function toPositiveCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  if (!Number.isSafeInteger(cents) || cents <= 0) return 0;
  return cents;
}

function safeAddCents(current: number, delta: number): number {
  if (delta <= 0) return current;
  const next = current + delta;
  if (!Number.isFinite(next) || next > Number.MAX_SAFE_INTEGER) {
    return Number.MAX_SAFE_INTEGER;
  }
  return next;
}

function toCurrency(cents: number): number {
  if (!Number.isFinite(cents) || cents <= 0) return 0;
  return cents / 100;
}

function roundAverageFromCents(cents: number, dayCount: number): number {
  if (!Number.isFinite(cents) || cents <= 0 || !Number.isFinite(dayCount) || dayCount <= 0) {
    return 0;
  }
  const roundedCents = Math.round(cents / dayCount);
  return roundedCents === 0 ? 0 : roundedCents / 100;
}

function roundDecimal(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return !Number.isFinite(rounded) || rounded === 0 ? 0 : rounded;
}

function toIntensityLevel(ratio: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

/**
 * Format a share percentage with locale-appropriate decimal separator (`32,5` in PT, `32.5` in EN).
 */
export function formatSharePercent(sharePercent: number, language: Language = 'pt'): string {
  const safe = Number.isFinite(sharePercent) && sharePercent > 0 ? roundDecimal(sharePercent, 1) : 0;
  const text = String(safe);
  return language === 'pt' ? text.replace('.', ',') : text;
}

/**
 * Map a local Date to Monday-first weekday index (`0 = Mon .. 6 = Sun`).
 */
export function toMondayIndex(date: Date): WeekdayIndex {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return 0;
  }
  return ((date.getDay() + 6) % 7) as WeekdayIndex;
}

export function getWeekdayShortLabel(index: WeekdayIndex, language: Language = 'pt'): string {
  const labels = SHORT_LABELS[language === 'en' ? 'en' : 'pt'];
  return labels[index] ?? labels[0];
}

export function getWeekdayLongLabel(index: WeekdayIndex, language: Language = 'pt'): string {
  const labels = LONG_LABELS[language === 'en' ? 'en' : 'pt'];
  return labels[index] ?? labels[0];
}

export function formatWeekdayA11yLabel(
  bucket: WeekdayBucket,
  language: Language = 'pt',
  hidden: boolean = false,
): string {
  const lang: Language = language === 'en' ? 'en' : 'pt';
  const dayLabel = getWeekdayLongLabel(bucket.index, lang);
  const avgText = hidden ? '•••' : formatCurrency(bucket.average, lang);
  const totalText = hidden ? '•••' : formatCurrency(bucket.total, lang);
  const shareText = formatSharePercent(bucket.sharePercent, lang);

  if (lang === 'pt') {
    const entryWord = bucket.transactionCount === 1 ? 'lançamento' : 'lançamentos';
    const dayWord = bucket.dayCount === 1 ? 'dia' : 'dias';
    return `${dayLabel}: média ${avgText} por dia, total ${totalText} (${shareText}%), ${bucket.transactionCount} ${entryWord} em ${bucket.dayCount} ${dayWord}`;
  }

  const entryWord = bucket.transactionCount === 1 ? 'entry' : 'entries';
  const dayWord = bucket.dayCount === 1 ? 'day' : 'days';
  return `${dayLabel}: average ${avgText} per day, total ${totalText} (${shareText}%), ${bucket.transactionCount} ${entryWord} across ${bucket.dayCount} ${dayWord}`;
}

function buildEmptyResult(year: number): WeekdayAnalyticsResult {
  const buckets: WeekdayBucket[] = WEEKDAY_INDICES.map((index) => ({
    index,
    isWeekend: index >= 5,
    total: 0,
    average: 0,
    dayCount: 0,
    transactionCount: 0,
    sharePercent: 0,
  }));

  const monthlyRows: WeekdayMonthIntensityRow[] = Array.from(
    { length: MONTH_COUNT },
    (_, monthIndex) => ({
      month: monthIndex + 1,
      monthIndex,
      hasElapsedDays: false,
      total: 0,
      cells: WEEKDAY_INDICES.map((weekday) => ({
        weekday,
        total: 0,
        average: 0,
        dayCount: 0,
        transactionCount: 0,
        intensity: 0,
        level: 0,
      })),
    }),
  );

  const { axisMax, ticks: yAxisTicks } = computeNiceAxisScale(0, 3);

  return {
    year,
    buckets,
    monthlyRows,
    totalSpending: 0,
    weekdayAverage: 0,
    weekendAverage: 0,
    weekendToWeekdayRatio: null,
    peakDayIndex: null,
    maxBucketAverage: 0,
    axisMax,
    yAxisTicks,
    maxCellAverage: 0,
    elapsedDays: 0,
    hasActivity: false,
  };
}

/**
 * Compute Weekday vs Weekend spending analytics (`type === 'daily'` only)
 * plus a 12x7 monthly intensity matrix for the specified calendar year.
 */
export function computeWeekdayAnalytics(
  input: ComputeWeekdayAnalyticsInput,
): WeekdayAnalyticsResult {
  const rawToday = input.today ? toLocalNoonDate(input.today) : toLocalNoonDate(new Date());
  const todayNoon = Number.isNaN(rawToday.getTime()) ? toLocalNoonDate(new Date()) : rawToday;
  const currentYear = todayNoon.getFullYear();
  const year = Number.isFinite(input.year) ? Math.trunc(input.year) : currentYear;

  if (year > currentYear) {
    return buildEmptyResult(year);
  }

  const yearStart = new Date(2000, 0, 1, 12, 0, 0, 0);
  yearStart.setFullYear(year, 0, 1);
  let effectiveEnd: Date;
  if (year === currentYear) {
    effectiveEnd = todayNoon;
  } else {
    effectiveEnd = new Date(2000, 11, 31, 12, 0, 0, 0);
    effectiveEnd.setFullYear(year, 11, 31);
  }

  const weekdayDayCounts = new Array<number>(7).fill(0);
  const weekdayTotalCents = new Array<number>(7).fill(0);
  const weekdayTxCounts = new Array<number>(7).fill(0);

  const monthWeekdayDayCounts = Array.from({ length: MONTH_COUNT }, () =>
    new Array<number>(7).fill(0),
  );
  const monthWeekdayTotalCents = Array.from({ length: MONTH_COUNT }, () =>
    new Array<number>(7).fill(0),
  );
  const monthWeekdayTxCounts = Array.from({ length: MONTH_COUNT }, () =>
    new Array<number>(7).fill(0),
  );
  const monthHasElapsed = new Array<boolean>(MONTH_COUNT).fill(false);

  const elapsedInterval = eachDayOfInterval({ start: yearStart, end: effectiveEnd });
  for (const day of elapsedInterval) {
    const weekday = toMondayIndex(day);
    const monthIndex = day.getMonth();
    weekdayDayCounts[weekday] += 1;
    monthWeekdayDayCounts[monthIndex][weekday] += 1;
    monthHasElapsed[monthIndex] = true;
  }

  const safeTxs = Array.isArray(input.transactions) ? input.transactions : [];
  const dailyTxs = safeTxs.filter(
    (tx) => tx && tx.type === 'daily' && toPositiveCents(tx.amount) > 0,
  );

  if (dailyTxs.length > 0) {
    const startKey = toDateKey(yearStart);
    const endKey = toDateKey(effectiveEnd);
    const expanded = expandRecurringTransactions(dailyTxs, yearStart, effectiveEnd);

    for (const tx of expanded) {
      if (tx.type !== 'daily') continue;
      const cents = toPositiveCents(tx.amount);
      if (cents <= 0) continue;

      const txDate = toLocalNoonDate(tx.date);
      if (Number.isNaN(txDate.getTime())) continue;
      const txKey = toDateKey(txDate);
      if (!txKey || txKey < startKey || txKey > endKey) continue;

      const weekday = toMondayIndex(txDate);
      const monthIndex = txDate.getMonth();

      weekdayTotalCents[weekday] = safeAddCents(weekdayTotalCents[weekday], cents);
      weekdayTxCounts[weekday] += 1;
      monthWeekdayTotalCents[monthIndex][weekday] = safeAddCents(
        monthWeekdayTotalCents[monthIndex][weekday],
        cents,
      );
      monthWeekdayTxCounts[monthIndex][weekday] += 1;
    }
  }

  const totalCents = weekdayTotalCents.reduce((sum, c) => safeAddCents(sum, c), 0);
  const hasActivity = totalCents > 0;

  const buckets: WeekdayBucket[] = WEEKDAY_INDICES.map((index) => {
    const cents = weekdayTotalCents[index];
    const dayCount = weekdayDayCounts[index];
    return {
      index,
      isWeekend: index >= 5,
      total: toCurrency(cents),
      average: roundAverageFromCents(cents, dayCount),
      dayCount,
      transactionCount: weekdayTxCounts[index],
      sharePercent: totalCents > 0 ? roundDecimal((cents / totalCents) * 100, 1) : 0,
    };
  });

  // Weighted weekday (Mon-Fri) and weekend (Sat-Sun) averages across elapsed occurrences
  let weekdayCents = 0;
  let weekdayDays = 0;
  for (let i = 0; i < 5; i += 1) {
    weekdayCents = safeAddCents(weekdayCents, weekdayTotalCents[i]);
    weekdayDays += weekdayDayCounts[i];
  }

  let weekendCents = 0;
  let weekendDays = 0;
  for (let i = 5; i < 7; i += 1) {
    weekendCents = safeAddCents(weekendCents, weekdayTotalCents[i]);
    weekendDays += weekdayDayCounts[i];
  }

  const weekdayAverage = roundAverageFromCents(weekdayCents, weekdayDays);
  const weekendAverage = roundAverageFromCents(weekendCents, weekendDays);
  const weekendToWeekdayRatio =
    weekdayDays > 0 && weekendDays > 0 && weekdayAverage > 0
      ? roundDecimal(weekendAverage / weekdayAverage, 2)
      : null;

  // Deterministic peakDayIndex: highest average, then highest total, then lowest index
  let peakBucket: WeekdayBucket | null = null;
  if (hasActivity) {
    for (const bucket of buckets) {
      if (
        !peakBucket ||
        bucket.average > peakBucket.average ||
        (bucket.average === peakBucket.average && bucket.total > peakBucket.total) ||
        (bucket.average === peakBucket.average &&
          bucket.total === peakBucket.total &&
          bucket.index < peakBucket.index)
      ) {
        peakBucket = bucket;
      }
    }
  }
  const peakDayIndex = peakBucket ? peakBucket.index : null;

  const maxBucketAverage = buckets.reduce((max, b) => (b.average > max ? b.average : max), 0);
  const { axisMax, ticks: yAxisTicks } = computeNiceAxisScale(maxBucketAverage, 3);

  // First pass on 12x7 monthly matrix to compute cell averages and global maxCellAverage
  let maxCellAverage = 0;
  const rawMonthlyRows = Array.from({ length: MONTH_COUNT }, (_, monthIndex) => {
    let monthTotalCents = 0;
    const rawCells = WEEKDAY_INDICES.map((weekday) => {
      const cellCents = monthWeekdayTotalCents[monthIndex][weekday];
      const cellDays = monthWeekdayDayCounts[monthIndex][weekday];
      const cellAvg = roundAverageFromCents(cellCents, cellDays);
      monthTotalCents += cellCents;
      if (cellAvg > maxCellAverage) {
        maxCellAverage = cellAvg;
      }
      return {
        weekday,
        total: toCurrency(cellCents),
        average: cellAvg,
        dayCount: cellDays,
        transactionCount: monthWeekdayTxCounts[monthIndex][weekday],
      };
    });

    return {
      month: monthIndex + 1,
      monthIndex,
      hasElapsedDays: monthHasElapsed[monthIndex],
      total: toCurrency(monthTotalCents),
      rawCells,
    };
  });

  const monthlyRows: WeekdayMonthIntensityRow[] = rawMonthlyRows.map((row) => ({
    month: row.month,
    monthIndex: row.monthIndex,
    hasElapsedDays: row.hasElapsedDays,
    total: row.total,
    cells: row.rawCells.map((cell) => {
      const ratio =
        maxCellAverage > 0 && cell.average > 0 ? Math.min(1, cell.average / maxCellAverage) : 0;
      return {
        weekday: cell.weekday,
        total: cell.total,
        average: cell.average,
        dayCount: cell.dayCount,
        transactionCount: cell.transactionCount,
        intensity: ratio > 0 ? roundDecimal(ratio, 3) : 0,
        level: toIntensityLevel(ratio),
      };
    }),
  }));

  return {
    year,
    buckets,
    monthlyRows,
    totalSpending: toCurrency(totalCents),
    weekdayAverage,
    weekendAverage,
    weekendToWeekdayRatio,
    peakDayIndex,
    maxBucketAverage,
    axisMax,
    yAxisTicks,
    maxCellAverage,
    elapsedDays: elapsedInterval.length,
    hasActivity,
  };
}
