/**
 * Config keys that are strictly device-local and must neither be uploaded to
 * cloud `user_config` nor trigger automatic cloud sync pushes when mutated.
 */
export const LOCAL_ONLY_CONFIG_KEYS = new Set<string>([
  'cloud_migrated_user_id',
  'last_signed_in_user_id',
  'last_synced_at',
  'last_pushed_by_table',
  'onboarding_seen',
  'onboarding_nudge_dismissed',
  'imported_statement_refs',
  'pluggy_auto_sync_last_at_v1',
]);

export function isLocalOnlyConfigKey(key: string): boolean {
  return LOCAL_ONLY_CONFIG_KEYS.has(key);
}
