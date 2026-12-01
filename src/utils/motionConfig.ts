/**
 * Centralized motion timing, spring presets, and pure animation helpers.
 */

export const MOTION = {
  fast: 150,
  normal: 220,
  smooth: 280,
  modalExit: 170,
  staggerStep: 40,
} as const;

export const SPRING = {
  snappy: { friction: 10, tension: 180 },
  bouncy: { friction: 7, tension: 150 },
  gentle: { friction: 12, tension: 120 },
} as const;

/**
 * Returns a horizontal slide offset in pixels for directional transitions.
 * Positive direction (navigating forward) slides in from the right (+distance);
 * negative direction (navigating backward) slides in from the left (-distance).
 */
export function getDirectionOffset(direction: -1 | 0 | 1, distance = 18): number {
  if (direction === 0) return 0;
  return direction * distance;
}

/**
 * Clamps a progress percentage to [0, 100], returning 0 for non-finite inputs.
 */
export function clampProgress(percent: number): number {
  if (!Number.isFinite(percent)) return 0;
  return Math.max(0, Math.min(100, percent));
}

export interface MonthScrollStepResult {
  action: 'scroll' | 'shift-and-scroll';
  targetX: number;
  monthDelta?: -1 | 1;
  instantX?: number;
}

/**
 * Computes whether stepping a horizontal multi-month viewport by one month
 * should smoothly scroll within the current window or shift the date range
 * first and then glide into the newly revealed month.
 */
export function computeHorizontalMonthStep(
  scrollX: number,
  maxScroll: number,
  stride: number,
  delta: -1 | 1,
  edgeThreshold = 24,
): MonthScrollStepResult {
  const safeMax = Math.max(0, maxScroll);
  const safeScroll = Math.max(0, Math.min(safeMax, scrollX));
  const safeStride = Math.max(1, stride);

  if (delta > 0) {
    if (safeScroll < safeMax - edgeThreshold) {
      const nextIndex = Math.floor((safeScroll + edgeThreshold) / safeStride) + 1;
      return {
        action: 'scroll',
        targetX: Math.min(safeMax, nextIndex * safeStride),
      };
    }
    return {
      action: 'shift-and-scroll',
      monthDelta: 1,
      instantX: Math.max(0, safeScroll - safeStride),
      targetX: safeMax,
    };
  }

  if (safeScroll > edgeThreshold) {
    const prevIndex = Math.ceil((safeScroll - edgeThreshold) / safeStride) - 1;
    return {
      action: 'scroll',
      targetX: Math.max(0, prevIndex * safeStride),
    };
  }
  return {
    action: 'shift-and-scroll',
    monthDelta: -1,
    instantX: safeStride,
    targetX: 0,
  };
}
