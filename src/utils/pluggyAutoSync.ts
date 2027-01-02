import type { PluggySyncRangeDays } from './pluggyPassport';

export const PLUGGY_AUTO_SYNC_ENABLED_KEY = 'pluggy_auto_sync_enabled_v1';
export const PLUGGY_AUTO_SYNC_INTERVAL_KEY = 'pluggy_auto_sync_interval_hours_v1';
export const PLUGGY_AUTO_SYNC_LAST_AT_KEY = 'pluggy_auto_sync_last_at_v1';
export const PLUGGY_AUTO_SYNC_LAST_SUMMARY_KEY = 'pluggy_auto_sync_last_summary_v1';

export const PLUGGY_AUTO_SYNC_INTERVAL_OPTIONS = [1, 4, 12, 24] as const;
export type PluggyAutoSyncIntervalHours = (typeof PLUGGY_AUTO_SYNC_INTERVAL_OPTIONS)[number];

/** Default cooldown between automatic Pluggy pulls (4 hours). */
export const DEFAULT_PLUGGY_AUTO_SYNC_INTERVAL_HOURS: PluggyAutoSyncIntervalHours = 4;
export const DEFAULT_PLUGGY_AUTO_SYNC_COOLDOWN_MS = DEFAULT_PLUGGY_AUTO_SYNC_INTERVAL_HOURS * 60 * 60 * 1000;

export interface PluggyAutoSyncSummary {
  syncedAtIso: string;
  insertedCount: number;
  updatedCount: number;
  detectedRecurringCount: number;
  accountsChecked: number;
  rangeDays: PluggySyncRangeDays;
}

export function parsePluggyAutoSyncEnabled(raw: string | null | undefined): boolean {
  if (raw === '0' || raw === 'false') return false;
  return true; // enabled by default for owner once Pluggy is configured
}

export function parsePluggyAutoSyncIntervalHours(
  raw: string | number | null | undefined,
): PluggyAutoSyncIntervalHours {
  const num = typeof raw === 'number' ? raw : Number(typeof raw === 'string' ? raw.trim() : NaN);
  if (PLUGGY_AUTO_SYNC_INTERVAL_OPTIONS.includes(num as PluggyAutoSyncIntervalHours)) {
    return num as PluggyAutoSyncIntervalHours;
  }
  return DEFAULT_PLUGGY_AUTO_SYNC_INTERVAL_HOURS;
}

export interface ShouldRunPluggyAutoSyncParams {
  isOwner: boolean;
  enabled: boolean;
  isOnline: boolean;
  nowMs: number;
  lastAutoSyncIso: string | null | undefined;
  intervalHours?: PluggyAutoSyncIntervalHours | number;
  cooldownMs?: number;
}

/**
 * Determine whether an automatic background Pluggy pull should run now.
 */
export function shouldRunPluggyAutoSync(params: ShouldRunPluggyAutoSyncParams): boolean {
  if (!params.isOwner || !params.enabled || !params.isOnline) return false;
  const fallbackMs =
    params.intervalHours !== undefined
      ? parsePluggyAutoSyncIntervalHours(params.intervalHours) * 60 * 60 * 1000
      : DEFAULT_PLUGGY_AUTO_SYNC_COOLDOWN_MS;
  const cooldownMs = Math.max(60_000, params.cooldownMs ?? fallbackMs);
  if (!params.lastAutoSyncIso) return true;
  const lastMs = Date.parse(params.lastAutoSyncIso);
  if (!Number.isFinite(lastMs)) return true;
  return params.nowMs - lastMs >= cooldownMs;
}

/**
 * Use a 90-day window on the very first automatic pull so initial history and recurring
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

export function computeNextPluggyAutoSyncIso(
  lastAutoSyncIso: string | null | undefined,
  intervalHours: PluggyAutoSyncIntervalHours,
): string | null {
  if (!lastAutoSyncIso) return null;
  const lastMs = Date.parse(lastAutoSyncIso);
  if (!Number.isFinite(lastMs)) return null;
  return new Date(lastMs + intervalHours * 60 * 60 * 1000).toISOString();
}

export function parsePluggyAutoSyncSummary(
  raw: string | null | undefined,
): PluggyAutoSyncSummary | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PluggyAutoSyncSummary>;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.syncedAtIso !== 'string' || !Number.isFinite(Date.parse(parsed.syncedAtIso))) {
      return null;
    }
    const safeNonNeg = (v: unknown) =>
      typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;
    const rangeDays: PluggySyncRangeDays =
      parsed.rangeDays === 7 || parsed.rangeDays === 30 || parsed.rangeDays === 90 || parsed.rangeDays === 365
        ? parsed.rangeDays
        : 30;
    return {
      syncedAtIso: parsed.syncedAtIso,
      insertedCount: safeNonNeg(parsed.insertedCount),
      updatedCount: safeNonNeg(parsed.updatedCount),
      detectedRecurringCount: safeNonNeg(parsed.detectedRecurringCount),
      accountsChecked: safeNonNeg(parsed.accountsChecked),
      rangeDays,
    };
  } catch {
    return null;
  }
}

export function serializePluggyAutoSyncSummary(summary: PluggyAutoSyncSummary): string {
  return JSON.stringify(summary);
}
