export const DEFAULT_PLUGGY_OWNER_EMAILS = ['gustavoasaturnino@gmail.com'] as const;

export interface PluggyOwnerCandidate {
  email?: string | null;
  id?: string | null;
}

function parseEmailList(raw: string | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0 && entry.includes('@'));
}

/**
 * Resolve the effective Pluggy Passport owner allowlist.
 * Defaults strictly to the single personal owner email when no env override is set.
 */
export function resolvePluggyOwnerEmails(envEmails?: string): string[] {
  const rawEnv =
    envEmails !== undefined
      ? envEmails
      : typeof process !== 'undefined' && process?.env
        ? process.env.EXPO_PUBLIC_PLUGGY_OWNER_EMAILS
        : undefined;
  const parsed = parseEmailList(rawEnv);
  if (parsed.length > 0) {
    return Array.from(new Set(parsed));
  }
  return [...DEFAULT_PLUGGY_OWNER_EMAILS];
}

/**
 * Defense-in-depth UI gate ensuring Pluggy Passport stays strictly restricted
 * to the owner's personal account. Server-side authorization is also enforced
 * inside the `prumo-pluggy-passport` Supabase Edge Function.
 */
export function isPluggyPassportOwner(
  user: PluggyOwnerCandidate | null | undefined,
  envEmails?: string,
): boolean {
  if (!user || typeof user.email !== 'string') return false;
  const normalized = user.email.trim().toLowerCase();
  if (!normalized || !normalized.includes('@')) return false;
  const allowlist = resolvePluggyOwnerEmails(envEmails);
  return allowlist.includes(normalized);
}
