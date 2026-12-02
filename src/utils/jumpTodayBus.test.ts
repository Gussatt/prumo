import { describe, expect, it, vi } from 'vitest';
import {
  consumePendingJumpToToday,
  emitJumpToToday,
  isSameYearMonth,
  subscribeJumpToToday,
} from './jumpTodayBus';

describe('jumpTodayBus', () => {
  it('delivers jump events synchronously to active subscribers without leaving pending state', () => {
    consumePendingJumpToToday();
    const spy = vi.fn();
    const unsub = subscribeJumpToToday(spy);

    emitJumpToToday();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(consumePendingJumpToToday()).toBe(false);

    unsub();
  });

  it('queues a pending jump when emitted with zero subscribers and clears once consumed', () => {
    consumePendingJumpToToday();
    emitJumpToToday();
    expect(consumePendingJumpToToday()).toBe(true);
    expect(consumePendingJumpToToday()).toBe(false);
  });

  it('compares year and month accurately across distinct Date instances', () => {
    expect(isSameYearMonth(new Date(2026, 11, 1), new Date(2026, 11, 28, 23, 59))).toBe(true);
    expect(isSameYearMonth(new Date(2026, 11, 1), new Date(2027, 0, 1))).toBe(false);
  });
});
