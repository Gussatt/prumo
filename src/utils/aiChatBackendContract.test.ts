import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

const fs = require('node:fs') as { readFileSync(filePath: string, encoding: string): string };
const path = require('node:path') as { join(...parts: string[]): string };

const REPO_ROOT = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const EDGE_DIR = path.join(REPO_ROOT, 'supabase/functions/prumo-ai-chat');
const EDGE_INDEX_PATH = path.join(EDGE_DIR, 'index.ts');
const EDGE_DENO_JSON_PATH = path.join(EDGE_DIR, 'deno.json');

const EDGE_SOURCE = fs.readFileSync(EDGE_INDEX_PATH, 'utf8');
const DENO_JSON_RAW = fs.readFileSync(EDGE_DENO_JSON_PATH, 'utf8');

type EdgeModule = {
  CORS_HEADERS: Record<string, string>;
  MAX_BODY_BYTES: number;
  redactSecrets: (raw: string, extraSecrets?: readonly string[]) => string;
  handlePrumoAiChatRequest: (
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

function loadTranspiledEdgeModule(): EdgeModule {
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
  return mod.exports as unknown as EdgeModule;
}

describe('prumo-ai-chat TypeScript compiler & Deno manifest contract', () => {
  it('has valid deno.json matching prumo-mcp empty imports style', () => {
    const parsed = JSON.parse(DENO_JSON_RAW) as { imports?: Record<string, string> };
    expect(parsed).toEqual({ imports: {} });
  });

  it('compiles supabase/functions/prumo-ai-chat/index.ts with zero TypeScript errors under strict mode', () => {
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
      noUnusedLocals: true,
      noUnusedParameters: true,
      noEmit: true,
      skipLibCheck: true,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
    };

    const defaultHost = ts.createCompilerHost(compilerOptions);
    const customHost: ts.CompilerHost = {
      ...defaultHost,
      fileExists: (fileName) => fileName === shimFileName || defaultHost.fileExists(fileName),
      readFile: (fileName) =>
        fileName === shimFileName ? shimSource : defaultHost.readFile(fileName),
      getSourceFile: (fileName, languageVersion, onError, shouldCreateNewSourceFile) => {
        if (fileName === shimFileName) {
          return ts.createSourceFile(fileName, shimSource, languageVersion);
        }
        return defaultHost.getSourceFile(
          fileName,
          languageVersion,
          onError,
          shouldCreateNewSourceFile,
        );
      },
    };

    const program = ts.createProgram([shimFileName, EDGE_INDEX_PATH], compilerOptions, customHost);
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.file?.fileName === EDGE_INDEX_PATH || !d.file);

    const formatted = diagnostics.map((d) =>
      ts.flattenDiagnosticMessageText(d.messageText, '\n'),
    );
    expect(formatted).toEqual([]);
  });

  it('enforces security invariants in source code', () => {
    expect(EDGE_SOURCE).toMatch(/['"]x-goog-api-key['"]\s*:\s*params\.apiKey/);
    expect(EDGE_SOURCE).not.toContain('?key=');
    expect(EDGE_SOURCE).toContain('AbortSignal.timeout(FETCH_TIMEOUT_MS)');
    expect(EDGE_SOURCE).toContain('supabase.auth.getUser(accessToken)');
    expect(EDGE_SOURCE).toContain('MAX_BODY_BYTES = 128 * 1024');
  });
});

describe('prumo-ai-chat runtime contract checks', () => {
  const edge = loadTranspiledEdgeModule();

  const baseEnv: Record<string, string> = {
    SUPABASE_URL: 'https://project.supabase.co',
    SUPABASE_ANON_KEY: 'anon-public-key',
    GEMINI_API_KEY: 'AIzaGeminiSecretKey123456789',
    OPENAI_API_KEY: 'sk-openai-secret-123456789',
    ANTHROPIC_API_KEY: 'sk-ant-secret-123456789',
  };

  const makeDeps = (overrides?: {
    userId?: string | null;
    env?: Record<string, string>;
    fetchImpl?: typeof fetch;
  }) => ({
    getEnv: (key: string) => (overrides?.env ?? baseEnv)[key],
    fetchImpl: overrides?.fetchImpl,
    createSupabaseClient: () => ({
      auth: {
        getUser: async () =>
          overrides?.userId === null
            ? { data: { user: null }, error: { message: 'Invalid JWT' } }
            : { data: { user: { id: overrides?.userId ?? 'user-123' } }, error: null },
      },
    }),
  });

  it('handles OPTIONS preflight and GET healthcheck with CORS headers', async () => {
    const optRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', { method: 'OPTIONS' }),
      makeDeps(),
    );
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const getRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', { method: 'GET' }),
      makeDeps(),
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await getRes.json()).toEqual({ ok: true, service: 'prumo-ai-chat' });
  });

  it('rejects missing or invalid Supabase user JWT with 401 and CORS headers', async () => {
    const noAuth = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        body: JSON.stringify({ message: 'oi' }),
      }),
      makeDeps(),
    );
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const badAuth = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer bad.jwt.token' },
        body: JSON.stringify({ message: 'oi' }),
      }),
      makeDeps({ userId: null }),
    );
    expect(badAuth.status).toBe(401);
    expect(badAuth.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('enforces 64 KB body limit with HTTP 413', async () => {
    const oversized = JSON.stringify({ message: 'a'.repeat(edge.MAX_BODY_BYTES + 200) });
    const res = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer valid-token',
          'Content-Type': 'application/json',
        },
        body: oversized,
      }),
      makeDeps(),
    );
    expect(res.status).toBe(413);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('rejects disallowed provider hints and malformed model names', async () => {
    const customAttempt = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'oi', provider: 'custom' }),
      }),
      makeDeps(),
    );
    expect(customAttempt.status).toBe(400);

    const badModel = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'oi', model: '../evil?key=steal' }),
      }),
      makeDeps(),
    );
    expect(badModel.status).toBe(400);
  });

  it('calls Google Gemini by default via x-goog-api-key and supports OpenAI & Anthropic', async () => {
    const geminiFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"intent":"help","message":"ok"}' }] } }],
        }),
        { status: 200 },
      ),
    );

    const gRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'quanto posso gastar hoje?' }),
      }),
      makeDeps({ fetchImpl: geminiFetch as unknown as typeof fetch }),
    );
    expect(gRes.status).toBe(200);
    expect(await gRes.json()).toMatchObject({
      ok: true,
      provider: 'google',
      model: 'gemini-3.5-flash-lite',
    });
    const [gUrl, gInit] = geminiFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(gUrl).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
    expect((gInit.headers as Record<string, string>)['x-goog-api-key']).toBe(
      baseEnv.GEMINI_API_KEY,
    );

    const openaiFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"intent":"help","message":"ok"}' } }],
        }),
        { status: 200 },
      ),
    );
    const oRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'oi', provider: 'openai' }),
      }),
      makeDeps({ fetchImpl: openaiFetch as unknown as typeof fetch }),
    );
    expect(oRes.status).toBe(200);
    expect(await oRes.json()).toMatchObject({ ok: true, provider: 'openai', model: 'gpt-4o-mini' });

    const anthropicFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: '{"intent":"help","message":"ok"}' }],
        }),
        { status: 200 },
      ),
    );
    const aRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'oi', provider: 'anthropic' }),
      }),
      makeDeps({ fetchImpl: anthropicFetch as unknown as typeof fetch }),
    );
    expect(aRes.status).toBe(200);
    expect(await aRes.json()).toMatchObject({
      ok: true,
      provider: 'anthropic',
      model: 'claude-3-5-haiku-latest',
    });
  });

  it('redacts secrets in upstream error responses', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failingFetch = vi.fn(async () => {
      throw new Error(`Upstream failed with ${baseEnv.GEMINI_API_KEY}`);
    });

    const res = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'oi' }),
      }),
      makeDeps({ fetchImpl: failingFetch as unknown as typeof fetch }),
    );

    expect(res.status).toBe(502);
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('*');
    const body = (await res.json()) as { error: string; detail: string };
    expect(body.detail).not.toContain(baseEnv.GEMINI_API_KEY);
    expect(body.detail).toContain('[REDACTED]');
    errSpy.mockRestore();
  });

  it('returns CORS headers on 405, 500 misconfig, 400 bad JSON, model traversal, thrown auth, and chunked 413', async () => {
    const methodRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', { method: 'DELETE' }),
      makeDeps(),
    );
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const misconfigRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', { method: 'POST' }),
      makeDeps({ env: {} }),
    );
    expect(misconfigRes.status).toBe(500);
    expect(misconfigRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const badJsonRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: '{not-json',
      }),
      makeDeps(),
    );
    expect(badJsonRes.status).toBe(400);
    expect(badJsonRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const dotDotModelRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'oi', model: '..' }),
      }),
      makeDeps(),
    );
    expect(dotDotModelRes.status).toBe(400);
    expect(dotDotModelRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const thrownAuthRes = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({ message: 'oi' }),
      }),
      {
        getEnv: (key: string) => baseEnv[key],
        createSupabaseClient: () => ({
          auth: {
            getUser: async () => {
              throw new Error('Supabase Auth unreachable');
            },
          },
        }),
      },
    );
    expect(thrownAuthRes.status).toBe(401);
    expect(thrownAuthRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    // Chunked stream without Content-Length header exceeding MAX_BODY_BYTES
    const encoder = new TextEncoder();
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"message":"'));
        controller.enqueue(encoder.encode('x'.repeat(edge.MAX_BODY_BYTES + 10)));
        controller.enqueue(encoder.encode('"}'));
        controller.close();
      },
    });
    const chunkedReq = new Request('https://edge.local/prumo-ai-chat', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer valid-token',
        'Content-Type': 'application/json',
      },
      body: chunkedStream,
      // @ts-expect-error duplex required by Node undici for streaming Request body
      duplex: 'half',
    });
    const chunkedRes = await edge.handlePrumoAiChatRequest(chunkedReq, makeDeps());
    expect(chunkedRes.status).toBe(413);
    expect(chunkedRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const redacted = edge.redactSecrets(
      'x-goog-api-key: rawGem123 x-api-key=rawAnth456 Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig',
      ['arbitrary-secret-xyz'],
    );
    expect(redacted).not.toContain('rawGem123');
    expect(redacted).not.toContain('rawAnth456');
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9.payload.sig');
    expect(edge.redactSecrets('leak arbitrary-secret-xyz', ['arbitrary-secret-xyz'])).toBe(
      'leak [REDACTED]',
    );
  });

  it('maps deprecated Google models to gemini-3.5-flash-lite', async () => {
    const geminiFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: '{"intent":"help","message":"ok"}' }] } },
          ],
        }),
        { status: 200 },
      ),
    );

    const res = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({
          message: 'oi',
          provider: 'google',
          model: 'gemini-2.5-flash-lite',
        }),
      }),
      makeDeps({ fetchImpl: geminiFetch as unknown as typeof fetch }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      provider: 'google',
      model: 'gemini-3.5-flash-lite',
    });
    const [url] = geminiFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent',
    );
  });

  it('retries once with gemini-3.5-flash-lite when a custom Google model returns upstream HTTP 404', async () => {
    let calls = 0;
    const geminiFetch = vi.fn(async (input: RequestInfo | URL) => {
      calls += 1;
      const u = String(input);
      if (calls === 1) {
        expect(u).toContain('/models/gemini-custom-old:generateContent');
        return new Response('not found', { status: 404 });
      }
      expect(u).toContain('/models/gemini-3.5-flash-lite:generateContent');
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { parts: [{ text: '{"intent":"help","message":"ok fallback"}' }] } },
          ],
        }),
        { status: 200 },
      );
    });

    const res = await edge.handlePrumoAiChatRequest(
      new Request('https://edge.local/prumo-ai-chat', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-token' },
        body: JSON.stringify({
          message: 'oi',
          provider: 'google',
          model: 'gemini-custom-old',
        }),
      }),
      makeDeps({ fetchImpl: geminiFetch as unknown as typeof fetch }),
    );

    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    expect(await res.json()).toMatchObject({
      ok: true,
      provider: 'google',
      model: 'gemini-3.5-flash-lite',
    });
  });
});
