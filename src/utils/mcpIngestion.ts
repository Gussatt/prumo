import type { CreditCard, Tag, Transaction } from '../db/db';
import type { KeywordEntry } from './autoTag';
import {
  BankImportError,
  buildBankImportPreview,
  parseBankStatement,
  type BankImportErrorCode,
  type DuplicateReason,
  type StatementFormat,
  type StatementKind,
} from './bankImport';
import { MAX_SPLIT_PEOPLE, MIN_SPLIT_PEOPLE } from './billSplit';
import { getDateKey, parseDateKey } from './dateKey';
import { parsePastedReceiptText, type ReceiptParseContext } from './receiptTextParser';
import { parseSearchFilters } from './searchFilterParser';
import {
  parseAiReceiptResponse,
  parseFlexibleAmount,
  parseQuickTextPurchase,
  resolveTagAndCard,
  type ExtractedPurchaseItem,
} from './telegramReceipt';
import { searchTransactions, type TransactionSearchHit } from './transactionSearch';

export interface McpIngestionContext {
  todayYmd: string;
  defaultType?: Transaction['type'];
  tags: Tag[];
  tagKeywords: KeywordEntry[];
  creditCards: CreditCard[];
  existingTransactions?: Transaction[];
  importedRefs?: ReadonlySet<string>;
}

export interface McpQuickTextRecurring {
  frequency: 'daily' | 'weekly' | 'monthly' | 'yearly';
  indefinite: boolean;
  count: number | null;
}

export interface McpQuickTextSplit {
  mode: 'equal';
  peopleCount: number;
}

export interface McpQuickTextResult {
  amount: number;
  description: string;
  dateYmd: string;
  type: Transaction['type'];
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  installments: number | null;
  recurring: McpQuickTextRecurring | null;
  split: McpQuickTextSplit | null;
  rawText: string;
}

export interface McpReceiptCandidate {
  amount: number;
  description: string;
  dateYmd: string;
  type: Transaction['type'];
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  installments: number | null;
}

export interface McpReceiptParseResult {
  items: McpReceiptCandidate[];
  source: 'json' | 'single_receipt' | 'multiline_text';
  truncated: boolean;
  skippedLines: number;
}

export interface McpBankStatementOptions {
  cardId?: string | null;
  defaultType?: Transaction['type'];
  fromDate?: string;
  toDate?: string;
  includeDuplicates?: boolean;
  limit?: number;
}

export interface McpBankStatementItem {
  externalRef: string | null;
  dateYmd: string;
  amount: number;
  description: string;
  type: Transaction['type'];
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  isDuplicate: boolean;
  duplicateReason: DuplicateReason | null;
}

export type McpBankStatementErrorCode = BankImportErrorCode | 'invalid_date';

export type McpBankStatementResult =
  | {
      ok: true;
      format: StatementFormat;
      statementKind: StatementKind;
      bankHint: string;
      totalParsed: number;
      duplicateCount: number;
      skippedByDate: number;
      truncated: boolean;
      items: McpBankStatementItem[];
    }
  | {
      ok: false;
      code: McpBankStatementErrorCode;
      error: string;
    };

export interface McpTransactionQueryParams {
  query?: string;
  fromDate?: string;
  toDate?: string;
  type?: Transaction['type'];
  tagId?: string;
  cardId?: string;
  limit?: number;
}

export type McpTransactionQueryResult =
  | {
      ok: true;
      hits: TransactionSearchHit[];
      totalMatched: number;
      truncated: boolean;
    }
  | {
      ok: false;
      error: string;
      hits: [];
      totalMatched: 0;
      truncated: false;
    };

const MAX_RECEIPT_ITEMS = 25;
const DEFAULT_STATEMENT_LIMIT = 200;
const MAX_STATEMENT_LIMIT = 200;
const DEFAULT_QUERY_LIMIT = 50;
const MAX_QUERY_LIMIT = 100;
const MAX_RECURRING_COUNT = 360;

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeProtoKey(key: string): boolean {
  return Boolean(key) && !FORBIDDEN_PROTO_KEYS.has(key);
}

function isValidDateKey(ymd: unknown): ymd is string {
  if (typeof ymd !== 'string') return false;
  return !Number.isNaN(parseDateKey(ymd).getTime());
}

function isValidPositiveMoney(amount: unknown): amount is number {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return false;
  }
  const cents = Math.round(amount * 100);
  return Number.isSafeInteger(cents) && cents > 0;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

interface SanitizedContext {
  todayYmd: string;
  defaultType: Transaction['type'];
  activeTags: Tag[];
  tagMap: Map<string, Tag>;
  activeKeywords: KeywordEntry[];
  activeCards: CreditCard[];
  cardMap: Map<string, CreditCard>;
  activeTransactions: Transaction[];
}

function isDeletedFlag(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  return Boolean(value);
}

function sanitizeContext(ctx: McpIngestionContext): SanitizedContext {
  const tagMap = new Map<string, Tag>();
  const activeTags: Tag[] = [];
  for (const tag of ctx.tags ?? []) {
    if (!tag || isDeletedFlag(tag.deletedAt) || !tag.id || !isSafeProtoKey(tag.id)) continue;
    if (!tagMap.has(tag.id)) {
      tagMap.set(tag.id, tag);
      activeTags.push(tag);
    }
  }

  const activeKeywords: KeywordEntry[] = [];
  for (const kw of ctx.tagKeywords ?? []) {
    if (!kw || !kw.tagId || !isSafeProtoKey(kw.tagId) || !tagMap.has(kw.tagId)) continue;
    if (typeof kw.keyword !== 'string' || !kw.keyword.trim()) continue;
    activeKeywords.push(kw);
  }

  const cardMap = new Map<string, CreditCard>();
  const activeCards: CreditCard[] = [];
  for (const card of ctx.creditCards ?? []) {
    if (!card || isDeletedFlag(card.deletedAt) || !card.id || !isSafeProtoKey(card.id)) continue;
    if (!cardMap.has(card.id)) {
      cardMap.set(card.id, card);
      activeCards.push(card);
    }
  }

  const activeTransactions: Transaction[] = [];
  for (const tx of ctx.existingTransactions ?? []) {
    if (!tx || isDeletedFlag(tx.deletedAt)) continue;
    const trimmedId = typeof tx.id === 'string' ? tx.id.trim() : '';
    if (!trimmedId || trimmedId.startsWith('virtual-') || trimmedId.includes('__occ_')) continue;
    if (!isSafeProtoKey(trimmedId)) continue;
    activeTransactions.push(tx);
  }

  return {
    todayYmd: ctx.todayYmd,
    defaultType: ctx.defaultType ?? 'daily',
    activeTags,
    tagMap,
    activeKeywords,
    activeCards,
    cardMap,
    activeTransactions,
  };
}

function normalizeForLineCheck(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const RECURRING_PATTERNS: {
  re: RegExp;
  frequency: McpQuickTextRecurring['frequency'];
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

const ISO_DATE_CUE_RE = /(?:^|\s)(?:(?:em|no\s+dia|dia|on)\s+)?(\d{4}-\d{2}-\d{2})(?=\s|$)/gi;
const BR_FULL_DATE_CUE_RE =
  /(?:^|\s)(?:(?:em|no\s+dia|dia|on)\s+)?(\d{2})\/(\d{2})\/(\d{4})(?=\s|$)/gi;
const BR_SHORT_DATE_CUE_RE =
  /(?:^|\s)(?:(?:em|no\s+dia|dia|on)\s+)?(\d{2})\/(\d{2})(?=\s|$)/gi;

function extractQuickTextDate(
  raw: string,
  todayYmd: string,
): { cleanedText: string; dateYmd: string } {
  const stripMatch = (input: string, index: number, length: number): string =>
    `${input.slice(0, index)} ${input.slice(index + length)}`;

  ISO_DATE_CUE_RE.lastIndex = 0;
  for (let match = ISO_DATE_CUE_RE.exec(raw); match !== null; match = ISO_DATE_CUE_RE.exec(raw)) {
    const candidate = match[1];
    if (isValidDateKey(candidate)) {
      return {
        cleanedText: stripMatch(raw, match.index, match[0].length),
        dateYmd: candidate,
      };
    }
  }

  BR_FULL_DATE_CUE_RE.lastIndex = 0;
  for (
    let match = BR_FULL_DATE_CUE_RE.exec(raw);
    match !== null;
    match = BR_FULL_DATE_CUE_RE.exec(raw)
  ) {
    const candidate = `${match[3]}-${match[2]}-${match[1]}`;
    if (isValidDateKey(candidate)) {
      return {
        cleanedText: stripMatch(raw, match.index, match[0].length),
        dateYmd: candidate,
      };
    }
  }

  const fallbackYear = todayYmd.slice(0, 4);
  BR_SHORT_DATE_CUE_RE.lastIndex = 0;
  for (
    let match = BR_SHORT_DATE_CUE_RE.exec(raw);
    match !== null;
    match = BR_SHORT_DATE_CUE_RE.exec(raw)
  ) {
    const beforeToken = raw.slice(0, match.index).trimEnd();
    if (/\bparcela$/i.test(beforeToken)) continue;
    const candidate = `${fallbackYear}-${match[2]}-${match[1]}`;
    if (isValidDateKey(candidate)) {
      return {
        cleanedText: stripMatch(raw, match.index, match[0].length),
        dateYmd: candidate,
      };
    }
  }

  return { cleanedText: raw, dateYmd: todayYmd };
}

function extractQuickTextCues(
  raw: string,
  todayYmd: string,
): {
  cleanedText: string;
  dateYmd: string;
  recurring: McpQuickTextRecurring | null;
  split: McpQuickTextSplit | null;
} {
  let working = raw;
  let recurring: McpQuickTextRecurring | null = null;
  let split: McpQuickTextSplit | null = null;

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

  const dateExtracted = extractQuickTextDate(working, todayYmd);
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

const LEADING_VERB_RE = /^(?:gastei|paguei|comprei|recebi|transferi|spent|paid|bought)\b\s*/i;
const LEADING_PREP_ALWAYS_RE = /^(?:no|na|nos|nas|em|com|para|pro|pra|at|on|in|for|with)\b\s+/i;
const LEADING_PREP_GENITIVE_RE = /^(?:de|do|da|dos|das)\b\s+/i;
const TRAILING_PREP_RE = /\s+\b(?:no|na|nos|nas|em|de|do|da|dos|das|com|para|pro|pra|at|on|in|for|with)$/i;

function cleanQuickTextDescription(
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
  const verbMatch = working.match(LEADING_VERB_RE);
  if (verbMatch) {
    const rest = working.slice(verbMatch[0].length).trim();
    if (!rest) return '';
    working = rest;
    hadLeadingVerb = true;
  }

  for (let i = 0; i < 2; i += 1) {
    const alwaysPrep = working.match(LEADING_PREP_ALWAYS_RE);
    if (alwaysPrep) {
      const rest = working.slice(alwaysPrep[0].length).trim();
      if (!rest) return '';
      working = rest;
      continue;
    }
    if (hadLeadingVerb || amountWasBeforeRemainingText) {
      const genitivePrep = working.match(LEADING_PREP_GENITIVE_RE);
      if (genitivePrep) {
        const rest = working.slice(genitivePrep[0].length).trim();
        if (!rest) return '';
        working = rest;
        continue;
      }
    }
    break;
  }

  const trailingMatch = working.match(TRAILING_PREP_RE);
  if (trailingMatch) {
    const trimmed = working.slice(0, working.length - trailingMatch[0].length).trim();
    if (trimmed) {
      working = trimmed;
    }
  }

  working = working.replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '').trim();
  if (!working) return '';
  return working.charAt(0).toUpperCase() + working.slice(1);
}

function wasAmountBeforeRemainingText(safeText: string, amount: number): boolean {
  const firstAlpha = safeText.search(/[A-Za-zÀ-ÿ]/);
  const firstAmountMatch = safeText.match(
    /(?:^|\s)(?:R\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$)/i,
  );
  if (!firstAmountMatch || firstAmountMatch.index === undefined) return false;
  const firstAmount = parseFlexibleAmount(firstAmountMatch[1]);
  if (firstAmount === null || Math.abs(firstAmount - amount) > 0.001) return false;
  if (firstAlpha < 0) return true;
  const leadSlice = safeText.slice(0, firstAmountMatch.index).trim();
  return firstAmountMatch.index <= firstAlpha || LEADING_VERB_RE.test(leadSlice);
}

function parseSingleMcpQuickText(
  text: string,
  safeCtx: SanitizedContext,
  rawOriginal: string,
): McpQuickTextResult | null {
  const normalized = text.trim().normalize('NFC');
  if (!normalized || normalized.startsWith('/')) return null;

  const { cleanedText, dateYmd, recurring, split } = extractQuickTextCues(
    normalized,
    safeCtx.todayYmd,
  );
  if (!cleanedText) return null;

  // Guard against upstream parseFlexibleAmount treating "0.004" as Brazilian thousands ("4")
  const safeText = cleanedText.replace(
    /(^|\s)(R\$\s*)?(0\.\d{3,})(?=\s|$)/gi,
    (_full, ws: string, prefix: string | undefined, num: string) => {
      const value = Number(num);
      const rounded = Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
      return `${ws}${prefix ?? ''}${rounded.toFixed(2)}`;
    },
  );

  const parsed = parseQuickTextPurchase(safeText, {
    todayYmd: dateYmd,
    defaultType: safeCtx.defaultType,
  });
  if (!parsed) return null;
  if (!isValidDateKey(parsed.date) || !isValidPositiveMoney(parsed.amount)) {
    return null;
  }

  const amountBeforeText = wasAmountBeforeRemainingText(safeText, parsed.amount);
  const cleanedDescription = cleanQuickTextDescription(parsed.description, amountBeforeText);
  if (!cleanedDescription) return null;

  const cleanedParsed: ExtractedPurchaseItem = {
    ...parsed,
    description: cleanedDescription,
  };

  const resolved = resolveTagAndCard(cleanedParsed, {
    tags: safeCtx.activeTags,
    tagKeywords: safeCtx.activeKeywords,
    creditCards: safeCtx.activeCards,
  });

  const resolvedType = resolved.resolvedType;
  const cardId = resolvedType === 'credit' ? resolved.cardId : null;
  const cardName = resolvedType === 'credit' ? resolved.cardName : null;

  return {
    amount: Math.round(cleanedParsed.amount * 100) / 100,
    description: cleanedParsed.description,
    dateYmd: cleanedParsed.date,
    type: resolvedType,
    tagId: resolved.tagId,
    tagName: resolved.tagName,
    cardId,
    cardName,
    installments: cleanedParsed.installments ?? null,
    recurring,
    split,
    rawText: rawOriginal,
  };
}

export function parseMcpQuickText(
  text: string,
  ctx: McpIngestionContext,
): McpQuickTextResult | null {
  if (typeof text !== 'string') return null;
  const rawTrimmed = text.trim();
  if (!rawTrimmed || rawTrimmed.startsWith('/')) return null;

  const safeCtx = sanitizeContext(ctx);
  if (!isValidDateKey(safeCtx.todayYmd)) return null;

  return parseSingleMcpQuickText(rawTrimmed, safeCtx, rawTrimmed);
}

const COMPOUND_CLAUSE_SEP_RE = /(?:\r?\n+|;\s*|,\s+(?:(?:e|and)\s+)?|\s+(?:e|and)\s+)/gi;
const MAX_COMPOUND_QUICK_ITEMS = 25;
const INVALID_MONEY_CLAUSE_RE =
  /(?:^|\s)(?:R\$\s*[+-]?\d|0[.,]0+\d*|0(?:[.,]0+)?|-\d+(?:[.,]\d+)?|NaN|Infinity)(?=\s|$)/i;

export function parseMcpQuickTextItems(
  text: string,
  ctx: McpIngestionContext,
): McpQuickTextResult[] {
  if (typeof text !== 'string') return [];
  const rawTrimmed = text.trim();
  if (!rawTrimmed || rawTrimmed.startsWith('/')) return [];

  const safeCtx = sanitizeContext(ctx);
  if (!isValidDateKey(safeCtx.todayYmd)) return [];

  const normalized = rawTrimmed.normalize('NFC');
  const parts: string[] = [];
  const seps: string[] = [];
  let lastIdx = 0;

  COMPOUND_CLAUSE_SEP_RE.lastIndex = 0;
  for (
    let match = COMPOUND_CLAUSE_SEP_RE.exec(normalized);
    match !== null;
    match = COMPOUND_CLAUSE_SEP_RE.exec(normalized)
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
      const currentParsed = current
        ? parseSingleMcpQuickText(current, safeCtx, current)
        : null;
      if (!currentParsed) {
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
      const lastParsed = parseSingleMcpQuickText(current, safeCtx, current);
      if (lastParsed) {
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
      const results: McpQuickTextResult[] = [];
      let allValid = true;
      for (const clause of mergedClauses.slice(0, MAX_COMPOUND_QUICK_ITEMS)) {
        const parsedClause = parseSingleMcpQuickText(clause, safeCtx, clause);
        if (!parsedClause) {
          allValid = false;
          break;
        }
        results.push(parsedClause);
      }
      if (allValid && results.length >= 2) {
        return results;
      }
    }
  }

  const single = parseSingleMcpQuickText(normalized, safeCtx, rawTrimmed);
  return single ? [single] : [];
}

const SUMMARY_LINE_RE =
  /^(?:sub[\s-]*total|total(?:\s+(?:geral|a\s+pagar|liquido|bruto|compra|nota|itens))?|troco|desconto(?:s)?|acrescimo(?:s)?|saldo(?:\s+(?:anterior|inicial|final|atual|disponivel|bloqueado|do\s+dia))?|valor\s+(?:total|a\s+pagar|recebido|pago)|dinheiro|forma\s+de\s+pagamento|pago\s+em)(?:\b|\s|:|-|$)/i;

const METADATA_LINE_RE =
  /^(?:cnpj|cpf|cep|tel(?:efone)?|fone|celular|nfc-?e|nf-?e|sat|coo|ccf|protocolo|chave(?:\s+de\s+acesso)?|i\.?e\.?|i\.?m\.?|insc(?:ricao)?\.?\s+(?:estadual|municipal)|data(?:\s+emissao)?(?:\s*:|\s+\d)|hora(?:\s*:|\s+\d)|emissao(?:\s*:|\s+\d)|operador\s*:|pdv\s*:|caixa\s*:)(?:\b|\s|:|-|$)/i;

const ADDRESS_LINE_RE =
  /^(?:rua|av\.?|avenida|alameda|travessa|rod\.?|rodovia|estrada|praca)\s+[^,\n]+,\s*\d+(?:\s|$)/i;

const PRICE_HINT_RE = /r\$|\d+[.,]\d{2}(?!\d)/i;

function isSummaryReceiptLine(line: string): boolean {
  const cleaned = normalizeForLineCheck(line.replace(/^[\s•*–—-]+/, ''));
  if (!cleaned) return false;
  return SUMMARY_LINE_RE.test(cleaned);
}

function isMetadataReceiptLine(line: string): boolean {
  const cleaned = normalizeForLineCheck(line.replace(/^[\s•*–—-]+/, ''));
  if (!cleaned) return false;
  if (METADATA_LINE_RE.test(cleaned)) return true;
  if (ADDRESS_LINE_RE.test(cleaned) && !PRICE_HINT_RE.test(cleaned)) return true;
  return false;
}

function stripReceiptLinePrefix(line: string): string {
  return line
    .trim()
    .replace(/^(?:[•*–—]+\s*|-\s+|\d{1,2}[.)]\s+(?=[A-Za-zÀ-ÿ]))/, '')
    .trim();
}

function extractRawJsonItemsArray(rawText: string): unknown[] | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  const tryParseObject = (input: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(input);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
    return null;
  };

  let obj = tryParseObject(candidate);
  if (!obj) {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      obj = tryParseObject(candidate.slice(start, end + 1));
    }
  }

  if (!obj || !Object.hasOwn(obj, 'items') || !Array.isArray(obj.items)) return null;
  return obj.items;
}

function toReceiptCandidate(
  item: ExtractedPurchaseItem,
  ctx: SanitizedContext,
): McpReceiptCandidate | null {
  if (!isValidDateKey(item.date) || !isValidPositiveMoney(item.amount)) {
    return null;
  }

  // Keep explicit income entries as income so a stray suggestedCardName never flips them to credit
  const safeItem: ExtractedPurchaseItem =
    item.type === 'income' ? { ...item, suggestedCardName: null } : item;

  const resolved = resolveTagAndCard(safeItem, {
    tags: ctx.activeTags,
    tagKeywords: ctx.activeKeywords,
    creditCards: ctx.activeCards,
  });

  const resolvedType = resolved.resolvedType;
  const cardId = resolvedType === 'credit' ? resolved.cardId : null;
  const cardName = resolvedType === 'credit' ? resolved.cardName : null;

  return {
    amount: Math.round(item.amount * 100) / 100,
    description: item.description,
    dateYmd: item.date,
    type: resolvedType,
    tagId: resolved.tagId,
    tagName: resolved.tagName,
    cardId,
    cardName,
    installments: item.installments ?? null,
  };
}

function fromParsedCandidate(
  candidate: McpReceiptCandidate,
  ctx: SanitizedContext,
): McpReceiptCandidate | null {
  if (!isValidDateKey(candidate.dateYmd) || !isValidPositiveMoney(candidate.amount)) {
    return null;
  }
  const tagId = candidate.tagId && ctx.tagMap.has(candidate.tagId) ? candidate.tagId : null;
  const tagName = tagId ? (ctx.tagMap.get(tagId)?.name ?? null) : null;
  const rawCardId =
    candidate.type === 'credit' && candidate.cardId && ctx.cardMap.has(candidate.cardId)
      ? candidate.cardId
      : null;
  const cardName = rawCardId ? (ctx.cardMap.get(rawCardId)?.name ?? null) : null;

  return {
    amount: Math.round(candidate.amount * 100) / 100,
    description: candidate.description,
    dateYmd: candidate.dateYmd,
    type: candidate.type,
    tagId,
    tagName,
    cardId: rawCardId,
    cardName,
    installments: candidate.installments ?? null,
  };
}

export function parseMcpReceiptText(
  rawText: string,
  ctx: McpIngestionContext,
): McpReceiptParseResult {
  const safeCtx = sanitizeContext(ctx);
  if (typeof rawText !== 'string' || !rawText.trim() || !isValidDateKey(safeCtx.todayYmd)) {
    return {
      items: [],
      source: 'single_receipt',
      truncated: false,
      skippedLines: 0,
    };
  }

  const trimmed = rawText.normalize('NFC').trim();
  const parserCtx: ReceiptParseContext = {
    todayYmd: safeCtx.todayYmd,
    defaultType: safeCtx.defaultType,
    tags: safeCtx.activeTags,
    tagKeywords: safeCtx.activeKeywords,
    creditCards: safeCtx.activeCards,
  };

  // 1. JSON payload matching parseAiReceiptResponse (supports multi-item arrays)
  if (trimmed.includes('{') && trimmed.includes('"items"')) {
    const rawItemsArray = extractRawJsonItemsArray(trimmed);
    if (rawItemsArray !== null) {
      let jsonForParser = trimmed;
      let needsSanitize = false;
      const sanitizedItems = rawItemsArray.map((rawEntry) => {
        if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
          return rawEntry;
        }
        const entry = rawEntry as Record<string, unknown>;
        if (typeof entry.amount === 'string' && /^\s*(?:R\$\s*)?0\.\d{3,}\s*$/i.test(entry.amount)) {
          needsSanitize = true;
          const rounded = Math.round(Number(entry.amount.replace(/R\$/gi, '').trim()) * 100) / 100;
          return { ...entry, amount: rounded };
        }
        return rawEntry;
      });
      if (needsSanitize) {
        jsonForParser = JSON.stringify({ items: sanitizedItems });
      }

      const aiParsed = parseAiReceiptResponse(jsonForParser, {
        todayYmd: safeCtx.todayYmd,
        defaultType: safeCtx.defaultType,
      });

      const candidates: McpReceiptCandidate[] = [];
      for (const entry of aiParsed.items) {
        if (candidates.length >= MAX_RECEIPT_ITEMS) break;
        const candidate = toReceiptCandidate(entry, safeCtx);
        if (candidate) {
          candidates.push(candidate);
        }
      }

      let validTotalInRaw = 0;
      if (candidates.length >= MAX_RECEIPT_ITEMS && rawItemsArray.length > MAX_RECEIPT_ITEMS) {
        for (const rawEntry of rawItemsArray) {
          if (!rawEntry || typeof rawEntry !== 'object') continue;
          const rawAmt = (rawEntry as Record<string, unknown>).amount;
          const amt =
            typeof rawAmt === 'string' && /^\s*(?:R\$\s*)?0\.\d{3,}\s*$/i.test(rawAmt)
              ? Math.round(Number(rawAmt.replace(/R\$/gi, '').trim()) * 100) / 100
              : parseFlexibleAmount(rawAmt);
          if (amt !== null && isValidPositiveMoney(amt)) {
            validTotalInRaw += 1;
            if (validTotalInRaw > MAX_RECEIPT_ITEMS) break;
          }
        }
      }

      return {
        items: candidates,
        source: 'json',
        truncated: validTotalInRaw > MAX_RECEIPT_ITEMS,
        skippedLines: 0,
      };
    }
  }

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  // 2. Single-line input: do not skip summary lines when the whole input is a single line
  if (nonEmptyLines.length <= 1) {
    const parsedSingle = parsePastedReceiptText(trimmed, parserCtx);
    const candidate = parsedSingle ? fromParsedCandidate(parsedSingle, safeCtx) : null;
    return {
      items: candidate ? [candidate] : [],
      source: 'single_receipt',
      truncated: false,
      skippedLines: candidate ? 0 : 1,
    };
  }

  // 3. Multi-line text: try whole-text notification parse and line-by-line parse
  const wholeParsed = parsePastedReceiptText(trimmed, parserCtx);
  const wholeCandidate = wholeParsed ? fromParsedCandidate(wholeParsed, safeCtx) : null;

  const lineItems: McpReceiptCandidate[] = [];
  let skippedLines = 0;
  let hadSummaryLine = false;
  let truncated = false;

  for (const rawLine of nonEmptyLines) {
    if (isSummaryReceiptLine(rawLine)) {
      hadSummaryLine = true;
      skippedLines += 1;
      continue;
    }

    if (isMetadataReceiptLine(rawLine)) {
      skippedLines += 1;
      continue;
    }

    const cleanedLine = stripReceiptLinePrefix(rawLine);
    if (!cleanedLine) {
      skippedLines += 1;
      continue;
    }

    const lineParsed = parsePastedReceiptText(cleanedLine, parserCtx);
    const candidate = lineParsed ? fromParsedCandidate(lineParsed, safeCtx) : null;
    if (!candidate) {
      skippedLines += 1;
      continue;
    }

    if (lineItems.length >= MAX_RECEIPT_ITEMS) {
      truncated = true;
      break;
    }
    lineItems.push(candidate);
  }

  if (lineItems.length >= 2) {
    return {
      items: lineItems,
      source: 'multiline_text',
      truncated,
      skippedLines,
    };
  }

  if (lineItems.length === 1) {
    if (!wholeCandidate || hadSummaryLine) {
      return {
        items: lineItems,
        source: 'multiline_text',
        truncated: false,
        skippedLines,
      };
    }

    const wholeIsRicherNotification =
      wholeCandidate.cardId !== null ||
      wholeCandidate.dateYmd !== safeCtx.todayYmd ||
      wholeCandidate.type !== lineItems[0].type;

    if (wholeIsRicherNotification) {
      return {
        items: [wholeCandidate],
        source: 'single_receipt',
        truncated: false,
        skippedLines: 0,
      };
    }

    return {
      items: lineItems,
      source: 'multiline_text',
      truncated: false,
      skippedLines,
    };
  }

  if (wholeCandidate) {
    return {
      items: [wholeCandidate],
      source: 'single_receipt',
      truncated: false,
      skippedLines: 0,
    };
  }

  return {
    items: [],
    source: 'multiline_text',
    truncated: false,
    skippedLines,
  };
}

export function parseMcpBankStatement(
  rawText: string,
  ctx: McpIngestionContext,
  options?: McpBankStatementOptions,
): McpBankStatementResult {
  const safeCtx = sanitizeContext(ctx);

  if (options?.fromDate !== undefined && !isValidDateKey(options.fromDate)) {
    return {
      ok: false,
      code: 'invalid_date',
      error: `Invalid fromDate "${String(options.fromDate)}"; expected YYYY-MM-DD.`,
    };
  }
  if (options?.toDate !== undefined && !isValidDateKey(options.toDate)) {
    return {
      ok: false,
      code: 'invalid_date',
      error: `Invalid toDate "${String(options.toDate)}"; expected YYYY-MM-DD.`,
    };
  }
  if (options?.fromDate && options?.toDate && options.fromDate > options.toDate) {
    return {
      ok: false,
      code: 'invalid_date',
      error: `Invalid date range: fromDate "${options.fromDate}" is after toDate "${options.toDate}".`,
    };
  }

  let parsed;
  try {
    parsed = parseBankStatement(rawText);
  } catch (err) {
    if (err instanceof BankImportError) {
      return {
        ok: false,
        code: err.code,
        error: err.message,
      };
    }
    throw err;
  }

  const defaultOutflowType = options?.defaultType ?? safeCtx.defaultType;
  const preview = buildBankImportPreview(parsed, {
    existingTransactions: safeCtx.activeTransactions,
    tags: safeCtx.activeTags,
    tagKeywords: safeCtx.activeKeywords,
    creditCards: safeCtx.activeCards,
    defaultOutflowType,
  });

  const fromDate = options?.fromDate;
  const toDate = options?.toDate;
  const includeDuplicates = options?.includeDuplicates === true;
  const limit = clampInt(options?.limit, DEFAULT_STATEMENT_LIMIT, 1, MAX_STATEMENT_LIMIT);

  const hasCardOverride = options !== undefined && 'cardId' in options && options.cardId !== undefined;
  const overrideCardId =
    hasCardOverride &&
    typeof options.cardId === 'string' &&
    isSafeProtoKey(options.cardId) &&
    safeCtx.cardMap.has(options.cardId)
      ? options.cardId
      : null;

  let skippedByDate = 0;
  let duplicateCount = 0;
  const matchedItems: McpBankStatementItem[] = [];

  for (const item of preview.items) {
    if (!isValidDateKey(item.dateYmd) || !isValidPositiveMoney(item.amount)) {
      skippedByDate += 1;
      continue;
    }

    if (fromDate && item.dateYmd < fromDate) {
      skippedByDate += 1;
      continue;
    }
    if (toDate && item.dateYmd > toDate) {
      skippedByDate += 1;
      continue;
    }

    const externalRef = item.externalId && isSafeProtoKey(item.externalId) ? item.externalId : null;
    let isDuplicate = item.isDuplicate;
    let duplicateReason = item.duplicateReason;

    if (!isDuplicate && externalRef && ctx.importedRefs?.has(externalRef)) {
      isDuplicate = true;
      duplicateReason = 'external_id';
    }

    if (isDuplicate) {
      duplicateCount += 1;
      if (!includeDuplicates) {
        continue;
      }
    }

    let finalType = item.type;
    let finalCardId: string | null = null;
    if (hasCardOverride) {
      if (options?.cardId === null) {
        finalCardId = null;
      } else if (overrideCardId) {
        if (finalType === 'credit') {
          finalCardId = overrideCardId;
        } else if (
          finalType !== 'income' &&
          options?.defaultType === undefined
        ) {
          finalType = 'credit';
          finalCardId = overrideCardId;
        }
      }
    } else if (finalType === 'credit' && item.cardId && safeCtx.cardMap.has(item.cardId)) {
      finalCardId = item.cardId;
    }

    if (finalType !== 'credit') {
      finalCardId = null;
    }

    const tagId = item.tagId && safeCtx.tagMap.has(item.tagId) ? item.tagId : null;
    const tagName = tagId ? (safeCtx.tagMap.get(tagId)?.name ?? null) : null;

    matchedItems.push({
      externalRef,
      dateYmd: item.dateYmd,
      amount: Math.round(item.amount * 100) / 100,
      description: item.description,
      type: finalType,
      tagId,
      tagName,
      cardId: finalCardId,
      isDuplicate,
      duplicateReason,
    });
  }

  const truncated = matchedItems.length > limit;
  const items = matchedItems.slice(0, limit);

  return {
    ok: true,
    format: parsed.format,
    statementKind: parsed.statementKind,
    bankHint: parsed.bankHint,
    totalParsed: parsed.rows.length,
    duplicateCount,
    skippedByDate,
    truncated,
    items,
  };
}

export function queryMcpTransactions(
  params: McpTransactionQueryParams & { offset?: number },
  ctx: McpIngestionContext,
): McpTransactionQueryResult {
  if (params.fromDate !== undefined && !isValidDateKey(params.fromDate)) {
    return {
      ok: false,
      error: `Invalid fromDate "${String(params.fromDate)}"; expected YYYY-MM-DD.`,
      hits: [],
      totalMatched: 0,
      truncated: false,
    };
  }
  if (params.toDate !== undefined && !isValidDateKey(params.toDate)) {
    return {
      ok: false,
      error: `Invalid toDate "${String(params.toDate)}"; expected YYYY-MM-DD.`,
      hits: [],
      totalMatched: 0,
      truncated: false,
    };
  }
  if (params.fromDate && params.toDate && params.fromDate > params.toDate) {
    return {
      ok: false,
      error: `Invalid date range: fromDate "${params.fromDate}" is after toDate "${params.toDate}".`,
      hits: [],
      totalMatched: 0,
      truncated: false,
    };
  }

  const safeCtx = sanitizeContext(ctx);
  const limit = clampInt(params.limit, DEFAULT_QUERY_LIMIT, 1, MAX_QUERY_LIMIT);
  const offset = clampInt(params.offset, 0, 0, 10_000);
  const trimmedQuery = (params.query ?? '').trim();

  const matchesOptionalFilters = (tx: Transaction): boolean => {
    const dateKey = getDateKey(tx.date);
    if (params.fromDate && (!dateKey || dateKey < params.fromDate)) return false;
    if (params.toDate && (!dateKey || dateKey > params.toDate)) return false;
    if (params.type && tx.type !== params.type) return false;
    if (params.tagId !== undefined) {
      if (params.tagId !== '' && !isSafeProtoKey(params.tagId)) return false;
      if (tx.tagId !== params.tagId) return false;
    }
    if (params.cardId !== undefined) {
      if (params.cardId !== '' && !isSafeProtoKey(params.cardId)) return false;
      if ((tx.cardId ?? null) !== params.cardId) return false;
    }
    return true;
  };

  if (trimmedQuery.length > 0) {
    const parsedQuery = parseSearchFilters(trimmedQuery);
    if (parsedQuery.hasInvalidFilter) {
      return {
        ok: false,
        error: 'Invalid search filter syntax',
        hits: [],
        totalMatched: 0,
        truncated: false,
      };
    }

    const internalCap = Math.max(safeCtx.activeTransactions.length, 1000);
    const rawHits = searchTransactions({
      query: trimmedQuery,
      transactions: safeCtx.activeTransactions,
      tags: safeCtx.activeTags,
      creditCards: safeCtx.activeCards,
      limit: internalCap,
    });

    const filteredHits = rawHits.filter((hit) => matchesOptionalFilters(hit.transaction));
    const totalMatched = filteredHits.length;
    const paged = filteredHits.slice(offset, offset + limit);
    return {
      ok: true,
      hits: paged,
      totalMatched,
      truncated: offset + paged.length < totalMatched,
    };
  }

  const filteredRows: { tx: Transaction; dateKey: string }[] = [];
  for (const tx of safeCtx.activeTransactions) {
    if (!matchesOptionalFilters(tx)) continue;
    filteredRows.push({
      tx,
      dateKey: getDateKey(tx.date),
    });
  }

  filteredRows.sort((a, b) => {
    const dateCmp = b.dateKey.localeCompare(a.dateKey);
    if (dateCmp !== 0) return dateCmp;
    return a.tx.id.localeCompare(b.tx.id);
  });

  const totalMatched = filteredRows.length;
  const pagedRows = filteredRows.slice(offset, offset + limit);
  const hits: TransactionSearchHit[] = pagedRows.map(({ tx }) => {
    const tag = tx.tagId && isSafeProtoKey(tx.tagId) ? safeCtx.tagMap.get(tx.tagId) : undefined;
    const card = tx.cardId && isSafeProtoKey(tx.cardId) ? safeCtx.cardMap.get(tx.cardId) : undefined;
    return {
      transaction: tx,
      tagName: tag?.name ?? '',
      tagColor: tag?.color ?? null,
      cardName: card?.name ?? '',
    };
  });

  return {
    ok: true,
    hits,
    totalMatched,
    truncated: offset + hits.length < totalMatched,
  };
}
