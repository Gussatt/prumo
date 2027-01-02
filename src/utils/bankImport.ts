import type { CreditCard, Tag, Transaction } from '../db/db';
import { findMatchingTagId, type KeywordEntry } from './autoTag';
import { getDateKey, parseDateKey } from './dateKey';
import {
  findExistingInstallmentMatch,
  stripPluggyInstallmentCues,
  type ExistingInstallmentMatch,
} from './pluggyInstallments';
import { isCardIssuerBillPaymentText } from './transactionDescription';

export type StatementFormat = 'csv' | 'ofx';
export type StatementKind = 'bank' | 'credit_card' | 'prumo_csv';
export type StatementDirection = 'inflow' | 'outflow';
export type DuplicateReason = 'external_id' | 'existing_match' | 'intra_file';
export type AutoTagSource = 'keyword' | 'category' | 'none';
export type SkippedRowReason =
  | 'empty'
  | 'balance_row'
  | 'invalid_date'
  | 'invalid_amount'
  | 'zero_amount';

export type BankImportErrorCode = 'empty' | 'binary_file' | 'too_large' | 'no_header';

export class BankImportError extends Error {
  readonly code: BankImportErrorCode;

  constructor(code: BankImportErrorCode, message: string) {
    super(message);
    this.name = 'BankImportError';
    this.code = code;
  }
}

export interface ParsedStatementRow {
  rowIndex: number;
  dateYmd: string;
  amount: number;
  direction: StatementDirection;
  description: string;
  externalId: string | null;
  categoryHint: string | null;
  explicitType: Transaction['type'] | null;
  explicitCardId: string | null;
  isBillPayment: boolean;
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  installmentGroupKey?: string | null;
  installmentPurchaseDateYmd?: string | null;
}

export interface SkippedStatementRow {
  lineNumber: number;
  reason: SkippedRowReason;
  rawPreview: string;
}

export interface BankStatementParseResult {
  format: StatementFormat;
  statementKind: StatementKind;
  bankHint: string;
  rows: ParsedStatementRow[];
  skipped: SkippedStatementRow[];
  warnings: string[];
}

export interface BankImportPreviewItem {
  key: string;
  dateYmd: string;
  amount: number;
  direction: StatementDirection;
  description: string;
  type: Transaction['type'];
  tagId: string | null;
  tagName: string | null;
  tagColor: string | null;
  autoTagSource: AutoTagSource;
  cardId: string | null;
  externalId: string | null;
  isDuplicate: boolean;
  duplicateReason: DuplicateReason | null;
  matchedTransactionId: string | null;
  isBillPayment: boolean;
  selected: boolean;
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  installmentGroupKey?: string | null;
  installmentPurchaseDateYmd?: string | null;
  reconcileTargetId?: string | null;
  reconcileGroupId?: string | null;
  expandFutureInstallments?: boolean;
}

export interface BankImportPreviewOptions {
  existingTransactions: Transaction[];
  tags: Pick<Tag, 'id' | 'name' | 'color'>[];
  tagKeywords: KeywordEntry[];
  creditCards?: Pick<CreditCard, 'id' | 'name' | 'color'>[];
  defaultOutflowType?: Transaction['type'];
  knownExternalIdToTxId?: ReadonlyMap<string, string> | Record<string, string>;
}

export interface BankImportSummary {
  totalParsed: number;
  selectedCount: number;
  newCount: number;
  duplicateCount: number;
  billPaymentCount: number;
  autoTaggedCount: number;
  skippedCount: number;
  selectedInflowTotal: number;
  selectedOutflowTotal: number;
}

export const MAX_STATEMENT_INPUT_CHARS = 5 * 1024 * 1024; // 5 MB text limit
export const MAX_PARSED_STATEMENT_ROWS = 2500;
const MAX_AMOUNT_ABS = 9_999_999_999.99;
const MAX_DESCRIPTION_LENGTH = 140;
const DEFAULT_MAX_IMPORTED_REFS = 2000;

const VALID_TX_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

// Windows-1252 codepoints for 0x80..0x9F when falling back without TextDecoder('windows-1252')
const CP1252_HIGH_MAP: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

function decodeWindows1252(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('windows-1252').decode(bytes);
    } catch {
      // Fall through to manual CP1252/Latin-1 decoding
    }
  }
  const chunks: string[] = [];
  const step = 8192;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    const codes = new Array<number>(slice.length);
    for (let j = 0; j < slice.length; j += 1) {
      const b = slice[j];
      codes[j] = CP1252_HIGH_MAP[b] ?? b;
    }
    chunks.push(String.fromCharCode(...codes));
  }
  return chunks.join('');
}

function readAsciiHead(bytes: Uint8Array, limit = 512): string {
  const len = Math.min(bytes.length, limit);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    const b = bytes[i];
    out += b < 128 ? String.fromCharCode(b) : ' ';
  }
  return out;
}

/**
 * Decode raw file bytes from UTF-8 (with or without BOM) or Windows-1252 / ISO-8859-1.
 * Respects explicit OFX/XML charset headers and falls back cleanly on invalid UTF-8 sequences.
 */
export function decodeBankStatementBytes(input: ArrayBuffer | Uint8Array): string {
  const raw = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (raw.length === 0) return '';

  // UTF-8 BOM (0xEF 0xBB 0xBF)
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    const body = raw.subarray(3);
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(body);
    }
    return decodeWindows1252(body);
  }

  const head = readAsciiHead(raw, 512);
  const declaresLatin1 =
    /\bCHARSET\s*:\s*(?:1252|CP1252|ISO-?8859-1|8859-1)\b/i.test(head) ||
    /\bencoding\s*=\s*["']?(?:iso-?8859-1|windows-1252|cp1252)["']?/i.test(head);

  if (declaresLatin1) {
    // Check if there are high bytes; if strict UTF-8 fails OR Latin-1 is explicitly declared,
    // prefer Windows-1252 so Portuguese diacritics decode accurately.
    let hasHighByte = false;
    for (let i = 0; i < raw.length; i += 1) {
      if (raw[i] >= 0x80) {
        hasHighByte = true;
        break;
      }
    }
    if (hasHighByte) {
      return decodeWindows1252(raw);
    }
  }

  if (typeof TextDecoder !== 'undefined') {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(raw);
    } catch {
      return decodeWindows1252(raw);
    }
  }

  return decodeWindows1252(raw);
}

function normalizeForMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code <= 0x1f || code === 0x7f ? ' ' : raw[i];
  }
  return out;
}

function cleanDescriptionText(raw: string): string {
  return stripControlChars(raw)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_DESCRIPTION_LENGTH)
    .trim();
}

function composeDescription(secondary: string, primary: string, fallback: string): string {
  const sec = cleanDescriptionText(secondary);
  const pri = cleanDescriptionText(primary);

  if (!sec && !pri) return cleanDescriptionText(fallback) || 'Lançamento bancário';
  if (!sec) return pri;
  if (!pri) return sec;

  const normSec = normalizeForMatch(sec);
  const normPri = normalizeForMatch(pri);

  if (!normSec) return pri;
  if (!normPri) return sec;
  if (normSec === normPri) return pri.length >= sec.length ? pri : sec;
  if (normPri.includes(normSec)) return pri;
  if (normSec.includes(normPri)) return sec;

  return cleanDescriptionText(`${sec} — ${pri}`);
}

const BALANCE_SUMMARY_REGEX =
  /^(?:saldo(?:\s+(?:anterior|inicial|final|do\s+dia|atual|disponivel|bloqueado|total|aplicacoes|em\s+conta))?|s\s+a\s+l\s+d\s+o|total(?:\s+geral)?|subtotal)$/;

function isBalanceSummaryDescription(description: string): boolean {
  const norm = normalizeForMatch(description);
  if (!norm) return false;
  return BALANCE_SUMMARY_REGEX.test(norm);
}

const BILL_PAYMENT_REGEX =
  /\b(?:pagamento\s+(?:recebido|efetuado|(?:de\s+|do\s+)?(?:fatura|cartao(?:\s+de\s+credito)?))|pagto\.?\s*(?:de\s+|do\s+)?(?:fatura|cartao)|pgto\.?\s*(?:de\s+|do\s+)?(?:fatura|cartao)|fatura\s+(?:paga|do\s+cartao|cartao|nubank|santander|itau|inter|bradesco|c6|btg|mercado\s+pago|recargapay|xp|banco\s+do\s+brasil|caixa|picpay)|deb(?:ito)?\.?\s*aut(?:omatico)?\.?\s*(?:de\s+|da\s+)?(?:fatura|cartao)|payment\s+received|credit\s+card\s+payment|card\s+bill\s+payment)\b/;

function isBillPaymentDescription(description: string): boolean {
  const norm = normalizeForMatch(description);
  if (!norm) return false;
  return BILL_PAYMENT_REGEX.test(norm);
}

function isBillPaymentCategory(categoryHint: string | null | undefined): boolean {
  const norm = normalizeForMatch(categoryHint ?? '');
  if (!norm) return false;
  return /\b(?:credit\s+card\s+payment|pagamento\s+(?:de\s+)?(?:fatura|cartao))\b/.test(norm);
}

function pad2(num: number): string {
  return num < 10 ? `0${num}` : String(num);
}

/**
 * Parse bank statement dates into canonical timezone-safe YYYY-MM-DD strings.
 * Validates real calendar dates via `parseDateKey` (rejects impossible dates like Feb 30).
 */
export function parseStatementDateYmd(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let year: number | null = null;
  let month: number | null = null;
  let day: number | null = null;

  // 1. OFX timestamp: YYYYMMDD[HHMMSS[.XXX]][[-3:BRT]]
  const ofxMatch = /^(\d{4})(\d{2})(\d{2})(?:\d{2,6}(?:\.\d+)?)?(?:\[[^\]]+\])?$/.exec(trimmed);
  if (ofxMatch) {
    year = Number(ofxMatch[1]);
    month = Number(ofxMatch[2]);
    day = Number(ofxMatch[3]);
  }

  // 2. ISO date: YYYY-MM-DD[T...]
  if (year === null) {
    const isoMatch = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(trimmed);
    if (isoMatch) {
      year = Number(isoMatch[1]);
      month = Number(isoMatch[2]);
      day = Number(isoMatch[3]);
    }
  }

  // 3. Brazilian date: DD/MM/YYYY, DD/MM/YY, DD-MM-YYYY, DD.MM.YYYY (with optional time)
  if (year === null) {
    const brMatch = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})(?:$|\s)/.exec(trimmed);
    if (brMatch) {
      day = Number(brMatch[1]);
      month = Number(brMatch[2]);
      const rawYear = Number(brMatch[3]);
      if (brMatch[3].length === 2) {
        year = rawYear <= 69 ? 2000 + rawYear : 1900 + rawYear;
      } else {
        year = rawYear;
      }
    }
  }

  if (year === null || month === null || day === null) return null;
  if (year < 1970 || year > 2100) return null;

  const ymd = `${year}-${pad2(month)}-${pad2(day)}`;
  if (Number.isNaN(parseDateKey(ymd).getTime())) {
    return null;
  }
  return ymd;
}

/**
 * Parse signed monetary amounts in BRL or US formats:
 * - `-1.234,56`, `+1.234,56`, `R$ 150,00`, `-R$ 150,00`, `R$ -150,00`
 * - `(150,00)`, `150,00-`, `150,00 D`, `150,00 C`
 * - `-1234.56`, `1,234.56`, `-150,50`
 * Returns `0` for zero values, `null` for invalid or out-of-range strings.
 */
export function parseSignedStatementAmount(raw: string): number | null {
  if (typeof raw !== 'string') return null;
  let str = raw.replace(/\u00a0/g, ' ').trim();
  if (!str) return null;

  let isNegative = false;

  // Accounting parentheses: (150,00) or (R$ 150,00)
  if (str.startsWith('(') && str.endsWith(')')) {
    isNegative = true;
    str = str.slice(1, -1).trim();
  }

  // Trailing D/C markers (e.g. "150,00 D", "150,00 C", "150,00 DB", "150,00 CR")
  const trailingDc = /\s+(D|DB|DEB|C|CR|CRED)\.?$/i.exec(str);
  if (trailingDc) {
    const marker = trailingDc[1].toUpperCase();
    if (marker.startsWith('D')) {
      isNegative = true;
    }
    str = str.slice(0, trailingDc.index).trim();
  }

  // Strip currency codes/symbols (preserving signs around them)
  str = str.replace(/\b(?:BRL|USD|EUR)\b/gi, '').replace(/R\$/gi, '').replace(/\$/g, '').trim();

  // Leading sign
  if (str.startsWith('-') || str.startsWith('\u2212')) {
    isNegative = true;
    str = str.slice(1).trim();
  } else if (str.startsWith('+')) {
    str = str.slice(1).trim();
  }

  // Trailing sign (e.g. "150,00-")
  if (str.endsWith('-') || str.endsWith('\u2212')) {
    isNegative = true;
    str = str.slice(0, -1).trim();
  } else if (str.endsWith('+')) {
    str = str.slice(0, -1).trim();
  }

  // Strip internal spaces (e.g. "1 234,56")
  str = str.replace(/\s+/g, '');
  if (!str || !/^\d[\d.,]*$/.test(str)) {
    return null;
  }

  const lastComma = str.lastIndexOf(',');
  const lastDot = str.lastIndexOf('.');
  let normalized: string;

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastComma > lastDot) {
      // BRL: 1.234,56
      normalized = str.replace(/\./g, '').replace(',', '.');
    } else {
      // US: 1,234.56
      normalized = str.replace(/,/g, '');
    }
  } else if (lastComma !== -1) {
    if (/^\d{1,3}(,\d{3})+$/.test(str)) {
      // US thousands without decimals: 1,250 or 1,250,000
      normalized = str.replace(/,/g, '');
    } else {
      // BRL decimal comma: 150,00 or 150,5
      const intPart = str.slice(0, lastComma).replace(/,/g, '');
      const decPart = str.slice(lastComma + 1);
      normalized = `${intPart}.${decPart}`;
    }
  } else if (lastDot !== -1) {
    if (/^\d{1,3}(\.\d{3})+$/.test(str)) {
      // BRL thousands without decimals: 1.250 or 1.000.000
      normalized = str.replace(/\./g, '');
    } else {
      // Dot decimal: 1234.56
      const intPart = str.slice(0, lastDot).replace(/\./g, '');
      const decPart = str.slice(lastDot + 1);
      normalized = `${intPart}.${decPart}`;
    }
  } else {
    normalized = str;
  }

  const abs = Number(normalized);
  if (!Number.isFinite(abs) || abs < 0 || abs > MAX_AMOUNT_ABS) {
    return null;
  }

  const rounded = Math.round(abs * 100) / 100;
  if (rounded === 0) return 0;
  return isNegative ? -rounded : rounded;
}

// ---------------------------------------------------------------------------
// OFX 1.x (SGML) & 2.x (XML) Parser
// ---------------------------------------------------------------------------

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower.startsWith('#x')) {
      const cp = parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (lower.startsWith('#')) {
      const cp = parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return match;
  });
}

function extractFirstOfxLeaf(text: string, tagName: string): string | null {
  const regex = new RegExp(`<${tagName}>([^<\\r\\n]+)`, 'i');
  const match = regex.exec(text);
  if (!match) return null;
  const cleaned = decodeXmlEntities(match[1]).trim();
  return cleaned || null;
}

function detectBankHintFromCodeOrName(
  org: string | null,
  bankId: string | null,
  fid: string | null
): string {
  const combined = normalizeForMatch([org ?? '', bankId ?? '', fid ?? ''].join(' '));
  const code = (bankId || fid || '').replace(/\D/g, '').replace(/^0+/, '');

  if (code === '260' || combined.includes('nubank') || combined.includes('nu pagamentos')) {
    return 'Nubank';
  }
  if (code === '341' || combined.includes('itau')) return 'Itaú';
  if (code === '237' || combined.includes('bradesco')) return 'Bradesco';
  if (code === '77' || combined.includes('banco inter') || /\binter\b/.test(combined)) {
    return 'Banco Inter';
  }
  if (code === '1' || combined.includes('banco do brasil')) return 'Banco do Brasil';
  if (code === '33' || combined.includes('santander')) return 'Santander';
  if (code === '104' || combined.includes('caixa')) return 'Caixa';
  if (code === '336' || /\bc6\b/.test(combined)) return 'C6 Bank';
  if (code === '208' || /\bbtg\b/.test(combined)) return 'BTG Pactual';
  if (org && org.length <= 32) return cleanDescriptionText(org);
  return 'OFX';
}

const OFX_CONTAINER_TAGS = new Set([
  'STMTTRN',
  'BANKTRANLIST',
  'CURRENCY',
  'ORIGCURRENCY',
  'PAYEE',
]);

function extractOfxStmtBlocks(text: string): string[] {
  const blocks: string[] = [];
  const lower = text.toLowerCase();
  const openToken = '<stmttrn>';
  const closeToken = '</stmttrn>';
  const listCloseToken = '</banktranlist>';

  let cursor = 0;
  while (cursor < lower.length) {
    const start = lower.indexOf(openToken, cursor);
    if (start === -1) break;
    const bodyStart = start + openToken.length;
    const nextClose = lower.indexOf(closeToken, bodyStart);
    const nextOpen = lower.indexOf(openToken, bodyStart);
    const nextListClose = lower.indexOf(listCloseToken, bodyStart);

    const candidates = [nextClose, nextOpen, nextListClose].filter((idx) => idx !== -1);
    const end = candidates.length > 0 ? Math.min(...candidates) : text.length;

    blocks.push(text.slice(bodyStart, end));
    cursor = nextClose !== -1 && nextClose === end ? end + closeToken.length : end;
  }

  return blocks;
}

function parseOfxStatement(rawText: string): BankStatementParseResult {
  const isCreditCard = /<(?:CREDITCARDMSGSRSV1|CCSTMTRS|CCACCTFROM)\b/i.test(rawText);
  const statementKind: StatementKind = isCreditCard ? 'credit_card' : 'bank';

  const org = extractFirstOfxLeaf(rawText, 'ORG');
  const bankId = extractFirstOfxLeaf(rawText, 'BANKID');
  const fid = extractFirstOfxLeaf(rawText, 'FID');
  const baseHint = detectBankHintFromCodeOrName(org, bankId, fid);
  const bankHint =
    isCreditCard && baseHint !== 'OFX' && !normalizeForMatch(baseHint).includes('cartao')
      ? `${baseHint} Cartão`
      : baseHint;

  const blocks = extractOfxStmtBlocks(rawText);
  const rows: ParsedStatementRow[] = [];
  const skipped: SkippedStatementRow[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    const fields = new Map<string, string>();
    const tagRegex = /<([A-Za-z0-9_.]+)>([^<]*)/g;
    let match: RegExpExecArray | null;

    while ((match = tagRegex.exec(block)) !== null) {
      const tagName = match[1].toUpperCase();
      if (OFX_CONTAINER_TAGS.has(tagName)) continue;
      const val = decodeXmlEntities(match[2]).trim();
      if (val && !fields.has(tagName)) {
        fields.set(tagName, val);
      }
    }

    const preview = cleanDescriptionText(
      fields.get('MEMO') || fields.get('NAME') || fields.get('TRNAMT') || block.slice(0, 60)
    );

    const rawDate = fields.get('DTPOSTED') || fields.get('DTUSER') || '';
    const dateYmd = parseStatementDateYmd(rawDate);
    if (!dateYmd) {
      skipped.push({ lineNumber: i + 1, reason: 'invalid_date', rawPreview: preview });
      continue;
    }

    const rawAmt = fields.get('TRNAMT') || '';
    const signedAmt = parseSignedStatementAmount(rawAmt);
    if (signedAmt === null) {
      skipped.push({ lineNumber: i + 1, reason: 'invalid_amount', rawPreview: preview });
      continue;
    }
    if (signedAmt === 0) {
      skipped.push({ lineNumber: i + 1, reason: 'zero_amount', rawPreview: preview });
      continue;
    }

    const direction: StatementDirection = signedAmt > 0 ? 'inflow' : 'outflow';
    const amount = Math.abs(signedAmt);
    const description = composeDescription(
      fields.get('NAME') || '',
      fields.get('MEMO') || '',
      fields.get('TRNTYPE') || 'Lançamento bancário'
    );

    if (isBalanceSummaryDescription(description)) {
      skipped.push({ lineNumber: i + 1, reason: 'balance_row', rawPreview: description });
      continue;
    }

    const fitid = (fields.get('FITID') || '').trim();
    const externalId = fitid && fitid !== '0' ? fitid : null;
    const isBillPayment =
      (statementKind === 'credit_card' &&
        direction === 'inflow' &&
        isBillPaymentDescription(description)) ||
      (statementKind === 'bank' &&
        direction === 'outflow' &&
        (isBillPaymentDescription(description) || isCardIssuerBillPaymentText(description)));

    if (rows.length >= MAX_PARSED_STATEMENT_ROWS) {
      if (!warnings.includes('truncated_max_rows')) {
        warnings.push('truncated_max_rows');
      }
      break;
    }

    rows.push({
      rowIndex: rows.length,
      dateYmd,
      amount,
      direction,
      description,
      externalId,
      categoryHint: null,
      explicitType: null,
      explicitCardId: null,
      isBillPayment,
    });
  }

  return {
    format: 'ofx',
    statementKind,
    bankHint,
    rows,
    skipped,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// RFC-4180 CSV State-Machine Tokenizer & Brazilian Bank Dialect Detector
// ---------------------------------------------------------------------------

interface CsvTokenRow {
  lineNumber: number;
  cells: string[];
}

function tokenizeCsv(text: string, delimiter: string): CsvTokenRow[] {
  const rows: CsvTokenRow[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let lineNumber = 1;
  let rowStartLine = 1;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') lineNumber += 1;
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.trim().length === 0) {
      field = '';
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') {
        i += 1;
      }
      cells.push(field.trim());
      rows.push({ lineNumber: rowStartLine, cells });
      cells = [];
      field = '';
      lineNumber += 1;
      rowStartLine = lineNumber;
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || cells.length > 0) {
    cells.push(field.trim());
    rows.push({ lineNumber: rowStartLine, cells });
  }

  return rows;
}

const DATE_ALIASES = new Set([
  'data',
  'data lancamento',
  'data do lancamento',
  'data movimento',
  'data do movimento',
  'data transacao',
  'data da transacao',
  'data compra',
  'data da compra',
  'data operacao',
  'dt lancamento',
  'date',
  'dtposted',
]);

const HISTORY_ALIASES = new Set(['historico', 'operacao', 'evento', 'transacao']);

const DESCRIPTION_ALIASES = new Set([
  'descricao',
  'lancamento',
  'estabelecimento',
  'titulo',
  'title',
  'memo',
  'detalhes',
  'detalhamento',
  'description',
  'nome',
  'beneficiario',
  'favorecido',
  'discriminacao',
]);

const AMOUNT_ALIASES = new Set([
  'valor',
  'valor r',
  'valor rs',
  'valor em r',
  'valor em rs',
  'valor brl',
  'valor da transacao',
  'valor lancamento',
  'amount',
  'quantia',
  'value',
]);

const CREDIT_ALIASES = new Set([
  'credito',
  'credito r',
  'credito rs',
  'creditos',
  'credit',
  'entrada',
  'entradas',
]);

const DEBIT_ALIASES = new Set([
  'debito',
  'debito r',
  'debito rs',
  'debitos',
  'debit',
  'saida',
  'saidas',
]);

const DC_ALIASES = new Set(['d c', 'dc', 'debito credito', 'natureza', 'sinal']);

const TYPE_ALIASES = new Set(['type', 'tipo']);

const ID_ALIASES = new Set(['identificador', 'id', 'fitid', 'codigo', 'id transacao']);

const CATEGORY_ALIASES = new Set(['categoria', 'category', 'tag']);

const CARD_ID_ALIASES = new Set(['cardid', 'card id']);

interface CsvColumnMap {
  dateCol: number;
  descriptionCol: number;
  historyCol: number;
  amountCol: number;
  creditCol: number;
  debitCol: number;
  dcCol: number;
  typeCol: number;
  idCol: number;
  categoryCol: number;
  cardIdCol: number;
  normalizedHeaders: string[];
  matchScore: number;
}

function matchHeaderRow(cells: string[]): CsvColumnMap | null {
  if (cells.length < 3) return null;

  const normalizedHeaders = cells.map(normalizeForMatch);
  let dateCol = -1;
  let descriptionCol = -1;
  let historyCol = -1;
  let amountCol = -1;
  let creditCol = -1;
  let debitCol = -1;
  let dcCol = -1;
  let typeCol = -1;
  let idCol = -1;
  let categoryCol = -1;
  let cardIdCol = -1;

  for (let i = 0; i < normalizedHeaders.length; i += 1) {
    const h = normalizedHeaders[i];
    if (!h) continue;

    if (dateCol === -1 && DATE_ALIASES.has(h)) {
      dateCol = i;
    } else if (descriptionCol === -1 && DESCRIPTION_ALIASES.has(h)) {
      descriptionCol = i;
    } else if (historyCol === -1 && HISTORY_ALIASES.has(h)) {
      historyCol = i;
    } else if (amountCol === -1 && AMOUNT_ALIASES.has(h)) {
      amountCol = i;
    } else if (creditCol === -1 && CREDIT_ALIASES.has(h)) {
      creditCol = i;
    } else if (debitCol === -1 && DEBIT_ALIASES.has(h)) {
      debitCol = i;
    } else if (dcCol === -1 && DC_ALIASES.has(h)) {
      dcCol = i;
    } else if (typeCol === -1 && TYPE_ALIASES.has(h)) {
      typeCol = i;
    } else if (idCol === -1 && ID_ALIASES.has(h)) {
      idCol = i;
    } else if (categoryCol === -1 && CATEGORY_ALIASES.has(h)) {
      categoryCol = i;
    } else if (cardIdCol === -1 && CARD_ID_ALIASES.has(h)) {
      cardIdCol = i;
    }
  }

  // Fallback: if only historyCol was matched (e.g., Bradesco "Data;Histórico;Docto.;Crédito;Débito"),
  // promote historyCol to descriptionCol.
  if (descriptionCol === -1 && historyCol !== -1) {
    descriptionCol = historyCol;
    historyCol = -1;
  }

  const hasAmount = amountCol !== -1 || (creditCol !== -1 && debitCol !== -1);
  if (dateCol === -1 || descriptionCol === -1 || !hasAmount) {
    return null;
  }

  const matchScore = [
    dateCol,
    descriptionCol,
    historyCol,
    amountCol,
    creditCol,
    debitCol,
    dcCol,
    typeCol,
    idCol,
    categoryCol,
    cardIdCol,
  ].filter((idx) => idx !== -1).length;

  return {
    dateCol,
    descriptionCol,
    historyCol,
    amountCol,
    creditCol,
    debitCol,
    dcCol,
    typeCol,
    idCol,
    categoryCol,
    cardIdCol,
    normalizedHeaders,
    matchScore,
  };
}

interface DetectedCsvLayout {
  rows: CsvTokenRow[];
  headerRowIndex: number;
  columns: CsvColumnMap;
}

function detectCsvLayout(text: string): DetectedCsvLayout | null {
  const delimiters = [';', ',', '\t'];
  let best: (DetectedCsvLayout & { delimRank: number }) | null = null;

  for (let dIdx = 0; dIdx < delimiters.length; dIdx += 1) {
    const tokenized = tokenizeCsv(text, delimiters[dIdx]);
    let nonEmptyScanned = 0;

    for (let r = 0; r < tokenized.length && nonEmptyScanned < 25; r += 1) {
      const row = tokenized[r];
      if (row.cells.every((c) => !c)) continue;
      nonEmptyScanned += 1;

      const columns = matchHeaderRow(row.cells);
      if (!columns) continue;

      if (
        !best ||
        columns.matchScore > best.columns.matchScore ||
        (columns.matchScore === best.columns.matchScore && r < best.headerRowIndex)
      ) {
        best = {
          rows: tokenized,
          headerRowIndex: r,
          columns,
          delimRank: dIdx,
        };
      }
      break;
    }
  }

  return best
    ? {
        rows: best.rows,
        headerRowIndex: best.headerRowIndex,
        columns: best.columns,
      }
    : null;
}

function detectCsvDialect(
  preambleText: string,
  columns: CsvColumnMap
): { statementKind: StatementKind; bankHint: string; invertSign: boolean } {
  const headerSet = new Set(columns.normalizedHeaders);
  const preambleNorm = normalizeForMatch(preambleText);

  // 1. Prumo CSV export round-trip
  if (
    headerSet.has('date') &&
    headerSet.has('type') &&
    headerSet.has('amount') &&
    headerSet.has('description')
  ) {
    return { statementKind: 'prumo_csv', bankHint: 'Prumo CSV', invertSign: false };
  }

  // 2. Nubank Credit Card CSV (date,[category,]title,amount)
  if (headerSet.has('date') && headerSet.has('title') && headerSet.has('amount')) {
    return { statementKind: 'credit_card', bankHint: 'Nubank Cartão', invertSign: true };
  }

  // 3. Nubank Conta CSV (Data,Valor,Identificador,Descrição)
  if (
    headerSet.has('data') &&
    headerSet.has('valor') &&
    headerSet.has('identificador') &&
    headerSet.has('descricao')
  ) {
    return { statementKind: 'bank', bankHint: 'Nubank', invertSign: false };
  }

  // 4. Banco Inter CSV (Data Lançamento;Histórico;Descrição;Valor;Saldo)
  if (
    (headerSet.has('data lancamento') && headerSet.has('historico') && headerSet.has('descricao')) ||
    preambleNorm.includes('banco inter') ||
    /\binter\b/.test(preambleNorm)
  ) {
    return { statementKind: 'bank', bankHint: 'Banco Inter', invertSign: false };
  }

  const mentionsCard =
    preambleNorm.includes('fatura') ||
    preambleNorm.includes('cartao') ||
    headerSet.has('data compra') ||
    headerSet.has('data da compra');
  const kind: StatementKind = mentionsCard ? 'credit_card' : 'bank';

  // 5. Bradesco (split Crédito / Débito or preamble)
  if (
    preambleNorm.includes('bradesco') ||
    (columns.creditCol !== -1 && columns.debitCol !== -1)
  ) {
    return {
      statementKind: kind,
      bankHint: preambleNorm.includes('bradesco') || headerSet.has('docto') ? 'Bradesco' : 'CSV',
      invertSign: false,
    };
  }

  // 6. Itaú
  if (
    preambleNorm.includes('itau') ||
    (headerSet.has('data') && headerSet.has('lancamento') && (columns.dcCol !== -1 || headerSet.has('valor')))
  ) {
    return {
      statementKind: kind,
      bankHint: preambleNorm.includes('itau') || headerSet.has('lancamento') ? 'Itaú' : 'CSV',
      invertSign: false,
    };
  }

  // 7. Other named Brazilian banks in preamble
  if (preambleNorm.includes('banco do brasil')) {
    return { statementKind: kind, bankHint: 'Banco do Brasil', invertSign: false };
  }
  if (preambleNorm.includes('santander')) {
    return { statementKind: kind, bankHint: 'Santander', invertSign: false };
  }
  if (preambleNorm.includes('caixa')) {
    return { statementKind: kind, bankHint: 'Caixa', invertSign: false };
  }
  if (/\bc6\b/.test(preambleNorm)) {
    return { statementKind: kind, bankHint: 'C6 Bank', invertSign: false };
  }
  if (/\bbtg\b/.test(preambleNorm)) {
    return { statementKind: kind, bankHint: 'BTG Pactual', invertSign: false };
  }
  if (preambleNorm.includes('nubank')) {
    return { statementKind: kind, bankHint: 'Nubank', invertSign: false };
  }

  return { statementKind: kind, bankHint: 'CSV', invertSign: false };
}

/**
 * Formats the bank import preview pill label without duplicating the format
 * token when `bankHint` falls back to `'CSV'` or `'OFX'`.
 *
 * Examples:
 * - `('csv', 'CSV', 'Conta')` -> `'CSV · Conta'`
 * - `('ofx', 'OFX', 'Conta')` -> `'OFX · Conta'`
 * - `('csv', 'Nubank', 'Conta')` -> `'CSV · Nubank · Conta'`
 * - `('csv', 'Prumo CSV', 'Exportação Prumo')` -> `'CSV · Prumo CSV · Exportação Prumo'`
 */
export function formatBankImportSourceLabel(
  format: 'csv' | 'ofx',
  bankHint: string,
  kindLabel: string,
): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const key = normalizeForMatch(trimmed);
    if (!key || seen.has(key)) return;
    seen.add(key);
    parts.push(trimmed);
  };

  pushUnique(format.toUpperCase());
  pushUnique(bankHint);
  pushUnique(kindLabel);
  return parts.join(' · ');
}

function parseDcDirection(rawDc: string): StatementDirection | null {
  const norm = normalizeForMatch(rawDc);
  if (!norm) return null;
  if (
    norm === 'd' ||
    norm === 'db' ||
    norm === 'deb' ||
    norm.startsWith('debito') ||
    norm.startsWith('debit') ||
    norm.startsWith('saida')
  ) {
    return 'outflow';
  }
  if (
    norm === 'c' ||
    norm === 'cr' ||
    norm === 'cred' ||
    norm.startsWith('credito') ||
    norm.startsWith('credit') ||
    norm.startsWith('entrada')
  ) {
    return 'inflow';
  }
  return null;
}

function parseCsvStatement(rawText: string): BankStatementParseResult {
  const layout = detectCsvLayout(rawText);
  if (!layout) {
    throw new BankImportError(
      'no_header',
      'Could not find recognized Date, Description, and Amount columns in CSV.'
    );
  }

  const { rows: tokenRows, headerRowIndex, columns } = layout;
  const preambleText = tokenRows
    .slice(0, headerRowIndex)
    .map((r) => r.cells.join(' '))
    .join('\n');

  const { statementKind, bankHint, invertSign } = detectCsvDialect(preambleText, columns);
  const rows: ParsedStatementRow[] = [];
  const skipped: SkippedStatementRow[] = [];
  const warnings: string[] = [];

  for (let i = headerRowIndex + 1; i < tokenRows.length; i += 1) {
    const tokenRow = tokenRows[i];
    const cells = tokenRow.cells;

    if (cells.every((c) => !c)) {
      skipped.push({ lineNumber: tokenRow.lineNumber, reason: 'empty', rawPreview: '' });
      continue;
    }

    const rawDate = cells[columns.dateCol] ?? '';
    const rawDesc = cells[columns.descriptionCol] ?? '';
    const rawHist = columns.historyCol !== -1 ? (cells[columns.historyCol] ?? '') : '';
    const preview = cleanDescriptionText(cells.join(' | ').slice(0, 80));

    // Check balance / summary rows early (even when date is blank or present)
    if (
      isBalanceSummaryDescription(rawDesc) ||
      (rawHist && isBalanceSummaryDescription(rawHist)) ||
      isBalanceSummaryDescription(rawDate)
    ) {
      skipped.push({
        lineNumber: tokenRow.lineNumber,
        reason: 'balance_row',
        rawPreview: cleanDescriptionText(rawDesc || rawHist || rawDate),
      });
      continue;
    }

    const dateYmd = parseStatementDateYmd(rawDate);
    if (!dateYmd) {
      skipped.push({ lineNumber: tokenRow.lineNumber, reason: 'invalid_date', rawPreview: preview });
      continue;
    }

    // Parse signed amount (single column or split Credit/Debit columns)
    let signedAmount: number | null = null;
    if (columns.amountCol !== -1 && (cells[columns.amountCol] ?? '').trim() !== '') {
      signedAmount = parseSignedStatementAmount(cells[columns.amountCol] ?? '');
    } else if (columns.creditCol !== -1 && columns.debitCol !== -1) {
      const creditRaw = (cells[columns.creditCol] ?? '').trim();
      const debitRaw = (cells[columns.debitCol] ?? '').trim();
      const creditVal = creditRaw ? parseSignedStatementAmount(creditRaw) : null;
      const debitVal = debitRaw ? parseSignedStatementAmount(debitRaw) : null;

      if (creditVal !== null && creditVal !== 0) {
        signedAmount = Math.abs(creditVal);
      } else if (debitVal !== null && debitVal !== 0) {
        signedAmount = -Math.abs(debitVal);
      } else if (creditVal === 0 || debitVal === 0) {
        signedAmount = 0;
      } else {
        signedAmount = null;
      }
    }

    if (signedAmount === null) {
      skipped.push({
        lineNumber: tokenRow.lineNumber,
        reason: 'invalid_amount',
        rawPreview: preview,
      });
      continue;
    }
    if (signedAmount === 0) {
      skipped.push({
        lineNumber: tokenRow.lineNumber,
        reason: 'zero_amount',
        rawPreview: preview,
      });
      continue;
    }

    // Apply explicit D/C column if present (e.g. Itaú / BB)
    const dcRaw = columns.dcCol !== -1 ? (cells[columns.dcCol] ?? '') : '';
    const dcDir = dcRaw ? parseDcDirection(dcRaw) : null;
    if (dcDir === 'outflow') {
      signedAmount = -Math.abs(signedAmount);
    } else if (dcDir === 'inflow') {
      signedAmount = Math.abs(signedAmount);
    } else if (statementKind !== 'prumo_csv' && columns.typeCol !== -1) {
      // Some bank CSVs put D/C or Débito/Crédito in a "Tipo" column
      const typeDc = parseDcDirection(cells[columns.typeCol] ?? '');
      if (typeDc === 'outflow') {
        signedAmount = -Math.abs(signedAmount);
      } else if (typeDc === 'inflow') {
        signedAmount = Math.abs(signedAmount);
      }
    }

    // Prumo CSV explicit transaction type
    let explicitType: Transaction['type'] | null = null;
    if (statementKind === 'prumo_csv' && columns.typeCol !== -1) {
      const rawType = (cells[columns.typeCol] ?? '').trim().toLowerCase();
      if (VALID_TX_TYPES.has(rawType as Transaction['type'])) {
        explicitType = rawType as Transaction['type'];
      }
    }

    let direction: StatementDirection;
    if (explicitType) {
      direction = explicitType === 'income' ? 'inflow' : 'outflow';
    } else if (invertSign) {
      direction = signedAmount > 0 ? 'outflow' : 'inflow';
    } else {
      direction = signedAmount > 0 ? 'inflow' : 'outflow';
    }

    const amount = Math.abs(signedAmount);
    const description = composeDescription(rawHist, rawDesc, 'Lançamento bancário');

    if (isBalanceSummaryDescription(description)) {
      skipped.push({
        lineNumber: tokenRow.lineNumber,
        reason: 'balance_row',
        rawPreview: description,
      });
      continue;
    }

    const rawId = columns.idCol !== -1 ? (cells[columns.idCol] ?? '').trim() : '';
    const externalId = rawId && rawId !== '0' && rawId !== '-' ? rawId : null;

    const rawCategory = columns.categoryCol !== -1 ? (cells[columns.categoryCol] ?? '').trim() : '';
    const categoryHint = rawCategory || null;

    const rawCardId =
      statementKind === 'prumo_csv' && columns.cardIdCol !== -1
        ? (cells[columns.cardIdCol] ?? '').trim()
        : '';
    const explicitCardId = rawCardId || null;

    const isBillPayment =
      (statementKind === 'credit_card' &&
        direction === 'inflow' &&
        (isBillPaymentDescription(description) || isBillPaymentCategory(categoryHint))) ||
      (statementKind === 'bank' &&
        direction === 'outflow' &&
        (isBillPaymentDescription(description) ||
          isBillPaymentCategory(categoryHint) ||
          isCardIssuerBillPaymentText(description)));

    if (rows.length >= MAX_PARSED_STATEMENT_ROWS) {
      if (!warnings.includes('truncated_max_rows')) {
        warnings.push('truncated_max_rows');
      }
      break;
    }

    rows.push({
      rowIndex: rows.length,
      dateYmd,
      amount,
      direction,
      description,
      externalId,
      categoryHint,
      explicitType,
      explicitCardId,
      isBillPayment,
    });
  }

  return {
    format: 'csv',
    statementKind,
    bankHint,
    rows,
    skipped,
    warnings,
  };
}

/**
 * Auto-detect format (OFX 1.x/2.x vs. Brazilian CSV) and parse into normalized statement rows.
 */
export function parseBankStatement(rawText: string): BankStatementParseResult {
  if (typeof rawText !== 'string') {
    throw new BankImportError('empty', 'Statement input is empty.');
  }

  const stripped = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;
  if (stripped.length > MAX_STATEMENT_INPUT_CHARS) {
    throw new BankImportError('too_large', 'Statement file exceeds the 5 MB limit.');
  }

  const trimmed = stripped.trim();
  if (!trimmed) {
    throw new BankImportError('empty', 'Statement input is empty.');
  }

  const sampleHead = trimmed.slice(0, 4096);
  if (sampleHead.startsWith('%PDF-') || sampleHead.includes('\u0000')) {
    throw new BankImportError(
      'binary_file',
      'Binary or PDF files are not supported. Export your statement as CSV or OFX.'
    );
  }

  const looksLikeOfx =
    /^\s*OFXHEADER\s*:/im.test(sampleHead) ||
    /<OFX\b/i.test(sampleHead) ||
    /<STMTTRN\b/i.test(trimmed);

  if (looksLikeOfx) {
    return parseOfxStatement(trimmed);
  }

  return parseCsvStatement(trimmed);
}

// ---------------------------------------------------------------------------
// Auto-Tag Preview, Card Matching & 3-Layer Deduplication
// ---------------------------------------------------------------------------

function toExternalIdMap(
  input?: ReadonlyMap<string, string> | Record<string, string>
): ReadonlyMap<string, string> {
  if (!input) return new Map();
  if (input instanceof Map) return input;
  const map = new Map<string, string>();
  for (const [k, v] of Object.entries(input)) {
    if (k && typeof v === 'string' && v) {
      map.set(k, v);
    }
  }
  return map;
}

function significantTokens(normalized: string): Set<string> {
  return new Set(normalized.split(' ').filter((tok) => tok.length >= 3));
}

function descriptionsMatchForDedup(a: string, b: string): boolean {
  const normA = normalizeForMatch(a);
  const normB = normalizeForMatch(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const shorter = normA.length <= normB.length ? normA : normB;
  const longer = normA.length <= normB.length ? normB : normA;
  if (shorter.length >= 4 && longer.includes(shorter)) {
    return true;
  }

  const tokensA = significantTokens(normA);
  const tokensB = significantTokens(normB);
  if (tokensA.size === 0 || tokensB.size === 0) return false;

  let intersection = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 && intersection / union >= 0.6;
}

function matchCategoryHintToTag(
  hint: string,
  tags: Pick<Tag, 'id' | 'name' | 'color'>[]
): Pick<Tag, 'id' | 'name' | 'color'> | null {
  const normHint = normalizeForMatch(hint);
  if (!normHint) return null;

  // 1. Exact normalized match
  for (const tag of tags) {
    if (normalizeForMatch(tag.name) === normHint) {
      return tag;
    }
  }

  // 2. Substring fallback (non-trivial hints)
  if (normHint.length >= 3) {
    for (const tag of tags) {
      const normTag = normalizeForMatch(tag.name);
      if (normTag.length >= 3 && (normTag.includes(normHint) || normHint.includes(normTag))) {
        return tag;
      }
    }
  }

  return null;
}

function suggestCreditCardId(
  bankHint: string,
  creditCards: Pick<CreditCard, 'id' | 'name' | 'color'>[]
): string | null {
  if (!creditCards || creditCards.length === 0) return null;

  const cleanedHint = normalizeForMatch(bankHint)
    .replace(/\b(?:cartao|banco|bank|csv|ofx|prumo)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanedHint || cleanedHint.length < 2) return null;

  for (const card of creditCards) {
    const normCard = normalizeForMatch(card.name);
    if (!normCard) continue;
    if (normCard === cleanedHint || normCard.includes(cleanedHint) || cleanedHint.includes(normCard)) {
      return card.id;
    }
  }

  return null;
}

function amountToCents(amount: number): number {
  return Math.round(Number(amount) * 100);
}

/**
 * Enrich parsed statement rows with:
 * - Prumo transaction type & suggested credit card
 * - Live auto-tag preview (keywords via `findMatchingTagId` + CSV category/tag fallback)
 * - 3-layer deduplication (active externalId refs, consumptive multiset content match, intra-file externalId)
 */
export function buildBankImportPreview(
  parsed: BankStatementParseResult,
  options: BankImportPreviewOptions
): { items: BankImportPreviewItem[]; suggestedCardId: string | null } {
  const {
    existingTransactions,
    tags,
    tagKeywords,
    creditCards = [],
    defaultOutflowType = 'daily',
    knownExternalIdToTxId,
  } = options;

  const tagById = new Map(tags.map((t) => [t.id, t]));
  const cardById = new Map(creditCards.map((c) => [c.id, c]));
  const knownMap = toExternalIdMap(knownExternalIdToTxId);
  const suggestedCardId = suggestCreditCardId(parsed.bankHint, creditCards);

  // Index active existing transactions by ID and by (dateKey | cents | direction) bucket
  const activeTxById = new Map<string, Transaction>();
  const existingBuckets = new Map<string, Transaction[]>();

  for (const tx of existingTransactions) {
    if (tx.deletedAt) continue;
    activeTxById.set(tx.id, tx);

    const dateKey = getDateKey(tx.date);
    if (!dateKey) continue;
    const cents = amountToCents(tx.amount);
    const direction: StatementDirection = tx.type === 'income' ? 'inflow' : 'outflow';
    const bucketKey = `${dateKey}|${cents}|${direction}`;
    const list = existingBuckets.get(bucketKey);
    if (list) {
      list.push(tx);
    } else {
      existingBuckets.set(bucketKey, [tx]);
    }
  }

  // Pass 1: resolve Layer 1 (externalId) & Layer 3 (intra-file duplicate externalId) first
  // so exact external ID matches consume their corresponding existing DB rows before Layer 2 runs.
  const consumedExistingIds = new Set<string>();
  const seenExternalIds = new Set<string>();
  const dedupResults: {
    isDuplicate: boolean;
    duplicateReason: DuplicateReason | null;
    matchedTransactionId: string | null;
  }[] = parsed.rows.map((row) => {
    if (row.externalId) {
      if (seenExternalIds.has(row.externalId)) {
        return {
          isDuplicate: true,
          duplicateReason: 'intra_file',
          matchedTransactionId: null,
        };
      }
      seenExternalIds.add(row.externalId);

      const mappedTxId = knownMap.get(row.externalId);
      if (mappedTxId && activeTxById.has(mappedTxId)) {
        consumedExistingIds.add(mappedTxId);
        return {
          isDuplicate: true,
          duplicateReason: 'external_id',
          matchedTransactionId: mappedTxId,
        };
      }

      if (parsed.statementKind === 'prumo_csv' && activeTxById.has(row.externalId)) {
        consumedExistingIds.add(row.externalId);
        return {
          isDuplicate: true,
          duplicateReason: 'external_id',
          matchedTransactionId: row.externalId,
        };
      }
    }

    return {
      isDuplicate: false,
      duplicateReason: null,
      matchedTransactionId: null,
    };
  });

  // Pass 1.5: Installment slot reconciliation BEFORE Pass 2 Layer-2 dedup so arriving real
  // installments update pre-projected local slots in-place instead of being skipped as duplicates.
  const linkedPluggyTxIds = new Set<string>();
  for (const [extId, txId] of knownMap.entries()) {
    if (extId.startsWith('pluggy:')) {
      linkedPluggyTxIds.add(txId);
    }
  }

  const activeExistingList = Array.from(activeTxById.values());
  const reconcileMatches: (ExistingInstallmentMatch | null)[] = parsed.rows.map(() => null);

  for (let i = 0; i < parsed.rows.length; i += 1) {
    if (dedupResults[i].isDuplicate) continue;
    const row = parsed.rows[i];
    if (
      typeof row.installmentNumber !== 'number' ||
      typeof row.totalInstallments !== 'number' ||
      row.totalInstallments < 2
    ) {
      continue;
    }

    const resolvedType: Transaction['type'] = row.explicitType
      ? row.explicitType
      : row.direction === 'inflow'
        ? 'income'
        : parsed.statementKind === 'credit_card'
          ? 'credit'
          : defaultOutflowType;

    const resolvedCardId =
      resolvedType === 'credit'
        ? row.explicitCardId && cardById.has(row.explicitCardId)
          ? row.explicitCardId
          : suggestedCardId
        : null;

    const availableExisting = activeExistingList.filter((tx) => !consumedExistingIds.has(tx.id));
    const match = findExistingInstallmentMatch(
      {
        installmentNumber: row.installmentNumber,
        totalInstallments: row.totalInstallments,
        baseDescription: stripPluggyInstallmentCues(row.description) || row.description,
      },
      row.amount,
      resolvedCardId,
      availableExisting,
      linkedPluggyTxIds,
    );

    if (match) {
      consumedExistingIds.add(match.existingTxId);
      if (match.matchKind === 'projected_slot') {
        reconcileMatches[i] = match;
      } else {
        dedupResults[i] = {
          isDuplicate: true,
          duplicateReason: 'existing_match',
          matchedTransactionId: match.existingTxId,
        };
      }
    }
  }

  // Pass 2: Layer 2 consumptive multiset content fingerprint against remaining active DB rows
  for (let i = 0; i < parsed.rows.length; i += 1) {
    if (dedupResults[i].isDuplicate || reconcileMatches[i] !== null) continue;

    const row = parsed.rows[i];
    const bucketKey = `${row.dateYmd}|${amountToCents(row.amount)}|${row.direction}`;
    const candidates = existingBuckets.get(bucketKey);
    if (!candidates || candidates.length === 0) continue;

    const match = candidates.find(
      (candidate) =>
        !consumedExistingIds.has(candidate.id) &&
        descriptionsMatchForDedup(candidate.description, row.description)
    );

    if (match) {
      consumedExistingIds.add(match.id);
      dedupResults[i] = {
        isDuplicate: true,
        duplicateReason: 'existing_match',
        matchedTransactionId: match.id,
      };
    }
  }

  const items: BankImportPreviewItem[] = parsed.rows.map((row, idx) => {
    const dedup = dedupResults[idx];
    const reconcile = reconcileMatches[idx];

    // Resolve Prumo transaction type
    let type: Transaction['type'];
    if (row.explicitType) {
      type = row.explicitType;
    } else if (row.direction === 'inflow') {
      type = 'income';
    } else if (parsed.statementKind === 'credit_card') {
      type = 'credit';
    } else {
      type = defaultOutflowType;
    }

    // Resolve cardId (only attached for 'credit' transactions)
    let cardId: string | null = null;
    if (type === 'credit') {
      if (row.explicitCardId && cardById.has(row.explicitCardId)) {
        cardId = row.explicitCardId;
      } else {
        cardId = suggestedCardId;
      }
    }

    // Resolve Auto-Tag Preview
    let matchedTag: Pick<Tag, 'id' | 'name' | 'color'> | null = null;
    let autoTagSource: AutoTagSource = 'none';

    const keywordTagId = findMatchingTagId(row.description, tagKeywords);
    if (keywordTagId && tagById.has(keywordTagId)) {
      matchedTag = tagById.get(keywordTagId)!;
      autoTagSource = 'keyword';
    } else if (row.categoryHint) {
      const categoryTag = matchCategoryHintToTag(row.categoryHint, tags);
      if (categoryTag) {
        matchedTag = categoryTag;
        autoTagSource = 'category';
      }
    }

    const baseItem: BankImportPreviewItem = {
      key: `${row.rowIndex}-${row.dateYmd}-${amountToCents(row.amount)}`,
      dateYmd: row.dateYmd,
      amount: row.amount,
      direction: row.direction,
      description: row.description,
      type,
      tagId: matchedTag?.id ?? null,
      tagName: matchedTag?.name ?? null,
      tagColor: matchedTag?.color ?? null,
      autoTagSource,
      cardId,
      externalId: row.externalId,
      isDuplicate: dedup.isDuplicate,
      duplicateReason: dedup.duplicateReason,
      matchedTransactionId: dedup.matchedTransactionId,
      isBillPayment: row.isBillPayment,
      selected: !dedup.isDuplicate && !row.isBillPayment,
    };

    if (
      typeof row.installmentNumber === 'number' &&
      typeof row.totalInstallments === 'number' &&
      row.totalInstallments >= 2
    ) {
      baseItem.installmentNumber = row.installmentNumber;
      baseItem.totalInstallments = row.totalInstallments;
      baseItem.installmentGroupKey = row.installmentGroupKey ?? null;
      baseItem.installmentPurchaseDateYmd = row.installmentPurchaseDateYmd ?? null;
      baseItem.reconcileTargetId = reconcile?.existingTxId ?? null;
      baseItem.reconcileGroupId = reconcile?.existingGroupId ?? null;
      baseItem.expandFutureInstallments = row.installmentNumber < row.totalInstallments;
    }

    return baseItem;
  });

  return { items, suggestedCardId };
}

/**
 * Compute live summary totals and counts for the preview header.
 */
export function summarizeBankImportPreview(
  items: BankImportPreviewItem[],
  skippedCount = 0
): BankImportSummary {
  let selectedCount = 0;
  let newCount = 0;
  let duplicateCount = 0;
  let billPaymentCount = 0;
  let autoTaggedCount = 0;
  let inflowCents = 0;
  let outflowCents = 0;

  for (const item of items) {
    if (item.isDuplicate) {
      duplicateCount += 1;
    } else {
      newCount += 1;
    }
    if (item.isBillPayment) {
      billPaymentCount += 1;
    }
    if (item.tagId && item.autoTagSource !== 'none') {
      autoTaggedCount += 1;
    }
    if (item.selected) {
      selectedCount += 1;
      const cents = amountToCents(item.amount);
      if (item.type === 'income') {
        inflowCents += cents;
      } else {
        outflowCents += cents;
      }
    }
  }

  return {
    totalParsed: items.length,
    selectedCount,
    newCount,
    duplicateCount,
    billPaymentCount,
    autoTaggedCount,
    skippedCount,
    selectedInflowTotal: inflowCents / 100,
    selectedOutflowTotal: outflowCents / 100,
  };
}

/**
 * Safely parse local-only `imported_statement_refs` JSON stored in SQLite `config`.
 */
export function parseImportedStatementRefs(
  rawJson: string | null | undefined
): Record<string, string> {
  if (!rawJson || typeof rawJson !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k && typeof v === 'string' && v) {
        result[k] = v;
      }
    }
    return result;
  } catch {
    return {};
  }
}

/**
 * Merge newly imported `{ externalId: txId }` refs into existing map, pruning oldest entries
 * beyond `maxEntries` to keep local config compact.
 */
export function mergeImportedStatementRefs(
  existing: Record<string, string>,
  added: Record<string, string>,
  maxEntries = DEFAULT_MAX_IMPORTED_REFS
): Record<string, string> {
  const ordered = new Map<string, string>();
  for (const [k, v] of Object.entries(existing)) {
    if (k && v) ordered.set(k, v);
  }
  for (const [k, v] of Object.entries(added)) {
    if (!k || !v) continue;
    // Re-insert so updated keys move to most-recent tail
    ordered.delete(k);
    ordered.set(k, v);
  }

  const cap = Math.max(1, Math.trunc(maxEntries));
  const entries = Array.from(ordered.entries());
  const trimmed = entries.length > cap ? entries.slice(entries.length - cap) : entries;
  return Object.fromEntries(trimmed);
}
