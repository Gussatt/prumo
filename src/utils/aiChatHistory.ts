import {
  simulateTomorrowAfterSpend,
  type AiAssistantIntent,
  type AiSettingChange,
  type AiTransactionDraft,
  type AiTransactionType,
  type BillPaymentCandidate,
  type BillPaymentMatchResult,
  type MerchantSpendingItem,
  type SafeToSpendStatus,
  type SafeToSpendSummary,
  type SpendingBreakdownSummary,
  type TagSpendingItem,
  type TomorrowSpendSimulation,
} from './aiFinanceAssistant';
import {
  ALLOWED_AGENT_TOOL_SET,
  MAX_AGENT_RECEIPTS_PER_REPLY,
  OWNER_ONLY_AGENT_TOOLS,
  isValidAgentNavRoute,
  type AgentActionReceipt,
  type AgentToolName,
  type AgentTurnSummary,
} from './aiAgentTools';
import {
  isValidBankSnapshotFocus,
  type AiBankAccountItem,
  type AiBankCreditCardItem,
  type AiBankInstitutionItem,
  type AiBankLoanItem,
  type AiBankSnapshotSummary,
  type BankSnapshotFocus,
} from './pluggyAiContext';

export const AI_CHAT_HISTORY_CONFIG_KEY = 'prumo_ai_chat_history_v1';
export const AI_CHAT_ACTIVE_ID_CONFIG_KEY = 'prumo_ai_chat_active_id_v1';
export const AI_CHAT_HISTORY_MAX_THREADS = 30;
export const AI_CHAT_HISTORY_MAX_TOMBSTONES = 40;
export const AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD = 60;
export const AI_CHAT_HISTORY_MAX_TITLE_CHARS = 80;
export const AI_CHAT_HISTORY_MAX_PREVIEW_CHARS = 120;
export const AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS = 4000;
export const AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS = 240;
export const AI_CHAT_HISTORY_MAX_DRAFTS_PER_REPLY = 20;
export const AI_CHAT_HISTORY_MAX_BILL_CANDIDATES_PER_REPLY = 5;
export const AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS = 10;
export const AI_CHAT_HISTORY_MAX_SAVED_IDS = 50;
export const AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES = 512 * 1024;

const MAX_SHORT_LABEL_CHARS = 240;
const MAX_SETTING_CHANGES_PER_REPLY = 20;
const MAX_BANK_LIST_ITEMS = 20;

export type StoredSafeToSpendSummary = Omit<SafeToSpendSummary, 'simulateTomorrowAfterSpend'>;

export interface StoredAiReply {
  intent: AiAssistantIntent;
  message: string;
  drafts: AiTransactionDraft[];
  safeToSpend?: StoredSafeToSpendSummary;
  spendingBreakdown?: SpendingBreakdownSummary;
  billMatch?: BillPaymentMatchResult;
  simulation?: TomorrowSpendSimulation;
  settingChanges?: AiSettingChange[];
  bankSnapshot?: AiBankSnapshotSummary;
  bankSnapshotFocus?: BankSnapshotFocus;
  agentSummary?: AgentTurnSummary;
  requiresConfirmation: boolean;
}

export interface StoredChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  reply?: StoredAiReply;
  fallbackNotice?: string;
  fallbackReason?: string;
  createdAt?: string;
}

export interface StoredChatCardState {
  status: 'idle' | 'saved' | 'undone';
  savedIds: string[];
  alreadyConfirmed?: boolean;
}

export interface StoredChatSettingState {
  status: 'applied' | 'undone';
}

export interface StoredSimPresetSelection {
  key: '0' | '50' | '100' | 'max' | 'custom';
  amount: number;
}

export interface StoredChatConversation {
  id: string;
  title: string;
  customTitle?: boolean;
  preview: string;
  createdAt: string;
  updatedAt: string;
  deletedAt?: string;
  messageCount: number;
  messages: StoredChatMessage[];
  cardStates?: Record<string, StoredChatCardState>;
  settingStates?: Record<string, StoredChatSettingState>;
  simPresets?: Record<string, StoredSimPresetSelection>;
  selectedBillIdByMsgId?: Record<string, string>;
}

export type ChatRecencyBucket = 'today' | 'yesterday' | 'last7Days' | 'earlier';

export interface ChatHistoryRowSummary {
  id: string;
  title: string;
  preview: string;
  updatedAt: string;
  messageCount: number;
  bucket: ChatRecencyBucket;
}

interface SanitizeOptions {
  allowBankSnapshot?: boolean;
}

interface PruneOptions extends SanitizeOptions {
  maxBytes?: number;
}

const UNSAFE_CHAT_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const VALID_INTENTS: ReadonlySet<AiAssistantIntent> = new Set([
  'add_purchase',
  'safe_to_spend',
  'spending_breakdown',
  'confirm_bill_paid',
  'change_setting',
  'bank_snapshot',
  'agent_actions',
  'undo',
  'help',
]);

const VALID_ROLES: ReadonlySet<StoredChatMessage['role']> = new Set(['user', 'assistant']);

const VALID_TRANSACTION_TYPES: ReadonlySet<AiTransactionType> = new Set([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

const VALID_FREQUENCIES: ReadonlySet<NonNullable<AiTransactionDraft['recurringFrequency']>> =
  new Set(['daily', 'weekly', 'monthly', 'yearly']);

const VALID_CONFIDENCES: ReadonlySet<AiTransactionDraft['confidence']> = new Set([
  'high',
  'medium',
  'low',
]);

const VALID_SAFE_STATUSES: ReadonlySet<SafeToSpendStatus> = new Set([
  'comfortable',
  'tight',
  'over',
]);

const VALID_BILL_KINDS: ReadonlySet<BillPaymentCandidate['kind']> = new Set([
  'recurring',
  'card_due',
  'installment',
]);

const VALID_CARD_STATUSES: ReadonlySet<StoredChatCardState['status']> = new Set([
  'idle',
  'saved',
  'undone',
]);

const VALID_SETTING_STATUSES: ReadonlySet<StoredChatSettingState['status']> = new Set([
  'applied',
  'undone',
]);

const VALID_SIM_PRESET_KEYS: ReadonlySet<StoredSimPresetSelection['key']> = new Set([
  '0',
  '50',
  '100',
  'max',
  'custom',
]);

const VALID_COLOR_SCHEMES: ReadonlySet<'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha'> =
  new Set(['mango', 'berry', 'terracotta', 'cobalt', 'matcha']);

const VALID_DAILY_DIVISORS: ReadonlySet<28 | 30 | 31> = new Set([28, 30, 31]);

export function isUnsafeChatKey(key: string): boolean {
  return UNSAFE_CHAT_KEYS.has(key);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFiniteNumber(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (!Number.isSafeInteger(Math.round(value * 100))) return fallback;
  return value === 0 ? 0 : value;
}

function normalizeOptionalFiniteNumber(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (!Number.isSafeInteger(Math.round(value * 100))) return null;
  return value === 0 ? 0 : value;
}

function normalizeNonNegativeInt(value: unknown, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const n = Math.max(0, Math.floor(value));
  if (!Number.isSafeInteger(n)) return fallback;
  return n === 0 ? 0 : n;
}

function normalizeOptionalNonNegativeInt(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  const n = Math.floor(value);
  if (!Number.isSafeInteger(n)) return null;
  return n === 0 ? 0 : n;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function clampChars(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  let end = maxChars;
  if (end > 0 && isHighSurrogate(text.charCodeAt(end - 1))) {
    end -= 1;
  }
  return text.slice(0, end);
}

function clampWithEllipsis(text: string, maxChars: number): string {
  if (maxChars <= 0) return '';
  if (text.length <= maxChars) return text;
  if (maxChars === 1) return '…';
  return `${clampChars(text, maxChars - 1).trimEnd()}…`;
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function sanitizeText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  return clampChars(value, maxChars);
}

function sanitizeOptionalString(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return clampChars(trimmed, maxChars);
}

const MAX_JS_TIMESTAMP_MS = 8640000000000000;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))?)?$/i;

function parseStrictIsoTimestamp(value: unknown): number {
  if (typeof value !== 'string') return Number.NaN;
  const trimmed = value.trim();
  if (!trimmed) return Number.NaN;
  const match = ISO_TIMESTAMP_RE.exec(trimmed);
  if (!match) return Number.NaN;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return Number.NaN;
  }

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return Number.NaN;
  }
  if (match[7] !== undefined) {
    const tzHour = Number(match[7]);
    const tzMinute = Number(match[8]);
    if (tzHour > 23 || tzMinute > 59) return Number.NaN;
  }

  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : Number.NaN;
}

function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return Number.isFinite(parseStrictIsoTimestamp(trimmed)) ? trimmed : null;
}

function parseTimestamp(value: string | undefined): number {
  return parseStrictIsoTimestamp(value);
}

function isTombstone(conversation: StoredChatConversation): boolean {
  return Number.isFinite(parseStrictIsoTimestamp(conversation.deletedAt));
}

function effectiveTimestamp(conversation: StoredChatConversation): number {
  const updatedTs = parseTimestamp(conversation.updatedAt);
  const deletedTs = parseTimestamp(conversation.deletedAt);
  if (Number.isFinite(updatedTs) && Number.isFinite(deletedTs)) {
    return Math.max(updatedTs, deletedTs);
  }
  if (Number.isFinite(updatedTs)) return updatedTs;
  if (Number.isFinite(deletedTs)) return deletedTs;
  return Number.NEGATIVE_INFINITY;
}

function bumpIsoTimestamp(existingUpdatedAt: string | undefined, existingDeletedAt: string | undefined, nowIso: string): string {
  const nowMs = parseStrictIsoTimestamp(nowIso);
  const updatedMs = parseTimestamp(existingUpdatedAt);
  const deletedMs = parseTimestamp(existingDeletedAt);

  let maxExistingMs = Number.NaN;
  if (Number.isFinite(updatedMs) && Number.isFinite(deletedMs)) {
    maxExistingMs = Math.max(updatedMs, deletedMs);
  } else if (Number.isFinite(updatedMs)) {
    maxExistingMs = updatedMs;
  } else if (Number.isFinite(deletedMs)) {
    maxExistingMs = deletedMs;
  }

  const baseNowMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  if (Number.isFinite(maxExistingMs) && maxExistingMs >= baseNowMs) {
    return new Date(Math.min(maxExistingMs + 1, MAX_JS_TIMESTAMP_MS)).toISOString();
  }
  return Number.isFinite(nowMs) ? nowIso.trim() : new Date(baseNowMs).toISOString();
}

function utf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length;
  }
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (isHighSurrogate(code) && i + 1 < text.length && isLowSurrogate(text.charCodeAt(i + 1))) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function getMessagePreviewText(message: StoredChatMessage): string {
  const text = collapseWhitespace(message.text);
  if (text) return text;
  if (message.reply?.message) {
    return collapseWhitespace(message.reply.message);
  }
  return '';
}

export function deriveConversationTitle(messages: readonly StoredChatMessage[]): string {
  for (const msg of messages) {
    if (msg.role === 'user') {
      const cleaned = collapseWhitespace(msg.text);
      if (cleaned) return clampWithEllipsis(cleaned, AI_CHAT_HISTORY_MAX_TITLE_CHARS);
    }
  }
  for (const msg of messages) {
    const cleaned = getMessagePreviewText(msg);
    if (cleaned) return clampWithEllipsis(cleaned, AI_CHAT_HISTORY_MAX_TITLE_CHARS);
  }
  return '';
}

export function deriveConversationPreview(messages: readonly StoredChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const cleaned = getMessagePreviewText(messages[i]);
    if (cleaned) return clampWithEllipsis(cleaned, AI_CHAT_HISTORY_MAX_PREVIEW_CHARS);
  }
  return '';
}

export function toStoredSafeToSpendSummary(
  summary: SafeToSpendSummary | undefined
): StoredSafeToSpendSummary | undefined {
  if (!summary || !isPlainObject(summary)) return undefined;
  return sanitizeStoredSafeToSpend(summary);
}

function sanitizeStoredSafeToSpend(raw: unknown): StoredSafeToSpendSummary | undefined {
  if (!isPlainObject(raw)) return undefined;
  const rawStatus = raw.status;
  const status: SafeToSpendStatus =
    typeof rawStatus === 'string' && VALID_SAFE_STATUSES.has(rawStatus as SafeToSpendStatus)
      ? (rawStatus as SafeToSpendStatus)
      : 'comfortable';

  return {
    dailyTarget: normalizeFiniteNumber(raw.dailyTarget),
    spentToday: normalizeFiniteNumber(raw.spentToday),
    safeToSpendToday: normalizeFiniteNumber(raw.safeToSpendToday),
    daysRemainingInMonth: Math.max(1, Math.min(31, normalizeNonNegativeInt(raw.daysRemainingInMonth, 1))),
    daysRemainingAfterToday: Math.max(0, Math.min(30, normalizeNonNegativeInt(raw.daysRemainingAfterToday, 0))),
    projectedMonthEndBalance: normalizeFiniteNumber(raw.projectedMonthEndBalance),
    todayYmd: sanitizeText(raw.todayYmd, 32),
    monthKey: sanitizeText(raw.monthKey, 16),
    upcomingBillsRemainingTotal: normalizeFiniteNumber(raw.upcomingBillsRemainingTotal),
    upcomingBillsCount: normalizeNonNegativeInt(raw.upcomingBillsCount),
    currentMonthIncome: normalizeFiniteNumber(raw.currentMonthIncome),
    currentMonthOutflow: normalizeFiniteNumber(raw.currentMonthOutflow),
    safeToSpendTomorrow: normalizeFiniteNumber(raw.safeToSpendTomorrow),
    status,
  };
}

export function restoreSafeToSpendSummary(
  stored: StoredSafeToSpendSummary | undefined
): SafeToSpendSummary | undefined {
  const clean = sanitizeStoredSafeToSpend(stored);
  if (!clean) return undefined;

  const baseline = {
    dailyTarget: clean.dailyTarget,
    spentToday: clean.spentToday,
    safeToSpendToday: clean.safeToSpendToday,
    daysRemainingInMonth: clean.daysRemainingInMonth,
    daysRemainingAfterToday: clean.daysRemainingAfterToday,
    projectedMonthEndBalance: clean.projectedMonthEndBalance,
  };

  return {
    ...clean,
    simulateTomorrowAfterSpend: (extraSpendToday: number) =>
      simulateTomorrowAfterSpend(extraSpendToday, baseline),
  };
}

function sanitizeDraft(raw: unknown): AiTransactionDraft | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string') return null;
  const id = raw.id.trim();
  if (!id || isUnsafeChatKey(id)) return null;

  const rawType = raw.type;
  if (typeof rawType !== 'string' || !VALID_TRANSACTION_TYPES.has(rawType as AiTransactionType)) {
    return null;
  }

  const rawInstallments = normalizeOptionalNonNegativeInt(raw.installments);
  const installments = rawInstallments !== null && rawInstallments >= 1 ? rawInstallments : null;

  const draft: AiTransactionDraft = {
    id: clampChars(id, MAX_SHORT_LABEL_CHARS),
    description: sanitizeText(raw.description, MAX_SHORT_LABEL_CHARS),
    amount: normalizeFiniteNumber(raw.amount),
    type: rawType as AiTransactionType,
    date: sanitizeText(raw.date, 32),
    tagId: sanitizeOptionalString(raw.tagId, MAX_SHORT_LABEL_CHARS),
    tagName: sanitizeOptionalString(raw.tagName, MAX_SHORT_LABEL_CHARS),
    cardId: sanitizeOptionalString(raw.cardId, MAX_SHORT_LABEL_CHARS),
    cardName: sanitizeOptionalString(raw.cardName, MAX_SHORT_LABEL_CHARS),
    installments,
    isRecurring: Boolean(raw.isRecurring),
    confidence:
      typeof raw.confidence === 'string' &&
      VALID_CONFIDENCES.has(raw.confidence as AiTransactionDraft['confidence'])
        ? (raw.confidence as AiTransactionDraft['confidence'])
        : 'medium',
  };

  if (
    typeof raw.recurringFrequency === 'string' &&
    VALID_FREQUENCIES.has(raw.recurringFrequency as NonNullable<AiTransactionDraft['recurringFrequency']>)
  ) {
    draft.recurringFrequency = raw.recurringFrequency as NonNullable<
      AiTransactionDraft['recurringFrequency']
    >;
  }
  if (raw.splitNote === null || typeof raw.splitNote === 'string') {
    draft.splitNote = sanitizeOptionalString(raw.splitNote, MAX_SHORT_LABEL_CHARS);
  }
  if (raw.sourceBillId === null || typeof raw.sourceBillId === 'string') {
    draft.sourceBillId = sanitizeOptionalString(raw.sourceBillId, MAX_SHORT_LABEL_CHARS);
  }

  return draft;
}

function sanitizeTagSpendingItem(raw: unknown): TagSpendingItem | null {
  if (!isPlainObject(raw)) return null;
  const name = sanitizeText(raw.name, MAX_SHORT_LABEL_CHARS);
  if (!name) return null;
  return {
    tagId: sanitizeOptionalString(raw.tagId, MAX_SHORT_LABEL_CHARS),
    name,
    color: sanitizeOptionalString(raw.color, 32),
    amount: normalizeFiniteNumber(raw.amount),
    sharePercent: normalizeFiniteNumber(raw.sharePercent),
    count: normalizeNonNegativeInt(raw.count),
    budgetLimit: normalizeOptionalFiniteNumber(raw.budgetLimit),
    budgetPercent: normalizeOptionalFiniteNumber(raw.budgetPercent),
    overBudget: Boolean(raw.overBudget),
  };
}

function sanitizeMerchantSpendingItem(raw: unknown): MerchantSpendingItem | null {
  if (!isPlainObject(raw)) return null;
  const name = sanitizeText(raw.name, MAX_SHORT_LABEL_CHARS);
  if (!name) return null;
  return {
    name,
    amount: normalizeFiniteNumber(raw.amount),
    count: normalizeNonNegativeInt(raw.count),
  };
}

function sanitizeSpendingBreakdown(raw: unknown): SpendingBreakdownSummary | undefined {
  if (!isPlainObject(raw)) return undefined;

  const topTags: TagSpendingItem[] = [];
  if (Array.isArray(raw.topTags)) {
    for (const item of raw.topTags) {
      if (topTags.length >= AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS) break;
      const sanitized = sanitizeTagSpendingItem(item);
      if (sanitized) topTags.push(sanitized);
    }
  }

  const topMerchants: MerchantSpendingItem[] = [];
  if (Array.isArray(raw.topMerchants)) {
    for (const item of raw.topMerchants) {
      if (topMerchants.length >= AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS) break;
      const sanitized = sanitizeMerchantSpendingItem(item);
      if (sanitized) topMerchants.push(sanitized);
    }
  }

  const overBudgetTags: TagSpendingItem[] = [];
  if (Array.isArray(raw.overBudgetTags)) {
    for (const item of raw.overBudgetTags) {
      if (overBudgetTags.length >= AI_CHAT_HISTORY_MAX_BREAKDOWN_ITEMS) break;
      const sanitized = sanitizeTagSpendingItem(item);
      if (sanitized) overBudgetTags.push(sanitized);
    }
  }

  return {
    monthKey: sanitizeText(raw.monthKey, 16),
    totalSpent: normalizeFiniteNumber(raw.totalSpent),
    previousMonthSpent: normalizeFiniteNumber(raw.previousMonthSpent),
    deltaPercent: normalizeOptionalFiniteNumber(raw.deltaPercent),
    topTags,
    topMerchants,
    overBudgetTags,
  };
}

function sanitizeBillCandidate(raw: unknown): BillPaymentCandidate | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string') return null;
  const id = raw.id.trim();
  if (!id || isUnsafeChatKey(id)) return null;

  if (typeof raw.kind !== 'string' || !VALID_BILL_KINDS.has(raw.kind as BillPaymentCandidate['kind'])) {
    return null;
  }

  const draft = sanitizeDraft(raw.draft);
  if (!draft) return null;

  return {
    id: clampChars(id, MAX_SHORT_LABEL_CHARS),
    sourceBillId: sanitizeText(raw.sourceBillId, MAX_SHORT_LABEL_CHARS),
    kind: raw.kind as BillPaymentCandidate['kind'],
    title: sanitizeText(raw.title, MAX_SHORT_LABEL_CHARS),
    amount: normalizeFiniteNumber(raw.amount),
    dueDateKey: sanitizeText(raw.dueDateKey, 32),
    daysUntil: normalizeFiniteNumber(raw.daysUntil),
    overdue: Boolean(raw.overdue),
    score: normalizeFiniteNumber(raw.score),
    draft,
  };
}

function sanitizeBillMatch(raw: unknown): BillPaymentMatchResult | undefined {
  if (!isPlainObject(raw)) return undefined;

  const candidates: BillPaymentCandidate[] = [];
  if (Array.isArray(raw.candidates)) {
    for (const item of raw.candidates) {
      if (candidates.length >= AI_CHAT_HISTORY_MAX_BILL_CANDIDATES_PER_REPLY) break;
      const sanitized = sanitizeBillCandidate(item);
      if (sanitized) candidates.push(sanitized);
    }
  }

  return {
    matched: Boolean(raw.matched),
    query: sanitizeText(raw.query, MAX_SHORT_LABEL_CHARS),
    bestMatch: sanitizeBillCandidate(raw.bestMatch),
    candidates,
  };
}

function sanitizeSimulation(raw: unknown): TomorrowSpendSimulation | undefined {
  if (!isPlainObject(raw)) return undefined;
  return {
    spendToday: normalizeFiniteNumber(raw.spendToday),
    remainingToday: normalizeFiniteNumber(raw.remainingToday),
    tomorrowAllowance: normalizeFiniteNumber(raw.tomorrowAllowance),
  };
}

function sanitizeSettingChange(raw: unknown): AiSettingChange | null {
  if (!isPlainObject(raw) || typeof raw.key !== 'string') return null;
  switch (raw.key) {
    case 'theme':
      if (raw.value === 'light' || raw.value === 'dark') {
        return { key: 'theme', value: raw.value };
      }
      return null;
    case 'colorScheme':
      if (
        typeof raw.value === 'string' &&
        VALID_COLOR_SCHEMES.has(
          raw.value as 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha'
        )
      ) {
        return {
          key: 'colorScheme',
          value: raw.value as 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha',
        };
      }
      return null;
    case 'language':
      if (raw.value === 'pt' || raw.value === 'en') {
        return { key: 'language', value: raw.value };
      }
      return null;
    case 'privacy':
      if (typeof raw.value === 'boolean') {
        return { key: 'privacy', value: raw.value };
      }
      return null;
    case 'dailyDivisor':
      if (typeof raw.value === 'number' && VALID_DAILY_DIVISORS.has(raw.value as 28 | 30 | 31)) {
        return { key: 'dailyDivisor', value: raw.value as 28 | 30 | 31 };
      }
      return null;
    case 'compactDays':
      if (typeof raw.value === 'boolean') {
        return { key: 'compactDays', value: raw.value };
      }
      return null;
    case 'userName':
      if (typeof raw.value === 'string') {
        return { key: 'userName', value: clampChars(raw.value, AI_CHAT_HISTORY_MAX_TITLE_CHARS) };
      }
      return null;
    case 'tagBudget': {
      const tagId = sanitizeOptionalString(raw.tagId, MAX_SHORT_LABEL_CHARS);
      const tagName = sanitizeOptionalString(raw.tagName, MAX_SHORT_LABEL_CHARS);
      const limit = normalizeOptionalFiniteNumber(raw.limit);
      if (!tagId || !tagName || limit === null || limit < 0) return null;
      return { key: 'tagBudget', tagId, tagName, limit };
    }
    default:
      return null;
  }
}

function sanitizeBankAccountItem(raw: unknown): AiBankAccountItem | null {
  if (!isPlainObject(raw)) return null;
  return {
    bankName: sanitizeText(raw.bankName, MAX_SHORT_LABEL_CHARS),
    label: sanitizeText(raw.label, MAX_SHORT_LABEL_CHARS),
    balance: normalizeFiniteNumber(raw.balance),
  };
}

function sanitizeBankCreditCardItem(raw: unknown): AiBankCreditCardItem | null {
  if (!isPlainObject(raw)) return null;
  return {
    bankName: sanitizeText(raw.bankName, MAX_SHORT_LABEL_CHARS),
    label: sanitizeText(raw.label, MAX_SHORT_LABEL_CHARS),
    balance: normalizeFiniteNumber(raw.balance),
    availableCreditLimit: normalizeFiniteNumber(raw.availableCreditLimit),
    creditLimit: normalizeFiniteNumber(raw.creditLimit),
    balanceDueDate: sanitizeOptionalString(raw.balanceDueDate, 32),
  };
}

function sanitizeBankInstitutionItem(raw: unknown): AiBankInstitutionItem | null {
  if (!isPlainObject(raw)) return null;
  return {
    name: sanitizeText(raw.name, MAX_SHORT_LABEL_CHARS),
    balance: normalizeFiniteNumber(raw.balance),
  };
}

function sanitizeBankLoanItem(raw: unknown): AiBankLoanItem | null {
  if (!isPlainObject(raw)) return null;
  return {
    institutionName: sanitizeText(raw.institutionName, MAX_SHORT_LABEL_CHARS),
    contractName: sanitizeText(raw.contractName, MAX_SHORT_LABEL_CHARS),
    outstandingBalance: normalizeFiniteNumber(raw.outstandingBalance),
    paidInstallments: normalizeOptionalNonNegativeInt(raw.paidInstallments),
    totalInstallments: normalizeOptionalNonNegativeInt(raw.totalInstallments),
    nextDueDate: sanitizeOptionalString(raw.nextDueDate, 32),
    nextInstallmentAmount: normalizeOptionalFiniteNumber(raw.nextInstallmentAmount),
  };
}

function sanitizeBankSnapshot(raw: unknown): AiBankSnapshotSummary | undefined {
  if (!isPlainObject(raw)) return undefined;

  const bankAccounts: AiBankAccountItem[] = [];
  if (Array.isArray(raw.bankAccounts)) {
    for (const item of raw.bankAccounts) {
      if (bankAccounts.length >= MAX_BANK_LIST_ITEMS) break;
      const sanitized = sanitizeBankAccountItem(item);
      if (sanitized) bankAccounts.push(sanitized);
    }
  }

  const creditCards: AiBankCreditCardItem[] = [];
  if (Array.isArray(raw.creditCards)) {
    for (const item of raw.creditCards) {
      if (creditCards.length >= MAX_BANK_LIST_ITEMS) break;
      const sanitized = sanitizeBankCreditCardItem(item);
      if (sanitized) creditCards.push(sanitized);
    }
  }

  const topInstitutions: AiBankInstitutionItem[] = [];
  if (Array.isArray(raw.topInstitutions)) {
    for (const item of raw.topInstitutions) {
      if (topInstitutions.length >= MAX_BANK_LIST_ITEMS) break;
      const sanitized = sanitizeBankInstitutionItem(item);
      if (sanitized) topInstitutions.push(sanitized);
    }
  }

  const loans: AiBankLoanItem[] = [];
  if (Array.isArray(raw.loans)) {
    for (const item of raw.loans) {
      if (loans.length >= MAX_BANK_LIST_ITEMS) break;
      const sanitized = sanitizeBankLoanItem(item);
      if (sanitized) loans.push(sanitized);
    }
  }

  return {
    syncedAt: sanitizeOptionalString(raw.syncedAt, 64),
    hasAccountsData: Boolean(raw.hasAccountsData),
    hasPortfolioData: Boolean(raw.hasPortfolioData),
    duplicateItemsExcluded: normalizeNonNegativeInt(raw.duplicateItemsExcluded),
    duplicateEntriesExcluded: normalizeNonNegativeInt(raw.duplicateEntriesExcluded),
    bankAccounts,
    creditCards,
    topInstitutions,
    loans,
    totalBankBalance: normalizeFiniteNumber(raw.totalBankBalance),
    totalCreditBalance: normalizeFiniteNumber(raw.totalCreditBalance),
    totalCreditLimit: normalizeFiniteNumber(raw.totalCreditLimit),
    totalAvailableCreditLimit: normalizeFiniteNumber(raw.totalAvailableCreditLimit),
    totalInvestedBalance: normalizeFiniteNumber(raw.totalInvestedBalance),
    investmentCount: normalizeNonNegativeInt(raw.investmentCount),
    totalLoanOutstanding: normalizeFiniteNumber(raw.totalLoanOutstanding),
    loanCount: normalizeNonNegativeInt(raw.loanCount),
    netLiquidCash: normalizeFiniteNumber(raw.netLiquidCash),
    totalNetWorth: normalizeFiniteNumber(raw.totalNetWorth),
    prumoProjectedBalance: normalizeOptionalFiniteNumber(raw.prumoProjectedBalance),
    outsidePrumoDelta: normalizeOptionalFiniteNumber(raw.outsidePrumoDelta),
  };
}

const VALID_RECEIPT_STATUSES: ReadonlySet<AgentActionReceipt['status']> = new Set([
  'ok',
  'error',
  'awaiting_confirmation',
]);

function sanitizeAgentSummary(
  raw: unknown,
  allowBankSnapshot: boolean,
): AgentTurnSummary | undefined {
  if (!isPlainObject(raw)) return undefined;
  const receipts: AgentActionReceipt[] = [];
  if (Array.isArray(raw.receipts)) {
    for (const item of raw.receipts) {
      if (receipts.length >= MAX_AGENT_RECEIPTS_PER_REPLY) break;
      if (!isPlainObject(item)) continue;
      const id = sanitizeOptionalString(item.id, MAX_SHORT_LABEL_CHARS);
      const toolRaw = typeof item.tool === 'string' ? item.tool.trim() : '';
      if (!id || !ALLOWED_AGENT_TOOL_SET.has(toolRaw as AgentToolName)) continue;
      const tool = toolRaw as AgentToolName;
      if (!allowBankSnapshot && OWNER_ONLY_AGENT_TOOLS.has(tool)) continue;
      const statusRaw = typeof item.status === 'string' ? item.status.trim() : '';
      if (!VALID_RECEIPT_STATUSES.has(statusRaw as AgentActionReceipt['status'])) continue;
      const label = sanitizeText(item.label, 180);
      if (!label) continue;
      const receipt: AgentActionReceipt = {
        id,
        tool,
        status: statusRaw as AgentActionReceipt['status'],
        label,
      };
      if (typeof item.detail === 'string' && item.detail.trim()) {
        receipt.detail = sanitizeText(item.detail, 240);
      }
      if (typeof item.count === 'number' && Number.isFinite(item.count) && item.count >= 0) {
        receipt.count = Math.floor(item.count);
      }
      if (typeof item.mutated === 'boolean') {
        receipt.mutated = item.mutated;
      }
      receipts.push(receipt);
    }
  }
  const navigateRoute = isValidAgentNavRoute(raw.navigateRoute, allowBankSnapshot)
    ? raw.navigateRoute
    : undefined;
  if (receipts.length === 0 && !navigateRoute) return undefined;
  return {
    receipts,
    ...(navigateRoute ? { navigateRoute } : {}),
    hasMutations: Boolean(raw.hasMutations) && receipts.some((r) => r.mutated),
  };
}

export function sanitizeStoredReply(
  raw: unknown,
  options?: SanitizeOptions
): StoredAiReply | undefined {
  if (!isPlainObject(raw)) return undefined;
  const allowBankSnapshot = options?.allowBankSnapshot !== false;

  const rawIntent = raw.intent;
  if (typeof rawIntent !== 'string' || !VALID_INTENTS.has(rawIntent as AiAssistantIntent)) {
    return undefined;
  }
  const intent = rawIntent as AiAssistantIntent;
  if (!allowBankSnapshot && intent === 'bank_snapshot') {
    return undefined;
  }

  const drafts: AiTransactionDraft[] = [];
  if (Array.isArray(raw.drafts)) {
    for (const item of raw.drafts) {
      if (drafts.length >= AI_CHAT_HISTORY_MAX_DRAFTS_PER_REPLY) break;
      const sanitized = sanitizeDraft(item);
      if (sanitized) drafts.push(sanitized);
    }
  }

  const reply: StoredAiReply = {
    intent,
    message: sanitizeText(raw.message, AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS),
    drafts,
    requiresConfirmation: Boolean(raw.requiresConfirmation),
  };

  const safeToSpend = sanitizeStoredSafeToSpend(raw.safeToSpend);
  if (safeToSpend) reply.safeToSpend = safeToSpend;

  const spendingBreakdown = sanitizeSpendingBreakdown(raw.spendingBreakdown);
  if (spendingBreakdown) reply.spendingBreakdown = spendingBreakdown;

  const billMatch = sanitizeBillMatch(raw.billMatch);
  if (billMatch) reply.billMatch = billMatch;

  const simulation = sanitizeSimulation(raw.simulation);
  if (simulation) reply.simulation = simulation;

  if (Array.isArray(raw.settingChanges)) {
    const settingChanges: AiSettingChange[] = [];
    for (const item of raw.settingChanges) {
      if (settingChanges.length >= MAX_SETTING_CHANGES_PER_REPLY) break;
      const sanitized = sanitizeSettingChange(item);
      if (sanitized) settingChanges.push(sanitized);
    }
    if (settingChanges.length > 0) reply.settingChanges = settingChanges;
  }

  if (allowBankSnapshot) {
    const bankSnapshot = sanitizeBankSnapshot(raw.bankSnapshot);
    if (bankSnapshot) reply.bankSnapshot = bankSnapshot;
    if (isValidBankSnapshotFocus(raw.bankSnapshotFocus)) {
      reply.bankSnapshotFocus = raw.bankSnapshotFocus;
    }
  }

  const agentSummary = sanitizeAgentSummary(raw.agentSummary, allowBankSnapshot);
  if (agentSummary) reply.agentSummary = agentSummary;

  return reply;
}

function sanitizeCardStates(
  raw: unknown,
  allowedMessageIds: ReadonlySet<string>
): Record<string, StoredChatCardState> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, StoredChatCardState> = {};
  let count = 0;

  for (const key of Object.keys(raw)) {
    if (isUnsafeChatKey(key) || !allowedMessageIds.has(key)) continue;
    const entry = raw[key];
    if (!isPlainObject(entry)) continue;
    if (
      typeof entry.status !== 'string' ||
      !VALID_CARD_STATUSES.has(entry.status as StoredChatCardState['status'])
    ) {
      continue;
    }

    const savedIds: string[] = [];
    if (Array.isArray(entry.savedIds)) {
      for (const sid of entry.savedIds) {
        if (savedIds.length >= AI_CHAT_HISTORY_MAX_SAVED_IDS) break;
        if (typeof sid === 'string') {
          const trimmed = sid.trim();
          if (trimmed && !isUnsafeChatKey(trimmed)) {
            savedIds.push(clampChars(trimmed, MAX_SHORT_LABEL_CHARS));
          }
        }
      }
    }

    const cardState: StoredChatCardState = {
      status: entry.status as StoredChatCardState['status'],
      savedIds,
    };
    if (entry.alreadyConfirmed === true) {
      cardState.alreadyConfirmed = true;
    }
    out[key] = cardState;
    count += 1;
  }

  return count > 0 ? out : undefined;
}

function sanitizeSettingStates(
  raw: unknown,
  allowedMessageIds: ReadonlySet<string>
): Record<string, StoredChatSettingState> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, StoredChatSettingState> = {};
  let count = 0;

  for (const key of Object.keys(raw)) {
    if (isUnsafeChatKey(key) || !allowedMessageIds.has(key)) continue;
    const entry = raw[key];
    if (!isPlainObject(entry)) continue;
    if (
      typeof entry.status !== 'string' ||
      !VALID_SETTING_STATUSES.has(entry.status as StoredChatSettingState['status'])
    ) {
      continue;
    }
    out[key] = { status: entry.status as StoredChatSettingState['status'] };
    count += 1;
  }

  return count > 0 ? out : undefined;
}

function sanitizeSimPresets(
  raw: unknown,
  allowedMessageIds: ReadonlySet<string>
): Record<string, StoredSimPresetSelection> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, StoredSimPresetSelection> = {};
  let count = 0;

  for (const key of Object.keys(raw)) {
    if (isUnsafeChatKey(key) || !allowedMessageIds.has(key)) continue;
    const entry = raw[key];
    if (!isPlainObject(entry)) continue;
    if (
      typeof entry.key !== 'string' ||
      !VALID_SIM_PRESET_KEYS.has(entry.key as StoredSimPresetSelection['key'])
    ) {
      continue;
    }
    const amount = normalizeFiniteNumber(entry.amount, 0);
    out[key] = {
      key: entry.key as StoredSimPresetSelection['key'],
      amount: amount < 0 ? 0 : amount,
    };
    count += 1;
  }

  return count > 0 ? out : undefined;
}

function sanitizeSelectedBillIdByMsgId(
  raw: unknown,
  allowedMessageIds: ReadonlySet<string>
): Record<string, string> | undefined {
  if (!isPlainObject(raw)) return undefined;
  const out: Record<string, string> = {};
  let count = 0;

  for (const key of Object.keys(raw)) {
    if (isUnsafeChatKey(key) || !allowedMessageIds.has(key)) continue;
    const value = sanitizeOptionalString(raw[key], MAX_SHORT_LABEL_CHARS);
    if (!value || isUnsafeChatKey(value)) continue;
    out[key] = value;
    count += 1;
  }

  return count > 0 ? out : undefined;
}

function filterMapByIds<T>(
  map: Record<string, T> | undefined,
  allowedIds: ReadonlySet<string>
): Record<string, T> | undefined {
  if (!map) return undefined;
  const out: Record<string, T> = {};
  let count = 0;
  for (const key of Object.keys(map)) {
    if (isUnsafeChatKey(key) || !allowedIds.has(key)) continue;
    out[key] = map[key];
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function sanitizeMessage(
  raw: unknown,
  options?: SanitizeOptions
): StoredChatMessage | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string') return null;
  const id = raw.id.trim();
  if (!id || isUnsafeChatKey(id)) return null;

  if (typeof raw.role !== 'string' || !VALID_ROLES.has(raw.role as StoredChatMessage['role'])) {
    return null;
  }

  const allowBankSnapshot = options?.allowBankSnapshot !== false;
  if (
    !allowBankSnapshot &&
    isPlainObject(raw.reply) &&
    raw.reply.intent === 'bank_snapshot'
  ) {
    return null;
  }

  const message: StoredChatMessage = {
    id: clampChars(id, MAX_SHORT_LABEL_CHARS),
    role: raw.role as StoredChatMessage['role'],
    text: sanitizeText(raw.text, AI_CHAT_HISTORY_MAX_MESSAGE_TEXT_CHARS),
  };

  if (raw.reply !== undefined) {
    const sanitizedReply = sanitizeStoredReply(raw.reply, options);
    if (sanitizedReply) {
      message.reply = sanitizedReply;
    }
  }

  if (typeof raw.fallbackNotice === 'string' && raw.fallbackNotice.trim()) {
    message.fallbackNotice = clampChars(
      raw.fallbackNotice,
      AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS
    );
  }
  if (typeof raw.fallbackReason === 'string' && raw.fallbackReason.trim()) {
    message.fallbackReason = clampChars(
      raw.fallbackReason,
      AI_CHAT_HISTORY_MAX_FALLBACK_TEXT_CHARS
    );
  }

  const createdAt = normalizeIsoTimestamp(raw.createdAt);
  if (createdAt) {
    message.createdAt = createdAt;
  }

  return message;
}

export function stripOwnerOnlyContent(conversation: StoredChatConversation): StoredChatConversation {
  if (isTombstone(conversation)) {
    return {
      id: conversation.id,
      title: '',
      preview: '',
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      deletedAt: conversation.deletedAt,
      messageCount: 0,
      messages: [],
    };
  }

  const messages: StoredChatMessage[] = [];
  for (const msg of conversation.messages) {
    if (msg.reply?.intent === 'bank_snapshot') {
      continue;
    }
    if (
      msg.reply &&
      (msg.reply.bankSnapshot !== undefined ||
        msg.reply.bankSnapshotFocus !== undefined ||
        msg.reply.agentSummary !== undefined)
    ) {
      const strippedReply: StoredAiReply = {
        intent: msg.reply.intent,
        message: msg.reply.message,
        drafts: msg.reply.drafts,
        requiresConfirmation: msg.reply.requiresConfirmation,
      };
      if (msg.reply.safeToSpend) strippedReply.safeToSpend = msg.reply.safeToSpend;
      if (msg.reply.spendingBreakdown) strippedReply.spendingBreakdown = msg.reply.spendingBreakdown;
      if (msg.reply.billMatch) strippedReply.billMatch = msg.reply.billMatch;
      if (msg.reply.simulation) strippedReply.simulation = msg.reply.simulation;
      if (msg.reply.settingChanges) strippedReply.settingChanges = msg.reply.settingChanges;
      if (msg.reply.agentSummary) {
        const cleanReceipts = msg.reply.agentSummary.receipts.filter(
          (r) => !OWNER_ONLY_AGENT_TOOLS.has(r.tool),
        );
        const cleanRoute =
          msg.reply.agentSummary.navigateRoute &&
          isValidAgentNavRoute(msg.reply.agentSummary.navigateRoute, false)
            ? msg.reply.agentSummary.navigateRoute
            : undefined;
        if (cleanReceipts.length > 0 || cleanRoute) {
          strippedReply.agentSummary = {
            receipts: cleanReceipts,
            ...(cleanRoute ? { navigateRoute: cleanRoute } : {}),
            hasMutations: cleanReceipts.some((r) => Boolean(r.mutated)),
          };
        }
      }
      messages.push({ ...msg, reply: strippedReply });
    } else {
      messages.push({ ...msg });
    }
  }

  const allowedIds = new Set(messages.map((m) => m.id));
  const cleanCustomTitle =
    conversation.customTitle && typeof conversation.title === 'string'
      ? clampChars(collapseWhitespace(conversation.title), AI_CHAT_HISTORY_MAX_TITLE_CHARS)
      : '';
  const title = cleanCustomTitle || deriveConversationTitle(messages);

  const result: StoredChatConversation = {
    id: conversation.id,
    title,
    preview: deriveConversationPreview(messages),
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    messageCount: messages.length,
    messages,
  };

  if (cleanCustomTitle) {
    result.customTitle = true;
  }

  const cardStates = filterMapByIds(conversation.cardStates, allowedIds);
  if (cardStates) result.cardStates = cardStates;

  const settingStates = filterMapByIds(conversation.settingStates, allowedIds);
  if (settingStates) result.settingStates = settingStates;

  const simPresets = filterMapByIds(conversation.simPresets, allowedIds);
  if (simPresets) result.simPresets = simPresets;

  const selectedBillIdByMsgId = filterMapByIds(conversation.selectedBillIdByMsgId, allowedIds);
  if (selectedBillIdByMsgId) result.selectedBillIdByMsgId = selectedBillIdByMsgId;

  return result;
}

export function sanitizeConversation(
  raw: unknown,
  options?: SanitizeOptions
): StoredChatConversation | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string') return null;
  const id = raw.id.trim();
  if (!id || isUnsafeChatKey(id)) return null;

  const parsedCreatedAt = normalizeIsoTimestamp(raw.createdAt);
  const parsedUpdatedAt = normalizeIsoTimestamp(raw.updatedAt);
  const parsedDeletedAt = normalizeIsoTimestamp(raw.deletedAt);

  if (!parsedCreatedAt && !parsedUpdatedAt && !parsedDeletedAt) {
    return null;
  }

  const createdAt = parsedCreatedAt ?? parsedUpdatedAt ?? parsedDeletedAt!;
  const updatedAt = parsedUpdatedAt ?? parsedDeletedAt ?? parsedCreatedAt!;

  if (parsedDeletedAt) {
    return {
      id: clampChars(id, MAX_SHORT_LABEL_CHARS),
      title: '',
      preview: '',
      createdAt,
      updatedAt,
      deletedAt: parsedDeletedAt,
      messageCount: 0,
      messages: [],
    };
  }

  const rawMessages = Array.isArray(raw.messages) ? raw.messages : [];
  const sanitizedMessages: StoredChatMessage[] = [];
  for (const item of rawMessages) {
    const msg = sanitizeMessage(item, options);
    if (msg) sanitizedMessages.push(msg);
  }
  const messages =
    sanitizedMessages.length > AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD
      ? sanitizedMessages.slice(-AI_CHAT_HISTORY_MAX_MESSAGES_PER_THREAD)
      : sanitizedMessages;

  const allowedMessageIds = new Set(messages.map((m) => m.id));
  const rawTitle = typeof raw.title === 'string' ? collapseWhitespace(raw.title) : '';
  const hasCustomTitle = raw.customTitle === true && rawTitle.length > 0;
  const title = rawTitle
    ? clampChars(rawTitle, AI_CHAT_HISTORY_MAX_TITLE_CHARS)
    : deriveConversationTitle(messages);

  const allowBankSnapshot = options?.allowBankSnapshot !== false;
  const conversation: StoredChatConversation = {
    id: clampChars(id, MAX_SHORT_LABEL_CHARS),
    title,
    preview: deriveConversationPreview(messages),
    createdAt,
    updatedAt,
    messageCount: messages.length,
    messages,
  };

  if (hasCustomTitle) {
    conversation.customTitle = true;
  }

  const cardStates = sanitizeCardStates(raw.cardStates, allowedMessageIds);
  if (cardStates) conversation.cardStates = cardStates;

  const settingStates = sanitizeSettingStates(raw.settingStates, allowedMessageIds);
  if (settingStates) conversation.settingStates = settingStates;

  const simPresets = sanitizeSimPresets(raw.simPresets, allowedMessageIds);
  if (simPresets) conversation.simPresets = simPresets;

  const selectedBillIdByMsgId = sanitizeSelectedBillIdByMsgId(
    raw.selectedBillIdByMsgId,
    allowedMessageIds
  );
  if (selectedBillIdByMsgId) conversation.selectedBillIdByMsgId = selectedBillIdByMsgId;

  return allowBankSnapshot ? conversation : stripOwnerOnlyContent(conversation);
}

function pickNewerConversation(
  a: StoredChatConversation,
  b: StoredChatConversation
): StoredChatConversation {
  const tsA = effectiveTimestamp(a);
  const tsB = effectiveTimestamp(b);
  if (tsA > tsB) return a;
  if (tsB > tsA) return b;
  const delA = isTombstone(a);
  const delB = isTombstone(b);
  if (delA !== delB) return delA ? a : b;
  return b;
}

function deduplicateConversations(
  conversations: readonly unknown[],
  options?: SanitizeOptions
): StoredChatConversation[] {
  const byId = new Map<string, StoredChatConversation>();
  for (const raw of conversations) {
    const clean = sanitizeConversation(raw, options);
    if (!clean) continue;
    const existing = byId.get(clean.id);
    if (!existing) {
      byId.set(clean.id, clean);
    } else {
      byId.set(clean.id, pickNewerConversation(existing, clean));
    }
  }
  return Array.from(byId.values());
}

function compareNewestFirst(a: StoredChatConversation, b: StoredChatConversation): number {
  const tsA = effectiveTimestamp(a);
  const tsB = effectiveTimestamp(b);
  if (tsB > tsA) return 1;
  if (tsB < tsA) return -1;
  return a.id.localeCompare(b.id);
}

export function parseChatHistory(
  raw: string | null | undefined,
  options?: SanitizeOptions
): StoredChatConversation[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return deduplicateConversations(parsed, options);
}

function trimOldestMessage(conversation: StoredChatConversation): StoredChatConversation {
  const nextMessages = conversation.messages.slice(1);
  const allowedIds = new Set(nextMessages.map((m) => m.id));
  const next: StoredChatConversation = {
    id: conversation.id,
    title: conversation.customTitle ? conversation.title : deriveConversationTitle(nextMessages),
    preview: deriveConversationPreview(nextMessages),
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
    messageCount: nextMessages.length,
    messages: nextMessages,
  };
  if (conversation.customTitle) next.customTitle = true;

  const cardStates = filterMapByIds(conversation.cardStates, allowedIds);
  if (cardStates) next.cardStates = cardStates;
  const settingStates = filterMapByIds(conversation.settingStates, allowedIds);
  if (settingStates) next.settingStates = settingStates;
  const simPresets = filterMapByIds(conversation.simPresets, allowedIds);
  if (simPresets) next.simPresets = simPresets;
  const selectedBillIdByMsgId = filterMapByIds(conversation.selectedBillIdByMsgId, allowedIds);
  if (selectedBillIdByMsgId) next.selectedBillIdByMsgId = selectedBillIdByMsgId;

  return next;
}

export function pruneChatHistory(
  conversations: readonly StoredChatConversation[],
  options?: PruneOptions
): StoredChatConversation[] {
  const sanitized = deduplicateConversations(conversations, options);
  const active = sanitized.filter((c) => !isTombstone(c)).sort(compareNewestFirst);
  const tombstones = sanitized.filter((c) => isTombstone(c)).sort(compareNewestFirst);

  const boundedActive = active.slice(0, AI_CHAT_HISTORY_MAX_THREADS);
  const boundedTombstones = tombstones.slice(0, AI_CHAT_HISTORY_MAX_TOMBSTONES);

  const rawMaxBytes = options?.maxBytes;
  const maxBytes =
    typeof rawMaxBytes === 'number' && Number.isFinite(rawMaxBytes)
      ? Math.max(2, Math.floor(rawMaxBytes))
      : AI_CHAT_HISTORY_MAX_SERIALIZED_BYTES;

  // Track exact JSON array byte length: "[]" = 2 bytes, otherwise 2 + sum(itemBytes) + (count - 1) commas.
  const activeBytes = boundedActive.map((item) => utf8ByteLength(JSON.stringify(item)));
  const tombstoneBytes = boundedTombstones.map((item) => utf8ByteLength(JSON.stringify(item)));
  let totalCount = boundedActive.length + boundedTombstones.length;
  let totalElementBytes = 0;
  for (const bytes of activeBytes) totalElementBytes += bytes;
  for (const bytes of tombstoneBytes) totalElementBytes += bytes;

  const currentByteSize = () =>
    totalCount === 0 ? 2 : 2 + totalElementBytes + (totalCount - 1);

  while (currentByteSize() > maxBytes) {
    if (boundedActive.length > 1) {
      boundedActive.pop();
      totalElementBytes -= activeBytes.pop()!;
      totalCount -= 1;
      continue;
    }
    if (boundedActive.length === 1 && boundedActive[0].messages.length > 0) {
      const trimmed = trimOldestMessage(boundedActive[0]);
      const nextBytes = utf8ByteLength(JSON.stringify(trimmed));
      totalElementBytes += nextBytes - activeBytes[0];
      boundedActive[0] = trimmed;
      activeBytes[0] = nextBytes;
      continue;
    }
    if (boundedTombstones.length > 0) {
      boundedTombstones.pop();
      totalElementBytes -= tombstoneBytes.pop()!;
      totalCount -= 1;
      continue;
    }
    if (boundedActive.length > 0) {
      boundedActive.pop();
      totalElementBytes -= activeBytes.pop()!;
      totalCount -= 1;
      continue;
    }
    break;
  }

  return [...boundedActive, ...boundedTombstones];
}

export function serializeChatHistory(
  conversations: readonly StoredChatConversation[],
  options?: PruneOptions
): string {
  return JSON.stringify(pruneChatHistory(conversations, options));
}

export function listActiveConversations(
  conversations: readonly StoredChatConversation[],
  options?: SanitizeOptions
): StoredChatConversation[] {
  return deduplicateConversations(conversations, options)
    .filter((c) => !isTombstone(c))
    .sort(compareNewestFirst);
}

export function upsertConversation(
  conversations: readonly StoredChatConversation[],
  conversation: StoredChatConversation,
  options?: SanitizeOptions
): StoredChatConversation[] {
  const cleanIncoming = sanitizeConversation(conversation, options);
  if (!cleanIncoming) {
    return pruneChatHistory(conversations, options);
  }

  const next: StoredChatConversation[] = [];
  let replaced = false;
  for (const item of conversations) {
    if (!isPlainObject(item)) continue;
    const itemId =
      typeof item.id === 'string' ? clampChars(item.id.trim(), MAX_SHORT_LABEL_CHARS) : '';
    if (itemId === cleanIncoming.id) {
      replaced = true;
      if (isTombstone(cleanIncoming) || isTombstone(item)) {
        next.push(pickNewerConversation(item, cleanIncoming));
      } else {
        next.push(cleanIncoming);
      }
    } else {
      next.push(item);
    }
  }
  if (!replaced) {
    next.push(cleanIncoming);
  }
  return pruneChatHistory(next, options);
}

export function renameConversation(
  conversations: readonly StoredChatConversation[],
  id: string,
  title: string,
  nowIso: string
): StoredChatConversation[] {
  const trimmedId = typeof id === 'string' ? id.trim() : '';
  const safeId = trimmedId ? clampChars(trimmedId, MAX_SHORT_LABEL_CHARS) : '';
  const safeTitle =
    typeof title === 'string'
      ? clampChars(collapseWhitespace(title), AI_CHAT_HISTORY_MAX_TITLE_CHARS)
      : '';
  if (!safeId || isUnsafeChatKey(safeId) || !safeTitle) {
    return [...conversations];
  }

  let changed = false;
  const next = conversations.map((item) => {
    if (!isPlainObject(item)) return item;
    const itemId =
      typeof item.id === 'string' ? clampChars(item.id.trim(), MAX_SHORT_LABEL_CHARS) : '';
    if (itemId !== safeId || isTombstone(item)) return item;
    changed = true;
    return {
      ...item,
      id: safeId,
      title: safeTitle,
      customTitle: true,
      updatedAt: bumpIsoTimestamp(item.updatedAt, item.deletedAt, nowIso),
    };
  });

  return changed ? next : [...conversations];
}

export function softDeleteConversation(
  conversations: readonly StoredChatConversation[],
  id: string,
  nowIso: string
): StoredChatConversation[] {
  const trimmedId = typeof id === 'string' ? id.trim() : '';
  const safeId = trimmedId ? clampChars(trimmedId, MAX_SHORT_LABEL_CHARS) : '';
  if (!safeId || isUnsafeChatKey(safeId)) {
    return [...conversations];
  }

  let found = false;
  let maxExistingMs = Number.NaN;
  let earliestCreatedAt: string | null = null;
  let earliestCreatedMs = Number.POSITIVE_INFINITY;

  for (const item of conversations) {
    if (!isPlainObject(item)) continue;
    const itemId = typeof item.id === 'string' ? clampChars(item.id.trim(), MAX_SHORT_LABEL_CHARS) : '';
    if (itemId !== safeId) continue;
    found = true;

    const eff = effectiveTimestamp(item);
    if (Number.isFinite(eff) && (!Number.isFinite(maxExistingMs) || eff > maxExistingMs)) {
      maxExistingMs = eff;
    }

    const created = normalizeIsoTimestamp(item.createdAt);
    if (created) {
      const createdMs = parseStrictIsoTimestamp(created);
      if (Number.isFinite(createdMs) && createdMs < earliestCreatedMs) {
        earliestCreatedMs = createdMs;
        earliestCreatedAt = created;
      }
    }
  }

  const maxExistingIso = Number.isFinite(maxExistingMs)
    ? new Date(maxExistingMs).toISOString()
    : undefined;
  const bumped = bumpIsoTimestamp(maxExistingIso, undefined, nowIso);
  const tombstone: StoredChatConversation = {
    id: safeId,
    title: '',
    preview: '',
    createdAt: earliestCreatedAt ?? bumped,
    updatedAt: bumped,
    deletedAt: bumped,
    messageCount: 0,
    messages: [],
  };

  const next = found
    ? conversations.map((item) => {
        if (!isPlainObject(item)) return item;
        const itemId =
          typeof item.id === 'string' ? clampChars(item.id.trim(), MAX_SHORT_LABEL_CHARS) : '';
        return itemId === safeId ? tombstone : item;
      })
    : [...conversations, tombstone];

  return pruneChatHistory(next);
}
