// supabase/functions/prumo-receipt-vision/index.ts
// Prumo Authenticated In-App Receipt Vision Extraction Edge Function
// Deploy with: npx supabase functions deploy prumo-receipt-vision --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';

declare const Deno:
  | {
      env: { get(key: string): string | undefined };
      serve: (handler: (req: Request) => Response | Promise<Response>) => void;
    }
  | undefined;

export type VisionProviderId = 'google' | 'openai';
export type VisionTransactionType = 'income' | 'expense' | 'daily' | 'savings' | 'credit';

export interface VisionExtractedItem {
  amount: number;
  description: string;
  date: string; // YYYY-MM-DD
  type: VisionTransactionType;
  suggestedTagName: string | null;
  suggestedCardName: string | null;
  installments: number | null;
  confidence: 'high' | 'medium' | 'low';
}

export interface ReceiptVisionRequestBody {
  imageBase64?: unknown;
  mimeType?: unknown;
  caption?: unknown;
  defaultType?: unknown;
  todayYmd?: unknown;
  tags?: unknown;
  creditCards?: unknown;
  provider?: unknown;
  model?: unknown;
}

export interface ReceiptVisionRuntimeDeps {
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

export const MAX_IMAGE_BYTES = 6 * 1024 * 1024; // 6 MB decoded image cap
export const MAX_BODY_BYTES = 9 * 1024 * 1024; // 9 MB JSON payload cap (base64 overhead + metadata)
export const FETCH_TIMEOUT_MS = 25_000;
const MAX_ITEMS_PER_RECEIPT = 25;
const MAX_TRANSACTION_AMOUNT = 9_999_999_999.99;

export const ALLOWED_IMAGE_MIMES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

const VALID_TYPES = new Set<VisionTransactionType>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const MODEL_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,79}$/;
const DATA_URL_RE = /^data:([^;,]+);base64,([\s\S]+)$/i;
const BASE64_BODY_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const DEFAULT_MODELS: Record<VisionProviderId, string> = {
  google: 'gemini-3.5-flash-lite',
  openai: 'gpt-4o-mini',
};

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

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

function isValidModelName(raw: string): boolean {
  return MODEL_RE.test(raw) && !raw.includes('..');
}

function normalizeProvider(raw: unknown): VisionProviderId | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'gemini' || trimmed === 'google') return 'google';
  if (trimmed === 'openai') return 'openai';
  return null;
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizeType(
  raw: unknown,
  fallbackType: VisionTransactionType,
): VisionTransactionType {
  if (typeof raw !== 'string') return fallbackType;
  const lower = normalizeText(raw);
  if (VALID_TYPES.has(lower as VisionTransactionType)) {
    return lower as VisionTransactionType;
  }
  if (lower.includes('cartao') || lower.includes('credit')) return 'credit';
  if (lower.includes('entrada') || lower.includes('receita') || lower.includes('income')) {
    return 'income';
  }
  if (lower.includes('econom') || lower.includes('invest') || lower.includes('saving')) {
    return 'savings';
  }
  if (lower.includes('saida') || lower.includes('fixa') || lower.includes('bill')) {
    return 'expense';
  }
  if (lower.includes('diario') || lower.includes('daily')) return 'daily';
  return fallbackType;
}

function normalizeConfidence(raw: unknown): 'high' | 'medium' | 'low' {
  if (raw === 'high' || raw === 'medium' || raw === 'low') return raw;
  return 'medium';
}

function normalizeInstallments(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n < 2) return null;
  return Math.min(48, n);
}

function isValidYmd(ymd: string): boolean {
  if (!YMD_RE.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function normalizeDateYmd(raw: unknown, fallbackYmd: string): string {
  if (typeof raw !== 'string') return fallbackYmd;
  const trimmed = raw.trim().slice(0, 10);
  return isValidYmd(trimmed) ? trimmed : fallbackYmd;
}

function parseFlexibleAmount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > MAX_TRANSACTION_AMOUNT) return null;
    const rounded = Math.round(raw * 100) / 100;
    return rounded > 0 ? rounded : null;
  }
  if (typeof raw !== 'string') return null;

  const strippedCurrency = raw
    .replace(/R\$/gi, '')
    .replace(/\bBRL\b/gi, '')
    .replace(/\s+/g, '');
  if (!strippedCurrency || /[a-z]/i.test(strippedCurrency)) return null;

  const cleaned = strippedCurrency.replace(/[^\d.,-]/g, '');
  if (!cleaned) return null;

  let normalized = cleaned;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');

  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    normalized = /^-?[1-9]\d{0,2}(?:,\d{3})+$/.test(cleaned)
      ? cleaned.replace(/,/g, '')
      : cleaned.replace(',', '.');
  } else if (lastDot > -1 && /^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(cleaned)) {
    normalized = cleaned.replace(/\./g, '');
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_TRANSACTION_AMOUNT) return null;
  const rounded = Math.round(parsed * 100) / 100;
  return rounded > 0 ? rounded : null;
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const sliced: unknown = JSON.parse(candidate.slice(start, end + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function parseVisionReceiptOutput(
  rawText: string,
  fallback: { todayYmd: string; defaultType: VisionTransactionType },
): { items: VisionExtractedItem[]; notes?: string } {
  const parsed = extractJsonObject(rawText);
  if (!parsed) return { items: [] };

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items: VisionExtractedItem[] = [];

  for (const entry of rawItems) {
    if (items.length >= MAX_ITEMS_PER_RECEIPT) break;
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const amount = parseFlexibleAmount(obj.amount);
    if (amount === null) continue;

    const rawDesc = typeof obj.description === 'string' ? obj.description.trim() : '';
    const description = (rawDesc || 'Comprovante').slice(0, 120);
    const date = normalizeDateYmd(obj.date, fallback.todayYmd);
    const type = normalizeType(obj.type, fallback.defaultType);
    const suggestedTagName =
      typeof obj.suggestedTagName === 'string' && obj.suggestedTagName.trim()
        ? obj.suggestedTagName.trim().slice(0, 60)
        : null;
    const suggestedCardName =
      typeof obj.suggestedCardName === 'string' && obj.suggestedCardName.trim()
        ? obj.suggestedCardName.trim().slice(0, 60)
        : null;
    const installments = normalizeInstallments(obj.installments);
    const confidence = normalizeConfidence(obj.confidence);

    items.push({
      amount,
      description,
      date,
      type,
      suggestedTagName,
      suggestedCardName,
      installments,
      confidence,
    });
  }

  const notes =
    typeof parsed.notes === 'string' && parsed.notes.trim()
      ? parsed.notes.trim().slice(0, 240)
      : undefined;
  return { items, notes };
}

function sanitizeStringList(raw: unknown, maxCount: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (out.length >= maxCount) break;
    if (typeof entry === 'string') {
      const clean = entry.trim().slice(0, maxLen);
      if (clean) out.push(clean);
    } else if (entry && typeof entry === 'object' && typeof (entry as { name?: unknown }).name === 'string') {
      const clean = (entry as { name: string }).name.trim().slice(0, maxLen);
      if (clean) out.push(clean);
    }
  }
  return out;
}

function estimateBase64Bytes(cleanBase64: string): number {
  const padding = cleanBase64.endsWith('==') ? 2 : cleanBase64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((cleanBase64.length * 3) / 4) - padding);
}

function normalizeIncomingImage(
  rawImage: unknown,
  rawMime: unknown,
):
  | { ok: true; base64: string; mimeType: string; byteLength: number }
  | { ok: false; status: number; error: string } {
  if (typeof rawImage !== 'string' || !rawImage.trim()) {
    return { ok: false, status: 400, error: 'Missing imageBase64' };
  }

  const trimmed = rawImage.trim();
  const dataUrlMatch = DATA_URL_RE.exec(trimmed);
  let mimeType = typeof rawMime === 'string' ? rawMime.trim().toLowerCase() : '';
  let base64Raw = trimmed;

  if (dataUrlMatch) {
    const dataUrlMime = dataUrlMatch[1].trim().toLowerCase();
    if (mimeType && mimeType !== dataUrlMime) {
      return { ok: false, status: 400, error: 'Mismatched image MIME type' };
    }
    mimeType = dataUrlMime;
    base64Raw = dataUrlMatch[2];
  }

  if (mimeType === 'image/jpg') {
    mimeType = 'image/jpeg';
  }

  if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
    return {
      ok: false,
      status: 415,
      error: 'Unsupported image MIME type (allowed: image/jpeg, image/png, image/webp)',
    };
  }

  const cleanBase64 = base64Raw.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length % 4 !== 0 || !BASE64_BODY_RE.test(cleanBase64)) {
    return { ok: false, status: 400, error: 'Invalid base64 image payload' };
  }

  const byteLength = estimateBase64Bytes(cleanBase64);
  if (byteLength === 0) {
    return { ok: false, status: 400, error: 'Empty image payload' };
  }
  if (byteLength > MAX_IMAGE_BYTES) {
    return { ok: false, status: 413, error: 'Image too large (max 6 MB)' };
  }

  return { ok: true, base64: cleanBase64, mimeType, byteLength };
}

function buildPrompt(params: {
  todayYmd: string;
  defaultType: VisionTransactionType;
  tags: string[];
  creditCards: string[];
  caption: string;
}): string {
  const tagList = params.tags.length > 0 ? params.tags.join(', ') : '(nenhuma tag cadastrada)';
  const cardList =
    params.creditCards.length > 0
      ? params.creditCards.join(', ')
      : '(nenhum cartão cadastrado)';
  const captionBlock = params.caption
    ? `\nLegenda/instrução do usuário (priorize esta informação): "${params.caption}"`
    : '';

  return [
    'Você é o extrator financeiro do app Prumo.',
    'Analise o print de tela, comprovante Pix, notificação de cartão ou cupom fiscal enviado pelo usuário e extraia TODAS as compras/transações visíveis.',
    `Data de referência de hoje: ${params.todayYmd}.`,
    `Tipo padrão quando ambíguo: "${params.defaultType}".`,
    `Tags existentes do usuário: ${tagList}.`,
    `Cartões de crédito existentes do usuário: ${cardList}.`,
    captionBlock,
    '',
    'Regras de classificação de "type":',
    '- "daily": compras do dia a dia (café, restaurante, mercado, iFood, Uber, farmácia, padaria, Pix de consumo).',
    '- "credit": compra explicitamente no cartão de crédito ou notificação de fatura/cartão.',
    '- "expense": conta fixa ou recorrente (aluguel, luz, água, internet, plano de saúde, boleto mensal).',
    '- "income": dinheiro recebido (Pix recebido, salário, reembolso, depósito).',
    '- "savings": transferência para poupança, caixinha, reserva ou investimentos.',
    '',
    'Responda APENAS com um JSON válido neste formato exato (sem markdown extra):',
    '{',
    '  "items": [',
    '    {',
    '      "amount": 25.50,',
    '      "description": "Nome curto do estabelecimento ou item (máx 80 chars)",',
    '      "date": "YYYY-MM-DD",',
    '      "type": "daily | credit | expense | income | savings",',
    '      "suggestedTagName": "Nome exato de uma tag do usuário ou null",',
    '      "suggestedCardName": "Nome exato de um cartão do usuário ou null",',
    '      "installments": null,',
    '      "confidence": "high | medium | low"',
    '    }',
    '  ],',
    '  "notes": "Observação curta opcional"',
    '}',
    'Se não houver nenhuma compra ou valor legível, retorne {"items": [], "notes": "motivo"}.',
  ].join('\n');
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

async function callVisionUpstream(params: {
  provider: VisionProviderId;
  model: string;
  apiKey: string;
  prompt: string;
  imageBase64: string;
  mimeType: string;
  fetchImpl: typeof fetch;
}): Promise<string> {
  if (params.provider === 'google') {
    const res = await params.fetchImpl(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': params.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: params.prompt },
                {
                  inline_data: {
                    mime_type: params.mimeType,
                    data: params.imageBase64,
                  },
                },
              ],
            },
          ],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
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

  // OpenAI fallback (gpt-4o-mini)
  const res = await params.fetchImpl('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify({
      model: params.model,
      temperature: 0.1,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: params.prompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:${params.mimeType};base64,${params.imageBase64}`,
                detail: 'high',
              },
            },
          ],
        },
      ],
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

export async function handlePrumoReceiptVisionRequest(
  req: Request,
  deps: ReceiptVisionRuntimeDeps = {},
): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method === 'GET') {
    return jsonResponse({ ok: true, service: 'prumo-receipt-vision' }, 200);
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
    return jsonResponse({ error: 'Payload too large (max 6 MB image)' }, 413);
  }

  let body: ReceiptVisionRequestBody;
  try {
    const parsed: unknown = JSON.parse(bodyResult.text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return jsonResponse({ error: 'Invalid JSON object' }, 400);
    }
    body = parsed as ReceiptVisionRequestBody;
  } catch {
    return jsonResponse({ error: 'Invalid JSON' }, 400);
  }

  const normalizedImage = normalizeIncomingImage(body.imageBase64, body.mimeType);
  if (!normalizedImage.ok) {
    return jsonResponse({ error: normalizedImage.error }, normalizedImage.status);
  }

  let requestedProvider: VisionProviderId | null = null;
  if (body.provider !== undefined && body.provider !== null && body.provider !== '') {
    requestedProvider = normalizeProvider(body.provider);
    if (!requestedProvider) {
      return jsonResponse({ error: 'Unsupported provider' }, 400);
    }
  }

  const envProvider = normalizeProvider(getEnv('AI_PROVIDER'));
  const geminiKey = (getEnv('GEMINI_API_KEY') || '').trim();
  const openaiKey = (getEnv('OPENAI_API_KEY') || '').trim();
  const secretsToRedact = [geminiKey, openaiKey, supabaseKey, accessToken].filter(Boolean);

  const keyByProvider: Record<VisionProviderId, string> = {
    google: geminiKey,
    openai: openaiKey,
  };
  const envModelByProvider: Record<VisionProviderId, string> = {
    google: (getEnv('GEMINI_MODEL') || '').trim(),
    openai: (getEnv('OPENAI_MODEL') || '').trim(),
  };

  let primaryProvider: VisionProviderId = requestedProvider ?? envProvider ?? 'google';
  if (!requestedProvider && !envProvider) {
    primaryProvider = geminiKey ? 'google' : openaiKey ? 'openai' : 'google';
  }

  const fallbackOrder: VisionProviderId[] = requestedProvider
    ? [requestedProvider]
    : primaryProvider === 'google'
      ? ['google', 'openai']
      : ['openai', 'google'];

  const availableProviders = fallbackOrder.filter((p) => Boolean(keyByProvider[p]));
  if (availableProviders.length === 0) {
    return jsonResponse({ error: 'Vision AI provider not configured' }, 503);
  }

  let explicitModel: string | null = null;
  if (typeof body.model === 'string' && body.model.trim()) {
    const candidate = body.model.trim();
    if (!isValidModelName(candidate)) {
      return jsonResponse({ error: 'Invalid model identifier' }, 400);
    }
    explicitModel = candidate;
  }

  const now = new Date();
  const defaultTodayYmd = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`;
  const todayYmd = normalizeDateYmd(body.todayYmd, defaultTodayYmd);
  const defaultType = normalizeType(body.defaultType, 'daily');
  const caption = typeof body.caption === 'string' ? body.caption.trim().slice(0, 500) : '';
  const tags = sanitizeStringList(body.tags, 50, 60);
  const creditCards = sanitizeStringList(body.creditCards, 30, 60);

  const prompt = buildPrompt({ todayYmd, defaultType, tags, creditCards, caption });

  let lastSafeErr = 'UPSTREAM_FAILED';
  for (const provider of availableProviders) {
    const model =
      (explicitModel && provider === availableProviders[0] ? explicitModel : null) ||
      envModelByProvider[provider] ||
      DEFAULT_MODELS[provider];

    try {
      const rawText = await callVisionUpstream({
        provider,
        model,
        apiKey: keyByProvider[provider],
        prompt,
        imageBase64: normalizedImage.base64,
        mimeType: normalizedImage.mimeType,
        fetchImpl,
      });

      const extracted = parseVisionReceiptOutput(rawText, { todayYmd, defaultType });
      return jsonResponse(
        {
          ok: true,
          provider,
          model,
          items: extracted.items,
          ...(extracted.notes ? { notes: extracted.notes } : {}),
        },
        200,
      );
    } catch (err) {
      const rawErr = err instanceof Error ? err.message : String(err);
      lastSafeErr = redactSecrets(rawErr, secretsToRedact);
      console.error(`[prumo-receipt-vision] Provider=${provider} error:`, lastSafeErr);
    }
  }

  return jsonResponse(
    {
      error: 'Vision provider request failed',
      detail: lastSafeErr,
    },
    502,
  );
}

if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  Deno.serve((req: Request) => handlePrumoReceiptVisionRequest(req));
}
