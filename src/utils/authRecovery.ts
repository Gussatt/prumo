export interface ParsedAuthRedirect {
  accessToken: string | null;
  refreshToken: string | null;
  code: string | null;
  flowId: string | null;
  type: string | null;
  error: string | null;
  errorCode: string | null;
  errorDescription: string | null;
  routePath: string | null;
  isAuthCallback: boolean;
  isRecovery: boolean;
}

const EMPTY_AUTH_REDIRECT: ParsedAuthRedirect = {
  accessToken: null,
  refreshToken: null,
  code: null,
  flowId: null,
  type: null,
  error: null,
  errorCode: null,
  errorDescription: null,
  routePath: null,
  isAuthCallback: false,
  isRecovery: false,
};

const ALLOWED_PROTOCOLS = new Set(['https:', 'http:', 'prumo:', 'exp:', 'exps:']);

function extractRoutePath(parsedUrl: URL): string {
  const protocol = parsedUrl.protocol.toLowerCase();
  if (protocol === 'prumo:') {
    const segments = [parsedUrl.hostname, ...parsedUrl.pathname.split('/')].filter(Boolean);
    return `/${segments.join('/')}`;
  }
  if (protocol === 'exp:' || protocol === 'exps:') {
    const expoMarker = '/--/';
    const markerIdx = parsedUrl.pathname.indexOf(expoMarker);
    if (markerIdx >= 0) {
      const afterMarker = parsedUrl.pathname.slice(markerIdx + expoMarker.length);
      return `/${afterMarker.split('/').filter(Boolean).join('/')}`;
    }
  }
  const cleanSegments = parsedUrl.pathname.split('/').filter(Boolean);
  return `/${cleanSegments.join('/')}`;
}

function normalizeFragmentParams(rawHash: string): string {
  const withoutHash = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  if (!withoutHash) return '';
  if (withoutHash.startsWith('/')) {
    const queryIdx = withoutHash.indexOf('?');
    return queryIdx >= 0 ? withoutHash.slice(queryIdx + 1) : '';
  }
  return withoutHash.startsWith('?') ? withoutHash.slice(1) : withoutHash;
}

function getNonEmptyParam(
  primary: URLSearchParams,
  secondary: URLSearchParams,
  key: string
): string | null {
  const first = primary.get(key)?.trim();
  if (first) return first;
  const second = secondary.get(key)?.trim();
  if (second) return second;
  return null;
}

/**
 * Pure URL parser for Supabase Auth redirects across Web (`https://...`),
 * custom native scheme (`prumo://auth/login...`, `prumo://auth/callback...`),
 * Expo dev URLs (`exp://.../--/auth/callback...`), and relative web hashes/queries.
 *
 * Supports both Implicit hash tokens (`#access_token=...&refresh_token=...&type=recovery`)
 * and PKCE query codes (`?code=...&type=recovery`).
 */
export function parseAuthRedirectUrl(rawUrl: string | null | undefined): ParsedAuthRedirect {
  if (typeof rawUrl !== 'string') {
    return { ...EMPTY_AUTH_REDIRECT };
  }

  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return { ...EMPTY_AUTH_REDIRECT };
  }

  let parsedUrl: URL;
  try {
    if (trimmed.startsWith('#') || trimmed.startsWith('?') || trimmed.startsWith('/')) {
      const prefix = trimmed.startsWith('/') ? '' : '/';
      parsedUrl = new URL(`${prefix}${trimmed}`, 'https://prumo.local');
    } else {
      parsedUrl = new URL(trimmed);
    }
  } catch {
    return { ...EMPTY_AUTH_REDIRECT };
  }

  const protocol = parsedUrl.protocol.toLowerCase();
  if (!ALLOWED_PROTOCOLS.has(protocol)) {
    return { ...EMPTY_AUTH_REDIRECT };
  }

  const routePath = extractRoutePath(parsedUrl);
  const rawQuery = parsedUrl.search.startsWith('?') ? parsedUrl.search.slice(1) : parsedUrl.search;
  const rawFragment = normalizeFragmentParams(parsedUrl.hash);

  const hashParams = new URLSearchParams(rawFragment);
  const queryParams = new URLSearchParams(rawQuery);

  const accessToken = getNonEmptyParam(hashParams, queryParams, 'access_token');
  const refreshToken = getNonEmptyParam(hashParams, queryParams, 'refresh_token');
  const code = getNonEmptyParam(queryParams, hashParams, 'code');
  const flowId = getNonEmptyParam(queryParams, hashParams, 'sb_flow_id');
  const rawType = getNonEmptyParam(hashParams, queryParams, 'type');
  const type = rawType ? rawType.toLowerCase() : null;
  const error = getNonEmptyParam(hashParams, queryParams, 'error');
  const errorCode = getNonEmptyParam(hashParams, queryParams, 'error_code');
  const errorDescription = getNonEmptyParam(hashParams, queryParams, 'error_description');

  const hasSessionTokens = Boolean(accessToken && refreshToken);
  const hasPkceCode = Boolean(code);
  const hasAuthError = Boolean(error || errorCode || errorDescription);
  const isCallbackRoute = routePath === '/auth/callback';

  const isAuthCallback = hasSessionTokens || hasPkceCode || hasAuthError || isCallbackRoute;
  const isRecovery = type === 'recovery' && !hasAuthError;

  return {
    accessToken,
    refreshToken,
    code,
    flowId,
    type,
    error,
    errorCode,
    errorDescription,
    routePath,
    isAuthCallback,
    isRecovery,
  };
}

export function isAuthCallbackUrl(rawUrl: string | null | undefined): boolean {
  return parseAuthRedirectUrl(rawUrl).isAuthCallback;
}

export function isRecoveryRedirectUrl(rawUrl: string | null | undefined): boolean {
  return parseAuthRedirectUrl(rawUrl).isRecovery;
}

/**
 * Computes a canonical deduplication key for an actionable auth redirect URL so
 * single-use PKCE codes or implicit tokens are never exchanged twice when OS
 * deep-link listeners emit both `getInitialURL()` and a `'url'` event.
 */
export function getAuthRedirectDedupKey(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const parsed = parseAuthRedirectUrl(trimmed);
  if (!parsed.isAuthCallback) return null;

  if (parsed.code) {
    return `code:${parsed.code}`;
  }
  if (parsed.accessToken && parsed.refreshToken) {
    return `token:${parsed.accessToken}:${parsed.refreshToken}`;
  }
  if (parsed.error || parsed.errorCode || parsed.errorDescription) {
    return `error:${parsed.error ?? ''}:${parsed.errorCode ?? ''}:${parsed.errorDescription ?? ''}`;
  }
  return `url:${trimmed}`;
}

/**
 * Returns `true` and records the redirect in `seen` if it is a valid, unprocessed
 * auth callback URL; returns `false` for non-auth URLs, malformed URLs, or duplicates.
 */
export function claimAuthRedirectUrl(
  seen: Set<string>,
  rawUrl: string | null | undefined
): boolean {
  const key = getAuthRedirectDedupKey(rawUrl);
  if (!key) return false;
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
}
