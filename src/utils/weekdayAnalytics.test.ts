import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import { translations } from '../context/translations';
import {
  computeWeekdayAnalytics,
  formatSharePercent,
  formatWeekdayA11yLabel,
  getWeekdayLongLabel,
  getWeekdayShortLabel,
  toMondayIndex,
} from './weekdayAnalytics';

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

describe('toMondayIndex & weekday labels', () => {
  it('maps JavaScript dates to Monday-first index (0=Mon..6=Sun)', () => {
    expect(toMondayIndex(new Date(2026, 0, 5, 12, 0, 0))).toBe(0); // Mon
    expect(toMondayIndex(new Date(2026, 0, 6, 12, 0, 0))).toBe(1); // Tue
    expect(toMondayIndex(new Date(2026, 0, 7, 12, 0, 0))).toBe(2); // Wed
    expect(toMondayIndex(new Date(2026, 0, 8, 12, 0, 0))).toBe(3); // Thu
    expect(toMondayIndex(new Date(2026, 0, 9, 12, 0, 0))).toBe(4); // Fri
    expect(toMondayIndex(new Date(2026, 0, 10, 12, 0, 0))).toBe(5); // Sat
    expect(toMondayIndex(new Date(2026, 0, 11, 12, 0, 0))).toBe(6); // Sun
    expect(toMondayIndex(new Date(NaN))).toBe(0);
  });

  it('returns localized short and long labels for PT and EN', () => {
    expect(getWeekdayShortLabel(0, 'pt')).toBe('Seg');
    expect(getWeekdayShortLabel(5, 'pt')).toBe('Sáb');
    expect(getWeekdayShortLabel(6, 'en')).toBe('Sun');
    expect(getWeekdayLongLabel(0, 'pt')).toBe('Segunda-feira');
    expect(getWeekdayLongLabel(5, 'en')).toBe('Saturday');
  });
});

describe('computeWeekdayAnalytics', () => {
  it('returns zeroed analytics with hasActivity=false for a future year', () => {
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: '1', type: 'daily', amount: 120, date: '2027-02-01' }),
      ],
      year: 2027,
      today: new Date(2026, 5, 15, 12, 0, 0),
    });

    expect(result.hasActivity).toBe(false);
    expect(result.totalSpending).toBe(0);
    expect(result.weekdayAverage).toBe(0);
    expect(result.weekendAverage).toBe(0);
    expect(result.weekendToWeekdayRatio).toBeNull();
    expect(result.peakDayIndex).toBeNull();
    expect(result.elapsedDays).toBe(0);
    expect(result.axisMax).toBe(0);
    expect(result.yAxisTicks).toEqual([0]);
    expect(result.buckets).toHaveLength(7);
    expect(result.buckets.every((b) => b.total === 0 && b.average === 0 && b.dayCount === 0)).toBe(
      true,
    );
    expect(result.monthlyRows).toHaveLength(12);
    expect(result.monthlyRows.every((r) => !r.hasElapsedDays && r.cells.length === 7)).toBe(true);
  });

  it('filters strictly to type === "daily" and ignores non-positive amounts', () => {
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'd1', type: 'daily', amount: 10.1, date: '2026-01-05' }), // Mon
        makeTx({ id: 'd2', type: 'daily', amount: 20.2, date: '2026-01-05' }), // Mon -> 30.30
        makeTx({ id: 'e1', type: 'expense', amount: 900, date: '2026-01-05' }),
        makeTx({ id: 'i1', type: 'income', amount: 5000, date: '2026-01-05' }),
        makeTx({ id: 'c1', type: 'credit', amount: 400, date: '2026-01-06' }),
        makeTx({ id: 's1', type: 'savings', amount: 300, date: '2026-01-07' }),
        makeTx({ id: 'neg', type: 'daily', amount: -50, date: '2026-01-06' }),
        makeTx({ id: 'zero', type: 'daily', amount: 0, date: '2026-01-06' }),
      ],
      year: 2026,
      today: new Date(2026, 0, 14, 12, 0, 0), // Jan 1..14 => 2 occurrences of each weekday
    });

    expect(result.hasActivity).toBe(true);
    expect(result.totalSpending).toBe(30.3);
    expect(result.elapsedDays).toBe(14);
    expect(result.buckets[0]).toMatchObject({
      index: 0,
      isWeekend: false,
      total: 30.3,
      average: 15.15,
      dayCount: 2,
      transactionCount: 2,
      sharePercent: 100,
    });
    expect(result.peakDayIndex).toBe(0);
    // 10 weekdays (Mon-Fri), total 30.30 => 3.03/day
    expect(result.weekdayAverage).toBe(3.03);
    expect(result.weekendAverage).toBe(0);
    expect(result.weekendToWeekdayRatio).toBe(0);
  });

  it('computes weighted weekdayAverage, weekendAverage, and ratio across uneven elapsed days', () => {
    // Jan 1..10, 2026: Thu(1), Fri(2), Sat(3), Sun(4), Mon(5), Tue(6), Wed(7), Thu(8), Fri(9), Sat(10)
    // Mon-Fri elapsed = 7 days; Sat-Sun elapsed = 3 days
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'thu', type: 'daily', amount: 70, date: '2026-01-01' }), // Thu
        makeTx({ id: 'sat1', type: 'daily', amount: 60, date: '2026-01-03' }), // Sat
        makeTx({ id: 'sat2', type: 'daily', amount: 30, date: '2026-01-10' }), // Sat
      ],
      year: 2026,
      today: new Date(2026, 0, 10, 12, 0, 0),
    });

    expect(result.elapsedDays).toBe(10);
    // Weekday avg: 70 / 7 = 10
    expect(result.weekdayAverage).toBe(10);
    // Weekend avg: (60 + 30) / 3 = 30
    expect(result.weekendAverage).toBe(30);
    expect(result.weekendToWeekdayRatio).toBe(3);
    // Sat bucket: 90 across 2 Saturdays => 45 avg (peak over Thu 35)
    expect(result.buckets[5].average).toBe(45);
    expect(result.buckets[3].average).toBe(35);
    expect(result.peakDayIndex).toBe(5);
    expect(result.axisMax).toBeGreaterThanOrEqual(45);
    expect(result.yAxisTicks[0]).toBe(0);
    expect(result.yAxisTicks[result.yAxisTicks.length - 1]).toBe(result.axisMax);
  });

  it('returns weekendToWeekdayRatio = null when weekdayAverage <= 0', () => {
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'sun', type: 'daily', amount: 80, date: '2026-01-04' }),
      ],
      year: 2026,
      today: new Date(2026, 0, 10, 12, 0, 0),
    });

    expect(result.weekdayAverage).toBe(0);
    expect(result.weekendAverage).toBe(26.67);
    expect(result.weekendToWeekdayRatio).toBeNull();
    expect(result.peakDayIndex).toBe(6);
  });

  it('applies deterministic peakDayIndex tie-break: average -> total -> lowest index', () => {
    // Jan 1..10, 2026: Mon occurred 1 time, Thu occurred 2 times, Fri occurred 2 times.
    // Give Mon total=50 (avg=50), Thu total=100 (avg=50), Fri total=100 (avg=50).
    // Equal average (50) -> Thu & Fri beat Mon on total (100 > 50) -> Thu (index 3) beats Fri (index 4).
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'mon', type: 'daily', amount: 50, date: '2026-01-05' }), // Mon (1 occ)
        makeTx({ id: 'thu', type: 'daily', amount: 100, date: '2026-01-01' }), // Thu (2 occ)
        makeTx({ id: 'fri', type: 'daily', amount: 100, date: '2026-01-02' }), // Fri (2 occ)
      ],
      year: 2026,
      today: new Date(2026, 0, 10, 12, 0, 0),
    });

    expect(result.buckets[0].average).toBe(50);
    expect(result.buckets[3].average).toBe(50);
    expect(result.buckets[4].average).toBe(50);
    expect(result.peakDayIndex).toBe(3); // Thu beats Mon (higher total) and Fri (lower index)
  });

  it('expands recurring daily transactions once up to effectiveEnd and populates 12x7 monthly heatmap', () => {
    // Weekly daily tx starting Dec 26, 2025 (Friday) -> Fridays in 2026 up to Feb 6, 2026:
    // Jan 2, Jan 9, Jan 16, Jan 23, Jan 30 (5 in Jan) + Feb 6 (1 in Feb) = 6 occurrences
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({
          id: 'rec-fri',
          type: 'daily',
          amount: 40,
          date: '2025-12-26',
          isRecurring: true,
          recurringFrequency: 'weekly',
          recurringIndefinite: true,
        }),
        makeTx({
          id: 'jan-sat',
          type: 'daily',
          amount: 200,
          date: '2026-01-03', // Jan has 5 Saturdays (3, 10, 17, 24, 31) => cell avg 40
        }),
      ],
      year: 2026,
      today: new Date(2026, 1, 8, 12, 0, 0), // Feb 8, 2026 (Sun)
    });

    expect(result.buckets[4].transactionCount).toBe(6);
    expect(result.buckets[4].total).toBe(240);
    expect(result.monthlyRows).toHaveLength(12);
    expect(result.monthlyRows[0].hasElapsedDays).toBe(true);
    expect(result.monthlyRows[1].hasElapsedDays).toBe(true);
    expect(result.monthlyRows[2].hasElapsedDays).toBe(false);

    // Feb 2026 through Feb 8 has 1 Friday (Feb 6) -> cell average = 40
    const febFri = result.monthlyRows[1].cells[4];
    expect(febFri.dayCount).toBe(1);
    expect(febFri.total).toBe(40);
    expect(febFri.average).toBe(40);
    expect(febFri.intensity).toBe(1);
    expect(febFri.level).toBe(4);

    // Future month cell must stay zeroed
    const marFri = result.monthlyRows[2].cells[4];
    expect(marFri).toEqual({
      weekday: 4,
      total: 0,
      average: 0,
      dayCount: 0,
      transactionCount: 0,
      intensity: 0,
      level: 0,
    });
  });

  it('uses full calendar year including leap day for past years', () => {
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'leap', type: 'daily', amount: 100, date: '2024-02-29' }), // Thu
      ],
      year: 2024,
      today: new Date(2026, 5, 15, 12, 0, 0),
    });

    expect(result.elapsedDays).toBe(366);
    expect(result.totalSpending).toBe(100);
    expect(result.monthlyRows.every((r) => r.hasElapsedDays)).toBe(true);
    // Feb 2024 had 5 Thursdays (1, 8, 15, 22, 29)
    expect(result.monthlyRows[1].cells[3].dayCount).toBe(5);
    expect(result.monthlyRows[1].cells[3].average).toBe(20);
  });

  it('preserves calendar day across UTC midnight, offset timestamps, and local edges', () => {
    // 2026-01-05 is Monday, 2026-01-11 is Sunday
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'utc-zero', type: 'daily', amount: 10, date: '2026-01-05T00:00:00.000Z' }),
        makeTx({ id: 'utc-end', type: 'daily', amount: 20, date: '2026-01-05T23:59:59.999Z' }),
        makeTx({ id: 'brt-zero', type: 'daily', amount: 30, date: '2026-01-05T00:00:00-03:00' }),
        makeTx({ id: 'brt-end', type: 'daily', amount: 40, date: '2026-01-11T23:59:59-03:00' }),
        makeTx({ id: 'p14', type: 'daily', amount: 50, date: '2026-01-11T00:00:00+14:00' }),
        makeTx({ id: 'ws', type: 'daily', amount: 15, date: '  2026-01-06  ' }),
        makeTx({ id: 'local-min', type: 'daily', amount: 5, date: new Date(2026, 0, 7, 0, 0, 0) }),
        makeTx({ id: 'local-max', type: 'daily', amount: 7, date: new Date(2026, 0, 7, 23, 59, 59) }),
        makeTx({ id: 'bad-leap', type: 'daily', amount: 999, date: '2025-02-29' }),
        makeTx({ id: 'bad-str', type: 'daily', amount: 999, date: 'not-a-date' }),
      ],
      year: 2026,
      today: new Date(2026, 0, 14, 12, 0, 0),
    });

    expect(result.buckets[0].total).toBe(60); // Mon: 10+20+30
    expect(result.buckets[0].transactionCount).toBe(3);
    expect(result.buckets[1].total).toBe(15); // Tue
    expect(result.buckets[2].total).toBe(12); // Wed: 5+7
    expect(result.buckets[6].total).toBe(90); // Sun: 40+50
    expect(result.totalSpending).toBe(177);
  });

  it('returns weekendToWeekdayRatio = null on Jan 1-2 when no weekend days have elapsed (2026)', () => {
    // 2026-01-01 = Thu, 2026-01-02 = Fri -> 0 elapsed weekend days
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'thu', type: 'daily', amount: 50, date: '2026-01-01' }),
      ],
      year: 2026,
      today: new Date(2026, 0, 2, 12, 0, 0),
    });

    expect(result.elapsedDays).toBe(2);
    expect(result.buckets[5].dayCount).toBe(0);
    expect(result.buckets[6].dayCount).toBe(0);
    expect(result.weekdayAverage).toBe(25);
    expect(result.weekendAverage).toBe(0);
    expect(result.weekendToWeekdayRatio).toBeNull();
  });

  it('returns weekendToWeekdayRatio = null on Jan 1-2 when no weekday days have elapsed (2028)', () => {
    // 2028-01-01 = Sat, 2028-01-02 = Sun -> 0 elapsed weekdays
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'sat', type: 'daily', amount: 40, date: '2028-01-01' }),
      ],
      year: 2028,
      today: new Date(2028, 0, 2, 12, 0, 0),
    });

    expect(result.elapsedDays).toBe(2);
    expect(result.buckets.slice(0, 5).every((b) => b.dayCount === 0)).toBe(true);
    expect(result.weekdayAverage).toBe(0);
    expect(result.weekendAverage).toBe(20);
    expect(result.weekendToWeekdayRatio).toBeNull();
  });

  it('rejects NaN, Infinity, non-positive, sub-cent, and unsafe huge amounts without poisoning metrics', () => {
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'nan', type: 'daily', amount: Number.NaN, date: '2026-01-05' }),
        makeTx({ id: 'inf', type: 'daily', amount: Number.POSITIVE_INFINITY, date: '2026-01-05' }),
        makeTx({ id: 'ninf', type: 'daily', amount: Number.NEGATIVE_INFINITY, date: '2026-01-05' }),
        makeTx({ id: 'zero', type: 'daily', amount: 0, date: '2026-01-05' }),
        makeTx({ id: 'neg', type: 'daily', amount: -25, date: '2026-01-05' }),
        makeTx({ id: 'subcent', type: 'daily', amount: 0.004, date: '2026-01-05' }),
        makeTx({ id: 'huge16', type: 'daily', amount: 1e16, date: '2026-01-05' }),
        makeTx({ id: 'huge307', type: 'daily', amount: 1e307, date: '2026-01-05' }),
        makeTx({ id: 'maxval', type: 'daily', amount: Number.MAX_VALUE, date: '2026-01-05' }),
      ],
      year: 2026,
      today: new Date(2026, 0, 14, 12, 0, 0),
    });

    expect(result.hasActivity).toBe(false);
    expect(result.totalSpending).toBe(0);
    expect(result.weekdayAverage).toBe(0);
    expect(result.weekendAverage).toBe(0);
    expect(result.weekendToWeekdayRatio).toBeNull();
    expect(result.peakDayIndex).toBeNull();
    expect(result.axisMax).toBe(0);
    expect(result.yAxisTicks).toEqual([0]);
    for (const row of result.monthlyRows) {
      for (const cell of row.cells) {
        expect(Number.isFinite(cell.intensity)).toBe(true);
        expect(cell.intensity).toBe(0);
        expect(cell.level).toBe(0);
      }
    }
  });

  it('keeps integer-cent precision and handles tiny (0.01 / 0.1) and large (1e9) amounts cleanly', () => {
    const precision = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'a', type: 'daily', amount: 0.1, date: '2026-01-05' }),
        makeTx({ id: 'b', type: 'daily', amount: 0.2, date: '2026-01-05' }),
        makeTx({ id: 'c', type: 'daily', amount: 19.99, date: '2026-01-06' }),
        makeTx({ id: 'd', type: 'daily', amount: 19.99, date: '2026-01-06' }),
        makeTx({ id: 'e', type: 'daily', amount: 19.99, date: '2026-01-06' }),
      ],
      year: 2026,
      today: new Date(2026, 0, 7, 12, 0, 0),
    });
    expect(precision.buckets[0].total).toBe(0.3);
    expect(precision.buckets[1].total).toBe(59.97);
    expect(precision.totalSpending).toBe(60.27);

    const tiny = computeWeekdayAnalytics({
      transactions: [makeTx({ id: 'cent', type: 'daily', amount: 0.01, date: '2025-01-06' })],
      year: 2025,
      today: new Date(2026, 5, 15, 12, 0, 0),
    });
    expect(tiny.hasActivity).toBe(true);
    expect(tiny.totalSpending).toBe(0.01);
    expect(Number.isFinite(tiny.axisMax)).toBe(true);
    expect(tiny.yAxisTicks[0]).toBe(0);

    const tinyScale = computeWeekdayAnalytics({
      transactions: [makeTx({ id: 'dime', type: 'daily', amount: 0.1, date: '2026-01-05' })],
      year: 2026,
      today: new Date(2026, 0, 5, 12, 0, 0),
    });
    expect(tinyScale.maxBucketAverage).toBe(0.1);
    expect(tinyScale.axisMax).toBe(0.1);
    expect(tinyScale.yAxisTicks[0]).toBe(0);
    expect(tinyScale.yAxisTicks[tinyScale.yAxisTicks.length - 1]).toBe(0.1);

    const huge = computeWeekdayAnalytics({
      transactions: [makeTx({ id: 'b1', type: 'daily', amount: 1_000_000_000, date: '2026-01-05' })],
      year: 2026,
      today: new Date(2026, 0, 5, 12, 0, 0),
    });
    expect(huge.totalSpending).toBe(1_000_000_000);
    expect(huge.axisMax).toBeGreaterThanOrEqual(1_000_000_000);
    expect(Number.isFinite(huge.weekdayAverage)).toBe(true);

    // Accumulation near Number.MAX_SAFE_INTEGER saturates safely without Infinity/NaN
    const nearOverflow = computeWeekdayAnalytics({
      transactions: [
        makeTx({
          id: 'daily-huge',
          type: 'daily',
          amount: 1e13,
          date: '2025-01-01',
          isRecurring: true,
          recurringFrequency: 'daily',
          recurringIndefinite: true,
        }),
      ],
      year: 2025,
      today: new Date(2026, 0, 10, 12, 0, 0),
    });
    expect(Number.isFinite(nearOverflow.totalSpending)).toBe(true);
    expect(Number.isFinite(nearOverflow.weekdayAverage)).toBe(true);
    expect(Number.isFinite(nearOverflow.weekendAverage)).toBe(true);
    expect(Number.isFinite(nearOverflow.weekendToWeekdayRatio ?? 0)).toBe(true);
  });

  it('expands leap-day daily and yearly recurrences cleanly across leap and non-leap years', () => {
    const leapDaily = computeWeekdayAnalytics({
      transactions: [
        makeTx({
          id: 'every-day',
          type: 'daily',
          amount: 10,
          date: '2024-01-01',
          isRecurring: true,
          recurringFrequency: 'daily',
          recurringIndefinite: true,
        }),
      ],
      year: 2024,
      today: new Date(2026, 5, 15, 12, 0, 0),
    });
    expect(leapDaily.elapsedDays).toBe(366);
    expect(leapDaily.totalSpending).toBe(3660);
    expect(leapDaily.weekdayAverage).toBe(10);
    expect(leapDaily.weekendAverage).toBe(10);
    expect(leapDaily.weekendToWeekdayRatio).toBe(1);

    const leapYearly = computeWeekdayAnalytics({
      transactions: [
        makeTx({
          id: 'leap-anniv',
          type: 'daily',
          amount: 100,
          date: '2024-02-29',
          isRecurring: true,
          recurringFrequency: 'yearly',
          recurringIndefinite: true,
        }),
      ],
      year: 2025,
      today: new Date(2026, 5, 15, 12, 0, 0),
    });
    expect(leapYearly.totalSpending).toBe(100);
    // 2025-02-28 is a Friday (index 4)
    expect(leapYearly.buckets[4].transactionCount).toBe(1);
    expect(leapYearly.monthlyRows[1].cells[4].total).toBe(100);
  });

  it('normalizes 12x7 monthly heatmap cells across all quartile levels 0..4', () => {
    // Jan 2026 has 4 Tuesdays (6,13,20,27), 4 Wednesdays (7,14,21,28), 5 Thursdays (1,8,15,22,29), 5 Fridays (2,9,16,23,30), 4 Mondays (5,12,19,26)
    // Choose cell averages of 0, 25, 50, 75, 100 in Jan 2026:
    const result = computeWeekdayAnalytics({
      transactions: [
        makeTx({ id: 'tue', type: 'daily', amount: 100, date: '2026-01-06' }), // 100 / 4 = 25 -> 0.25 -> L1
        makeTx({ id: 'wed', type: 'daily', amount: 200, date: '2026-01-07' }), // 200 / 4 = 50 -> 0.50 -> L2
        makeTx({ id: 'thu', type: 'daily', amount: 375, date: '2026-01-01' }), // 375 / 5 = 75 -> 0.75 -> L3
        makeTx({ id: 'fri', type: 'daily', amount: 500, date: '2026-01-02' }), // 500 / 5 = 100 -> 1.00 -> L4
      ],
      year: 2026,
      today: new Date(2026, 0, 31, 12, 0, 0),
    });

    const jan = result.monthlyRows[0];
    expect(jan.hasElapsedDays).toBe(true);
    expect(jan.cells[0]).toMatchObject({ average: 0, intensity: 0, level: 0 });
    expect(jan.cells[1]).toMatchObject({ average: 25, intensity: 0.25, level: 1 });
    expect(jan.cells[2]).toMatchObject({ average: 50, intensity: 0.5, level: 2 });
    expect(jan.cells[3]).toMatchObject({ average: 75, intensity: 0.75, level: 3 });
    expect(jan.cells[4]).toMatchObject({ average: 100, intensity: 1, level: 4 });
    expect(result.monthlyRows[1].hasElapsedDays).toBe(false);
    for (const row of result.monthlyRows) {
      for (const cell of row.cells) {
        expect(cell.intensity).toBeGreaterThanOrEqual(0);
        expect(cell.intensity).toBeLessThanOrEqual(1);
        expect([0, 1, 2, 3, 4]).toContain(cell.level);
      }
    }
  });

  it('handles invalid today, non-array transactions, and years < 100 defensively', () => {
    const invalidToday = computeWeekdayAnalytics({
      transactions: null as unknown as Transaction[],
      year: 2024,
      today: new Date(NaN),
    });
    expect(invalidToday.year).toBe(2024);
    expect(invalidToday.hasActivity).toBe(false);

    const earlyYear = computeWeekdayAnalytics({
      transactions: [],
      year: 50,
      today: new Date(2026, 5, 15, 12, 0, 0),
    });
    expect(earlyYear.year).toBe(50);
    expect(earlyYear.elapsedDays).toBe(365);
  });
});

describe('formatWeekdayA11yLabel & translations', () => {
  it('formats detailed localized a11y labels, singular/plural grammar, and masks amounts when hidden', () => {
    const bucket = {
      index: 5 as const,
      isWeekend: true,
      total: 420.5,
      average: 84.1,
      dayCount: 5,
      transactionCount: 7,
      sharePercent: 32.5,
    };

    const ptVisible = formatWeekdayA11yLabel(bucket, 'pt', false);
    expect(ptVisible).toContain('Sábado');
    expect(ptVisible).toContain('R$');
    expect(ptVisible).toContain('84,10');
    expect(ptVisible).toContain('420,50');
    expect(ptVisible).toContain('32,5%');

    const ptHidden = formatWeekdayA11yLabel(bucket, 'pt', true);
    expect(ptHidden).toContain('Sábado');
    expect(ptHidden).toContain('•••');
    expect(ptHidden).not.toContain('84,10');
    expect(ptHidden).not.toContain('420,50');

    const enHidden = formatWeekdayA11yLabel(bucket, 'en', true);
    expect(enHidden).toContain('Saturday');
    expect(enHidden).toContain('•••');
    expect(enHidden).not.toContain('84.10');

    const singular = {
      index: 0 as const,
      isWeekend: false,
      total: 25,
      average: 25,
      dayCount: 1,
      transactionCount: 1,
      sharePercent: 100,
    };
    expect(formatWeekdayA11yLabel(singular, 'pt', false)).toContain('1 lançamento em 1 dia');
    expect(formatWeekdayA11yLabel(singular, 'en', false)).toContain('1 entry across 1 day');

    expect(formatSharePercent(32.5, 'pt')).toBe('32,5');
    expect(formatSharePercent(32.5, 'en')).toBe('32.5');
    expect(formatSharePercent(Number.NaN, 'pt')).toBe('0');
  });

  it('keeps weekday.* translation keys and interpolation placeholders in sync between pt and en', () => {
    const ptWeekdayKeys = Object.keys(translations.pt)
      .filter((k) => k.startsWith('weekday.'))
      .sort();
    const enWeekdayKeys = Object.keys(translations.en)
      .filter((k) => k.startsWith('weekday.'))
      .sort();

    expect(ptWeekdayKeys.length).toBeGreaterThan(0);
    expect(ptWeekdayKeys).toEqual(enWeekdayKeys);
    for (const key of ptWeekdayKeys) {
      const ptVal = translations.pt[key as keyof typeof translations.pt];
      const enVal = translations.en[key as keyof typeof translations.en];
      expect(ptVal.trim().length).toBeGreaterThan(0);
      expect(enVal.trim().length).toBeGreaterThan(0);
      const ptTokens = (ptVal.match(/\{\w+\}/g) ?? []).sort();
      const enTokens = (enVal.match(/\{\w+\}/g) ?? []).sort();
      expect(ptTokens).toEqual(enTokens);
    }
  });
});
