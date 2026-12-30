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

interface TransactionDbRow {
  id: string;
  amount: number | string;
  type: TransactionType;
  date: string;
  description: string | null;
  tag_id: string | null;
  card_id: string | null;
  is_recurring: boolean;
  recurring_frequency: RecurringFrequency | null;
  recurring_indefinite: boolean;
  recurring_count: number | null;
  installment_group_id: string | null;
  installment_index: number | null;
  installment_total: number | null;
  updated_at?: string;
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

interface QuickTextRecurringCue {
  frequency: RecurringFrequency;
  indefinite: boolean;
  count: number | null;
}

interface QuickTextSplitCue {
  mode: 'equal';
  peopleCount: number;
}

interface ExtractedItem {
  amount: number;
  description: string;
  dateYmd: string;
  type: TransactionType;
  suggestedTagName: string | null;
  suggestedCardName: string | null;
  installments: number | null;
  recurring?: QuickTextRecurringCue | null;
  split?: QuickTextSplitCue | null;
}

const VALID_TYPES = new Set<TransactionType>(['income', 'expense', 'daily', 'savings', 'credit']);
const VALID_FREQUENCIES = new Set<RecurringFrequency>(['daily', 'weekly', 'monthly', 'yearly']);
const READ_TOOLS = new Set([
  'list_tags_and_cards',
  'list_transactions',
  'get_safe_to_spend',
  'get_spending_breakdown',
]);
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
  'confirm_bill_paid',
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
const MIN_SPLIT_PEOPLE = 2;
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

const QUICK_LEADING_VERB_RE = /^(?:gastei|paguei|comprei|recebi|transferi|spent|paid|bought)\b\s*/i;
const QUICK_LEADING_PREP_ALWAYS_RE = /^(?:no|na|nos|nas|em|com|para|pro|pra|at|on|in|for|with)\b\s+/i;
const QUICK_LEADING_PREP_GENITIVE_RE = /^(?:de|do|da|dos|das)\b\s+/i;
const QUICK_TRAILING_PREP_RE = /\s+\b(?:no|na|nos|nas|em|de|do|da|dos|das|com|para|pro|pra|at|on|in|for|with)$/i;
const QUICK_COMPOUND_SEP_RE = /(?:\r?\n+|;\s*|,\s+(?:(?:e|and)\s+)?|\s+(?:e|and)\s+)/gi;

function cleanQuickTextDescriptionRemote(
  rawDesc: string,
  amountWasBeforeRemainingText: boolean,
): string {
  let working = rawDesc.trim();
  if (!working) return '';

  const withoutCurrency = working
    .replace(/\b(?:reais|real|brl)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (withoutCurrency) {
    working = withoutCurrency;
  }

  let hadLeadingVerb = false;
  const verbMatch = working.match(QUICK_LEADING_VERB_RE);
  if (verbMatch) {
    const rest = working.slice(verbMatch[0].length).trim();
    if (!rest) return '';
    working = rest;
    hadLeadingVerb = true;
  }

  for (let i = 0; i < 2; i += 1) {
    const alwaysPrep = working.match(QUICK_LEADING_PREP_ALWAYS_RE);
    if (alwaysPrep) {
      const rest = working.slice(alwaysPrep[0].length).trim();
      if (!rest) return '';
      working = rest;
      continue;
    }
    if (hadLeadingVerb || amountWasBeforeRemainingText) {
      const genitivePrep = working.match(QUICK_LEADING_PREP_GENITIVE_RE);
      if (genitivePrep) {
        const rest = working.slice(genitivePrep[0].length).trim();
        if (!rest) return '';
        working = rest;
        continue;
      }
    }
    break;
  }

  const trailingMatch = working.match(QUICK_TRAILING_PREP_RE);
  if (trailingMatch) {
    const trimmed = working.slice(0, working.length - trailingMatch[0].length).trim();
    if (trimmed) {
      working = trimmed;
    }
  }

  working = working.replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '').trim();
  if (!working) return '';
  return cleanDescription(working.charAt(0).toUpperCase() + working.slice(1));
}

function wasAmountBeforeRemainingRemote(safeText: string, amount: number): boolean {
  const firstAlpha = safeText.search(/[A-Za-zÀ-ÿ]/);
  const firstAmountMatch = safeText.match(
    /(?:^|\s)(?:R\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$)/i,
  );
  if (!firstAmountMatch || firstAmountMatch.index === undefined) return false;
  const firstAmount = parseFlexibleAmount(firstAmountMatch[1]);
  if (firstAmount === null || Math.abs(firstAmount - amount) > 0.001) return false;
  if (firstAlpha < 0) return true;
  const leadSlice = safeText.slice(0, firstAmountMatch.index).trim();
  return firstAmountMatch.index <= firstAlpha || QUICK_LEADING_VERB_RE.test(leadSlice);
}

function extractQuickTextDateRemote(
  raw: string,
  todayYmd: string,
): { cleanedText: string; dateYmd: string } {
  const strip = (input: string, index: number, len: number) =>
    `${input.slice(0, index)} ${input.slice(index + len)}`;

  const isoRe = /(?:^|\s)(?:(?:em|no\s+dia|dia|on)\s+)?(\d{4}-\d{2}-\d{2})(?=\s|$)/gi;
  for (let m = isoRe.exec(raw); m !== null; m = isoRe.exec(raw)) {
    if (isValidYmd(m[1])) {
      return { cleanedText: strip(raw, m.index, m[0].length), dateYmd: m[1] };
    }
  }

  const brFullRe = /(?:^|\s)(?:(?:em|no\s+dia|dia|on)\s+)?(\d{2})\/(\d{2})\/(\d{4})(?=\s|$)/gi;
  for (let m = brFullRe.exec(raw); m !== null; m = brFullRe.exec(raw)) {
    const candidate = `${m[3]}-${m[2]}-${m[1]}`;
    if (isValidYmd(candidate)) {
      return { cleanedText: strip(raw, m.index, m[0].length), dateYmd: candidate };
    }
  }

  const fallbackYear = todayYmd.slice(0, 4);
  const brShortRe = /(?:^|\s)(?:(?:em|no\s+dia|dia|on)\s+)?(\d{2})\/(\d{2})(?=\s|$)/gi;
  for (let m = brShortRe.exec(raw); m !== null; m = brShortRe.exec(raw)) {
    const before = raw.slice(0, m.index).trimEnd();
    if (/\bparcela$/i.test(before)) continue;
    const candidate = `${fallbackYear}-${m[2]}-${m[1]}`;
    if (isValidYmd(candidate)) {
      return { cleanedText: strip(raw, m.index, m[0].length), dateYmd: candidate };
    }
  }

  return { cleanedText: raw, dateYmd: todayYmd };
}

const RECURRING_PATTERNS: {
  re: RegExp;
  frequency: RecurringFrequency;
}[] = [
  { re: /(?:^|\s)(?:todo\s+(?:o\s+)?dia|di[aá]rio|diariamente|daily)(?=\s|$)/i, frequency: 'daily' },
  { re: /(?:^|\s)(?:toda\s+(?:a\s+)?semana|semanal|weekly)(?=\s|$)/i, frequency: 'weekly' },
  { re: /(?:^|\s)(?:todo\s+(?:o\s+)?m[eê]s|mensal|monthly)(?=\s|$)/i, frequency: 'monthly' },
  { re: /(?:^|\s)(?:todo\s+(?:o\s+)?ano|anual|yearly|annual)(?=\s|$)/i, frequency: 'yearly' },
];

const RECURRING_COUNT_RE = /(?:^|\s)(\d{1,3})x(?=\s|$)/i;
const SPLIT_KEYWORD_RE =
  /(?:^|\s)(?:dividir(?:\s+(?:em|por))?|div\.?|split(?:\s+(?:by|into))?)\s+([+-]?\d+(?:[.,]\d+)?|NaN|Infinity)(?=\s|$)/i;
const SPLIT_SLASH_RE = /(?:^|\s)\/(\d{1,2})(?=\s|$)/i;

function extractQuickTextCuesRemote(
  raw: string,
  todayYmd: string,
): {
  cleanedText: string;
  dateYmd: string;
  recurring: QuickTextRecurringCue | null;
  split: QuickTextSplitCue | null;
} {
  let working = raw;
  let recurring: QuickTextRecurringCue | null = null;
  let split: QuickTextSplitCue | null = null;

  for (const { re, frequency } of RECURRING_PATTERNS) {
    let match = re.exec(working);
    if (match) {
      while (match) {
        working = `${working.slice(0, match.index)} ${working.slice(match.index + match[0].length)}`;
        match = re.exec(working);
      }

      let count: number | null = null;
      let indefinite = true;

      const countMatch = RECURRING_COUNT_RE.exec(working);
      if (countMatch) {
        const parsedCount = Number.parseInt(countMatch[1], 10);
        if (Number.isFinite(parsedCount) && parsedCount >= 2 && parsedCount <= MAX_RECURRING_COUNT) {
          count = parsedCount;
          indefinite = false;
          working = `${working.slice(0, countMatch.index)} ${working.slice(
            countMatch.index + countMatch[0].length,
          )}`;
        }
      }

      recurring = { frequency, indefinite, count };
      break;
    }
  }

  const dateExtracted = extractQuickTextDateRemote(working, todayYmd);
  working = dateExtracted.cleanedText;

  const keywordSplitMatch = SPLIT_KEYWORD_RE.exec(working);
  if (keywordSplitMatch) {
    const rawCount = keywordSplitMatch[1];
    // Always strip the explicit split keyword cue so out-of-range/invalid counts never become the amount
    working = `${working.slice(0, keywordSplitMatch.index)} ${working.slice(
      keywordSplitMatch.index + keywordSplitMatch[0].length,
    )}`;
    if (/^\d+$/.test(rawCount)) {
      const peopleCount = Number.parseInt(rawCount, 10);
      if (
        Number.isFinite(peopleCount) &&
        peopleCount >= MIN_SPLIT_PEOPLE &&
        peopleCount <= MAX_SPLIT_PEOPLE
      ) {
        split = { mode: 'equal', peopleCount };
      }
    }
  } else {
    const slashSplitMatch = SPLIT_SLASH_RE.exec(working);
    if (slashSplitMatch) {
      const peopleCount = Number.parseInt(slashSplitMatch[1], 10);
      if (
        Number.isFinite(peopleCount) &&
        peopleCount >= MIN_SPLIT_PEOPLE &&
        peopleCount <= MAX_SPLIT_PEOPLE
      ) {
        split = { mode: 'equal', peopleCount };
        working = `${working.slice(0, slashSplitMatch.index)} ${working.slice(
          slashSplitMatch.index + slashSplitMatch[0].length,
        )}`;
      }
    }
  }

  return {
    cleanedText: working.replace(/\s+/g, ' ').trim(),
    dateYmd: dateExtracted.dateYmd,
    recurring,
    split,
  };
}

function parseQuickTextPurchase(
  text: string,
  fallback: { todayYmd: string; defaultType: TransactionType },
): ExtractedItem | null {
  const trimmed = text.trim().normalize('NFC');
  if (!trimmed || trimmed.startsWith('/')) return null;

  const cues = extractQuickTextCuesRemote(trimmed, fallback.todayYmd);
  if (!cues.cleanedText) return null;
  let working = cues.cleanedText.replace(
    /(^|\s)(R\$\s*)?(0\.\d{3,})(?=\s|$)/gi,
    (_full, ws: string, prefix: string | undefined, num: string) => {
      const value = Number(num);
      const rounded = Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
      return `${ws}${prefix ?? ''}${rounded.toFixed(2)}`;
    },
  );
  const workingForOrderCheck = working;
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
    /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$|[.,;!?](?:\s|$))/i,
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

  const amountBefore = wasAmountBeforeRemainingRemote(workingForOrderCheck, amount);
  const description = cleanQuickTextDescriptionRemote(descRaw, amountBefore);
  if (!description) return null;

  return {
    amount,
    description,
    dateYmd: cues.dateYmd,
    type: explicitType ?? (installments && installments >= 2 ? 'credit' : fallback.defaultType),
    suggestedTagName: null,
    suggestedCardName: null,
    installments,
    recurring: cues.recurring,
    split: cues.split,
  };
}

const INVALID_MONEY_CLAUSE_RE =
  /(?:^|\s)(?:R\$\s*[+-]?\d|0[.,]0+\d*|0(?:[.,]0+)?|-\d+(?:[.,]\d+)?|NaN|Infinity)(?=\s|$)/i;

function parseQuickTextItems(
  text: string,
  fallback: { todayYmd: string; defaultType: TransactionType },
): ExtractedItem[] {
  const normalized = text.trim().normalize('NFC');
  if (!normalized || normalized.startsWith('/')) return [];

  const parts: string[] = [];
  const seps: string[] = [];
  let lastIdx = 0;

  QUICK_COMPOUND_SEP_RE.lastIndex = 0;
  for (
    let match = QUICK_COMPOUND_SEP_RE.exec(normalized);
    match !== null;
    match = QUICK_COMPOUND_SEP_RE.exec(normalized)
  ) {
    parts.push(normalized.slice(lastIdx, match.index));
    seps.push(match[0]);
    lastIdx = match.index + match[0].length;
  }
  parts.push(normalized.slice(lastIdx));

  if (parts.length >= 2) {
    const mergedClauses: string[] = [];
    let current = parts[0].trim();

    for (let i = 1; i < parts.length; i += 1) {
      const nextPart = parts[i].trim();
      const parsedCurrent = current ? parseQuickTextPurchase(current, fallback) : null;
      if (!parsedCurrent) {
        if (mergedClauses.length > 0 && current && INVALID_MONEY_CLAUSE_RE.test(current)) {
          return [];
        }
        current = current ? `${current}${seps[i - 1]}${nextPart}` : nextPart;
      } else {
        mergedClauses.push(current);
        current = nextPart;
      }
    }

    if (current) {
      if (parseQuickTextPurchase(current, fallback)) {
        mergedClauses.push(current);
      } else if (mergedClauses.length > 0) {
        if (INVALID_MONEY_CLAUSE_RE.test(current)) {
          return [];
        }
        mergedClauses[mergedClauses.length - 1] =
          `${mergedClauses[mergedClauses.length - 1]} ${current}`.trim();
      }
    }

    if (mergedClauses.length >= 2) {
      const results: ExtractedItem[] = [];
      let allValid = true;
      for (const clause of mergedClauses.slice(0, MAX_RECEIPT_ITEMS)) {
        const parsed = parseQuickTextPurchase(clause, fallback);
        if (!parsed) {
          allValid = false;
          break;
        }
        results.push(parsed);
      }
      if (allValid && results.length >= 2) {
        return results;
      }
    }
  }

  const single = parseQuickTextPurchase(normalized, fallback);
  return single ? [single] : [];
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

function daysInMonthUtc(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function diffDaysYmd(laterYmd: string, earlierYmd: string): number {
  const [y1, m1, d1] = laterYmd.split('-').map(Number);
  const [y2, m2, d2] = earlierYmd.split('-').map(Number);
  return Math.round((Date.UTC(y1, m1 - 1, d1) - Date.UTC(y2, m2 - 1, d2)) / 86_400_000);
}

function toPositiveCentsRemote(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : 0;
}

function centsToAmountRemote(cents: number): number {
  if (!Number.isFinite(cents) || cents === 0) return 0;
  return Math.round(cents) / 100;
}

function normalizeAlnumRemote(value: string): string {
  return normalizeText(value)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripInstallmentAndSplitSuffixRemote(description: string): string {
  return description
    .replace(/\s*\(\d+\/\d+\)\s*$/, '')
    .replace(/\s*\[div\.[^\]]+\]\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function applyCreditCardCycleYmd(
  purchaseYmd: string,
  card: { closing_day: number | null; due_day: number | null } | undefined,
): string {
  if (!card) return purchaseYmd;
  const rawClosing = Number(card.closing_day);
  const rawDue = Number(card.due_day);
  if (!Number.isFinite(rawClosing) || !Number.isFinite(rawDue) || rawClosing < 1 || rawDue < 1) {
    return purchaseYmd;
  }
  const closingDay = Math.min(31, Math.floor(rawClosing));
  const dueDay = Math.min(31, Math.floor(rawDue));
  const [y, m, d] = purchaseYmd.split('-').map(Number);
  let monthOffset = 0;
  if (d > closingDay) monthOffset += 1;
  if (dueDay <= closingDay) monthOffset += 1;
  const targetZero = m - 1 + monthOffset;
  const targetYear = y + Math.floor(targetZero / 12);
  const targetMonth = (((targetZero % 12) + 12) % 12) + 1;
  const clamped = Math.min(dueDay, daysInMonthUtc(targetYear, targetMonth));
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

interface ExpandedRemoteTx {
  id: string;
  sourceId: string;
  amount: number;
  type: TransactionType;
  occDateYmd: string;
  description: string;
  tag_id: string | null;
  card_id: string | null;
  is_recurring: boolean;
  recurring_frequency: RecurringFrequency | null;
  installment_group_id: string | null;
  installment_index: number | null;
  installment_total: number | null;
}

function advanceRecurringYmd(
  baseYmd: string,
  freq: RecurringFrequency,
  step: number,
): string {
  if (step === 0) return baseYmd;
  if (freq === 'daily') return addDaysYmd(baseYmd, step);
  if (freq === 'weekly') return addDaysYmd(baseYmd, step * 7);
  if (freq === 'monthly') return addMonthsClampedYmd(baseYmd, step);
  return addMonthsClampedYmd(baseYmd, step * 12);
}

function expandRecurringRemoteYmd(
  txRows: ReadonlyArray<TransactionDbRow>,
  cards: ReadonlyArray<CreditCardRow>,
  startYmd: string,
  endYmd: string,
  applyCycles = true,
): ExpandedRemoteTx[] {
  const cardMap = new Map(cards.map((c) => [c.id.toLowerCase(), c]));
  const results: ExpandedRemoteTx[] = [];

  for (const tx of txRows) {
    const rawDateYmd = typeof tx.date === 'string' ? tx.date.slice(0, 10) : '';
    if (!isValidYmd(rawDateYmd)) continue;
    const card =
      tx.type === 'credit' && tx.card_id ? cardMap.get(tx.card_id.toLowerCase()) : undefined;
    const baseYmd = applyCycles && tx.type === 'credit' ? applyCreditCardCycleYmd(rawDateYmd, card) : rawDateYmd;
    const amount = Number(tx.amount);
    if (!Number.isFinite(amount) || amount <= 0) continue;

    if (!tx.is_recurring || !tx.recurring_frequency) {
      if (baseYmd >= startYmd && baseYmd <= endYmd) {
        results.push({
          id: tx.id,
          sourceId: tx.id,
          amount,
          type: tx.type,
          occDateYmd: baseYmd,
          description: String(tx.description ?? ''),
          tag_id: tx.tag_id,
          card_id: tx.card_id,
          is_recurring: false,
          recurring_frequency: null,
          installment_group_id: tx.installment_group_id,
          installment_index: tx.installment_index,
          installment_total: tx.installment_total,
        });
      }
      continue;
    }

    const freq = tx.recurring_frequency;
    const isIndefinite = tx.recurring_indefinite !== false;
    const maxCount = isIndefinite ? Number.POSITIVE_INFINITY : Math.max(1, Number(tx.recurring_count) || 1);

    let startStep = 0;
    if (baseYmd < startYmd) {
      const daysDiff = diffDaysYmd(startYmd, baseYmd);
      if (freq === 'daily') startStep = Math.max(0, daysDiff - 1);
      else if (freq === 'weekly') startStep = Math.max(0, Math.floor(daysDiff / 7) - 1);
      else if (freq === 'monthly') {
        const [by, bm] = baseYmd.split('-').map(Number);
        const [sy, sm] = startYmd.split('-').map(Number);
        startStep = Math.max(0, (sy - by) * 12 + (sm - bm) - 1);
      } else {
        const by = Number(baseYmd.slice(0, 4));
        const sy = Number(startYmd.slice(0, 4));
        startStep = Math.max(0, sy - by - 1);
      }
    }

    if (!isIndefinite && startStep >= maxCount) continue;

    let emitted = 0;
    for (let step = startStep; step < maxCount; step += 1) {
      const occYmd = advanceRecurringYmd(baseYmd, freq, step);
      if (occYmd > endYmd) break;
      if (occYmd >= startYmd) {
        results.push({
          id: step === 0 ? tx.id : `${tx.id}__occ_${occYmd}`,
          sourceId: tx.id,
          amount,
          type: tx.type,
          occDateYmd: occYmd,
          description: String(tx.description ?? ''),
          tag_id: tx.tag_id,
          card_id: tx.card_id,
          is_recurring: true,
          recurring_frequency: freq,
          installment_group_id: tx.installment_group_id,
          installment_index: tx.installment_index,
          installment_total: tx.installment_total,
        });
        emitted += 1;
        if (emitted >= 5000) break;
      }
    }
  }

  results.sort((a, b) => a.occDateYmd.localeCompare(b.occDateYmd));
  return results;
}

function calculateOpeningBalanceCentsRemote(
  txRows: ReadonlyArray<TransactionDbRow>,
  cards: ReadonlyArray<CreditCardRow>,
  beforeYmd: string,
): number {
  const cardMap = new Map(cards.map((c) => [c.id.toLowerCase(), c]));
  let totalCents = 0;

  for (const tx of txRows) {
    const rawDateYmd = typeof tx.date === 'string' ? tx.date.slice(0, 10) : '';
    if (!isValidYmd(rawDateYmd)) continue;
    const card =
      tx.type === 'credit' && tx.card_id ? cardMap.get(tx.card_id.toLowerCase()) : undefined;
    const baseYmd = tx.type === 'credit' ? applyCreditCardCycleYmd(rawDateYmd, card) : rawDateYmd;
    if (baseYmd >= beforeYmd) continue;

    const cents = toPositiveCentsRemote(tx.amount);
    if (cents <= 0) continue;
    const delta = tx.type === 'income' ? cents : -cents;

    if (!tx.is_recurring || !tx.recurring_frequency) {
      totalCents += delta;
      continue;
    }

    const isIndefinite = tx.recurring_indefinite !== false;
    const maxCount = isIndefinite ? Number.POSITIVE_INFINITY : Math.max(1, Number(tx.recurring_count) || 1);
    const freq = tx.recurring_frequency;
    const endYmd = addDaysYmd(beforeYmd, -1);

    if (freq === 'daily') {
      const count = Math.min(maxCount, Math.max(0, diffDaysYmd(endYmd, baseYmd)) + 1);
      totalCents += delta * count;
      continue;
    }
    if (freq === 'weekly') {
      const count = Math.min(maxCount, Math.floor(Math.max(0, diffDaysYmd(endYmd, baseYmd)) / 7) + 1);
      totalCents += delta * count;
      continue;
    }

    const limit = Math.min(maxCount, 12_000);
    for (let step = 0; step < limit; step += 1) {
      const occYmd = advanceRecurringYmd(baseYmd, freq, step);
      if (occYmd > endYmd) break;
      totalCents += delta;
    }
  }

  return totalCents;
}

function resolveCardDueDatesRemote(
  card: CreditCardRow,
  startYmd: string,
  endYmd: string,
): Array<{ cardId: string; cardName: string; dueDateYmd: string; dueDay: number }> {
  if (startYmd > endYmd) return [];
  const rawDue = card.due_day == null ? Number.NaN : Number(card.due_day);
  if (!Number.isFinite(rawDue) || rawDue < 1) return [];
  const dueDay = Math.min(31, Math.floor(rawDue));

  const out: Array<{ cardId: string; cardName: string; dueDateYmd: string; dueDay: number }> = [];
  let [y, m] = startYmd.split('-').map(Number);
  const [ey, em] = endYmd.split('-').map(Number);

  while (y < ey || (y === ey && m <= em)) {
    const maxDay = daysInMonthUtc(y, m);
    const clamped = Math.min(dueDay, maxDay);
    const candidate = `${y}-${String(m).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
    if (candidate >= startYmd && candidate <= endYmd) {
      out.push({
        cardId: card.id,
        cardName: card.name.trim(),
        dueDateYmd: candidate,
        dueDay,
      });
    }
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

function parseTagBudgetsConfigRemote(raw: string | null | undefined): Record<string, number> {
  if (!raw || typeof raw !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const cents = toPositiveCentsRemote(v);
      if (cents > 0) out[k] = centsToAmountRemote(cents);
    }
    return out;
  } catch {
    return {};
  }
}

function isSettledBillPaymentRemote(
  billTitle: string,
  kind: 'recurring' | 'card_due' | 'installment',
  cardName: string | undefined,
  settledNonRecurringExpenses: ReadonlyArray<{ normDesc: string; dateYmd: string }>,
  minDateYmd: string,
  maxDateYmd: string,
): boolean {
  const billNorm = normalizeAlnumRemote(billTitle);
  const cardNorm = cardName ? normalizeAlnumRemote(cardName) : '';
  for (const paid of settledNonRecurringExpenses) {
    if (paid.dateYmd < minDateYmd || paid.dateYmd > maxDateYmd) continue;
    if (kind === 'card_due' && cardNorm) {
      if (
        paid.normDesc === cardNorm ||
        paid.normDesc === `fatura ${cardNorm}` ||
        paid.normDesc === `pagamento fatura ${cardNorm}` ||
        (paid.normDesc.includes('fatura') && paid.normDesc.includes(cardNorm))
      ) {
        return true;
      }
    } else if (billNorm) {
      if (
        paid.normDesc === billNorm ||
        paid.normDesc === `pagamento ${billNorm}` ||
        paid.normDesc.includes(billNorm) ||
        (paid.normDesc.length >= 3 && billNorm.includes(paid.normDesc))
      ) {
        return true;
      }
    }
  }
  return false;
}

async function fetchAllActiveTransactionsRemote(
  supabase: SupabaseClient,
  userId: string,
): Promise<TransactionDbRow[]> {
  const collected: TransactionDbRow[] = [];
  for (let page = 0; page < SUMMARY_MAX_PAGES; page += 1) {
    const from = page * SUMMARY_PAGE_SIZE;
    const to = from + SUMMARY_PAGE_SIZE - 1;
    const { data, error } = await supabase
      .from('transactions')
      .select(
        'id, amount, type, date, description, tag_id, card_id, is_recurring, recurring_frequency, recurring_indefinite, recurring_count, installment_group_id, installment_index, installment_total, updated_at',
      )
      .eq('user_id', userId)
      .is('deleted_at', null)
      .order('date', { ascending: true })
      .range(from, to);

    if (error) {
      throw new Error(`Failed to load transactions: ${error.message}`);
    }
    const batch = (data || []) as TransactionDbRow[];
    for (const row of batch) {
      if (typeof row.id === 'string' && (row.id.startsWith('virtual-') || row.id.includes('__occ_'))) {
        continue;
      }
      collected.push(row);
    }
    if (batch.length < SUMMARY_PAGE_SIZE) break;
  }
  return collected;
}

function scoreRemoteBillMatch(queryNorm: string, targetNorm: string): number {
  if (!queryNorm || !targetNorm) return 0;
  if (targetNorm === queryNorm) return 100;
  if (
    queryNorm === `fatura ${targetNorm}` ||
    queryNorm === `fatura do ${targetNorm}` ||
    queryNorm === `fatura da ${targetNorm}` ||
    queryNorm === `cartao ${targetNorm}` ||
    queryNorm === `conta ${targetNorm}` ||
    queryNorm === `conta da ${targetNorm}` ||
    queryNorm === `conta de ${targetNorm}`
  ) {
    return 95;
  }
  if (targetNorm.startsWith(queryNorm)) return 85;
  if (targetNorm.includes(queryNorm)) return 75;
  if (queryNorm.includes(targetNorm) && targetNorm.length >= 3) return 70;

  const qTokens = queryNorm.split(' ').filter((t) => t.length >= 2);
  const tTokens = new Set(targetNorm.split(' ').filter((t) => t.length >= 2));
  if (qTokens.length === 0 || tTokens.size === 0) return 0;
  let hits = 0;
  for (const qt of qTokens) {
    if (tTokens.has(qt)) hits += 1;
  }
  if (hits === 0) return 0;
  return Math.round((hits / Math.max(qTokens.length, tTokens.size)) * 60);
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
    description: 'Parse shorthand or compound natural-language text like "cafe 18,50" or "gastei 32 no uber e 18 na padaria" and insert transactions.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', minLength: 1, maxLength: 500 },
        default_type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
        dry_run: { type: 'boolean', default: false },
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
        default_type: { type: 'string', enum: ['income', 'expense', 'daily', 'savings', 'credit'] },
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
    description: 'Soft-delete transactions by audit_log_id, explicit transaction_ids, or last_batch.',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        audit_log_id: { type: 'string' },
        last_batch: { type: 'boolean', default: false },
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
  {
    name: 'get_safe_to_spend',
    description: 'Compute safe-to-spend daily allowance today and tomorrow after upcoming bills, with optional simulate_spend_today.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        today: { type: 'string', description: 'Optional YYYY-MM-DD' },
        daily_target: { type: 'number', minimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
        simulate_spend_today: { type: 'number', minimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
      },
    },
  },
  {
    name: 'get_spending_breakdown',
    description: 'Summarize monthly spending by top tags (with budget usage), top merchants, over-budget tags, and month-over-month delta.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Optional YYYY-MM' },
        top_limit: { type: 'integer', minimum: 1, maximum: 25, default: 5 },
      },
    },
  },
  {
    name: 'confirm_bill_paid',
    description: 'Match an upcoming/overdue recurring bill, installment, or credit card by bill_query and preview or commit payment.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        bill_query: { type: 'string', minLength: 1, maxLength: MAX_DESCRIPTION_LENGTH },
        amount: { type: 'number', exclusiveMinimum: 0, maximum: MAX_TRANSACTION_AMOUNT },
        date: { type: 'string', description: 'Optional YYYY-MM-DD' },
        dry_run: { type: 'boolean', default: false },
        idempotency_key: { type: 'string', maxLength: MAX_IDEMPOTENCY_KEY_LENGTH },
      },
      required: ['bill_query'],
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

  const supportsDryRun =
    toolName === 'quick_add_text' ||
    toolName === 'import_receipt_text' ||
    toolName === 'import_bank_statement' ||
    toolName === 'confirm_bill_paid';
  if (supportsDryRun && args.dry_run !== undefined && typeof args.dry_run !== 'boolean') {
    return toolResult({ error: 'dry_run must be a boolean' }, true);
  }
  const isDryRun = supportsDryRun && args.dry_run === true;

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

  if (toolName === 'get_safe_to_spend') {
    let refTodayYmd = todayYmd;
    if (args.today !== undefined && args.today !== null && args.today !== '') {
      const parsedToday = parseYmdStrict(args.today);
      if (!parsedToday) {
        return toolResult({ error: 'Invalid today date (expected YYYY-MM-DD)' }, true);
      }
      refTodayYmd = parsedToday;
    }

    let dailyTargetOverride: number | undefined;
    if (args.daily_target !== undefined && args.daily_target !== null) {
      if (
        typeof args.daily_target !== 'number' ||
        !Number.isFinite(args.daily_target) ||
        args.daily_target < 0 ||
        args.daily_target > MAX_TRANSACTION_AMOUNT
      ) {
        return toolResult({ error: 'daily_target must be a finite non-negative number' }, true);
      }
      const roundedTarget = Math.round(args.daily_target * 100) / 100;
      dailyTargetOverride = roundedTarget === 0 ? 0 : roundedTarget;
    }

    let simulateSpendToday: number | undefined;
    if (args.simulate_spend_today !== undefined && args.simulate_spend_today !== null) {
      if (
        typeof args.simulate_spend_today !== 'number' ||
        !Number.isFinite(args.simulate_spend_today) ||
        args.simulate_spend_today < 0 ||
        args.simulate_spend_today > MAX_TRANSACTION_AMOUNT
      ) {
        return toolResult({ error: 'simulate_spend_today must be a finite non-negative number' }, true);
      }
      const roundedSim = Math.round(args.simulate_spend_today * 100) / 100;
      simulateSpendToday = roundedSim === 0 ? 0 : roundedSim;
    }

    const [ctx, txRows, budgetsRes, configRes] = await Promise.all([
      loadUserFinanceContext(supabase, auth.userId),
      fetchAllActiveTransactionsRemote(supabase, auth.userId),
      supabase
        .from('budget_categories')
        .select('id, name, monthly_amount')
        .eq('user_id', auth.userId)
        .is('deleted_at', null),
      supabase
        .from('user_config')
        .select('key, value')
        .eq('user_id', auth.userId)
        .is('deleted_at', null),
    ]);
    if (budgetsRes.error) {
      throw new Error(`Failed to load budget categories: ${budgetsRes.error.message}`);
    }
    if (configRes.error) {
      throw new Error(`Failed to load user config: ${configRes.error.message}`);
    }

    const tagMap = new Map(ctx.tags.map((t) => [t.id, t]));
    const activeTx = txRows.filter((tx) => {
      if (tx.tag_id) {
        const tag = tagMap.get(tx.tag_id);
        if (tag && tag.calc_saldos === false) return false;
      }
      return true;
    });

    const [yearNum, monthNum, dayOfMonth] = refTodayYmd.split('-').map(Number);
    const month = refTodayYmd.slice(0, 7);
    const daysInMonth = daysInMonthUtc(yearNum, monthNum);
    const monthStartKey = `${month}-01`;
    const monthEndKey = `${month}-${String(daysInMonth).padStart(2, '0')}`;
    const daysRemainingInMonth = Math.max(1, daysInMonth - dayOfMonth + 1);
    const daysAfterToday = Math.max(0, daysInMonth - dayOfMonth);

    const configRows = (configRes.data || []) as { key: string; value: string | null }[];
    const divisorRow = configRows.find((r) => r.key === 'daily_divisor');
    const parsedDivisor = divisorRow && divisorRow.value !== null ? Number(divisorRow.value) : 30;
    const dailyDivisor = Number.isFinite(parsedDivisor) && parsedDivisor >= 1 ? parsedDivisor : 30;

    let dailyTargetCents = 0;
    if (dailyTargetOverride !== undefined) {
      dailyTargetCents = Math.max(0, Math.round(dailyTargetOverride * 100));
    } else {
      const budgetRows = (budgetsRes.data || []) as BudgetCategoryRow[];
      if (budgetRows.length > 0) {
        const totalBudgetCents = budgetRows.reduce((sum, cat) => {
          const amt = Number(cat.monthly_amount);
          return sum + (Number.isFinite(amt) ? Math.round(amt * 100) : 0);
        }, 0);
        dailyTargetCents = Math.max(0, Math.round(totalBudgetCents / dailyDivisor));
      }
    }

    const expanded = expandRecurringRemoteYmd(activeTx, ctx.creditCards, monthStartKey, monthEndKey, true);
    const openingBalanceCents = calculateOpeningBalanceCentsRemote(activeTx, ctx.creditCards, monthStartKey);

    const settledNonRecurringExpenses: Array<{ normDesc: string; dateYmd: string }> = [];
    for (const tx of activeTx) {
      if (tx.type === 'expense' && !tx.is_recurring && !tx.installment_group_id) {
        const dk = typeof tx.date === 'string' ? tx.date.slice(0, 10) : '';
        if (dk >= monthStartKey && dk <= refTodayYmd) {
          const normDesc = normalizeAlnumRemote(tx.description ?? '');
          if (normDesc) settledNonRecurringExpenses.push({ normDesc, dateYmd: dk });
        }
      }
    }

    const settledCardIds = new Set<string>();
    for (const card of ctx.creditCards) {
      if (
        isSettledBillPaymentRemote(
          card.name,
          'card_due',
          card.name,
          settledNonRecurringExpenses,
          monthStartKey,
          refTodayYmd,
        )
      ) {
        settledCardIds.add(card.id);
      }
    }

    const upcomingItems: Array<{
      id: string;
      sourceId: string;
      kind: 'recurring' | 'card_due' | 'installment';
      title: string;
      cardId?: string;
      cardName?: string;
      dueDateKey: string;
      amountCents: number;
    }> = [];
    const rolledIntoStatementIds = new Set<string>();

    for (const card of ctx.creditCards) {
      const cardDues = resolveCardDueDatesRemote(card, refTodayYmd, monthEndKey);
      for (const occ of cardDues) {
        let statementCents = 0;
        for (const tx of expanded) {
          if (tx.type !== 'credit' || tx.card_id !== occ.cardId) continue;
          if (tx.occDateYmd !== occ.dueDateYmd) continue;
          const c = toPositiveCentsRemote(tx.amount);
          if (c <= 0) continue;
          statementCents += c;
          rolledIntoStatementIds.add(tx.id);
        }
        if (statementCents > 0) {
          upcomingItems.push({
            id: `card_due__${occ.cardId}__${occ.dueDateYmd}`,
            sourceId: occ.cardId,
            kind: 'card_due',
            title: occ.cardName,
            cardId: occ.cardId,
            cardName: occ.cardName,
            dueDateKey: occ.dueDateYmd,
            amountCents: statementCents,
          });
        }
      }
    }

    for (const tx of expanded) {
      if (tx.type !== 'expense' && tx.type !== 'credit') continue;
      if (rolledIntoStatementIds.has(tx.id)) continue;
      if (tx.occDateYmd < refTodayYmd || tx.occDateYmd > monthEndKey) continue;
      const cents = toPositiveCentsRemote(tx.amount);
      if (cents <= 0) continue;

      const rawIdx = tx.installment_index == null ? Number.NaN : Number(tx.installment_index);
      const rawTotal = tx.installment_total == null ? Number.NaN : Number(tx.installment_total);
      const hasValidInstallments =
        Number.isFinite(rawIdx) && Number.isFinite(rawTotal) && Math.floor(rawIdx) >= 1 && Math.floor(rawTotal) >= 2;
      const isInstallment = Boolean(tx.installment_group_id) || hasValidInstallments;
      const isRecurring = Boolean(tx.is_recurring && tx.recurring_frequency);
      if (!isInstallment && !isRecurring) continue;

      const rawDesc = tx.description.trim();
      const title = isInstallment ? stripInstallmentAndSplitSuffixRemote(rawDesc) || rawDesc : rawDesc;
      if (!title) continue;

      upcomingItems.push({
        id: tx.id,
        sourceId: tx.sourceId,
        kind: isInstallment ? 'installment' : 'recurring',
        title,
        cardId: tx.card_id ?? undefined,
        dueDateKey: tx.occDateYmd,
        amountCents: cents,
      });
    }

    let upcomingBillsRemainingCents = 0;
    const upcomingUnpaidTodayIds = new Set<string>();
    for (const bill of upcomingItems) {
      const settled = isSettledBillPaymentRemote(
        bill.title,
        bill.kind,
        bill.cardName,
        settledNonRecurringExpenses,
        monthStartKey,
        refTodayYmd,
      );
      if (settled) continue;
      upcomingBillsRemainingCents += bill.amountCents;
      if (bill.dueDateKey === refTodayYmd) {
        upcomingUnpaidTodayIds.add(bill.sourceId || bill.id);
        if (bill.kind === 'card_due' && bill.cardId) {
          upcomingUnpaidTodayIds.add(`card_due:${bill.cardId}`);
        }
      }
    }

    let spentTodayCents = 0;
    let spentBeforeTodayDailyCents = 0;
    let scheduledFutureDailyCents = 0;
    let monthIncomeCents = 0;
    let monthSavingsCents = 0;
    let settledNonDailyOutflowsCents = 0;

    for (const tx of expanded) {
      if (tx.occDateYmd < monthStartKey || tx.occDateYmd > monthEndKey) continue;
      const cents = toPositiveCentsRemote(tx.amount);
      if (cents <= 0) continue;

      if (tx.type === 'income') {
        monthIncomeCents += cents;
      } else if (tx.type === 'savings') {
        monthSavingsCents += cents;
      } else if (tx.type === 'daily') {
        if (tx.occDateYmd === refTodayYmd) {
          spentTodayCents += cents;
        } else if (tx.occDateYmd < refTodayYmd) {
          spentBeforeTodayDailyCents += cents;
        } else {
          scheduledFutureDailyCents += cents;
        }
      } else if (tx.type === 'expense' || tx.type === 'credit') {
        if (tx.occDateYmd <= refTodayYmd) {
          if (tx.type === 'credit' && tx.card_id && settledCardIds.has(tx.card_id)) {
            continue;
          }
          if (tx.type === 'expense' && (tx.is_recurring || Boolean(tx.installment_group_id))) {
            const rawTitle = tx.description.trim();
            const billTitle = tx.installment_group_id
              ? stripInstallmentAndSplitSuffixRemote(rawTitle) || rawTitle
              : rawTitle;
            if (
              isSettledBillPaymentRemote(
                billTitle,
                tx.installment_group_id ? 'installment' : 'recurring',
                undefined,
                settledNonRecurringExpenses,
                monthStartKey,
                refTodayYmd,
              )
            ) {
              continue;
            }
          }
        }

        if (tx.occDateYmd < refTodayYmd) {
          settledNonDailyOutflowsCents += cents;
        } else if (tx.occDateYmd === refTodayYmd) {
          const isInUpcomingToday =
            upcomingUnpaidTodayIds.has(tx.sourceId) ||
            upcomingUnpaidTodayIds.has(tx.id) ||
            (tx.type === 'credit' && tx.card_id && upcomingUnpaidTodayIds.has(`card_due:${tx.card_id}`));
          if (!isInUpcomingToday) {
            settledNonDailyOutflowsCents += cents;
          }
        } else if (tx.type === 'expense' && !tx.is_recurring && !tx.installment_group_id) {
          upcomingBillsRemainingCents += cents;
        }
      }
    }

    const cashPoolBeforeTodayCents =
      openingBalanceCents +
      monthIncomeCents -
      monthSavingsCents -
      settledNonDailyOutflowsCents -
      upcomingBillsRemainingCents -
      spentBeforeTodayDailyCents -
      scheduledFutureDailyCents;

    const hasCashflowContext = monthIncomeCents > 0 || openingBalanceCents > 0;
    const monthlyDailyTargetCents = dailyTargetCents * daysInMonth;
    const budgetPoolBeforeTodayCents = Math.min(
      daysRemainingInMonth * dailyTargetCents,
      monthlyDailyTargetCents - spentBeforeTodayDailyCents - scheduledFutureDailyCents,
    );

    let poolBeforeTodayCents = 0;
    if (dailyTargetCents > 0 && hasCashflowContext) {
      poolBeforeTodayCents = Math.min(budgetPoolBeforeTodayCents, cashPoolBeforeTodayCents);
    } else if (dailyTargetCents > 0) {
      poolBeforeTodayCents = budgetPoolBeforeTodayCents;
    } else if (hasCashflowContext) {
      poolBeforeTodayCents = cashPoolBeforeTodayCents;
    }

    const todayGrossAllowanceCents = Math.max(0, Math.floor(poolBeforeTodayCents / daysRemainingInMonth));
    const safeToSpendTodayCents = Math.max(0, todayGrossAllowanceCents - spentTodayCents);
    const remainingPoolAfterTodayCents = poolBeforeTodayCents - spentTodayCents;
    const safeToSpendTomorrowCents =
      daysAfterToday > 0
        ? Math.max(0, Math.floor(remainingPoolAfterTodayCents / daysAfterToday))
        : dailyTargetCents;

    let simulatedTomorrowAllowance: number | undefined;
    if (simulateSpendToday !== undefined) {
      const simCents = Math.max(0, Math.round(simulateSpendToday * 100));
      simulatedTomorrowAllowance =
        daysAfterToday > 0
          ? centsToAmountRemote(Math.max(0, Math.floor((remainingPoolAfterTodayCents - simCents) / daysAfterToday)))
          : centsToAmountRemote(dailyTargetCents);
    }

    let status: 'on_track' | 'caution' | 'over_budget' | 'no_target';
    if (dailyTargetCents === 0 && !hasCashflowContext) {
      status = 'no_target';
    } else if (remainingPoolAfterTodayCents <= 0 || safeToSpendTodayCents <= 0) {
      status = 'over_budget';
    } else if (dailyTargetCents > 0 && safeToSpendTodayCents < Math.round(dailyTargetCents * 0.5)) {
      status = 'caution';
    } else {
      status = 'on_track';
    }

    return toolResult({
      ok: true,
      today: refTodayYmd,
      month,
      days_remaining_in_month: daysRemainingInMonth,
      spent_today: centsToAmountRemote(spentTodayCents),
      daily_target: centsToAmountRemote(dailyTargetCents),
      upcoming_bills_remaining: centsToAmountRemote(upcomingBillsRemainingCents),
      safe_to_spend_today: centsToAmountRemote(safeToSpendTodayCents),
      safe_to_spend_tomorrow: centsToAmountRemote(safeToSpendTomorrowCents),
      ...(simulatedTomorrowAllowance !== undefined
        ? { simulated_tomorrow_allowance: simulatedTomorrowAllowance }
        : {}),
      status,
    });
  }

  if (toolName === 'get_spending_breakdown') {
    let targetMonth = todayYmd.slice(0, 7);
    if (args.month !== undefined && args.month !== null && args.month !== '') {
      if (typeof args.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(args.month.trim())) {
        return toolResult({ error: 'month must be in YYYY-MM format' }, true);
      }
      targetMonth = args.month.trim();
    }

    let topLimit = 5;
    if (args.top_limit !== undefined && args.top_limit !== null) {
      if (
        typeof args.top_limit !== 'number' ||
        !Number.isInteger(args.top_limit) ||
        args.top_limit < 1 ||
        args.top_limit > 25
      ) {
        return toolResult({ error: 'top_limit must be an integer between 1 and 25' }, true);
      }
      topLimit = args.top_limit;
    }

    const [ctx, txRows, configRes] = await Promise.all([
      loadUserFinanceContext(supabase, auth.userId),
      fetchAllActiveTransactionsRemote(supabase, auth.userId),
      supabase
        .from('user_config')
        .select('key, value')
        .eq('user_id', auth.userId)
        .is('deleted_at', null),
    ]);
    if (configRes.error) {
      throw new Error(`Failed to load user config: ${configRes.error.message}`);
    }

    const [yearNum, monthNum] = targetMonth.split('-').map(Number);
    const monthStartKey = `${targetMonth}-01`;
    const monthEndKey = `${targetMonth}-${String(daysInMonthUtc(yearNum, monthNum)).padStart(2, '0')}`;

    const prevYear = monthNum === 1 ? yearNum - 1 : yearNum;
    const prevMonthNum = monthNum === 1 ? 12 : monthNum - 1;
    const prevMonth = `${prevYear}-${String(prevMonthNum).padStart(2, '0')}`;
    const prevStartKey = `${prevMonth}-01`;
    const prevEndKey = `${prevMonth}-${String(daysInMonthUtc(prevYear, prevMonthNum)).padStart(2, '0')}`;

    const currentExpanded = expandRecurringRemoteYmd(txRows, ctx.creditCards, monthStartKey, monthEndKey, true);
    const prevExpanded = expandRecurringRemoteYmd(txRows, ctx.creditCards, prevStartKey, prevEndKey, true);

    const configRows = (configRes.data || []) as { key: string; value: string | null }[];
    const budgetsRow = configRows.find((r) => r.key === 'tag_budgets_v1');
    const budgetsByTagId = parseTagBudgetsConfigRemote(budgetsRow?.value);

    const tagMap = new Map(ctx.tags.map((t) => [t.id, t]));
    let totalSpentCents = 0;
    let prevSpentCents = 0;

    const tagBuckets = new Map<
      string,
      { tagId: string | null; tagName: string; color: string | null; cents: number; count: number }
    >();
    const merchantBuckets = new Map<
      string,
      { merchant: string; cents: number; count: number }
    >();

    for (const tx of currentExpanded) {
      if (tx.type !== 'expense' && tx.type !== 'daily' && tx.type !== 'credit') continue;
      if (tx.occDateYmd.slice(0, 7) !== targetMonth) continue;
      const cents = toPositiveCentsRemote(tx.amount);
      if (cents <= 0) continue;

      totalSpentCents += cents;

      const matchedTag = tx.tag_id ? tagMap.get(tx.tag_id) ?? null : null;
      const tagKey = matchedTag ? `tag:${matchedTag.id}` : '__untagged__';
      const existingTag = tagBuckets.get(tagKey);
      if (existingTag) {
        existingTag.cents += cents;
        existingTag.count += 1;
      } else {
        tagBuckets.set(tagKey, {
          tagId: matchedTag?.id ?? null,
          tagName: matchedTag?.name ?? 'Sem tag',
          color: matchedTag?.color ?? null,
          cents,
          count: 1,
        });
      }

      const baseMerchant = stripInstallmentAndSplitSuffixRemote(tx.description) || 'Compra';
      const merchantKey = normalizeText(baseMerchant) || 'compra';
      const existingMerchant = merchantBuckets.get(merchantKey);
      if (existingMerchant) {
        existingMerchant.cents += cents;
        existingMerchant.count += 1;
      } else {
        merchantBuckets.set(merchantKey, {
          merchant: baseMerchant,
          cents,
          count: 1,
        });
      }
    }

    for (const tx of prevExpanded) {
      if (tx.type !== 'expense' && tx.type !== 'daily' && tx.type !== 'credit') continue;
      if (tx.occDateYmd.slice(0, 7) !== prevMonth) continue;
      const cents = toPositiveCentsRemote(tx.amount);
      if (cents <= 0) continue;
      prevSpentCents += cents;
    }

    const deltaPercent =
      prevSpentCents > 0
        ? Math.round(((totalSpentCents - prevSpentCents) / prevSpentCents) * 1000) / 10
        : null;

    const isWarningSpend = (spentCents: number, capCents: number): boolean =>
      spentCents <= Number.MAX_SAFE_INTEGER / 5 && capCents <= Number.MAX_SAFE_INTEGER / 4
        ? spentCents * 5 >= capCents * 4
        : spentCents / capCents >= 0.8;

    const allTagItems = Array.from(tagBuckets.values())
      .map((bucket) => {
        const cap =
          bucket.tagId && Object.hasOwn(budgetsByTagId, bucket.tagId)
            ? budgetsByTagId[bucket.tagId]
            : undefined;
        const capCents = cap ? Math.round(cap * 100) : 0;
        const usagePercent = capCents > 0 ? Math.round((bucket.cents / capCents) * 1000) / 10 : null;
        let budgetStatus: 'under' | 'warning' | 'over' | null = null;
        if (capCents > 0 && Number.isSafeInteger(capCents)) {
          if (bucket.cents > capCents) budgetStatus = 'over';
          else if (isWarningSpend(bucket.cents, capCents)) budgetStatus = 'warning';
          else budgetStatus = 'under';
        }
        return {
          tag_id: bucket.tagId,
          tag_name: bucket.tagName,
          color: bucket.color,
          amount: centsToAmountRemote(bucket.cents),
          share_percent:
            totalSpentCents > 0 ? Math.round((bucket.cents / totalSpentCents) * 1000) / 10 : 0,
          transaction_count: bucket.count,
          monthly_budget: capCents > 0 && Number.isSafeInteger(capCents) ? centsToAmountRemote(capCents) : null,
          budget_usage_percent: usagePercent,
          budget_status: budgetStatus,
        };
      })
      .sort((a, b) => {
        if (b.amount !== a.amount) return b.amount - a.amount;
        return a.tag_name.localeCompare(b.tag_name);
      });

    const topMerchants = Array.from(merchantBuckets.values())
      .map((m) => ({
        merchant: m.merchant,
        amount: centsToAmountRemote(m.cents),
        share_percent:
          totalSpentCents > 0 ? Math.round((m.cents / totalSpentCents) * 1000) / 10 : 0,
        transaction_count: m.count,
      }))
      .sort((a, b) => {
        if (b.amount !== a.amount) return b.amount - a.amount;
        return a.merchant.localeCompare(b.merchant);
      })
      .slice(0, topLimit);

    const overBudgetTags: Array<{
      tag_id: string;
      tag_name: string;
      monthly_budget: number;
      spent_amount: number;
      over_amount: number;
      budget_usage_percent: number;
    }> = [];
    for (const [tagId, cap] of Object.entries(budgetsByTagId)) {
      const capCents = Math.round(cap * 100);
      if (!Number.isSafeInteger(capCents) || capCents <= 0) continue;
      const tag = tagMap.get(tagId);
      if (!tag) continue;
      const bucket = tagBuckets.get(`tag:${tagId}`);
      const spentCents = bucket?.cents ?? 0;
      if (spentCents > capCents) {
        overBudgetTags.push({
          tag_id: tagId,
          tag_name: tag.name,
          monthly_budget: centsToAmountRemote(capCents),
          spent_amount: centsToAmountRemote(spentCents),
          over_amount: centsToAmountRemote(spentCents - capCents),
          budget_usage_percent: Math.round((spentCents / capCents) * 1000) / 10,
        });
      }
    }
    overBudgetTags.sort((a, b) => b.over_amount - a.over_amount);

    return toolResult({
      ok: true,
      month: targetMonth,
      total_spent: centsToAmountRemote(totalSpentCents),
      previous_month_spent: centsToAmountRemote(prevSpentCents),
      delta_percent: deltaPercent,
      top_tags: allTagItems.slice(0, topLimit),
      top_merchants: topMerchants,
      over_budget_tags: overBudgetTags,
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

      const parsedItems = parseQuickTextItems(rawText, { todayYmd, defaultType });
      if (parsedItems.length === 0) {
        return toolResult({ error: 'Could not parse amount and description from text' }, true);
      }

      const createdIds: string[] = [];
      const rows: Record<string, unknown>[] = [];
      const parsedPayload: Record<string, unknown>[] = [];

      for (const parsed of parsedItems) {
        const resolved = resolveTagAndCard(
          {
            description: parsed.description,
            type: parsed.type,
            tagName: parsed.suggestedTagName,
            cardName: parsed.suggestedCardName,
          },
          ctx,
        );

        const tagId = coerceNullableUuid(resolved.tagId);
        const cardId = resolved.resolvedType === 'credit' ? coerceNullableUuid(resolved.cardId) : null;

        if (parsed.recurring) {
          const recurringCount = parsed.recurring.indefinite ? null : parsed.recurring.count;
          parsedPayload.push({
            amount: parsed.amount,
            description: parsed.description,
            date: parsed.dateYmd,
            type: resolved.resolvedType,
            installments: null,
            recurring: {
              frequency: parsed.recurring.frequency,
              indefinite: parsed.recurring.indefinite,
              count: recurringCount,
            },
            split: null,
            tag_id: tagId,
            tag_name: resolved.tagName,
            card_id: cardId,
            card_name: resolved.cardName,
          });

          const id = crypto.randomUUID();
          createdIds.push(id);
          rows.push({
            id,
            user_id: auth.userId,
            amount: parsed.amount,
            type: resolved.resolvedType,
            date: `${parsed.dateYmd}T12:00:00.000Z`,
            description: parsed.description,
            tag_id: tagId,
            card_id: cardId,
            is_recurring: true,
            recurring_frequency: parsed.recurring.frequency,
            recurring_indefinite: parsed.recurring.indefinite,
            recurring_count: recurringCount,
            installment_group_id: null,
            installment_index: null,
            installment_total: null,
            updated_at: nowIso,
            deleted_at: null,
          });
        } else if (parsed.split) {
          const totalCents = Math.round(parsed.amount * 100);
          const people = parsed.split.peopleCount;
          const baseCents = Math.floor(totalCents / people);
          const remainder = totalCents - baseCents * people;
          const userShareCents = baseCents + remainder;
          if (userShareCents <= 0) {
            return toolResult({ error: 'Split share must be at least 0.01' }, true);
          }

          const userShare = userShareCents / 100;
          const othersTotal = (totalCents - userShareCents) / 100;
          const splitNote = `[div. 1/${people} de ${formatBrl(parsed.amount)}]`;
          const maxBase = Math.max(1, MAX_DESCRIPTION_LENGTH - splitNote.length - 1);
          const splitDescription = `${parsed.description.slice(0, maxBase).trim()} ${splitNote}`.trim();

          const hasSplitInstallments = Boolean(
            parsed.installments && parsed.installments >= MIN_INSTALLMENTS,
          );
          if (hasSplitInstallments && userShareCents < parsed.installments!) {
            return toolResult(
              {
                error: `amount is too small to split into ${parsed.installments} installments of at least 0.01`,
              },
              true,
            );
          }

          parsedPayload.push({
            amount: userShare,
            total_amount: parsed.amount,
            description: splitDescription,
            date: parsed.dateYmd,
            type: resolved.resolvedType,
            installments: hasSplitInstallments ? parsed.installments : null,
            recurring: null,
            split: {
              mode: parsed.split.mode,
              people_count: people,
              total_amount: parsed.amount,
              user_share: userShare,
              others_total: othersTotal,
              note: splitNote,
            },
            tag_id: tagId,
            tag_name: resolved.tagName,
            card_id: cardId,
            card_name: resolved.cardName,
          });

          if (hasSplitInstallments) {
            const groupId = crypto.randomUUID();
            const parts = buildInstallments({
              totalAmount: userShare,
              installments: parsed.installments!,
              amountMode: 'total',
              startDateYmd: parsed.dateYmd,
              description: splitDescription,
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
                tag_id: tagId,
                card_id: cardId,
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
              amount: userShare,
              type: resolved.resolvedType,
              date: `${parsed.dateYmd}T12:00:00.000Z`,
              description: splitDescription,
              tag_id: tagId,
              card_id: cardId,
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
        } else if (parsed.installments && parsed.installments >= MIN_INSTALLMENTS) {
          if (Math.round(parsed.amount * 100) < parsed.installments) {
            return toolResult(
              { error: `amount is too small to split into ${parsed.installments} installments of at least 0.01` },
              true,
            );
          }

          parsedPayload.push({
            amount: parsed.amount,
            description: parsed.description,
            date: parsed.dateYmd,
            type: resolved.resolvedType,
            installments: parsed.installments,
            recurring: null,
            split: null,
            tag_id: tagId,
            tag_name: resolved.tagName,
            card_id: cardId,
            card_name: resolved.cardName,
          });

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
              tag_id: tagId,
              card_id: cardId,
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
          parsedPayload.push({
            amount: parsed.amount,
            description: parsed.description,
            date: parsed.dateYmd,
            type: resolved.resolvedType,
            installments: parsed.installments,
            recurring: null,
            split: null,
            tag_id: tagId,
            tag_name: resolved.tagName,
            card_id: cardId,
            card_name: resolved.cardName,
          });

          const id = crypto.randomUUID();
          createdIds.push(id);
          rows.push({
            id,
            user_id: auth.userId,
            amount: parsed.amount,
            type: resolved.resolvedType,
            date: `${parsed.dateYmd}T12:00:00.000Z`,
            description: parsed.description,
            tag_id: tagId,
            card_id: cardId,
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

      const firstItem = parsedItems[0];
      const mode =
        parsedItems.length > 1
          ? 'compound'
          : firstItem.recurring
            ? 'recurring'
            : firstItem.split
              ? firstItem.installments && firstItem.installments >= MIN_INSTALLMENTS
                ? 'split_installment'
                : 'split'
              : firstItem.installments && firstItem.installments >= MIN_INSTALLMENTS
                ? 'installment'
                : 'single';

      if (isDryRun) {
        return toolResult({
          ok: true,
          dry_run: true,
          mode,
          parsed: parsedPayload[0],
          parsed_items: parsedPayload,
          items: parsedPayload,
        });
      }

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const { error } = await supabase.from('transactions').insert(rows);
      if (error) {
        console.error('[prumo-mcp] quick_add_text error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to insert quick transaction');
      }
      mutationCommitted = true;

      const summary = {
        ok: true,
        dry_run: false,
        mode,
        created_count: rows.length,
        parsed: parsedPayload[0],
        parsed_items: parsedPayload,
        items: parsedPayload,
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

      const rawDefaultOutflowType =
        args.default_type !== undefined && args.default_type !== null && args.default_type !== ''
          ? args.default_type
          : args.default_outflow_type;
      const defaultOutflowType =
        rawDefaultOutflowType !== undefined && rawDefaultOutflowType !== null && rawDefaultOutflowType !== ''
          ? parseStrictType(rawDefaultOutflowType)
          : 'daily';
      if (!defaultOutflowType) return toolResult({ error: 'Invalid default_type' }, true);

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
      const txId = coerceNullableUuid(args.transaction_id ?? args.id);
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
      const rawLastBatch = args.last_batch;
      if (rawLastBatch !== undefined && typeof rawLastBatch !== 'boolean') {
        return toolResult({ error: 'last_batch must be a boolean' }, true);
      }
      const auditLogIdArg = validateOptionalStringArg(args.audit_log_id, 'audit_log_id');
      if (auditLogIdArg.error) return toolResult({ error: auditLogIdArg.error }, true);
      let auditLogId = coerceNullableUuid(auditLogIdArg.value);
      const rawIdsArg = args.transaction_ids !== undefined ? args.transaction_ids : args.ids;
      const rawIds = Array.isArray(rawIdsArg) ? rawIdsArg : [];

      if (rawIdsArg !== undefined && !Array.isArray(rawIdsArg)) {
        return toolResult({ error: 'transaction_ids must be an array of UUID strings' }, true);
      }
      if (rawLastBatch !== true && !auditLogId && rawIds.length === 0) {
        return toolResult({ error: 'Provide audit_log_id, transaction_ids, or last_batch: true' }, true);
      }

      let targetIds: string[] = [];
      if (rawLastBatch === true) {
        const { data: recentLogs, error: recentErr } = await supabase
          .from('mcp_audit_log')
          .select('id, transaction_ids, status, created_at')
          .eq('user_id', auth.userId)
          .eq('status', 'ok')
          .order('created_at', { ascending: false })
          .limit(20);

        if (recentErr) {
          console.error('[prumo-mcp] undo_transactions last_batch lookup error:', sanitizeForLogs(recentErr.message, secretsToRedact));
          return toolResult({ error: 'Failed to load recent audit log entries' }, true);
        }
        const candidateLog = ((recentLogs || []) as { id: unknown; transaction_ids?: unknown }[]).find(
          (row) => Array.isArray(row.transaction_ids) && row.transaction_ids.length > 0,
        );
        if (!candidateLog) {
          return toolResult({ error: 'No recent MCP batch available to undo' }, true);
        }
        auditLogId = String(candidateLog.id);
        targetIds = (candidateLog.transaction_ids as unknown[]).map((id) => String(id));
      } else if (auditLogId) {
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

    if (toolName === 'confirm_bill_paid') {
      const billQuery = typeof args.bill_query === 'string' ? args.bill_query.trim() : '';
      if (!billQuery || billQuery.length > MAX_DESCRIPTION_LENGTH) {
        return toolResult({ error: `bill_query is required (1..${MAX_DESCRIPTION_LENGTH} chars)` }, true);
      }

      const queryNorm = normalizeAlnumRemote(billQuery);
      if (!queryNorm) {
        return toolResult({ error: 'bill_query must contain searchable characters' }, true);
      }

      const paymentDateYmd = parseYmdStrict(args.date, todayYmd);
      if (!paymentDateYmd) {
        return toolResult({ error: 'Invalid date (expected YYYY-MM-DD)' }, true);
      }

      let overrideAmount: number | undefined;
      if (args.amount !== undefined && args.amount !== null) {
        if (
          typeof args.amount !== 'number' ||
          !Number.isFinite(args.amount) ||
          args.amount <= 0 ||
          args.amount > MAX_TRANSACTION_AMOUNT
        ) {
          return toolResult({ error: 'amount must be a positive finite number' }, true);
        }
        overrideAmount = Math.round(args.amount * 100) / 100;
        if (overrideAmount <= 0) {
          return toolResult({ error: 'amount must be greater than zero' }, true);
        }
      }

      const txRows = await fetchAllActiveTransactionsRemote(supabase, auth.userId);
      const windowStartYmd = addDaysYmd(paymentDateYmd, -30);
      const windowEndYmd = addDaysYmd(paymentDateYmd, 45);

      const settledNonRecurringExpenses: Array<{ normDesc: string; dateYmd: string }> = [];
      for (const tx of txRows) {
        if (tx.type === 'expense' && !tx.is_recurring && !tx.installment_group_id) {
          const dk = typeof tx.date === 'string' ? tx.date.slice(0, 10) : '';
          if (dk) {
            const normDesc = normalizeAlnumRemote(tx.description ?? '');
            if (normDesc) settledNonRecurringExpenses.push({ normDesc, dateYmd: dk });
          }
        }
      }

      const expanded = expandRecurringRemoteYmd(txRows, ctx.creditCards, windowStartYmd, windowEndYmd, true);

      interface RemoteBillCandidate {
        kind: 'recurring' | 'card_due' | 'installment';
        title: string;
        dueDate: string;
        status: 'overdue' | 'due_today' | 'upcoming';
        daysUntil: number;
        expectedAmount: number;
        sourceId: string;
        cardId: string | null;
        tagId: string | null;
        paymentDescription: string;
        score: number;
      }

      const candidates: RemoteBillCandidate[] = [];

      // 1. Active credit cards
      for (const card of ctx.creditCards) {
        const score = scoreRemoteBillMatch(queryNorm, normalizeAlnumRemote(card.name));
        if (score <= 0) continue;

        const cardDueWindow = resolveCardDueDatesRemote(card, windowStartYmd, windowEndYmd);
        let chosenDueKey = paymentDateYmd;
        let chosenDaysUntil = 0;
        let statementCents = 0;

        if (cardDueWindow.length > 0) {
          const scoredDues = cardDueWindow.map((occ) => {
            let sumCents = 0;
            for (const tx of expanded) {
              if (tx.type !== 'credit' || tx.card_id !== card.id) continue;
              if (tx.occDateYmd !== occ.dueDateYmd) continue;
              sumCents += toPositiveCentsRemote(tx.amount);
            }
            const daysUntil = diffDaysYmd(occ.dueDateYmd, paymentDateYmd);
            return { occ, sumCents, daysUntil };
          });

          scoredDues.sort((a, b) => {
            const aHasBal = a.sumCents > 0 ? 0 : 1;
            const bHasBal = b.sumCents > 0 ? 0 : 1;
            if (aHasBal !== bHasBal) return aHasBal - bHasBal;
            const absDiff = Math.abs(a.daysUntil) - Math.abs(b.daysUntil);
            if (absDiff !== 0) return absDiff;
            return b.daysUntil - a.daysUntil;
          });

          const best = scoredDues[0];
          chosenDueKey = best.occ.dueDateYmd;
          chosenDaysUntil = best.daysUntil;
          statementCents = best.sumCents;
        }

        candidates.push({
          kind: 'card_due',
          title: card.name,
          dueDate: chosenDueKey,
          status: chosenDaysUntil < 0 ? 'overdue' : chosenDaysUntil === 0 ? 'due_today' : 'upcoming',
          daysUntil: chosenDaysUntil,
          expectedAmount: centsToAmountRemote(statementCents),
          sourceId: card.id,
          cardId: card.id,
          tagId: null,
          paymentDescription: `Fatura ${card.name}`,
          score,
        });
      }

      // 2. Recurring bills & installments in window
      const matchedSourceIds = new Set<string>();
      const occCandidatesBySource = new Map<
        string,
        Array<{
          kind: 'recurring' | 'installment';
          title: string;
          dueDateKey: string;
          daysUntil: number;
          cents: number;
          sourceId: string;
          tagId: string | null;
          cardId: string | null;
          score: number;
          alreadySettled: boolean;
        }>
      >();

      for (const tx of expanded) {
        if (tx.type !== 'expense' && tx.type !== 'credit') continue;
        const isInstallment =
          Boolean(tx.installment_group_id) ||
          (tx.installment_index != null && tx.installment_total != null);
        const isRecurring = Boolean(tx.is_recurring && tx.recurring_frequency);
        if (!isInstallment && !isRecurring) continue;
        if (isInstallment && tx.type === 'credit' && tx.card_id) continue;

        const rawTitle = tx.description.trim();
        const title = isInstallment ? stripInstallmentAndSplitSuffixRemote(rawTitle) || rawTitle : rawTitle;
        const score = scoreRemoteBillMatch(queryNorm, normalizeAlnumRemote(title));
        if (score <= 0) continue;

        const dueDateKey = tx.occDateYmd;
        const daysUntil = diffDaysYmd(dueDateKey, paymentDateYmd);
        const cents = toPositiveCentsRemote(tx.amount);
        if (cents <= 0) continue;

        const monthPrefix = dueDateKey.slice(0, 7);
        const alreadySettled = isSettledBillPaymentRemote(
          title,
          isInstallment ? 'installment' : 'recurring',
          undefined,
          settledNonRecurringExpenses,
          `${monthPrefix}-01`,
          `${monthPrefix}-31`,
        );

        const list = occCandidatesBySource.get(tx.sourceId) ?? [];
        list.push({
          kind: isInstallment ? 'installment' : 'recurring',
          title,
          dueDateKey,
          daysUntil,
          cents,
          sourceId: tx.sourceId,
          tagId: tx.tag_id ? tx.tag_id : null,
          cardId: tx.card_id ?? null,
          score,
          alreadySettled,
        });
        occCandidatesBySource.set(tx.sourceId, list);
        matchedSourceIds.add(tx.sourceId);
      }

      for (const occs of occCandidatesBySource.values()) {
        occs.sort((a, b) => {
          if (a.alreadySettled !== b.alreadySettled) return a.alreadySettled ? 1 : -1;
          const absDiff = Math.abs(a.daysUntil) - Math.abs(b.daysUntil);
          if (absDiff !== 0) return absDiff;
          return b.daysUntil - a.daysUntil;
        });
        const best = occs[0];
        candidates.push({
          kind: best.kind,
          title: best.title,
          dueDate: best.dueDateKey,
          status: best.daysUntil < 0 ? 'overdue' : best.daysUntil === 0 ? 'due_today' : 'upcoming',
          daysUntil: best.daysUntil,
          expectedAmount: centsToAmountRemote(best.cents),
          sourceId: best.sourceId,
          cardId: best.cardId,
          tagId: best.tagId,
          paymentDescription: best.title,
          score: best.score,
        });
      }

      // 3. Fallback: base recurring expense templates outside the 30/45d window
      for (const tx of txRows) {
        if (!tx.is_recurring || tx.type !== 'expense' || matchedSourceIds.has(tx.id)) continue;
        const title = String(tx.description ?? '').trim();
        const score = scoreRemoteBillMatch(queryNorm, normalizeAlnumRemote(title));
        if (score <= 0) continue;
        const cents = toPositiveCentsRemote(tx.amount);
        if (cents <= 0) continue;
        const rawDk = typeof tx.date === 'string' ? tx.date.slice(0, 10) : '';
        const dueDateKey = isValidYmd(rawDk) ? rawDk : paymentDateYmd;
        const daysUntil = diffDaysYmd(dueDateKey, paymentDateYmd);
        candidates.push({
          kind: 'recurring',
          title,
          dueDate: dueDateKey,
          status: daysUntil < 0 ? 'overdue' : daysUntil === 0 ? 'due_today' : 'upcoming',
          daysUntil,
          expectedAmount: centsToAmountRemote(cents),
          sourceId: tx.id,
          cardId: null,
          tagId: tx.tag_id ? tx.tag_id : null,
          paymentDescription: title,
          score,
        });
      }

      if (candidates.length === 0) {
        return toolResult({ error: `No matching recurring bill or credit card found for "${billQuery}"` }, true);
      }

      candidates.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        const absDiff = Math.abs(a.daysUntil) - Math.abs(b.daysUntil);
        if (absDiff !== 0) return absDiff;
        return b.daysUntil - a.daysUntil;
      });

      const matched = candidates[0];
      const paymentAmount = overrideAmount ?? matched.expectedAmount;
      if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
        return toolResult(
          { error: `Matched "${matched.title}" has amount 0; provide an explicit positive amount` },
          true,
        );
      }

      const activeMatchedTag = matched.tagId
        ? ctx.tags.find((t) => t.id === matched.tagId)
        : undefined;
      const resolved = activeMatchedTag
        ? {
            tagId: activeMatchedTag.id,
            tagName: activeMatchedTag.name,
          }
        : resolveTagAndCard({ description: matched.paymentDescription, type: 'expense' }, ctx);

      const finalTagId = coerceNullableUuid(resolved.tagId);
      const matchedBillPayload = {
        kind: matched.kind,
        title: matched.title,
        due_date: matched.dueDate,
        status: matched.status,
        days_until: matched.daysUntil,
        expected_amount: matched.expectedAmount,
        source_id: matched.sourceId,
        card_id: matched.cardId,
        tag_id: activeMatchedTag ? activeMatchedTag.id : null,
      };
      const paymentPayload = {
        amount: paymentAmount,
        date: paymentDateYmd,
        type: 'expense' as const,
        description: matched.paymentDescription,
        tag_id: finalTagId,
        card_id: null,
      };

      if (isDryRun) {
        return toolResult({
          ok: true,
          dry_run: true,
          matched_bill: matchedBillPayload,
          payment: paymentPayload,
        });
      }

      const blocked = await acquireIdempotency();
      if (blocked) return blocked;

      const txId = crypto.randomUUID();
      const { error } = await supabase.from('transactions').insert({
        id: txId,
        user_id: auth.userId,
        amount: paymentAmount,
        type: 'expense',
        date: `${paymentDateYmd}T12:00:00.000Z`,
        description: matched.paymentDescription,
        tag_id: finalTagId,
        card_id: null,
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

      if (error) {
        console.error('[prumo-mcp] confirm_bill_paid error:', sanitizeForLogs(error.message, secretsToRedact));
        return await failAfterClaim('Failed to record bill payment');
      }
      mutationCommitted = true;

      const summary = {
        ok: true,
        dry_run: false,
        matched_bill: matchedBillPayload,
        payment: paymentPayload,
      };
      const auditId = await finalizeAudit(summary, [txId]);
      return toolResult({
        ...summary,
        transaction: {
          id: txId,
          ...paymentPayload,
          tag_name: resolved.tagName,
          card_name: null,
        },
        transaction_ids: [txId],
        audit_log_id: auditId,
        replayed: false,
      });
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

  const scopeSet = new Set<McpScope>();
  if (Array.isArray(tokenRow.scopes)) {
    for (const s of tokenRow.scopes) {
      if (s === 'transactions:read' || s === 'read') scopeSet.add('transactions:read');
      else if (s === 'transactions:write' || s === 'write') scopeSet.add('transactions:write');
    }
  }
  const scopes = Array.from(scopeSet);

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
