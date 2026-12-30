// supabase/functions/telegram-webhook/index.ts
// Prumo Telegram + Vision AI Receipt/Screenshot Bot
// Deploy with: npx supabase functions deploy telegram-webhook --no-verify-jwt

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type TransactionType = 'income' | 'expense' | 'daily' | 'savings' | 'credit';

interface ExtractedPurchaseItem {
  amount: number;
  description: string;
  date: string;
  type: TransactionType;
  suggestedTagName?: string | null;
  suggestedCardName?: string | null;
  installments?: number | null;
  confidence: 'high' | 'medium' | 'low';
}

interface TelegramLinkRow {
  user_id: string;
  telegram_chat_id: number;
  telegram_user_id: number;
  telegram_username: string | null;
  telegram_first_name: string | null;
  default_type: TransactionType;
  timezone: string;
}

interface TelegramPhotoSize {
  file_id: string;
  file_size?: number;
  width: number;
  height: number;
}

interface TelegramDocument {
  file_id: string;
  file_size?: number;
  mime_type?: string;
  file_name?: string;
}

interface TelegramMessage {
  message_id: number;
  chat: { id: number; type: string };
  from?: { id: number; username?: string; first_name?: string };
  text?: string;
  caption?: string;
  photo?: TelegramPhotoSize[];
  document?: TelegramDocument;
}

interface TelegramCallbackQuery {
  id: string;
  from: { id: number };
  message?: { message_id: number; chat: { id: number; type?: string }; text?: string };
  data?: string;
}

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

const VALID_TYPES = new Set<TransactionType>(['income', 'expense', 'daily', 'savings', 'credit']);
const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAIRING_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_TRANSACTION_AMOUNT = 9_999_999_999.99;
const MAX_ITEMS_PER_MESSAGE = 25;
const FETCH_TIMEOUT_MS = 25_000;

const TYPE_LABEL_PT: Record<TransactionType, string> = {
  daily: '☕ Diário',
  credit: '💳 Cartão',
  expense: '🧾 Saída',
  income: '💰 Entrada',
  savings: '🌱 Economia',
};

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function sanitizeForLogs(raw: string, secrets: string[]): string {
  let out = raw;
  for (const secret of secrets) {
    if (secret) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  return out;
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function getTodayYmd(timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone || 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(''));
}

function parseFlexibleAmount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > MAX_TRANSACTION_AMOUNT) return null;
    return Math.round(raw * 100) / 100;
  }
  if (typeof raw !== 'string') return null;

  const cleaned = raw
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .replace(/[^\d.,-]/g, '');
  if (!cleaned) return null;

  let normalized = cleaned;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');

  if (lastComma > -1 && lastDot > -1) {
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (lastComma > -1) {
    const decimals = cleaned.length - lastComma - 1;
    const intPart = cleaned.slice(0, lastComma);
    normalized =
      decimals === 3 && intPart !== '0' && intPart !== '-0'
        ? cleaned.replace(/,/g, '')
        : cleaned.replace(',', '.');
  } else if (lastDot > -1) {
    const decimals = cleaned.length - lastDot - 1;
    if (decimals === 3 && cleaned.split('.').length >= 2) {
      normalized = cleaned.replace(/\./g, '');
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_TRANSACTION_AMOUNT) return null;
  const rounded = Math.round(parsed * 100) / 100;
  return rounded > 0 ? rounded : null;
}

function normalizeDateYmd(raw: unknown, fallbackYmd: string): string {
  if (typeof raw !== 'string') return fallbackYmd;
  const trimmed = raw.trim().slice(0, 10);
  if (!YMD_RE.test(trimmed)) return fallbackYmd;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return fallbackYmd;
  }
  return trimmed;
}

function normalizeType(raw: unknown, fallbackType: TransactionType): TransactionType {
  if (typeof raw !== 'string') return fallbackType;
  const lower = normalizeText(raw);
  if (VALID_TYPES.has(lower as TransactionType)) return lower as TransactionType;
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

function normalizeInstallments(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n < 2) return null;
  return Math.min(48, n);
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const sliced = JSON.parse(candidate.slice(start, end + 1));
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

function parseAiReceiptResponse(
  rawText: string,
  fallback: { todayYmd: string; defaultType: TransactionType },
): { items: ExtractedPurchaseItem[]; notes?: string } {
  const parsed = extractJsonObject(rawText);
  if (!parsed) return { items: [] };

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items: ExtractedPurchaseItem[] = [];

  for (const entry of rawItems) {
    if (items.length >= MAX_ITEMS_PER_MESSAGE) break;
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const amount = parseFlexibleAmount(obj.amount);
    if (amount === null) continue;

    const rawDesc = typeof obj.description === 'string' ? obj.description.trim() : '';
    items.push({
      amount,
      description: (rawDesc || 'Compra via Telegram').slice(0, 120),
      date: normalizeDateYmd(obj.date, fallback.todayYmd),
      type: normalizeType(obj.type, fallback.defaultType),
      suggestedTagName:
        typeof obj.suggestedTagName === 'string' && obj.suggestedTagName.trim()
          ? obj.suggestedTagName.trim()
          : null,
      suggestedCardName:
        typeof obj.suggestedCardName === 'string' && obj.suggestedCardName.trim()
          ? obj.suggestedCardName.trim()
          : null,
      installments: normalizeInstallments(obj.installments),
      confidence:
        obj.confidence === 'high' || obj.confidence === 'medium' || obj.confidence === 'low'
          ? obj.confidence
          : 'medium',
    });
  }

  const notes =
    typeof parsed.notes === 'string' && parsed.notes.trim() ? parsed.notes.trim() : undefined;
  return { items, notes };
}

function parseQuickTextPurchase(
  text: string,
  fallback: { todayYmd: string; defaultType: TransactionType },
): ExtractedPurchaseItem | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('/')) return null;

  let working = trimmed;
  let installments: number | null = null;
  let explicitType: TransactionType | null = null;

  const instMatch = working.match(/(?:^|\s)(\d{1,2})x(?:\s|$)/i);
  if (instMatch) {
    const parsedInst = normalizeInstallments(instMatch[1]);
    if (parsedInst) {
      installments = parsedInst;
      working = working.replace(instMatch[0], ' ');
    }
  }

  const typePatterns: { re: RegExp; type: TransactionType }[] = [
    { re: /(?:^|\s)(?:cart[aã]o|cr[eé]dito|credit)(?:\s|$)/i, type: 'credit' },
    { re: /(?:^|\s)(?:entrada|receita|sal[aá]rio|income)(?:\s|$)/i, type: 'income' },
    { re: /(?:^|\s)(?:sa[ií]da|fixa|conta|expense)(?:\s|$)/i, type: 'expense' },
    { re: /(?:^|\s)(?:economia|investimento|poupan[cç]a|savings)(?:\s|$)/i, type: 'savings' },
    { re: /(?:^|\s)(?:di[aá]rio|daily)(?:\s|$)/i, type: 'daily' },
  ];

  for (const { re, type } of typePatterns) {
    const match = working.match(re);
    if (match) {
      explicitType = type;
      working = working.replace(match[0], ' ');
      break;
    }
  }

  const explicitCurrencyMatch = working.match(
    /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
  );
  let matchedRaw: string | null = null;
  let matchedValue: string | null = null;

  if (explicitCurrencyMatch) {
    matchedRaw = explicitCurrencyMatch[0];
    matchedValue = explicitCurrencyMatch[1];
  } else {
    const allMatches = Array.from(
      working.matchAll(/(?:^|\s)(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$)/g),
    );
    if (allMatches.length === 0) return null;
    const last = allMatches[allMatches.length - 1];
    matchedRaw = last[0];
    matchedValue = last[1];
  }

  const amount = parseFlexibleAmount(matchedValue);
  if (amount === null) return null;

  const descRaw = working
    .replace(matchedRaw, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '')
    .trim();
  if (!descRaw) return null;

  const description = (descRaw.charAt(0).toUpperCase() + descRaw.slice(1)).slice(0, 120);
  return {
    amount,
    description,
    date: fallback.todayYmd,
    type: explicitType ?? (installments && installments >= 2 ? 'credit' : fallback.defaultType),
    suggestedTagName: null,
    suggestedCardName: null,
    installments,
    confidence: 'high',
  };
}

function parsePairingCommand(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const cmdMatch = trimmed.match(/^\/(?:start|link)(?:@\w+)?\s+([A-Za-z0-9]{8})$/i);
  if (cmdMatch) {
    const code = cmdMatch[1].toUpperCase();
    return PAIRING_CODE_RE.test(code) ? code : null;
  }
  if (/^[A-Za-z0-9]{8}$/.test(trimmed)) {
    const code = trimmed.toUpperCase();
    return PAIRING_CODE_RE.test(code) ? code : null;
  }
  return null;
}

function buildPrompt(ctx: {
  todayYmd: string;
  defaultType: TransactionType;
  tags: { name: string }[];
  creditCards: { name: string }[];
  caption?: string;
}): string {
  const tagList =
    ctx.tags.length > 0 ? ctx.tags.map((t) => t.name).join(', ') : '(nenhuma tag cadastrada)';
  const cardList =
    ctx.creditCards.length > 0
      ? ctx.creditCards.map((c) => c.name).join(', ')
      : '(nenhum cartão cadastrado)';
  const captionBlock = ctx.caption?.trim()
    ? `\nLegenda/instrução do usuário (priorize esta informação): "${ctx.caption.trim()}"`
    : '';

  return [
    'Você é o extrator financeiro do app Prumo.',
    'Analise o print de tela, comprovante Pix, notificação de cartão, cupom fiscal ou texto enviado pelo usuário e extraia TODAS as compras/transações visíveis.',
    `Data de referência de hoje: ${ctx.todayYmd}.`,
    `Tipo padrão quando ambíguo: "${ctx.defaultType}".`,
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
    'Responda APENAS com JSON válido neste formato exato:',
    '{"items":[{"amount":25.5,"description":"Nome curto do local","date":"YYYY-MM-DD","type":"daily","suggestedTagName":null,"suggestedCardName":null,"installments":null,"confidence":"high"}],"notes":""}',
    'Se não houver nenhuma compra legível, retorne {"items":[],"notes":"motivo"}.',
  ].join('\n');
}

function resolveTagAndCard(
  item: ExtractedPurchaseItem,
  ctx: {
    tags: { id: string; name: string }[];
    tagKeywords: { tag_id: string; keyword: string }[];
    creditCards: { id: string; name: string }[];
  },
) {
  const safeDesc = normalizeText(item.description);
  let tagId: string | null = null;
  let tagName: string | null = null;

  const sortedKw = [...ctx.tagKeywords]
    .map((k) => ({ tagId: k.tag_id, kw: normalizeText(k.keyword) }))
    .filter((k) => k.kw.length > 0)
    .sort((a, b) => b.kw.length - a.kw.length);

  for (const entry of sortedKw) {
    if (safeDesc.includes(entry.kw)) {
      const found = ctx.tags.find((t) => t.id === entry.tagId);
      if (found) {
        tagId = found.id;
        tagName = found.name;
        break;
      }
    }
  }

  if (!tagId && item.suggestedTagName) {
    const needle = normalizeText(item.suggestedTagName);
    if (needle) {
      const matched =
        ctx.tags.find((t) => normalizeText(t.name) === needle) ??
        ctx.tags.find(
          (t) => normalizeText(t.name).includes(needle) || needle.includes(normalizeText(t.name)),
        );
      if (matched) {
        tagId = matched.id;
        tagName = matched.name;
      }
    }
  }

  let cardId: string | null = null;
  let cardName: string | null = null;
  let resolvedType: TransactionType = item.type;

  if (item.suggestedCardName) {
    const needle = normalizeText(item.suggestedCardName);
    if (needle) {
      const card =
        ctx.creditCards.find((c) => normalizeText(c.name) === needle) ??
        ctx.creditCards.find(
          (c) => normalizeText(c.name).includes(needle) || needle.includes(normalizeText(c.name)),
        );
      if (card) {
        cardId = card.id;
        cardName = card.name;
        resolvedType = 'credit';
      }
    }
  } else if (item.type === 'credit') {
    const card = ctx.creditCards.find((c) => safeDesc.includes(normalizeText(c.name)));
    if (card) {
      cardId = card.id;
      cardName = card.name;
    }
  }

  if (resolvedType !== 'credit') {
    cardId = null;
    cardName = null;
  }

  return { tagId, tagName, cardId, cardName, resolvedType };
}

function buildInstallments(params: {
  totalAmount: number;
  installments: number;
  startDateYmd: string;
  description: string;
  groupId: string;
}) {
  const count = Math.max(2, Math.min(48, Math.trunc(params.installments)));
  const totalCents = Math.round(params.totalAmount * 100);
  const baseCents = Math.floor(totalCents / count);
  const remainder = totalCents - baseCents * count;
  const [year, month, day] = params.startDateYmd.split('-').map(Number);

  const rows = [];
  for (let i = 0; i < count; i++) {
    const cents = baseCents + (i < remainder ? 1 : 0);
    const targetMonthZero = month - 1 + i;
    const targetYear = year + Math.floor(targetMonthZero / 12);
    const normalizedMonthZero = ((targetMonthZero % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(targetYear, normalizedMonthZero + 1, 0)).getUTCDate();
    const mm = String(normalizedMonthZero + 1).padStart(2, '0');
    const dd = String(Math.min(day, lastDay)).padStart(2, '0');
    rows.push({
      amount: cents / 100,
      description: `${params.description} (${i + 1}/${count})`,
      dateYmd: `${targetYear}-${mm}-${dd}`,
      installmentGroupId: params.groupId,
      installmentIndex: i + 1,
      installmentTotal: count,
    });
  }
  return rows;
}

function buildInlineKeyboard(params: {
  singleTxId?: string | null;
  currentType?: TransactionType;
  importId?: string | null;
}) {
  const rows: { text: string; callback_data: string }[][] = [];
  if (params.singleTxId) {
    const quickTypes: TransactionType[] = ['daily', 'credit', 'expense'];
    const switchRow = quickTypes
      .filter((t) => t !== params.currentType)
      .map((t) => ({
        text: TYPE_LABEL_PT[t],
        callback_data: `t:${params.singleTxId}:${t}`,
      }));
    if (switchRow.length > 0) rows.push(switchRow);
  }
  if (params.importId) {
    rows.push([{ text: '🗑️ Desfazer', callback_data: `u:${params.importId}` }]);
  }
  return { inline_keyboard: rows };
}

function formatBrl(amount: number): string {
  const [intPart, decPart] = amount.toFixed(2).split('.');
  return `R$ ${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decPart}`;
}

function formatBrDate(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return y && m && d ? `${d}/${m}/${y}` : ymd;
}

async function readStreamWithLimit(res: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = Number(res.headers.get('content-length') || '0');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error('IMAGE_TOO_LARGE');
  }
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error('IMAGE_TOO_LARGE');
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error('IMAGE_TOO_LARGE');
      }
      chunks.push(value);
    }
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function callTelegram(
  botToken: string,
  method: string,
  body: Record<string, unknown>,
): Promise<unknown> {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const json = await res.json();
  if (!res.ok || !json?.ok) {
    console.error(`[telegram-webhook] Telegram API ${method} failed (status=${res.status})`);
  }
  return json;
}

async function downloadTelegramImage(
  botToken: string,
  fileId: string,
  fallbackMime: string,
): Promise<{ base64: string; mimeType: string }> {
  const fileMeta = (await callTelegram(botToken, 'getFile', { file_id: fileId })) as {
    ok?: boolean;
    result?: { file_path?: string; file_size?: number };
  };
  const filePath = fileMeta?.result?.file_path;
  if (!filePath) {
    throw new Error('DOWNLOAD_FAILED');
  }
  if (fileMeta.result?.file_size && fileMeta.result.file_size > MAX_IMAGE_BYTES) {
    throw new Error('IMAGE_TOO_LARGE');
  }

  const fileRes = await fetch(`https://api.telegram.org/file/bot${botToken}/${filePath}`, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!fileRes.ok) {
    throw new Error('DOWNLOAD_FAILED');
  }
  const bytes = await readStreamWithLimit(fileRes, MAX_IMAGE_BYTES);

  let mimeType = ALLOWED_IMAGE_MIMES.has(fallbackMime) ? fallbackMime : 'image/jpeg';
  if (filePath.endsWith('.png')) mimeType = 'image/png';
  else if (filePath.endsWith('.webp')) mimeType = 'image/webp';
  else if (filePath.endsWith('.gif')) mimeType = 'image/gif';
  else if (filePath.endsWith('.jpg') || filePath.endsWith('.jpeg')) mimeType = 'image/jpeg';

  return { base64: uint8ToBase64(bytes), mimeType };
}

async function extractWithAI(params: {
  prompt: string;
  image?: { base64: string; mimeType: string };
  userText?: string;
}): Promise<{ rawText: string; provider: 'gemini' | 'openai' }> {
  const preferred = (Deno.env.get('AI_PROVIDER') || '').toLowerCase();
  const geminiKey = Deno.env.get('GEMINI_API_KEY') || '';
  const openaiKey = Deno.env.get('OPENAI_API_KEY') || '';

  const useGemini =
    preferred === 'gemini' ||
    (!preferred && Boolean(geminiKey)) ||
    (preferred !== 'openai' && Boolean(geminiKey));

  if (useGemini && geminiKey) {
    const model = Deno.env.get('GEMINI_MODEL') || 'gemini-3.5-flash-lite';
    const parts: Record<string, unknown>[] = [{ text: params.prompt }];
    if (params.userText) {
      parts.push({ text: `Mensagem do usuário: ${params.userText}` });
    }
    if (params.image) {
      parts.push({
        inline_data: {
          mime_type: params.image.mimeType,
          data: params.image.base64,
        },
      });
    }

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': geminiKey,
        },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json',
          },
        }),
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      },
    );

    const json = await res.json();
    if (!res.ok) {
      console.error(`[telegram-webhook] Gemini API error status=${res.status}`);
      throw new Error('AI_EXTRACTION_FAILED');
    }
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    return { rawText: String(text), provider: 'gemini' };
  }

  if (openaiKey) {
    const model = Deno.env.get('OPENAI_MODEL') || 'gpt-4o-mini';
    const content: Record<string, unknown>[] = [{ type: 'text', text: params.prompt }];
    if (params.userText) {
      content.push({ type: 'text', text: `Mensagem do usuário: ${params.userText}` });
    }
    if (params.image) {
      content.push({
        type: 'image_url',
        image_url: {
          url: `data:${params.image.mimeType};base64,${params.image.base64}`,
          detail: 'high',
        },
      });
    }

    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${openaiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: 'json_object' },
        messages: [{ role: 'user', content }],
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    const json = await res.json();
    if (!res.ok) {
      console.error(`[telegram-webhook] OpenAI API error status=${res.status}`);
      throw new Error('AI_EXTRACTION_FAILED');
    }
    const text = json?.choices?.[0]?.message?.content || '';
    return { rawText: String(text), provider: 'openai' };
  }

  throw new Error('AI_NOT_CONFIGURED');
}

async function handleCallbackQuery(
  supabase: SupabaseClient,
  botToken: string,
  cb: TelegramCallbackQuery,
) {
  const chatId = cb.message?.chat?.id;
  const chatType = cb.message?.chat?.type;
  const messageId = cb.message?.message_id;
  const data = cb.data || '';
  if (!chatId || !messageId || !data || (chatType && chatType !== 'private')) {
    await callTelegram(botToken, 'answerCallbackQuery', { callback_query_id: cb.id });
    return;
  }

  const { data: link } = await supabase
    .from('telegram_links')
    .select('user_id, telegram_user_id')
    .eq('telegram_chat_id', chatId)
    .maybeSingle();

  if (!link?.user_id || Number(link.telegram_user_id) !== cb.from.id) {
    await callTelegram(botToken, 'answerCallbackQuery', {
      callback_query_id: cb.id,
      text: 'Conta Prumo não autorizada neste chat.',
      show_alert: true,
    });
    return;
  }

  const nowIso = new Date().toISOString();

  if (data.startsWith('u:')) {
    const importId = data.slice(2);
    if (!UUID_RE.test(importId)) {
      await callTelegram(botToken, 'answerCallbackQuery', { callback_query_id: cb.id });
      return;
    }

    const { data: imp } = await supabase
      .from('telegram_imports')
      .select('id, transaction_ids, status')
      .eq('id', importId)
      .eq('user_id', link.user_id)
      .maybeSingle();

    if (!imp || imp.status !== 'imported') {
      await callTelegram(botToken, 'answerCallbackQuery', {
        callback_query_id: cb.id,
        text: 'Já foi desfeito ou não pode ser revertido.',
      });
      return;
    }

    const txIds: string[] = Array.isArray(imp.transaction_ids) ? imp.transaction_ids : [];
    if (txIds.length > 0) {
      const { error: txErr } = await supabase
        .from('transactions')
        .update({ deleted_at: nowIso, updated_at: nowIso })
        .in('id', txIds)
        .eq('user_id', link.user_id);
      if (txErr) {
        await callTelegram(botToken, 'answerCallbackQuery', {
          callback_query_id: cb.id,
          text: 'Erro ao desfazer lançamento.',
          show_alert: true,
        });
        return;
      }
    }

    const { error: impErr } = await supabase
      .from('telegram_imports')
      .update({ status: 'undone' })
      .eq('id', importId)
      .eq('user_id', link.user_id);
    if (impErr) {
      console.error('[telegram-webhook] Failed to mark import undone');
    }

    await callTelegram(botToken, 'answerCallbackQuery', {
      callback_query_id: cb.id,
      text: 'Lançamento desfeito!',
    });
    await callTelegram(botToken, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: '🗑️ Lançamento desfeito no Prumo.',
    });
    return;
  }

  if (data.startsWith('t:')) {
    const parts = data.split(':');
    const txId = parts[1] || '';
    const nextType = parts[2] as TransactionType;
    if (parts.length !== 3 || !UUID_RE.test(txId) || !VALID_TYPES.has(nextType)) {
      await callTelegram(botToken, 'answerCallbackQuery', { callback_query_id: cb.id });
      return;
    }

    const updatePayload: Record<string, unknown> = {
      type: nextType,
      updated_at: nowIso,
    };
    if (nextType !== 'credit') {
      updatePayload.card_id = null;
    }

    const { data: updatedTx, error: txErr } = await supabase
      .from('transactions')
      .update(updatePayload)
      .eq('id', txId)
      .eq('user_id', link.user_id)
      .is('deleted_at', null)
      .select('id')
      .maybeSingle();

    if (txErr || !updatedTx) {
      await callTelegram(botToken, 'answerCallbackQuery', {
        callback_query_id: cb.id,
        text: 'Não foi possível alterar o tipo.',
        show_alert: true,
      });
      return;
    }

    // Look up importId so we preserve the Undo button after switching type
    const { data: matchingImport } = await supabase
      .from('telegram_imports')
      .select('id')
      .eq('user_id', link.user_id)
      .contains('transaction_ids', [txId])
      .maybeSingle();

    await callTelegram(botToken, 'answerCallbackQuery', {
      callback_query_id: cb.id,
      text: `Alterado para ${TYPE_LABEL_PT[nextType]}`,
    });

    const originalText = cb.message?.text || '✅ Lançado no Prumo!';
    const updatedText = originalText.replace(
      /(☕ Diário|💳 Cartão|🧾 Saída|💰 Entrada|🌱 Economia)/,
      TYPE_LABEL_PT[nextType],
    );
    await callTelegram(botToken, 'editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: updatedText,
      reply_markup: buildInlineKeyboard({
        singleTxId: txId,
        currentType: nextType,
        importId: matchingImport?.id ?? null,
      }),
    });
    return;
  }

  await callTelegram(botToken, 'answerCallbackQuery', { callback_query_id: cb.id });
}

async function handleMessage(
  supabase: SupabaseClient,
  botToken: string,
  msg: TelegramMessage,
  secretsToRedact: string[],
) {
  const chatId = msg.chat.id;
  if (msg.chat.type !== 'private' || !msg.from?.id) {
    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text: '🔒 Por segurança, use o bot do Prumo apenas em conversa privada.',
    });
    return;
  }

  const fromId = msg.from.id;
  const text = (msg.text || '').trim();

  // 1. Atomic 1-time pairing code consumption (/start CODE, /link CODE, or bare 8-char code)
  const pairingCode = parsePairingCommand(text);
  if (pairingCode) {
    const nowIso = new Date().toISOString();
    const { data: consumedRow, error: consumeErr } = await supabase
      .from('telegram_pairing_codes')
      .update({ consumed_at: nowIso })
      .eq('code', pairingCode)
      .is('consumed_at', null)
      .gte('expires_at', nowIso)
      .select('user_id')
      .maybeSingle();

    if (consumeErr || !consumedRow?.user_id) {
      await callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: '⚠️ Código inválido ou expirado. Gere um novo código no Prumo (Menu → Bot do Telegram).',
      });
      return;
    }

    // Remove any previous link held by a different user on this private chat
    await supabase
      .from('telegram_links')
      .delete()
      .eq('telegram_chat_id', chatId)
      .neq('user_id', consumedRow.user_id);

    const { error: linkErr } = await supabase.from('telegram_links').upsert(
      {
        user_id: consumedRow.user_id,
        telegram_chat_id: chatId,
        telegram_user_id: fromId,
        telegram_username: msg.from.username ?? null,
        telegram_first_name: msg.from.first_name ?? null,
        linked_at: nowIso,
        updated_at: nowIso,
      },
      { onConflict: 'user_id' },
    );

    if (linkErr) {
      console.error('[telegram-webhook] Link upsert failed');
      await callTelegram(botToken, 'sendMessage', {
        chat_id: chatId,
        text: '❌ Não foi possível concluir a conexão. Gere um novo código no Prumo e tente novamente.',
      });
      return;
    }

    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text:
        '✅ Conectado ao Prumo!\n\n' +
        'Agora é só me mandar:\n' +
        '📸 Print de compra, Pix, notificação de cartão ou cupom fiscal\n' +
        '💬 Ou texto rápido como: "café 18,50" ou "tenis 300 3x cartao"\n\n' +
        'Tudo entra automaticamente no seu Prumo na próxima sincronização.',
    });
    return;
  }

  // 2. Basic /start and /help commands
  if (text === '/start' || text.startsWith('/start@')) {
    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text:
        '👋 Olá! Eu sou o bot do Prumo.\n\n' +
        'Para conectar sua conta:\n' +
        '1. Abra o Prumo → Menu → Bot do Telegram (IA)\n' +
        '2. Toque em "Gerar código de conexão"\n' +
        '3. Envie o código aqui (ex: /start K7M9P2X4)',
    });
    return;
  }

  if (text === '/help' || text.startsWith('/help@')) {
    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text:
        '📖 Como usar o Prumo no Telegram:\n\n' +
        '📸 Envie um print (Pix, Nubank, Inter, iFood, Uber, cupom fiscal) — pode colocar legenda como "cartão" ou "3x".\n' +
        '💬 Envie texto rápido:\n' +
        '• café 18,50\n' +
        '• uber 32,90 cartão\n' +
        '• tênis 300 3x cartão\n' +
        '• aluguel 1800 saída\n' +
        '• freela 900 entrada\n\n' +
        'Comandos: /status • /unlink • /help',
    });
    return;
  }

  // 3. Look up linked Prumo user & verify telegram_user_id matches sender
  const { data: linkRow } = await supabase
    .from('telegram_links')
    .select('*')
    .eq('telegram_chat_id', chatId)
    .maybeSingle();

  const link = linkRow as TelegramLinkRow | null;
  if (!link || Number(link.telegram_user_id) !== fromId) {
    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text: '🔗 Sua conta Prumo ainda não está conectada. Abra o Prumo → Menu → Bot do Telegram (IA) e gere um código.',
    });
    return;
  }

  if (text === '/status' || text.startsWith('/status@')) {
    const { count } = await supabase
      .from('telegram_imports')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', link.user_id)
      .eq('status', 'imported');
    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text:
        `✅ Conectado ao Prumo\n` +
        `Tipo padrão: ${TYPE_LABEL_PT[link.default_type]}\n` +
        `Lançamentos importados: ${count ?? 0}`,
    });
    return;
  }

  if (text === '/unlink' || text.startsWith('/unlink@')) {
    await supabase.from('telegram_links').delete().eq('user_id', link.user_id);
    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text: '🔌 Conta desconectada do Prumo. Você pode reconectar quando quiser pelo app.',
    });
    return;
  }

  // 4. Determine input kind (photo, allowed image document, or text)
  const hasPhoto = Array.isArray(msg.photo) && msg.photo.length > 0;
  const docMime = (msg.document?.mime_type || '').toLowerCase();
  const hasImageDoc = ALLOWED_IMAGE_MIMES.has(docMime);
  const sourceKind: 'photo' | 'document' | 'text' | null = hasPhoto
    ? 'photo'
    : hasImageDoc
      ? 'document'
      : text.length > 0
        ? 'text'
        : null;

  if (!sourceKind) {
    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text: 'Envie um print de compra (JPG, PNG ou WebP) ou um texto como "café 18,50".',
    });
    return;
  }

  // 5. Atomic idempotency claim BEFORE calling Vision AI or inserting transactions
  const importId = crypto.randomUUID();
  const { error: claimErr } = await supabase.from('telegram_imports').insert({
    id: importId,
    user_id: link.user_id,
    telegram_chat_id: chatId,
    telegram_message_id: msg.message_id,
    source_kind: sourceKind,
    raw_caption: (msg.caption || (sourceKind === 'text' ? text : null))?.slice(0, 500) ?? null,
    status: 'processing',
    extracted_json: {},
    transaction_ids: [],
  });

  if (claimErr) {
    if (claimErr.code === '23505') {
      // Duplicate Telegram webhook delivery already claimed
      return;
    }
    console.error('[telegram-webhook] Failed to claim telegram_imports row');
    return;
  }

  await callTelegram(botToken, 'sendChatAction', { chat_id: chatId, action: 'typing' }).catch(
    () => {},
  );

  const todayYmd = getTodayYmd(link.timezone);
  const fallback = { todayYmd, defaultType: link.default_type };

  const [tagsRes, keywordsRes, cardsRes] = await Promise.all([
    supabase
      .from('tags')
      .select('id, name')
      .eq('user_id', link.user_id)
      .is('deleted_at', null)
      .order('name', { ascending: true }),
    supabase
      .from('tag_keywords')
      .select('tag_id, keyword')
      .eq('user_id', link.user_id)
      .is('deleted_at', null),
    supabase
      .from('credit_cards')
      .select('id, name')
      .eq('user_id', link.user_id)
      .is('deleted_at', null)
      .order('name', { ascending: true }),
  ]);

  const tags = (tagsRes.data || []) as { id: string; name: string }[];
  const tagKeywords = (keywordsRes.data || []) as { tag_id: string; keyword: string }[];
  const creditCards = (cardsRes.data || []) as { id: string; name: string }[];

  let extractedItems: ExtractedPurchaseItem[] = [];
  let aiProvider: 'gemini' | 'openai' | 'heuristic' = 'heuristic';
  let extractedJson: Record<string, unknown> = {};

  try {
    if (sourceKind === 'text') {
      const quick = parseQuickTextPurchase(text, fallback);
      if (quick) {
        extractedItems = [quick];
        aiProvider = 'heuristic';
        extractedJson = { items: [quick] };
      } else {
        const prompt = buildPrompt({ todayYmd, defaultType: link.default_type, tags, creditCards });
        const aiRes = await extractWithAI({ prompt, userText: text });
        aiProvider = aiRes.provider;
        const parsed = parseAiReceiptResponse(aiRes.rawText, fallback);
        extractedItems = parsed.items;
        extractedJson = parsed as unknown as Record<string, unknown>;
      }
    } else {
      const fileId = hasPhoto
        ? msg.photo![msg.photo!.length - 1].file_id
        : msg.document!.file_id;
      const image = await downloadTelegramImage(botToken, fileId, docMime || 'image/jpeg');
      const prompt = buildPrompt({
        todayYmd,
        defaultType: link.default_type,
        tags,
        creditCards,
        caption: msg.caption,
      });
      const aiRes = await extractWithAI({ prompt, image });
      aiProvider = aiRes.provider;
      const parsed = parseAiReceiptResponse(aiRes.rawText, fallback);
      extractedItems = parsed.items;
      extractedJson = parsed as unknown as Record<string, unknown>;
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeCode =
      rawMsg === 'IMAGE_TOO_LARGE' ||
      rawMsg === 'DOWNLOAD_FAILED' ||
      rawMsg === 'AI_EXTRACTION_FAILED' ||
      rawMsg === 'AI_NOT_CONFIGURED'
        ? rawMsg
        : 'EXTRACTION_ERROR';
    console.error('[telegram-webhook] Extraction error:', sanitizeForLogs(rawMsg, secretsToRedact));

    await supabase
      .from('telegram_imports')
      .update({
        ai_provider: aiProvider,
        extracted_json: extractedJson,
        status: 'failed',
        error_message: safeCode,
      })
      .eq('id', importId)
      .eq('user_id', link.user_id);

    const userMsg =
      safeCode === 'IMAGE_TOO_LARGE'
        ? '⚠️ A imagem é muito grande (máximo 10 MB). Envie um print menor.'
        : '⚠️ Não consegui processar esse print agora. Tente novamente ou digite algo como "café 18,50".';

    await callTelegram(botToken, 'sendMessage', { chat_id: chatId, text: userMsg });
    return;
  }

  if (extractedItems.length === 0) {
    await supabase
      .from('telegram_imports')
      .update({
        ai_provider: aiProvider,
        extracted_json: extractedJson,
        status: 'failed',
        error_message: 'NO_ITEMS_FOUND',
      })
      .eq('id', importId)
      .eq('user_id', link.user_id);

    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text: '🤔 Não encontrei nenhuma compra com valor legível nessa mensagem. Tente um print mais nítido ou digite "descrição valor" (ex: "padaria 18,90").',
    });
    return;
  }

  const nowIso = new Date().toISOString();
  const txRowsToInsert: Record<string, unknown>[] = [];
  const createdTxIds: string[] = [];
  const summaries: {
    amount: number;
    description: string;
    dateYmd: string;
    type: TransactionType;
    tagName: string | null;
    cardName: string | null;
    installments: number | null;
  }[] = [];

  for (const item of extractedItems) {
    const resolved = resolveTagAndCard(item, { tags, tagKeywords, creditCards });
    summaries.push({
      amount: item.amount,
      description: item.description,
      dateYmd: item.date,
      type: resolved.resolvedType,
      tagName: resolved.tagName,
      cardName: resolved.cardName,
      installments: item.installments ?? null,
    });

    if (item.installments && item.installments >= 2) {
      const groupId = crypto.randomUUID();
      const parts = buildInstallments({
        totalAmount: item.amount,
        installments: item.installments,
        startDateYmd: item.date,
        description: item.description,
        groupId,
      });
      for (const p of parts) {
        const txId = crypto.randomUUID();
        createdTxIds.push(txId);
        txRowsToInsert.push({
          id: txId,
          user_id: link.user_id,
          amount: p.amount,
          type: resolved.resolvedType,
          date: `${p.dateYmd}T12:00:00.000Z`,
          description: p.description,
          tag_id: resolved.tagId,
          card_id: resolved.cardId,
          is_recurring: false,
          recurring_frequency: null,
          recurring_indefinite: true,
          recurring_count: null,
          installment_group_id: p.installmentGroupId,
          installment_index: p.installmentIndex,
          installment_total: p.installmentTotal,
          updated_at: nowIso,
          deleted_at: null,
        });
      }
    } else {
      const txId = crypto.randomUUID();
      createdTxIds.push(txId);
      txRowsToInsert.push({
        id: txId,
        user_id: link.user_id,
        amount: item.amount,
        type: resolved.resolvedType,
        date: `${item.date}T12:00:00.000Z`,
        description: item.description,
        tag_id: resolved.tagId,
        card_id: resolved.cardId,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: nowIso,
        deleted_at: null,
      });
    }
  }

  const { error: insertErr } = await supabase.from('transactions').insert(txRowsToInsert);
  if (insertErr) {
    console.error('[telegram-webhook] Transaction insert failed');
    await supabase
      .from('telegram_imports')
      .update({
        ai_provider: aiProvider,
        extracted_json: extractedJson,
        status: 'failed',
        error_message: 'INSERT_FAILED',
      })
      .eq('id', importId)
      .eq('user_id', link.user_id);

    await callTelegram(botToken, 'sendMessage', {
      chat_id: chatId,
      text: '❌ Erro ao salvar no Prumo. Tente novamente em instantes.',
    });
    return;
  }

  const { error: finalizeErr } = await supabase
    .from('telegram_imports')
    .update({
      ai_provider: aiProvider,
      extracted_json: extractedJson,
      transaction_ids: createdTxIds,
      status: 'imported',
      error_message: null,
    })
    .eq('id', importId)
    .eq('user_id', link.user_id);

  if (finalizeErr) {
    console.error('[telegram-webhook] Failed to finalize telegram_imports row');
  }

  const header =
    summaries.length === 1
      ? '✅ Lançado no Prumo!'
      : `✅ ${summaries.length} lançamentos salvos no Prumo!`;
  const lines = summaries.map((s) => {
    const meta = [formatBrDate(s.dateYmd), TYPE_LABEL_PT[s.type]];
    if (s.tagName) meta.push(`🏷️ ${s.tagName}`);
    if (s.cardName) meta.push(`💳 ${s.cardName}`);
    if (s.installments && s.installments >= 2) meta.push(`${s.installments}x`);
    return `• ${s.description} — ${formatBrl(s.amount)}\n  ${meta.join(' • ')}`;
  });

  await callTelegram(botToken, 'sendMessage', {
    chat_id: chatId,
    text: `${header}\n\n${lines.join('\n\n')}`,
    reply_markup: buildInlineKeyboard({
      singleTxId: createdTxIds.length === 1 && summaries.length === 1 ? createdTxIds[0] : null,
      currentType: summaries[0]?.type,
      importId,
    }),
  });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'GET') {
    return new Response(
      JSON.stringify({ ok: true, service: 'prumo-telegram-webhook' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }

  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  const webhookSecret = (Deno.env.get('TELEGRAM_WEBHOOK_SECRET') || '').trim();
  const botToken = (Deno.env.get('TELEGRAM_BOT_TOKEN') || '').trim();
  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim();
  const serviceRoleKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();

  // Fail closed: require webhook secret and core credentials
  if (!webhookSecret || !botToken || !supabaseUrl || !serviceRoleKey) {
    console.error('[telegram-webhook] Missing required environment variables');
    return new Response('Server misconfigured', { status: 500 });
  }

  const headerSecret = req.headers.get('x-telegram-bot-api-secret-token') || '';
  if (!timingSafeEqual(headerSecret, webhookSecret)) {
    return new Response('Unauthorized', { status: 401 });
  }

  const secretsToRedact = [
    botToken,
    webhookSecret,
    serviceRoleKey,
    Deno.env.get('GEMINI_API_KEY') || '',
    Deno.env.get('OPENAI_API_KEY') || '',
  ].filter(Boolean);

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    const update = (await req.json()) as TelegramUpdate;
    if (update.callback_query) {
      await handleCallbackQuery(supabase, botToken, update.callback_query);
    } else if (update.message) {
      await handleMessage(supabase, botToken, update.message, secretsToRedact);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[telegram-webhook] Unhandled error:', sanitizeForLogs(msg, secretsToRedact));
  }

  // Always return 200 to Telegram so transient user/image errors do not cause infinite retries
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
});
