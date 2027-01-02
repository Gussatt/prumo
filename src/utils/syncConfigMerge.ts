// Keys that are device-local and should never be uploaded to cloud user_config
export const LOCAL_ONLY_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'cloud_migrated_user_id',
  'last_signed_in_user_id',
  'last_synced_at',
  'onboarding_seen',
  'onboarding_nudge_dismissed',
  'imported_statement_refs',
  'prumo_ai_chat_active_id_v1',
]);

export const MERGEABLE_CONFIG_KEYS: ReadonlySet<string> = new Set([
  'confirmed_bills_v1',
  'tag_budgets_v1',
  'credit_card_limits_v1',
  'savings_goals_v1',
  'quick_templates_v1',
  'ignored_duplicates_v1',
  'dismissed_subscriptions_v1',
  'prumo_ai_chat_history_v1',
]);

const OBJECT_MAP_KEYS: ReadonlySet<string> = new Set([
  'confirmed_bills_v1',
  'tag_budgets_v1',
  'credit_card_limits_v1',
]);

const ID_OBJECT_ARRAY_KEYS: ReadonlySet<string> = new Set([
  'savings_goals_v1',
  'quick_templates_v1',
  'prumo_ai_chat_history_v1',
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

function parseTimestamp(value: unknown): number {
  if (typeof value !== 'string' || value.trim() === '') return Number.NaN;
  return Date.parse(value);
}

function isTombstone(item: Record<string, unknown>): boolean {
  return typeof item.deletedAt === 'string' && item.deletedAt.trim().length > 0;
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
    (item) => isPlainObject(item) && typeof item.id === 'string' && item.id.length > 0
  );
}

function mergeIdObjectArray(
  localParsed: unknown,
  remoteParsed: unknown,
  preferRemoteOnConflict: boolean
): string | null {
  if (!isIdObjectArray(localParsed) || !isIdObjectArray(remoteParsed)) {
    return null;
  }

  const mergedById = new Map<string, Record<string, unknown>>();

  for (const remoteItem of remoteParsed) {
    if (UNSAFE_OBJECT_KEYS.has(remoteItem.id)) continue;
    mergedById.set(remoteItem.id, remoteItem);
  }

  for (const localItem of localParsed) {
    if (UNSAFE_OBJECT_KEYS.has(localItem.id)) continue;
    const existingRemote = mergedById.get(localItem.id);
    if (!existingRemote) {
      mergedById.set(localItem.id, localItem);
      continue;
    }

    const localTs = effectiveTimestamp(localItem);
    const remoteTs = effectiveTimestamp(existingRemote);

    if (Number.isFinite(localTs) && Number.isFinite(remoteTs)) {
      if (localTs > remoteTs) {
        mergedById.set(localItem.id, localItem);
      } else if (remoteTs > localTs) {
        mergedById.set(localItem.id, existingRemote);
      } else {
        const localDeleted = isTombstone(localItem);
        const remoteDeleted = isTombstone(existingRemote);
        if (localDeleted !== remoteDeleted) {
          mergedById.set(localItem.id, localDeleted ? localItem : existingRemote);
        } else {
          mergedById.set(localItem.id, preferRemoteOnConflict ? existingRemote : localItem);
        }
      }
    } else {
      mergedById.set(localItem.id, preferRemoteOnConflict ? existingRemote : localItem);
    }
  }

  return JSON.stringify(Array.from(mergedById.values()));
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
    return mergeIdObjectArray(localParsed, remoteParsed, preferRemoteOnConflict);
  }
  if (STRING_ARRAY_KEYS.has(key)) {
    return mergeStringArray(localParsed, remoteParsed);
  }

  return null;
}
