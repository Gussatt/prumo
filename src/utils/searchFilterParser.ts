import type { Transaction } from '../db/db';

export function normalizeSearchText(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

export type AmountComparisonOp = '>' | '>=' | '<' | '<=' | '=';

export interface AmountFilter {
  op: AmountComparisonOp;
  cents: number;
}

export type SearchFilterChipKind = 'amount' | 'type' | 'tag' | 'untagged' | 'month';

export interface SearchFilterChip {
  kind: SearchFilterChipKind;
  raw: string;
  start: number;
  end: number;
  isValid: boolean;
  op?: AmountComparisonOp;
  cents?: number;
  txType?: Transaction['type'] | null;
  tagQuery?: string;
  month?: string;
}

export interface ParsedSearchQuery {
  hasFilters: boolean;
  hasInvalidFilter: boolean;
  hasIncompleteOperator: boolean;
  chips: SearchFilterChip[];
  freeTextTokens: string[];
  quotedPhrases: string[];
  amountFilters: AmountFilter[];
  typeFilters: Transaction['type'][];
  tagFilters: string[];
  untagged: boolean;
  monthFilters: string[];
}

export function shouldSuppressQuickAdd(parsed: ParsedSearchQuery): boolean {
  return parsed.hasFilters || parsed.hasIncompleteOperator || parsed.quotedPhrases.length > 0;
}

interface RawToken {
  raw: string;
  start: number;
  end: number;
  isStandaloneQuoted: boolean;
  quoteContent?: string;
}

const TYPE_ALIAS_MAP = new Map<string, Transaction['type']>([
  ['income', 'income'],
  ['entrada', 'income'],
  ['entradas', 'income'],
  ['receita', 'income'],
  ['receitas', 'income'],
  ['salario', 'income'],
  ['salarios', 'income'],

  ['expense', 'expense'],
  ['expenses', 'expense'],
  ['saida', 'expense'],
  ['saidas', 'expense'],
  ['despesa', 'expense'],
  ['despesas', 'expense'],
  ['fixa', 'expense'],
  ['fixas', 'expense'],

  ['daily', 'daily'],
  ['diario', 'daily'],
  ['diaria', 'daily'],
  ['diarios', 'daily'],
  ['diarias', 'daily'],

  ['savings', 'savings'],
  ['saving', 'savings'],
  ['economia', 'savings'],
  ['economias', 'savings'],
  ['investimento', 'savings'],
  ['investimentos', 'savings'],
  ['poupanca', 'savings'],

  ['credit', 'credit'],
  ['cartao', 'credit'],
  ['cartoes', 'credit'],
  ['credito', 'credit'],
  ['card', 'credit'],
  ['cards', 'credit'],
]);

const UNTAGGED_ALIASES = new Set(['untagged', 'sem-tag', 'semtag']);
const VALID_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const INCOMPLETE_MONTH_RE = /^(?:\d{1,4}|\d{4}-|\d{4}-[01])$/;
const AMOUNT_PREFIX_ONLY_RE = /^(>=|<=|>|<|=)(?:r\$?)?$/i;
const AMOUNT_TOKEN_RE = /^(>=|<=|>|<|=)(?:r\$)?(\d[\d.,]*)$/i;
const INVALID_AMOUNT_TOKEN_RE =
  /^(>=|<=|>|<|=)(?:r\$)?(?:-\d[\d.,]*(?:e[+-]?\d+)?|\d[\d.,]*e[+-]?\d+)$/i;
const INVALID_AMOUNT_VALUE_RE = /^(?:-\d[\d.,]*(?:e[+-]?\d+)?|\d[\d.,]*e[+-]?\d+)$/i;
const MAX_SEARCH_AMOUNT = 9_999_999_999.99;

function scanRawTokens(query: string): RawToken[] {
  const tokens: RawToken[] = [];
  let i = 0;

  while (i < query.length) {
    while (i < query.length && /\s/.test(query[i])) {
      i++;
    }
    if (i >= query.length) break;

    const start = i;
    const firstChar = query[i];

    if (firstChar === '"' || firstChar === "'") {
      const quote = firstChar;
      i++;
      const contentStart = i;
      while (i < query.length && query[i] !== quote) {
        i++;
      }
      const quoteContent = query.slice(contentStart, i);
      if (i < query.length && query[i] === quote) {
        i++;
      }
      tokens.push({
        raw: query.slice(start, i),
        start,
        end: i,
        isStandaloneQuoted: true,
        quoteContent,
      });
      continue;
    }

    let activeQuote: string | null = null;
    while (i < query.length) {
      const ch = query[i];
      if (activeQuote) {
        if (
          ch === '\\' &&
          i + 1 < query.length &&
          (query[i + 1] === activeQuote || query[i + 1] === '\\')
        ) {
          i += 2;
          continue;
        }
        if (ch === activeQuote) {
          activeQuote = null;
        }
        i++;
      } else {
        if (/\s/.test(ch)) {
          break;
        }
        if (ch === '"' || ch === "'") {
          activeQuote = ch;
        }
        i++;
      }
    }

    tokens.push({
      raw: query.slice(start, i),
      start,
      end: i,
      isStandaloneQuoted: false,
    });
  }

  return tokens;
}

function isEscapedChar(value: string, index: number): boolean {
  let backslashes = 0;
  for (let j = index - 1; j >= 0 && value[j] === '\\'; j--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function unescapeQuotedValue(value: string, quote: string): string {
  let result = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (
      ch === '\\' &&
      i + 1 < value.length &&
      (value[i + 1] === quote || value[i + 1] === '\\')
    ) {
      result += value[i + 1];
      i++;
    } else {
      result += ch;
    }
  }
  return result;
}

function stripOptionalQuotes(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '';
  const first = trimmed[0];
  if (first !== '"' && first !== "'") return trimmed;
  const hasClosingQuote =
    trimmed.length >= 2 &&
    trimmed[trimmed.length - 1] === first &&
    !isEscapedChar(trimmed, trimmed.length - 1);
  const inner = hasClosingQuote ? trimmed.slice(1, -1) : trimmed.slice(1);
  return unescapeQuotedValue(inner, first);
}

export function parseAmountToCents(rawNumeric: string): number | null {
  const cleaned = rawNumeric
    .trim()
    .replace(/^r\$/i, '')
    .trim();
  if (!cleaned || !/^\d[\d.,]*$/.test(cleaned)) return null;
  if (/[.,]{2,}/.test(cleaned)) return null;

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;

  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // PT-BR format: 1.200,50
      const intSection = cleaned.slice(0, lastComma);
      const decSection = cleaned.slice(lastComma + 1);
      if (!/^(?:\d+|\d{1,3}(?:\.\d{3})*)$/.test(intSection)) return null;
      if (!/^\d*$/.test(decSection)) return null;
      normalized = `${intSection.replace(/\./g, '')}${decSection ? `.${decSection}` : ''}`;
    } else {
      // EN format: 1,200.50
      const intSection = cleaned.slice(0, lastDot);
      const decSection = cleaned.slice(lastDot + 1);
      if (!/^(?:\d+|\d{1,3}(?:,\d{3})*)$/.test(intSection)) return null;
      if (!/^\d*$/.test(decSection)) return null;
      normalized = `${intSection.replace(/,/g, '')}${decSection ? `.${decSection}` : ''}`;
    }
  } else if (lastComma > -1) {
    const firstComma = cleaned.indexOf(',');
    if (firstComma !== lastComma) {
      if (!/^\d{1,3}(?:,\d{3})+$/.test(cleaned)) return null;
      normalized = cleaned.replace(/,/g, '');
    } else {
      const intSection = cleaned.slice(0, lastComma);
      const decSection = cleaned.slice(lastComma + 1);
      if (decSection.length === 3 && intSection !== '0' && intSection.length <= 3) {
        normalized = `${intSection}${decSection}`;
      } else {
        normalized = `${intSection}${decSection ? `.${decSection}` : ''}`;
      }
    }
  } else if (lastDot > -1) {
    const firstDot = cleaned.indexOf('.');
    if (firstDot !== lastDot) {
      if (!/^\d{1,3}(?:\.\d{3})+$/.test(cleaned)) return null;
      normalized = cleaned.replace(/\./g, '');
    } else {
      const intSection = cleaned.slice(0, lastDot);
      const decSection = cleaned.slice(lastDot + 1);
      if (decSection.length === 3 && intSection !== '0' && intSection.length <= 3) {
        normalized = `${intSection}${decSection}`;
      } else {
        normalized = `${intSection}${decSection ? `.${decSection}` : ''}`;
      }
    }
  }

  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0 || value > MAX_SEARCH_AMOUNT) return null;
  return Math.round(value * 100);
}

export function parseSearchFilters(query: string): ParsedSearchQuery {
  const chips: SearchFilterChip[] = [];
  const freeTextTokens: string[] = [];
  const quotedPhrases: string[] = [];
  const amountFilters: AmountFilter[] = [];
  const typeFilters: Transaction['type'][] = [];
  const tagFilters: string[] = [];
  const monthFilters: string[] = [];
  let untagged = false;
  let hasInvalidFilter = false;
  let hasIncompleteOperator = false;

  const rawTokens = scanRawTokens(query);

  for (let idx = 0; idx < rawTokens.length; idx++) {
    const token = rawTokens[idx];
    const isTrailing = idx === rawTokens.length - 1;

    if (token.isStandaloneQuoted) {
      const normalizedPhrase = normalizeSearchText(token.quoteContent ?? '');
      if (normalizedPhrase) {
        quotedPhrases.push(normalizedPhrase);
      }
      continue;
    }

    // Handle separated amount operators like "> 200", "> R$ 200", ">= R$1.200,50"
    const prefixOnlyMatch = AMOUNT_PREFIX_ONLY_RE.exec(token.raw);
    if (prefixOnlyMatch) {
      const op = prefixOnlyMatch[1] as AmountComparisonOp;
      const suffix = token.raw.slice(op.length).toLowerCase();
      const hasRPrefix = suffix.includes('r');
      const hasIncompleteRPrefix = hasRPrefix && !suffix.endsWith('$');
      const next = rawTokens[idx + 1];

      if (hasIncompleteRPrefix) {
        if (isTrailing) {
          // Incomplete trailing operator like ">R"
          hasIncompleteOperator = true;
          continue;
        }
      } else {
        if (!hasRPrefix && next && !next.isStandaloneQuoted && /^r\$$/i.test(next.raw)) {
          const numTok = rawTokens[idx + 2];
          if (
            numTok &&
            !numTok.isStandaloneQuoted &&
            (/^\d[\d.,]*$/.test(numTok.raw) || INVALID_AMOUNT_VALUE_RE.test(numTok.raw))
          ) {
            const combinedRaw = query.slice(token.start, numTok.end);
            const cents = INVALID_AMOUNT_VALUE_RE.test(numTok.raw)
              ? null
              : parseAmountToCents(numTok.raw);
            if (cents !== null) {
              amountFilters.push({ op, cents });
              chips.push({
                kind: 'amount',
                raw: combinedRaw,
                start: token.start,
                end: numTok.end,
                isValid: true,
                op,
                cents,
              });
            } else {
              hasInvalidFilter = true;
              chips.push({
                kind: 'amount',
                raw: combinedRaw,
                start: token.start,
                end: numTok.end,
                isValid: false,
                op,
              });
            }
            idx += 2;
            continue;
          }
          if (idx + 1 === rawTokens.length - 1) {
            // Trailing "> R$" while typing
            hasIncompleteOperator = true;
            idx += 1;
            continue;
          }
        }

        if (next && !next.isStandaloneQuoted) {
          const nextMatch = /^(?:(r\$))?(\d[\d.,]*)$/i.exec(next.raw);
          if (nextMatch && !(hasRPrefix && nextMatch[1])) {
            const combinedRaw = query.slice(token.start, next.end);
            const cents = parseAmountToCents(nextMatch[2]);
            if (cents !== null) {
              amountFilters.push({ op, cents });
              chips.push({
                kind: 'amount',
                raw: combinedRaw,
                start: token.start,
                end: next.end,
                isValid: true,
                op,
                cents,
              });
            } else {
              hasInvalidFilter = true;
              chips.push({
                kind: 'amount',
                raw: combinedRaw,
                start: token.start,
                end: next.end,
                isValid: false,
                op,
              });
            }
            idx += 1;
            continue;
          }

          const invalidNextMatch =
            /^(?:(r\$))?(-\d[\d.,]*(?:e[+-]?\d+)?|\d[\d.,]*e[+-]?\d+)$/i.exec(next.raw);
          if (invalidNextMatch && !(hasRPrefix && invalidNextMatch[1])) {
            hasInvalidFilter = true;
            chips.push({
              kind: 'amount',
              raw: query.slice(token.start, next.end),
              start: token.start,
              end: next.end,
              isValid: false,
              op,
            });
            idx += 1;
            continue;
          }
        }

        if (isTrailing || (idx === rawTokens.length - 2 && next && /^r\$?$/i.test(next.raw))) {
          // Incomplete trailing operator like ">", ">=", ">R$", "> R"
          hasIncompleteOperator = true;
          if (next && /^r\$?$/i.test(next.raw)) {
            idx += 1;
          }
          continue;
        }

        if (hasRPrefix) {
          // Explicit ">R$ ..." without a valid numeric operand should never trigger Quick Add
          hasIncompleteOperator = true;
        }
      }
    }

    // Handle single-token amount comparisons: >200, >=1.200,50, <R$50, <=50.00, =100
    const amountMatch = AMOUNT_TOKEN_RE.exec(token.raw);
    if (amountMatch) {
      const op = amountMatch[1] as AmountComparisonOp;
      const cents = parseAmountToCents(amountMatch[2]);
      if (cents !== null) {
        amountFilters.push({ op, cents });
        chips.push({
          kind: 'amount',
          raw: token.raw,
          start: token.start,
          end: token.end,
          isValid: true,
          op,
          cents,
        });
      } else {
        hasInvalidFilter = true;
        chips.push({
          kind: 'amount',
          raw: token.raw,
          start: token.start,
          end: token.end,
          isValid: false,
          op,
        });
      }
      continue;
    }

    // Handle invalid negative or scientific-notation amount tokens like >-50, >1e16
    const invalidAmountMatch = INVALID_AMOUNT_TOKEN_RE.exec(token.raw);
    if (invalidAmountMatch) {
      const op = invalidAmountMatch[1] as AmountComparisonOp;
      hasInvalidFilter = true;
      chips.push({
        kind: 'amount',
        raw: token.raw,
        start: token.start,
        end: token.end,
        isValid: false,
        op,
      });
      continue;
    }

    // Handle key:value operators (type:, tag:, month:)
    const lowerRaw = token.raw.toLowerCase();

    if (lowerRaw.startsWith('type:')) {
      const valueRaw = stripOptionalQuotes(token.raw.slice(5));
      const normalizedTypeVal = normalizeSearchText(valueRaw);
      if (!normalizedTypeVal) {
        // Incomplete "type:" or 'type:""' while typing
        hasIncompleteOperator = true;
        continue;
      }
      const mappedType = TYPE_ALIAS_MAP.get(normalizedTypeVal) ?? null;
      if (mappedType) {
        typeFilters.push(mappedType);
        chips.push({
          kind: 'type',
          raw: token.raw,
          start: token.start,
          end: token.end,
          isValid: true,
          txType: mappedType,
        });
      } else {
        hasInvalidFilter = true;
        chips.push({
          kind: 'type',
          raw: token.raw,
          start: token.start,
          end: token.end,
          isValid: false,
          txType: null,
        });
      }
      continue;
    }

    if (lowerRaw.startsWith('tag:')) {
      const valueRaw = stripOptionalQuotes(token.raw.slice(4));
      const normalizedTagVal = normalizeSearchText(valueRaw);
      if (!normalizedTagVal) {
        // Incomplete "tag:" while typing
        hasIncompleteOperator = true;
        continue;
      }
      tagFilters.push(normalizedTagVal);
      chips.push({
        kind: 'tag',
        raw: token.raw,
        start: token.start,
        end: token.end,
        isValid: true,
        tagQuery: normalizedTagVal,
      });
      continue;
    }

    if (lowerRaw.startsWith('month:')) {
      const valueRaw = stripOptionalQuotes(token.raw.slice(6)).trim();
      if (!valueRaw || (isTrailing && INCOMPLETE_MONTH_RE.test(valueRaw))) {
        // Incomplete "month:", "month:2026", "month:2026-", "month:2026-0", "month:2026-1"
        hasIncompleteOperator = true;
        continue;
      }
      if (VALID_MONTH_RE.test(valueRaw)) {
        monthFilters.push(valueRaw);
        chips.push({
          kind: 'month',
          raw: token.raw,
          start: token.start,
          end: token.end,
          isValid: true,
          month: valueRaw,
        });
      } else {
        hasInvalidFilter = true;
        chips.push({
          kind: 'month',
          raw: token.raw,
          start: token.start,
          end: token.end,
          isValid: false,
          month: valueRaw,
        });
      }
      continue;
    }

    const normalizedToken = normalizeSearchText(token.raw);
    if (!normalizedToken) continue;

    if (UNTAGGED_ALIASES.has(normalizedToken)) {
      untagged = true;
      chips.push({
        kind: 'untagged',
        raw: token.raw,
        start: token.start,
        end: token.end,
        isValid: true,
      });
      continue;
    }

    freeTextTokens.push(normalizedToken);
  }

  return {
    hasFilters: chips.length > 0,
    hasInvalidFilter,
    hasIncompleteOperator,
    chips,
    freeTextTokens,
    quotedPhrases,
    amountFilters,
    typeFilters,
    tagFilters,
    untagged,
    monthFilters,
  };
}

export function removeFilterToken(query: string, chip: Pick<SearchFilterChip, 'raw' | 'start' | 'end'>): string {
  if (!query || !chip.raw) return query || '';

  let start = chip.start;
  let end = chip.end;

  if (
    start < 0 ||
    end > query.length ||
    start >= end ||
    query.slice(start, end) !== chip.raw
  ) {
    const fallbackIdx = query.indexOf(chip.raw);
    if (fallbackIdx === -1) {
      return query;
    }
    start = fallbackIdx;
    end = fallbackIdx + chip.raw.length;
  }

  const left = query.slice(0, start);
  const right = query.slice(end);

  if (!left.trim()) {
    return right.trim();
  }
  if (!right.trim()) {
    return left.trim();
  }

  const leftTrimmed = left.replace(/\s+$/, '');
  const rightTrimmed = right.replace(/^\s+/, '');
  const hadSeparator = /\s$/.test(left) || /^\s/.test(right);

  return (hadSeparator ? `${leftTrimmed} ${rightTrimmed}` : `${leftTrimmed}${rightTrimmed}`).trim();
}

export interface TrailingTagQuery {
  start: number;
  end: number;
  raw: string;
  partial: string;
}

export function getTrailingTagQuery(query: string): TrailingTagQuery | null {
  if (!query) return null;
  const tokens = scanRawTokens(query);
  const last = tokens[tokens.length - 1];
  if (!last || last.end !== query.length || last.isStandaloneQuoted) {
    return null;
  }
  if (!last.raw.toLowerCase().startsWith('tag:')) {
    return null;
  }
  const valueRaw = stripOptionalQuotes(last.raw.slice(4));
  return {
    start: last.start,
    end: last.end,
    raw: last.raw,
    partial: normalizeSearchText(valueRaw),
  };
}

export function formatTagFilterToken(tagName: string): string {
  const trimmed = tagName.trim();
  if (!trimmed) return 'tag:';
  const hasDoubleQuote = trimmed.includes('"');
  const hasSingleQuote = trimmed.includes("'");
  if (hasDoubleQuote && !hasSingleQuote) {
    return `tag:'${trimmed.replace(/\\/g, '\\\\')}'`;
  }
  if (/\s/.test(trimmed) || hasDoubleQuote || hasSingleQuote) {
    const escaped = hasDoubleQuote
      ? trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
      : trimmed.replace(/\\/g, '\\\\');
    return `tag:"${escaped}"`;
  }
  return `tag:${trimmed}`;
}

