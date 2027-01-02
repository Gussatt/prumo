import { subDays } from 'date-fns';
import type { CreditCard, Transaction } from '../db/db';
import { getDateKey, parseDateKey, toDateKey } from './dateKey';
import { computeDailyLedger } from './ledgerEngine';
import { extractPluggyTransactionDateYmd, isPluggyBillPayment } from './pluggyPassport';
import type {
  PluggyAccountsSnapshotAccountV1,
  PluggyAccountsSnapshotV1,
} from './pluggySmart';
import { isLikelyFalsePositiveRecurring } from './recurringBillClassifier';
import {
  cleanTransactionDescription,
  hasRawBankBoilerplate,
  isCardIssuerBillPaymentText,
} from './transactionDescription';

export const OPENING_BALANCE_ANCHOR_DESC = 'Saldo inicial · Open Finance';

export interface MissingPluggyCreditCard {
  pluggyAccountId: string;
  name: string;
  bankName: string;
  last4: string | null;
  closingDay: number;
  dueDay: number;
  color: string;
  creditLimit: number | null;
  balance: number;
}

export interface BankParityAccountRow {
  id: string;
  bankName: string;
  accountName: string;
  balanceCents: number;
  type: 'BANK' | 'CREDIT';
}

export interface DescriptionCleanupItem {
  id: string;
  before: string;
  after: string;
}

export interface FalsePositiveRecurringItem {
  id: string;
  description: string;
  amount: number;
}

export interface DuplicateBillPaymentItem {
  id: string;
  description: string;
  amount: number;
  dateYmd: string;
}

export interface OpeningBalanceAnchorPlan {
  existingAnchorId: string | null;
  anchorDateYmd: string;
  amountCents: number;
  type: 'income' | 'expense';
  description: string;
}

export interface BankParityAuditResult {
  bankCashCents: number;
  creditOwedCents: number;
  netLiquidCents: number;
  prumoTodayCents: number;
  driftCents: number;
  isAligned: boolean;
  bankAccounts: BankParityAccountRow[];
  creditAccounts: BankParityAccountRow[];
  descriptionCleanups: DescriptionCleanupItem[];
  falsePositiveRecurring: FalsePositiveRecurringItem[];
  duplicateBillPayments: DuplicateBillPaymentItem[];
  missingCreditCards: MissingPluggyCreditCard[];
  unlinkedCreditTxCount: number;
  projectedLedgerAfterCleanupCents: number;
  openingBalanceAnchor: OpeningBalanceAnchorPlan | null;
  hasAnyAction: boolean;
}

const ALIGNED_THRESHOLD_CENTS = 100; // R$ 1,00

function toCents(amount: number): number {
  const raw = Math.round((Number(amount) || 0) * 100);
  return raw === 0 ? 0 : raw;
}

function extractLast4(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length >= 4) return digits.slice(-4);
  return null;
}

function pickCardColor(bankName: string): string {
  const norm = bankName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (norm.includes('nubank') || norm.includes('nu ')) return '#8A05BE';
  if (norm.includes('santander')) return '#EC0000';
  if (norm.includes('mercado pago') || norm.includes('mercadopago')) return '#009EE3';
  if (norm.includes('itau')) return '#EC7000';
  if (norm.includes('inter')) return '#FF7A00';
  if (norm.includes('bradesco')) return '#CC092F';
  if (norm.includes('c6')) return '#242424';
  if (norm.includes('btg')) return '#0A2540';
  if (norm.includes('banco do brasil')) return '#F9DD16';
  return '#6366F1';
}

function parseDayOfMonth(isoOrYmd: string | null | undefined): number | null {
  const ymd = extractPluggyTransactionDateYmd(isoOrYmd);
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const day = Number(ymd.slice(8, 10));
  if (!Number.isInteger(day) || day < 1 || day > 31) return null;
  return day;
}

function buildReadableCardName(acc: PluggyAccountsSnapshotAccountV1): string {
  const bank = (acc.inferredBankName || '').trim();
  const last4 = extractLast4(acc.number);
  const rawName = (acc.marketingName || acc.name || '').trim();
  const level = (acc.creditData?.level || '').trim();
  const brand = (acc.creditData?.brand || '').trim();

  const prettyLevel = level
    ? level.charAt(0).toUpperCase() + level.slice(1).toLowerCase()
    : '';
  const prettyBrand = brand
    ? brand.charAt(0).toUpperCase() + brand.slice(1).toLowerCase()
    : '';

  let label = bank || rawName || 'Cartão';
  const normBank = bank.toLowerCase();
  const normRaw = rawName.toLowerCase();

  if (normRaw.includes('sx')) {
    label = `${bank || 'Santander'} SX ${prettyBrand || 'Visa'}`.trim();
  } else if (prettyLevel && !normBank.includes(prettyLevel.toLowerCase())) {
    label = `${bank} ${prettyLevel}`.trim();
  } else if (prettyBrand && !normBank.includes(prettyBrand.toLowerCase())) {
    label = `${bank} ${prettyBrand}`.trim();
  }

  if (last4) {
    return `${label} ••••${last4}`.slice(0, 48);
  }
  return label.slice(0, 48);
}

/**
 * Filter active credit card accounts from a Pluggy snapshot, removing mirrored duplicate items
 * and inactive zero-balance duplicate-last4 cards when another card with the same bank+last4
 * is active or has a higher limit.
 */
function selectActiveCreditAccounts(
  snapshotAccounts: readonly PluggyAccountsSnapshotAccountV1[],
  duplicateItemIds: readonly string[],
): PluggyAccountsSnapshotAccountV1[] {
  const dupSet = new Set(duplicateItemIds.map((id) => id.trim().toLowerCase()));
  const creditAccs = snapshotAccounts.filter(
    (acc) => acc.type === 'CREDIT' && !dupSet.has(acc.itemId.trim().toLowerCase()),
  );

  const byBankLast4 = new Map<string, PluggyAccountsSnapshotAccountV1[]>();
  for (const acc of creditAccs) {
    const last4 = extractLast4(acc.number);
    if (!last4) continue;
    const key = `${acc.inferredBankName.trim().toLowerCase()}::${last4}`;
    const list = byBankLast4.get(key) ?? [];
    list.push(acc);
    byBankLast4.set(key, list);
  }

  const excludedIds = new Set<string>();
  for (const group of byBankLast4.values()) {
    if (group.length <= 1) continue;
    const sorted = [...group].sort((a, b) => {
      const balDiff = Math.abs(b.balance) - Math.abs(a.balance);
      if (balDiff !== 0) return balDiff;
      const limA = a.creditData?.creditLimit ?? 0;
      const limB = b.creditData?.creditLimit ?? 0;
      return limB - limA;
    });
    for (let i = 1; i < sorted.length; i += 1) {
      const candidate = sorted[i];
      if (Math.abs(candidate.balance) === 0) {
        excludedIds.add(candidate.id);
      }
    }
  }

  return creditAccs.filter((acc) => !excludedIds.has(acc.id));
}

function normalizeCardText(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const GENERIC_CARD_TOKENS = new Set([
  'cartao',
  'card',
  'credito',
  'credit',
  'visa',
  'mastercard',
  'elo',
  'gold',
  'platinum',
  'black',
  'infinite',
  'signature',
  'pagamentos',
  'banco',
  'bank',
  'conta',
]);

function matchesExistingCreditCard(
  acc: PluggyAccountsSnapshotAccountV1,
  card: Pick<CreditCard, 'id' | 'name'>,
): boolean {
  const accLast4 = extractLast4(acc.number);
  const cardLast4Match = /(\d{4})/.exec(card.name || '');
  const cardLast4 = cardLast4Match ? cardLast4Match[1] : null;

  if (accLast4 && cardLast4) {
    return accLast4 === cardLast4;
  }

  const normCardName = normalizeCardText(card.name);
  if (!normCardName) return false;
  if (accLast4 && normCardName.includes(accLast4)) {
    return true;
  }

  const normBank = normalizeCardText(acc.inferredBankName);
  if (normBank.length >= 3 && normCardName.includes(normBank)) {
    return true;
  }

  const accTokens = normalizeCardText(`${acc.marketingName || ''} ${acc.name || ''}`)
    .split(/\s+/)
    .filter((tok) => tok.length >= 3 && !GENERIC_CARD_TOKENS.has(tok));
  if (accTokens.length > 0) {
    const cardTokens = new Set(normCardName.split(/\s+/));
    if (accTokens.some((tok) => cardTokens.has(tok))) {
      return true;
    }
  }

  return false;
}

/**
 * Plan missing Prumo `CreditCard` entries for active non-duplicate Pluggy `CREDIT` accounts.
 */
export function planPluggyCreditCardSync(
  snapshotAccounts: readonly PluggyAccountsSnapshotAccountV1[],
  existingCards: readonly CreditCard[],
  duplicateItemIds: readonly string[] = [],
  existingLimits: Record<string, number> = {},
): MissingPluggyCreditCard[] {
  void existingLimits;
  const activeCards = existingCards.filter((c) => !c.deletedAt);
  const activeCreditAccounts = selectActiveCreditAccounts(snapshotAccounts, duplicateItemIds);
  const missing: MissingPluggyCreditCard[] = [];

  for (const acc of activeCreditAccounts) {
    if (activeCards.some((card) => matchesExistingCreditCard(acc, card))) continue;

    const dueDay = parseDayOfMonth(acc.creditData?.balanceDueDate) ?? 10;
    const closingDay =
      parseDayOfMonth(acc.creditData?.balanceCloseDate) ??
      (((dueDay - 7 + 27) % 28) + 1);
    const creditLimit =
      typeof acc.creditData?.creditLimit === 'number' &&
      Number.isFinite(acc.creditData.creditLimit) &&
      acc.creditData.creditLimit > 0
        ? Math.round(acc.creditData.creditLimit * 100) / 100
        : null;

    missing.push({
      pluggyAccountId: acc.id,
      name: buildReadableCardName(acc),
      bankName: acc.inferredBankName,
      last4: extractLast4(acc.number),
      closingDay,
      dueDay,
      color: pickCardColor(acc.inferredBankName),
      creditLimit,
      balance: Math.round(Math.abs(acc.balance) * 100) / 100,
    });
  }

  return missing;
}

export interface ComputeBankParityAuditInput {
  snapshot: PluggyAccountsSnapshotV1 | null;
  transactions: readonly Transaction[];
  creditCards: readonly CreditCard[];
  creditCardLimits?: Record<string, number>;
  todayKey?: string;
}

/**
 * Audit real Open Finance bank cash & credit cards against the local Prumo ledger,
 * identifying raw Pix descriptions, false-positive recurring flags, missing credit cards,
 * and the exact opening-balance anchor needed for R$ 0,00 parity today.
 */
export function computeBankParityAudit(
  input: ComputeBankParityAuditInput,
): BankParityAuditResult | null {
  const { snapshot, transactions, creditCards, creditCardLimits = {} } = input;
  if (!snapshot) return null;

  const todayKey =
    input.todayKey && /^\d{4}-\d{2}-\d{2}$/.test(input.todayKey)
      ? input.todayKey
      : toDateKey(new Date());
  const todayDate = parseDateKey(todayKey);

  const dupSet = new Set(
    (snapshot.duplicateItemIds ?? []).map((id) => id.trim().toLowerCase()),
  );

  const bankAccounts: BankParityAccountRow[] = [];
  const creditAccounts: BankParityAccountRow[] = [];
  let bankCashCents = 0;
  let creditOwedCents = 0;

  for (const acc of snapshot.accounts) {
    if (dupSet.has(acc.itemId.trim().toLowerCase())) continue;
    const cents = toCents(acc.balance);
    if (acc.type === 'BANK') {
      bankCashCents += cents;
      bankAccounts.push({
        id: acc.id,
        bankName: acc.inferredBankName,
        accountName: acc.name,
        balanceCents: cents,
        type: 'BANK',
      });
    } else if (acc.type === 'CREDIT') {
      const owed = Math.abs(cents);
      creditOwedCents += owed;
      creditAccounts.push({
        id: acc.id,
        bankName: acc.inferredBankName,
        accountName: acc.name,
        balanceCents: owed,
        type: 'CREDIT',
      });
    }
  }

  const activeTxs = transactions.filter((tx) => !tx.deletedAt);
  const activeCards = creditCards.filter((c) => !c.deletedAt);

  const currentLedger = computeDailyLedger({
    transactions: [...activeTxs],
    creditCards: [...activeCards],
    startDate: todayDate,
    endDate: todayDate,
    today: todayDate,
  });
  const prumoTodayCents = toCents(currentLedger.closingBalance);
  const driftCents = bankCashCents - prumoTodayCents;

  const descriptionCleanups: DescriptionCleanupItem[] = [];
  const falsePositiveRecurring: FalsePositiveRecurringItem[] = [];
  const duplicateBillPayments: DuplicateBillPaymentItem[] = [];
  let unlinkedCreditTxCount = 0;
  let existingAnchorId: string | null = null;
  let earliestNonAnchorYmd: string | null = null;

  for (const tx of activeTxs) {
    const desc = (tx.description || '').trim();
    if (desc === OPENING_BALANCE_ANCHOR_DESC && !existingAnchorId) {
      existingAnchorId = tx.id;
    } else {
      const ymd = getDateKey(tx.date);
      if (ymd && (!earliestNonAnchorYmd || ymd < earliestNonAnchorYmd)) {
        earliestNonAnchorYmd = ymd;
      }
    }

    if (desc && desc !== OPENING_BALANCE_ANCHOR_DESC && hasRawBankBoilerplate(desc)) {
      const cleaned = cleanTransactionDescription(desc);
      if (cleaned && cleaned !== desc) {
        descriptionCleanups.push({ id: tx.id, before: desc, after: cleaned });
      }
    }

    if (isLikelyFalsePositiveRecurring(tx)) {
      falsePositiveRecurring.push({
        id: tx.id,
        description: cleanTransactionDescription(desc) || desc,
        amount: tx.amount,
      });
    }

    const cleanedDesc = cleanTransactionDescription(desc) || desc;
    if (
      (tx.type === 'daily' || tx.type === 'expense') &&
      desc !== OPENING_BALANCE_ANCHOR_DESC &&
      (isPluggyBillPayment({ description: desc }) ||
        isCardIssuerBillPaymentText(desc) ||
        isCardIssuerBillPaymentText(cleanedDesc))
    ) {
      duplicateBillPayments.push({
        id: tx.id,
        description: cleanedDesc,
        amount: tx.amount,
        dateYmd: getDateKey(tx.date),
      });
    }

    if (tx.type === 'credit' && !tx.cardId) {
      unlinkedCreditTxCount += 1;
    }
  }

  const missingCreditCards = planPluggyCreditCardSync(
    snapshot.accounts,
    activeCards,
    snapshot.duplicateItemIds,
    creditCardLimits,
  );

  // Simulate removing duplicate bill payments & false-positive recurring flags and excluding any existing anchor
  // so the calculated opening-balance anchor hits EXACT R$ 0,00 parity after cleanup.
  const fpIds = new Set(falsePositiveRecurring.map((fp) => fp.id));
  const dupBillIds = new Set(duplicateBillPayments.map((d) => d.id));
  const simulatedTxs: Transaction[] = activeTxs
    .filter((tx) => tx.id !== existingAnchorId && !dupBillIds.has(tx.id))
    .map((tx) =>
      fpIds.has(tx.id)
        ? {
            ...tx,
            isRecurring: false,
            recurringFrequency: undefined,
            recurringIndefinite: true,
            recurringCount: undefined,
          }
        : tx,
    );

  const projectedWithoutAnchor = computeDailyLedger({
    transactions: simulatedTxs,
    creditCards: [...activeCards],
    startDate: todayDate,
    endDate: todayDate,
    today: todayDate,
  });
  const projectedBaseCents = toCents(projectedWithoutAnchor.closingBalance);
  const projectedLedgerAfterCleanupCents =
    existingAnchorId !== null
      ? toCents(
          computeDailyLedger({
            transactions: activeTxs
              .filter((tx) => !dupBillIds.has(tx.id))
              .map((tx) =>
                fpIds.has(tx.id)
                  ? {
                      ...tx,
                      isRecurring: false,
                      recurringFrequency: undefined,
                      recurringIndefinite: true,
                      recurringCount: undefined,
                    }
                  : tx,
              ),
            creditCards: [...activeCards],
            startDate: todayDate,
            endDate: todayDate,
            today: todayDate,
          }).closingBalance,
        )
      : projectedBaseCents;

  const anchorDeltaCents = bankCashCents - projectedBaseCents;
  const anchorDateYmd = earliestNonAnchorYmd
    ? toDateKey(subDays(parseDateKey(earliestNonAnchorYmd), 1))
    : todayKey;

  const openingBalanceAnchor: OpeningBalanceAnchorPlan | null =
    Math.abs(anchorDeltaCents) > 0
      ? {
          existingAnchorId,
          anchorDateYmd,
          amountCents: Math.abs(anchorDeltaCents),
          type: anchorDeltaCents > 0 ? 'income' : 'expense',
          description: OPENING_BALANCE_ANCHOR_DESC,
        }
      : existingAnchorId
        ? {
            existingAnchorId,
            anchorDateYmd,
            amountCents: 0,
            type: 'income',
            description: OPENING_BALANCE_ANCHOR_DESC,
          }
        : null;

  const isAligned = Math.abs(driftCents) <= ALIGNED_THRESHOLD_CENTS;
  const needsAnchorUpdate =
    openingBalanceAnchor !== null &&
    (Math.abs(bankCashCents - projectedLedgerAfterCleanupCents) > ALIGNED_THRESHOLD_CENTS ||
      (!isAligned && openingBalanceAnchor.amountCents > 0));

  const hasAnyAction =
    descriptionCleanups.length > 0 ||
    falsePositiveRecurring.length > 0 ||
    duplicateBillPayments.length > 0 ||
    missingCreditCards.length > 0 ||
    needsAnchorUpdate;

  return {
    bankCashCents,
    creditOwedCents,
    netLiquidCents: bankCashCents - creditOwedCents,
    prumoTodayCents,
    driftCents,
    isAligned,
    bankAccounts,
    creditAccounts,
    descriptionCleanups,
    falsePositiveRecurring,
    duplicateBillPayments,
    missingCreditCards,
    unlinkedCreditTxCount,
    projectedLedgerAfterCleanupCents,
    openingBalanceAnchor,
    hasAnyAction,
  };
}
