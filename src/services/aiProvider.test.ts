import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreditCard, Tag, TagKeyword } from '../db/db';
import type { AiAssistantContext } from '../utils/aiFinanceAssistant';

const asyncStorageMap = new Map<string, string>();

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => asyncStorageMap.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      asyncStorageMap.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      asyncStorageMap.delete(key);
    }),
  },
}));

const mockGetSession = vi.fn<() => Promise<{ data: { session: { access_token: string } | null } }>>();

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: () => mockGetSession(),
    },
  },
}));

import {
  AI_PROVIDER_STORAGE_KEY,
  clearAiProviderConfig,
  DEFAULT_AI_PROVIDER_CONFIG,
  loadAiProviderConfig,
  loadAiProviderConfigForSession,
  redactAiSecret,
  requestRawAiJsonTurn,
  resolveEffectiveAiProviderConfig,
  saveAiProviderConfig,
  sendAiChatMessage,
  validateCustomEndpointUrl,
} from './aiProvider';

const TAGS: Tag[] = [
  {
    id: 'tag-transport',
    name: 'Transporte',
    color: '#BAE6FD',
    calcSaldos: true,
    calcPerformance: true,
    calcEconomizado: true,
    calcCustoVida: true,
    calcDiarioMedio: true,
  },
];

const KEYWORDS: TagKeyword[] = [{ id: 'kw-1', tagId: 'tag-transport', keyword: 'uber' }];
const CARDS: CreditCard[] = [
  { id: 'card-nu', name: 'Nubank', closingDay: 10, dueDay: 17, color: '#8A05BE' },
];

const TEST_CONTEXT: AiAssistantContext = {
  transactions: [],
  tags: TAGS,
  tagKeywords: KEYWORDS,
  creditCards: CARDS,
  dailyTarget: 100,
  todayYmd: '2026-12-15',
  language: 'pt',
};

describe('aiProvider config persistence & URL/secret guards', () => {
  beforeEach(() => {
    asyncStorageMap.clear();
    mockGetSession.mockReset();
  });

  it('defaults to Google Gemini gemini-3.5-flash-lite and persists config in AsyncStorage', async () => {
    const initial = await loadAiProviderConfig();
    expect(initial).toEqual(DEFAULT_AI_PROVIDER_CONFIG);
    expect(initial.provider).toBe('google');
    expect(initial.model).toBe('gemini-3.5-flash-lite');

    const saved = await saveAiProviderConfig({
      provider: 'openai',
      apiKey: 'sk-test-1234567890abcdef',
    });
    expect(saved.provider).toBe('openai');
    expect(saved.model).toBe('gpt-4o-mini');
    expect(asyncStorageMap.has(AI_PROVIDER_STORAGE_KEY)).toBe(true);

    const reloaded = await loadAiProviderConfig();
    expect(reloaded.provider).toBe('openai');
    expect(reloaded.apiKey).toBe('sk-test-1234567890abcdef');

    await clearAiProviderConfig();
    expect(asyncStorageMap.has(AI_PROVIDER_STORAGE_KEY)).toBe(false);
  });

  it('enforces https:// for non-localhost custom endpoints while allowing loopback http://', () => {
    expect(validateCustomEndpointUrl('https://api.example.com/v1')).toEqual({
      valid: true,
      normalizedUrl: 'https://api.example.com/v1/chat/completions',
    });
    expect(validateCustomEndpointUrl('https://api.example.com/v1/chat/completions')).toEqual({
      valid: true,
      normalizedUrl: 'https://api.example.com/v1/chat/completions',
    });
    expect(validateCustomEndpointUrl('http://localhost:11434/v1').valid).toBe(true);
    expect(validateCustomEndpointUrl('http://127.0.0.1:8080').valid).toBe(true);
    expect(validateCustomEndpointUrl('http://[::1]:8080/v1').valid).toBe(true);

    expect(validateCustomEndpointUrl('http://evil.example.com/v1').valid).toBe(false);
    expect(validateCustomEndpointUrl('ftp://example.com/v1').valid).toBe(false);
    expect(validateCustomEndpointUrl('https://user:pass@example.com/v1').valid).toBe(false);
    expect(validateCustomEndpointUrl('').valid).toBe(false);
  });

  it('redacts API keys, Bearer tokens, JWTs, and query params', () => {
    const raw =
      'Failed Bearer my-secret-jwt AIzaSyD1234567890abcdefg sk-ant-secret123456 https://x?key=secret999';
    const redacted = redactAiSecret(raw, ['custom-secret-token']);
    expect(redacted).not.toContain('my-secret-jwt');
    expect(redacted).not.toContain('AIzaSyD1234567890abcdefg');
    expect(redacted).not.toContain('sk-ant-secret123456');
    expect(redacted).not.toContain('secret999');
    expect(redactAiSecret('err custom-secret-token', ['custom-secret-token'])).toBe(
      'err [REDACTED]',
    );
  });
});

describe('sendAiChatMessage provider routing & fallback', () => {
  beforeEach(() => {
    asyncStorageMap.clear();
    mockGetSession.mockReset();
  });

  it('runs local engine directly with usedFallback=true in offline mode or when direct API key is missing', async () => {
    const missingKeyRes = await sendAiChatMessage({
      message: 'gastei 32 no uber',
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'google', apiKey: '' },
    });
    expect(missingKeyRes.usedFallback).toBe(true);
    expect(missingKeyRes.fallbackReason).toBe('missing_api_key');
    expect(missingKeyRes.reply.intent).toBe('add_purchase');
    expect(missingKeyRes.reply.drafts[0].amount).toBe(32);

    const offlineRes = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: { mode: 'offline', provider: 'offline' },
    });
    expect(offlineRes.usedFallback).toBe(true);
    expect(offlineRes.fallbackReason).toBe('offline_mode');
    expect(offlineRes.reply.intent).toBe('safe_to_spend');
  });

  it('calls Google Gemini default with x-goog-api-key header and JSON mime type', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      intent: 'add_purchase',
                      message: 'Uber lançado.',
                      drafts: [
                        {
                          amount: 32,
                          description: 'Uber',
                          type: 'daily',
                          date: '2026-12-15',
                          suggestedTagName: 'Transporte',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await sendAiChatMessage({
      message: 'gastei 32 no uber',
      history: [{ role: 'user', content: 'oi' }],
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'google', apiKey: 'AIzaTestKey1234567890' },
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res.usedFallback).toBe(false);
    expect(res.provider).toBe('google');
    expect(res.model).toBe('gemini-3.5-flash-lite');
    expect(res.reply.drafts[0].tagId).toBe('tag-transport');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect(url).not.toContain('?key=');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(
      'AIzaTestKey1234567890',
    );
    const body = JSON.parse(String(init.body));
    expect(body.generationConfig.responseMimeType).toBe('application/json');
  });

  it('calls OpenAI, Anthropic, and Custom HTTPS endpoints with exact provider headers', async () => {
    const openaiFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  intent: 'safe_to_spend',
                  message: 'Você pode gastar R$ 100,00.',
                }),
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const openaiRes = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'openai', apiKey: 'sk-openai-1234567890' },
      fetchImpl: openaiFetch as unknown as typeof fetch,
    });
    expect(openaiRes.usedFallback).toBe(false);
    expect(openaiRes.model).toBe('gpt-4o-mini');
    const [oUrl, oInit] = openaiFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(oUrl).toBe('https://api.openai.com/v1/chat/completions');
    expect((oInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer sk-openai-1234567890',
    );

    const anthropicFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                intent: 'spending_breakdown',
                message: 'Resumo pronto.',
              }),
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const anthRes = await sendAiChatMessage({
      message: 'onde estou gastando mais?',
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'anthropic', apiKey: 'sk-ant-1234567890' },
      fetchImpl: anthropicFetch as unknown as typeof fetch,
    });
    expect(anthRes.usedFallback).toBe(false);
    expect(anthRes.model).toBe('claude-3-5-haiku-latest');
    const [aUrl, aInit] = anthropicFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(aUrl).toBe('https://api.anthropic.com/v1/messages');
    expect((aInit.headers as Record<string, string>)['x-api-key']).toBe('sk-ant-1234567890');
    expect((aInit.headers as Record<string, string>)['anthropic-version']).toBe('2023-06-01');

    const customRes = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: {
        mode: 'direct',
        provider: 'custom',
        apiKey: 'custom-key',
        customEndpoint: 'http://remote-insecure.example.com/v1',
      },
      fetchImpl: openaiFetch as unknown as typeof fetch,
    });
    expect(customRes.usedFallback).toBe(true);
    expect(customRes.fallbackReason).toBe('invalid_endpoint');
  });

  it('calls Supabase prumo-ai-chat Edge Function in cloud_proxy mode with session JWT', async () => {
    mockGetSession.mockResolvedValue({
      data: { session: { access_token: 'eyJhbGciOiJIUzI1NiJ9.payload.sig' } },
    });

    const proxyFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          provider: 'google',
          model: 'gemini-3.5-flash-lite',
          rawText: JSON.stringify({
            intent: 'safe_to_spend',
            message: 'Você pode gastar R$ 100,00 hoje.',
          }),
        }),
        { status: 200 },
      ),
    );

    const res = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: { mode: 'cloud_proxy', provider: 'google' },
      supabaseUrl: 'https://abc.supabase.co',
      supabaseAnonKey: 'anon-key-123',
      fetchImpl: proxyFetch as unknown as typeof fetch,
    });

    expect(res.usedFallback).toBe(false);
    expect(res.mode).toBe('cloud_proxy');
    expect(res.reply.intent).toBe('safe_to_spend');
    const [pUrl, pInit] = proxyFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(pUrl).toBe('https://abc.supabase.co/functions/v1/prumo-ai-chat');
    expect((pInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
    );
  });

  it('falls back gracefully and redacts API keys on HTTP errors or network failures', async () => {
    const secret = 'AIzaSuperSecretKey99887766';
    const failingFetch = vi.fn(async () => {
      throw new Error(`Connection failed with key ${secret}`);
    });

    const res = await sendAiChatMessage({
      message: 'gastei 25 no uber',
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'google', apiKey: secret },
      fetchImpl: failingFetch as unknown as typeof fetch,
    });

    expect(res.usedFallback).toBe(true);
    expect(res.fallbackReason).toBe('network_error');
    expect(res.fallbackNotice).toBeDefined();
    expect(res.fallbackNotice).not.toContain(secret);
    expect(res.fallbackNotice).toContain('[REDACTED]');
    expect(res.reply.intent).toBe('add_purchase');
    expect(res.reply.drafts[0].amount).toBe(25);
  });

  it('rejects file:, javascript:, data: URLs and traversal model names', async () => {
    expect(validateCustomEndpointUrl('file:///etc/passwd').valid).toBe(false);
    expect(validateCustomEndpointUrl('javascript:alert(1)').valid).toBe(false);
    expect(validateCustomEndpointUrl('data:text/json,{}').valid).toBe(false);
    expect(validateCustomEndpointUrl('http://localhost.evil.com/v1').valid).toBe(false);
    expect(validateCustomEndpointUrl('http://127.0.0.1@evil.com/v1').valid).toBe(false);

    const saved = await saveAiProviderConfig({ provider: 'google', model: '..' });
    expect(saved.model).toBe('gemini-3.5-flash-lite');

    const badProxy = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: { mode: 'cloud_proxy', provider: 'google' },
      accessToken: 'eyJhbGciOiJIUzI1NiJ9.payload.sig',
      supabaseUrl: 'http://evil.example.com',
      fetchImpl: vi.fn() as unknown as typeof fetch,
    });
    expect(badProxy.usedFallback).toBe(true);
    expect(badProxy.fallbackReason).toBe('invalid_endpoint');
  });

  it('clears stored apiKey when switching providers without a new key to prevent leakage', async () => {
    await saveAiProviderConfig({
      mode: 'direct',
      provider: 'google',
      apiKey: 'AIzaGoogleSecret1234567890',
    });

    const switched = await saveAiProviderConfig({ provider: 'openai' });
    expect(switched.provider).toBe('openai');
    expect(switched.apiKey).toBe('');

    await saveAiProviderConfig({
      mode: 'direct',
      provider: 'google',
      apiKey: 'AIzaGoogleSecret1234567890',
    });

    const openaiFetch = vi.fn();
    const overrideRes = await sendAiChatMessage({
      message: 'gastei 20 no uber',
      context: TEST_CONTEXT,
      config: { provider: 'openai' },
      fetchImpl: openaiFetch as unknown as typeof fetch,
    });
    expect(overrideRes.usedFallback).toBe(true);
    expect(overrideRes.fallbackReason).toBe('missing_api_key');
    expect(openaiFetch).not.toHaveBeenCalled();
  });

  it('handles HTTP 401/429/500, TimeoutError, malformed HTTP 200 JSON, and header-style secret redaction', async () => {
    for (const status of [401, 429, 500]) {
      const statusFetch = vi.fn(async () => new Response('err', { status }));
      const res = await sendAiChatMessage({
        message: 'quanto posso gastar hoje?',
        context: TEST_CONTEXT,
        config: { mode: 'direct', provider: 'google', apiKey: 'AIzaKey123456789012345' },
        fetchImpl: statusFetch as unknown as typeof fetch,
        retryDelayMs: 0,
      });
      expect(res.usedFallback).toBe(true);
      expect(res.fallbackReason).toBe('http_error');
      expect(res.fallbackNotice).toContain(`HTTP ${status}`);
      expect(statusFetch).toHaveBeenCalledTimes(status === 429 ? 2 : 1);
    }

    const timeoutFetch = vi.fn(async () => {
      const err = new Error('Timed out');
      err.name = 'TimeoutError';
      throw err;
    });
    const timeoutRes = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'google', apiKey: 'AIzaKey123456789012345' },
      fetchImpl: timeoutFetch as unknown as typeof fetch,
      retryDelayMs: 0,
    });
    expect(timeoutRes.usedFallback).toBe(true);
    expect(timeoutRes.fallbackReason).toBe('timeout');
    expect(timeoutFetch).toHaveBeenCalledTimes(1);

    const badJsonFetch = vi.fn(async () => new Response('<html>502</html>', { status: 200 }));
    const badJsonRes = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'google', apiKey: 'AIzaKey123456789012345' },
      fetchImpl: badJsonFetch as unknown as typeof fetch,
      retryDelayMs: 0,
    });
    expect(badJsonRes.usedFallback).toBe(true);
    expect(badJsonRes.fallbackReason).toBe('invalid_response');
    expect(badJsonFetch).toHaveBeenCalledTimes(1);

    const headerRedacted = redactAiSecret(
      'x-goog-api-key: rawSecret999 x-api-key=otherSecret888 sk-proj-1234567890abcdef',
    );
    expect(headerRedacted).not.toContain('rawSecret999');
    expect(headerRedacted).not.toContain('otherSecret888');
    expect(headerRedacted).not.toContain('sk-proj-1234567890abcdef');
  });

  it('retries once after short backoff on transient HTTP 503/429 and succeeds on recovery', async () => {
    for (const transientStatus of [503, 429]) {
      let attempt = 0;
      const flakyFetch = vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response('temporary overload', { status: transientStatus });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        intent: 'safe_to_spend',
                        message: 'Recuperado na segunda tentativa.',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      });

      const res = await sendAiChatMessage({
        message: 'quanto posso gastar hoje?',
        context: TEST_CONTEXT,
        config: { mode: 'direct', provider: 'google', apiKey: 'AIzaKey123456789012345' },
        fetchImpl: flakyFetch as unknown as typeof fetch,
        retryDelayMs: 0,
      });

      expect(res.usedFallback).toBe(false);
      expect(res.reply.intent).toBe('safe_to_spend');
      expect(flakyFetch).toHaveBeenCalledTimes(2);
    }

    // Persistent 503 retries exactly once (2 calls total) before falling back offline
    const always503Fetch = vi.fn(async () => new Response('down', { status: 503 }));
    const failRes = await sendAiChatMessage({
      message: 'quanto posso gastar hoje?',
      context: TEST_CONTEXT,
      config: { mode: 'direct', provider: 'google', apiKey: 'AIzaKey123456789012345' },
      fetchImpl: always503Fetch as unknown as typeof fetch,
      retryDelayMs: 0,
    });
    expect(failRes.usedFallback).toBe(true);
    expect(failRes.fallbackReason).toBe('http_error');
    expect(failRes.fallbackNotice).toContain('HTTP 503');
    expect(always503Fetch).toHaveBeenCalledTimes(2);
  });

  it('uses default backoff delay of 600ms on transient HTTP 503', async () => {
    vi.useFakeTimers();
    try {
      let attempt = 0;
      const flakyFetch = vi.fn(async () => {
        attempt += 1;
        if (attempt === 1) {
          return new Response('unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        intent: 'safe_to_spend',
                        message: 'OK após backoff.',
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200 },
        );
      });

      const promise = sendAiChatMessage({
        message: 'quanto posso gastar hoje?',
        context: TEST_CONTEXT,
        config: { mode: 'direct', provider: 'google', apiKey: 'AIzaKey123456789012345' },
        fetchImpl: flakyFetch as unknown as typeof fetch,
      });

      // Flush initial async storage load + first fetch
      await vi.advanceTimersByTimeAsync(100);
      expect(flakyFetch).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(600);
      const res = await promise;
      expect(res.usedFallback).toBe(false);
      expect(flakyFetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('migrates deprecated stored Google models to gemini-3.5-flash-lite', async () => {
    asyncStorageMap.set(
      AI_PROVIDER_STORAGE_KEY,
      JSON.stringify({
        mode: 'cloud_proxy',
        provider: 'google',
        model: 'gemini-2.5-flash-lite',
        apiKey: '',
        customEndpoint: '',
      }),
    );

    const loaded = await loadAiProviderConfig();
    expect(loaded.model).toBe('gemini-3.5-flash-lite');

    const proxyFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          provider: 'google',
          model: 'gemini-3.5-flash-lite',
          rawText: JSON.stringify({ intent: 'help', message: 'OK.' }),
        }),
        { status: 200 },
      ),
    );

    const res = await sendAiChatMessage({
      message: 'ajuda',
      context: TEST_CONTEXT,
      config: { mode: 'cloud_proxy', provider: 'google', model: 'gemini-2.0-flash' },
      accessToken: 'jwt-token-abc',
      supabaseUrl: 'https://demo.supabase.co',
      fetchImpl: proxyFetch as unknown as typeof fetch,
    });

    expect(res.usedFallback).toBe(false);
    expect(res.model).toBe('gemini-3.5-flash-lite');
    const [, init] = proxyFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).model).toBe('gemini-3.5-flash-lite');
  });

  it('retries cloud_proxy once on HTTP 503 and propagates redacted error detail on failure', async () => {
    let calls = 0;
    const flakyProxy = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ error: 'Temporary outage' }), { status: 503 });
      }
      return new Response(
        JSON.stringify({
          ok: true,
          provider: 'google',
          model: 'gemini-3.5-flash-lite',
          rawText: JSON.stringify({ intent: 'help', message: 'Recuperado.' }),
        }),
        { status: 200 },
      );
    });

    const okRes = await sendAiChatMessage({
      message: 'oi',
      context: TEST_CONTEXT,
      config: { mode: 'cloud_proxy', provider: 'google' },
      accessToken: 'jwt-ok',
      supabaseUrl: 'https://demo.supabase.co',
      retryDelayMs: 0,
      fetchImpl: flakyProxy as unknown as typeof fetch,
    });

    expect(okRes.usedFallback).toBe(false);
    expect(calls).toBe(2);

    const secret = 'AIzaSuperSecretProxyLeak999999';
    const errProxy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: 'AI provider request failed',
          detail: `UPSTREAM_HTTP_404 with ${secret}`,
        }),
        { status: 502 },
      ),
    );

    const errRes = await sendAiChatMessage({
      message: 'oi',
      context: TEST_CONTEXT,
      config: { mode: 'cloud_proxy', provider: 'google' },
      accessToken: 'jwt-ok',
      supabaseUrl: 'https://demo.supabase.co',
      retryDelayMs: 0,
      fetchImpl: errProxy as unknown as typeof fetch,
    });

    expect(errRes.usedFallback).toBe(true);
    expect(errRes.fallbackReason).toBe('http_error');
    expect(errRes.fallbackNotice).toContain('HTTP 502');
    expect(errRes.fallbackNotice).toContain('UPSTREAM_HTTP_404');
    expect(errRes.fallbackNotice).not.toContain(secret);
    expect(errRes.fallbackNotice).toContain('[REDACTED]');
  });

  it('auto-selects cloud_proxy (Gemini) on login when unconfigured or unkeyed direct, and hides cloud_proxy when logged out', async () => {
    // 1. Logged in, no stored config, cloud proxy available -> Gemini cloud_proxy
    const freshLoggedIn = await loadAiProviderConfigForSession({
      isAuthenticated: true,
      cloudProxyAvailable: true,
    });
    expect(freshLoggedIn).toEqual({
      mode: 'cloud_proxy',
      provider: 'google',
      model: 'gemini-3.5-flash-lite',
      apiKey: '',
      customEndpoint: '',
    });

    // 2. Logged in, stale unkeyed direct config -> auto-promoted to cloud_proxy
    await saveAiProviderConfig({ mode: 'direct', provider: 'google', apiKey: '' });
    const unkeyedLoggedIn = await loadAiProviderConfigForSession({
      isAuthenticated: true,
      cloudProxyAvailable: true,
    });
    expect(unkeyedLoggedIn.mode).toBe('cloud_proxy');
    expect(unkeyedLoggedIn.provider).toBe('google');

    // 3. Explicit offline, keyed direct, and custom endpoint configs are preserved
    expect(
      resolveEffectiveAiProviderConfig(
        { mode: 'offline', provider: 'offline', model: 'local-engine', apiKey: '', customEndpoint: '' },
        { hasStoredConfig: true, isAuthenticated: true, cloudProxyAvailable: true },
      ).mode,
    ).toBe('offline');
    expect(
      resolveEffectiveAiProviderConfig(
        {
          mode: 'direct',
          provider: 'openai',
          model: 'gpt-4o-mini',
          apiKey: 'sk-byok-123456',
          customEndpoint: '',
        },
        { hasStoredConfig: true, isAuthenticated: true, cloudProxyAvailable: true },
      ),
    ).toMatchObject({ mode: 'direct', provider: 'openai', apiKey: 'sk-byok-123456' });
    expect(
      resolveEffectiveAiProviderConfig(
        {
          mode: 'direct',
          provider: 'custom',
          model: 'local-llm',
          apiKey: '',
          customEndpoint: 'https://llm.example.com/v1',
        },
        { hasStoredConfig: true, isAuthenticated: true, cloudProxyAvailable: true },
      ).mode,
    ).toBe('direct');

    // 4. Logged in, cloud proxy unavailable -> stays direct
    expect(
      resolveEffectiveAiProviderConfig(DEFAULT_AI_PROVIDER_CONFIG, {
        hasStoredConfig: false,
        isAuthenticated: true,
        cloudProxyAvailable: false,
      }).mode,
    ).toBe('direct');

    // 5. Logged out, saved cloud_proxy -> coerced to direct without erasing AsyncStorage
    await saveAiProviderConfig({ mode: 'cloud_proxy', provider: 'google' });
    const loggedOutCfg = await loadAiProviderConfigForSession({
      isAuthenticated: false,
      cloudProxyAvailable: true,
    });
    expect(loggedOutCfg.mode).toBe('direct');
    const persisted = await loadAiProviderConfig();
    expect(persisted.mode).toBe('cloud_proxy');

    // 6. Both sendAiChatMessage and requestRawAiJsonTurn route via cloud_proxy automatically when authenticated
    asyncStorageMap.clear();
    const proxyFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          provider: 'google',
          model: 'gemini-3.5-flash-lite',
          rawText: JSON.stringify({
            intent: 'safe_to_spend',
            message: 'ok',
          }),
        }),
        { status: 200 },
      ),
    );

    const chatRes = await sendAiChatMessage({
      message: 'quanto posso gastar?',
      context: TEST_CONTEXT,
      accessToken: 'jwt-valid',
      supabaseUrl: 'https://demo.supabase.co',
      fetchImpl: proxyFetch as unknown as typeof fetch,
    });
    expect(chatRes.usedFallback).toBe(false);
    expect(chatRes.mode).toBe('cloud_proxy');
    expect(chatRes.provider).toBe('google');

    const rawRes = await requestRawAiJsonTurn({
      systemPrompt: 'sys',
      message: 'oi',
      accessToken: 'jwt-valid',
      supabaseUrl: 'https://demo.supabase.co',
      fetchImpl: proxyFetch as unknown as typeof fetch,
    });
    expect(rawRes.ok).toBe(true);
    expect(rawRes.mode).toBe('cloud_proxy');
    expect(rawRes.provider).toBe('google');
  });
});
