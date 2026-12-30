import { describe, it, expect } from 'vitest';
import {
  toDateKey,
  parseDateKey,
  toLocalNoonDate,
  getDateKey,
  toLocalDateString,
  toLocalNoonIso,
} from './dateKey';

describe('dateKey', () => {
  it('formats local dates without timezone shift', () => {
    const d = new Date(2026, 0, 5, 0, 0, 0);
    expect(toDateKey(d)).toBe('2026-01-05');
    expect(toDateKey(new Date(NaN))).toBe('');
  });

  it('round-trips YYYY-MM-DD strings at local noon', () => {
    const d = parseDateKey('2026-11-28');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(10);
    expect(d.getDate()).toBe(28);
    expect(d.getHours()).toBe(12);
    expect(getDateKey('2026-11-28')).toBe('2026-11-28');
  });

  it('returns Invalid Date for malformed or impossible date keys in parseDateKey', () => {
    expect(Number.isNaN(parseDateKey('').getTime())).toBe(true);
    expect(Number.isNaN(parseDateKey('invalid').getTime())).toBe(true);
    expect(Number.isNaN(parseDateKey('2026-3-5').getTime())).toBe(true);
    expect(Number.isNaN(parseDateKey('2026-02-30').getTime())).toBe(true);
    expect(Number.isNaN(parseDateKey('2026-13-01').getTime())).toBe(true);
  });

  it('parses leading YYYY-MM-DD from ISO midnight UTC strings without UTC offset shifting', () => {
    const d = toLocalNoonDate('2026-03-15T00:00:00.000Z');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(2);
    expect(d.getDate()).toBe(15);
    expect(d.getHours()).toBe(12);
    expect(getDateKey('2026-03-15T00:00:00.000Z')).toBe('2026-03-15');
    expect(getDateKey('2026-03-15T23:59:59.999Z')).toBe('2026-03-15');
  });

  it('returns Invalid Date for invalid inputs in toLocalNoonDate', () => {
    expect(Number.isNaN(toLocalNoonDate('not-a-date').getTime())).toBe(true);
    expect(Number.isNaN(toLocalNoonDate(new Date(NaN)).getTime())).toBe(true);
    expect(getDateKey('not-a-date')).toBe('');
  });

  it('serializes canonical local date strings and local-noon ISO without shifting', () => {
    const localMidnight = new Date(2026, 2, 15, 0, 0, 0);
    expect(toLocalDateString(localMidnight)).toBe('2026-03-15');
    expect(toLocalNoonIso(localMidnight)).toBe('2026-03-15T12:00:00.000Z');
    expect(toLocalNoonIso('2026-03-15T00:00:00.000Z')).toBe('2026-03-15T12:00:00.000Z');
    expect(toLocalDateString('invalid')).toBe('');
    expect(toLocalNoonIso('invalid')).toBe('');
  });

  it('preserves years 0000-0099 without JavaScript 1900-1999 century shift', () => {
    const y50 = parseDateKey('0050-03-15');
    expect(y50.getFullYear()).toBe(50);
    expect(y50.getMonth()).toBe(2);
    expect(y50.getDate()).toBe(15);
    expect(y50.getHours()).toBe(12);
    expect(toDateKey(y50)).toBe('0050-03-15');
    expect(toDateKey(toLocalNoonDate(y50))).toBe('0050-03-15');

    const y0Leap = parseDateKey('0000-02-29');
    expect(y0Leap.getFullYear()).toBe(0);
    expect(y0Leap.getMonth()).toBe(1);
    expect(y0Leap.getDate()).toBe(29);
    expect(toDateKey(y0Leap)).toBe('0000-02-29');

    const y99 = toLocalNoonDate('0099-12-31T00:00:00.000Z');
    expect(y99.getFullYear()).toBe(99);
    expect(y99.getMonth()).toBe(11);
    expect(y99.getDate()).toBe(31);
    expect(y99.getHours()).toBe(12);
    expect(toDateKey(y99)).toBe('0099-12-31');

    // Invalid calendar dates in sub-100 years must still be rejected
    expect(Number.isNaN(parseDateKey('0050-02-30').getTime())).toBe(true);
    expect(Number.isNaN(toLocalNoonDate('0050-02-30').getTime())).toBe(true);
    expect(Number.isNaN(parseDateKey('0001-02-29').getTime())).toBe(true);
  });

  it('keeps local-noon date keys stable across DST transition boundaries', () => {
    for (const dstDate of ['2018-11-04', '2019-02-17', '2026-03-08', '2026-11-01']) {
      const parsed = parseDateKey(dstDate);
      expect(toDateKey(parsed)).toBe(dstDate);
      expect(parsed.getHours()).toBe(12);
      expect(getDateKey(`${dstDate}T00:00:00.000Z`)).toBe(dstDate);
      expect(toLocalNoonIso(parsed)).toBe(`${dstDate}T12:00:00.000Z`);
    }
  });
});
