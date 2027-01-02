import { addMonths } from 'date-fns';
import type { Transaction } from '../db/db';
import { toDateKey, toLocalNoonDate } from './dateKey';
import { formatInstallmentDescription, stripInstallmentSuffix } from './installments';
import {
  extractPluggyTransactionDateYmd,
  type PluggyRawTransaction,
} from './pluggyPassport';

export const MIN_PLUGGY_INSTALLMENTS = 2;
export const MAX_PLUGGY_INSTALLMENTS = 48;
export const INSTALLMENT_RECONCILE_TOLERANCE_CENTS = 5;

export interface PluggyInstallmentInfo {
  installmentNumber: number;
  totalInstallments: number;
  baseDescription: string;
  purchaseDateYmd: string;
  groupKey: string;
  source: 'metadata' | 'description';
}

export type InstallmentMatchKind = 'projected_slot' | 'same_installment';

export interface ExistingInstallmentMatch {
  existingTxId: string;
  existingGroupId: string | null;
  matchKind: InstallmentMatchKind;
}

export interface ProjectedInstallmentRow {
  dateYmd: string;
  amount: number;
  description: string;
  installmentIndex: number;
  installmentTotal: number;
  installmentGroupId: string;
}

export interface BuildRemainingInstallmentProjectionsParams {
  info: Pick<PluggyInstallmentInfo, 'installmentNumber' | 'totalInstallments' | 'baseDescription'>;
  currentDateYmd: string;
  perInstallmentAmount: number;
  groupId: string;
  existingTransactions?: readonly Transaction[];
  preferredDayOfMonth?: number | null;
}

// Explicit parcel cues only — intentionally rejects bare calendar dates like "COMPRA 02/10" or "PIX 15/03".
const PAREN_INSTALLMENT_REGEX = /\(\s*0?(\d{1,2})\s*\/\s*0?(\d{1,2})\s*\)/;
const PARC_KEYWORD_REGEX = /\bPARC(?:ELA)?\.?\s*0?(\d{1,2})\s*(?:\/|DE)\s*0?(\d{1,2})\b/i;
const X_DE_Y_REGEX = /\b0?(\d{1,2})\s+DE\s+0?(\d{1,2})\b/i;

function isValidInstallmentPair(inst: unknown, total: unknown): inst is number {
  return (
    typeof inst === 'number' &&
    typeof total === 'number' &&
    Number.isInteger(inst) &&
    Number.isInteger(total) &&
    total >= MIN_PLUGGY_INSTALLMENTS &&
    total <= MAX_PLUGGY_INSTALLMENTS &&
    inst >= 1 &&
    inst <= total
  );
}

export function stripPluggyInstallmentCues(description: string): string {
  const cleaned = stripInstallmentSuffix(description || '')
    .replace(PAREN_INSTALLMENT_REGEX, ' ')
    .replace(PARC_KEYWORD_REGEX, ' ')
    .replace(X_DE_Y_REGEX, ' ')
    .replace(/[\s\-–—]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned;
}

function normalizeDescriptionForMatch(text: string): string {
  return stripPluggyInstallmentCues(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function slugifyMerchant(baseDescription: string): string {
  const slug = baseDescription
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return slug || 'item';
}

function baseDescriptionsMatch(a: string, b: string): boolean {
  const normA = normalizeDescriptionForMatch(a);
  const normB = normalizeDescriptionForMatch(b);
  if (!normA || !normB) return false;
  if (normA === normB) return true;

  const shorter = normA.length <= normB.length ? normA : normB;
  const longer = normA.length <= normB.length ? normB : normA;
  if (shorter.length >= 4 && longer.includes(shorter)) {
    return true;
  }

  const tokensA = new Set(normA.split(' ').filter((tok) => tok.length >= 3));
  const tokensB = new Set(normB.split(' ').filter((tok) => tok.length >= 3));
  if (tokensA.size === 0 || tokensB.size === 0) return false;

  let intersection = 0;
  for (const tok of tokensA) {
    if (tokensB.has(tok)) intersection += 1;
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 && intersection / union >= 0.6;
}

function parseInstallmentFromDescription(
  rawText: string,
): { installmentNumber: number; totalInstallments: number } | null {
  if (!rawText) return null;

  for (const regex of [PAREN_INSTALLMENT_REGEX, PARC_KEYWORD_REGEX, X_DE_Y_REGEX]) {
    const match = regex.exec(rawText);
    if (!match) continue;
    const inst = Number(match[1]);
    const total = Number(match[2]);
    if (isValidInstallmentPair(inst, total)) {
      return { installmentNumber: inst, totalInstallments: total };
    }
  }
  return null;
}

/**
 * Extract structured installment metadata from a Pluggy transaction.
 * Prefers `creditCardMetadata` and falls back to explicit parcel cues in the description,
 * strictly rejecting bare calendar dates such as "COMPRA 02/10" or "PIX 15/03".
 */
export function extractPluggyInstallmentInfo(
  tx: PluggyRawTransaction,
  resolvedDateYmd: string,
  accountId: string,
): PluggyInstallmentInfo | null {
  const rawDesc = (tx.description || tx.descriptionRaw || '').trim().replace(/\s+/g, ' ');

  let installmentNumber: number;
  let totalInstallments: number;
  let source: 'metadata' | 'description';

  const metaInst = tx.creditCardMetadata?.installmentNumber;
  const metaTotal = tx.creditCardMetadata?.totalInstallments;

  if (isValidInstallmentPair(metaInst, metaTotal)) {
    installmentNumber = metaInst;
    totalInstallments = metaTotal as number;
    source = 'metadata';
  } else {
    const fromDesc =
      parseInstallmentFromDescription(tx.description || '') ??
      parseInstallmentFromDescription(tx.descriptionRaw || '');
    if (!fromDesc) return null;
    installmentNumber = fromDesc.installmentNumber;
    totalInstallments = fromDesc.totalInstallments;
    source = 'description';
  }

  let purchaseDateYmd = extractPluggyTransactionDateYmd(tx.creditCardMetadata?.purchaseDate);
  if (!purchaseDateYmd) {
    const resolvedNoon = toLocalNoonDate(resolvedDateYmd);
    if (Number.isNaN(resolvedNoon.getTime())) {
      return null;
    }
    purchaseDateYmd = toDateKey(addMonths(resolvedNoon, -(installmentNumber - 1)));
  }
  if (!purchaseDateYmd) return null;

  const baseDescription = stripPluggyInstallmentCues(rawDesc) || rawDesc || 'Compra parcelada';
  const merchantSlug = slugifyMerchant(baseDescription);
  const safeAccountId = (accountId || tx.accountId || 'account').trim();
  const groupKey = `pluggy_grp:${safeAccountId}:${merchantSlug}:${purchaseDateYmd}:${totalInstallments}`;

  return {
    installmentNumber,
    totalInstallments,
    baseDescription,
    purchaseDateYmd,
    groupKey,
    source,
  };
}

/**
 * Find an existing local installment transaction matching a Pluggy installment slot
 * (same installmentIndex/installmentTotal, matching cardId when provided, matching base
 * description, and integer-cent amount within ±5 cents).
 */
export function findExistingInstallmentMatch(
  info: Pick<PluggyInstallmentInfo, 'installmentNumber' | 'totalInstallments' | 'baseDescription'>,
  amount: number,
  cardId: string | null | undefined,
  existingTransactions: readonly Transaction[],
  linkedPluggyTxIds?: ReadonlySet<string>,
): ExistingInstallmentMatch | null {
  const targetCents = Math.round(Number(amount) * 100);
  if (!Number.isFinite(targetCents) || targetCents <= 0) return null;

  let bestTx: Transaction | null = null;
  let bestDelta = Number.POSITIVE_INFINITY;
  let bestIsProjectedSlot = false;

  for (const tx of existingTransactions) {
    if (tx.deletedAt) continue;
    if (tx.installmentIndex !== info.installmentNumber) continue;
    if (tx.installmentTotal !== info.totalInstallments) continue;
    if (cardId && tx.cardId !== cardId) continue;

    const txCents = Math.round(Number(tx.amount) * 100);
    if (!Number.isFinite(txCents)) continue;
    const delta = Math.abs(targetCents - txCents);
    if (delta > INSTALLMENT_RECONCILE_TOLERANCE_CENTS) continue;

    if (!baseDescriptionsMatch(tx.description, info.baseDescription)) continue;

    const isProjectedSlot = !(linkedPluggyTxIds?.has(tx.id) ?? false);
    const isBetter =
      !bestTx ||
      (isProjectedSlot && !bestIsProjectedSlot) ||
      (isProjectedSlot === bestIsProjectedSlot && delta < bestDelta) ||
      (isProjectedSlot === bestIsProjectedSlot &&
        delta === bestDelta &&
        Boolean(tx.installmentGroupId) &&
        !bestTx.installmentGroupId);

    if (isBetter) {
      bestTx = tx;
      bestDelta = delta;
      bestIsProjectedSlot = isProjectedSlot;
    }
  }

  if (!bestTx) return null;

  return {
    existingTxId: bestTx.id,
    existingGroupId: bestTx.installmentGroupId ?? null,
    matchKind: bestIsProjectedSlot ? 'projected_slot' : 'same_installment',
  };
}

/**
 * Build future installment rows `(installmentNumber + 1)..totalInstallments`
 * anchored to `currentDateYmd` with month-end clamping via `addMonths`,
 * skipping any installment index that already exists in `existingTransactions` for `groupId`.
 */
export function buildRemainingInstallmentProjections(
  params: BuildRemainingInstallmentProjectionsParams,
): ProjectedInstallmentRow[] {
  const {
    info,
    currentDateYmd,
    perInstallmentAmount,
    groupId,
    existingTransactions = [],
    preferredDayOfMonth = null,
  } = params;

  if (
    !isValidInstallmentPair(info.installmentNumber, info.totalInstallments) ||
    info.installmentNumber >= info.totalInstallments
  ) {
    return [];
  }

  const baseDate = toLocalNoonDate(currentDateYmd);
  if (Number.isNaN(baseDate.getTime())) return [];

  const roundedAmount = Math.round(Number(perInstallmentAmount) * 100) / 100;
  if (!Number.isFinite(roundedAmount) || roundedAmount <= 0) return [];

  const existingIndices = new Set<number>();
  if (groupId) {
    for (const tx of existingTransactions) {
      if (tx.deletedAt) continue;
      if (tx.installmentGroupId === groupId && typeof tx.installmentIndex === 'number') {
        existingIndices.add(tx.installmentIndex);
      }
    }
  }

  const validPreferredDay =
    typeof preferredDayOfMonth === 'number' &&
    Number.isFinite(preferredDayOfMonth) &&
    preferredDayOfMonth >= 1
      ? Math.min(31, Math.floor(preferredDayOfMonth))
      : null;

  const projections: ProjectedInstallmentRow[] = [];
  for (let idx = info.installmentNumber + 1; idx <= info.totalInstallments; idx += 1) {
    if (existingIndices.has(idx)) continue;
    const offset = idx - info.installmentNumber;
    let occDate = addMonths(baseDate, offset);
    if (validPreferredDay !== null) {
      const targetYear = occDate.getFullYear();
      const targetMonth = occDate.getMonth();
      const lastDayOfMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
      occDate = new Date(
        targetYear,
        targetMonth,
        Math.min(validPreferredDay, lastDayOfMonth),
        12,
        0,
        0,
        0,
      );
    }
    const dateYmd = toDateKey(occDate);
    if (!dateYmd) continue;

    projections.push({
      dateYmd,
      amount: roundedAmount,
      description: formatInstallmentDescription(info.baseDescription, idx, info.totalInstallments),
      installmentIndex: idx,
      installmentTotal: info.totalInstallments,
      installmentGroupId: groupId,
    });
  }

  return projections;
}
