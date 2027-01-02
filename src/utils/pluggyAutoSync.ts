import type { PluggySyncRangeDays } from './pluggyPassport';

export const PLUGGY_AUTO_SYNC_ENABLED_KEY = 'pluggy_auto_sync_enabled_v1';
export const PLUGGY_AUTO_SYNC_LAST_AT_KEY = 'pluggy_auto_sync_last_at_v1';

/** Default cooldown between automatic Pluggy pulls (4 hours). */
export const DEFAULT_PLUGGY_AUTO_SYNC_COOLDOWN_MS = 4 * 60 * 60 * 1000;

export function parsePluggyAutoSyncEnabled(raw: string | null | undefined): boolean {
  if (raw === '0' || raw === 'false') return false;
  return true; // enabled by default for owner once Pluggy is configured
}

export interface ShouldRunPluggyAutoSyncParams {
  isOwner: boolean;
  enabled: boolean;
  isOnline: boolean;
  nowMs: number;
  lastAutoSyncIso: string | null | undefined;
  cooldownMs?: number;
}

/**
 * Determine whether an automatic background Pluggy pull should run now.
 */
export function shouldRunPluggyAutoSync(params: ShouldRunPluggyAutoSyncParams): boolean {
  if (!params.isOwner || !params.enabled || !params.isOnline) return false;
  const cooldownMs = Math.max(60_000, params.cooldownMs ?? DEFAULT_PLUGGY_AUTO_SYNC_COOLDOWN_MS);
  if (!params.lastAutoSyncIso) return true;
  const lastMs = Date.parse(params.lastAutoSyncIso);
  if (!Number.isFinite(lastMs)) return true;
  return params.nowMs - lastMs >= cooldownMs;
}

/**
 * Use a 90-day window on the very first automatic pull so initial history & recurring
 * utilities populate immediately, then 30-day incremental pulls afterward for speed.
 */
export function computePluggyAutoSyncRangeDays(
  lastAutoSyncIso: string | null | undefined,
): PluggySyncRangeDays {
  if (!lastAutoSyncIso || !Number.isFinite(Date.parse(lastAutoSyncIso))) {
    return 90;
  }
  return 30;
}
