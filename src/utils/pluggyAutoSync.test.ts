import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLUGGY_AUTO_SYNC_INTERVAL_HOURS,
  computeNextPluggyAutoSyncIso,
  computePluggyAutoSyncRangeDays,
  parsePluggyAutoSyncEnabled,
  parsePluggyAutoSyncIntervalHours,
  parsePluggyAutoSyncSummary,
  serializePluggyAutoSyncSummary,
  shouldRunPluggyAutoSync,
} from './pluggyAutoSync';

describe('pluggyAutoSync', () => {
  it('defaults enabled to true unless explicitly disabled', () => {
    expect(parsePluggyAutoSyncEnabled(null)).toBe(true);
    expect(parsePluggyAutoSyncEnabled(undefined)).toBe(true);
    expect(parsePluggyAutoSyncEnabled('1')).toBe(true);
    expect(parsePluggyAutoSyncEnabled('0')).toBe(false);
    expect(parsePluggyAutoSyncEnabled('false')).toBe(false);
  });

  it('validates interval hours against allowed cadence options', () => {
    expect(parsePluggyAutoSyncIntervalHours('1')).toBe(1);
    expect(parsePluggyAutoSyncIntervalHours('12')).toBe(12);
    expect(parsePluggyAutoSyncIntervalHours(24)).toBe(24);
    expect(parsePluggyAutoSyncIntervalHours('99')).toBe(DEFAULT_PLUGGY_AUTO_SYNC_INTERVAL_HOURS);
    expect(parsePluggyAutoSyncIntervalHours(null)).toBe(DEFAULT_PLUGGY_AUTO_SYNC_INTERVAL_HOURS);
  });

  it('gates execution strictly by owner, enabled, online, and interval cooldown', () => {
    const baseMs = Date.parse('2026-12-20T12:00:00.000Z');
    const twoHoursAgo = new Date(baseMs - 2 * 60 * 60 * 1000).toISOString();
    const fiveHoursAgo = new Date(baseMs - 5 * 60 * 60 * 1000).toISOString();

    expect(
      shouldRunPluggyAutoSync({ isOwner: false, enabled: true, isOnline: true, nowMs: baseMs, lastAutoSyncIso: null }),
    ).toBe(false);
    expect(
      shouldRunPluggyAutoSync({ isOwner: true, enabled: false, isOnline: true, nowMs: baseMs, lastAutoSyncIso: null }),
    ).toBe(false);
    expect(
      shouldRunPluggyAutoSync({ isOwner: true, enabled: true, isOnline: false, nowMs: baseMs, lastAutoSyncIso: null }),
    ).toBe(false);
    expect(
      shouldRunPluggyAutoSync({ isOwner: true, enabled: true, isOnline: true, nowMs: baseMs, lastAutoSyncIso: null }),
    ).toBe(true);
    expect(
      shouldRunPluggyAutoSync({
        isOwner: true,
        enabled: true,
        isOnline: true,
        nowMs: baseMs,
        lastAutoSyncIso: twoHoursAgo,
        intervalHours: 4,
      }),
    ).toBe(false);
    expect(
      shouldRunPluggyAutoSync({
        isOwner: true,
        enabled: true,
        isOnline: true,
        nowMs: baseMs,
        lastAutoSyncIso: twoHoursAgo,
        intervalHours: 1,
      }),
    ).toBe(true);
    expect(
      shouldRunPluggyAutoSync({
        isOwner: true,
        enabled: true,
        isOnline: true,
        nowMs: baseMs,
        lastAutoSyncIso: fiveHoursAgo,
        intervalHours: 4,
      }),
    ).toBe(true);
  });

  it('uses 90d on first sync and 30d incrementally afterward', () => {
    expect(computePluggyAutoSyncRangeDays(null)).toBe(90);
    expect(computePluggyAutoSyncRangeDays('invalid')).toBe(90);
    expect(computePluggyAutoSyncRangeDays('2026-12-20T12:00:00.000Z')).toBe(30);
  });

  it('computes next sync timestamp and round-trips summary JSON safely', () => {
    const last = '2026-12-20T12:00:00.000Z';
    expect(computeNextPluggyAutoSyncIso(last, 4)).toBe('2026-12-20T16:00:00.000Z');
    expect(computeNextPluggyAutoSyncIso(null, 4)).toBeNull();

    const raw = serializePluggyAutoSyncSummary({
      syncedAtIso: last,
      insertedCount: 3,
      updatedCount: 1,
      detectedRecurringCount: 2,
      accountsChecked: 4,
      rangeDays: 90,
    });
    expect(parsePluggyAutoSyncSummary(raw)).toEqual({
      syncedAtIso: last,
      insertedCount: 3,
      updatedCount: 1,
      detectedRecurringCount: 2,
      accountsChecked: 4,
      rangeDays: 90,
    });
    expect(parsePluggyAutoSyncSummary('not-json')).toBeNull();
  });
});
