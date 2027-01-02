// supabase/functions/prumo-ai-chat/index.ts
// Prumo Cross-Device AI Financial Assistant Proxy
// Deploy with: npx supabase functions deploy prumo-ai-chat --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

declare const Deno:
  | {
      env: { get(key: string): string | undefined };
      serve: (handler: (req: Request) => Response | Promise<Response>) => void;
    }
  | undefined;

export type AllowedProxyProvider = 'google' | 'openai' | 'anthropic';

export interface ProxyHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export interface ProxyChatRequestBody {
  message?: unknown;
  systemPrompt?: unknown;
  history?: unknown;
  provider?: unknown;
  model?: unknown;
}

export interface ProxyRuntimeDeps {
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
}

export const MAX_BODY_BYTES = 128 * 1024; // 128 KB
export const FETCH_TIMEOUT_MS = 25_000;

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

const ALLOWED_PROVIDERS = new Set<AllowedProxyProvider>(['google', 'openai', 'anthropic']);
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;

function isValidModelName(raw: string): boolean {
  return MODEL_RE.test(raw) && !raw.includes('..');
}

const DEFAULT_MODELS: Record<AllowedProxyProvider, string> = {
  google: 'gemini-3.5-flash-lite',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
};

const DEPRECATED_GOOGLE_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]);

export function redactSecrets(raw: string, extraSecrets: readonly string[] = []): string {
  let out = raw;
  for (const secret of extraSecrets) {
    if (secret) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:x-goog-api-key|x-api-key|apikey)\s*[:=]\s*)[^\s,;'"&)\]}]+/gi, '$1[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bsk-(?:ant-|proj-)?[0-9A-Za-z_-]{12,}\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s'")\]}]+/gi, '$1[REDACTED]');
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

function normalizeProvider(raw: unknown): AllowedProxyProvider | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'gemini') return 'google';
  if (ALLOWED_PROVIDERS.has(trimmed as AllowedProxyProvider)) {
    return trimmed as AllowedProxyProvider;
  }
  return null;
}

function sanitizeHistory(raw: unknown): ProxyHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is { role: 'user' | 'assistant'; content: string } =>
        Boolean(item) &&
        typeof item === 'object' &&
        ((item as { role?: unknown }).role === 'user' ||
          (item as { role?: unknown }).role === 'assistant') &&
        typeof (item as { content?: unknown }).content === 'string' &&
        (item as { content: string }).content.trim().length > 0,
    )
    .slice(-16)
    .map((item) => ({
      role: item.role,
      content: item.content.trim().slice(0, 4000),
    }));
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

  if (!req.body) {
    const text = await req.text();
    const byteLength = new TextEncoder().encode(text).byteLength;
    if (byteLength > maxBytes) return { tooLarge: true };
    return { tooLarge: false, text };
  }

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { tooLarge: false, text: new TextDecoder().decode(merged) };
}

async function callUpstreamProvider(params: {
  provider: AllowedProxyProvider;
  model: string;
  apiKey: string;
  message: string;
  systemPrompt: string;
  history: ProxyHistoryItem[];
  fetchImpl: typeof fetch;
}): Promise<string> {
  if (params.provider === 'google') {
    const contents = [
      ...params.history.map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      })),
      { role: 'user', parts: [{ text: params.message }] },
    ];

    const payload: Record<string, unknown> = {
      contents,
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    };
    if (params.systemPrompt) {
      payload.systemInstruction = { parts: [{ text: params.systemPrompt }] };
    }

    const res = await params.fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': params.apiKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );

    if (!res.ok) {
      throw new Error(`UPSTREAM_HTTP_${res.status}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text.trim()) throw new Error('EMPTY_UPSTREAM_RESPONSE');
    return text;
  }

  if (params.provider === 'openai') {
    const messages = [
      ...(params.systemPrompt ? [{ role: 'system', content: params.systemPrompt }] : []),
      ...params.history.map((h) => ({ role: h.role, content: h.content })),
      { role: 'user', content: params.message },
    ];

    const res = await params.fetchImpl('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`UPSTREAM_HTTP_${res.status}`);
    }
    const json = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = json?.choices?.[0]?.message?.content || '';
    if (!text.trim()) throw new Error('EMPTY_UPSTREAM_RESPONSE');
    return text;
  }

  // Anthropic
  const rawMessages = [
    ...params.history.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user' as const, content: params.message },
  ];
  const messages: ProxyHistoryItem[] = [];
  for (const item of rawMessages) {
    if (messages.length === 0 && item.role !== 'user') continue;
    const prev = messages[messages.length - 1];
    if (prev && prev.role === item.role) {
      prev.content = `${prev.content}\n${item.content}`;
    } else {
      messages.push({ ...item });
    }
  }

  const res = await params.fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': params.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: params.model,
      max_tokens: 2048,
      temperature: 0.2,
      ...(params.systemPrompt ? { system: params.systemPrompt } : {}),
      messages,
    }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`UPSTREAM_HTTP_${res.status}`);
  }
  const json = (await res.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const text = json?.content?.find((b) => b.type === 'text')?.text || '';
  if (!text.trim()) throw new Error('EMPTY_UPSTREAM_RESPONSE');
  return text;
}

export async function handlePrumoAiChatRequest(
  req: Request,
  deps: ProxyRuntimeDeps = {},
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method === 'GET') {
    return jsonResponse({ ok: true, service: 'prumo-ai-chat' }, 200);
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method Not Allowed' }, 405);
  }

  const getEnv =
    deps.getEnv ??
    ((key: string) => (typeof Deno !== 'undefined' ? Deno.env.get(key) : undefined));
  const fetchImpl = deps.fetchImpl ?? fetch;

  const supabaseUrl = (getEnv('SUPABASE_URL') || '').trim();
  const supabaseKey = (
    getEnv('SUPABASE_ANON_KEY') ||
    getEnv('SUPABASE_SERVICE_ROLE_KEY') ||
    ''
  ).trim();

  if (!supabaseUrl || !supabaseKey) {
    return jsonResponse({ error: 'Server misconfigured' }, 500);
  }

  const authHeader = req.headers.get('authorization') || '';
  const tokenMatch = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  const accessToken = tokenMatch ? tokenMatch[1] : '';
  if (!accessToken) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  const supabase = deps.createSupabaseClient
    ? deps.createSupabaseClient(supabaseUrl, supabaseKey)
    : createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });

  let authValid = false;
  try {
    const { data: userData, error: authErr } = await supabase.auth.getUser(accessToken);
    authValid = !authErr && Boolean(userData?.user);
  } catch {
    authValid = false;
  }
  if (!authValid) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  let bodyResult: { tooLarge: true } | { tooLarge: false; text: string };
  try {
    bodyResult = await readBodyWithCap(req, MAX_BODY_BYTES);
  } catch {
    return jsonResponse({ error: 'Failed to read request body' }, 400);
  }
  if (bodyResult.tooLarge) {
    return jsonResponse({ error: 'Payload too large (max 128 KB)' }, 413);
  }

  let body: ProxyChatRequestBody;
  try {
    const parsed = JSON.parse(bodyResult.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'Invalid JSON object' }, 400);
    }
    body = parsed as ProxyChatRequestBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    return jsonResponse({ error: 'Missing message' }, 400);
  }

  const systemPrompt =
    typeof body.systemPrompt === 'string' ? body.systemPrompt.trim().slice(0, 20_000) : '';
  const history = sanitizeHistory(body.history);

  // Bounded provider hint: never accept custom endpoints or unsupported providers from client
  let requestedProvider: AllowedProxyProvider | null = null;
  if (body.provider !== undefined && body.provider !== null && body.provider !== '') {
    requestedProvider = normalizeProvider(body.provider);
    if (!requestedProvider) {
      return jsonResponse({ error: 'Unsupported provider' }, 400);
    }
  }

  const envProvider = normalizeProvider(getEnv('AI_PROVIDER'));
  const geminiKey = (getEnv('GEMINI_API_KEY') || '').trim();
  const openaiKey = (getEnv('OPENAI_API_KEY') || '').trim();
  const anthropicKey = (getEnv('ANTHROPIC_API_KEY') || '').trim();
  const secretsToRedact = [
    geminiKey,
    openaiKey,
    anthropicKey,
    supabaseKey,
    accessToken,
  ].filter(Boolean);

  let selectedProvider: AllowedProxyProvider = requestedProvider ?? envProvider ?? 'google';
  if (!requestedProvider && !envProvider) {
    if (geminiKey) selectedProvider = 'google';
    else if (openaiKey) selectedProvider = 'openai';
    else if (anthropicKey) selectedProvider = 'anthropic';
  }

  const keyByProvider: Record<AllowedProxyProvider, string> = {
    google: geminiKey,
    openai: openaiKey,
    anthropic: anthropicKey,
  };
  const apiKey = keyByProvider[selectedProvider];
  if (!apiKey) {
    return jsonResponse({ error: 'AI provider not configured' }, 503);
  }

  const envModelByProvider: Record<AllowedProxyProvider, string> = {
    google: (getEnv('GEMINI_MODEL') || '').trim(),
    openai: (getEnv('OPENAI_MODEL') || '').trim(),
    anthropic: (getEnv('ANTHROPIC_MODEL') || '').trim(),
  };

  let model = envModelByProvider[selectedProvider] || DEFAULT_MODELS[selectedProvider];
  if (typeof body.model === 'string' && body.model.trim()) {
    const candidateModel = body.model.trim();
    if (!isValidModelName(candidateModel)) {
      return jsonResponse({ error: 'Invalid model identifier' }, 400);
    }
    model = candidateModel;
  }
  if (selectedProvider === 'google' && DEPRECATED_GOOGLE_MODELS.has(model.toLowerCase())) {
    model = DEFAULT_MODELS.google;
  }

  try {
    let effectiveModel = model;
    let rawText: string;
    try {
      rawText = await callUpstreamProvider({
        provider: selectedProvider,
        model: effectiveModel,
        apiKey,
        message,
        systemPrompt,
        history,
        fetchImpl,
      });
    } catch (firstErr) {
      const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      if (
        selectedProvider === 'google' &&
        effectiveModel !== DEFAULT_MODELS.google &&
        firstMsg.includes('UPSTREAM_HTTP_404')
      ) {
        effectiveModel = DEFAULT_MODELS.google;
        rawText = await callUpstreamProvider({
          provider: selectedProvider,
          model: effectiveModel,
          apiKey,
          message,
          systemPrompt,
          history,
          fetchImpl,
        });
      } else {
        throw firstErr;
      }
    }

    return jsonResponse(
      {
        ok: true,
        provider: selectedProvider,
        model: effectiveModel,
        rawText,
      },
      200,
    );
  } catch (err) {
    const rawErr = err instanceof Error ? err.message : String(err);
    const safeErr = redactSecrets(rawErr, secretsToRedact);
    console.error('[prumo-ai-chat] Upstream error:', safeErr);
    return jsonResponse(
      {
        error: 'AI provider request failed',
        detail: safeErr,
      },
      502,
    );
  }
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve((req: Request) => handlePrumoAiChatRequest(req));
}
