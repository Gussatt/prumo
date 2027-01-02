import { describe, expect, it } from 'vitest';
import { toDateKey } from './dateKey';
import { buildRecurringMonthRhythm } from './recurringRhythm';

describe('buildRecurringMonthRhythm', () => {
  it('handles 28/29/30/31-day months accurately', () => {
    const feb2027 = buildRecurringMonthRhythm({ referenceDateKey: '2027-02-10' });
    expect(feb2027.year).toBe(2027);
    expect(feb2027.month).toBe(2);
    expect(feb2027.daysInMonth).toBe(28);
    expect(feb2027.todayDay).toBe(10);
    expect(feb2027.days).toHaveLength(28);

    const feb2028 = buildRecurringMonthRhythm({ referenceDateKey: '2028-02-29' });
    expect(feb2028.year).toBe(2028);
    expect(feb2028.month).toBe(2);
    expect(feb2028.daysInMonth).toBe(29);
    expect(feb2028.todayDay).toBe(29);
    expect(feb2028.days).toHaveLength(29);

    const apr2027 = buildRecurringMonthRhythm({ referenceDateKey: '2027-04-30' });
    expect(apr2027.daysInMonth).toBe(30);
    expect(apr2027.todayDay).toBe(30);
    expect(apr2027.days).toHaveLength(30);

    const jan2027 = buildRecurringMonthRhythm({ referenceDateKey: '2027-01-31' });
    expect(jan2027.daysInMonth).toBe(31);
    expect(jan2027.todayDay).toBe(31);
    expect(jan2027.days).toHaveLength(31);
  });

  it('clamps day-31 and out-of-range rules safely to month-end', () => {
    const rules = [{ baseDateKey: '2027-01-31', recurringFrequency: 'monthly' as const }];
    const detectedBills = [{ typicalDayOfMonth: 31 }, { typicalDayOfMonth: 45 }];

    const feb2027 = buildRecurringMonthRhythm({
      rules,
      detectedBills,
      referenceDateKey: '2027-02-15',
    });
    expect(feb2027.days[27]).toEqual({
      day: 28,
      activeCount: 1,
      detectedCount: 2,
      totalCount: 3,
    });
    expect(feb2027.peakDays).toEqual([28]);

    const feb2028 = buildRecurringMonthRhythm({
      rules,
      detectedBills,
      referenceDateKey: '2028-02-15',
    });
    expect(feb2028.days[28]).toEqual({
      day: 29,
      activeCount: 1,
      detectedCount: 2,
      totalCount: 3,
    });
    expect(feb2028.peakDays).toEqual([29]);

    const apr2027 = buildRecurringMonthRhythm({
      rules,
      detectedBills: [{ typicalDayOfMonth: 31 }],
      referenceDateKey: '2027-04-12',
    });
    expect(apr2027.days[29]).toEqual({
      day: 30,
      activeCount: 1,
      detectedCount: 1,
      totalCount: 2,
    });
    expect(apr2027.peakDays).toEqual([30]);
  });

  it('stacks duplicate active and detected items on the same day and reports ties in peakDays', () => {
    const result = buildRecurringMonthRhythm({
      referenceDateKey: '2027-01-05',
      rules: [
        { baseDateKey: '2026-10-10', recurringFrequency: 'monthly' },
        { nextDueDateKey: '2027-01-10', recurringFrequency: 'monthly' },
        { baseDateKey: '2026-08-20', recurringFrequency: 'monthly' },
      ],
      detectedBills: [
        { typicalDayOfMonth: 10 },
        { typicalDayOfMonth: 20 },
        { nextExpectedDateYmd: '2027-02-20' },
      ],
    });

    expect(result.days[9]).toEqual({
      day: 10,
      activeCount: 2,
      detectedCount: 1,
      totalCount: 3,
    });
    expect(result.days[19]).toEqual({
      day: 20,
      activeCount: 1,
      detectedCount: 2,
      totalCount: 3,
    });
    expect(result.activeDaysCount).toBe(2);
    expect(result.peakDays).toEqual([10, 20]);
  });

  it('handles yearly leap-day, weekly, and invalid rule dates cleanly', () => {
    const nonLeap = buildRecurringMonthRhythm({
      referenceDateKey: '2027-02-01',
      rules: [
        { baseDateKey: '2028-02-29', recurringFrequency: 'yearly' },
        { baseDateKey: '2027-03-15', recurringFrequency: 'yearly' },
        { baseDateKey: '2027-02-07', recurringFrequency: 'weekly' }, // Sundays: 7, 14, 21, 28
        { baseDateKey: 'invalid-date', nextDueDateKey: '2027-02-30', recurringFrequency: 'monthly' },
      ],
      detectedBills: [
        { typicalDayOfMonth: 0 },
        { typicalDayOfMonth: Number.NaN },
        { nextExpectedDateYmd: 'bad' },
      ],
    });

    expect(nonLeap.days[6].activeCount).toBe(1);
    expect(nonLeap.days[13].activeCount).toBe(1);
    expect(nonLeap.days[20].activeCount).toBe(1);
    expect(nonLeap.days[27].activeCount).toBe(2); // weekly Sunday 28 + clamped leap-day yearly
    expect(nonLeap.activeDaysCount).toBe(4);
    expect(nonLeap.peakDays).toEqual([28]);
  });

  it('falls back to local today for invalid referenceDateKey', () => {
    const now = new Date();
    const expectedKey = toDateKey(now);
    const [expectedYear, expectedMonth, expectedDay] = expectedKey.split('-').map(Number);

    const invalidResult = buildRecurringMonthRhythm({
      referenceDateKey: '2027-02-30',
      rules: [],
      detectedBills: [],
    });
    expect(invalidResult.year).toBe(expectedYear);
    expect(invalidResult.month).toBe(expectedMonth);
    expect(invalidResult.todayDay).toBe(expectedDay);

    const malformedResult = buildRecurringMonthRhythm({
      referenceDateKey: 'not-a-date',
    });
    expect(malformedResult.year).toBe(expectedYear);
    expect(malformedResult.month).toBe(expectedMonth);
    expect(malformedResult.todayDay).toBe(expectedDay);
  });

  it('returns a clean empty state when there are zero bills', () => {
    const empty = buildRecurringMonthRhythm({
      rules: [],
      detectedBills: [],
      referenceDateKey: '2027-01-15',
    });
    expect(empty.days).toHaveLength(31);
    expect(empty.activeDaysCount).toBe(0);
    expect(empty.peakDays).toEqual([]);
    expect(empty.days.every((d) => d.activeCount === 0 && d.detectedCount === 0 && d.totalCount === 0)).toBe(true);
  });

  it('keeps yearly Feb 29 on day 29 in leap year 2028 and skips non-February months', () => {
    const leap = buildRecurringMonthRhythm({
      referenceDateKey: '2028-02-10',
      rules: [{ baseDateKey: '2024-02-29', recurringFrequency: 'yearly' }],
    });
    expect(leap.daysInMonth).toBe(29);
    expect(leap.days[27].activeCount).toBe(0);
    expect(leap.days[28].activeCount).toBe(1);
    expect(leap.peakDays).toEqual([29]);

    const march = buildRecurringMonthRhythm({
      referenceDateKey: '2028-03-10',
      rules: [{ baseDateKey: '2024-02-29', recurringFrequency: 'yearly' }],
    });
    expect(march.activeDaysCount).toBe(0);

    const century1900 = buildRecurringMonthRhythm({ referenceDateKey: '1900-02-01' });
    expect(century1900.daysInMonth).toBe(28);
    const century2000 = buildRecurringMonthRhythm({ referenceDateKey: '2000-02-01' });
    expect(century2000.daysInMonth).toBe(29);
  });

  it('filters truthy deletedAt entries across daily/weekly/monthly/yearly rules and detected bills', () => {
    const result = buildRecurringMonthRhythm({
      referenceDateKey: '2027-02-10',
      rules: [
        { baseDateKey: '2027-02-01', recurringFrequency: 'daily', deletedAt: '2027-02-02T00:00:00.000Z' },
        { baseDateKey: '2027-02-07', recurringFrequency: 'weekly', deletedAt: '2027-02-05T12:00:00.000Z' },
        { baseDateKey: '2027-02-10', recurringFrequency: 'monthly', deletedAt: '2027-02-01' },
        { baseDateKey: '2027-02-12', recurringFrequency: 'yearly', deletedAt: 'deleted' },
        { baseDateKey: '2027-02-15', recurringFrequency: 'monthly', deletedAt: null },
        { baseDateKey: '2027-02-16', recurringFrequency: 'monthly', deletedAt: '' },
      ],
      detectedBills: [
        { typicalDayOfMonth: 20, deletedAt: '2027-02-01T10:00:00.000Z' },
        { typicalDayOfMonth: 21, deletedAt: null },
        { typicalDayOfMonth: 22, deletedAt: '' },
      ],
    });

    expect(result.activeDaysCount).toBe(4);
    expect(result.days[14].activeCount).toBe(1);
    expect(result.days[15].activeCount).toBe(1);
    expect(result.days[19].detectedCount).toBe(0);
    expect(result.days[20].detectedCount).toBe(1);
    expect(result.days[21].detectedCount).toBe(1);
  });

  it('handles numeric extremes, negative/zero days, and prototype-key frequencies without NaN or negative counts', () => {
    const result = buildRecurringMonthRhythm({
      referenceDateKey: '2027-02-10',
      rules: [
        null as unknown as Record<string, never>,
        { baseDateKey: '2027-02-05', recurringFrequency: '__proto__' },
        { baseDateKey: '2027-02-06', recurringFrequency: 'constructor' },
        { baseDateKey: '2027-02-29', nextDueDateKey: '2027-02-07', recurringFrequency: 'monthly' },
        { baseDateKey: '2027-04-31', nextDueDateKey: '2027-13-01', recurringFrequency: 'monthly' },
        { baseDateKey: '   ', nextDueDateKey: '2027-00-10', recurringFrequency: 'monthly' },
      ],
      detectedBills: [
        null as unknown as Record<string, never>,
        { typicalDayOfMonth: Number.NaN, nextExpectedDateYmd: '2027-02-11' },
        { typicalDayOfMonth: Number.POSITIVE_INFINITY },
        { typicalDayOfMonth: Number.NEGATIVE_INFINITY },
        { typicalDayOfMonth: -0 },
        { typicalDayOfMonth: -5 },
        { typicalDayOfMonth: 1.9 },
        { typicalDayOfMonth: 1e16 },
        { typicalDayOfMonth: 1e308 },
        { typicalDayOfMonth: Number.MAX_SAFE_INTEGER },
      ],
    });

    expect(result.days[0].detectedCount).toBe(1); // 1.9 truncated -> day 1
    expect(result.days[4].activeCount).toBe(1); // '__proto__' falls back cleanly
    expect(result.days[5].activeCount).toBe(1); // 'constructor' falls back cleanly
    expect(result.days[6].activeCount).toBe(1); // invalid primary -> valid nextDueDateKey day 7
    expect(result.days[10].detectedCount).toBe(1); // NaN typicalDay -> valid nextExpectedDateYmd day 11
    expect(result.days[27].detectedCount).toBe(3); // 1e16, 1e308, MAX_SAFE_INTEGER clamped to 28

    for (const d of result.days) {
      expect(Number.isInteger(d.activeCount) && d.activeCount >= 0).toBe(true);
      expect(Number.isInteger(d.detectedCount) && d.detectedCount >= 0).toBe(true);
      expect(d.totalCount).toBe(d.activeCount + d.detectedCount);
    }
    expect(result.activeDaysCount).toBeLessThanOrEqual(result.daysInMonth);
    expect(result.peakDays).toEqual([28]);
  });

  it('expands daily rules across all days of the month and handles null array inputs', () => {
    const feb2027 = buildRecurringMonthRhythm({
      referenceDateKey: '2027-02-01',
      rules: [{ baseDateKey: '2027-01-01', recurringFrequency: 'daily' }],
      detectedBills: null,
    });
    expect(feb2027.activeDaysCount).toBe(28);
    expect(feb2027.peakDays).toHaveLength(28);
    expect(feb2027.days.every((d) => d.activeCount === 1 && d.totalCount === 1)).toBe(true);

    const feb2028 = buildRecurringMonthRhythm({
      referenceDateKey: '2028-02-01',
      rules: [{ baseDateKey: '2027-01-01', recurringFrequency: 'daily' }],
    });
    expect(feb2028.activeDaysCount).toBe(29);

    const nullInputs = buildRecurringMonthRhythm({
      referenceDateKey: '2027-01-10',
      rules: null,
      detectedBills: null,
    });
    expect(nullInputs.days).toHaveLength(31);
    expect(nullInputs.activeDaysCount).toBe(0);
    expect(nullInputs.peakDays).toEqual([]);
  });
});
