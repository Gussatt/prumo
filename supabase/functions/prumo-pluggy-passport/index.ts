// supabase/functions/prumo-pluggy-passport/index.ts
// Owner-only Pluggy Passport (Open Finance) Read Proxy
// Deploy with: npx supabase functions deploy prumo-pluggy-passport --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

declare const Deno:
  | {
      env: { get(key: string): string | undefined };
      serve: (handler: (req: Request) => Response | Promise<Response>) => void;
    }
  | undefined;

export interface PluggyProxyRuntimeDeps {
  getEnv?: (key: string) => string | undefined;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
  createSupabaseClient?: (
    url: string,
    key: string,
  ) => {
    auth: {
      getUser: (token: string) => Promise<{
        data: { user: { id: string; email?: string | null } | null };
        error: { message: string } | null;
      }>;
    };
  };
}

export const PLUGGY_API_BASE = 'https://api.pluggy.ai';
export const DEFAULT_OWNER_EMAILS = ['gustavoasaturnino@gmail.com'] as const;
export const MAX_BODY_BYTES = 32 * 1024;
export const FETCH_TIMEOUT_MS = 25_000;
export const MAX_ITEM_IDS = 5;
export const MAX_TX_PAGES = 15;
export const MAX_TX_ROWS = 2500;
export const API_KEY_TTL_MS = 100 * 60 * 1000; // 100 minutes (Pluggy keys expire at 120 min)

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE_YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

interface CachedApiKey {
  clientId: string;
  apiKey: string;
  expiresAtMs: number;
}

let cachedApiKey: CachedApiKey | null = null;

export function resetPluggyApiKeyCache(): void {
  cachedApiKey = null;
}

export function redactSecrets(raw: string, extraSecrets: readonly string[] = []): string {
  let out = raw;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:x-api-key|apikey|clientSecret|client_secret|apiKey)\s*[:=]\s*["']?)[^\s,;'"&)\]}]+/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED]')
    .replace(/([?&](?:apiKey|api_key|token|access_token)=)[^&\s'")\]}]+/gi, '$1[REDACTED]');
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json',
    },
  });
}

function getEnvDefault(key: string): string | undefined {
  return typeof Deno !== 'undefined' ? Deno.env.get(key) : undefined;
}

function parseAllowlist(raw: string | undefined, lower: boolean): string[] {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((item) => (lower ? item.trim().toLowerCase() : item.trim()))
    .filter((item) => item.length > 0);
}

function isAuthorizedOwner(
  user: { id: string; email?: string | null },
  getEnv: (key: string) => string | undefined,
): boolean {
  const configuredEmails = parseAllowlist(getEnv('PLUGGY_OWNER_EMAILS'), true);
  const emailAllowlist =
    configuredEmails.length > 0 ? configuredEmails : [...DEFAULT_OWNER_EMAILS];
  const configuredUserIds = parseAllowlist(getEnv('PLUGGY_OWNER_USER_IDS'), false);

  if (configuredUserIds.length > 0 && configuredUserIds.includes(user.id)) {
    return true;
  }
  const userEmail = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  return Boolean(userEmail && emailAllowlist.includes(userEmail));
}

function parseDefaultItemIds(raw: string | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim().toLowerCase();
    if (!UUID_RE.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_ITEM_IDS) break;
  }
  return out;
}

function validateItemIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') return null;
    const id = entry.trim().toLowerCase();
    if (!UUID_RE.test(id)) return null;
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
    if (out.length >= MAX_ITEM_IDS) break;
  }
  return out.length > 0 ? out : null;
}

function isValidCalendarYmd(raw: string): boolean {
  if (!DATE_YMD_RE.test(raw)) return false;
  const y = Number(raw.slice(0, 4));
  const m = Number(raw.slice(5, 7));
  const d = Number(raw.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function daysBetweenInclusive(fromYmd: string, toYmd: string): number {
  const fromMs = Date.UTC(
    Number(fromYmd.slice(0, 4)),
    Number(fromYmd.slice(5, 7)) - 1,
    Number(fromYmd.slice(8, 10)),
  );
  const toMs = Date.UTC(
    Number(toYmd.slice(0, 4)),
    Number(toYmd.slice(5, 7)) - 1,
    Number(toYmd.slice(8, 10)),
  );
  return Math.floor((toMs - fromMs) / 86_400_000) + 1;
}

async function readBodyWithCap(
  req: Request,
  maxBytes: number,
): Promise<{ tooLarge: true } | { tooLarge: false; text: string }> {
  const headerLenRaw = req.headers.get('content-length');
  if (headerLenRaw !== null) {
    const headerLen = Number(headerLenRaw);
    if (Number.isFinite(headerLen) && headerLen > maxBytes) {
      return { tooLarge: true };
    }
  }
  const buffer = await req.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    return { tooLarge: true };
  }
  return { tooLarge: false, text: new TextDecoder('utf-8').decode(buffer) };
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function obtainPluggyApiKey(params: {
  clientId: string;
  clientSecret: string;
  fetchImpl: typeof fetch;
  nowMs: () => number;
  forceRefresh?: boolean;
}): Promise<string> {
  const now = params.nowMs();
  if (
    !params.forceRefresh &&
    cachedApiKey &&
    cachedApiKey.clientId === params.clientId &&
    cachedApiKey.expiresAtMs > now
  ) {
    return cachedApiKey.apiKey;
  }

  const res = await fetchWithTimeout(params.fetchImpl, `${PLUGGY_API_BASE}/auth`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      clientId: params.clientId,
      clientSecret: params.clientSecret,
    }),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`PLUGGY_AUTH_HTTP_${res.status}: ${text.slice(0, 240)}`);
  }

  let parsed: { apiKey?: unknown };
  try {
    parsed = JSON.parse(text) as { apiKey?: unknown };
  } catch {
    throw new Error('PLUGGY_AUTH_INVALID_JSON');
  }
  if (typeof parsed.apiKey !== 'string' || !parsed.apiKey.trim()) {
    throw new Error('PLUGGY_AUTH_MISSING_API_KEY');
  }

  const apiKey = parsed.apiKey.trim();
  cachedApiKey = {
    clientId: params.clientId,
    apiKey,
    expiresAtMs: now + API_KEY_TTL_MS,
  };
  return apiKey;
}

async function callPluggyGet(params: {
  url: string;
  clientId: string;
  clientSecret: string;
  fetchImpl: typeof fetch;
  nowMs: () => number;
}): Promise<{ ok: true; status: number; data: unknown } | { ok: false; status: number; text: string }> {
  let apiKey = await obtainPluggyApiKey({
    clientId: params.clientId,
    clientSecret: params.clientSecret,
    fetchImpl: params.fetchImpl,
    nowMs: params.nowMs,
  });

  let res = await fetchWithTimeout(params.fetchImpl, params.url, {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      'X-API-KEY': apiKey,
    },
  });

  if (res.status === 401) {
    apiKey = await obtainPluggyApiKey({
      clientId: params.clientId,
      clientSecret: params.clientSecret,
      fetchImpl: params.fetchImpl,
      nowMs: params.nowMs,
      forceRefresh: true,
    });
    res = await fetchWithTimeout(params.fetchImpl, params.url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-API-KEY': apiKey,
      },
    });
  }

  const text = await res.text();
  if (!res.ok) {
    return { ok: false, status: res.status, text: text.slice(0, 300) };
  }

  try {
    return { ok: true, status: res.status, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 502, text: 'INVALID_UPSTREAM_JSON' };
  }
}

function buildNextV2TransactionsUrl(nextValue: unknown): string | null {
  if (typeof nextValue !== 'string' || !nextValue.trim()) return null;
  const trimmed = nextValue.trim();
  const resolved = new URL(
    trimmed.startsWith('?')
      ? `${PLUGGY_API_BASE}/v2/transactions${trimmed}`
      : trimmed,
    `${PLUGGY_API_BASE}/v2/transactions`,
  );
  if (resolved.origin !== PLUGGY_API_BASE || !resolved.pathname.startsWith('/v2/transactions')) {
    return null;
  }
  return resolved.toString();
}

function extractItemSummary(raw: unknown, fallbackId: string): Record<string, unknown> {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const connectorRaw =
    obj.connector && typeof obj.connector === 'object'
      ? (obj.connector as Record<string, unknown>)
      : null;
  const errorRaw =
    obj.error && typeof obj.error === 'object'
      ? (obj.error as Record<string, unknown>)
      : null;

  return {
    id: typeof obj.id === 'string' ? obj.id : fallbackId,
    status: typeof obj.status === 'string' ? obj.status : 'UNKNOWN',
    executionStatus: typeof obj.executionStatus === 'string' ? obj.executionStatus : null,
    lastUpdatedAt: typeof obj.lastUpdatedAt === 'string' ? obj.lastUpdatedAt : null,
    consentExpiresAt: typeof obj.consentExpiresAt === 'string' ? obj.consentExpiresAt : null,
    connector: connectorRaw
      ? {
          id: typeof connectorRaw.id === 'number' ? connectorRaw.id : 0,
          name: typeof connectorRaw.name === 'string' ? connectorRaw.name : 'Bank',
          primaryColor:
            typeof connectorRaw.primaryColor === 'string' ? connectorRaw.primaryColor : null,
          type: typeof connectorRaw.type === 'string' ? connectorRaw.type : null,
          country: typeof connectorRaw.country === 'string' ? connectorRaw.country : null,
          imageUrl: typeof connectorRaw.imageUrl === 'string' ? connectorRaw.imageUrl : null,
        }
      : null,
    error: errorRaw
      ? {
          code: typeof errorRaw.code === 'string' ? errorRaw.code : null,
          message: typeof errorRaw.message === 'string' ? errorRaw.message : null,
        }
      : null,
  };
}

function extractAccountSummaries(raw: unknown, fallbackItemId: string): Record<string, unknown>[] {
  const obj = raw && typeof raw === 'object' ? (raw as { results?: unknown }) : {};
  const list = Array.isArray(obj.results) ? obj.results : Array.isArray(raw) ? raw : [];
  return list
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .map((acc) => {
      const creditRaw =
        acc.creditData && typeof acc.creditData === 'object'
          ? (acc.creditData as Record<string, unknown>)
          : null;
      return {
        id: typeof acc.id === 'string' ? acc.id : '',
        itemId: typeof acc.itemId === 'string' ? acc.itemId : fallbackItemId,
        type: acc.type === 'CREDIT' ? 'CREDIT' : 'BANK',
        subtype: typeof acc.subtype === 'string' ? acc.subtype : null,
        number: typeof acc.number === 'string' ? acc.number : null,
        name: typeof acc.name === 'string' ? acc.name : 'Account',
        marketingName: typeof acc.marketingName === 'string' ? acc.marketingName : null,
        balance: typeof acc.balance === 'number' && Number.isFinite(acc.balance) ? acc.balance : 0,
        currencyCode: typeof acc.currencyCode === 'string' ? acc.currencyCode : 'BRL',
        updatedAt: typeof acc.updatedAt === 'string' ? acc.updatedAt : null,
        creditData: creditRaw
          ? {
              level: typeof creditRaw.level === 'string' ? creditRaw.level : null,
              brand: typeof creditRaw.brand === 'string' ? creditRaw.brand : null,
              balanceCloseDate:
                typeof creditRaw.balanceCloseDate === 'string' ? creditRaw.balanceCloseDate : null,
              balanceDueDate:
                typeof creditRaw.balanceDueDate === 'string' ? creditRaw.balanceDueDate : null,
              availableCreditLimit:
                typeof creditRaw.availableCreditLimit === 'number'
                  ? creditRaw.availableCreditLimit
                  : null,
              creditLimit:
                typeof creditRaw.creditLimit === 'number' ? creditRaw.creditLimit : null,
              minimumPayment:
                typeof creditRaw.minimumPayment === 'number' ? creditRaw.minimumPayment : null,
            }
          : null,
      };
    })
    .filter((acc) => acc.id.length > 0);
}

const FORBIDDEN_PORTFOLIO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafePortfolioId(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  return trimmed.length > 0 && !FORBIDDEN_PORTFOLIO_KEYS.has(trimmed.toLowerCase());
}

function toFiniteNumberOrNull(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return raw === 0 ? 0 : raw;
}

function extractInvestmentSummaries(raw: unknown, fallbackItemId: string): Record<string, unknown>[] {
  const obj = raw && typeof raw === 'object' ? (raw as { results?: unknown }) : {};
  const list = Array.isArray(obj.results) ? obj.results : Array.isArray(raw) ? raw : [];
  return list
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    .map((inv) => {
      const instRaw =
        inv.institution && typeof inv.institution === 'object'
          ? (inv.institution as Record<string, unknown>)
          : null;
      const safeId = isSafePortfolioId(inv.id) ? inv.id.trim() : '';
      const safeItemId = isSafePortfolioId(inv.itemId) ? inv.itemId.trim().toLowerCase() : fallbackItemId;
      return {
        id: safeId,
        itemId: safeItemId,
        institutionName:
          typeof instRaw?.name === 'string' && instRaw.name.trim()
            ? instRaw.name.trim()
            : typeof inv.institutionName === 'string' && inv.institutionName.trim()
              ? inv.institutionName.trim()
              : null,
        name: typeof inv.name === 'string' && inv.name.trim() ? inv.name.trim() : 'Investment',
        type: typeof inv.type === 'string' && inv.type.trim() ? inv.type.trim() : 'OTHER',
        subtype: typeof inv.subtype === 'string' ? inv.subtype : null,
        issuer: typeof inv.issuer === 'string' ? inv.issuer : null,
        code: typeof inv.code === 'string' ? inv.code : null,
        isin: typeof inv.isin === 'string' ? inv.isin : null,
        balance: toFiniteNumberOrNull(inv.balance) ?? toFiniteNumberOrNull(inv.amount) ?? 0,
        amountOriginal: toFiniteNumberOrNull(inv.amountOriginal),
        amountWithdrawal: toFiniteNumberOrNull(inv.amountWithdrawal),
        annualRate: toFiniteNumberOrNull(inv.annualRate),
        rate: toFiniteNumberOrNull(inv.rate),
        rateType: typeof inv.rateType === 'string' ? inv.rateType : null,
        fixedAnnualRate: toFiniteNumberOrNull(inv.fixedAnnualRate),
        dueDate: typeof inv.dueDate === 'string' ? inv.dueDate : null,
        issueDate: typeof inv.issueDate === 'string' ? inv.issueDate : null,
        status: typeof inv.status === 'string' ? inv.status : null,
        currencyCode: typeof inv.currencyCode === 'string' && inv.currencyCode.trim() ? inv.currencyCode.trim() : 'BRL',
      };
    })
    .filter((inv) => inv.id.length > 0);
}

function extractLoanSummaries(raw: unknown, fallbackItemId: string): Record<string, unknown>[] {
  const obj = raw && typeof raw === 'object' ? (raw as { results?: unknown }) : {};
  const list = Array.isArray(obj.results) ? obj.results : Array.isArray(raw) ? raw : [];
  return list
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    .map((loan) => {
      const instRaw =
        loan.institution && typeof loan.institution === 'object'
          ? (loan.institution as Record<string, unknown>)
          : null;
      const paymentsRaw =
        loan.payments && typeof loan.payments === 'object'
          ? (loan.payments as Record<string, unknown>)
          : null;
      const installmentsRaw =
        loan.installments && typeof loan.installments === 'object'
          ? (loan.installments as Record<string, unknown>)
          : null;
      const interestRates = Array.isArray(loan.interestRates) ? loan.interestRates : [];
      const firstRate =
        interestRates[0] && typeof interestRates[0] === 'object'
          ? (interestRates[0] as Record<string, unknown>)
          : null;

      const outstandingBalance =
        toFiniteNumberOrNull(loan.outstandingBalance) ??
        toFiniteNumberOrNull(paymentsRaw?.contractOutstandingBalance) ??
        toFiniteNumberOrNull(loan.settlementAmount) ??
        0;

      const paidInstallments =
        toFiniteNumberOrNull(loan.paidInstallments) ??
        toFiniteNumberOrNull(installmentsRaw?.paidInstallments);
      const totalInstallments =
        toFiniteNumberOrNull(loan.totalInstallments) ??
        toFiniteNumberOrNull(installmentsRaw?.totalNumberOfInstallments);
      const nextInstallmentAmount =
        toFiniteNumberOrNull(loan.nextInstallmentAmount) ??
        toFiniteNumberOrNull(loan.installmentAmount);
      const interestRatePercent =
        toFiniteNumberOrNull(loan.interestRatePercent) ??
        toFiniteNumberOrNull(firstRate?.preFixedRate) ??
        toFiniteNumberOrNull(firstRate?.postFixedRate);

      const safeId = isSafePortfolioId(loan.id) ? loan.id.trim() : '';
      const safeItemId = isSafePortfolioId(loan.itemId) ? loan.itemId.trim().toLowerCase() : fallbackItemId;

      return {
        id: safeId,
        itemId: safeItemId,
        institutionName:
          typeof instRaw?.name === 'string' && instRaw.name.trim()
            ? instRaw.name.trim()
            : typeof loan.institutionName === 'string' && loan.institutionName.trim()
              ? loan.institutionName.trim()
              : null,
        contractName:
          typeof loan.contractName === 'string' && loan.contractName.trim()
            ? loan.contractName.trim()
            : typeof loan.productName === 'string' && loan.productName.trim()
              ? loan.productName.trim()
              : typeof loan.contractNumber === 'string' && loan.contractNumber.trim()
                ? loan.contractNumber.trim()
                : 'Loan',
        type: typeof loan.type === 'string' ? loan.type : null,
        contractAmount: toFiniteNumberOrNull(loan.contractAmount),
        outstandingBalance,
        paidInstallments,
        totalInstallments,
        dueDate: typeof loan.dueDate === 'string' ? loan.dueDate : null,
        nextDueDate:
          typeof loan.nextDueDate === 'string'
            ? loan.nextDueDate
            : typeof loan.firstPaymentDate === 'string'
              ? loan.firstPaymentDate
              : null,
        nextInstallmentAmount,
        interestRatePercent,
        currencyCode: typeof loan.currencyCode === 'string' && loan.currencyCode.trim() ? loan.currencyCode.trim() : 'BRL',
      };
    })
    .filter((loan) => loan.id.length > 0);
}

export function createPluggyPassportHandler(deps: PluggyProxyRuntimeDeps = {}) {
  const getEnv = deps.getEnv ?? getEnvDefault;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowMs = deps.nowMs ?? (() => Date.now());
  const supabaseClientFactory =
    deps.createSupabaseClient ??
    ((url: string, key: string) => createClient(url, key));

  return async function handlePluggyPassportRequest(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response('ok', { status: 200, headers: CORS_HEADERS });
    }

    const clientId = (getEnv('PLUGGY_CLIENT_ID') || '').trim();
    const clientSecret = (getEnv('PLUGGY_CLIENT_SECRET') || '').trim();
    const configured = Boolean(clientId && clientSecret);
    const defaultItemIds = parseDefaultItemIds(getEnv('PLUGGY_ITEM_IDS'));

    if (req.method === 'GET') {
      return jsonResponse({
        ok: true,
        service: 'prumo-pluggy-passport',
        configured,
        defaultItemCount: defaultItemIds.length,
      });
    }

    if (req.method !== 'POST') {
      return jsonResponse({ error: 'Method not allowed' }, 405);
    }

    // 1. Authenticate Supabase session JWT (gateway verify_jwt is false for ES256 support).
    const authHeader = req.headers.get('authorization') || req.headers.get('Authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (!match || !match[1].trim()) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }
    const accessToken = match[1].trim();

    const supabaseUrl = (getEnv('SUPABASE_URL') || '').trim();
    const supabaseAnonKey = (getEnv('SUPABASE_ANON_KEY') || '').trim();
    if (!supabaseUrl || !supabaseAnonKey) {
      return jsonResponse({ error: 'Auth service not configured' }, 503);
    }

    const supabase = supabaseClientFactory(supabaseUrl, supabaseAnonKey);
    const { data: userData, error: userErr } = await supabase.auth.getUser(accessToken);
    if (userErr || !userData?.user) {
      return jsonResponse({ error: 'Unauthorized' }, 401);
    }

    // 2. Enforce strict owner-only allowlist BEFORE accessing Pluggy credentials or API.
    if (!isAuthorizedOwner(userData.user, getEnv)) {
      return jsonResponse({ error: 'Forbidden' }, 403);
    }

    // 3. Parse and cap request body.
    const bodyResult = await readBodyWithCap(req, MAX_BODY_BYTES);
    if (bodyResult.tooLarge) {
      return jsonResponse({ error: 'Payload too large' }, 413);
    }

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(bodyResult.text || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return jsonResponse({ error: 'Invalid JSON body' }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }

    const action = typeof body.action === 'string' ? body.action.trim() : '';
    const secretsToRedact = [clientId, clientSecret, accessToken].filter(Boolean);

    if (action === 'status') {
      return jsonResponse({
        ok: true,
        configured,
        defaultItemIds,
      });
    }

    if (!configured) {
      return jsonResponse(
        {
          error: 'Pluggy Passport credentials not configured',
          code: 'PLUGGY_NOT_CONFIGURED',
        },
        503,
      );
    }

    try {
      if (action === 'sync_items') {
        const itemIds = validateItemIds(body.itemIds);
        if (!itemIds) {
          return jsonResponse({ error: 'Invalid itemIds (1-5 valid UUIDs required)' }, 400);
        }

        const items: Record<string, unknown>[] = [];
        const accounts: Record<string, unknown>[] = [];

        for (const itemId of itemIds) {
          const itemRes = await callPluggyGet({
            url: `${PLUGGY_API_BASE}/items/${encodeURIComponent(itemId)}`,
            clientId,
            clientSecret,
            fetchImpl,
            nowMs,
          });

          if (!itemRes.ok) {
            items.push({
              id: itemId,
              status: 'FETCH_ERROR',
              executionStatus: null,
              connector: null,
              lastUpdatedAt: null,
              consentExpiresAt: null,
              error: {
                code: `HTTP_${itemRes.status}`,
                message: redactSecrets(itemRes.text, secretsToRedact),
              },
            });
            continue;
          }

          items.push(extractItemSummary(itemRes.data, itemId));

          const accRes = await callPluggyGet({
            url: `${PLUGGY_API_BASE}/accounts?itemId=${encodeURIComponent(itemId)}`,
            clientId,
            clientSecret,
            fetchImpl,
            nowMs,
          });

          if (accRes.ok) {
            accounts.push(...extractAccountSummaries(accRes.data, itemId));
          }
        }

        return jsonResponse({
          ok: true,
          items,
          accounts,
          syncedAt: new Date(nowMs()).toISOString(),
        });
      }

      if (action === 'fetch_transactions') {
        const accountId =
          typeof body.accountId === 'string' ? body.accountId.trim().toLowerCase() : '';
        const dateFrom = typeof body.dateFrom === 'string' ? body.dateFrom.trim() : '';
        const dateTo = typeof body.dateTo === 'string' ? body.dateTo.trim() : '';

        if (!UUID_RE.test(accountId)) {
          return jsonResponse({ error: 'Invalid accountId UUID' }, 400);
        }
        if (!isValidCalendarYmd(dateFrom) || !isValidCalendarYmd(dateTo)) {
          return jsonResponse({ error: 'Invalid dateFrom/dateTo (expected YYYY-MM-DD)' }, 400);
        }
        const span = daysBetweenInclusive(dateFrom, dateTo);
        if (span < 1 || span > 366) {
          return jsonResponse({ error: 'Date range must be between 1 and 366 days' }, 400);
        }

        const initialUrl = new URL(`${PLUGGY_API_BASE}/v2/transactions`);
        initialUrl.searchParams.set('accountId', accountId);
        initialUrl.searchParams.set('dateFrom', dateFrom);
        initialUrl.searchParams.set('dateTo', dateTo);

        let nextUrl: string | null = initialUrl.toString();
        let pagesFetched = 0;
        let truncated = false;
        const transactions: Record<string, unknown>[] = [];

        while (nextUrl && pagesFetched < MAX_TX_PAGES && transactions.length < MAX_TX_ROWS) {
          const pageRes = await callPluggyGet({
            url: nextUrl,
            clientId,
            clientSecret,
            fetchImpl,
            nowMs,
          });

          if (!pageRes.ok) {
            return jsonResponse(
              {
                error: 'Pluggy transactions request failed',
                detail: redactSecrets(pageRes.text, secretsToRedact),
              },
              pageRes.status === 404 ? 404 : 502,
            );
          }

          pagesFetched += 1;
          const payload =
            pageRes.data && typeof pageRes.data === 'object'
              ? (pageRes.data as { results?: unknown; next?: unknown })
              : {};
          const results = Array.isArray(payload.results) ? payload.results : [];

          for (const row of results) {
            if (!row || typeof row !== 'object') continue;
            transactions.push(row as Record<string, unknown>);
            if (transactions.length >= MAX_TX_ROWS) {
              truncated = true;
              break;
            }
          }

          const candidateNext = buildNextV2TransactionsUrl(payload.next);
          if (candidateNext && (pagesFetched >= MAX_TX_PAGES || truncated)) {
            truncated = true;
            break;
          }
          nextUrl = candidateNext;
        }

        return jsonResponse({
          ok: true,
          accountId,
          dateFrom,
          dateTo,
          transactions,
          pagesFetched,
          truncated,
        });
      }

      if (action === 'sync_portfolio') {
        const itemIds = validateItemIds(body.itemIds);
        if (!itemIds) {
          return jsonResponse({ error: 'Invalid itemIds (1-5 valid UUIDs required)' }, 400);
        }

        const investments: Record<string, unknown>[] = [];
        const loans: Record<string, unknown>[] = [];
        const failedSet = new Set<string>();

        for (const itemId of itemIds) {
          let itemFailed = false;
          try {
            const invRes = await callPluggyGet({
              url: `${PLUGGY_API_BASE}/investments?itemId=${encodeURIComponent(itemId)}`,
              clientId,
              clientSecret,
              fetchImpl,
              nowMs,
            });
            if (invRes.ok) {
              investments.push(...extractInvestmentSummaries(invRes.data, itemId));
            } else {
              itemFailed = true;
              console.error(
                '[prumo-pluggy-passport] investments fetch failed:',
                itemId,
                invRes.status,
                redactSecrets(invRes.text, secretsToRedact),
              );
            }
          } catch (err) {
            itemFailed = true;
            const rawMsg = err instanceof Error ? err.message : String(err);
            console.error(
              '[prumo-pluggy-passport] investments fetch threw:',
              itemId,
              redactSecrets(rawMsg, secretsToRedact),
            );
          }

          try {
            const loanRes = await callPluggyGet({
              url: `${PLUGGY_API_BASE}/loans?itemId=${encodeURIComponent(itemId)}`,
              clientId,
              clientSecret,
              fetchImpl,
              nowMs,
            });
            if (loanRes.ok) {
              loans.push(...extractLoanSummaries(loanRes.data, itemId));
            } else {
              itemFailed = true;
              console.error(
                '[prumo-pluggy-passport] loans fetch failed:',
                itemId,
                loanRes.status,
                redactSecrets(loanRes.text, secretsToRedact),
              );
            }
          } catch (err) {
            itemFailed = true;
            const rawMsg = err instanceof Error ? err.message : String(err);
            console.error(
              '[prumo-pluggy-passport] loans fetch threw:',
              itemId,
              redactSecrets(rawMsg, secretsToRedact),
            );
          }

          if (itemFailed) {
            failedSet.add(itemId);
          }
        }

        return jsonResponse({
          ok: true,
          investments,
          loans,
          failedItemIds: Array.from(failedSet),
          syncedAt: new Date(nowMs()).toISOString(),
        });
      }

      return jsonResponse({ error: 'Unknown action' }, 400);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = redactSecrets(rawMsg, secretsToRedact);
      console.error('[prumo-pluggy-passport] Error:', safeMsg);
      return jsonResponse(
        {
          error: 'Pluggy Passport request failed',
          detail: safeMsg,
        },
        502,
      );
    }
  };
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve(createPluggyPassportHandler());
}
