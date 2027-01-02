import {
  AI_CHAT_HISTORY_CONFIG_KEY,
  pruneChatHistory,
  type StoredChatConversation,
} from './aiChatHistory';
import { TAG_ICONS_CONFIG_KEY } from './tagIcons';

// Keys that are device-local and should never be uploaded to cloud user_config
export const LOCAL_ONLY_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'cloud_migrated_user_id',
  'last_signed_in_user_id',
  'last_synced_at',
  'onboarding_seen',
  'onboarding_nudge_dismissed',
  'imported_statement_refs',
  'prumo_ai_chat_active_id_v1',
  'pluggy_auto_sync_last_at_v1',
  'pluggy_auto_sync_last_summary_v1',
]);

export const MERGEABLE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'confirmed_bills_v1',
  'tag_budgets_v1',
  TAG_ICONS_CONFIG_KEY,
  'credit_card_limits_v1',
  'savings_goals_v1',
  'quick_templates_v1',
  'ignored_duplicates_v1',
  'dismissed_subscriptions_v1',
  AI_CHAT_HISTORY_CONFIG_KEY,
]);

// Pure key-union object maps (no per-key tombstones or updatedAt; matches tag_budgets_v1).
// Trade-off: clearing an icon/entry on one device can resurrect during merge if still set on another.
const OBJECT_MAP_KEYS: ReadonlySet<string> = new Set([
  'confirmed_bills_v1',
  'tag_budgets_v1',
  TAG_ICONS_CONFIG_KEY,
  'credit_card_limits_v1',
]);

const ID_OBJECT_ARRAY_KEYS: ReadonlySet<string> = new Set([
  'savings_goals_v1',
  'quick_templates_v1',
  AI_CHAT_HISTORY_CONFIG_KEY,
]);

const STRING_ARRAY_KEYS: ReadonlySet<string> = new Set([
  'ignored_duplicates_v1',
  'dismissed_subscriptions_v1',
]);

const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))?)?$/i;

function parseTimestamp(value: unknown): number {
  if (typeof value !== 'string') return Number.NaN;
  const trimmed = value.trim();
  if (trimmed === '') return Number.NaN;
  const match = ISO_TIMESTAMP_RE.exec(trimmed);
  if (!match) return Number.NaN;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return Number.NaN;
  }

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return Number.NaN;
  }
  if (match[7] !== undefined) {
    const tzHour = Number(match[7]);
    const tzMinute = Number(match[8]);
    if (tzHour > 23 || tzMinute > 59) return Number.NaN;
  }

  return Date.parse(trimmed);
}

function isTombstone(item: Record<string, unknown>): boolean {
  return Number.isFinite(parseTimestamp(item.deletedAt));
}

function effectiveTimestamp(item: Record<string, unknown>): number {
  const updatedTs = parseTimestamp(item.updatedAt);
  const deletedTs = parseTimestamp(item.deletedAt);
  if (Number.isFinite(updatedTs) && Number.isFinite(deletedTs)) {
    return Math.max(updatedTs, deletedTs);
  }
  if (Number.isFinite(updatedTs)) return updatedTs;
  if (Number.isFinite(deletedTs)) return deletedTs;
  return Number.NaN;
}

function mergeObjectMap(
  localParsed: unknown,
  remoteParsed: unknown,
  preferRemoteOnConflict: boolean
): string | null {
  if (!isPlainObject(localParsed) || !isPlainObject(remoteParsed)) {
    return null;
  }

  const merged = Object.create(null) as Record<string, unknown>;

  for (const key of Object.keys(remoteParsed)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue;
    if (Object.prototype.hasOwnProperty.call(localParsed, key)) {
      merged[key] = preferRemoteOnConflict ? remoteParsed[key] : localParsed[key];
    } else {
      merged[key] = remoteParsed[key];
    }
  }

  for (const key of Object.keys(localParsed)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue;
    if (!Object.prototype.hasOwnProperty.call(merged, key)) {
      merged[key] = localParsed[key];
    }
  }

  return JSON.stringify(merged);
}

function isIdObjectArray(value: unknown): value is Array<Record<string, unknown> & { id: string }> {
  if (!Array.isArray(value)) return false;
  return value.every(
    (item) => isPlainObject(item) && typeof item.id === 'string' && item.id.trim().length > 0
  );
}

function pickPreferredIdItem(
  localItem: Record<string, unknown>,
  remoteItem: Record<string, unknown>,
  preferRemoteOnConflict: boolean
): Record<string, unknown> {
  const localTs = effectiveTimestamp(localItem);
  const remoteTs = effectiveTimestamp(remoteItem);

  if (Number.isFinite(localTs) && Number.isFinite(remoteTs)) {
    if (localTs > remoteTs) return localItem;
    if (remoteTs > localTs) return remoteItem;
    const localDeleted = isTombstone(localItem);
    const remoteDeleted = isTombstone(remoteItem);
    if (localDeleted !== remoteDeleted) {
      return localDeleted ? localItem : remoteItem;
    }
    return preferRemoteOnConflict ? remoteItem : localItem;
  }

  return preferRemoteOnConflict ? remoteItem : localItem;
}

function mergeIdObjectArray(
  localParsed: unknown,
  remoteParsed: unknown,
  preferRemoteOnConflict: boolean
): Array<Record<string, unknown>> | null {
  if (!isIdObjectArray(localParsed) || !isIdObjectArray(remoteParsed)) {
    return null;
  }

  const remoteById = new Map<string, Record<string, unknown>>();
  for (const remoteItem of remoteParsed) {
    if (UNSAFE_OBJECT_KEYS.has(remoteItem.id.trim())) continue;
    const existing = remoteById.get(remoteItem.id);
    if (!existing) {
      remoteById.set(remoteItem.id, remoteItem);
    } else {
      remoteById.set(remoteItem.id, pickPreferredIdItem(existing, remoteItem, true));
    }
  }

  const localById = new Map<string, Record<string, unknown>>();
  for (const localItem of localParsed) {
    if (UNSAFE_OBJECT_KEYS.has(localItem.id.trim())) continue;
    const existing = localById.get(localItem.id);
    if (!existing) {
      localById.set(localItem.id, localItem);
    } else {
      localById.set(localItem.id, pickPreferredIdItem(existing, localItem, true));
    }
  }

  const mergedById = new Map<string, Record<string, unknown>>(remoteById);
  for (const [id, localItem] of localById.entries()) {
    const existingRemote = mergedById.get(id);
    if (!existingRemote) {
      mergedById.set(id, localItem);
    } else {
      mergedById.set(
        id,
        pickPreferredIdItem(localItem, existingRemote, preferRemoteOnConflict)
      );
    }
  }

  return Array.from(mergedById.values());
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function mergeStringArray(localParsed: unknown, remoteParsed: unknown): string | null {
  if (!isStringArray(localParsed) || !isStringArray(remoteParsed)) {
    return null;
  }

  const seen = new Set<string>();
  const merged: string[] = [];

  for (const item of remoteParsed) {
    if (!seen.has(item)) {
      seen.add(item);
      merged.push(item);
    }
  }

  for (const item of localParsed) {
    if (!seen.has(item)) {
      seen.add(item);
      merged.push(item);
    }
  }

  return JSON.stringify(merged);
}

/**
 * Pure per-item merger for known JSON config blobs in `user_config`.
 * Returns `null` when the key is not mergeable or either side is empty/malformed,
 * signalling the caller to fall back to standard Last-Write-Wins resolution.
 */
export function mergeConfigBlobValue(
  key: string,
  localRaw: string | null | undefined,
  remoteRaw: string | null | undefined,
  preferRemoteOnConflict: boolean
): string | null {
  if (!MERGEABLE_CONFIG_KEYS.has(key)) {
    return null;
  }
  if (
    typeof localRaw !== 'string' ||
    typeof remoteRaw !== 'string' ||
    localRaw.trim() === '' ||
    remoteRaw.trim() === ''
  ) {
    return null;
  }

  let localParsed: unknown;
  let remoteParsed: unknown;
  try {
    localParsed = JSON.parse(localRaw);
    remoteParsed = JSON.parse(remoteRaw);
  } catch {
    return null;
  }

  if (OBJECT_MAP_KEYS.has(key)) {
    return mergeObjectMap(localParsed, remoteParsed, preferRemoteOnConflict);
  }
  if (ID_OBJECT_ARRAY_KEYS.has(key)) {
    const merged = mergeIdObjectArray(localParsed, remoteParsed, preferRemoteOnConflict);
    if (merged === null) {
      return null;
    }
    if (key === AI_CHAT_HISTORY_CONFIG_KEY) {
      return JSON.stringify(pruneChatHistory(merged as unknown as StoredChatConversation[]));
    }
    return JSON.stringify(merged);
  }
  if (STRING_ARRAY_KEYS.has(key)) {
    return mergeStringArray(localParsed, remoteParsed);
  }

  return null;
}
