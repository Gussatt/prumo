import { parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { MASKED_CURRENCY } from './format';
import { normalizeSearchText } from './searchFilterParser';

export type ChatRecencyBucket = 'today' | 'yesterday' | 'last7d' | 'older';

export interface ChatConversationSummaryInput {
  id: string;
  title: string;
  preview: string;
  updatedAt: string;
  messageCount: number;
  deletedAt?: string | null;
}

export interface ChatHistoryRowSummary {
  id: string;
  title: string;
  preview: string;
  updatedAt: string;
  messageCount: number;
  bucket: ChatRecencyBucket;
}

export interface GroupedChatHistorySection {
  bucket: ChatRecencyBucket;
  items: ChatHistoryRowSummary[];
}

const MS_PER_DAY = 86_400_000;
const DATE_KEY_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const BUCKET_ORDER: readonly ChatRecencyBucket[] = ['today', 'yesterday', 'last7d', 'older'];

// Based on app/ai-chat.tsx (lines 164-165), hardened for lowercase r$/us$, Unicode minus, and 3+ decimals.
const MASK_CURRENCY_IN_TEXT_RE =
  /[-−]?(?:R\$|US\$|\$|€|£)\s*[-−]?(?:\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)/gi;

/**
 * Mask monetary values (R$, US$, $, EUR, GBP) in chat text when Privacy Mode is enabled.
 */
export function maskChatMoneyText(text: string, hideBalances: boolean): string {
  if (!hideBalances || !text) return text;
  return text.replace(MASK_CURRENCY_IN_TEXT_RE, MASKED_CURRENCY);
}

export type RenameResolution =
  | { kind: 'save'; title: string }
  | { kind: 'cancel' }
  | { kind: 'ignore' };

/**
 * Resolve an inline rename submission without leaking or persisting masked currency placeholders.
 */
export function resolveChatHistoryRename(params: {
  draft: string;
  originalTitle: string;
  fallbackTitle: string;
  hideBalances: boolean;
  startedMasked: boolean;
}): RenameResolution {
  const trimmed = params.draft.trim();
  if (!trimmed) return { kind: 'ignore' };

  const originalDisplay = params.originalTitle.trim() || params.fallbackTitle.trim();
  const maskedOriginal = maskChatMoneyText(originalDisplay, true);
  const originalHadMaskedMoney = maskedOriginal !== originalDisplay;

  if (
    (params.hideBalances || params.startedMasked) &&
    originalHadMaskedMoney &&
    (trimmed === maskedOriginal ||
      (trimmed.includes(MASKED_CURRENCY) && !originalDisplay.includes(MASKED_CURRENCY)))
  ) {
    return { kind: 'cancel' };
  }

  if (trimmed === originalDisplay) {
    return { kind: 'cancel' };
  }

  return { kind: 'save', title: trimmed };
}

function resolveLocalCalendarNoon(value: string | Date): Date | null {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const key = toDateKey(value);
    if (!key) return null;
    const noon = toLocalNoonDate(parseDateKey(key));
    return Number.isNaN(noon.getTime()) ? null : noon;
  }

  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed) return null;

  if (DATE_KEY_ONLY_RE.test(trimmed)) {
    const parsedKey = parseDateKey(trimmed);
    if (Number.isNaN(parsedKey.getTime())) return null;
    const noon = toLocalNoonDate(parsedKey);
    return Number.isNaN(noon.getTime()) ? null : noon;
  }

  const instant = new Date(trimmed);
  if (Number.isNaN(instant.getTime())) return null;
  const localKey = toDateKey(instant);
  if (!localKey) return null;
  const noon = toLocalNoonDate(parseDateKey(localKey));
  return Number.isNaN(noon.getTime()) ? null : noon;
}

/**
 * Classify a conversation timestamp into a local calendar recency bucket.
 * Uses local calendar day keys anchored at noon to avoid UTC/DST boundary shifts.
 */
export function getChatRecencyBucket(updatedAtIso: string, now: Date = new Date()): ChatRecencyBucket {
  const itemNoon = resolveLocalCalendarNoon(updatedAtIso);
  const nowNoon = resolveLocalCalendarNoon(now);
  if (!itemNoon || !nowNoon) return 'older';

  const diffDays = Math.round((nowNoon.getTime() - itemNoon.getTime()) / MS_PER_DAY);
  if (diffDays <= 0) return 'today';
  if (diffDays === 1) return 'yesterday';
  if (diffDays <= 6) return 'last7d';
  return 'older';
}

/**
 * Build a display-ready row summary for the chat history sheet.
 */
export function buildChatHistoryRowSummary(
  conversation: ChatConversationSummaryInput,
  options?: { now?: Date; hideBalances?: boolean; fallbackTitle?: string },
): ChatHistoryRowSummary {
  const hideBalances = options?.hideBalances ?? false;
  const rawTitle = conversation.title.trim() || options?.fallbackTitle?.trim() || '';
  const rawPreview = conversation.preview.trim();
  const safeCount = Number.isFinite(conversation.messageCount)
    ? Math.max(0, Math.floor(conversation.messageCount))
    : 0;

  return {
    id: conversation.id,
    title: maskChatMoneyText(rawTitle, hideBalances),
    preview: maskChatMoneyText(rawPreview, hideBalances),
    updatedAt: conversation.updatedAt,
    messageCount: safeCount,
    bucket: getChatRecencyBucket(conversation.updatedAt, options?.now),
  };
}

/**
 * Filter chat history rows with accent-insensitive matching.
 * When Privacy Mode is enabled, matching runs only against masked text so hidden balances cannot be probed.
 */
export function filterChatHistoryRows(
  rows: readonly ChatHistoryRowSummary[],
  query: string,
  options?: { hideBalances?: boolean },
): ChatHistoryRowSummary[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [...rows];

  const hideBalances = options?.hideBalances ?? false;
  const terms = normalizedQuery.split(/\s+/).filter(Boolean);

  return rows.filter((row) => {
    const safeTitle = maskChatMoneyText(row.title, hideBalances);
    const safePreview = maskChatMoneyText(row.preview, hideBalances);
    const haystack = normalizeSearchText(`${safeTitle} ${safePreview}`);
    return terms.every((term) => haystack.includes(term));
  });
}

function parseSortableTimestamp(iso: string): number {
  const trimmed = iso.trim();
  if (!trimmed) return Number.NEGATIVE_INFINITY;
  if (DATE_KEY_ONLY_RE.test(trimmed)) {
    const parsed = parseDateKey(trimmed);
    return Number.isNaN(parsed.getTime()) ? Number.NEGATIVE_INFINITY : parsed.getTime();
  }
  const ms = new Date(trimmed).getTime();
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

/**
 * Group chat history rows into fixed recency sections sorted newest-first, omitting empty sections.
 */
export function groupChatHistoryByRecency(
  rows: readonly ChatHistoryRowSummary[],
): GroupedChatHistorySection[] {
  const grouped: Record<ChatRecencyBucket, ChatHistoryRowSummary[]> = {
    today: [],
    yesterday: [],
    last7d: [],
    older: [],
  };

  for (const row of rows) {
    grouped[row.bucket].push(row);
  }

  const sections: GroupedChatHistorySection[] = [];
  for (const bucket of BUCKET_ORDER) {
    const items = grouped[bucket];
    if (items.length === 0) continue;
    items.sort((a, b) => {
      const aTs = parseSortableTimestamp(a.updatedAt);
      const bTs = parseSortableTimestamp(b.updatedAt);
      if (aTs !== bTs) return bTs - aTs;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    sections.push({ bucket, items });
  }

  return sections;
}
