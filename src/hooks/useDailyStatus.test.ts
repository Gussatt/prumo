import { describe, it, expect, vi, beforeEach } from 'vitest';

const execMock = vi.fn();

// Mock the db module to avoid pulling in expo-sqlite / react-native
vi.mock('../db/db', () => ({
  db: { query: vi.fn(), exec: (...args: unknown[]) => execMock(...args) },
  useSQL: vi.fn(() => []),
  nowIso: () => '2026-12-02T12:00:00.000Z',
}));

import { buildDateKey, toggleDailyStatusDate } from './useDailyStatus';

describe('buildDateKey', () => {
  beforeEach(() => {
    execMock.mockReset();
  });

  it('formats a year, month (0-indexed), and day into YYYY-MM-DD', () => {
    expect(buildDateKey(2026, 5, 18)).toBe('2026-06-18');
  });

  it('zero-pads single-digit months and days', () => {
    expect(buildDateKey(2026, 0, 3)).toBe('2026-01-03');
  });

  it('toggles daily_status atomically with INSERT ... ON CONFLICT(date) DO UPDATE', async () => {
    await toggleDailyStatusDate('2026-12-02');
    expect(execMock).toHaveBeenCalledTimes(1);
    const [sql, params] = execMock.mock.calls[0];
    expect(sql).toContain('INSERT INTO daily_status');
    expect(sql).toContain('ON CONFLICT(date) DO UPDATE SET');
    expect(params).toEqual(['2026-12-02', '2026-12-02T12:00:00.000Z']);
  });
});
