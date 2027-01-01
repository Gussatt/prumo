import { db, setConfigValue } from '../db/db';
import { supabase } from '../lib/supabase';
import {
  PLUGGY_ITEMS_CONFIG_KEY,
  normalizePluggyItemIds,
  parseStoredPluggyItems,
  serializeStoredPluggyItems,
  type PluggyAccountSummary,
  type PluggyItemSummary,
  type PluggyRawTransaction,
  type StoredPluggyItem,
} from '../utils/pluggyPassport';
import type { PluggyRawInvestment, PluggyRawLoan } from '../utils/pluggyPortfolio';

export const PLUGGY_REQUEST_TIMEOUT_MS = 30_000;
export const PLUGGY_RETRY_DELAY_MS = 600;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

export interface PluggyStatusResponse {
  ok: true;
  configured: boolean;
  defaultItemIds: string[];
}

export interface PluggySyncItemsResponse {
  ok: true;
  items: PluggyItemSummary[];
  accounts: PluggyAccountSummary[];
  syncedAt: string;
}

export interface PluggyFetchTransactionsResponse {
  ok: true;
  accountId: string;
  dateFrom: string;
  dateTo: string;
  transactions: PluggyRawTransaction[];
  pagesFetched: number;
  truncated: boolean;
}

export interface PluggyServiceOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  accessToken?: string;
  refreshSession?: () => Promise<string | null>;
}

export type PluggyServiceErrorCode =
  | 'missing_session'
  | 'not_configured'
  | 'forbidden'
  | 'http_error'
  | 'timeout'
  | 'network_error'
  | 'invalid_response';

export class PluggyServiceError extends Error {
  readonly code: PluggyServiceErrorCode;
  readonly status?: number;

  constructor(code: PluggyServiceErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'PluggyServiceError';
    this.code = code;
    this.status = status;
  }
}

function getSupabaseEndpointConfig(options?: PluggyServiceOptions): {
  supabaseUrl: string;
  supabaseAnonKey: string;
} | null {
  const url = (
    options?.supabaseUrl ??
    (typeof process !== 'undefined' ? process.env?.EXPO_PUBLIC_SUPABASE_URL : '') ??
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const anonKey = (
    options?.supabaseAnonKey ??
    (typeof process !== 'undefined' ? process.env?.EXPO_PUBLIC_SUPABASE_ANON_KEY : '') ??
    ''
  ).trim();

  if (!url || !anonKey) return null;
  return { supabaseUrl: url, supabaseAnonKey: anonKey };
}

async function resolveAccessToken(options?: PluggyServiceOptions): Promise<string | null> {
  if (options?.accessToken) return options.accessToken.trim() || null;
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token?.trim() || null;
  } catch {
    return null;
  }
}

async function defaultRefreshAccessToken(): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data } = await supabase.auth.refreshSession();
    return data.session?.access_token?.trim() || null;
  } catch {
    return null;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callPluggyProxy<T>(
  payload: Record<string, unknown>,
  options?: PluggyServiceOptions,
): Promise<T> {
  const endpointConfig = getSupabaseEndpointConfig(options);
  if (!endpointConfig) {
    throw new PluggyServiceError('not_configured', 'Supabase URL/key not configured');
  }

  let accessToken = await resolveAccessToken(options);
  if (!accessToken) {
    throw new PluggyServiceError('missing_session', 'Sign in required');
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? PLUGGY_REQUEST_TIMEOUT_MS;
  const retryDelayMs = options?.retryDelayMs ?? PLUGGY_RETRY_DELAY_MS;
  const refreshFn = options?.refreshSession ?? defaultRefreshAccessToken;
  const url = `${endpointConfig.supabaseUrl}/functions/v1/prumo-pluggy-passport`;

  let didRetryTransient = false;
  let didRetryAuth = false;

  while (true) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;

    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          apikey: endpointConfig.supabaseAnonKey,
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timer);
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (isAbort) {
        throw new PluggyServiceError('timeout', 'Pluggy Passport request timed out');
      }
      throw new PluggyServiceError('network_error', 'Network error calling Pluggy Passport');
    } finally {
      clearTimeout(timer);
    }

    if (response.status === 401 && !didRetryAuth) {
      didRetryAuth = true;
      const refreshed = await refreshFn();
      if (refreshed) {
        accessToken = refreshed;
        continue;
      }
    }

    if (RETRYABLE_HTTP_STATUSES.has(response.status) && !didRetryTransient) {
      didRetryTransient = true;
      await sleep(retryDelayMs);
      continue;
    }

    const rawText = await response.text();
    let parsed: Record<string, unknown> | null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      if (response.status === 403) {
        throw new PluggyServiceError('forbidden', 'Access restricted to account owner', 403);
      }
      if (response.status === 401) {
        throw new PluggyServiceError('missing_session', 'Session expired', 401);
      }
      if (response.status === 503 && parsed?.code === 'PLUGGY_NOT_CONFIGURED') {
        throw new PluggyServiceError(
          'not_configured',
          'Pluggy credentials are not configured on Supabase',
          503,
        );
      }
      const msg =
        (typeof parsed?.detail === 'string' && parsed.detail) ||
        (typeof parsed?.error === 'string' && parsed.error) ||
        `HTTP ${response.status}`;
      throw new PluggyServiceError('http_error', msg, response.status);
    }

    if (!parsed || parsed.ok !== true) {
      throw new PluggyServiceError('invalid_response', 'Invalid response from Pluggy Passport');
    }

    return parsed as T;
  }
}

export async function fetchPluggyStatus(
  options?: PluggyServiceOptions,
): Promise<PluggyStatusResponse> {
  return callPluggyProxy<PluggyStatusResponse>({ action: 'status' }, options);
}

export async function syncPluggyItems(
  itemIds: readonly string[],
  options?: PluggyServiceOptions,
): Promise<PluggySyncItemsResponse> {
  const normalized = normalizePluggyItemIds(itemIds);
  if (normalized.length === 0) {
    throw new PluggyServiceError('invalid_response', 'At least one valid itemId is required');
  }
  return callPluggyProxy<PluggySyncItemsResponse>(
    { action: 'sync_items', itemIds: normalized },
    options,
  );
}

export async function fetchPluggyAccountTransactions(
  params: {
    accountId: string;
    dateFrom: string;
    dateTo: string;
  },
  options?: PluggyServiceOptions,
): Promise<PluggyFetchTransactionsResponse> {
  return callPluggyProxy<PluggyFetchTransactionsResponse>(
    {
      action: 'fetch_transactions',
      accountId: params.accountId,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    },
    options,
  );
}

export async function loadStoredPluggyItems(): Promise<StoredPluggyItem[]> {
  const rows = await db.query<{ value: string }>(
    'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
    [PLUGGY_ITEMS_CONFIG_KEY],
  );
  return parseStoredPluggyItems(rows[0]?.value);
}

export async function saveStoredPluggyItems(items: readonly StoredPluggyItem[]): Promise<void> {
  await setConfigValue(PLUGGY_ITEMS_CONFIG_KEY, serializeStoredPluggyItems(items));
}

export interface PluggySyncPortfolioResponse {
  ok: true;
  investments: PluggyRawInvestment[];
  loans: PluggyRawLoan[];
  failedItemIds: string[];
  syncedAt: string;
}

export async function fetchPluggyPortfolio(
  itemIds: readonly string[],
  options?: PluggyServiceOptions,
): Promise<PluggySyncPortfolioResponse> {
  const normalized = normalizePluggyItemIds(itemIds);
  if (normalized.length === 0) {
    throw new PluggyServiceError('invalid_response', 'At least one valid itemId is required');
  }
  return callPluggyProxy<PluggySyncPortfolioResponse>(
    { action: 'sync_portfolio', itemIds: normalized },
    options,
  );
}
