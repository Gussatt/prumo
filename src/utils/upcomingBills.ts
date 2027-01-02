import { addDays, differenceInCalendarDays, getDaysInMonth, subDays } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import { stripInstallmentSuffix } from './installments';
import { expandRecurringTransactions } from './recurrence';
import { cleanTransactionDescription } from './transactionDescription';

export const DEFAULT_UPCOMING_WINDOW_DAYS = 14;
export const DEFAULT_OVERDUE_WINDOW_DAYS = 7;
export const MAX_OVERDUE_WINDOW_DAYS = 365;
export const CONFIRMED_BILLS_CONFIG_KEY = 'confirmed_bills_v1';

export type UpcomingBillKind = 'recurring' | 'card_due' | 'installment';
export type UpcomingBillUrgency = 'overdue' | 'today' | 'soon' | 'upcoming';

export interface CardDueOccurrence {
  cardId: string;
  cardName: string;
  cardColor: string | null;
  dueDate: Date;
  dueDateKey: string;
  dueDay: number;
}

export interface UpcomingBillItem {
  id: string;
  kind: UpcomingBillKind;
  dueDateKey: string;
  daysUntil: number;
  urgency: UpcomingBillUrgency;
  title: string;
  amount: number;
  transactionType?: Transaction['type'];
  sourceId?: string;
  tagId?: string | null;
  recurringFrequency?: Transaction['recurringFrequency'];
  installmentIndex?: number;
  installmentTotal?: number;
  cardId?: string;
  cardName?: string;
  cardColor?: string | null;
  statementChargeCount?: number;
}

export interface UpcomingBillsSummary {
  todayKey: string;
  windowEndKey: string;
  windowDays: number;
  items: UpcomingBillItem[];
  totalAmount: number;
  itemCount: number;
  overdueCount: number;
  dueTodayCount: number;
  dueSoonCount: number;
  needsAttentionCount: number;
  countsByKind: {
    recurring: number;
    cardDue: number;
    installment: number;
  };
}

export interface AggregateUpcomingBillsInput {
  transactions: Transaction[];
  creditCards?: CreditCard[];
  today?: Date | string;
  windowDays?: number;
  overdueWindowDays?: number;
  confirmedBillKeys?: Readonly<Record<string, string>> | ReadonlySet<string>;
}

const KIND_PRIORITY: Record<UpcomingBillKind, number> = {
  card_due: 0,
  installment: 1,
  recurring: 2,
};

const FORBIDDEN_CONFIG_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateKey(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_KEY_RE.test(value)) return false;
  const parsed = parseDateKey(value);
  return !Number.isNaN(parsed.getTime()) && toDateKey(parsed) === value;
}

function sanitizeKeySegment(segment: string | undefined): string {
  const trimmed = (segment ?? '').trim();
  if (!trimmed || FORBIDDEN_CONFIG_KEYS.has(trimmed)) return 'unknown';
  return trimmed.replace(/:/g, '_');
}

export function makeBillConfirmationKey(
  item: Pick<UpcomingBillItem, 'kind' | 'sourceId' | 'cardId' | 'dueDateKey'>,
): string {
  const kind = sanitizeKeySegment(item.kind);
  const target = sanitizeKeySegment(
    item.kind === 'card_due' ? item.cardId : (item.sourceId ?? item.cardId),
  );
  const dueDateKey = sanitizeKeySegment(item.dueDateKey);
  return `${kind}:${target}:${dueDateKey}`;
}

export function parseConfirmedBillsConfig(
  raw: string | null | undefined,
): Record<string, string> {
  if (typeof raw !== 'string' || !raw.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!key || FORBIDDEN_CONFIG_KEYS.has(key)) continue;
    if (!isValidDateKey(value)) continue;
    result[key] = value;
  }
  return result;
}

export function serializeConfirmedBillsConfig(
  map: Record<string, string>,
  pruneBeforeDateKey?: string,
): string {
  if (!map || typeof map !== 'object') return '{}';
  const pruneCutoff = isValidDateKey(pruneBeforeDateKey) ? pruneBeforeDateKey : undefined;
  const sorted: Record<string, string> = {};
  const keys = Object.keys(map).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    if (!key || FORBIDDEN_CONFIG_KEYS.has(key)) continue;
    const value = map[key];
    if (!isValidDateKey(value)) continue;
    if (pruneCutoff && value < pruneCutoff) continue;
    sorted[key] = value;
  }
  return JSON.stringify(sorted);
}

function isBillConfirmed(
  key: string,
  confirmed?: Readonly<Record<string, string>> | ReadonlySet<string>,
): boolean {
  if (!confirmed) return false;
  if (confirmed instanceof Set) return confirmed.has(key);
  if (!Object.prototype.hasOwnProperty.call(confirmed, key)) return false;
  const val = (confirmed as Readonly<Record<string, string>>)[key];
  return typeof val === 'string' ? val.trim().length > 0 : Boolean(val);
}

function isDeletedFlag(deletedAt: string | null | undefined): boolean {
  return typeof deletedAt === 'string' && deletedAt.trim().length > 0;
}

function toPositiveCents(value: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const cents = Math.round(num * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : 0;
}

function centsToAmount(cents: number): number {
  return cents === 0 ? 0 : cents / 100;
}

function classifyUrgency(daysUntil: number): UpcomingBillUrgency {
  if (daysUntil < 0) return 'overdue';
  if (daysUntil === 0) return 'today';
  if (daysUntil <= 3) return 'soon';
  return 'upcoming';
}

function normalizeWindowDays(windowDays?: number): number {
  if (windowDays === undefined) return DEFAULT_UPCOMING_WINDOW_DAYS;
  if (typeof windowDays !== 'number' || !Number.isFinite(windowDays)) {
    return DEFAULT_UPCOMING_WINDOW_DAYS;
  }
  return Math.max(0, Math.floor(windowDays));
}

function normalizeOverdueWindowDays(overdueWindowDays?: number): number {
  if (typeof overdueWindowDays !== 'number' || !Number.isFinite(overdueWindowDays)) {
    return 0;
  }
  return Math.min(MAX_OVERDUE_WINDOW_DAYS, Math.max(0, Math.floor(overdueWindowDays)));
}

function isBillOutflowType(type: Transaction['type']): boolean {
  return type === 'expense' || type === 'credit';
}

/**
 * Resolve all local-noon credit card statement due dates (`card.dueDay`) falling
 * within [rangeStart, rangeEnd] (inclusive by local calendar day).
 * Handles month-end clamping (e.g. dueDay=31 -> Feb 28/29, Apr 30) and year rollovers.
 */
export function resolveUpcomingCardDueDates(
  card: CreditCard,
  rangeStart: Date,
  rangeEnd: Date,
): CardDueOccurrence[] {
  if (!card || isDeletedFlag(card.deletedAt)) return [];

  const start = toLocalNoonDate(rangeStart);
  const end = toLocalNoonDate(rangeEnd);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return [];
  }
  if (differenceInCalendarDays(end, start) < 0) {
    return [];
  }

  const rawDue = card.dueDay == null ? NaN : Number(card.dueDay);
  if (!Number.isFinite(rawDue) || rawDue < 1) {
    return [];
  }
  const dueDay = Math.min(31, Math.floor(rawDue));
  const cardName = (card.name || '').trim();
  const cardColor = card.color ?? null;

  const occurrences: CardDueOccurrence[] = [];
  let year = start.getFullYear();
  let month = start.getMonth();
  const endYear = end.getFullYear();
  const endMonth = end.getMonth();

  while (year < endYear || (year === endYear && month <= endMonth)) {
    const monthAnchor = new Date(year, month, 1, 12, 0, 0, 0);
    const daysInMonth = getDaysInMonth(monthAnchor);
    const clampedDay = Math.min(dueDay, daysInMonth);
    const candidate = new Date(year, month, clampedDay, 12, 0, 0, 0);

    if (
      differenceInCalendarDays(candidate, start) >= 0 &&
      differenceInCalendarDays(end, candidate) >= 0
    ) {
      occurrences.push({
        cardId: card.id,
        cardName,
        cardColor,
        dueDate: candidate,
        dueDateKey: toDateKey(candidate),
        dueDay,
      });
    }

    month += 1;
    if (month > 11) {
      month = 0;
      year += 1;
    }
  }

  return occurrences;
}

/**
 * Pure, timezone-safe aggregation of upcoming recurring expenses, credit card statement
 * due dates, and upcoming installments within [today, today + windowDays] (inclusive).
 */
export function aggregateUpcomingBills(
  input: AggregateUpcomingBillsInput,
): UpcomingBillsSummary {
  const windowDays = normalizeWindowDays(input.windowDays);
  const overdueWindowDays = normalizeOverdueWindowDays(input.overdueWindowDays);
  const anchor = toLocalNoonDate(input.today ?? new Date());

  if (Number.isNaN(anchor.getTime())) {
    return {
      todayKey: '',
      windowEndKey: '',
      windowDays,
      items: [],
      totalAmount: 0,
      itemCount: 0,
      overdueCount: 0,
      dueTodayCount: 0,
      dueSoonCount: 0,
      needsAttentionCount: 0,
      countsByKind: { recurring: 0, cardDue: 0, installment: 0 },
    };
  }

  const rangeStart = anchor;
  const rangeEnd = addDays(anchor, windowDays);
  const expansionStart = overdueWindowDays > 0 ? subDays(anchor, overdueWindowDays) : anchor;
  const todayKey = toDateKey(rangeStart);
  const windowEndKey = toDateKey(rangeEnd);

  const activeCards = (input.creditCards ?? []).filter((card) => card && !isDeletedFlag(card.deletedAt));
  const cardById = new Map<string, CreditCard>();
  for (const card of activeCards) {
    cardById.set(card.id, card);
  }

  const activeTransactions = (input.transactions ?? []).filter(
    (tx) => tx && !isDeletedFlag(tx.deletedAt) && isBillOutflowType(tx.type),
  );

  // Match ledgerEngine.ts and projection.ts: apply credit card billing cycles before recurring expansion
  const shifted = applyCreditCardCycles(activeTransactions, activeCards);
  const expanded = expandRecurringTransactions(shifted, expansionStart, rangeEnd);

  const items: UpcomingBillItem[] = [];
  const rolledIntoStatementIds = new Set<string>();

  // 1. Credit card statement due dates & rolled-up statement totals
  for (const card of activeCards) {
    const dueOccurrences = resolveUpcomingCardDueDates(card, expansionStart, rangeEnd);
    for (const occ of dueOccurrences) {
      let statementCents = 0;
      let statementChargeCount = 0;

      for (const tx of expanded) {
        if (tx.type !== 'credit' || tx.cardId !== occ.cardId) continue;
        const txDateKey = getDateKey(tx.date);
        if (txDateKey !== occ.dueDateKey) continue;
        const cents = toPositiveCents(tx.amount);
        if (cents <= 0) continue;

        if (Number.isSafeInteger(statementCents + cents)) {
          statementCents += cents;
        }
        statementChargeCount += 1;
        rolledIntoStatementIds.add(tx.id);
      }

      const daysUntil = differenceInCalendarDays(occ.dueDate, rangeStart);
      if (daysUntil < 0) continue;

      items.push({
        id: `card_due__${occ.cardId}__${occ.dueDateKey}`,
        kind: 'card_due',
        dueDateKey: occ.dueDateKey,
        daysUntil,
        urgency: classifyUrgency(daysUntil),
        title: occ.cardName,
        amount: centsToAmount(statementCents),
        cardId: occ.cardId,
        cardName: occ.cardName,
        cardColor: occ.cardColor,
        statementChargeCount,
      });
    }
  }

  // 2. Standalone upcoming installments and recurring bills (excluding charges already rolled into a card statement)
  for (const tx of expanded) {
    if (!isBillOutflowType(tx.type)) continue;
    if (rolledIntoStatementIds.has(tx.id)) continue;

    const amountCents = toPositiveCents(tx.amount);
    if (amountCents <= 0) continue;

    const dueDateKey = getDateKey(tx.date);
    if (!dueDateKey) continue;

    const dueDate = parseDateKey(dueDateKey);
    if (Number.isNaN(dueDate.getTime())) continue;

    const daysUntil = differenceInCalendarDays(dueDate, rangeStart);
    if (daysUntil > windowDays) continue;

    const rawIdx = tx.installmentIndex == null ? NaN : Number(tx.installmentIndex);
    const rawTotal = tx.installmentTotal == null ? NaN : Number(tx.installmentTotal);
    const hasValidInstallmentCounts =
      Number.isFinite(rawIdx) &&
      Number.isFinite(rawTotal) &&
      Math.floor(rawIdx) >= 1 &&
      Math.floor(rawTotal) >= 2;
    const isInstallment = Boolean(tx.installmentGroupId) || hasValidInstallmentCounts;

    const linkedCard = tx.cardId ? cardById.get(tx.cardId) : undefined;
    const rawDesc = cleanTransactionDescription((tx.description || '').trim());

    if (isInstallment) {
      if (daysUntil < 0) continue;

      const installmentIndex = hasValidInstallmentCounts ? Math.floor(rawIdx) : undefined;
      const installmentTotal = hasValidInstallmentCounts ? Math.floor(rawTotal) : undefined;
      const cleaned = hasValidInstallmentCounts ? stripInstallmentSuffix(rawDesc) : rawDesc;
      const title = cleaned || rawDesc;

      items.push({
        id: `installment__${tx.id}`,
        kind: 'installment',
        dueDateKey,
        daysUntil,
        urgency: classifyUrgency(daysUntil),
        title,
        amount: centsToAmount(amountCents),
        transactionType: tx.type,
        sourceId: tx.sourceId,
        tagId: tx.tagId || null,
        installmentIndex,
        installmentTotal,
        ...(linkedCard
          ? {
              cardId: linkedCard.id,
              cardName: (linkedCard.name || '').trim(),
              cardColor: linkedCard.color ?? null,
            }
          : tx.cardId
            ? { cardId: tx.cardId }
            : {}),
      });
      continue;
    }

    if (tx.isRecurring && tx.recurringFrequency) {
      if (daysUntil < -overdueWindowDays) continue;

      const cardId = linkedCard ? linkedCard.id : tx.cardId ?? undefined;
      if (daysUntil <= 0) {
        const confirmKey = makeBillConfirmationKey({
          kind: 'recurring',
          sourceId: tx.sourceId,
          cardId,
          dueDateKey,
        });
        if (isBillConfirmed(confirmKey, input.confirmedBillKeys)) {
          continue;
        }
      }

      items.push({
        id: `recurring__${tx.id}`,
        kind: 'recurring',
        dueDateKey,
        daysUntil,
        urgency: classifyUrgency(daysUntil),
        title: rawDesc,
        amount: centsToAmount(amountCents),
        transactionType: tx.type,
        sourceId: tx.sourceId,
        tagId: tx.tagId || null,
        recurringFrequency: tx.recurringFrequency,
        ...(linkedCard
          ? {
              cardId: linkedCard.id,
              cardName: (linkedCard.name || '').trim(),
              cardColor: linkedCard.color ?? null,
            }
          : tx.cardId
            ? { cardId: tx.cardId }
            : {}),
      });
    }
  }

  // Deterministic sort: soonest date -> highest amount -> kind priority -> title -> id
  items.sort((a, b) => {
    const dateCmp = a.dueDateKey.localeCompare(b.dueDateKey);
    if (dateCmp !== 0) return dateCmp;

    if (b.amount !== a.amount) return b.amount - a.amount;

    const kindDiff = KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind];
    if (kindDiff !== 0) return kindDiff;

    const titleCmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
    if (titleCmp !== 0) return titleCmp;

    return a.id.localeCompare(b.id);
  });

  let totalCents = 0;
  let overdueCount = 0;
  let dueTodayCount = 0;
  let dueSoonCount = 0;
  const countsByKind = {
    recurring: 0,
    cardDue: 0,
    installment: 0,
  };

  for (const item of items) {
    const itemCents = toPositiveCents(item.amount);
    if (Number.isSafeInteger(totalCents + itemCents)) {
      totalCents += itemCents;
    }
    if (item.urgency === 'overdue') overdueCount += 1;
    else if (item.urgency === 'today') dueTodayCount += 1;
    else if (item.urgency === 'soon') dueSoonCount += 1;

    if (item.kind === 'recurring') countsByKind.recurring += 1;
    else if (item.kind === 'card_due') countsByKind.cardDue += 1;
    else if (item.kind === 'installment') countsByKind.installment += 1;
  }

  return {
    todayKey,
    windowEndKey,
    windowDays,
    items,
    totalAmount: centsToAmount(totalCents),
    itemCount: items.length,
    overdueCount,
    dueTodayCount,
    dueSoonCount,
    needsAttentionCount: overdueCount + dueTodayCount,
    countsByKind,
  };
}
