import { addDays, addMonths, addWeeks, addYears } from 'date-fns';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { findMatchingTagId, type KeywordEntry } from './autoTag';
import {
  applySplitNote,
  calculateBillSplit,
  formatSplitNote,
  MAX_SPLIT_PEOPLE,
  MIN_SPLIT_PEOPLE,
  type BillSplitMode,
  type BillSplitResult,
} from './billSplit';
import { resolveCreditCardDueDate } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonIso } from './dateKey';
import { detectDuplicateTransactions } from './duplicateDetector';
import {
  calculateInstallmentPreview,
  generateInstallmentTransactions,
  type InstallmentAmountMode,
} from './installments';
import { expandRecurringTransactions } from './recurrence';

export const MAX_MCP_TRANSACTION_AMOUNT = 9_999_999_999.99;
export const MAX_MCP_TRANSACTION_CENTS = 999_999_999_999;
export const MAX_MCP_DESCRIPTION_LENGTH = 200;
export const MIN_MCP_RECURRING_COUNT = 2;
export const MAX_MCP_RECURRING_COUNT = 360;
export const MIN_MCP_INSTALLMENTS = 2;
export const MAX_MCP_INSTALLMENTS = 48;
export const MAX_MCP_BATCH_SIZE = 50;

const VALID_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

const VALID_FREQUENCIES = new Set<NonNullable<Transaction['recurringFrequency']>>([
  'daily',
  'weekly',
  'monthly',
  'yearly',
]);

const VALID_INSTALLMENT_MODES = new Set<InstallmentAmountMode>(['total', 'per_installment']);
const VALID_SPLIT_MODES = new Set<BillSplitMode>(['equal', 'custom_amount', 'custom_percent']);
const VALID_BATCH_KINDS = new Set<McpBatchItemKind>([
  'single',
  'recurring',
  'installment',
  'split',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type McpValidationErrorCode =
  | 'invalid_amount'
  | 'invalid_date'
  | 'invalid_type'
  | 'invalid_params'
  | 'limit_exceeded';

export type McpValidationResult<T> =
  | { ok: true; value: T; warnings: string[] }
  | { ok: false; error: string; code: McpValidationErrorCode };

export interface McpTransactionDraft {
  id: string;
  amount: number;
  type: Transaction['type'];
  date: string;
  dateIso: string;
  description: string;
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  isRecurring: boolean;
  recurringFrequency?: Transaction['recurringFrequency'];
  recurringIndefinite?: boolean;
  recurringCount?: number;
  installmentGroupId: string | null;
  installmentIndex: number | null;
  installmentTotal: number | null;
}

export interface McpTransactionContext {
  tags: Tag[];
  tagKeywords: KeywordEntry[];
  creditCards: CreditCard[];
  existingTransactions?: Transaction[];
  todayYmd: string;
  nowIso?: string;
  language?: 'pt' | 'en';
  idGenerator?: () => string;
}

export interface McpSingleTransactionInput {
  amount: number;
  type: Transaction['type'];
  date?: string;
  description: string;
  tagId?: string | null;
  tagName?: string | null;
  cardId?: string | null;
  cardName?: string | null;
  autoTag?: boolean;
}

export type McpRecurringFrequency = NonNullable<Transaction['recurringFrequency']>;

export interface McpRecurringTransactionInput extends McpSingleTransactionInput {
  frequency: McpRecurringFrequency;
  indefinite?: boolean;
  count?: number;
}

export interface McpRecurringTransactionOutput {
  draft: McpTransactionDraft;
  nextDates: string[];
}

export interface McpInstallmentTransactionInput extends McpSingleTransactionInput {
  count: number;
  mode?: InstallmentAmountMode;
}

export interface McpInstallmentTransactionOutput {
  groupId: string;
  mode: InstallmentAmountMode;
  count: number;
  totalAmount: number;
  perInstallment: number;
  remainderCents: number;
  drafts: McpTransactionDraft[];
  dueDates: string[];
}

export interface McpSplitTransactionInput extends McpSingleTransactionInput {
  mode?: BillSplitMode;
  peopleCount?: number;
  userAmount?: number;
  userPercent?: number | string;
  userAbsorbsRemainder?: boolean;
  counterparties?: string | string[];
  installments?: number;
  installmentMode?: InstallmentAmountMode;
}

export interface McpSplitTransactionOutput {
  split: BillSplitResult;
  splitNote: string;
  drafts: McpTransactionDraft[];
  groupId: string | null;
}

export type McpBatchItemKind = 'single' | 'recurring' | 'installment' | 'split';

export interface McpBatchTransactionItem extends McpSingleTransactionInput {
  kind?: McpBatchItemKind;
  frequency?: McpRecurringFrequency;
  indefinite?: boolean;
  count?: number;
  mode?: InstallmentAmountMode | BillSplitMode;
  peopleCount?: number;
  userAmount?: number;
  userPercent?: number | string;
  userAbsorbsRemainder?: boolean;
  counterparties?: string | string[];
  installments?: number;
  installmentMode?: InstallmentAmountMode;
}

export interface McpBatchRejectedItem {
  index: number;
  error: string;
  code: string;
}

export interface McpBatchDuplicateWarning {
  index: number;
  description: string;
  amount: number;
  matchedId: string;
  matchedDate: string;
}

export interface McpBatchTransactionPlan {
  drafts: McpTransactionDraft[];
  rejected: McpBatchRejectedItem[];
  duplicateWarnings: McpBatchDuplicateWarning[];
}

export interface McpTransactionUpdateInput {
  amount?: number;
  type?: Transaction['type'];
  date?: string;
  description?: string;
  tagId?: string | null;
  tagName?: string | null;
  cardId?: string | null;
  cardName?: string | null;
  isRecurring?: boolean;
  recurringFrequency?: Transaction['recurringFrequency'] | null;
  recurringIndefinite?: boolean;
  recurringCount?: number | null;
}

export interface McpTransactionUpdateOutput {
  id: string;
  updatedFields: Partial<Transaction>;
  dateKey: string;
}

function fail<T>(code: McpValidationErrorCode, error: string): McpValidationResult<T> {
  return { ok: false, code, error };
}

function ok<T>(value: T, warnings: string[] = []): McpValidationResult<T> {
  return { ok: true, value, warnings };
}

function isPlainObject(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasForbiddenObjectKeys(obj: object): boolean {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
  }
  return false;
}

function isForbiddenKeyValue(value: unknown): boolean {
  return typeof value === 'string' && FORBIDDEN_KEYS.has(value.trim());
}

function validateOptionalStringField(
  raw: unknown,
  fieldName: string,
): { ok: true; value: string | null; provided: boolean } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: null, provided: false };
  }
  if (raw === null) {
    return { ok: true, value: null, provided: true };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: `${fieldName} must be a string or null` };
  }
  const trimmed = raw.trim();
  if (trimmed && FORBIDDEN_KEYS.has(trimmed)) {
    return { ok: false, error: `Forbidden prototype key in "${fieldName}"` };
  }
  return { ok: true, value: trimmed || null, provided: true };
}

function resolveNowIso(ctx: McpTransactionContext): string {
  if (typeof ctx.nowIso === 'string') {
    const trimmed = ctx.nowIso.trim();
    if (trimmed && !Number.isNaN(Date.parse(trimmed))) {
      return trimmed;
    }
  }
  return new Date().toISOString();
}

function normalizeLookupName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function generateId(ctx: McpTransactionContext): string {
  if (typeof ctx.idGenerator === 'function') {
    return ctx.idGenerator();
  }
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `mcp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function validateAmount(
  raw: unknown,
): { ok: true; amount: number; cents: number } | { ok: false; error: string } {
  if (typeof raw !== 'number' || Object.is(raw, -0) || !Number.isFinite(raw)) {
    return { ok: false, error: 'Amount must be a finite positive number' };
  }
  if (raw <= 0) {
    return { ok: false, error: 'Amount must be greater than zero' };
  }
  if (raw > MAX_MCP_TRANSACTION_AMOUNT) {
    return {
      ok: false,
      error: `Amount cannot exceed ${MAX_MCP_TRANSACTION_AMOUNT}`,
    };
  }
  const scaled = raw * 100;
  const cents = Math.round(scaled);
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > MAX_MCP_TRANSACTION_CENTS) {
    return { ok: false, error: 'Amount must be representable as safe integer cents' };
  }
  const floatTolerance = Math.max(1e-6, scaled * Number.EPSILON * 16);
  if (Math.abs(scaled - cents) > floatTolerance) {
    return { ok: false, error: 'Amount cannot have more than 2 decimal places' };
  }
  return { ok: true, amount: cents / 100, cents };
}

function validateTransactionType(
  raw: unknown,
): { ok: true; type: Transaction['type'] } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !VALID_TYPES.has(raw as Transaction['type'])) {
    return {
      ok: false,
      error: 'Type must be one of: income, expense, daily, savings, credit',
    };
  }
  return { ok: true, type: raw as Transaction['type'] };
}

function validateStrictDateKey(
  rawDate: unknown,
  fallbackYmd: string,
  allowMissing: boolean,
): { ok: true; dateKey: string; dateIso: string; parsedDate: Date } | { ok: false; error: string } {
  let candidate: string;
  if (rawDate === undefined || rawDate === null || (typeof rawDate === 'string' && rawDate.trim() === '')) {
    if (!allowMissing) {
      return { ok: false, error: 'Date must be a valid YYYY-MM-DD string' };
    }
    if (typeof fallbackYmd !== 'string') {
      return { ok: false, error: 'Context todayYmd must be a valid YYYY-MM-DD string' };
    }
    candidate = fallbackYmd.trim();
  } else {
    if (typeof rawDate !== 'string') {
      return { ok: false, error: 'Date must be a YYYY-MM-DD string' };
    }
    candidate = rawDate.trim();
  }

  const parsed = parseDateKey(candidate);
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, error: `Invalid calendar date "${candidate}" (expected YYYY-MM-DD)` };
  }
  const canonicalKey = toDateKey(parsed);
  if (!canonicalKey || canonicalKey !== candidate || parsed.getFullYear() < 100 || parsed.getFullYear() > 9990) {
    return { ok: false, error: `Invalid calendar date "${candidate}" (expected YYYY-MM-DD)` };
  }
  const dateIso = toLocalNoonIso(parsed);
  if (!dateIso) {
    return { ok: false, error: `Invalid calendar date "${candidate}"` };
  }
  return { ok: true, dateKey: canonicalKey, dateIso, parsedDate: parsed };
}

function validateDescription(
  raw: unknown,
  maxLength: number = MAX_MCP_DESCRIPTION_LENGTH,
): { ok: true; description: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Description is required' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'Description cannot be empty' };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: `Description cannot exceed ${maxLength} characters`,
    };
  }
  return { ok: true, description: trimmed };
}

interface LookupIndexes {
  tagById: Map<string, Tag>;
  tagByNormalizedName: Map<string, Tag>;
  activeKeywords: KeywordEntry[];
  cardById: Map<string, CreditCard>;
  cardByNormalizedName: Map<string, CreditCard>;
}

function buildLookupIndexes(ctx: McpTransactionContext): LookupIndexes {
  const tagById = new Map<string, Tag>();
  const tagByNormalizedName = new Map<string, Tag>();

  for (const tag of ctx.tags ?? []) {
    if (!tag || tag.deletedAt != null) continue;
    const id = typeof tag.id === 'string' ? tag.id.trim() : '';
    if (!id || FORBIDDEN_KEYS.has(id)) continue;
    if (!tagById.has(id)) {
      tagById.set(id, tag);
    }
    const norm = typeof tag.name === 'string' ? normalizeLookupName(tag.name) : '';
    if (norm && !FORBIDDEN_KEYS.has(norm) && !tagByNormalizedName.has(norm)) {
      tagByNormalizedName.set(norm, tag);
    }
  }

  const activeKeywords: KeywordEntry[] = [];
  for (const entry of ctx.tagKeywords ?? []) {
    if (!entry) continue;
    const tagId = typeof entry.tagId === 'string' ? entry.tagId.trim() : '';
    if (!tagId || FORBIDDEN_KEYS.has(tagId) || !tagById.has(tagId)) continue;
    const keyword = typeof entry.keyword === 'string' ? entry.keyword : '';
    if (!keyword.trim()) continue;
    activeKeywords.push({ tagId, keyword });
  }

  const cardById = new Map<string, CreditCard>();
  const cardByNormalizedName = new Map<string, CreditCard>();

  for (const card of ctx.creditCards ?? []) {
    if (!card || card.deletedAt != null) continue;
    const id = typeof card.id === 'string' ? card.id.trim() : '';
    if (!id || FORBIDDEN_KEYS.has(id)) continue;
    if (!cardById.has(id)) {
      cardById.set(id, card);
    }
    const norm = typeof card.name === 'string' ? normalizeLookupName(card.name) : '';
    if (norm && !FORBIDDEN_KEYS.has(norm) && !cardByNormalizedName.has(norm)) {
      cardByNormalizedName.set(norm, card);
    }
  }

  return {
    tagById,
    tagByNormalizedName,
    activeKeywords,
    cardById,
    cardByNormalizedName,
  };
}

function checkPrototypeFields(raw: object): string | null {
  const record = raw as Record<string, unknown>;
  const fieldsToCheck = ['id', 'tagId', 'tagName', 'cardId', 'cardName'];
  for (const field of fieldsToCheck) {
    if (isForbiddenKeyValue(record[field])) {
      return `Forbidden prototype key in "${field}"`;
    }
  }
  return null;
}

function resolveTagSelection(
  params: {
    tagId?: unknown;
    tagName?: unknown;
    description: string;
    autoTag: boolean;
  },
  indexes: LookupIndexes,
  warnings: string[],
): { tagId: string | null; tagName: string | null } {
  const rawTagId = typeof params.tagId === 'string' ? params.tagId.trim() || null : null;
  const rawTagName = typeof params.tagName === 'string' ? params.tagName.trim() || null : null;

  if (rawTagId) {
    const matched = indexes.tagById.get(rawTagId);
    if (matched) {
      return { tagId: matched.id.trim() || null, tagName: matched.name };
    }
    warnings.push(`Tag ID "${rawTagId}" was not found or is deleted`);
  }

  if (rawTagName) {
    const norm = normalizeLookupName(rawTagName);
    const matched = norm ? indexes.tagByNormalizedName.get(norm) : undefined;
    if (matched) {
      return { tagId: matched.id.trim() || null, tagName: matched.name };
    }
    warnings.push(`Tag "${rawTagName}" was not found or is deleted`);
  }

  if (params.autoTag) {
    const autoMatchedId = findMatchingTagId(params.description, indexes.activeKeywords);
    if (autoMatchedId) {
      const matched = indexes.tagById.get(autoMatchedId.trim());
      if (matched) {
        return { tagId: matched.id.trim() || null, tagName: matched.name };
      }
    }
  }

  return { tagId: null, tagName: null };
}

function resolveCardSelection(
  params: {
    type: Transaction['type'];
    cardId?: unknown;
    cardName?: unknown;
  },
  indexes: LookupIndexes,
  warnings: string[],
): { cardId: string | null; cardName: string | null; card: CreditCard | null } {
  const rawCardId = typeof params.cardId === 'string' ? params.cardId.trim() || null : null;
  const rawCardName = typeof params.cardName === 'string' ? params.cardName.trim() || null : null;

  if (params.type !== 'credit') {
    if (rawCardId || rawCardName) {
      warnings.push(`Card ignored because transaction type "${params.type}" is not "credit"`);
    }
    return { cardId: null, cardName: null, card: null };
  }

  if (rawCardId) {
    const matched = indexes.cardById.get(rawCardId);
    if (matched) {
      return { cardId: matched.id.trim() || null, cardName: matched.name, card: matched };
    }
    warnings.push(`Credit card ID "${rawCardId}" was not found or is deleted`);
  }

  if (rawCardName) {
    const norm = normalizeLookupName(rawCardName);
    const matched = norm ? indexes.cardByNormalizedName.get(norm) : undefined;
    if (matched) {
      return { cardId: matched.id.trim() || null, cardName: matched.name, card: matched };
    }
    warnings.push(`Credit card "${rawCardName}" was not found or is deleted`);
  }

  return { cardId: null, cardName: null, card: null };
}

interface CoreValidatedFields {
  amount: number;
  cents: number;
  type: Transaction['type'];
  dateKey: string;
  dateIso: string;
  parsedDate: Date;
  description: string;
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  matchedCard: CreditCard | null;
  warnings: string[];
}

function validateCoreFields(
  raw: McpSingleTransactionInput,
  ctx: McpTransactionContext,
): McpValidationResult<CoreValidatedFields> {
  if (!isPlainObject(raw)) {
    return fail('invalid_params', 'Transaction input must be an object');
  }
  if (hasForbiddenObjectKeys(raw)) {
    return fail('invalid_params', 'Forbidden prototype key in transaction input');
  }
  const forbiddenFieldError = checkPrototypeFields(raw);
  if (forbiddenFieldError) {
    return fail('invalid_params', forbiddenFieldError);
  }

  const amountRes = validateAmount(raw.amount);
  if (!amountRes.ok) {
    return fail('invalid_amount', amountRes.error);
  }

  const typeRes = validateTransactionType(raw.type);
  if (!typeRes.ok) {
    return fail('invalid_type', typeRes.error);
  }

  const dateRes = validateStrictDateKey(raw.date, ctx.todayYmd, true);
  if (!dateRes.ok) {
    return fail('invalid_date', dateRes.error);
  }

  const descRes = validateDescription(raw.description);
  if (!descRes.ok) {
    return fail('invalid_params', descRes.error);
  }

  if (raw.autoTag !== undefined && typeof raw.autoTag !== 'boolean') {
    return fail('invalid_params', 'autoTag must be a boolean');
  }
  const autoTag = raw.autoTag !== false;

  const tagIdRes = validateOptionalStringField(raw.tagId, 'tagId');
  if (!tagIdRes.ok) return fail('invalid_params', tagIdRes.error);
  const tagNameRes = validateOptionalStringField(raw.tagName, 'tagName');
  if (!tagNameRes.ok) return fail('invalid_params', tagNameRes.error);
  const cardIdRes = validateOptionalStringField(raw.cardId, 'cardId');
  if (!cardIdRes.ok) return fail('invalid_params', cardIdRes.error);
  const cardNameRes = validateOptionalStringField(raw.cardName, 'cardName');
  if (!cardNameRes.ok) return fail('invalid_params', cardNameRes.error);

  const warnings: string[] = [];
  const indexes = buildLookupIndexes(ctx);
  const tagSelection = resolveTagSelection(
    {
      tagId: tagIdRes.value,
      tagName: tagNameRes.value,
      description: descRes.description,
      autoTag,
    },
    indexes,
    warnings,
  );
  const cardSelection = resolveCardSelection(
    {
      type: typeRes.type,
      cardId: cardIdRes.value,
      cardName: cardNameRes.value,
    },
    indexes,
    warnings,
  );

  return ok(
    {
      amount: amountRes.amount,
      cents: amountRes.cents,
      type: typeRes.type,
      dateKey: dateRes.dateKey,
      dateIso: dateRes.dateIso,
      parsedDate: dateRes.parsedDate,
      description: descRes.description,
      tagId: tagSelection.tagId,
      tagName: tagSelection.tagName,
      cardId: cardSelection.cardId,
      cardName: cardSelection.cardName,
      matchedCard: cardSelection.card,
      warnings,
    },
    warnings,
  );
}

/**
 * 1. Build and validate a single one-off transaction draft.
 */
export function buildSingleTransactionInput(
  raw: McpSingleTransactionInput,
  ctx: McpTransactionContext,
): McpValidationResult<McpTransactionDraft> {
  const coreRes = validateCoreFields(raw, ctx);
  if (!coreRes.ok) {
    return coreRes;
  }

  const c = coreRes.value;
  return ok(
    {
      id: generateId(ctx),
      amount: c.amount,
      type: c.type,
      date: c.dateKey,
      dateIso: c.dateIso,
      description: c.description,
      tagId: c.tagId,
      tagName: c.tagName,
      cardId: c.cardId,
      cardName: c.cardName,
      isRecurring: false,
      installmentGroupId: null,
      installmentIndex: null,
      installmentTotal: null,
    },
    c.warnings,
  );
}

function computeSafeRecurrenceUpperBound(
  startDate: Date,
  frequency: McpRecurringFrequency,
): Date {
  switch (frequency) {
    case 'daily':
      return addDays(startDate, 4);
    case 'weekly':
      return addWeeks(startDate, 4);
    case 'monthly':
      return addMonths(startDate, 4);
    case 'yearly':
      return addYears(startDate, 3);
  }
}

/**
 * 2. Build and validate a recurring transaction draft plus its next 3 occurrence dates.
 */
export function buildRecurringTransactionInput(
  raw: McpRecurringTransactionInput,
  ctx: McpTransactionContext,
): McpValidationResult<McpRecurringTransactionOutput> {
  const coreRes = validateCoreFields(raw, ctx);
  if (!coreRes.ok) {
    return coreRes;
  }

  const frequency = raw.frequency;
  if (typeof frequency !== 'string' || !VALID_FREQUENCIES.has(frequency)) {
    return fail(
      'invalid_params',
      'frequency must be one of: daily, weekly, monthly, yearly',
    );
  }

  if (raw.indefinite !== undefined && typeof raw.indefinite !== 'boolean') {
    return fail('invalid_params', 'indefinite must be a boolean');
  }

  const hasCount = raw.count !== undefined && raw.count !== null;
  const isIndefinite =
    raw.indefinite !== undefined ? raw.indefinite : !hasCount;

  const warnings = [...coreRes.value.warnings];
  let recurringCount: number | undefined;

  if (isIndefinite) {
    if (hasCount) {
      warnings.push('count was ignored because recurring transaction is indefinite');
    }
  } else {
    if (typeof raw.count !== 'number' || !Number.isFinite(raw.count) || !Number.isInteger(raw.count)) {
      return fail(
        'invalid_params',
        `count must be an integer between ${MIN_MCP_RECURRING_COUNT} and ${MAX_MCP_RECURRING_COUNT}`,
      );
    }
    if (raw.count < MIN_MCP_RECURRING_COUNT || raw.count > MAX_MCP_RECURRING_COUNT) {
      return fail(
        'invalid_params',
        `count must be between ${MIN_MCP_RECURRING_COUNT} and ${MAX_MCP_RECURRING_COUNT}`,
      );
    }
    recurringCount = raw.count;
  }

  const c = coreRes.value;
  const draft: McpTransactionDraft = {
    id: generateId(ctx),
    amount: c.amount,
    type: c.type,
    date: c.dateKey,
    dateIso: c.dateIso,
    description: c.description,
    tagId: c.tagId,
    tagName: c.tagName,
    cardId: c.cardId,
    cardName: c.cardName,
    isRecurring: true,
    recurringFrequency: frequency,
    recurringIndefinite: isIndefinite,
    recurringCount,
    installmentGroupId: null,
    installmentIndex: null,
    installmentTotal: null,
  };

  const txForExpansion: Transaction = {
    id: draft.id,
    amount: draft.amount,
    type: draft.type,
    date: draft.dateIso,
    tagId: draft.tagId ?? '',
    isRecurring: true,
    recurringFrequency: frequency,
    recurringIndefinite: isIndefinite,
    recurringCount,
    description: draft.description,
    cardId: draft.cardId,
  };

  const rangeStart = c.parsedDate;
  const rangeEnd = computeSafeRecurrenceUpperBound(rangeStart, frequency);
  const expanded = expandRecurringTransactions([txForExpansion], rangeStart, rangeEnd);
  const nextDates = expanded
    .slice(0, 3)
    .map((occ) => getDateKey(occ.date))
    .filter((key) => Boolean(key));

  return ok({ draft, nextDates }, warnings);
}

/**
 * 3. Build and validate monthly installment transaction drafts plus statement due dates.
 */
export function buildInstallmentTransactionInputs(
  raw: McpInstallmentTransactionInput,
  ctx: McpTransactionContext,
): McpValidationResult<McpInstallmentTransactionOutput> {
  const coreRes = validateCoreFields(raw, ctx);
  if (!coreRes.ok) {
    return coreRes;
  }

  if (
    typeof raw.count !== 'number' ||
    !Number.isFinite(raw.count) ||
    !Number.isInteger(raw.count) ||
    raw.count < MIN_MCP_INSTALLMENTS ||
    raw.count > MAX_MCP_INSTALLMENTS
  ) {
    return fail(
      'invalid_params',
      `Installment count must be an integer between ${MIN_MCP_INSTALLMENTS} and ${MAX_MCP_INSTALLMENTS}`,
    );
  }

  const mode: InstallmentAmountMode =
    raw.mode === undefined ? 'total' : raw.mode;
  if (typeof mode !== 'string' || !VALID_INSTALLMENT_MODES.has(mode)) {
    return fail('invalid_params', 'mode must be "total" or "per_installment"');
  }

  const c = coreRes.value;
  const warnings = [...c.warnings];
  const preview = calculateInstallmentPreview(c.amount, raw.count, mode);
  const totalCents = Math.round(preview.totalAmount * 100);
  if (
    !Number.isSafeInteger(totalCents) ||
    totalCents <= 0 ||
    totalCents > MAX_MCP_TRANSACTION_CENTS
  ) {
    return fail('invalid_amount', 'Total installment amount exceeds maximum allowed');
  }

  const perCents = Math.round(preview.perInstallment * 100);
  if (!Number.isSafeInteger(perCents) || perCents <= 0) {
    return fail('invalid_amount', 'Per-installment amount must be at least R$ 0.01');
  }

  const remainderCents =
    mode === 'total'
      ? c.cents - Math.floor(c.cents / raw.count) * raw.count
      : 0;

  const suffixReserve = ` (${raw.count}/${raw.count})`.length;
  const maxBaseDescLen = Math.max(1, MAX_MCP_DESCRIPTION_LENGTH - suffixReserve);
  let installmentBaseDesc = c.description;
  if (installmentBaseDesc.length > maxBaseDescLen) {
    installmentBaseDesc = installmentBaseDesc.slice(0, maxBaseDescLen).trim();
    warnings.push(
      `Description was shortened to fit installment suffix within ${MAX_MCP_DESCRIPTION_LENGTH} characters`,
    );
  }

  const groupId = generateId(ctx);
  const generated = generateInstallmentTransactions({
    amount: c.amount,
    count: raw.count,
    mode,
    startDate: c.parsedDate,
    type: c.type,
    description: installmentBaseDesc,
    tagId: c.tagId,
    groupId,
    idGenerator: () => generateId(ctx),
  });

  const hasCycleConfig =
    c.type === 'credit' &&
    c.matchedCard != null &&
    c.matchedCard.closingDay != null &&
    c.matchedCard.dueDay != null &&
    Number.isFinite(Number(c.matchedCard.closingDay)) &&
    Number.isFinite(Number(c.matchedCard.dueDay)) &&
    Number(c.matchedCard.closingDay) >= 1 &&
    Number(c.matchedCard.dueDay) >= 1;

  const drafts: McpTransactionDraft[] = [];
  const dueDates: string[] = [];

  for (let i = 0; i < generated.length; i += 1) {
    const row = generated[i];
    const dateKey = getDateKey(row.date);
    const dateIso = toLocalNoonIso(row.date);
    const coercedTagId = row.tagId ? row.tagId.trim() || null : null;
    const coercedCardId = c.type === 'credit' ? c.cardId : null;

    drafts.push({
      id: row.id,
      amount: row.amount,
      type: row.type,
      date: dateKey,
      dateIso,
      description: row.description,
      tagId: coercedTagId,
      tagName: c.tagName,
      cardId: coercedCardId,
      cardName: c.type === 'credit' ? c.cardName : null,
      isRecurring: false,
      installmentGroupId: groupId,
      installmentIndex: row.installmentIndex ?? i + 1,
      installmentTotal: row.installmentTotal ?? raw.count,
    });

    if (hasCycleConfig && c.matchedCard) {
      const due = resolveCreditCardDueDate(dateKey, c.matchedCard);
      const dueKey = toDateKey(due);
      dueDates.push(dueKey || dateKey);
    } else {
      dueDates.push(dateKey);
    }
  }

  return ok(
    {
      groupId,
      mode,
      count: raw.count,
      totalAmount: preview.totalAmount,
      perInstallment: preview.perInstallment,
      remainderCents,
      drafts,
      dueDates,
    },
    warnings,
  );
}

function normalizeCounterparties(
  raw: unknown,
): { ok: true; label: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, label: null };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, label: null };
    if (FORBIDDEN_KEYS.has(trimmed)) {
      return { ok: false, error: 'Forbidden prototype key in "counterparties"' };
    }
    return { ok: true, label: trimmed };
  }
  if (Array.isArray(raw)) {
    if (raw.length > MAX_SPLIT_PEOPLE) {
      return {
        ok: false,
        error: `counterparties cannot contain more than ${MAX_SPLIT_PEOPLE} entries`,
      };
    }
    const names: string[] = [];
    for (const item of raw) {
      if (typeof item !== 'string') {
        return { ok: false, error: 'counterparties array items must be strings' };
      }
      const trimmed = item.trim();
      if (!trimmed) continue;
      if (FORBIDDEN_KEYS.has(trimmed)) {
        return { ok: false, error: 'Forbidden prototype key in "counterparties"' };
      }
      names.push(trimmed);
    }
    return { ok: true, label: names.length > 0 ? names.join(', ') : null };
  }
  return { ok: false, error: 'counterparties must be a string or array of strings' };
}

/**
 * 4. Build and validate a bill-split transaction (optionally combined with installments).
 */
export function buildSplitTransactionInputs(
  raw: McpSplitTransactionInput,
  ctx: McpTransactionContext,
): McpValidationResult<McpSplitTransactionOutput> {
  const coreRes = validateCoreFields(raw, ctx);
  if (!coreRes.ok) {
    return coreRes;
  }

  const mode: BillSplitMode = raw.mode === undefined ? 'equal' : raw.mode;
  if (typeof mode !== 'string' || !VALID_SPLIT_MODES.has(mode)) {
    return fail(
      'invalid_params',
      'Split mode must be one of: equal, custom_amount, custom_percent',
    );
  }

  if (raw.peopleCount !== undefined) {
    if (
      typeof raw.peopleCount !== 'number' ||
      !Number.isFinite(raw.peopleCount) ||
      !Number.isInteger(raw.peopleCount) ||
      raw.peopleCount < MIN_SPLIT_PEOPLE ||
      raw.peopleCount > MAX_SPLIT_PEOPLE
    ) {
      return fail(
        'invalid_params',
        `peopleCount must be an integer between ${MIN_SPLIT_PEOPLE} and ${MAX_SPLIT_PEOPLE}`,
      );
    }
  }

  if (raw.userAbsorbsRemainder !== undefined && typeof raw.userAbsorbsRemainder !== 'boolean') {
    return fail('invalid_params', 'userAbsorbsRemainder must be a boolean');
  }

  let safeUserAmount: number | undefined;
  if (mode === 'custom_amount') {
    const userAmountRes = validateAmount(raw.userAmount);
    if (!userAmountRes.ok) {
      return fail('invalid_params', `Invalid userAmount: ${userAmountRes.error}`);
    }
    safeUserAmount = userAmountRes.amount;
  }

  let safeUserPercent: number | string | undefined;
  if (mode === 'custom_percent') {
    if (typeof raw.userPercent === 'number') {
      if (Object.is(raw.userPercent, -0) || !Number.isFinite(raw.userPercent)) {
        return fail('invalid_params', 'userPercent must be a finite number or percentage string');
      }
      safeUserPercent = raw.userPercent;
    } else if (typeof raw.userPercent === 'string') {
      if (raw.userPercent.length > 32) {
        return fail('invalid_params', 'userPercent string cannot exceed 32 characters');
      }
      if (FORBIDDEN_KEYS.has(raw.userPercent.trim())) {
        return fail('invalid_params', 'Forbidden prototype key in "userPercent"');
      }
      safeUserPercent = raw.userPercent;
    } else {
      return fail('invalid_params', 'userPercent must be a finite number or percentage string');
    }
  }

  const counterpartiesRes = normalizeCounterparties(raw.counterparties);
  if (!counterpartiesRes.ok) {
    return fail('invalid_params', counterpartiesRes.error);
  }

  const hasInstallments = raw.installments !== undefined && raw.installments !== null;
  let safeInstallmentMode: InstallmentAmountMode = 'total';
  if (hasInstallments) {
    if (
      typeof raw.installments !== 'number' ||
      !Number.isFinite(raw.installments) ||
      !Number.isInteger(raw.installments) ||
      raw.installments < MIN_MCP_INSTALLMENTS ||
      raw.installments > MAX_MCP_INSTALLMENTS
    ) {
      return fail(
        'invalid_params',
        `installments must be an integer between ${MIN_MCP_INSTALLMENTS} and ${MAX_MCP_INSTALLMENTS}`,
      );
    }
    safeInstallmentMode = raw.installmentMode === undefined ? 'total' : raw.installmentMode;
    if (typeof safeInstallmentMode !== 'string' || !VALID_INSTALLMENT_MODES.has(safeInstallmentMode)) {
      return fail('invalid_params', 'installmentMode must be "total" or "per_installment"');
    }
  }

  const c = coreRes.value;
  const split = calculateBillSplit({
    total: c.amount,
    mode,
    peopleCount: mode === 'equal' ? raw.peopleCount : undefined,
    userAbsorbsRemainder: raw.userAbsorbsRemainder,
    customAmount: safeUserAmount,
    customPercent: safeUserPercent,
  });

  if (!split.valid || split.userShare <= 0) {
    const errCode: McpValidationErrorCode =
      split.errorCode === 'invalid_total' ? 'invalid_amount' : 'invalid_params';
    return fail(
      errCode,
      split.errorCode
        ? `Invalid bill split (${split.errorCode})`
        : 'User share in bill split must be greater than zero',
    );
  }

  const language: 'pt' | 'en' = ctx.language === 'en' ? 'en' : 'pt';
  const splitNote = formatSplitNote({
    mode,
    totalAmount: split.totalAmount,
    language,
    peopleCount: split.peopleCount,
    percent: safeUserPercent,
  });

  const baseWithCounterparty = counterpartiesRes.label
    ? `${c.description} (${counterpartiesRes.label})`
    : c.description;
  let notedDescription = applySplitNote(baseWithCounterparty, splitNote);
  const warnings = [...c.warnings];

  // Reserve room for any trailing installment suffix so neither split note nor (i/N) exceeds max length
  const installmentSuffixReserve = hasInstallments
    ? ` (${raw.installments}/${raw.installments})`.length
    : 0;
  const maxNotedLength = Math.max(1, MAX_MCP_DESCRIPTION_LENGTH - installmentSuffixReserve);
  if (notedDescription.length > maxNotedLength) {
    const suffixWithSpace = ` ${splitNote}`;
    const maxBaseLen = Math.max(1, maxNotedLength - suffixWithSpace.length);
    const truncatedBase = baseWithCounterparty.slice(0, maxBaseLen).trim();
    notedDescription = applySplitNote(truncatedBase, splitNote).slice(0, maxNotedLength);
    warnings.push(
      `Description was shortened to fit split note within ${MAX_MCP_DESCRIPTION_LENGTH} characters`,
    );
  }

  if (hasInstallments && raw.installments! >= MIN_MCP_INSTALLMENTS) {
    const instRes = buildInstallmentTransactionInputs(
      {
        amount: split.userShare,
        type: c.type,
        date: c.dateKey,
        description: notedDescription,
        tagId: c.tagId,
        cardId: c.cardId,
        autoTag: false,
        count: raw.installments!,
        mode: safeInstallmentMode,
      },
      ctx,
    );
    if (!instRes.ok) {
      return instRes;
    }
    return ok(
      {
        split,
        splitNote,
        drafts: instRes.value.drafts,
        groupId: instRes.value.groupId,
      },
      Array.from(new Set([...warnings, ...instRes.warnings])),
    );
  }

  const singleRes = buildSingleTransactionInput(
    {
      amount: split.userShare,
      type: c.type,
      date: c.dateKey,
      description: notedDescription,
      tagId: c.tagId,
      cardId: c.cardId,
      autoTag: false,
    },
    ctx,
  );
  if (!singleRes.ok) {
    return singleRes;
  }

  return ok(
    {
      split,
      splitNote,
      drafts: [singleRes.value],
      groupId: null,
    },
    Array.from(new Set([...warnings, ...singleRes.warnings])),
  );
}

function draftToDetectionTransaction(
  draft: McpTransactionDraft,
  overrideId?: string,
): Transaction {
  return {
    id: overrideId ?? draft.id,
    amount: draft.amount,
    type: draft.type,
    date: draft.dateIso,
    tagId: draft.tagId ?? '',
    isRecurring: false,
    description: draft.description,
    cardId: draft.cardId,
    installmentGroupId: null,
  };
}

function findDuplicateMatchForDraft(
  draft: McpTransactionDraft,
  probeId: string,
  pool: Transaction[],
): { matchedId: string; matchedDate: string } | null {
  if (pool.length === 0) return null;

  const draftCents = Math.round(draft.amount * 100);
  const nearby: Transaction[] = [];

  for (const existing of pool) {
    if (!existing || existing.deletedAt != null) continue;
    if (existing.type !== draft.type) continue;
    const existingCents = Math.round(Number(existing.amount) * 100);
    if (!Number.isSafeInteger(existingCents) || Math.abs(existingCents - draftCents) > 1) {
      continue;
    }
    nearby.push(existing);
  }

  if (nearby.length === 0) return null;

  const probeTx = draftToDetectionTransaction(draft, probeId);
  const result = detectDuplicateTransactions([...nearby, probeTx], {
    amountToleranceCents: 1,
    maxDayDiff: 1,
  });

  for (const cluster of result.clusters) {
    const members = [cluster.keep, ...cluster.duplicates];
    const hasProbe = members.some((m) => m.id === probeId);
    if (!hasProbe) continue;

    const matched = members.find((m) => m.id !== probeId);
    if (matched) {
      return {
        matchedId: matched.id,
        matchedDate: getDateKey(matched.date),
      };
    }
  }

  return null;
}

/**
 * 5. Build and validate a batch plan of up to 50 mixed items with partial rejection
 *    and duplicate warnings against existing and earlier intra-batch transactions.
 */
export function buildBatchTransactionPlan(
  rawItems: ReadonlyArray<McpBatchTransactionItem>,
  ctx: McpTransactionContext,
): McpValidationResult<McpBatchTransactionPlan> {
  if (!Array.isArray(rawItems)) {
    return fail('invalid_params', 'Batch items must be an array');
  }
  if (rawItems.length === 0) {
    return fail('invalid_params', 'Batch items array cannot be empty');
  }
  if (rawItems.length > MAX_MCP_BATCH_SIZE) {
    return fail(
      'limit_exceeded',
      `Batch size ${rawItems.length} exceeds maximum of ${MAX_MCP_BATCH_SIZE} items`,
    );
  }

  const drafts: McpTransactionDraft[] = [];
  const rejected: McpBatchRejectedItem[] = [];
  const duplicateWarnings: McpBatchDuplicateWarning[] = [];
  const warnings: string[] = [];

  const detectionPool: Transaction[] = [...(ctx.existingTransactions ?? [])];

  for (let index = 0; index < rawItems.length; index += 1) {
    const item = rawItems[index];
    if (!isPlainObject(item)) {
      rejected.push({
        index,
        error: 'Batch item must be an object',
        code: 'invalid_params',
      });
      continue;
    }
    if (hasForbiddenObjectKeys(item)) {
      rejected.push({
        index,
        error: 'Forbidden prototype key in batch item',
        code: 'invalid_params',
      });
      continue;
    }

    const kind: McpBatchItemKind = item.kind === undefined ? 'single' : item.kind;
    if (typeof kind !== 'string' || !VALID_BATCH_KINDS.has(kind)) {
      rejected.push({
        index,
        error: `Unsupported batch item kind "${String(kind)}"`,
        code: 'invalid_params',
      });
      continue;
    }

    let itemDrafts: McpTransactionDraft[];
    let itemWarnings: string[];

    if (kind === 'single') {
      const res = buildSingleTransactionInput(item, ctx);
      if (!res.ok) {
        rejected.push({ index, error: res.error, code: res.code });
        continue;
      }
      itemDrafts = [res.value];
      itemWarnings = res.warnings;
    } else if (kind === 'recurring') {
      const res = buildRecurringTransactionInput(
        item as McpRecurringTransactionInput,
        ctx,
      );
      if (!res.ok) {
        rejected.push({ index, error: res.error, code: res.code });
        continue;
      }
      itemDrafts = [res.value.draft];
      itemWarnings = res.warnings;
    } else if (kind === 'installment') {
      const res = buildInstallmentTransactionInputs(
        {
          ...item,
          count: item.count as number,
          mode: item.mode as InstallmentAmountMode | undefined,
        },
        ctx,
      );
      if (!res.ok) {
        rejected.push({ index, error: res.error, code: res.code });
        continue;
      }
      itemDrafts = res.value.drafts;
      itemWarnings = res.warnings;
    } else {
      const res = buildSplitTransactionInputs(
        {
          ...item,
          mode: item.mode as BillSplitMode | undefined,
        },
        ctx,
      );
      if (!res.ok) {
        rejected.push({ index, error: res.error, code: res.code });
        continue;
      }
      itemDrafts = res.value.drafts;
      itemWarnings = res.warnings;
    }

    for (const w of itemWarnings) {
      warnings.push(`[item #${index}] ${w}`);
    }

    // Check duplicates against existingTransactions + earlier batch items (before adding this item)
    for (let dIdx = 0; dIdx < itemDrafts.length; dIdx += 1) {
      const draft = itemDrafts[dIdx];
      const probeId = `__mcp_batch_probe_${index}_${dIdx}`;
      const match = findDuplicateMatchForDraft(draft, probeId, detectionPool);
      if (match) {
        duplicateWarnings.push({
          index,
          description: draft.description,
          amount: draft.amount,
          matchedId: match.matchedId,
          matchedDate: match.matchedDate,
        });
        break;
      }
    }

    for (const draft of itemDrafts) {
      drafts.push(draft);
      detectionPool.push(draftToDetectionTransaction(draft));
    }
  }

  return ok({ drafts, rejected, duplicateWarnings }, warnings);
}

/**
 * 6. Validate and build a partial update patch for an existing transaction.
 */
export function buildTransactionUpdatePatch(
  existing: Transaction,
  patch: McpTransactionUpdateInput,
  ctx: McpTransactionContext,
): McpValidationResult<McpTransactionUpdateOutput> {
  if (!existing || typeof existing !== 'object') {
    return fail('invalid_params', 'Existing transaction is required');
  }
  const existingId = typeof existing.id === 'string' ? existing.id.trim() : '';
  if (!existingId || FORBIDDEN_KEYS.has(existingId)) {
    return fail('invalid_params', 'Invalid transaction ID');
  }
  if (existingId.startsWith('virtual-') || existingId.includes('__occ_')) {
    return fail('invalid_params', 'Cannot update a virtual or occurrence transaction ID');
  }
  if (existing.deletedAt != null) {
    return fail('invalid_params', 'Cannot update a deleted transaction');
  }

  if (!isPlainObject(patch)) {
    return fail('invalid_params', 'Update patch must be an object');
  }
  if (hasForbiddenObjectKeys(patch)) {
    return fail('invalid_params', 'Forbidden prototype key in update patch');
  }
  const forbiddenFieldError = checkPrototypeFields(patch);
  if (forbiddenFieldError) {
    return fail('invalid_params', forbiddenFieldError);
  }

  const updatedFields: Partial<Transaction> = {};
  const warnings: string[] = [];
  const indexes = buildLookupIndexes(ctx);

  const patchRecord = patch as Record<string, unknown>;
  const immutableFields = [
    'id',
    'userId',
    'deletedAt',
    'updatedAt',
    'installmentGroupId',
    'installmentIndex',
    'installmentTotal',
    'debtId',
  ];
  for (const field of immutableFields) {
    if (patchRecord[field] === undefined) continue;
    if (field === 'id' && patchRecord[field] === existingId) continue;
    warnings.push(`Ignored immutable field "${field}"`);
  }

  if (patch.amount !== undefined) {
    const amountRes = validateAmount(patch.amount);
    if (!amountRes.ok) {
      return fail('invalid_amount', amountRes.error);
    }
    updatedFields.amount = amountRes.amount;
  }

  if (patch.type !== undefined) {
    const typeRes = validateTransactionType(patch.type);
    if (!typeRes.ok) {
      return fail('invalid_type', typeRes.error);
    }
    updatedFields.type = typeRes.type;
  }

  const resultingType = updatedFields.type ?? existing.type;

  let dateKey = getDateKey(existing.date);
  if (patch.date !== undefined) {
    const dateRes = validateStrictDateKey(patch.date, ctx.todayYmd, false);
    if (!dateRes.ok) {
      return fail('invalid_date', dateRes.error);
    }
    updatedFields.date = dateRes.dateIso;
    dateKey = dateRes.dateKey;
  }

  if (patch.description !== undefined) {
    const descRes = validateDescription(patch.description);
    if (!descRes.ok) {
      return fail('invalid_params', descRes.error);
    }
    updatedFields.description = descRes.description;
  }

  const patchTagIdRes = validateOptionalStringField(patch.tagId, 'tagId');
  if (!patchTagIdRes.ok) return fail('invalid_params', patchTagIdRes.error);
  const patchTagNameRes = validateOptionalStringField(patch.tagName, 'tagName');
  if (!patchTagNameRes.ok) return fail('invalid_params', patchTagNameRes.error);

  if (patchTagIdRes.provided || patchTagNameRes.provided) {
    if (!patchTagIdRes.value && !patchTagNameRes.value) {
      updatedFields.tagId = '';
    } else {
      const resolvedTag = resolveTagSelection(
        {
          tagId: patchTagIdRes.value,
          tagName: patchTagNameRes.value,
          description: updatedFields.description ?? existing.description ?? '',
          autoTag: false,
        },
        indexes,
        warnings,
      );
      if (resolvedTag.tagId) {
        updatedFields.tagId = resolvedTag.tagId;
      } else {
        warnings.push('Existing tag was kept because the requested tag was not found or is deleted');
      }
    }
  }

  const patchCardIdRes = validateOptionalStringField(patch.cardId, 'cardId');
  if (!patchCardIdRes.ok) return fail('invalid_params', patchCardIdRes.error);
  const patchCardNameRes = validateOptionalStringField(patch.cardName, 'cardName');
  if (!patchCardNameRes.ok) return fail('invalid_params', patchCardNameRes.error);

  if (resultingType !== 'credit') {
    if (patchCardIdRes.value || patchCardNameRes.value) {
      warnings.push(`Card ignored because transaction type "${resultingType}" is not "credit"`);
    }
    if (
      existing.cardId != null ||
      patch.type !== undefined ||
      patchCardIdRes.provided ||
      patchCardNameRes.provided
    ) {
      updatedFields.cardId = null;
    }
  } else if (patchCardIdRes.provided || patchCardNameRes.provided) {
    if (!patchCardIdRes.value && !patchCardNameRes.value) {
      updatedFields.cardId = null;
    } else {
      const resolvedCard = resolveCardSelection(
        {
          type: resultingType,
          cardId: patchCardIdRes.value,
          cardName: patchCardNameRes.value,
        },
        indexes,
        warnings,
      );
      if (resolvedCard.cardId) {
        updatedFields.cardId = resolvedCard.cardId;
      } else {
        warnings.push('Existing credit card was kept because the requested card was not found or is deleted');
      }
    }
  }

  const hasRecurrenceChange =
    patch.isRecurring !== undefined ||
    patch.recurringFrequency !== undefined ||
    patch.recurringIndefinite !== undefined ||
    patch.recurringCount !== undefined;

  if (hasRecurrenceChange) {
    if (patch.isRecurring !== undefined && typeof patch.isRecurring !== 'boolean') {
      return fail('invalid_params', 'isRecurring must be a boolean');
    }
    if (
      patch.recurringIndefinite !== undefined &&
      typeof patch.recurringIndefinite !== 'boolean'
    ) {
      return fail('invalid_params', 'recurringIndefinite must be a boolean');
    }
    if (
      patch.recurringFrequency !== undefined &&
      patch.recurringFrequency !== null &&
      (typeof patch.recurringFrequency !== 'string' ||
        !VALID_FREQUENCIES.has(patch.recurringFrequency))
    ) {
      return fail(
        'invalid_params',
        'recurringFrequency must be one of: daily, weekly, monthly, yearly',
      );
    }
    if (patch.recurringCount !== undefined && patch.recurringCount !== null) {
      if (
        typeof patch.recurringCount !== 'number' ||
        !Number.isFinite(patch.recurringCount) ||
        !Number.isInteger(patch.recurringCount) ||
        patch.recurringCount < MIN_MCP_RECURRING_COUNT ||
        patch.recurringCount > MAX_MCP_RECURRING_COUNT
      ) {
        return fail(
          'invalid_params',
          `recurringCount must be an integer between ${MIN_MCP_RECURRING_COUNT} and ${MAX_MCP_RECURRING_COUNT}`,
        );
      }
    }

    const nextIsRecurring =
      patch.isRecurring !== undefined ? patch.isRecurring : Boolean(existing.isRecurring);

    if (nextIsRecurring && existing.installmentGroupId) {
      return fail('invalid_params', 'Installment transactions cannot be marked recurring');
    }

    if (!nextIsRecurring) {
      if (patch.isRecurring === false) {
        updatedFields.isRecurring = false;
        updatedFields.recurringFrequency = undefined;
        updatedFields.recurringIndefinite = true;
        updatedFields.recurringCount = undefined;
      } else {
        return fail(
          'invalid_params',
          'Cannot set recurrence fields on a non-recurring transaction without isRecurring: true',
        );
      }
    } else {
      if (patch.recurringFrequency === null) {
        return fail(
          'invalid_params',
          'recurringFrequency cannot be cleared while isRecurring is true',
        );
      }
      const freq = patch.recurringFrequency ?? existing.recurringFrequency;
      if (!freq || !VALID_FREQUENCIES.has(freq)) {
        return fail(
          'invalid_params',
          'recurringFrequency is required when isRecurring is true',
        );
      }

      const hasPatchCount = patch.recurringCount !== undefined && patch.recurringCount !== null;
      const nextIndefinite =
        patch.recurringIndefinite !== undefined
          ? patch.recurringIndefinite
          : hasPatchCount
            ? false
            : existing.recurringIndefinite !== false;

      if (patch.isRecurring !== undefined) {
        updatedFields.isRecurring = true;
      }
      if (patch.recurringFrequency !== undefined || patch.isRecurring === true) {
        updatedFields.recurringFrequency = freq;
      }

      if (nextIndefinite) {
        if (hasPatchCount) {
          warnings.push('recurringCount was ignored because recurringIndefinite is true');
        }
        if (
          patch.recurringIndefinite !== undefined ||
          patch.isRecurring === true ||
          patch.recurringCount === null
        ) {
          updatedFields.recurringIndefinite = true;
          updatedFields.recurringCount = undefined;
        }
      } else {
        if (patch.recurringCount === null) {
          return fail(
            'invalid_params',
            'recurringCount cannot be cleared while recurringIndefinite is false',
          );
        }
        const nextCount = patch.recurringCount ?? existing.recurringCount;
        if (
          nextCount === undefined ||
          nextCount === null ||
          typeof nextCount !== 'number' ||
          !Number.isInteger(nextCount) ||
          nextCount < MIN_MCP_RECURRING_COUNT ||
          nextCount > MAX_MCP_RECURRING_COUNT
        ) {
          return fail(
            'invalid_params',
            `recurringCount must be an integer between ${MIN_MCP_RECURRING_COUNT} and ${MAX_MCP_RECURRING_COUNT}`,
          );
        }
        updatedFields.recurringIndefinite = false;
        updatedFields.recurringCount = nextCount;
      }
    }
  }

  if (Object.keys(updatedFields).length === 0) {
    return fail(
      'invalid_params',
      warnings[0] ?? 'At least one field to update must be provided',
    );
  }

  updatedFields.updatedAt = resolveNowIso(ctx);

  return ok(
    {
      id: existingId,
      updatedFields,
      dateKey,
    },
    warnings,
  );
}
