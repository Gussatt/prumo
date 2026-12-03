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
});
