import { describe, it, expect } from 'vitest';
import { toDateKey, parseDateKey, getDateKey } from './dateKey';

describe('dateKey', () => {
  it('formats local dates without timezone shift', () => {
    const d = new Date(2026, 0, 5, 0, 0, 0);
    expect(toDateKey(d)).toBe('2026-01-05');
  });

  it('round-trips YYYY-MM-DD strings at local noon', () => {
    const d = parseDateKey('2026-11-28');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(10);
    expect(d.getDate()).toBe(28);
    expect(d.getHours()).toBe(12);
    expect(getDateKey('2026-11-28')).toBe('2026-11-28');
  });
});
