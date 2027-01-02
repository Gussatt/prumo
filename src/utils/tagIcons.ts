export const TAG_ICONS_CONFIG_KEY = 'tag_icons_v1';

export const TAG_ICON_IDS = [
  'coffee',
  'utensils',
  'shopping-cart',
  'shopping-bag',
  'car',
  'fuel',
  'bus',
  'plane',
  'home',
  'zap',
  'droplet',
  'wifi',
  'smartphone',
  'heart-pulse',
  'dumbbell',
  'pill',
  'graduation-cap',
  'book-open',
  'film',
  'music',
  'gamepad-2',
  'paw-print',
  'gift',
  'briefcase',
] as const;

export type TagIconId = (typeof TAG_ICON_IDS)[number];

export const TAG_ICON_ID_SET: ReadonlySet<string> = new Set<string>(TAG_ICON_IDS);

const UNSAFE_OBJECT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const MAX_TAG_ID_LENGTH = 256;

export function isValidTagId(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value.length === 0 || value.length > MAX_TAG_ID_LENGTH) return false;
  const trimmed = value.trim();
  return trimmed.length === value.length && !UNSAFE_OBJECT_KEYS.has(trimmed);
}

function isValidTagIconId(value: unknown): value is TagIconId {
  return typeof value === 'string' && TAG_ICON_ID_SET.has(value);
}

/**
 * Safely parse a persisted `tag_icons_v1` JSON string into a `{ [tagId]: TagIconId }` map.
 * Ignores malformed JSON, non-object JSON, invalid/prototype keys, and non-allowlisted icon IDs.
 */
export function parseTagIconsConfig(
  raw: string | null | undefined,
): Record<string, TagIconId> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, TagIconId> = {};
    for (const [tagId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!isValidTagId(tagId)) continue;
      if (isValidTagIconId(value)) {
        result[tagId] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Serialize a `{ [tagId]: TagIconId }` map into canonical JSON for the `config` table.
 * Drops invalid/prototype keys, non-allowlisted icon IDs, and sorts keys deterministically.
 */
export function serializeTagIconsConfig(
  icons: Record<string, TagIconId | string | null | undefined>,
): string {
  if (!icons || typeof icons !== 'object' || Array.isArray(icons)) {
    return '{}';
  }
  const sanitized: Record<string, TagIconId> = {};
  const keys = Object.keys(icons).sort();
  for (const key of keys) {
    if (!isValidTagId(key)) continue;
    const value = icons[key];
    if (isValidTagIconId(value)) {
      sanitized[key] = value;
    }
  }
  return JSON.stringify(sanitized);
}

/**
 * Resolve the assigned icon ID for a tag, guarding against prototype keys and invalid values.
 * Returns `null` when no valid icon is assigned.
 */
export function resolveTagIconId(
  map: Record<string, TagIconId | string | null | undefined> | null | undefined,
  tagId: string | null | undefined,
): TagIconId | null {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
  if (!isValidTagId(tagId)) return null;
  if (!Object.prototype.hasOwnProperty.call(map, tagId)) return null;
  const value = map[tagId];
  return isValidTagIconId(value) ? value : null;
}
