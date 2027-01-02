import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLUGGY_AUTO_SYNC_COOLDOWN_MS,
  computePluggyAutoSyncRangeDays,
  parsePluggyAutoSyncEnabled,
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

  it('enforces owner, enabled, online, and cooldown gates', () => {
    const nowMs = Date.parse('2027-01-01T16:00:00.000Z');
    const recentIso = '2027-01-01T14:00:00.000Z'; // 2h ago
    const staleIso = '2027-01-01T10:00:00.000Z'; // 6h ago

    expect(
      shouldRunPluggyAutoSync({
        isOwner: false,
        enabled: true,
        isOnline: true,
        nowMs,
        lastAutoSyncIso: null,
      }),
    ).toBe(false);

    expect(
      shouldRunPluggyAutoSync({
        isOwner: true,
        enabled: false,
        isOnline: true,
        nowMs,
        lastAutoSyncIso: null,
      }),
    ).toBe(false);

    expect(
      shouldRunPluggyAutoSync({
        isOwner: true,
        enabled: true,
        isOnline: false,
        nowMs,
        lastAutoSyncIso: null,
      }),
    ).toBe(false);

    expect(
      shouldRunPluggyAutoSync({
        isOwner: true,
        enabled: true,
        isOnline: true,
        nowMs,
        lastAutoSyncIso: recentIso,
        cooldownMs: DEFAULT_PLUGGY_AUTO_SYNC_COOLDOWN_MS,
      }),
    ).toBe(false);

    expect(
      shouldRunPluggyAutoSync({
        isOwner: true,
        enabled: true,
        isOnline: true,
        nowMs,
        lastAutoSyncIso: staleIso,
        cooldownMs: DEFAULT_PLUGGY_AUTO_SYNC_COOLDOWN_MS,
      }),
    ).toBe(true);
  });

  it('uses 90 days on first automatic pull and 30 days on subsequent pulls', () => {
    expect(computePluggyAutoSyncRangeDays(null)).toBe(90);
    expect(computePluggyAutoSyncRangeDays('invalid')).toBe(90);
    expect(computePluggyAutoSyncRangeDays('2027-01-01T10:00:00.000Z')).toBe(30);
  });
});
