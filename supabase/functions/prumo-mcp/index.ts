// supabase/functions/prumo-mcp/index.ts
// Prumo Remote Streamable HTTP MCP Server (JSON-RPC 2.0)
// Deploy with: npx supabase functions deploy prumo-mcp --no-verify-jwt

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

type TransactionType = 'income' | 'expense' | 'daily' | 'savings' | 'credit';
type RecurringFrequency = 'daily' | 'weekly' | 'monthly' | 'yearly';
type McpScope = 'transactions:read' | 'transactions:write';
type SplitMode = 'equal' | 'custom_amount' | 'custom_percent';
type InstallmentAmountMode = 'total' | 'per_installment';

interface AuthenticatedToken {
  id: string;
  userId: string;
  label: string;
  scopes: McpScope[];
  defaultType: TransactionType;
  timezone: string;
}

interface TagRow {
  id: string;
  name: string;
  color: string | null;
  calc_saldos: boolean;
  calc_performance: boolean;
  calc_economizado: boolean;
  calc_custo_vida: boolean;
  calc_diario_medio: boolean;
}

interface TagKeywordRow {
  id: string;
  tag_id: string;
  keyword: string;
}

interface CreditCardRow {
  id: string;
  name: string;
  closing_day: number | null;
  due_day: number | null;
  color: string | null;
}

interface BudgetCategoryRow {
  id: string;
  name: string;
  monthly_amount: number;
}

interface UserFinanceContext {
  tags: TagRow[];
  tagKeywords: TagKeywordRow[];
  creditCards: CreditCardRow[];
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

interface ExtractedItem {
  amount: number;
  description: string;
  dateYmd: string;
  type: TransactionType;
  suggestedTagName: string | null;
  suggestedCardName: string | null;
  installments: number | null;
}

const VALID_TYPES = new Set<TransactionType>(['income', 'expense', 'daily', 'savings', 'credit']);
const VALID_FREQUENCIES = new Set<RecurringFrequency>(['daily', 'weekly', 'monthly', 'yearly']);
const READ_TOOLS = new Set(['list_tags_and_cards', 'list_transactions']);
const WRITE_TOOLS = new Set([
  'add_transaction',
  'add_recurring_transaction',
  'add_installment_purchase',
  'add_split_transaction',
  'quick_add_text',
  'import_receipt_text',
  'batch_add_transactions',
  'import_bank_statement',
  'update_transaction',
  'undo_transactions',
]);

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROTOCOL_VERSION = '2025-03-26';
const MAX_TRANSACTION_AMOUNT = 9_999_999_999.99;
const MAX_DESCRIPTION_LENGTH = 140;
const MAX_BATCH_ITEMS = 50;
const MIN_INSTALLMENTS = 2;
const MAX_INSTALLMENTS = 48;
const MAX_STATEMENT_ITEMS = 200;
const MAX_RECEIPT_ITEMS = 25;
const MAX_QUERY_LIMIT = 100;
const MAX_SPLIT_PEOPLE = 50;
const MAX_RECURRING_COUNT = 360;
const MAX_JSON_RPC_BATCH = 20;
const MAX_IDEMPOTENCY_KEY_LENGTH = 128;
const MAX_STATEMENT_CHARS = 512_000;
const MAX_REQUEST_BODY_BYTES = 1_048_576;
const MAX_QUERY_OFFSET = 10_000;
const MAX_RECEIPT_ROWS = 500;
const SUMMARY_PAGE_SIZE = 1000;
const SUMMARY_MAX_PAGES = 10;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id',
};

const JSON_HEADERS: Record<string, string> = {
  ...CORS_HEADERS,
  'Content-Type': 'application/json',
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
  out = out
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
    .replace(/prm_[0-9a-f]{8,}/gi, 'prm_[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[JWT_REDACTED]');
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function normalizeForMatch(value: string): string {
  return normalizeText(value).replace(/[^a-z0-9]+/g, ' ').trim();
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
  }
  return out;
}

function cleanDescription(raw: unknown, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  return stripControlChars(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DESCRIPTION_LENGTH)
    .trim();
}

function coerceNullableUuid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return trimmed ? trimmed : null;
}

function validateOptionalStringArg(
  raw: unknown,
  fieldName: string,
): { value: string | null; error?: string } {
  if (raw === undefined || raw === null) return { value: null };
  if (typeof raw !== 'string') {
    return { value: null, error: `${fieldName} must be a string or null` };
  }
  const trimmed = raw.trim();
  return { value: trimmed ? trimmed : null };
}

function parseStrictInteger(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^-?\d+$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function escapeIlikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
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

function isValidYmd(ymd: string): boolean {
  if (!YMD_RE.test(ymd)) return false;
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseYmdStrict(raw: unknown, fallbackYmd?: string): string | null {
  if (raw === undefined || raw === null || raw === '') {
    return fallbackYmd ?? null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (YMD_RE.test(trimmed)) {
    return isValidYmd(trimmed) ? trimmed : null;
  }
  const isoPrefix = trimmed.match(/^(\d{4}-\d{2}-\d{2})T.+$/);
  if (isoPrefix && isValidYmd(isoPrefix[1]) && Number.isFinite(Date.parse(trimmed))) {
    return isoPrefix[1];
  }
  return null;
}

function addMonthsClampedYmd(startYmd: string, monthOffset: number): string {
  const [year, month, day] = startYmd.split('-').map(Number);
  const targetMonthZero = month - 1 + monthOffset;
  const targetYear = year + Math.floor(targetMonthZero / 12);
  const normalizedMonthZero = ((targetMonthZero % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, normalizedMonthZero + 1, 0)).getUTCDate();
  const mm = String(normalizedMonthZero + 1).padStart(2, '0');
  const dd = String(Math.min(day, lastDay)).padStart(2, '0');
  return `${targetYear}-${mm}-${dd}`;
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
    normalized =
      lastComma > lastDot
        ? cleaned.replace(/\./g, '').replace(',', '.')
        : cleaned.replace(/,/g, '');
  } else if (lastComma > -1) {
    const decimals = cleaned.length - lastComma - 1;
    const intPart = cleaned.slice(0, lastComma);
    normalized =
      decimals === 3 && /^-?[1-9]\d{0,2}(?:,\d{3})+$/.test(cleaned) && intPart !== '0' && intPart !== '-0'
        ? cleaned.replace(/,/g, '')
        : cleaned.replace(',', '.');
  } else if (lastDot > -1) {
    if (/^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/\./g, '');
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_TRANSACTION_AMOUNT) return null;
  const rounded = Math.round(parsed * 100) / 100;
  return rounded > 0 ? rounded : null;
}

function parseSignedAmount(raw: string): number | null {
  let trimmed = raw.trim();
  if (!trimmed) return null;
  let negative = false;
  let sawSign = false;
  if (/^\(.*\)$/.test(trimmed)) {
    negative = true;
    sawSign = true;
    trimmed = trimmed.slice(1, -1).trim();
  }
  if (trimmed.startsWith('-')) {
    negative = true;
    sawSign = true;
    trimmed = trimmed.slice(1).trim();
  } else if (trimmed.startsWith('+')) {
    sawSign = true;
    trimmed = trimmed.slice(1).trim();
  }
  if (sawSign && /^[+-]/.test(trimmed)) {
    return null;
  }
  if (trimmed.endsWith('-')) {
    negative = true;
    trimmed = trimmed.slice(0, -1).trim();
  }
  if (/\b(?:D|DEB|DEBITO)\b/i.test(trimmed)) {
    negative = true;
  }
  trimmed = trimmed.replace(/\b(?:D|DEB|DEBITO|C|CRED|CREDITO)\b/gi, '').trim();
  const abs = parseFlexibleAmount(trimmed);
  if (abs === null) return null;
  return negative ? -abs : abs;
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

function parseStrictType(raw: unknown): TransactionType | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return VALID_TYPES.has(trimmed as TransactionType) ? (trimmed as TransactionType) : null;
}

function normalizeInstallments(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n < MIN_INSTALLMENTS) return null;
  return Math.min(MAX_INSTALLMENTS, n);
}

function formatBrl(amount: number): string {
  const [intPart, decPart] = amount.toFixed(2).split('.');
  return `R$ ${intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decPart}`;
}

function buildInstallments(params: {
  totalAmount: number;
  installments: number;
  amountMode: InstallmentAmountMode;
  startDateYmd: string;
  description: string;
  groupId: string;
}) {
  const count = Math.max(MIN_INSTALLMENTS, Math.min(MAX_INSTALLMENTS, Math.trunc(params.installments)));
  const startDateYmd = params.startDateYmd;

  let firstCents: number;
  let perCents: number;
  if (params.amountMode === 'per_installment') {
    perCents = Math.round(params.totalAmount * 100);
    firstCents = perCents;
  } else {
    const totalCents = Math.round(params.totalAmount * 100);
    const baseCents = Math.floor(totalCents / count);
    const remainder = totalCents - baseCents * count;
    firstCents = baseCents + remainder;
    perCents = baseCents;
  }

  const baseDesc = cleanDescription(params.description, 'Compra parcelada')
    .replace(/\s*\(\d+\/\d+\)\s*$/, '')
    .trim();

  const rows: {
    amount: number;
    description: string;
    dateYmd: string;
    installmentGroupId: string;
    installmentIndex: number;
    installmentTotal: number;
  }[] = [];

  for (let i = 0; i < count; i++) {
    const cents = i === 0 ? firstCents : perCents;
    const dateYmd = i === 0 ? startDateYmd : addMonthsClampedYmd(startDateYmd, i);
    const suffix = `(${i + 1}/${count})`;
    const maxBaseLen = Math.max(1, MAX_DESCRIPTION_LENGTH - suffix.length - 1);
    const safeBase = baseDesc.slice(0, maxBaseLen).trim();
    rows.push({
      amount: cents / 100,
      description: safeBase ? `${safeBase} ${suffix}` : suffix,
      dateYmd,
      installmentGroupId: params.groupId,
      installmentIndex: i + 1,
      installmentTotal: count,
    });
  }

  return rows;
}

function parseQuickTextPurchase(
  text: string,
  fallback: { todayYmd: string; defaultType: TransactionType },
): ExtractedItem | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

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

  const description = cleanDescription(descRaw.charAt(0).toUpperCase() + descRaw.slice(1));
  if (!description) return null;

  return {
    amount,
    description,
    dateYmd: fallback.todayYmd,
    type: explicitType ?? (installments && installments >= 2 ? 'credit' : fallback.defaultType),
    suggestedTagName: null,
    suggestedCardName: null,
    installments,
  };
}

function extractBrazilianDateYmd(text: string): string | null {
  const match = text.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  if (!match) return null;
  const [, dd, mm, yyyy] = match;
  const candidate = `${yyyy}-${mm}-${dd}`;
  return isValidYmd(candidate) ? candidate : null;
}

function parseBankNotificationText(
  text: string,
  ctx: { todayYmd: string; defaultType: TransactionType; creditCards: CreditCardRow[] },
): ExtractedItem | null {
  const compact = text.replace(/\s+/g, ' ').trim();
  const amountMatch = compact.match(
    /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
  );
  if (!amountMatch) return null;

  const amount = parseFlexibleAmount(amountMatch[1]);
  if (amount === null) return null;

  const lower = normalizeText(compact);
  let type: TransactionType = ctx.defaultType;
  if (
    lower.includes('recebeu') ||
    lower.includes('pix recebido') ||
    lower.includes('deposito recebido') ||
    lower.includes('transferencia recebida') ||
    lower.includes('reembolso')
  ) {
    type = 'income';
  } else if (
    lower.includes('cartao') ||
    lower.includes('credito') ||
    lower.includes('fatura') ||
    lower.includes('compra aprovada')
  ) {
    type = 'credit';
  } else if (lower.includes('boleto') || lower.includes('conta paga')) {
    type = 'expense';
  } else if (lower.includes('caixinha') || lower.includes('poupanca') || lower.includes('cdb')) {
    type = 'savings';
  }

  let installments: number | null = null;
  const instMatch = lower.match(/\b(\d{1,2})x\b/);
  if (instMatch) {
    const parsed = normalizeInstallments(instMatch[1]);
    if (parsed) {
      installments = parsed;
      if (type !== 'income') type = 'credit';
    }
  }

  let suggestedCardName: string | null = null;
  for (const card of ctx.creditCards) {
    const cardNorm = normalizeText(card.name);
    if (cardNorm && lower.includes(cardNorm)) {
      suggestedCardName = card.name;
      if (type !== 'income') type = 'credit';
      break;
    }
  }

  let description = '';
  const merchantMatch =
    compact.match(/\b(?:em|no estabelecimento|na loja)\s+(?!\d{2}\/\d{2}\/\d{4}\b)([^\n.,;]+)/i) ??
    compact.match(/\b(?:para|de)\s+(?!R\$)([A-Za-zÀ-ÿ0-9][^\n.,;]+)/i);

  if (merchantMatch) {
    description = cleanDescription(
      merchantMatch[1].replace(/\b(?:em|no dia|dia)\s+\d{2}\/\d{2}\/\d{4}\b.*$/i, ''),
    );
  }
  if (!description) {
    description = lower.includes('pix') ? 'Pix' : 'Compra';
  }

  if (description === description.toUpperCase() && /[A-ZÀ-Ý]/.test(description)) {
    description = description.toLowerCase().replace(/(^|\s)\S/g, (ch) => ch.toUpperCase());
  }

  const dateYmd = extractBrazilianDateYmd(compact) ?? ctx.todayYmd;
  return {
    amount,
    description,
    dateYmd,
    type,
    suggestedTagName: null,
    suggestedCardName,
    installments,
  };
}

function parseReceiptItemsFromText(
  rawText: string,
  ctx: { todayYmd: string; defaultType: TransactionType; creditCards: CreditCardRow[] },
): ExtractedItem[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // 1. JSON payload { items: [...] }
  if (trimmed.includes('{') && trimmed.includes('"items"')) {
    try {
      const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const candidate = fenced ? fenced[1].trim() : trimmed;
      const parsed = JSON.parse(candidate) as { items?: unknown[] };
      if (parsed && Array.isArray(parsed.items)) {
        const items: ExtractedItem[] = [];
        for (const entry of parsed.items) {
          if (items.length >= MAX_RECEIPT_ITEMS) break;
          if (!entry || typeof entry !== 'object') continue;
          const obj = entry as Record<string, unknown>;
          const amount = parseFlexibleAmount(obj.amount);
          if (amount === null) continue;
          items.push({
            amount,
            description: cleanDescription(obj.description, 'Compra') || 'Compra',
            dateYmd: parseYmdStrict(obj.date, ctx.todayYmd) ?? ctx.todayYmd,
            type: normalizeType(obj.type, ctx.defaultType),
            suggestedTagName:
              typeof obj.suggestedTagName === 'string' && obj.suggestedTagName.trim()
                ? obj.suggestedTagName.trim()
                : null,
            suggestedCardName:
              typeof obj.suggestedCardName === 'string' && obj.suggestedCardName.trim()
                ? obj.suggestedCardName.trim()
                : null,
            installments: normalizeInstallments(obj.installments),
          });
        }
        if (items.length > 0) return items;
      }
    } catch {
      // Fall through to text parsers
    }
  }

  // 2. Single notification block
  if (/R\$/i.test(trimmed) && !trimmed.includes('\n')) {
    const notif = parseBankNotificationText(trimmed, ctx);
    if (notif) return [notif];
  }

  // 3. Multi-line receipt / quick text lines
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const items: ExtractedItem[] = [];

  for (const line of lines) {
    if (items.length >= MAX_RECEIPT_ITEMS) break;
    const item =
      parseQuickTextPurchase(line, { todayYmd: ctx.todayYmd, defaultType: ctx.defaultType }) ??
      parseBankNotificationText(line, ctx);
    if (item) {
      items.push(item);
    }
  }

  if (items.length === 0) {
    const fallbackNotif = parseBankNotificationText(trimmed, ctx);
    if (fallbackNotif) items.push(fallbackNotif);
  }

  return items.slice(0, MAX_RECEIPT_ITEMS);
}

function resolveTagAndCard(
  item: {
    description: string;
    type: TransactionType;
    hasExplicitType?: boolean;
    tagId?: string | null;
    tagName?: string | null;
    cardId?: string | null;
    cardName?: string | null;
  },
  ctx: UserFinanceContext,
): {
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  resolvedType: TransactionType;
  error?: string;
} {
  let tagId: string | null = null;
  let tagName: string | null = null;

  const explicitTagId = coerceNullableUuid(item.tagId);
  if (explicitTagId !== null) {
    if (!UUID_RE.test(explicitTagId)) {
      return {
        tagId: null,
        tagName: null,
        cardId: null,
        cardName: null,
        resolvedType: item.type,
        error: `Invalid tag_id UUID: ${explicitTagId}`,
      };
    }
    const found = ctx.tags.find((t) => t.id.toLowerCase() === explicitTagId);
    if (!found) {
      return {
        tagId: null,
        tagName: null,
        cardId: null,
        cardName: null,
        resolvedType: item.type,
        error: `tag_id ${explicitTagId} not found for this account`,
      };
    }
    tagId = found.id;
    tagName = found.name;
  } else if (item.tagName && item.tagName.trim()) {
    const needle = normalizeText(item.tagName);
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

  if (!tagId) {
    const safeDesc = normalizeText(item.description);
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
  }

  let cardId: string | null = null;
  let cardName: string | null = null;
  let resolvedType: TransactionType = item.type;

  const explicitCardId = coerceNullableUuid(item.cardId);
  if (explicitCardId !== null) {
    if (!UUID_RE.test(explicitCardId)) {
      return {
        tagId: null,
        tagName: null,
        cardId: null,
        cardName: null,
        resolvedType,
        error: `Invalid card_id UUID: ${explicitCardId}`,
      };
    }
    const card = ctx.creditCards.find((c) => c.id.toLowerCase() === explicitCardId);
    if (!card) {
      return {
        tagId: null,
        tagName: null,
        cardId: null,
        cardName: null,
        resolvedType,
        error: `card_id ${explicitCardId} not found for this account`,
      };
    }
    if (item.hasExplicitType && item.type !== 'credit') {
      return {
        tagId: null,
        tagName: null,
        cardId: null,
        cardName: null,
        resolvedType,
        error: `card_id can only be used with type 'credit' (got '${item.type}')`,
      };
    }
    cardId = card.id;
    cardName = card.name;
    resolvedType = 'credit';
  } else if (item.cardName && item.cardName.trim()) {
    const needle = normalizeText(item.cardName);
    if (needle) {
      const card =
        ctx.creditCards.find((c) => normalizeText(c.name) === needle) ??
        ctx.creditCards.find(
          (c) => normalizeText(c.name).includes(needle) || needle.includes(normalizeText(c.name)),
        );
      if (card) {
        if (item.hasExplicitType && item.type !== 'credit') {
          return {
            tagId: null,
            tagName: null,
            cardId: null,
            cardName: null,
            resolvedType,
            error: `card_name can only be used with type 'credit' (got '${item.type}')`,
          };
        }
        cardId = card.id;
        cardName = card.name;
        resolvedType = 'credit';
      }
    }
  } else if (resolvedType === 'credit') {
    const safeDesc = normalizeText(item.description);
    const card = ctx.creditCards.find((c) => {
      const cName = normalizeText(c.name);
      return cName.length > 0 && safeDesc.includes(cName);
    });
    if (card) {
      cardId = card.id;
      cardName = card.name;
    }
  }

  // Enforce card_id ONLY when type === 'credit'
  if (resolvedType !== 'credit') {
    cardId = null;
    cardName = null;
  }

  return {
    tagId: coerceNullableUuid(tagId),
    tagName,
    cardId: resolvedType === 'credit' ? coerceNullableUuid(cardId) : null,
    cardName: resolvedType === 'credit' ? cardName : null,
    resolvedType,
  };
}

function parseStatementDateYmd(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // ISO YYYY-MM-DD
  const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const candidate = `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
    return isValidYmd(candidate) ? candidate : null;
  }
  // BR DD/MM/YYYY or DD-MM-YYYY
  const brMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (brMatch) {
    const candidate = `${brMatch[3]}-${brMatch[2].padStart(2, '0')}-${brMatch[1].padStart(2, '0')}`;
    return isValidYmd(candidate) ? candidate : null;
  }
  // OFX YYYYMMDD...
  const ofxMatch = trimmed.match(/^(\d{4})(\d{2})(\d{2})/);
  if (ofxMatch) {
    const candidate = `${ofxMatch[1]}-${ofxMatch[2]}-${ofxMatch[3]}`;
    return isValidYmd(candidate) ? candidate : null;
  }
  return null;
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(lines: string[]): string {
  const sample = lines.slice(0, 5).join('\n');
  const counts = [
    { d: ';', c: (sample.match(/;/g) || []).length },
    { d: ',', c: (sample.match(/,/g) || []).length },
    { d: '\t', c: (sample.match(/\t/g) || []).length },
  ].sort((a, b) => b.c - a.c);
  return counts[0].c > 0 ? counts[0].d : ',';
}

interface ParsedStatementEntry {
  dateYmd: string;
  amount: number;
  direction: 'inflow' | 'outflow';
  description: string;
  explicitType: TransactionType | null;
  categoryHint: string | null;
}

function composeOfxDescription(secondary: string, primary: string, fallback: string): string {
  const sec = cleanDescription(secondary);
  const pri = cleanDescription(primary);

  if (!sec && !pri) return cleanDescription(fallback, fallback) || fallback;
  if (!sec) return pri;
  if (!pri) return sec;

  const normSec = normalizeForMatch(sec);
  const normPri = normalizeForMatch(pri);

  if (!normSec) return pri;
  if (!normPri) return sec;
  if (normSec === normPri) return pri.length >= sec.length ? pri : sec;
  if (normPri.includes(normSec)) return pri;
  if (normSec.includes(normPri)) return sec;

  return cleanDescription(`${sec} — ${pri}`, fallback) || fallback;
}

function parseOfxStatement(content: string): ParsedStatementEntry[] {
  const entries: ParsedStatementEntry[] = [];
  const blocks = content.split(/<STMTTRN>/i).slice(1);
  for (const rawBlock of blocks) {
    if (entries.length >= MAX_STATEMENT_ITEMS) break;
    const block = rawBlock.split(/<\/STMTTRN>/i)[0] ?? rawBlock;
    const getTag = (name: string): string => {
      const m = block.match(new RegExp(`<${name}>([^<\\r\\n]+)`, 'i'));
      return m ? m[1].trim() : '';
    };
    const dateYmd = parseStatementDateYmd(getTag('DTPOSTED'));
    const signed = parseSignedAmount(getTag('TRNAMT'));
    if (!dateYmd || signed === null || signed === 0) continue;
    const memo = getTag('MEMO');
    const name = getTag('NAME');
    const desc = composeOfxDescription(name, memo, 'Transação OFX');
    entries.push({
      dateYmd,
      amount: Math.abs(signed),
      direction: signed > 0 ? 'inflow' : 'outflow',
      description: desc || 'Transação OFX',
      explicitType: null,
      categoryHint: null,
    });
  }
  return entries;
}

function parseCsvStatement(content: string): ParsedStatementEntry[] {
  const rawLines = content
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length === 0) return [];

  const delimiter = detectDelimiter(rawLines);
  let headerIdx = -1;
  let headers: string[] = [];

  for (let i = 0; i < Math.min(rawLines.length, 15); i++) {
    const cols = splitDelimitedLine(rawLines[i], delimiter).map(normalizeForMatch);
    const hasDate = cols.some((c) => ['data', 'date', 'dt', 'lancamento'].includes(c) || c.includes('data'));
    const hasAmount = cols.some(
      (c) =>
        c.includes('valor') ||
        c.includes('amount') ||
        c.includes('credito') ||
        c.includes('debito') ||
        c === 'value',
    );
    if (hasDate && hasAmount) {
      headerIdx = i;
      headers = cols;
      break;
    }
  }

  const findCol = (preds: ((h: string) => boolean)[]): number => {
    for (const pred of preds) {
      const idx = headers.findIndex(pred);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const dateCol = headerIdx >= 0
    ? findCol([
        (h) => h === 'data' || h === 'date' || h === 'dt' || h === 'lancamento',
        (h) => h.includes('data') || h.includes('date'),
      ])
    : 0;
  const descCol = headerIdx >= 0
    ? findCol([
        (h) => h === 'descricao' || h === 'description' || h === 'title' || h === 'historico',
        (h) => h.includes('descr') || h.includes('hist') || h.includes('estab') || h.includes('memo') || h.includes('lancamento'),
      ])
    : 1;
  const amountCol = headerIdx >= 0
    ? findCol([(h) => h === 'valor' || h === 'amount' || h === 'value', (h) => h.includes('valor') || h.includes('amount')])
    : 2;
  const creditCol = headerIdx >= 0 ? findCol([(h) => h === 'credito' || h === 'credit' || h === 'entrada']) : -1;
  const debitCol = headerIdx >= 0 ? findCol([(h) => h === 'debito' || h === 'debit' || h === 'saida']) : -1;
  const typeCol = headerIdx >= 0 ? findCol([(h) => h === 'tipo' || h === 'type']) : -1;
  const tagCol = headerIdx >= 0 ? findCol([(h) => h === 'tag' || h === 'categoria' || h === 'category']) : -1;

  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
  const entries: ParsedStatementEntry[] = [];

  for (let i = startRow; i < rawLines.length; i++) {
    if (entries.length >= MAX_STATEMENT_ITEMS) break;
    const cols = splitDelimitedLine(rawLines[i], delimiter);
    if (cols.length < 2) continue;

    const dateYmd = parseStatementDateYmd(cols[dateCol] ?? '');
    if (!dateYmd) continue;

    const rawDesc = cols[descCol] ?? cols.find((_, idx) => idx !== dateCol && idx !== amountCol) ?? '';
    const descNorm = normalizeForMatch(rawDesc);
    if (descNorm.includes('saldo anterior') || descNorm.includes('saldo total') || descNorm.includes('saldo do dia')) {
      continue;
    }

    let signed: number | null = null;
    if (creditCol >= 0 || debitCol >= 0) {
      const cred = creditCol >= 0 ? parseFlexibleAmount(cols[creditCol] ?? '') : null;
      const deb = debitCol >= 0 ? parseFlexibleAmount(cols[debitCol] ?? '') : null;
      if (cred && cred > 0) signed = cred;
      else if (deb && deb > 0) signed = -deb;
    }
    if (signed === null && amountCol >= 0) {
      signed = parseSignedAmount(cols[amountCol] ?? '');
    }
    if (signed === null || signed === 0) continue;

    const explicitType = typeCol >= 0 ? parseStrictType(cols[typeCol]) : null;
    const direction: 'inflow' | 'outflow' =
      explicitType === 'income' ? 'inflow' : explicitType ? 'outflow' : signed > 0 ? 'inflow' : 'outflow';

    entries.push({
      dateYmd,
      amount: Math.abs(signed),
      direction,
      description: cleanDescription(rawDesc, 'Lançamento extrato') || 'Lançamento extrato',
      explicitType,
      categoryHint: tagCol >= 0 && cols[tagCol] ? cols[tagCol].trim() : null,
    });
  }

  return entries;
}

async function loadUserFinanceContext(
  supabase: SupabaseClient,
  userId: string,
): Promise<UserFinanceContext> {
  const [tagsRes, keywordsRes, cardsRes] = await Promise.all([
    supabase
      .from('tags')
      .select('id, name, color, calc_saldos, calc_performance, calc_economizado, calc_custo_vida, calc_diario_medio')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('name', { ascending: true }),
    supabase
      .from('tag_keywords')
      .select('id, tag_id, keyword')
      .eq('user_id', userId)
      .is('deleted_at', null),
    supabase
      .from('credit_cards')
      .select('id, name, closing_day, due_day, color')
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('name', { ascending: true }),
  ]);

  if (tagsRes.error) throw new Error(`Failed to load tags: ${tagsRes.error.message}`);
  if (keywordsRes.error) throw new Error(`Failed to load tag keywords: ${keywordsRes.error.message}`);
  if (cardsRes.error) throw new Error(`Failed to load credit cards: ${cardsRes.error.message}`);

  return {
    tags: (tagsRes.data || []) as TagRow[],
    tagKeywords: (keywordsRes.data || []) as TagKeywordRow[],
    creditCards: (cardsRes.data || []) as CreditCardRow[],
  };
}

function jsonRpcSuccess(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

function hasScope(scopes: McpScope[], required: McpScope): boolean {
  return scopes.includes(required);
}

const TOOL_DEFINITIONS = [
  {
    name: 'add_transaction',
    description: 'Add a single transaction (income, expense, daily, savings, or credit) to Prumo.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number', exclusiveMinimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
        description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
        type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        tag_id: { type: ['string', 'null'] },
        tag_name: { type: ['string', 'null'] },
        card_id: { type: ['string', 'null'] },
        card_name: { type: ['string', 'null'] },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['amount', 'description'],
    },
  },
  {
    name: 'add_recurring_transaction',
    description: 'Create a recurring transaction template (daily, weekly, monthly, or yearly).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number', exclusiveMinimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
        description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
        frequency: { type: 'string', enum: ['daily', 'weekly', 'monthly', 'yearly'] },
        type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        start_date: { type: 'string', description: 'YYYY-MM-DD' },
        indefinite: { type: 'boolean', default: true },
        count: { type: ['integer', 'null'], minimum: 1, maximum: MAX_RECURRING_COUNT },
        tag_id: { type: ['string', 'null'] },
        tag_name: { type: ['string', 'null'] },
        card_id: { type: ['string', 'null'] },
        card_name: { type: ['string', 'null'] },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['amount', 'description', 'frequency'],
    },
  },
  {
    name: 'add_installment_purchase',
    description: 'Create a monthly installment purchase split cleanly into 2..48 transactions.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        amount: { type: 'number', exclusiveMinimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
        description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
        installments: { type: 'integer', minimum: MIN_INSTALLMENTS, maximum: MAX_INSTALLMENTS },
        amount_mode: { type: 'string', enum: ['total', 'per_installment'], default: 'total' },
        start_date: { type: 'string', description: 'YYYY-MM-DD' },
        type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'], default: 'credit' },
        tag_id: { type: ['string', 'null'] },
        tag_name: { type: ['string', 'null'] },
        card_id: { type: ['string', 'null'] },
        card_name: { type: ['string', 'null'] },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['amount', 'description', 'installments'],
    },
  },
  {
    name: 'add_split_transaction',
    description: 'Record the user share of a split bill with an automatic split metadata note.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        total_amount: { type: 'number', exclusiveMinimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
        description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
        mode: { type: 'string', enum: ['equal', 'custom_amount', 'custom_percent'], default: 'equal' },
        people_count: { type: 'integer', minimum: 2, maximum: MAX_SPLIT_PEOPLE, default: 2 },
        user_absorbs_remainder: { type: 'boolean', default: true },
        custom_amount: { type: 'number', exclusiveMinimum: 0 },
        custom_percent: { type: 'number', exclusiveMinimum: 0, maximum: 100 },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        tag_id: { type: ['string', 'null'] },
        tag_name: { type: ['string', 'null'] },
        card_id: { type: ['string', 'null'] },
        card_name: { type: ['string', 'null'] },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['total_amount', 'description'],
    },
  },
  {
    name: 'quick_add_text',
    description: 'Parse shorthand text like "cafe 18,50" or "tenis 300 3x cartao" and insert transactions.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 500 },
        default_type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['text'],
    },
  },
  {
    name: 'import_receipt_text',
    description: 'Parse multi-line receipt, bank/Pix notification text, or JSON items (max 25) and import.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 20000 },
        default_type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        dry_run: { type: 'boolean', default: false },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['text'],
    },
  },
  {
    name: 'batch_add_transactions',
    description: 'Atomically insert up to 50 transactions in a single call.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_BATCH_ITEMS,
          items: {
            type: 'object',
            properties: {
              amount: { type: 'number', exclusiveMinimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
              description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
              type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
              date: { type: 'string', description: 'YYYY-MM-DD' },
              tag_id: { type: ['string', 'null'] },
              tag_name: { type: ['string', 'null'] },
              card_id: { type: ['string', 'null'] },
              card_name: { type: ['string', 'null'] },
            },
            required: ['amount', 'description'],
          },
        },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['items'],
    },
  },
  {
    name: 'import_bank_statement',
    description: 'Parse CSV or OFX bank/card statement text (max 200 rows), deduplicate, auto-tag, and import.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string', minLength: 1, maxLength: MAX_STATEMENT_CHARS },
        default_outflow_type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        card_id: { type: ['string', 'null'] },
        card_name: { type: ['string', 'null'] },
        skip_duplicates: { type: 'boolean', default: true },
        dry_run: { type: 'boolean', default: false },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['content'],
    },
  },
  {
    name: 'list_tags_and_cards',
    description: 'List active user tags, tag keywords, credit cards, and budget categories.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        include_keywords: { type: 'boolean', default: true },
      },
    },
  },
  {
    name: 'list_transactions',
    description: 'Query active transactions with optional date range, type, tag, card, and search filters.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        start_date: { type: 'string', description: 'YYYY-MM-DD' },
        end_date: { type: 'string', description: 'YYYY-MM-DD' },
        type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        tag_id: { type: 'string' },
        card_id: { type: 'string' },
        search: { type: 'string', maxLength: 100 },
        limit: { type: 'integer', minimum: 1, maximum: MAX_QUERY_LIMIT, default: 50 },
        offset: { type: 'integer', minimum: 0, default: 0 },
      },
    },
  },
  {
    name: 'update_transaction',
    description: 'Update an existing active transaction by ID while preserving LWW sync timestamps.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        transaction_id: { type: 'string' },
        amount: { type: 'number', exclusiveMinimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
        description: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
        type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        tag_id: { type: ['string', 'null'] },
        tag_name: { type: ['string', 'null'] },
        card_id: { type: ['string', 'null'] },
        card_name: { type: ['string', 'null'] },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['transaction_id'],
    },
  },
  {
    name: 'undo_transactions',
    description: 'Soft-delete transactions by audit_log_id or explicit transaction_ids.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        audit_log_id: { type: 'string' },
        transaction_ids: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_QUERY_LIMIT,
          items: { type: 'string' },
        },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
    },
  },
];

const RESOURCE_DEFINITIONS = [
  {
    uri: 'prumo://tags',
    name: 'Prumo Tags & Budget Categories',
    description: 'Active tags, auto-tag keywords, and monthly budget categories.',
    mimeType: 'application/json',
  },
  {
    uri: 'prumo://credit-cards',
    name: 'Prumo Credit Cards',
    description: 'Active credit cards with closing and due days.',
    mimeType: 'application/json',
  },
  {
    uri: 'prumo://summary/current-month',
    name: 'Prumo Current Month Summary',
    description: 'Current month totals by transaction type and top spending tags.',
    mimeType: 'application/json',
  },
];

const PROMPT_DEFINITIONS = [
  {
    name: 'log-expense-from-text',
    description: 'Parse a natural-language expense, Pix receipt, or shorthand text into Prumo.',
    arguments: [
      {
        name: 'text',
        description: 'Raw expense text, Pix message, or receipt lines',
        required: true,
      },
    ],
  },
  {
    name: 'audit-and-import-statement',
    description: 'Safely preview, deduplicate, and import a CSV or OFX bank/card statement.',
    arguments: [
      {
        name: 'statement_text',
        description: 'Raw CSV or OFX statement content',
        required: true,
      },
    ],
  },
];

function toolResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
    isError,
  };
}

function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; message?: unknown };
  if (e.code === '23505') return true;
  if (typeof e.message === 'string' && /duplicate key value|unique constraint/i.test(e.message)) {
    return true;
  }
  return false;
}

function buildReplayPayload(row: {
  id: unknown;
  summary_json: unknown;
  transaction_ids: unknown;
}): Record<string, unknown> {
  const summary =
    row.summary_json && typeof row.summary_json === 'object'
      ? (row.summary_json as Record<string, unknown>)
      : {};

  return {
    ...summary,
    transaction_ids: Array.isArray(row.transaction_ids) ? row.transaction_ids : [],
    audit_log_id: row.id,
    replayed: true,
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function checkIdempotencyReplay(
  supabase: SupabaseClient,
  userId: string,
  toolName: string,
  idempotencyKey: string | null,
): Promise<{ replay?: Record<string, unknown>; conflict?: string } | null> {
  if (!idempotencyKey) return null;
  const { data } = await supabase
    .from('mcp_audit_log')
    .select('id, tool_name, summary_json, transaction_ids, status')
    .eq('user_id', userId)
    .eq('idempotency_key', idempotencyKey)
    .maybeSingle();

  if (!data || data.status === 'error' || data.status === 'processing') return null;

  if (data.tool_name && data.tool_name !== toolName) {
    return {
      conflict: `idempotency_key was already used for tool '${String(data.tool_name)}'`,
    };
  }

  return { replay: buildReplayPayload(data) };
}

async function claimIdempotencySlot(params: {
  supabase: SupabaseClient;
  auth: AuthenticatedToken;
  toolName: string;
  idempotencyKey: string | null;
  secretsToRedact: string[];
}): Promise<
  | { kind: 'claimed'; auditId: string | null }
  | { kind: 'replay'; payload: Record<string, unknown> }
  | { kind: 'error'; message: string; retryable?: boolean }
> {
  if (!params.idempotencyKey) {
    return { kind: 'claimed', auditId: null };
  }

  const insertRes = await params.supabase
    .from('mcp_audit_log')
    .insert({
      user_id: params.auth.userId,
      token_id: params.auth.id,
      tool_name: params.toolName,
      idempotency_key: params.idempotencyKey,
      summary_json: {},
      transaction_ids: [],
      status: 'processing',
      error_message: null,
    })
    .select('id')
    .single();

  if (!insertRes.error && insertRes.data?.id) {
    return { kind: 'claimed', auditId: String(insertRes.data.id) };
  }

  if (!isUniqueViolation(insertRes.error)) {
    const rawMsg = insertRes.error?.message ? String(insertRes.error.message) : 'unknown error';
    console.error(
      '[prumo-mcp] claimIdempotencySlot error:',
      sanitizeForLogs(rawMsg, params.secretsToRedact),
    );
    return { kind: 'error', message: 'Failed to reserve idempotency slot' };
  }

  // Handle 23505 unique constraint race gracefully: replay completed row, CAS-reclaim error row, or briefly wait for processing winner.
  const backoffMs = [0, 80, 160, 320];
  for (let attempt = 0; attempt < backoffMs.length; attempt++) {
    if (backoffMs[attempt] > 0) await sleepMs(backoffMs[attempt]);

    const { data: existing } = await params.supabase
      .from('mcp_audit_log')
      .select('id, tool_name, summary_json, transaction_ids, status')
      .eq('user_id', params.auth.userId)
      .eq('idempotency_key', params.idempotencyKey)
      .maybeSingle();

    if (!existing) {
      // Row was removed concurrently; retry insert once.
      const retryInsert = await params.supabase
        .from('mcp_audit_log')
        .insert({
          user_id: params.auth.userId,
          token_id: params.auth.id,
          tool_name: params.toolName,
          idempotency_key: params.idempotencyKey,
          summary_json: {},
          transaction_ids: [],
          status: 'processing',
          error_message: null,
        })
        .select('id')
        .single();
      if (!retryInsert.error && retryInsert.data?.id) {
        return { kind: 'claimed', auditId: String(retryInsert.data.id) };
      }
      if (!isUniqueViolation(retryInsert.error)) {
        return { kind: 'error', message: 'Failed to reserve idempotency slot' };
      }
      continue;
    }

    if (existing.tool_name && existing.tool_name !== params.toolName && existing.status !== 'error') {
      return {
        kind: 'error',
        message: `idempotency_key was already used for tool '${String(existing.tool_name)}'`,
      };
    }

    if (existing.status === 'ok' || existing.status === 'replayed' || existing.status === 'undone') {
      return { kind: 'replay', payload: buildReplayPayload(existing) };
    }

    if (existing.status === 'error') {
      const { data: reclaimed } = await params.supabase
        .from('mcp_audit_log')
        .update({
          token_id: params.auth.id,
          tool_name: params.toolName,
          summary_json: {},
          transaction_ids: [],
          status: 'processing',
          error_message: null,
        })
        .eq('id', existing.id)
        .eq('user_id', params.auth.userId)
        .eq('status', 'error')
        .select('id')
        .maybeSingle();

      if (reclaimed?.id) {
        return { kind: 'claimed', auditId: String(reclaimed.id) };
      }
      // Another concurrent retry reclaimed it; continue loop to observe outcome.
    }
  }

  return {
    kind: 'error',
    message: 'A request with this idempotency_key is already in progress. Please retry shortly.',
    retryable: true,
  };
}

async function releaseIdempotencySlot(params: {
  supabase: SupabaseClient;
  auth: AuthenticatedToken;
  claimedAuditId: string | null;
  errorMessage: string;
  secretsToRedact: string[];
}): Promise<void> {
  if (!params.claimedAuditId) return;
  try {
    await params.supabase
      .from('mcp_audit_log')
      .update({
        status: 'error',
        error_message: sanitizeForLogs(params.errorMessage, params.secretsToRedact).slice(0, 500),
      })
      .eq('id', params.claimedAuditId)
      .eq('user_id', params.auth.userId)
      .eq('status', 'processing');
  } catch {
    // Best-effort cleanup
  }
}

async function recordAuditLog(params: {
  supabase: SupabaseClient;
  auth: AuthenticatedToken;
  toolName: string;
  idempotencyKey: string | null;
  summary: Record<string, unknown>;
  transactionIds: string[];
  status?: 'ok' | 'undone' | 'error';
  errorMessage?: string | null;
  claimedAuditId?: string | null;
  secretsToRedact?: string[];
}): Promise<string | null> {
  const safeErrorMessage = params.errorMessage
    ? sanitizeForLogs(params.errorMessage, params.secretsToRedact ?? []).slice(0, 500)
    : null;

  if (params.claimedAuditId) {
    const { data: finalized, error } = await params.supabase
      .from('mcp_audit_log')
      .update({
        token_id: params.auth.id,
        tool_name: params.toolName,
        summary_json: params.summary,
        transaction_ids: params.transactionIds,
        status: params.status ?? 'ok',
        error_message: safeErrorMessage,
      })
      .eq('id', params.claimedAuditId)
      .eq('user_id', params.auth.userId)
      .select('id')
      .maybeSingle();

    if (!error && finalized?.id) {
      return String(finalized.id);
    }
    if (error) {
      console.error(
        '[prumo-mcp] finalize audit log error:',
        sanitizeForLogs(String(error.message ?? error), params.secretsToRedact ?? []),
      );
    }
    return params.claimedAuditId;
  }

  const row = {
    user_id: params.auth.userId,
    token_id: params.auth.id,
    tool_name: params.toolName,
    idempotency_key: params.idempotencyKey,
    summary_json: params.summary,
    transaction_ids: params.transactionIds,
    status: params.status ?? 'ok',
    error_message: safeErrorMessage,
  };

  if (params.idempotencyKey) {
    const { data: existing } = await params.supabase
      .from('mcp_audit_log')
      .select('id, status')
      .eq('user_id', params.auth.userId)
      .eq('idempotency_key', params.idempotencyKey)
      .maybeSingle();

    if (existing?.id && existing.status === 'error') {
      const { data: updated } = await params.supabase
        .from('mcp_audit_log')
        .update({
          token_id: params.auth.id,
          tool_name: params.toolName,
          summary_json: params.summary,
          transaction_ids: params.transactionIds,
          status: params.status ?? 'ok',
          error_message: safeErrorMessage,
        })
        .eq('id', existing.id)
        .eq('user_id', params.auth.userId)
        .eq('status', 'error')
        .select('id')
        .maybeSingle();
      if (updated?.id) return String(updated.id);
    }
  }

  const { data: inserted, error: insertErr } = await params.supabase
    .from('mcp_audit_log')
    .insert(row)
    .select('id')
    .maybeSingle();

  if (insertErr && isUniqueViolation(insertErr) && params.idempotencyKey) {
    const { data: raced } = await params.supabase
      .from('mcp_audit_log')
      .select('id')
      .eq('user_id', params.auth.userId)
      .eq('idempotency_key', params.idempotencyKey)
      .maybeSingle();
    return (raced?.id as string | undefined) ?? null;
  }

  return (inserted?.id as string | undefined) ?? null;
}

async function handleToolCall(
  supabase: SupabaseClient,
  auth: AuthenticatedToken,
  toolName: string,
  args: Record<string, unknown>,
  secretsToRedact: string[],
): Promise<unknown> {
  const isReadTool = READ_TOOLS.has(toolName);
  const isWriteTool = WRITE_TOOLS.has(toolName);
  if (!isReadTool && !isWriteTool) {
    throw { code: -32601, message: `Unknown tool: ${toolName}` };
  }

  if (isReadTool && !hasScope(auth.scopes, 'transactions:read')) {
    throw { code: -32001, message: 'Missing required scope: transactions:read' };
  }
  if (isWriteTool && !hasScope(auth.scopes, 'transactions:write')) {
    throw { code: -32001, message: 'Missing required scope: transactions:write' };
  }

  let idempotencyKey: string | null = null;
  if (isWriteTool && args.idempotency_key !== undefined && args.idempotency_key !== null) {
    if (typeof args.idempotency_key !== 'string') {
      return toolResult({ error: 'idempotency_key must be a string' }, true);
    }
    const trimmedKey = args.idempotency_key.trim();
    if (trimmedKey.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
      return toolResult(
        { error: `idempotency_key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters` },
        true,
      );
    }
    idempotencyKey = trimmedKey || null;
  }

  const isDryRun =
    (toolName === 'import_receipt_text' || toolName === 'import_bank_statement') &&
    args.dry_run === true;

  if (isWriteTool && idempotencyKey && !isDryRun) {
    const check = await checkIdempotencyReplay(supabase, auth.userId, toolName, idempotencyKey);
    if (check?.conflict) {
      return toolResult({ error: check.conflict }, true);
    }
    if (check?.replay) {
      return toolResult(check.replay);
    }
  }

  const todayYmd = getTodayYmd(auth.timezone);
  const nowIso = new Date().toISOString();

  // ── Read Tools ──────────────────────────────────────────────────────────
  if (toolName === 'list_tags_and_cards') {
    const includeKeywords = args.include_keywords !== false;
    const [ctx, budgetsRes] = await Promise.all([
      loadUserFinanceContext(supabase, auth.userId),
      supabase
        .from('budget_categories')
        .select('id, name, monthly_amount')
        .eq('user_id', auth.userId)
        .is('deleted_at', null)
        .order('name', { ascending: true }),
    ]);
    if (budgetsRes.error) {
      throw new Error(`Failed to load budget categories: ${budgetsRes.error.message}`);
    }
    return toolResult({
      tags: ctx.tags,
      credit_cards: ctx.creditCards,
      budget_categories: (budgetsRes.data || []) as BudgetCategoryRow[],
      ...(includeKeywords ? { tag_keywords: ctx.tagKeywords } : {}),
    });
  }

  if (toolName === 'list_transactions') {
    const startDate = parseYmdStrict(args.start_date);
    if (args.start_date !== undefined && args.start_date !== null && args.start_date !== '' && !startDate) {
      return toolResult({ error: 'Invalid start_date (expected YYYY-MM-DD)' }, true);
    }
    const endDate = parseYmdStrict(args.end_date);
    if (args.end_date !== undefined && args.end_date !== null && args.end_date !== '' && !endDate) {
      return toolResult({ error: 'Invalid end_date (expected YYYY-MM-DD)' }, true);
    }
    if (startDate && endDate && startDate > endDate) {
      return toolResult({ error: 'start_date cannot be after end_date' }, true);
    }

    let typeFilter: TransactionType | null = null;
    if (args.type !== undefined && args.type !== null && args.type !== '') {
      typeFilter = parseStrictType(args.type);
      if (!typeFilter) return toolResult({ error: 'Invalid transaction type filter' }, true);
    }

    const tagArg = validateOptionalStringArg(args.tag_id, 'tag_id');
    if (tagArg.error) return toolResult({ error: tagArg.error }, true);
    const tagFilter = coerceNullableUuid(tagArg.value);
    if (tagFilter && !UUID_RE.test(tagFilter)) {
      return toolResult({ error: 'Invalid tag_id UUID' }, true);
    }
    const cardArg = validateOptionalStringArg(args.card_id, 'card_id');
    if (cardArg.error) return toolResult({ error: cardArg.error }, true);
    const cardFilter = coerceNullableUuid(cardArg.value);
    if (cardFilter && !UUID_RE.test(cardFilter)) {
      return toolResult({ error: 'Invalid card_id UUID' }, true);
    }

    let limit = 50;
    if (args.limit !== undefined && args.limit !== null) {
      const parsedLimit = parseStrictInteger(args.limit);
      if (parsedLimit === null || parsedLimit < 1 || parsedLimit > MAX_QUERY_LIMIT) {
        return toolResult({ error: `limit must be an integer between 1 and ${MAX_QUERY_LIMIT}` }, true);
      }
      limit = parsedLimit;
    }

    let offset = 0;
    if (args.offset !== undefined && args.offset !== null) {
      const parsedOffset = parseStrictInteger(args.offset);
      if (parsedOffset === null || parsedOffset < 0 || parsedOffset > MAX_QUERY_OFFSET) {
        return toolResult({ error: `offset must be an integer between 0 and ${MAX_QUERY_OFFSET}` }, true);
      }
      offset = parsedOffset;
    }

    const search = typeof args.search === 'string' ? args.search.trim().slice(0, 100) : '';

    let query = supabase
      .from('transactions')
      .select(
        'id, amount, type, date, description, tag_id, card_id, is_recurring, recurring_frequency, recurring_indefinite, recurring_count, installment_group_id, installment_index, installment_total, updated_at',
        { count: 'exact' },
      )
      .eq('user_id', auth.userId)
      .is('deleted_at', null);

    if (startDate) query = query.gte('date', `${startDate}T00:00:00.000Z`);
    if (endDate) query = query.lte('date', `${endDate}T23:59:59.999Z`);
    if (typeFilter) query = query.eq('type', typeFilter);
    if (tagFilter) query = query.eq('tag_id', tagFilter);
    if (cardFilter) query = query.eq('card_id', cardFilter);
    if (search) query = query.ilike('description', `%${escapeIlikePattern(search)}%`);

    const [{ data, count, error }, ctx] = await Promise.all([
      query
        .order('date', { ascending: false })
        .order('updated_at', { ascending: false })
        .range(offset, offset + limit - 1),
      loadUserFinanceContext(supabase, auth.userId),
    ]);

    if (error) {
      console.error('[prumo-mcp] list_transactions failed:', sanitizeForLogs(error.message, secretsToRedact));
      return toolResult({ error: 'Failed to query transactions' }, true);
    }

    const tagMap = new Map(ctx.tags.map((t) => [t.id, t.name]));
    const cardMap = new Map(ctx.creditCards.map((c) => [c.id, c.name]));
    const rows = (data || []).map((row: Record<string, unknown>) => ({
      ...row,
      amount: Number(row.amount),
      date_ymd: typeof row.date === 'string' ? row.date.slice(0, 10) : '',
      tag_name: row.tag_id ? (tagMap.get(row.tag_id as string) ?? null) : null,
      card_name: row.card_id ? (cardMap.get(row.card_id as string) ?? null) : null,
    }));

    return toolResult({
      transactions: rows,
      total_count: count ?? rows.length,
      limit,
      offset,
    });
  }

  // ── Write Tools ─────────────────────────────────────────────────────────
  const ctx = await loadUserFinanceContext(supabase, auth.userId);
  let claimedAuditId: string | null = null;
  let mutationCommitted = false;

  const parseRefArgs = (src: Record<string, unknown>, prefix = '') => {
    const label = (name: string) => (prefix ? `${prefix}.${name}` : name);
    const tagId = validateOptionalStringArg(src.tag_id, label('tag_id'));
    if (tagId.error) return { error: tagId.error };
    const tagName = validateOptionalStringArg(src.tag_name, label('tag_name'));
    if (tagName.error) return { error: tagName.error };
    const cardId = validateOptionalStringArg(src.card_id, label('card_id'));
    if (cardId.error) return { error: cardId.error };
    const cardName = validateOptionalStringArg(src.card_name, label('card_name'));
    if (cardName.error) return { error: cardName.error };
    return {
      tagId: tagId.value,
      tagName: tagName.value,
      cardId: cardId.value,
      cardName: cardName.value,
    };
  };

  const acquireIdempotency = async (): Promise<unknown | null> => {
    if (!idempotencyKey || isDryRun) return null;
    const claim = await claimIdempotencySlot({
      supabase,
      auth,
      toolName,
      idempotencyKey,
      secretsToRedact,
    });
    if (claim.kind === 'replay') {
      return toolResult(claim.payload);
    }
    if (claim.kind === 'error') {
      return toolResult({ error: claim.message, ...(claim.retryable ? { retryable: true } : {}) }, true);
    }
    claimedAuditId = claim.auditId;
    return null;
  };

  const failAfterClaim = async (errorMessage: string) => {
    await releaseIdempotencySlot({
      supabase,
      auth,
      claimedAuditId,
      errorMessage,
      secretsToRedact,
    });
    claimedAuditId = null;
    return toolResult({ error: errorMessage }, true);
  };

  const finalizeAudit = async (
    summary: Record<string, unknown>,
    transactionIds: string[],
    status: 'ok' | 'undone' = 'ok',
  ): Promise<string | null> => {
    const auditId = await recordAuditLog({
      supabase,
      auth,
      toolName,
      idempotencyKey,
      summary,
      transactionIds,
      status,
      claimedAuditId,
      secretsToRedact,
    });
    claimedAuditId = null;
    return auditId;
  };

  try {
    if (toolName === 'add_transaction') {
      const amount = parseFlexibleAmount(args.amount);
      if (amount === null) return toolResult({ error: 'Invalid amount (must be > 0)' }, true);
      const description = cleanDescription(args.description);
      if (!description) return toolResult({ error: 'description is required' }, true);

      const hasExplicitType = args.type !== undefined && args.type !== null && args.type !== '';
      const reqType = hasExplicitType ? parseStrictType(args.type) : auth.defaultType;
      if (!reqType) return toolResult({ error: 'Invalid transaction type' }, true);

      const dateYmd = parseYmdStrict(args.date, todayYmd);
      if (!dateYmd) return toolResult({ error: 'Invalid date (expected YYYY-MM-DD)' }, true);

      const refs = parseRefArgs(args);
      if ('error' in refs) return toolResult({ error: refs.error }, true);

      const resolved = resolveTagAndCard(
        {
          description,
          type: reqType,
          hasExplicitType,
          tagId: refs.tagId,
          tagName: refs.tagName,
          cardId: refs.cardId,
          cardName: refs.cardName,
        },
        ctx,
      );
      if (resolved.error) return toolResult({ error: resolved.error }, true);

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const txId = crypto.randomUUID();
      const row = {
        id: txId,
        user_id: auth.userId,
        amount,
        type: resolved.resolvedType,
        date: `${dateYmd}T12:00:00.000Z`,
        description,
        tag_id: coerceNullableUuid(resolved.tagId),
        card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: nowIso,
        deleted_at: null,
      };

      const { error } = await supabase.from('transactions').insert(row);
      if (error) {
        console.error('[prumo-mcp] add_transaction error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to insert transaction');
      }
      mutationCommitted = true;

      const summary = {
        created_count: 1,
        transaction: {
          id: txId,
          amount,
          description,
          type: resolved.resolvedType,
          date: dateYmd,
          tag_id: row.tag_id,
          tag_name: resolved.tagName,
          card_id: row.card_id,
          card_name: resolved.cardName,
        },
      };
      const auditId = await finalizeAudit(summary, [txId]);
      return toolResult({ ...summary, transaction_ids: [txId], audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'add_recurring_transaction') {
      const amount = parseFlexibleAmount(args.amount);
      if (amount === null) return toolResult({ error: 'Invalid amount (must be > 0)' }, true);
      const description = cleanDescription(args.description);
      if (!description) return toolResult({ error: 'description is required' }, true);

      const freq = typeof args.frequency === 'string' ? args.frequency.trim().toLowerCase() : '';
      if (!VALID_FREQUENCIES.has(freq as RecurringFrequency)) {
        return toolResult({ error: 'Invalid frequency (daily, weekly, monthly, yearly)' }, true);
      }

      const hasExplicitType = args.type !== undefined && args.type !== null && args.type !== '';
      const reqType = hasExplicitType ? parseStrictType(args.type) : auth.defaultType;
      if (!reqType) return toolResult({ error: 'Invalid transaction type' }, true);

      const startYmd = parseYmdStrict(args.start_date ?? args.date, todayYmd);
      if (!startYmd) return toolResult({ error: 'Invalid start_date (expected YYYY-MM-DD)' }, true);

      const hasCount = args.count !== undefined && args.count !== null;
      const indefinite = typeof args.indefinite === 'boolean' ? args.indefinite : !hasCount;
      let recurringCount: number | null = null;
      if (!indefinite) {
        const parsedCount = parseStrictInteger(args.count);
        if (parsedCount === null || parsedCount < 1 || parsedCount > MAX_RECURRING_COUNT) {
          return toolResult(
            { error: `count must be an integer between 1 and ${MAX_RECURRING_COUNT} when indefinite is false` },
            true,
          );
        }
        recurringCount = parsedCount;
      }

      const refs = parseRefArgs(args);
      if ('error' in refs) return toolResult({ error: refs.error }, true);

      const resolved = resolveTagAndCard(
        {
          description,
          type: reqType,
          hasExplicitType,
          tagId: refs.tagId,
          tagName: refs.tagName,
          cardId: refs.cardId,
          cardName: refs.cardName,
        },
        ctx,
      );
      if (resolved.error) return toolResult({ error: resolved.error }, true);

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const txId = crypto.randomUUID();
      const row = {
        id: txId,
        user_id: auth.userId,
        amount,
        type: resolved.resolvedType,
        date: `${startYmd}T12:00:00.000Z`,
        description,
        tag_id: coerceNullableUuid(resolved.tagId),
        card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
        is_recurring: true,
        recurring_frequency: freq as RecurringFrequency,
        recurring_indefinite: indefinite,
        recurring_count: recurringCount,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: nowIso,
        deleted_at: null,
      };

      const { error } = await supabase.from('transactions').insert(row);
      if (error) {
        console.error('[prumo-mcp] add_recurring_transaction error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to insert recurring transaction');
      }
      mutationCommitted = true;

      const summary = {
        created_count: 1,
        transaction: {
          id: txId,
          amount,
          description,
          type: resolved.resolvedType,
          start_date: startYmd,
          frequency: freq,
          indefinite,
          count: recurringCount,
          tag_id: row.tag_id,
          tag_name: resolved.tagName,
          card_id: row.card_id,
          card_name: resolved.cardName,
        },
      };
      const auditId = await finalizeAudit(summary, [txId]);
      return toolResult({ ...summary, transaction_ids: [txId], audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'add_installment_purchase') {
      const amount = parseFlexibleAmount(args.amount);
      if (amount === null) return toolResult({ error: 'Invalid amount (must be > 0)' }, true);
      const description = cleanDescription(args.description);
      if (!description) return toolResult({ error: 'description is required' }, true);

      const rawInstallments = parseStrictInteger(args.installments);
      if (rawInstallments === null || rawInstallments < MIN_INSTALLMENTS || rawInstallments > MAX_INSTALLMENTS) {
        return toolResult(
          { error: `installments must be an integer between ${MIN_INSTALLMENTS} and ${MAX_INSTALLMENTS}` },
          true,
        );
      }

      let amountMode: InstallmentAmountMode = 'total';
      if (args.amount_mode !== undefined && args.amount_mode !== null) {
        if (args.amount_mode !== 'total' && args.amount_mode !== 'per_installment') {
          return toolResult({ error: "amount_mode must be 'total' or 'per_installment'" }, true);
        }
        amountMode = args.amount_mode;
      }

      if (amountMode === 'total' && Math.round(amount * 100) < rawInstallments) {
        return toolResult(
          { error: `amount is too small to split into ${rawInstallments} installments of at least 0.01` },
          true,
        );
      }

      const startYmd = parseYmdStrict(args.start_date ?? args.date, todayYmd);
      if (!startYmd) return toolResult({ error: 'Invalid start_date (expected YYYY-MM-DD)' }, true);

      const hasExplicitType = args.type !== undefined && args.type !== null && args.type !== '';
      const reqType = hasExplicitType ? parseStrictType(args.type) : 'credit';
      if (!reqType) return toolResult({ error: 'Invalid transaction type' }, true);

      const refs = parseRefArgs(args);
      if ('error' in refs) return toolResult({ error: refs.error }, true);

      const resolved = resolveTagAndCard(
        {
          description,
          type: reqType,
          hasExplicitType,
          tagId: refs.tagId,
          tagName: refs.tagName,
          cardId: refs.cardId,
          cardName: refs.cardName,
        },
        ctx,
      );
      if (resolved.error) return toolResult({ error: resolved.error }, true);

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const groupId = crypto.randomUUID();
      const parts = buildInstallments({
        totalAmount: amount,
        installments: rawInstallments,
        amountMode,
        startDateYmd: startYmd,
        description,
        groupId,
      });

      const createdIds: string[] = [];
      const rows = parts.map((p) => {
        const id = crypto.randomUUID();
        createdIds.push(id);
        return {
          id,
          user_id: auth.userId,
          amount: p.amount,
          type: resolved.resolvedType,
          date: `${p.dateYmd}T12:00:00.000Z`,
          description: p.description,
          tag_id: coerceNullableUuid(resolved.tagId),
          card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
          is_recurring: false,
          recurring_frequency: null,
          recurring_indefinite: true,
          recurring_count: null,
          installment_group_id: p.installmentGroupId,
          installment_index: p.installmentIndex,
          installment_total: p.installmentTotal,
          updated_at: nowIso,
          deleted_at: null,
        };
      });

      const { error } = await supabase.from('transactions').insert(rows);
      if (error) {
        console.error('[prumo-mcp] add_installment_purchase error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to insert installment transactions');
      }
      mutationCommitted = true;

      const totalAmount = Math.round(parts.reduce((acc, p) => acc + p.amount * 100, 0)) / 100;
      const summary = {
        created_count: rows.length,
        installment_group_id: groupId,
        installments: rawInstallments,
        total_amount: totalAmount,
        type: resolved.resolvedType,
        tag_id: coerceNullableUuid(resolved.tagId),
        tag_name: resolved.tagName,
        card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
        card_name: resolved.cardName,
        first_date: parts[0]?.dateYmd,
        last_date: parts[parts.length - 1]?.dateYmd,
      };
      const auditId = await finalizeAudit(summary, createdIds);
      return toolResult({ ...summary, transaction_ids: createdIds, audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'add_split_transaction') {
      const totalAmount = parseFlexibleAmount(args.total_amount ?? args.amount);
      if (totalAmount === null) return toolResult({ error: 'Invalid total_amount (must be > 0)' }, true);
      const baseDesc = cleanDescription(args.description);
      if (!baseDesc) return toolResult({ error: 'description is required' }, true);

      let mode: SplitMode = 'equal';
      if (args.mode !== undefined && args.mode !== null) {
        if (args.mode !== 'equal' && args.mode !== 'custom_amount' && args.mode !== 'custom_percent') {
          return toolResult({ error: "mode must be 'equal', 'custom_amount', or 'custom_percent'" }, true);
        }
        mode = args.mode;
      }

      const totalCents = Math.round(totalAmount * 100);
      let userShareCents = 0;
      let note = '';

      if (mode === 'equal') {
        const peopleRaw = args.people_count === undefined || args.people_count === null ? 2 : args.people_count;
        const people = parseStrictInteger(peopleRaw);
        if (people === null || people < 2 || people > MAX_SPLIT_PEOPLE) {
          return toolResult({ error: `people_count must be an integer between 2 and ${MAX_SPLIT_PEOPLE}` }, true);
        }
        const userAbsorbsRemainder = args.user_absorbs_remainder !== false;
        const baseCents = Math.floor(totalCents / people);
        const remainder = totalCents - baseCents * people;
        userShareCents = userAbsorbsRemainder ? baseCents + remainder : baseCents;
        if (userShareCents <= 0) {
          return toolResult({ error: 'Split share must be at least 0.01' }, true);
        }
        note = `[div. 1/${people} de ${formatBrl(totalAmount)}]`;
      } else if (mode === 'custom_amount') {
        const customAmount = parseFlexibleAmount(args.custom_amount);
        if (customAmount === null || Math.round(customAmount * 100) > totalCents) {
          return toolResult({ error: 'custom_amount must be > 0 and <= total_amount' }, true);
        }
        userShareCents = Math.round(customAmount * 100);
        note = `[div. ${formatBrl(totalAmount)}]`;
      } else {
        if (typeof args.custom_percent !== 'number' && typeof args.custom_percent !== 'string') {
          return toolResult({ error: 'custom_percent must be a number between 0 and 100' }, true);
        }
        const pctRaw = typeof args.custom_percent === 'string' ? args.custom_percent.trim() : args.custom_percent;
        const pct = typeof pctRaw === 'number' ? pctRaw : pctRaw ? Number(pctRaw) : Number.NaN;
        if (!Number.isFinite(pct) || pct <= 0 || pct > 100) {
          return toolResult({ error: 'custom_percent must be > 0 and <= 100' }, true);
        }
        userShareCents = Math.min(totalCents, Math.max(1, Math.round((totalCents * pct) / 100)));
        note = `[div. ${Number(pct.toFixed(2)).toString().replace('.', ',')}% de ${formatBrl(totalAmount)}]`;
      }

      const userShare = userShareCents / 100;
      const maxBase = Math.max(1, MAX_DESCRIPTION_LENGTH - note.length - 1);
      const fullDescription = `${baseDesc.slice(0, maxBase).trim()} ${note}`.trim();

      const hasExplicitType = args.type !== undefined && args.type !== null && args.type !== '';
      const reqType = hasExplicitType ? parseStrictType(args.type) : auth.defaultType;
      if (!reqType) return toolResult({ error: 'Invalid transaction type' }, true);

      const dateYmd = parseYmdStrict(args.date, todayYmd);
      if (!dateYmd) return toolResult({ error: 'Invalid date (expected YYYY-MM-DD)' }, true);

      const refs = parseRefArgs(args);
      if ('error' in refs) return toolResult({ error: refs.error }, true);

      const resolved = resolveTagAndCard(
        {
          description: baseDesc,
          type: reqType,
          hasExplicitType,
          tagId: refs.tagId,
          tagName: refs.tagName,
          cardId: refs.cardId,
          cardName: refs.cardName,
        },
        ctx,
      );
      if (resolved.error) return toolResult({ error: resolved.error }, true);

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const txId = crypto.randomUUID();
      const row = {
        id: txId,
        user_id: auth.userId,
        amount: userShare,
        type: resolved.resolvedType,
        date: `${dateYmd}T12:00:00.000Z`,
        description: fullDescription,
        tag_id: coerceNullableUuid(resolved.tagId),
        card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: nowIso,
        deleted_at: null,
      };

      const { error } = await supabase.from('transactions').insert(row);
      if (error) {
        console.error('[prumo-mcp] add_split_transaction error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to insert split transaction');
      }
      mutationCommitted = true;

      const summary = {
        created_count: 1,
        mode,
        total_amount: totalAmount,
        user_share: userShare,
        others_total: (totalCents - userShareCents) / 100,
        description: fullDescription,
        type: resolved.resolvedType,
        date: dateYmd,
        tag_id: row.tag_id,
        tag_name: resolved.tagName,
        card_id: row.card_id,
        card_name: resolved.cardName,
      };
      const auditId = await finalizeAudit(summary, [txId]);
      return toolResult({ ...summary, transaction_ids: [txId], audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'quick_add_text') {
      const rawText = typeof args.text === 'string' ? args.text.trim() : '';
      if (!rawText || rawText.length > 500) {
        return toolResult({ error: 'text is required (1..500 chars)' }, true);
      }
      const defaultType =
        args.default_type !== undefined && args.default_type !== null && args.default_type !== ''
          ? parseStrictType(args.default_type)
          : auth.defaultType;
      if (!defaultType) return toolResult({ error: 'Invalid default_type' }, true);

      const parsed = parseQuickTextPurchase(rawText, { todayYmd, defaultType });
      if (!parsed) {
        return toolResult({ error: 'Could not parse amount and description from text' }, true);
      }

      if (parsed.installments && parsed.installments >= MIN_INSTALLMENTS && Math.round(parsed.amount * 100) < parsed.installments) {
        return toolResult(
          { error: `amount is too small to split into ${parsed.installments} installments of at least 0.01` },
          true,
        );
      }

      const resolved = resolveTagAndCard(
        {
          description: parsed.description,
          type: parsed.type,
          tagName: parsed.suggestedTagName,
          cardName: parsed.suggestedCardName,
        },
        ctx,
      );

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const createdIds: string[] = [];
      const rows: Record<string, unknown>[] = [];

      if (parsed.installments && parsed.installments >= MIN_INSTALLMENTS) {
        const groupId = crypto.randomUUID();
        const parts = buildInstallments({
          totalAmount: parsed.amount,
          installments: parsed.installments,
          amountMode: 'total',
          startDateYmd: parsed.dateYmd,
          description: parsed.description,
          groupId,
        });
        for (const p of parts) {
          const id = crypto.randomUUID();
          createdIds.push(id);
          rows.push({
            id,
            user_id: auth.userId,
            amount: p.amount,
            type: resolved.resolvedType,
            date: `${p.dateYmd}T12:00:00.000Z`,
            description: p.description,
            tag_id: coerceNullableUuid(resolved.tagId),
            card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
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
        const id = crypto.randomUUID();
        createdIds.push(id);
        rows.push({
          id,
          user_id: auth.userId,
          amount: parsed.amount,
          type: resolved.resolvedType,
          date: `${parsed.dateYmd}T12:00:00.000Z`,
          description: parsed.description,
          tag_id: coerceNullableUuid(resolved.tagId),
          card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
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

      const { error } = await supabase.from('transactions').insert(rows);
      if (error) {
        console.error('[prumo-mcp] quick_add_text error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to insert quick transaction');
      }
      mutationCommitted = true;

      const summary = {
        created_count: rows.length,
        parsed: {
          amount: parsed.amount,
          description: parsed.description,
          date: parsed.dateYmd,
          type: resolved.resolvedType,
          installments: parsed.installments,
          tag_id: coerceNullableUuid(resolved.tagId),
          tag_name: resolved.tagName,
          card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
          card_name: resolved.cardName,
        },
      };
      const auditId = await finalizeAudit(summary, createdIds);
      return toolResult({ ...summary, transaction_ids: createdIds, audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'import_receipt_text') {
      const rawText = typeof args.text === 'string' ? args.text.trim() : '';
      if (!rawText || rawText.length > 20_000) {
        return toolResult({ error: 'text is required (1..20000 chars)' }, true);
      }
      const defaultType =
        args.default_type !== undefined && args.default_type !== null && args.default_type !== ''
          ? parseStrictType(args.default_type)
          : auth.defaultType;
      if (!defaultType) return toolResult({ error: 'Invalid default_type' }, true);

      const extracted = parseReceiptItemsFromText(rawText, {
        todayYmd,
        defaultType,
        creditCards: ctx.creditCards,
      });

      if (extracted.length === 0) {
        return toolResult({ error: 'No recognizable purchases found in receipt text' }, true);
      }

      const createdIds: string[] = [];
      const rows: Record<string, unknown>[] = [];
      const preview: Record<string, unknown>[] = [];

      for (const item of extracted) {
        const resolved = resolveTagAndCard(
          {
            description: item.description,
            type: item.type,
            tagName: item.suggestedTagName,
            cardName: item.suggestedCardName,
          },
          ctx,
        );
        preview.push({
          amount: item.amount,
          description: item.description,
          date: item.dateYmd,
          type: resolved.resolvedType,
          tag_id: coerceNullableUuid(resolved.tagId),
          tag_name: resolved.tagName,
          card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
          card_name: resolved.cardName,
          installments: item.installments,
        });

        if (item.installments && item.installments >= MIN_INSTALLMENTS) {
          if (Math.round(item.amount * 100) < item.installments) {
            return toolResult(
              { error: `Receipt item "${item.description}" is too small to split into ${item.installments} installments` },
              true,
            );
          }
          const groupId = crypto.randomUUID();
          const parts = buildInstallments({
            totalAmount: item.amount,
            installments: item.installments,
            amountMode: 'total',
            startDateYmd: item.dateYmd,
            description: item.description,
            groupId,
          });
          for (const p of parts) {
            const id = crypto.randomUUID();
            createdIds.push(id);
            rows.push({
              id,
              user_id: auth.userId,
              amount: p.amount,
              type: resolved.resolvedType,
              date: `${p.dateYmd}T12:00:00.000Z`,
              description: p.description,
              tag_id: coerceNullableUuid(resolved.tagId),
              card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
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
          const id = crypto.randomUUID();
          createdIds.push(id);
          rows.push({
            id,
            user_id: auth.userId,
            amount: item.amount,
            type: resolved.resolvedType,
            date: `${item.dateYmd}T12:00:00.000Z`,
            description: item.description,
            tag_id: coerceNullableUuid(resolved.tagId),
            card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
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

      if (rows.length > MAX_RECEIPT_ROWS) {
        return toolResult(
          { error: `Receipt expansion exceeds maximum of ${MAX_RECEIPT_ROWS} generated rows` },
          true,
        );
      }

      if (isDryRun) {
        return toolResult({
          dry_run: true,
          parsed_count: preview.length,
          planned_rows: rows.length,
          items: preview,
        });
      }

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const { error } = await supabase.from('transactions').insert(rows);
      if (error) {
        console.error('[prumo-mcp] import_receipt_text error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to import receipt transactions');
      }
      mutationCommitted = true;

      const summary = {
        dry_run: false,
        created_count: rows.length,
        parsed_count: preview.length,
        items: preview,
      };
      const auditId = await finalizeAudit(summary, createdIds);
      return toolResult({ ...summary, transaction_ids: createdIds, audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'batch_add_transactions') {
      if (!Array.isArray(args.items) || args.items.length === 0 || args.items.length > MAX_BATCH_ITEMS) {
        return toolResult({ error: `items must be an array of 1..${MAX_BATCH_ITEMS} entries` }, true);
      }

      const rows: Record<string, unknown>[] = [];
      const createdIds: string[] = [];

      for (let idx = 0; idx < args.items.length; idx++) {
        const entry = args.items[idx];
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return toolResult({ error: `items[${idx}] must be an object` }, true);
        }
        const obj = entry as Record<string, unknown>;
        const amount = parseFlexibleAmount(obj.amount);
        if (amount === null) return toolResult({ error: `items[${idx}].amount is invalid` }, true);
        const description = cleanDescription(obj.description);
        if (!description) return toolResult({ error: `items[${idx}].description is required` }, true);

        const hasExplicitType = obj.type !== undefined && obj.type !== null && obj.type !== '';
        const reqType = hasExplicitType ? parseStrictType(obj.type) : auth.defaultType;
        if (!reqType) return toolResult({ error: `items[${idx}].type is invalid` }, true);

        const dateYmd = parseYmdStrict(obj.date, todayYmd);
        if (!dateYmd) return toolResult({ error: `items[${idx}].date is invalid` }, true);

        const refs = parseRefArgs(obj, `items[${idx}]`);
        if ('error' in refs) return toolResult({ error: refs.error }, true);

        const resolved = resolveTagAndCard(
          {
            description,
            type: reqType,
            hasExplicitType,
            tagId: refs.tagId,
            tagName: refs.tagName,
            cardId: refs.cardId,
            cardName: refs.cardName,
          },
          ctx,
        );
        if (resolved.error) return toolResult({ error: `items[${idx}]: ${resolved.error}` }, true);

        const id = crypto.randomUUID();
        createdIds.push(id);
        rows.push({
          id,
          user_id: auth.userId,
          amount,
          type: resolved.resolvedType,
          date: `${dateYmd}T12:00:00.000Z`,
          description,
          tag_id: coerceNullableUuid(resolved.tagId),
          card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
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

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const { error } = await supabase.from('transactions').insert(rows);
      if (error) {
        console.error('[prumo-mcp] batch_add_transactions error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to insert batch transactions');
      }
      mutationCommitted = true;

      const summary = {
        created_count: rows.length,
      };
      const auditId = await finalizeAudit(summary, createdIds);
      return toolResult({ ...summary, transaction_ids: createdIds, audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'import_bank_statement') {
      const content = typeof args.content === 'string' ? args.content : '';
      if (!content.trim() || content.length > MAX_STATEMENT_CHARS) {
        return toolResult({ error: `content is required (1..${MAX_STATEMENT_CHARS} chars)` }, true);
      }

      const defaultOutflowType =
        args.default_outflow_type !== undefined && args.default_outflow_type !== null && args.default_outflow_type !== ''
          ? parseStrictType(args.default_outflow_type)
          : 'daily';
      if (!defaultOutflowType) return toolResult({ error: 'Invalid default_outflow_type' }, true);

      const skipDuplicates = args.skip_duplicates !== false;
      const isOfx = /<OFX>/i.test(content) || /<STMTTRN>/i.test(content);
      const parsedEntries = isOfx ? parseOfxStatement(content) : parseCsvStatement(content);

      if (parsedEntries.length === 0) {
        return toolResult({ error: 'No valid transactions found in CSV/OFX statement' }, true);
      }

      // Resolve optional statement-level card
      const cardIdArg = validateOptionalStringArg(args.card_id, 'card_id');
      if (cardIdArg.error) return toolResult({ error: cardIdArg.error }, true);
      const cardNameArg = validateOptionalStringArg(args.card_name, 'card_name');
      if (cardNameArg.error) return toolResult({ error: cardNameArg.error }, true);

      let statementCardId: string | null = null;
      let statementCardName: string | null = null;
      if (cardIdArg.value) {
        const cid = cardIdArg.value.toLowerCase();
        if (!UUID_RE.test(cid)) return toolResult({ error: 'Invalid card_id UUID' }, true);
        const foundCard = ctx.creditCards.find((c) => c.id.toLowerCase() === cid);
        if (!foundCard) return toolResult({ error: `card_id ${cid} not found` }, true);
        statementCardId = foundCard.id;
        statementCardName = foundCard.name;
      } else if (cardNameArg.value) {
        const needle = normalizeText(cardNameArg.value);
        const foundCard = ctx.creditCards.find((c) => normalizeText(c.name) === needle);
        if (!foundCard) {
          return toolResult({ error: `card_name "${cardNameArg.value}" not found` }, true);
        }
        statementCardId = foundCard.id;
        statementCardName = foundCard.name;
      }

      // Fetch existing transactions in the statement's date window for deduplication
      const dates = parsedEntries.map((e) => e.dateYmd).sort();
      const minDate = dates[0];
      const maxDate = dates[dates.length - 1];
      const existingKeys = new Set<string>();

      if (skipDuplicates && minDate && maxDate) {
        const { data: existingTx, error: dedupeErr } = await supabase
          .from('transactions')
          .select('date, amount, description')
          .eq('user_id', auth.userId)
          .is('deleted_at', null)
          .gte('date', `${minDate}T00:00:00.000Z`)
          .lte('date', `${maxDate}T23:59:59.999Z`)
          .limit(2000);

        if (dedupeErr) {
          throw new Error(`Failed to check existing transactions: ${dedupeErr.message}`);
        }

        for (const tx of existingTx || []) {
          const ymd = typeof tx.date === 'string' ? tx.date.slice(0, 10) : '';
          const cents = Math.round(Number(tx.amount) * 100);
          const normDesc = normalizeForMatch(String(tx.description ?? ''));
          existingKeys.add(`${ymd}|${cents}|${normDesc}`);
        }
      }

      const seenInFile = new Set<string>();
      const toInsert: Record<string, unknown>[] = [];
      const createdIds: string[] = [];
      let duplicateCount = 0;
      const preview: Record<string, unknown>[] = [];

      for (const entry of parsedEntries) {
        const cents = Math.round(entry.amount * 100);
        const dedupeKey = `${entry.dateYmd}|${cents}|${normalizeForMatch(entry.description)}`;
        const isDuplicate = skipDuplicates && (existingKeys.has(dedupeKey) || seenInFile.has(dedupeKey));
        seenInFile.add(dedupeKey);

        const baseType: TransactionType =
          entry.explicitType ??
          (entry.direction === 'inflow' ? 'income' : statementCardId ? 'credit' : defaultOutflowType);

        const resolved = resolveTagAndCard(
          {
            description: entry.description,
            type: baseType,
            tagName: entry.categoryHint,
            cardId: baseType === 'credit' ? statementCardId : null,
            cardName: baseType === 'credit' ? statementCardName : null,
          },
          ctx,
        );

        preview.push({
          date: entry.dateYmd,
          amount: entry.amount,
          direction: entry.direction,
          description: entry.description,
          type: resolved.resolvedType,
          tag_id: coerceNullableUuid(resolved.tagId),
          tag_name: resolved.tagName,
          card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
          is_duplicate: isDuplicate,
        });

        if (isDuplicate) {
          duplicateCount++;
          continue;
        }

        const id = crypto.randomUUID();
        createdIds.push(id);
        toInsert.push({
          id,
          user_id: auth.userId,
          amount: entry.amount,
          type: resolved.resolvedType,
          date: `${entry.dateYmd}T12:00:00.000Z`,
          description: entry.description,
          tag_id: coerceNullableUuid(resolved.tagId),
          card_id: resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null,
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

      if (isDryRun) {
        return toolResult({
          dry_run: true,
          format: isOfx ? 'ofx' : 'csv',
          total_parsed: parsedEntries.length,
          new_count: toInsert.length,
          duplicate_count: duplicateCount,
          preview: preview.slice(0, 50),
        });
      }

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      if (toInsert.length > 0) {
        const { error } = await supabase.from('transactions').insert(toInsert);
        if (error) {
          console.error('[prumo-mcp] import_bank_statement error:', sanitizeForLogs(error.message, secretsToRedact));
          return await failAfterClaim('Failed to import statement transactions');
        }
      }
      mutationCommitted = true;

      const summary = {
        dry_run: false,
        format: isOfx ? 'ofx' : 'csv',
        total_parsed: parsedEntries.length,
        imported_count: toInsert.length,
        duplicate_count: duplicateCount,
      };
      const auditId = await finalizeAudit(summary, createdIds);
      return toolResult({ ...summary, transaction_ids: createdIds, audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'update_transaction') {
      const txId = coerceNullableUuid(args.transaction_id);
      if (!txId || !UUID_RE.test(txId)) {
        return toolResult({ error: 'Valid transaction_id UUID is required' }, true);
      }

      const hasMutableField =
        args.amount !== undefined ||
        args.description !== undefined ||
        args.type !== undefined ||
        args.date !== undefined ||
        args.tag_id !== undefined ||
        args.tag_name !== undefined ||
        args.card_id !== undefined ||
        args.card_name !== undefined;
      if (!hasMutableField) {
        return toolResult({ error: 'Provide at least one field to update' }, true);
      }

      const { data: existing, error: fetchErr } = await supabase
        .from('transactions')
        .select('id, amount, type, date, description, tag_id, card_id, updated_at')
        .eq('id', txId)
        .eq('user_id', auth.userId)
        .is('deleted_at', null)
        .maybeSingle();

      if (fetchErr) {
        console.error('[prumo-mcp] update_transaction fetch error:', sanitizeForLogs(fetchErr.message, secretsToRedact));
        return toolResult({ error: 'Failed to load transaction' }, true);
      }
      if (!existing) {
        return toolResult({ error: 'Transaction not found' }, true);
      }

      let nextAmount = Number(existing.amount);
      if (args.amount !== undefined) {
        const parsedAmount = parseFlexibleAmount(args.amount);
        if (parsedAmount === null) return toolResult({ error: 'Invalid amount (must be > 0)' }, true);
        nextAmount = parsedAmount;
      }

      let nextDescription = String(existing.description ?? '');
      if (args.description !== undefined) {
        const cleaned = cleanDescription(args.description);
        if (!cleaned) return toolResult({ error: 'description cannot be empty' }, true);
        nextDescription = cleaned;
      }

      let nextType = existing.type as TransactionType;
      if (args.type !== undefined) {
        const parsedType = parseStrictType(args.type);
        if (!parsedType) return toolResult({ error: 'Invalid transaction type' }, true);
        nextType = parsedType;
      }

      let nextDate = String(existing.date);
      if (args.date !== undefined) {
        const ymd = parseYmdStrict(args.date);
        if (!ymd) return toolResult({ error: 'Invalid date (expected YYYY-MM-DD)' }, true);
        nextDate = `${ymd}T12:00:00.000Z`;
      }

      let nextTagId: string | null = coerceNullableUuid(existing.tag_id);
      if (args.tag_id !== undefined) {
        const tagArg = validateOptionalStringArg(args.tag_id, 'tag_id');
        if (tagArg.error) return toolResult({ error: tagArg.error }, true);
        const coerced = coerceNullableUuid(tagArg.value);
        if (coerced === null) {
          nextTagId = null;
        } else {
          if (!UUID_RE.test(coerced)) return toolResult({ error: 'Invalid tag_id UUID' }, true);
          const matched = ctx.tags.find((t) => t.id.toLowerCase() === coerced);
          if (!matched) {
            return toolResult({ error: `tag_id ${coerced} not found for this account` }, true);
          }
          nextTagId = matched.id;
        }
      } else if (args.tag_name !== undefined) {
        const tagNameArg = validateOptionalStringArg(args.tag_name, 'tag_name');
        if (tagNameArg.error) return toolResult({ error: tagNameArg.error }, true);
        if (tagNameArg.value === null) {
          nextTagId = null;
        } else {
          const needle = normalizeText(tagNameArg.value);
          const matched = ctx.tags.find((t) => normalizeText(t.name) === needle);
          if (!matched) return toolResult({ error: `tag_name "${tagNameArg.value}" not found` }, true);
          nextTagId = matched.id;
        }
      }

      let nextCardId: string | null = coerceNullableUuid(existing.card_id);
      if (args.card_id !== undefined) {
        const cardArg = validateOptionalStringArg(args.card_id, 'card_id');
        if (cardArg.error) return toolResult({ error: cardArg.error }, true);
        const coerced = coerceNullableUuid(cardArg.value);
        if (coerced === null) {
          nextCardId = null;
        } else {
          if (!UUID_RE.test(coerced)) return toolResult({ error: 'Invalid card_id UUID' }, true);
          const matched = ctx.creditCards.find((c) => c.id.toLowerCase() === coerced);
          if (!matched) {
            return toolResult({ error: `card_id ${coerced} not found for this account` }, true);
          }
          nextCardId = matched.id;
        }
      } else if (args.card_name !== undefined) {
        const cardNameArg = validateOptionalStringArg(args.card_name, 'card_name');
        if (cardNameArg.error) return toolResult({ error: cardNameArg.error }, true);
        if (cardNameArg.value === null) {
          nextCardId = null;
        } else {
          const needle = normalizeText(cardNameArg.value);
          const matched = ctx.creditCards.find((c) => normalizeText(c.name) === needle);
          if (!matched) return toolResult({ error: `card_name "${cardNameArg.value}" not found` }, true);
          nextCardId = matched.id;
        }
      }

      if (nextType !== 'credit') {
        nextCardId = null;
      }

      // Compute monotonic LWW timestamp so trg_transactions_lww never silently drops updates on clock skew.
      const existingUpdatedMs =
        typeof existing.updated_at === 'string' ? Date.parse(existing.updated_at) : Number.NaN;
      const nowMs = Date.parse(nowIso);
      const nextUpdatedAt =
        Number.isFinite(existingUpdatedMs) && existingUpdatedMs >= nowMs
          ? new Date(existingUpdatedMs + 1).toISOString()
          : nowIso;

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const patch = {
        amount: nextAmount,
        type: nextType,
        date: nextDate,
        description: nextDescription,
        tag_id: coerceNullableUuid(nextTagId),
        card_id: nextType === 'credit' ? coerceNullableUuid(nextCardId) : null,
        updated_at: nextUpdatedAt,
      };

      const { data: updatedRow, error: updateErr } = await supabase
        .from('transactions')
        .update(patch)
        .eq('id', txId)
        .eq('user_id', auth.userId)
        .is('deleted_at', null)
        .select('id')
        .maybeSingle();

      if (updateErr) {
        console.error('[prumo-mcp] update_transaction error:', sanitizeForLogs(updateErr.message, secretsToRedact));
        return await failAfterClaim('Failed to update transaction');
      }
      if (!updatedRow) {
        return await failAfterClaim('Transaction was modified or deleted concurrently');
      }
      mutationCommitted = true;

      const summary = {
        updated_count: 1,
        transaction: {
          id: txId,
          amount: patch.amount,
          type: patch.type,
          date: nextDate.slice(0, 10),
          description: patch.description,
          tag_id: patch.tag_id,
          card_id: patch.card_id,
        },
      };
      const auditId = await finalizeAudit(summary, [txId]);
      return toolResult({ ...summary, transaction_ids: [txId], audit_log_id: auditId, replayed: false });
    }

    if (toolName === 'undo_transactions') {
      const auditLogIdArg = validateOptionalStringArg(args.audit_log_id, 'audit_log_id');
      if (auditLogIdArg.error) return toolResult({ error: auditLogIdArg.error }, true);
      const auditLogId = coerceNullableUuid(auditLogIdArg.value);
      const rawIds = Array.isArray(args.transaction_ids) ? args.transaction_ids : [];

      if (args.transaction_ids !== undefined && !Array.isArray(args.transaction_ids)) {
        return toolResult({ error: 'transaction_ids must be an array of UUID strings' }, true);
      }
      if (!auditLogId && rawIds.length === 0) {
        return toolResult({ error: 'Provide either audit_log_id or transaction_ids' }, true);
      }

      let targetIds: string[] = [];
      if (auditLogId) {
        if (!UUID_RE.test(auditLogId)) {
          return toolResult({ error: 'Invalid audit_log_id UUID' }, true);
        }
        const { data: logRow, error: logErr } = await supabase
          .from('mcp_audit_log')
          .select('id, transaction_ids, status')
          .eq('id', auditLogId)
          .eq('user_id', auth.userId)
          .maybeSingle();

        if (logErr) {
          console.error('[prumo-mcp] undo_transactions audit lookup error:', sanitizeForLogs(logErr.message, secretsToRedact));
          return toolResult({ error: 'Failed to load audit log entry' }, true);
        }
        if (!logRow) return toolResult({ error: 'Audit log entry not found' }, true);
        if (logRow.status === 'processing') {
          return toolResult({ error: 'Cannot undo an in-progress operation' }, true);
        }
        if (logRow.status === 'undone') {
          return toolResult({
            undone_count: 0,
            already_undone: true,
            transaction_ids: logRow.transaction_ids || [],
            audit_log_id: logRow.id,
          });
        }
        targetIds = Array.isArray(logRow.transaction_ids) ? (logRow.transaction_ids as string[]) : [];
      } else {
        if (rawIds.length > MAX_QUERY_LIMIT) {
          return toolResult({ error: `Maximum ${MAX_QUERY_LIMIT} transaction_ids per undo call` }, true);
        }
        const deduped = new Set<string>();
        for (const id of rawIds) {
          if (typeof id !== 'string' || !UUID_RE.test(id.trim())) {
            return toolResult({ error: 'All transaction_ids must be valid UUIDs' }, true);
          }
          deduped.add(id.trim().toLowerCase());
        }
        targetIds = Array.from(deduped);
      }

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      let undoneIds: string[] = [];
      if (targetIds.length > 0) {
        // Check existing updated_at so clock-skewed rows advance monotonically past trg_transactions_lww.
        const { data: candidates, error: candErr } = await supabase
          .from('transactions')
          .select('id, updated_at')
          .in('id', targetIds)
          .eq('user_id', auth.userId)
          .is('deleted_at', null);

        if (candErr) {
          console.error('[prumo-mcp] undo_transactions candidate lookup error:', sanitizeForLogs(candErr.message, secretsToRedact));
          return await failAfterClaim('Failed to query transactions to undo');
        }

        const nowMs = Date.parse(nowIso);
        const normalIds: string[] = [];
        const skewedRows: { id: string; nextUpdatedAt: string }[] = [];

        for (const row of (candidates || []) as { id: unknown; updated_at?: unknown }[]) {
          const rowId = String(row.id);
          const rowMs = typeof row.updated_at === 'string' ? Date.parse(row.updated_at) : Number.NaN;
          if (Number.isFinite(rowMs) && rowMs >= nowMs) {
            skewedRows.push({ id: rowId, nextUpdatedAt: new Date(rowMs + 1).toISOString() });
          } else {
            normalIds.push(rowId);
          }
        }

        if (normalIds.length > 0) {
          const { data: updatedRows, error: undoErr } = await supabase
            .from('transactions')
            .update({ deleted_at: nowIso, updated_at: nowIso })
            .in('id', normalIds)
            .eq('user_id', auth.userId)
            .is('deleted_at', null)
            .select('id');

          if (undoErr) {
            console.error('[prumo-mcp] undo_transactions error:', sanitizeForLogs(undoErr.message, secretsToRedact));
            return await failAfterClaim('Failed to soft-delete transactions');
          }
          undoneIds.push(...(updatedRows || []).map((r: { id: unknown }) => String(r.id)));
        }

        for (const item of skewedRows) {
          const { data: updatedRow, error: undoErr } = await supabase
            .from('transactions')
            .update({ deleted_at: nowIso, updated_at: item.nextUpdatedAt })
            .eq('id', item.id)
            .eq('user_id', auth.userId)
            .is('deleted_at', null)
            .select('id')
            .maybeSingle();

          if (undoErr) {
            console.error('[prumo-mcp] undo_transactions skewed row error:', sanitizeForLogs(undoErr.message, secretsToRedact));
            return await failAfterClaim('Failed to soft-delete transactions');
          }
          if (updatedRow?.id) {
            undoneIds.push(String(updatedRow.id));
          }
        }
      }
      mutationCommitted = true;

      if (auditLogId) {
        const { error: markErr } = await supabase
          .from('mcp_audit_log')
          .update({ status: 'undone' })
          .eq('id', auditLogId)
          .eq('user_id', auth.userId);
        if (markErr) {
          console.error('[prumo-mcp] undo_transactions mark audit error:', sanitizeForLogs(markErr.message, secretsToRedact));
        }
      }

      const summary = {
        undone_count: undoneIds.length,
        reverted_audit_log_id: auditLogId,
      };
      const newAuditId = await finalizeAudit(summary, undoneIds, 'undone');
      return toolResult({ ...summary, transaction_ids: undoneIds, audit_log_id: newAuditId, replayed: false });
    }
  } catch (err) {
    if (claimedAuditId && !mutationCommitted) {
      await releaseIdempotencySlot({
        supabase,
        auth,
        claimedAuditId,
        errorMessage: err instanceof Error ? err.message : String(err),
        secretsToRedact,
      });
    }
    throw err;
  }

  throw { code: -32601, message: `Unknown tool: ${toolName}` };
}

async function handleResourceRead(
  supabase: SupabaseClient,
  auth: AuthenticatedToken,
  uri: string,
) {
  if (!hasScope(auth.scopes, 'transactions:read')) {
    throw { code: -32001, message: 'Missing required scope: transactions:read' };
  }

  if (uri === 'prumo://tags') {
    const [ctx, budgetsRes] = await Promise.all([
      loadUserFinanceContext(supabase, auth.userId),
      supabase
        .from('budget_categories')
        .select('id, name, monthly_amount')
        .eq('user_id', auth.userId)
        .is('deleted_at', null)
        .order('name', { ascending: true }),
    ]);
    if (budgetsRes.error) {
      throw new Error(`Failed to load budget categories: ${budgetsRes.error.message}`);
    }
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              tags: ctx.tags,
              tag_keywords: ctx.tagKeywords,
              budget_categories: (budgetsRes.data || []) as BudgetCategoryRow[],
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  if (uri === 'prumo://credit-cards') {
    const ctx = await loadUserFinanceContext(supabase, auth.userId);
    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify({ credit_cards: ctx.creditCards }, null, 2),
        },
      ],
    };
  }

  if (uri === 'prumo://summary/current-month') {
    const todayYmd = getTodayYmd(auth.timezone);
    const monthPrefix = todayYmd.slice(0, 7); // YYYY-MM
    const [year, month] = monthPrefix.split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const startIso = `${monthPrefix}-01T00:00:00.000Z`;
    const endIso = `${monthPrefix}-${String(lastDay).padStart(2, '0')}T23:59:59.999Z`;

    const fetchMonthRows = async () => {
      const collected: { amount: unknown; type: unknown; tag_id: unknown }[] = [];
      let truncated = false;
      for (let page = 0; page < SUMMARY_MAX_PAGES; page++) {
        const from = page * SUMMARY_PAGE_SIZE;
        const to = from + SUMMARY_PAGE_SIZE - 1;
        const { data, error } = await supabase
          .from('transactions')
          .select('amount, type, tag_id')
          .eq('user_id', auth.userId)
          .is('deleted_at', null)
          .gte('date', startIso)
          .lte('date', endIso)
          .order('date', { ascending: false })
          .range(from, to);

        if (error) {
          throw new Error(`Failed to load monthly summary transactions: ${error.message}`);
        }
        const batch = (data || []) as { amount: unknown; type: unknown; tag_id: unknown }[];
        collected.push(...batch);
        if (batch.length < SUMMARY_PAGE_SIZE) {
          break;
        }
        if (page === SUMMARY_MAX_PAGES - 1) {
          truncated = true;
        }
      }
      return { rows: collected, truncated };
    };

    const [{ rows: txRows, truncated }, ctx] = await Promise.all([
      fetchMonthRows(),
      loadUserFinanceContext(supabase, auth.userId),
    ]);

    const totals: Record<TransactionType, number> = {
      income: 0,
      expense: 0,
      daily: 0,
      savings: 0,
      credit: 0,
    };
    const tagTotalsCents = new Map<string, number>();

    for (const row of txRows) {
      const t = row.type as TransactionType;
      const cents = Math.round(Number(row.amount) * 100);
      if (VALID_TYPES.has(t)) {
        totals[t] = (Math.round(totals[t] * 100) + cents) / 100;
      }
      if (row.tag_id && t !== 'income') {
        const key = String(row.tag_id);
        tagTotalsCents.set(key, (tagTotalsCents.get(key) ?? 0) + cents);
      }
    }

    const tagMap = new Map(ctx.tags.map((t) => [t.id, t.name]));
    const topTags = Array.from(tagTotalsCents.entries())
      .map(([tagId, cents]) => ({
        tag_id: tagId,
        tag_name: tagMap.get(tagId) ?? 'Tag',
        amount: cents / 100,
      }))
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 10);

    const netCashflow =
      Math.round((totals.income - totals.expense - totals.daily - totals.credit) * 100) / 100;

    return {
      contents: [
        {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              month: monthPrefix,
              timezone: auth.timezone,
              transaction_count: txRows.length,
              truncated,
              totals_by_type: totals,
              net_cashflow: netCashflow,
              top_spending_tags: topTags,
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  throw { code: -32002, message: `Resource not found: ${uri}` };
}

function handlePromptGet(
  auth: AuthenticatedToken,
  name: string,
  args: Record<string, unknown>,
) {
  if (!hasScope(auth.scopes, 'transactions:read')) {
    throw { code: -32001, message: 'Missing required scope: transactions:read' };
  }

  if (name === 'log-expense-from-text') {
    const rawText = typeof args.text === 'string' ? args.text.trim() : '';
    return {
      description: 'Parse and log an expense, Pix receipt, or installment purchase in Prumo.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              'Please inspect my Prumo tags and credit cards using `list_tags_and_cards` (or `prumo://tags` and `prumo://credit-cards`), ' +
              'determine the right transaction type, tag, card, and installments, and log the purchase with an explicit `idempotency_key`.\n\n' +
              `Input text:\n${rawText || '(no text provided)'}`,
          },
        },
      ],
    };
  }

  if (name === 'audit-and-import-statement') {
    const statementText = typeof args.statement_text === 'string' ? args.statement_text.trim() : '';
    return {
      description: 'Preview, deduplicate, and import a CSV or OFX statement into Prumo.',
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              'First run `import_bank_statement` with `dry_run: true` and `skip_duplicates: true` to inspect parsed rows, auto-tags, and duplicate count. ' +
              'Show me a concise summary before running again with `dry_run: false` and a unique `idempotency_key`.\n\n' +
              `Statement content:\n${statementText || '(no statement text provided)'}`,
          },
        },
      ],
    };
  }

  throw { code: -32602, message: `Unknown prompt: ${name}` };
}

function isValidJsonRpcId(id: unknown): id is string | number | null {
  return id === null || typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id));
}

async function dispatchJsonRpcMessage(
  supabase: SupabaseClient,
  auth: AuthenticatedToken,
  rawReq: unknown,
  secretsToRedact: string[],
): Promise<JsonRpcResponse | null> {
  if (!rawReq || typeof rawReq !== 'object' || Array.isArray(rawReq)) {
    return jsonRpcError(null, -32600, 'Invalid Request');
  }

  const reqObj = rawReq as Record<string, unknown>;
  const hasIdProp = Object.prototype.hasOwnProperty.call(reqObj, 'id') && reqObj.id !== undefined;
  const id: string | number | null =
    hasIdProp && isValidJsonRpcId(reqObj.id) ? reqObj.id : null;

  if (hasIdProp && !isValidJsonRpcId(reqObj.id)) {
    return jsonRpcError(null, -32600, 'Invalid Request');
  }

  if (reqObj.jsonrpc !== '2.0' || typeof reqObj.method !== 'string' || !reqObj.method) {
    return jsonRpcError(id, -32600, 'Invalid Request');
  }

  const method = reqObj.method;
  const isNotification = !hasIdProp || method.startsWith('notifications/');

  if (reqObj.params !== undefined && (!reqObj.params || typeof reqObj.params !== 'object' || Array.isArray(reqObj.params))) {
    return isNotification ? null : jsonRpcError(id, -32602, 'Invalid params: expected an object');
  }
  const params = (reqObj.params ?? {}) as Record<string, unknown>;

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }

  try {
    if (method === 'initialize') {
      return jsonRpcSuccess(id, {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
          prompts: { listChanged: false },
        },
        serverInfo: {
          name: 'prumo-mcp',
          version: '1.0.0',
        },
        instructions:
          'Prumo personal finance MCP server. Call list_tags_and_cards before choosing tag_id/card_id, use dry_run: true before bulk statement imports, and supply idempotency_key on write retries.',
      });
    }

    if (method === 'ping') {
      return jsonRpcSuccess(id, {});
    }

    if (method === 'tools/list') {
      const canRead = hasScope(auth.scopes, 'transactions:read');
      const canWrite = hasScope(auth.scopes, 'transactions:write');
      if (!canRead && !canWrite) {
        return jsonRpcError(id, -32001, 'Missing required scope: transactions:read or transactions:write');
      }
      const allowedTools = TOOL_DEFINITIONS.filter(
        (t) => (READ_TOOLS.has(t.name) && canRead) || (WRITE_TOOLS.has(t.name) && canWrite),
      );
      return jsonRpcSuccess(id, { tools: allowedTools });
    }

    if (method === 'tools/call') {
      const toolName = typeof params.name === 'string' ? params.name : '';
      if (
        params.arguments !== undefined &&
        (!params.arguments || typeof params.arguments !== 'object' || Array.isArray(params.arguments))
      ) {
        return jsonRpcError(id, -32602, 'Invalid params: arguments must be an object');
      }
      const toolArgs = (params.arguments ?? {}) as Record<string, unknown>;
      if (!toolName) {
        return jsonRpcError(id, -32602, 'Invalid params: tool name is required');
      }
      const result = await handleToolCall(supabase, auth, toolName, toolArgs, secretsToRedact);
      return jsonRpcSuccess(id, result);
    }

    if (method === 'resources/list') {
      if (!hasScope(auth.scopes, 'transactions:read')) {
        return jsonRpcError(id, -32001, 'Missing required scope: transactions:read');
      }
      return jsonRpcSuccess(id, { resources: RESOURCE_DEFINITIONS });
    }

    if (method === 'resources/read') {
      const uri = typeof params.uri === 'string' ? params.uri : '';
      if (!uri) return jsonRpcError(id, -32602, 'Invalid params: uri is required');
      const result = await handleResourceRead(supabase, auth, uri);
      return jsonRpcSuccess(id, result);
    }

    if (method === 'prompts/list') {
      if (!hasScope(auth.scopes, 'transactions:read')) {
        return jsonRpcError(id, -32001, 'Missing required scope: transactions:read');
      }
      return jsonRpcSuccess(id, { prompts: PROMPT_DEFINITIONS });
    }

    if (method === 'prompts/get') {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!name) return jsonRpcError(id, -32602, 'Invalid params: prompt name is required');
      const promptArgs =
        params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      const result = handlePromptGet(auth, name, promptArgs);
      return jsonRpcSuccess(id, result);
    }

    return isNotification ? null : jsonRpcError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    // Only forward explicit numeric JSON-RPC error objects; never leak Postgres/PostgREST string-coded errors.
    if (
      err &&
      typeof err === 'object' &&
      'code' in err &&
      'message' in err &&
      typeof (err as { code: unknown }).code === 'number' &&
      typeof (err as { message: unknown }).message === 'string'
    ) {
      const rpcErr = err as { code: number; message: string };
      return isNotification ? null : jsonRpcError(id, rpcErr.code, rpcErr.message);
    }
    const msg =
      err instanceof Error
        ? err.message
        : err && typeof err === 'object' && 'message' in err && typeof (err as { message: unknown }).message === 'string'
          ? (err as { message: string }).message
          : String(err);
    console.error('[prumo-mcp] Method dispatch error:', sanitizeForLogs(msg, secretsToRedact));
    return isNotification ? null : jsonRpcError(id, -32603, 'Internal error');
  }
}

async function authenticateBearerToken(
  req: Request,
  supabase: SupabaseClient,
): Promise<{ auth: AuthenticatedToken | null; rawToken: string }> {
  const header = req.headers.get('authorization') || '';
  const match = header.match(/^Bearer\s+(\S+)$/i);
  const rawToken = match ? match[1].trim() : '';

  if (!rawToken || !rawToken.startsWith('prm_') || rawToken.length < 16 || rawToken.length > 128) {
    return { auth: null, rawToken };
  }

  const tokenHash = await sha256Hex(rawToken);
  const { data: tokenRow, error } = await supabase
    .from('mcp_tokens')
    .select('id, user_id, label, scopes, default_type, timezone, token_hash, expires_at, revoked_at')
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !tokenRow) {
    return { auth: null, rawToken };
  }

  const storedHash = typeof tokenRow.token_hash === 'string' ? tokenRow.token_hash : '';
  if (!timingSafeEqual(storedHash, tokenHash)) {
    return { auth: null, rawToken };
  }

  if (tokenRow.revoked_at !== null) {
    return { auth: null, rawToken };
  }

  if (tokenRow.expires_at !== null && tokenRow.expires_at !== undefined) {
    const expiresMs = Date.parse(String(tokenRow.expires_at));
    if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
      return { auth: null, rawToken };
    }
  }

  // Best-effort last_used_at update (never blocks or breaks authentication or leaks raw token)
  try {
    await supabase
      .from('mcp_tokens')
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', tokenRow.id)
      .is('revoked_at', null);
  } catch {
    // Intentionally ignored so telemetry write issues never block authenticated requests
  }

  const scopes = Array.isArray(tokenRow.scopes)
    ? tokenRow.scopes.filter(
        (s: unknown): s is McpScope => s === 'transactions:read' || s === 'transactions:write',
      )
    : [];

  return {
    auth: {
      id: String(tokenRow.id),
      userId: String(tokenRow.user_id),
      label: String(tokenRow.label || ''),
      scopes,
      defaultType: VALID_TYPES.has(tokenRow.default_type as TransactionType)
        ? (tokenRow.default_type as TransactionType)
        : 'daily',
      timezone: String(tokenRow.timezone || 'America/Sao_Paulo'),
    },
    rawToken,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (req.method === 'GET') {
    return new Response(
      JSON.stringify({
        ok: true,
        service: 'prumo-mcp',
        protocolVersion: PROTOCOL_VERSION,
        transport: 'streamable-http',
      }),
      { status: 200, headers: JSON_HEADERS },
    );
  }

  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405, headers: CORS_HEADERS });
  }

  const supabaseUrl = (Deno.env.get('SUPABASE_URL') || '').trim();
  const serviceRoleKey = (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();

  if (!supabaseUrl || !serviceRoleKey) {
    console.error('[prumo-mcp] Missing required Supabase environment variables');
    return new Response(
      JSON.stringify(jsonRpcError(null, -32603, 'Server misconfigured')),
      { status: 500, headers: JSON_HEADERS },
    );
  }

  const authHeaderRaw = req.headers.get('authorization') || '';
  const initialSecrets = [
    serviceRoleKey,
    authHeaderRaw.replace(/^Bearer\s+/i, '').trim(),
  ].filter(Boolean);

  let auth: AuthenticatedToken | null = null;
  let rawToken = '';
  let supabase: SupabaseClient;
  try {
    supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const authRes = await authenticateBearerToken(req, supabase);
    auth = authRes.auth;
    rawToken = authRes.rawToken;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[prumo-mcp] Auth subsystem error:', sanitizeForLogs(msg, initialSecrets));
    return new Response(
      JSON.stringify(jsonRpcError(null, -32603, 'Internal error')),
      { status: 500, headers: JSON_HEADERS },
    );
  }

  const secretsToRedact = [rawToken, serviceRoleKey].filter(Boolean);

  if (!auth) {
    return new Response(
      JSON.stringify(jsonRpcError(null, -32001, 'Unauthorized: invalid, expired, or revoked MCP token')),
      { status: 401, headers: JSON_HEADERS },
    );
  }

  const contentLengthHeader = req.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BODY_BYTES) {
      return new Response(
        JSON.stringify(jsonRpcError(null, -32600, `Request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes`)),
        { status: 413, headers: JSON_HEADERS },
      );
    }
  }

  let body: unknown;
  try {
    const rawBody = await req.text();
    const byteLength = new TextEncoder().encode(rawBody).byteLength;
    if (byteLength > MAX_REQUEST_BODY_BYTES) {
      return new Response(
        JSON.stringify(jsonRpcError(null, -32600, `Request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes`)),
        { status: 413, headers: JSON_HEADERS },
      );
    }
    body = JSON.parse(rawBody);
  } catch {
    return new Response(
      JSON.stringify(jsonRpcError(null, -32700, 'Parse error: invalid JSON')),
      { status: 400, headers: JSON_HEADERS },
    );
  }

  try {
    if (Array.isArray(body)) {
      if (body.length === 0 || body.length > MAX_JSON_RPC_BATCH) {
        return new Response(
          JSON.stringify(jsonRpcError(null, -32600, `Invalid batch size (1..${MAX_JSON_RPC_BATCH})`)),
          { status: 400, headers: JSON_HEADERS },
        );
      }

      const responses: JsonRpcResponse[] = [];
      for (const item of body) {
        const res = await dispatchJsonRpcMessage(supabase, auth, item, secretsToRedact);
        if (res !== null) responses.push(res);
      }

      if (responses.length === 0) {
        return new Response(null, { status: 202, headers: CORS_HEADERS });
      }
      return new Response(JSON.stringify(responses), { status: 200, headers: JSON_HEADERS });
    }

    if (!body || typeof body !== 'object') {
      return new Response(
        JSON.stringify(jsonRpcError(null, -32600, 'Invalid Request')),
        { status: 400, headers: JSON_HEADERS },
      );
    }

    const res = await dispatchJsonRpcMessage(supabase, auth, body, secretsToRedact);
    if (res === null) {
      return new Response(null, { status: 202, headers: CORS_HEADERS });
    }
    return new Response(JSON.stringify(res), { status: 200, headers: JSON_HEADERS });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[prumo-mcp] Unhandled error:', sanitizeForLogs(msg, secretsToRedact));
    return new Response(
      JSON.stringify(jsonRpcError(null, -32603, 'Internal error')),
      { status: 500, headers: JSON_HEADERS },
    );
  }
});
