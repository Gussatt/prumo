import { describe, expect, it, vi } from 'vitest';

vi.mock('../lib/supabase', () => ({
  supabase: null,
}));

vi.mock('../db/db', () => ({
  db: { query: vi.fn(async () => []) },
  setConfigValue: vi.fn(async () => undefined),
}));

import {
  PluggyServiceError,
  fetchPluggyAccountTransactions,
  fetchPluggyStatus,
  syncPluggyItems,
} from './pluggyPassport';

const BASE_OPTS = {
  supabaseUrl: 'https://proj.supabase.co',
  supabaseAnonKey: 'anon',
  accessToken: 'owner-jwt',
  retryDelayMs: 0,
};

const ITEM_1 = '11111111-1111-4111-8111-111111111111';
const ACC_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('pluggyPassport client service', () => {
  it('calls status and retries once on transient 503', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => {
      calls += 1;
      if (calls === 1) return new Response('busy', { status: 503 });
      return new Response(
        JSON.stringify({ ok: true, configured: true, defaultItemIds: [ITEM_1] }),
        { status: 200 },
      );
    });

    const res = await fetchPluggyStatus({
      ...BASE_OPTS,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(calls).toBe(2);
    expect(res).toEqual({ ok: true, configured: true, defaultItemIds: [ITEM_1] });
  });

  it('refreshes session once on 401 and succeeds', async () => {
    const authHeaders: string[] = [];
    const fetchImpl = vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      authHeaders.push(headers.Authorization);
      if (authHeaders.length === 1) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401 });
      }
      return new Response(
        JSON.stringify({ ok: true, items: [], accounts: [], syncedAt: '2027-01-01T12:00:00Z' }),
        { status: 200 },
      );
    });

    const refreshSession = vi.fn(async () => 'fresh-jwt');
    const res = await syncPluggyItems([ITEM_1], {
      ...BASE_OPTS,
      refreshSession,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(refreshSession).toHaveBeenCalledTimes(1);
    expect(authHeaders).toEqual(['Bearer owner-jwt', 'Bearer fresh-jwt']);
    expect(res.ok).toBe(true);
  });

  it('maps 403 to forbidden error and 503 PLUGGY_NOT_CONFIGURED to not_configured', async () => {
    const forbiddenFetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }),
    );
    await expect(
      fetchPluggyStatus({
        ...BASE_OPTS,
        fetchImpl: forbiddenFetch as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ name: 'PluggyServiceError', code: 'forbidden', status: 403 });

    const unconfiguredFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ error: 'missing', code: 'PLUGGY_NOT_CONFIGURED' }),
        { status: 503 },
      ),
    );
    await expect(
      fetchPluggyAccountTransactions(
        { accountId: ACC_1, dateFrom: '2026-12-01', dateTo: '2026-12-31' },
        {
          ...BASE_OPTS,
          fetchImpl: unconfiguredFetch as unknown as typeof fetch,
        },
      ),
    ).rejects.toMatchObject({
      name: 'PluggyServiceError',
      code: 'not_configured',
      status: 503,
    });
  });

  it('fails fast when no session token is available', async () => {
    await expect(
      fetchPluggyStatus({ ...BASE_OPTS, accessToken: '' }),
    ).rejects.toBeInstanceOf(PluggyServiceError);
  });
});
