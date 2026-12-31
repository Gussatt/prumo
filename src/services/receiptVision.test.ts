import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

const mockGetSession = vi.fn<() => Promise<{ data: { session: { access_token: string } | null } }>>(
  async () => ({ data: { session: null } }),
);

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {
      getSession: () => mockGetSession(),
    },
  },
}));

import {
  estimateBase64Bytes,
  extractReceiptFromImage,
  MAX_RECEIPT_IMAGE_BYTES,
  normalizeReceiptImagePayload,
} from './receiptVision';

const fs = require('node:fs') as { readFileSync(filePath: string, encoding: string): string };
const path = require('node:path') as { join(...parts: string[]): string };

const REPO_ROOT = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const EDGE_DIR = path.join(REPO_ROOT, 'supabase/functions/prumo-receipt-vision');
const EDGE_INDEX_PATH = path.join(EDGE_DIR, 'index.ts');
const EDGE_DENO_JSON_PATH = path.join(EDGE_DIR, 'deno.json');

const EDGE_SOURCE = fs.readFileSync(EDGE_INDEX_PATH, 'utf8');
const DENO_JSON_RAW = fs.readFileSync(EDGE_DENO_JSON_PATH, 'utf8');

// 1x1 valid PNG in base64
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG_BASE64}`;

type VisionEdgeModule = {
  CORS_HEADERS: Record<string, string>;
  MAX_IMAGE_BYTES: number;
  MAX_BODY_BYTES: number;
  redactSecrets: (raw: string, extraSecrets?: readonly string[]) => string;
  handlePrumoReceiptVisionRequest: (
    req: Request,
    deps?: {
      getEnv?: (key: string) => string | undefined;
      fetchImpl?: typeof fetch;
      createSupabaseClient?: (
        url: string,
        key: string,
      ) => {
        auth: {
          getUser: (token: string) => Promise<{
            data: { user: { id: string } | null };
            error: { message: string } | null;
          }>;
        };
      };
    },
  ) => Promise<Response>;
};

function loadTranspiledVisionEdge(): VisionEdgeModule {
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
    require: (id: string) => unknown,
    module: { exports: Record<string, unknown> },
  ) => void;
  fn(mod.exports, fakeRequire, mod);
  return mod.exports as unknown as VisionEdgeModule;
}

describe('receiptVision client service', () => {
  it('validates allowed MIME types, data URLs, and 6 MB size bound', () => {
    expect(estimateBase64Bytes(TINY_PNG_BASE64)).toBeGreaterThan(0);

    const okPng = normalizeReceiptImagePayload(TINY_PNG_DATA_URL);
    expect(okPng.ok).toBe(true);
    if (okPng.ok) {
      expect(okPng.mimeType).toBe('image/png');
    }

    const okJpgAlias = normalizeReceiptImagePayload(TINY_PNG_BASE64, 'image/jpg');
    expect(okJpgAlias.ok).toBe(true);
    if (okJpgAlias.ok) {
      expect(okJpgAlias.mimeType).toBe('image/jpeg');
    }

    const badMime = normalizeReceiptImagePayload('data:image/gif;base64,R0lGODlhAQABAAAAACw=');
    expect(badMime.ok).toBe(false);
    if (!badMime.ok) expect(badMime.errorCode).toBe('invalid_type');

    const empty = normalizeReceiptImagePayload('   ', 'image/png');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.errorCode).toBe('invalid_image');

    const invalidB64 = normalizeReceiptImagePayload('not!base64', 'image/png');
    expect(invalidB64.ok).toBe(false);
    if (!invalidB64.ok) expect(invalidB64.errorCode).toBe('invalid_image');

    // > 6 MB base64 string (4 chars = 3 bytes, so (6MB / 3) * 4 + 4 chars exceeds cap)
    const oversizeBase64 = 'A'.repeat((MAX_RECEIPT_IMAGE_BYTES / 3) * 4 + 4);
    const tooLarge = normalizeReceiptImagePayload(oversizeBase64, 'image/jpeg');
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.errorCode).toBe('too_large');
  });

  it('returns auth_required when unauthenticated or missing Supabase URL', async () => {
    const res = await extractReceiptFromImage(
      { imageBase64: TINY_PNG_DATA_URL },
      { supabaseUrl: 'https://abc.supabase.co', accessToken: '' },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errorCode).toBe('auth_required');
  });

  it('rejects non-HTTPS non-localhost Supabase endpoints', async () => {
    const res = await extractReceiptFromImage(
      { imageBase64: TINY_PNG_DATA_URL },
      { supabaseUrl: 'http://evil.example.com', accessToken: 'tok-123' },
    );
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.errorCode).toBe('invalid_endpoint');
  });

  it('extracts structured receipt items when signed in and maps response schema', async () => {
    const fetchMock = vi.fn(async (_input: URL | RequestInfo, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          ok: true,
          provider: 'google',
          model: 'gemini-3.5-flash-lite',
          items: [
            {
              amount: 42.9,
              description: 'Padaria Central',
              date: '2026-12-30',
              type: 'daily',
              suggestedTagName: 'Alimentação',
              suggestedCardName: null,
              installments: null,
              confidence: 'high',
            },
          ],
          notes: 'Cupom fiscal legível',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const res = await extractReceiptFromImage(
      {
        imageBase64: TINY_PNG_DATA_URL,
        todayYmd: '2026-12-30',
        tags: [{ name: 'Alimentação' }],
        creditCards: [{ name: 'Nubank' }],
      },
      {
        supabaseUrl: 'https://abc.supabase.co',
        supabaseAnonKey: 'anon-key',
        accessToken: 'jwt-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://abc.supabase.co/functions/v1/prumo-receipt-vision');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer jwt-token');
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.provider).toBe('google');
      expect(res.items).toHaveLength(1);
      expect(res.items[0]).toMatchObject({
        amount: 42.9,
        description: 'Padaria Central',
        date: '2026-12-30',
        type: 'daily',
        suggestedTagName: 'Alimentação',
        confidence: 'high',
      });
    }
  });

  it('maps HTTP errors and network failures cleanly without leaking tokens', async () => {
    const res401 = await extractReceiptFromImage(
      { imageBase64: TINY_PNG_DATA_URL },
      {
        supabaseUrl: 'https://abc.supabase.co',
        accessToken: 'secret-jwt',
        fetchImpl: vi.fn(async () => new Response('{}', { status: 401 })),
      },
    );
    expect(res401.ok).toBe(false);
    if (!res401.ok) expect(res401.errorCode).toBe('auth_required');

    const res503 = await extractReceiptFromImage(
      { imageBase64: TINY_PNG_DATA_URL },
      {
        supabaseUrl: 'https://abc.supabase.co',
        accessToken: 'secret-jwt',
        fetchImpl: vi.fn(async () => new Response('{}', { status: 503 })),
      },
    );
    expect(res503.ok).toBe(false);
    if (!res503.ok) expect(res503.errorCode).toBe('not_configured');

    const resOffline = await extractReceiptFromImage(
      { imageBase64: TINY_PNG_DATA_URL },
      {
        supabaseUrl: 'https://abc.supabase.co',
        accessToken: 'super-secret-jwt',
        fetchImpl: vi.fn(async () => {
          throw new Error('Network failed for Bearer super-secret-jwt');
        }),
      },
    );
    expect(resOffline.ok).toBe(false);
    if (!resOffline.ok) {
      expect(resOffline.errorCode).toBe('offline');
      expect(resOffline.message).not.toContain('super-secret-jwt');
    }
  });
});

describe('prumo-receipt-vision Edge Function contract', () => {
  it('has valid deno.json matching prumo-ai-chat empty imports style', () => {
    expect(JSON.parse(DENO_JSON_RAW)).toEqual({ imports: {} });
  });

  it('compiles supabase/functions/prumo-receipt-vision/index.ts with zero strict TS errors', () => {
    const shimFileName = path.join(EDGE_DIR, '__edge_shims.d.ts');
    const shimSource = `
      declare module 'npm:@supabase/supabase-js@2' {
        export function createClient(
          url: string,
          key: string,
          options?: Record<string, unknown>,
        ): {
          auth: {
            getUser(token: string): Promise<{
              data: { user: { id: string } | null };
              error: { message: string } | null;
            }>;
          };
        };
      }
    `;

    const compilerOptions: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    };

    const host = ts.createCompilerHost(compilerOptions);
    const origGetSourceFile = host.getSourceFile.bind(host);
    const origFileExists = host.fileExists.bind(host);
    const origReadFile = host.readFile.bind(host);

    host.getSourceFile = (fileName, languageVersion) => {
      if (fileName === shimFileName) {
        return ts.createSourceFile(fileName, shimSource, languageVersion);
      }
      return origGetSourceFile(fileName, languageVersion);
    };
    host.fileExists = (fileName) => fileName === shimFileName || origFileExists(fileName);
    host.readFile = (fileName) => (fileName === shimFileName ? shimSource : origReadFile(fileName));

    const program = ts.createProgram([EDGE_INDEX_PATH, shimFileName], compilerOptions, host);
    const diagnostics = ts.getPreEmitDiagnostics(program);
    const formatted = diagnostics.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    expect(formatted).toEqual([]);
  });

  it('enforces auth, MIME allowlist, 6 MB limit, Gemini vision call, OpenAI fallback, and secret redaction', async () => {
    const mod = loadTranspiledVisionEdge();
    const env: Record<string, string> = {
      SUPABASE_URL: 'https://test.supabase.co',
      SUPABASE_ANON_KEY: 'anon-test-key',
      GEMINI_API_KEY: 'AIzaSyTestSecretKey1234567890',
      OPENAI_API_KEY: 'sk-proj-TestOpenAiSecret123456',
    };
    const depsBase = {
      getEnv: (k: string) => env[k],
      createSupabaseClient: () => ({
        auth: {
          getUser: async (tok: string) =>
            tok === 'valid-jwt'
              ? { data: { user: { id: 'user-1' } }, error: null }
              : { data: { user: null }, error: { message: 'bad token' } },
        },
      }),
    };

    // OPTIONS & GET
    expect(
      (await mod.handlePrumoReceiptVisionRequest(new Request('https://edge/v', { method: 'OPTIONS' }), depsBase))
        .status,
    ).toBe(204);
    const getRes = await mod.handlePrumoReceiptVisionRequest(
      new Request('https://edge/v', { method: 'GET' }),
      depsBase,
    );
    expect(await getRes.json()).toEqual({ ok: true, service: 'prumo-receipt-vision' });

    // Unauthenticated rejected
    const noAuth = await mod.handlePrumoReceiptVisionRequest(
      new Request('https://edge/v', { method: 'POST', body: '{}' }),
      depsBase,
    );
    expect(noAuth.status).toBe(401);

    // Unsupported MIME rejected
    const badMime = await mod.handlePrumoReceiptVisionRequest(
      new Request('https://edge/v', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'R0lGODlh', mimeType: 'image/gif' }),
      }),
      depsBase,
    );
    expect(badMime.status).toBe(415);

    // Oversize image (> 6 MB decoded) rejected
    const tooLarge = await mod.handlePrumoReceiptVisionRequest(
      new Request('https://edge/v', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: 'A'.repeat((mod.MAX_IMAGE_BYTES / 3) * 4 + 4),
          mimeType: 'image/jpeg',
        }),
      }),
      depsBase,
    );
    expect(tooLarge.status).toBe(413);

    // Gemini happy path
    const geminiFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      items: [
                        {
                          amount: 'R$ 18,50',
                          description: 'Café Expresso',
                          date: '2026-12-30',
                          type: 'daily',
                          suggestedTagName: 'Alimentação',
                          suggestedCardName: null,
                          installments: null,
                          confidence: 'high',
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );
    const okRes = await mod.handlePrumoReceiptVisionRequest(
      new Request('https://edge/v', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: TINY_PNG_DATA_URL,
          todayYmd: '2026-12-30',
          tags: ['Alimentação'],
        }),
      }),
      { ...depsBase, fetchImpl: geminiFetch as unknown as typeof fetch },
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      provider: string;
      model: string;
      items: { amount: number; description: string }[];
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.provider).toBe('google');
    expect(okJson.model).toBe('gemini-3.5-flash-lite');
    expect(okJson.items[0].amount).toBe(18.5);
    expect(okJson.items[0].description).toBe('Café Expresso');

    // OpenAI fallback when Gemini fails
    const fallbackFetch = vi.fn(async (url: URL | RequestInfo) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        return new Response('boom AIzaSyTestSecretKey1234567890', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [
                    {
                      amount: 120,
                      description: 'Mercado Extra',
                      date: '2026-12-30',
                      type: 'daily',
                      confidence: 'medium',
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    });
    const fbRes = await mod.handlePrumoReceiptVisionRequest(
      new Request('https://edge/v', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-jwt', 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: TINY_PNG_DATA_URL, todayYmd: '2026-12-30' }),
      }),
      { ...depsBase, fetchImpl: fallbackFetch as unknown as typeof fetch },
    );
    expect(fbRes.status).toBe(200);
    const fbJson = (await fbRes.json()) as { provider: string; model: string; items: unknown[] };
    expect(fbJson.provider).toBe('openai');
    expect(fbJson.model).toBe('gpt-4o-mini');
    expect(fbJson.items).toHaveLength(1);

    // Secret redaction check
    const redacted = mod.redactSecrets(
      'Failed key=AIzaSyTestSecretKey1234567890 Bearer valid-jwt sk-proj-TestOpenAiSecret123456',
      ['valid-jwt'],
    );
    expect(redacted).not.toContain('AIzaSyTestSecretKey1234567890');
    expect(redacted).not.toContain('sk-proj-TestOpenAiSecret123456');
    expect(redacted).not.toContain('valid-jwt');
  });
});
