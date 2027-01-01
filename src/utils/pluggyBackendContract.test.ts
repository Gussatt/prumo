import ts from 'typescript';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fs = require('node:fs') as { readFileSync(filePath: string, encoding: string): string };
const path = require('node:path') as { join(...parts: string[]): string };

const REPO_ROOT = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const EDGE_INDEX_PATH = path.join(REPO_ROOT, 'supabase/functions/prumo-pluggy-passport/index.ts');
const EDGE_SOURCE = fs.readFileSync(EDGE_INDEX_PATH, 'utf8');

type PluggyEdgeModule = {
  createPluggyPassportHandler: (deps?: {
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
  }) => (req: Request) => Promise<Response>;
  redactSecrets: (raw: string, extraSecrets?: readonly string[]) => string;
  resetPluggyApiKeyCache: () => void;
};

function loadEdgeModule(): PluggyEdgeModule {
  const transpiled = ts.transpileModule(EDGE_SOURCE, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      esModuleInterop: true,
    },
    fileName: EDGE_INDEX_PATH,
  });

  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const fakeRequire = (specifier: string) => {
    if (specifier === 'npm:@supabase/supabase-js@2') {
      return {
        createClient: () => ({
          auth: {
            getUser: async () => ({ data: { user: null }, error: { message: 'stub' } }),
          },
        }),
      };
    }
    throw new Error(`Unexpected runtime import in edge function: ${specifier}`);
  };

  const fn = new Function('exports', 'require', 'module', transpiled.outputText) as (
    exports: Record<string, unknown>,
    require: (specifier: string) => unknown,
    module: { exports: Record<string, unknown> },
  ) => void;
  fn(mod.exports, fakeRequire, mod);
  return mod.exports as unknown as PluggyEdgeModule;
}

const { createPluggyPassportHandler, redactSecrets, resetPluggyApiKeyCache } = loadEdgeModule();

const ITEM_1 = '11111111-1111-4111-8111-111111111111';
const ITEM_2 = '22222222-2222-4222-8222-222222222222';
const ACC_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function makeEnv(overrides: Record<string, string> = {}) {
  const vars: Record<string, string> = {
    SUPABASE_URL: 'https://test.supabase.co',
    SUPABASE_ANON_KEY: 'anon-key',
    PLUGGY_CLIENT_ID: 'pluggy-cid-secret',
    PLUGGY_CLIENT_SECRET: 'pluggy-csec-supersecret',
    PLUGGY_ITEM_IDS: ITEM_1,
    ...overrides,
  };
  return (key: string) => vars[key];
}

function makeSupabaseMock(user: { id: string; email?: string | null } | null) {
  return () => ({
    auth: {
      getUser: vi.fn(async () => ({
        data: { user },
        error: user ? null : { message: 'invalid token' },
      })),
    },
  });
}

describe('prumo-pluggy-passport Edge Function contract', () => {
  beforeEach(() => {
    resetPluggyApiKeyCache();
  });

  it('handles OPTIONS CORS and GET health without leaking secrets or itemIds', async () => {
    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      createSupabaseClient: makeSupabaseMock(null),
    });

    const optRes = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', { method: 'OPTIONS' }),
    );
    expect(optRes.status).toBe(200);
    expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const getRes = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', { method: 'GET' }),
    );
    expect(getRes.status).toBe(200);
    const body = await getRes.json();
    expect(body).toEqual({
      ok: true,
      service: 'prumo-pluggy-passport',
      configured: true,
      defaultItemCount: 1,
    });
    expect(JSON.stringify(body)).not.toContain('pluggy-csec-supersecret');
    expect(JSON.stringify(body)).not.toContain(ITEM_1);
  });

  it('rejects unauthenticated requests with 401', async () => {
    const fetchMock = vi.fn();
    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      createSupabaseClient: makeSupabaseMock(null),
    });

    const resNoHeader = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        body: JSON.stringify({ action: 'status' }),
      }),
    );
    expect(resNoHeader.status).toBe(401);

    const resBadToken = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: { Authorization: 'Bearer bad.jwt.token' },
        body: JSON.stringify({ action: 'status' }),
      }),
    );
    expect(resBadToken.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects signed-in non-owner users with 403 and NEVER calls Pluggy', async () => {
    const fetchMock = vi.fn();
    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      createSupabaseClient: makeSupabaseMock({
        id: 'user-other',
        email: 'someoneelse@gmail.com',
      }),
    });

    const res = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid.other.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'sync_items', itemIds: [ITEM_1] }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Forbidden' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns status with defaultItemIds for the owner account', async () => {
    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      createSupabaseClient: makeSupabaseMock({
        id: 'owner-1',
        email: 'gustavoasaturnino@gmail.com',
      }),
    });

    const res = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'status' }),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      configured: true,
      defaultItemIds: [ITEM_1],
    });
  });

  it('syncs items and accounts while handling USER_AUTHORIZATION_EXPIRED gracefully', async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/auth')) {
        return new Response(JSON.stringify({ apiKey: 'pluggy-api-key-1' }), { status: 200 });
      }
      if (url.endsWith(`/items/${ITEM_1}`)) {
        return new Response(
          JSON.stringify({
            id: ITEM_1,
            status: 'UPDATED',
            connector: { id: 601, name: 'Nubank' },
            consentExpiresAt: '2027-06-01T00:00:00.000Z',
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/accounts?itemId=${ITEM_1}`)) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: ACC_1,
                itemId: ITEM_1,
                type: 'BANK',
                name: 'Conta Corrente',
                balance: 1234.56,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/items/${ITEM_2}`)) {
        return new Response(
          JSON.stringify({
            id: ITEM_2,
            status: 'LOGIN_ERROR',
            executionStatus: 'USER_AUTHORIZATION_EXPIRED',
            error: { code: 'USER_AUTHORIZATION_EXPIRED', message: 'Renew consent' },
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/accounts?itemId=${ITEM_2}`)) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    });

    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      createSupabaseClient: makeSupabaseMock({
        id: 'owner-1',
        email: 'gustavoasaturnino@gmail.com',
      }),
    });

    const res = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'sync_items', itemIds: [ITEM_1, ITEM_2] }),
      }),
    );

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.items).toHaveLength(2);
    expect(data.items[0].connector.name).toBe('Nubank');
    expect(data.items[1].status).toBe('LOGIN_ERROR');
    expect(data.accounts).toHaveLength(1);
    expect(data.accounts[0].balance).toBe(1234.56);
    expect(fetchMock.mock.calls.every((call) => !String(call[0]).includes('PATCH'))).toBe(true);
  });

  it('fetches cursor-paginated /v2/transactions and refreshes cached apiKey on upstream 401', async () => {
    let authCount = 0;
    let firstTxCall = true;
    const seenUrls: string[] = [];

    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.endsWith('/auth')) {
        authCount += 1;
        return new Response(JSON.stringify({ apiKey: `key-${authCount}` }), { status: 200 });
      }
      if (url.includes('/v2/transactions') && !url.includes('after=')) {
        if (firstTxCall) {
          firstTxCall = false;
          return new Response('expired key', { status: 401 });
        }
        return new Response(
          JSON.stringify({
            results: [{ id: 'tx-1', accountId: ACC_1, description: 'Padaria', amount: -20, date: '2026-12-28' }],
            next: `?accountId=${ACC_1}&after=cursor_2`,
          }),
          { status: 200 },
        );
      }
      if (url.includes('after=cursor_2')) {
        return new Response(
          JSON.stringify({
            results: [{ id: 'tx-2', accountId: ACC_1, description: 'Uber', amount: -32, date: '2026-12-29' }],
            next: null,
          }),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 404 });
    });

    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      createSupabaseClient: makeSupabaseMock({
        id: 'owner-1',
        email: 'gustavoasaturnino@gmail.com',
      }),
    });

    const res = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'fetch_transactions',
          accountId: ACC_1,
          dateFrom: '2026-12-01',
          dateTo: '2026-12-31',
        }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(authCount).toBe(2);
    expect(body.pagesFetched).toBe(2);
    expect(body.truncated).toBe(false);
    expect(body.transactions).toHaveLength(2);
    expect(seenUrls.some((u) => u.includes('/v2/transactions'))).toBe(true);
    expect(seenUrls.every((u) => !u.includes('pageSize'))).toBe(true);
  });

  it('validates UUIDs, date ranges, and redacts secrets', async () => {
    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      createSupabaseClient: makeSupabaseMock({
        id: 'owner-1',
        email: 'gustavoasaturnino@gmail.com',
      }),
    });

    const badAcc = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'fetch_transactions',
          accountId: 'not-uuid',
          dateFrom: '2026-12-01',
          dateTo: '2026-12-31',
        }),
      }),
    );
    expect(badAcc.status).toBe(400);

    const badRange = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'fetch_transactions',
          accountId: ACC_1,
          dateFrom: '2026-12-31',
          dateTo: '2026-12-01',
        }),
      }),
    );
    expect(badRange.status).toBe(400);

    const leaked = 'Authorization: Bearer abc.def.ghi clientSecret=pluggy-csec-supersecret';
    const safe = redactSecrets(leaked, ['pluggy-csec-supersecret']);
    expect(safe).not.toContain('pluggy-csec-supersecret');
    expect(safe).not.toContain('abc.def.ghi');
  });

  it('rejects unauthenticated and non-owner sync_portfolio calls before contacting Pluggy', async () => {
    const fetchMock = vi.fn();
    const unauthHandler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      createSupabaseClient: makeSupabaseMock(null),
    });

    const unauthRes = await unauthHandler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_portfolio', itemIds: [ITEM_1] }),
      }),
    );
    expect(unauthRes.status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();

    const nonOwnerHandler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      createSupabaseClient: makeSupabaseMock({
        id: 'other-user',
        email: 'other@example.com',
      }),
    });
    const forbiddenRes = await nonOwnerHandler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid.other.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'sync_portfolio', itemIds: [ITEM_1] }),
      }),
    );
    expect(forbiddenRes.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('validates sync_portfolio itemIds and tolerates per-item failures with read-only GET calls', async () => {
    const seenRequests: Array<{ url: string; method: string }> = [];
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      seenRequests.push({ url, method });

      if (url.endsWith('/auth')) {
        return new Response(JSON.stringify({ apiKey: 'pluggy-api-key-port' }), { status: 200 });
      }
      if (url.endsWith(`/investments?itemId=${ITEM_1}`)) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'inv-1',
                itemId: ITEM_1,
                institution: { name: 'Nubank' },
                name: 'CDB 110% CDI',
                type: 'FIXED_INCOME',
                subtype: 'CDB',
                balance: 2500.5,
                rate: 110,
                rateType: 'CDI',
                dueDate: '2027-06-15T00:00:00.000Z',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/loans?itemId=${ITEM_1}`)) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'loan-1',
                itemId: ITEM_1,
                productName: 'Crédito Pessoal',
                payments: { contractOutstandingBalance: 1200.4 },
                installments: { paidInstallments: 3, totalNumberOfInstallments: 12 },
                nextDueDate: '2027-02-05T00:00:00.000Z',
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith(`/investments?itemId=${ITEM_2}`)) {
        return new Response('upstream error pluggy-csec-supersecret', { status: 500 });
      }
      if (url.endsWith(`/loans?itemId=${ITEM_2}`)) {
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      }
      return new Response('unexpected', { status: 404 });
    });

    try {
      const handler = createPluggyPassportHandler({
        getEnv: makeEnv(),
        fetchImpl: fetchMock as unknown as typeof fetch,
        createSupabaseClient: makeSupabaseMock({
          id: 'owner-1',
          email: 'gustavoasaturnino@gmail.com',
        }),
      });

      const badRes = await handler(
        new Request('https://fn.test/prumo-pluggy-passport', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer owner.token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'sync_portfolio', itemIds: ['not-a-uuid'] }),
        }),
      );
      expect(badRes.status).toBe(400);

      const res = await handler(
        new Request('https://fn.test/prumo-pluggy-passport', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer owner.token',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ action: 'sync_portfolio', itemIds: [ITEM_1, ITEM_2] }),
        }),
      );

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.ok).toBe(true);
      expect(body.investments).toHaveLength(1);
      expect(body.investments[0].institutionName).toBe('Nubank');
      expect(body.investments[0].balance).toBe(2500.5);
      expect(body.loans).toHaveLength(1);
      expect(body.loans[0].contractName).toBe('Crédito Pessoal');
      expect(body.loans[0].outstandingBalance).toBe(1200.4);
      expect(body.loans[0].paidInstallments).toBe(3);
      expect(body.loans[0].totalInstallments).toBe(12);
      expect(body.failedItemIds).toEqual([ITEM_2]);
      expect(typeof body.syncedAt).toBe('string');

      // Only POST /auth may be non-GET; all portfolio endpoints are strictly GET read-only.
      for (const req of seenRequests) {
        if (req.url.endsWith('/auth')) {
          expect(req.method).toBe('POST');
        } else {
          expect(req.method).toBe('GET');
        }
      }

      // Redacted secret check on error logs.
      const loggedText = JSON.stringify(errorSpy.mock.calls);
      expect(loggedText).not.toContain('pluggy-csec-supersecret');
      expect(loggedText).toContain('[REDACTED]');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('handles sync_portfolio fallback shapes and drops malformed or prototype-key rows', async () => {
    const fetchMock = vi.fn(async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/auth')) {
        return new Response(JSON.stringify({ apiKey: 'pluggy-api-key-edge' }), { status: 200 });
      }
      if (url.endsWith(`/investments?itemId=${ITEM_1}`)) {
        // Raw array shape instead of { results: [...] }
        return new Response(
          JSON.stringify([
            null,
            ['bad'],
            { id: '   ', itemId: ITEM_1, amount: 100 },
            { id: '__proto__', itemId: ITEM_1, amount: 200 },
            { id: 'constructor', itemId: ITEM_1, amount: 300 },
            { id: ' inv-edge ', itemId: ITEM_1.toUpperCase(), name: '  Tesouro  ', amount: 750.25 },
          ]),
          { status: 200 },
        );
      }
      if (url.endsWith(`/loans?itemId=${ITEM_1}`)) {
        return new Response(
          JSON.stringify({
            results: [
              null,
              { id: 'prototype', itemId: ITEM_1, settlementAmount: 50 },
              {
                id: ' loan-edge ',
                itemId: 'constructor',
                contractNumber: 'CT-99',
                settlementAmount: 980.4,
                firstPaymentDate: '2027-03-10T00:00:00.000Z',
                installmentAmount: 120.5,
                interestRates: [{ preFixedRate: 2.15 }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response('unexpected', { status: 404 });
    });

    const handler = createPluggyPassportHandler({
      getEnv: makeEnv(),
      fetchImpl: fetchMock as unknown as typeof fetch,
      createSupabaseClient: makeSupabaseMock({
        id: 'owner-1',
        email: 'gustavoasaturnino@gmail.com',
      }),
    });

    const res = await handler(
      new Request('https://fn.test/prumo-pluggy-passport', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner.token',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'sync_portfolio', itemIds: [ITEM_1] }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.failedItemIds).toEqual([]);
    expect(body.investments).toHaveLength(1);
    expect(body.investments[0]).toMatchObject({
      id: 'inv-edge',
      itemId: ITEM_1,
      name: 'Tesouro',
      balance: 750.25,
      currencyCode: 'BRL',
    });
    expect(body.loans).toHaveLength(1);
    expect(body.loans[0]).toMatchObject({
      id: 'loan-edge',
      itemId: ITEM_1,
      contractName: 'CT-99',
      outstandingBalance: 980.4,
      nextDueDate: '2027-03-10T00:00:00.000Z',
      nextInstallmentAmount: 120.5,
      interestRatePercent: 2.15,
      currencyCode: 'BRL',
    });
  });
});
