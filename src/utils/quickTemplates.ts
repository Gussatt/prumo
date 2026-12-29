import type { Transaction } from '../db/db';
import type { QuickTransactionInput } from '../hooks/useTransaction';
import { parseDateKey } from './dateKey';

export const QUICK_TEMPLATES_CONFIG_KEY = 'quick_templates_v1';
export const MAX_QUICK_TEMPLATES = 12;
export const MAX_TEMPLATE_DESCRIPTION_LENGTH = 80;

export interface QuickTemplate {
  id: string;
  description: string;
  amount: number;
  type: Transaction['type'];
  tagId: string | null;
  cardId: string | null;
  createdAt: string;
}

export interface QuickTemplateCandidate {
  id?: string;
  description: string;
  amount: number;
  type: Transaction['type'];
  tagId?: string | null;
  cardId?: string | null;
  createdAt?: string;
}

export type AddQuickTemplateStatus = 'added' | 'duplicate' | 'limit_reached' | 'invalid';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

let fallbackIdSeq = 0;

function generateFallbackId(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  fallbackIdSeq += 1;
  return `qtpl-${Date.now()}-${fallbackIdSeq}`;
}

function hasForbiddenOwnKey(obj: object): boolean {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      return true;
    }
  }
  return false;
}

function parseRequiredId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || FORBIDDEN_KEYS.has(trimmed)) return null;
  return trimmed;
}

function parseOptionalId(raw: unknown): { valid: boolean; value: string | null } {
  if (raw === null || raw === undefined || raw === '') {
    return { valid: true, value: null };
  }
  if (typeof raw !== 'string') {
    return { valid: false, value: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, value: null };
  }
  if (FORBIDDEN_KEYS.has(trimmed)) {
    return { valid: false, value: null };
  }
  return { valid: true, value: trimmed };
}

function replaceControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 31 || code === 127) {
      out += ' ';
    } else {
      out += raw[i];
    }
  }
  return out;
}

function sliceSafeUtf16(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  let sliced = text.slice(0, maxLength);
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  // Avoid splitting a UTF-16 surrogate pair when truncating emoji-ending descriptions.
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    sliced = sliced.slice(0, -1);
  }
  return sliced;
}

function normalizeDescription(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const sanitized = replaceControlChars(raw).trim();
  const trimmed = sliceSafeUtf16(sanitized, MAX_TEMPLATE_DESCRIPTION_LENGTH).trim();
  return trimmed ? trimmed : null;
}

function normalizeAmount(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return null;
  }
  const scaled = raw * 100;
  if (!Number.isFinite(scaled)) return null;
  const cents = Math.round(scaled);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return null;
  }
  return cents / 100;
}

export function isValidQuickTemplateAmount(raw: unknown): boolean {
  return normalizeAmount(raw) !== null;
}

function normalizeSignatureText(text: string): string {
  return replaceControlChars(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function getTemplateSignature(
  template: Pick<QuickTemplate, 'description' | 'amount' | 'type' | 'tagId' | 'cardId'>,
): string {
  const rawDesc = typeof template?.description === 'string' ? template.description : '';
  const desc = normalizeSignatureText(
    sliceSafeUtf16(replaceControlChars(rawDesc).trim(), MAX_TEMPLATE_DESCRIPTION_LENGTH),
  );
  const rawAmount = template?.amount;
  const scaled = typeof rawAmount === 'number' && Number.isFinite(rawAmount) ? rawAmount * 100 : Number.NaN;
  const rounded = Number.isFinite(scaled) ? Math.round(scaled) : Number.NaN;
  const cents = Number.isSafeInteger(rounded) ? rounded : null;
  const tagId =
    typeof template?.tagId === 'string' && !FORBIDDEN_KEYS.has(template.tagId.trim())
      ? template.tagId.trim()
      : '';
  const cardId =
    template?.type === 'credit' &&
    typeof template?.cardId === 'string' &&
    !FORBIDDEN_KEYS.has(template.cardId.trim())
      ? template.cardId.trim()
      : '';
  return JSON.stringify([desc, cents, template?.type ?? '', tagId, cardId]);
}

function normalizeStoredEntry(entry: unknown): QuickTemplate | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  if (hasForbiddenOwnKey(entry)) return null;

  const obj = entry as Record<string, unknown>;
  const id = parseRequiredId(obj.id);
  const description = normalizeDescription(obj.description);
  const amount = normalizeAmount(obj.amount);
  const rawType = obj.type;

  if (!id || !description || amount === null) return null;
  if (typeof rawType !== 'string' || !VALID_TYPES.has(rawType as Transaction['type'])) {
    return null;
  }
  const type = rawType as Transaction['type'];

  const tagResult = parseOptionalId(obj.tagId);
  const cardResult = parseOptionalId(obj.cardId);
  if (!tagResult.valid || !cardResult.valid) return null;

  const createdAt =
    typeof obj.createdAt === 'string' && obj.createdAt.trim()
      ? obj.createdAt.trim()
      : new Date().toISOString();

  return {
    id,
    description,
    amount,
    type,
    tagId: tagResult.value,
    cardId: type === 'credit' ? cardResult.value : null,
    createdAt,
  };
}

export function parseQuickTemplatesConfig(raw: string | null | undefined): QuickTemplate[] {
  if (!raw || typeof raw !== 'string') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const result: QuickTemplate[] = [];
  const seenIds = new Set<string>();
  const seenSignatures = new Set<string>();

  for (const entry of parsed) {
    const normalized = normalizeStoredEntry(entry);
    if (!normalized) continue;
    const signature = getTemplateSignature(normalized);
    if (seenIds.has(normalized.id) || seenSignatures.has(signature)) continue;
    seenIds.add(normalized.id);
    seenSignatures.add(signature);
    result.push(normalized);
    if (result.length >= MAX_QUICK_TEMPLATES) break;
  }

  return result;
}

export function serializeQuickTemplatesConfig(templates: QuickTemplate[]): string {
  const sanitized: QuickTemplate[] = [];
  const seenIds = new Set<string>();
  const seenSignatures = new Set<string>();

  for (const entry of templates) {
    const normalized = normalizeStoredEntry(entry);
    if (!normalized) continue;
    const signature = getTemplateSignature(normalized);
    if (seenIds.has(normalized.id) || seenSignatures.has(signature)) continue;
    seenIds.add(normalized.id);
    seenSignatures.add(signature);
    sanitized.push(normalized);
    if (sanitized.length >= MAX_QUICK_TEMPLATES) break;
  }

  return JSON.stringify(sanitized);
}

export function addOrUpdateQuickTemplate(
  list: QuickTemplate[],
  candidate: QuickTemplateCandidate,
): { list: QuickTemplate[]; status: AddQuickTemplateStatus } {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || hasForbiddenOwnKey(candidate)) {
    return { list, status: 'invalid' };
  }

  const description = normalizeDescription(candidate.description);
  const amount = normalizeAmount(candidate.amount);
  const rawType = candidate.type;
  const isValidType =
    typeof rawType === 'string' && VALID_TYPES.has(rawType as Transaction['type']);

  if (!description || amount === null || !isValidType) {
    return { list, status: 'invalid' };
  }

  const type = rawType as Transaction['type'];
  const rawTagResult = parseOptionalId(candidate.tagId);
  const rawCardResult = parseOptionalId(candidate.cardId);
  const tagId = rawTagResult.valid ? rawTagResult.value : null;
  const cardId = type === 'credit' && rawCardResult.valid ? rawCardResult.value : null;

  const existingIds = new Set(list.map((item) => item.id));
  let resolvedId = parseRequiredId(candidate.id) ?? generateFallbackId();
  while (existingIds.has(resolvedId)) {
    resolvedId = generateFallbackId();
  }

  const normalized: QuickTemplate = {
    id: resolvedId,
    description,
    amount,
    type,
    tagId,
    cardId,
    createdAt:
      typeof candidate.createdAt === 'string' && candidate.createdAt.trim()
        ? candidate.createdAt.trim()
        : new Date().toISOString(),
  };

  const candidateSig = getTemplateSignature(normalized);
  if (list.some((item) => getTemplateSignature(item) === candidateSig)) {
    return { list, status: 'duplicate' };
  }

  if (list.length >= MAX_QUICK_TEMPLATES) {
    return { list, status: 'limit_reached' };
  }

  return {
    list: [...list, normalized],
    status: 'added',
  };
}

export function removeQuickTemplate(list: QuickTemplate[], id: string): QuickTemplate[] {
  return list.filter((item) => item.id !== id);
}

export function moveQuickTemplate(
  list: QuickTemplate[],
  id: string,
  direction: 'up' | 'down',
): QuickTemplate[] {
  const index = list.findIndex((item) => item.id === id);
  if (index === -1) return list;

  if (direction === 'up') {
    if (index === 0) return list;
    const next = list.slice();
    const target = next[index - 1];
    next[index - 1] = next[index];
    next[index] = target;
    return next;
  }

  if (index === list.length - 1) return list;
  const next = list.slice();
  const target = next[index + 1];
  next[index + 1] = next[index];
  next[index] = target;
  return next;
}

export function resolveTemplateForInsert(
  tpl: QuickTemplate,
  validTagIds: ReadonlySet<string>,
  validCardIds: ReadonlySet<string>,
  dateYmd: string,
): QuickTransactionInput | null {
  if (!tpl || typeof tpl !== 'object' || Array.isArray(tpl) || hasForbiddenOwnKey(tpl)) return null;

  const description = normalizeDescription(tpl.description);
  const amount = normalizeAmount(tpl.amount);
  const rawType = tpl.type;
  if (!description || amount === null) return null;
  if (typeof rawType !== 'string' || !VALID_TYPES.has(rawType as Transaction['type'])) {
    return null;
  }

  const parsedDate = parseDateKey(dateYmd);
  if (Number.isNaN(parsedDate.getTime())) {
    return null;
  }

  const rawTagId = typeof tpl.tagId === 'string' ? tpl.tagId.trim() : '';
  const tagId =
    rawTagId && !FORBIDDEN_KEYS.has(rawTagId) && validTagIds.has(rawTagId) ? rawTagId : null;

  const rawCardId = typeof tpl.cardId === 'string' ? tpl.cardId.trim() : '';
  const cardId =
    rawType === 'credit' &&
    rawCardId &&
    !FORBIDDEN_KEYS.has(rawCardId) &&
    validCardIds.has(rawCardId)
      ? rawCardId
      : null;

  return {
    amount,
    description,
    dateYmd,
    type: rawType as Transaction['type'],
    tagId,
    cardId,
    installments: null,
  };
}
