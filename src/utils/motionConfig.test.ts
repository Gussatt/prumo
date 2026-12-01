import { describe, expect, it } from 'vitest';
import {
  clampProgress,
  computeHorizontalMonthStep,
  getDirectionOffset,
  MOTION,
  SPRING,
} from './motionConfig';

describe('motionConfig', () => {
  it('defines consistent duration and spring tokens', () => {
    expect(MOTION.fast).toBeLessThan(MOTION.normal);
    expect(MOTION.normal).toBeLessThan(MOTION.smooth);
    expect(MOTION.modalExit).toBeGreaterThan(0);
    expect(SPRING.snappy.tension).toBeGreaterThan(SPRING.gentle.tension);
  });

  it('computes directional offsets without -0', () => {
    expect(getDirectionOffset(1)).toBe(18);
    expect(getDirectionOffset(-1)).toBe(-18);
    expect(Object.is(getDirectionOffset(0), 0)).toBe(true);
    expect(getDirectionOffset(1, 24)).toBe(24);
    expect(getDirectionOffset(-1, 24)).toBe(-24);
  });

  it('clamps progress percentages safely to [0, 100]', () => {
    expect(clampProgress(-15)).toBe(0);
    expect(clampProgress(0)).toBe(0);
    expect(clampProgress(42.5)).toBe(42.5);
    expect(clampProgress(120)).toBe(100);
    expect(clampProgress(Number.NaN)).toBe(0);
    expect(clampProgress(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it('computes horizontal month scroll steps within bounds', () => {
    const stride = 860;
    const maxScroll = 9460;

    expect(computeHorizontalMonthStep(0, maxScroll, stride, 1)).toEqual({
      action: 'scroll',
      targetX: 860,
    });
    expect(computeHorizontalMonthStep(860, maxScroll, stride, 1)).toEqual({
      action: 'scroll',
      targetX: 1720,
    });
    expect(computeHorizontalMonthStep(300, maxScroll, stride, 1)).toEqual({
      action: 'scroll',
      targetX: 860,
    });
    expect(computeHorizontalMonthStep(860, maxScroll, stride, -1)).toEqual({
      action: 'scroll',
      targetX: 0,
    });
    expect(computeHorizontalMonthStep(300, maxScroll, stride, -1)).toEqual({
      action: 'scroll',
      targetX: 0,
    });
  });

  it('shifts month window when stepping past horizontal scroll edges', () => {
    const stride = 860;
    const maxScroll = 9460;

    expect(computeHorizontalMonthStep(0, maxScroll, stride, -1)).toEqual({
      action: 'shift-and-scroll',
      monthDelta: -1,
      instantX: 860,
      targetX: 0,
    });
    expect(computeHorizontalMonthStep(maxScroll, maxScroll, stride, 1)).toEqual({
      action: 'shift-and-scroll',
      monthDelta: 1,
      instantX: maxScroll - stride,
      targetX: maxScroll,
    });
  });
});
