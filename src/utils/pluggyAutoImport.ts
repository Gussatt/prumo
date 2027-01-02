import type { CreditCard, Tag, Transaction } from '../db/db';
import type { CommitBankImportRow } from '../services/bankImportCommit';
import type { KeywordEntry } from './autoTag';
import { buildBankImportPreview, type BankImportPreviewItem } from './bankImport';
import {
  buildRemainingInstallmentProjections,
  stripPluggyInstallmentCues,
} from './pluggyInstallments';
import {
  mapPluggyTransactionsToStatementResult,
  type PluggyAccountSummary,
  type PluggyRawTransaction,
} from './pluggyPassport';
import {
  classifyPluggyTransaction,
  detectCrossAccountMirrorPairs,
  resolvePluggyCategoryHintToTagName,
  type PluggyTxClassification,
} from './pluggySmart';

import { getDateKey } from './dateKey';
import { cleanTransactionDescription } from './transactionDescription';
import {
  buildExistingRecurringMap,
  classifyRecurringBill,
  computeRecurringRolloverCap,
  detectSmartRecurringBills,
  resolveRecurringMerchantKey,
  type DetectedRecurringBillSummary,
  type RecurringBillCategory,
} from './recurringBillClassifier';

export interface PluggyFetchedAccountBundle {
  account: PluggyAccountSummary;
  bankName: string;
  cardId: string | null;
  transactions: PluggyRawTransaction[];
  truncated: boolean;
}

export interface PluggySmartPreviewItem extends BankImportPreviewItem {
  accountId: string;
  inferredBankName: string;
  classification: PluggyTxClassification;
  isMirrorPair: boolean;
  isShielded: boolean;
  detectedBillCategory: RecurringBillCategory | null;
  detectedBillMerchantKey: string | null;
  autoMarkRecurring: boolean;
  rolloverSourceId: string | null;
  rolloverCapCount: number | null;
}

export interface BuildPluggyBatchPreviewParams {
  bundles: readonly PluggyFetchedAccountBundle[];
  existingTransactions: Transaction[];
  tags: Pick<Tag, 'id' | 'name' | 'color'>[];
  tagKeywords: KeywordEntry[];
  creditCards: Pick<CreditCard, 'id' | 'name' | 'color'>[];
  knownRefs: Record<string, string>;
  includePending: boolean;
  defaultOutflowType: 'daily' | 'expense';
  previewMode?: 'none' | 'single' | 'batch';
  selectedCardId?: string | null;
  selectionOverrides?: Record<string, boolean>;
  rowTypeOverrides?: Record<string, 'daily' | 'expense' | 'credit'>;
  expandFutureOverrides?: Record<string, boolean>;
  recurringOverrides?: Record<string, boolean>;
  dismissedRecurringKeys?: Iterable<string>;
}

export interface PluggyBatchPreviewResult {
  items: PluggySmartPreviewItem[];
  detectedRecurringBills: DetectedRecurringBillSummary[];
  skippedCount: number;
  pendingSkippedCount: number;
  truncated: boolean;
  shieldedCount: number;
  feeAlertCount: number;
}

/**
 * Pure pipeline that transforms fetched Pluggy account bundles into deduplicated,
 * transfer-shielded, installment-aware, and recurring-bill-aware preview items shared
 * by both interactive preview and automatic ledger import.
 */
export function buildPluggyBatchPreview(
  params: BuildPluggyBatchPreviewParams,
): PluggyBatchPreviewResult {
  const {
    bundles,
    existingTransactions,
    tags,
    tagKeywords,
    creditCards,
    knownRefs,
    includePending,
    defaultOutflowType,
    previewMode = 'batch',
    selectedCardId = null,
    selectionOverrides = {},
    rowTypeOverrides = {},
    expandFutureOverrides = {},
    recurringOverrides = {},
    dismissedRecurringKeys,
  } = params;

  if (bundles.length === 0) {
    return {
      items: [],
      detectedRecurringBills: detectSmartRecurringBills([], existingTransactions, {
        dismissedKeys: dismissedRecurringKeys,
      }),
      skippedCount: 0,
      pendingSkippedCount: 0,
      truncated: false,
      shieldedCount: 0,
      feeAlertCount: 0,
    };
  }

  let skippedCount = 0;
  let pendingSkippedCount = 0;
  let truncated = false;

  const activeRecurringMap = buildExistingRecurringMap(existingTransactions);
  const draftItems: (Omit<
    PluggySmartPreviewItem,
    'isMirrorPair' | 'isShielded' | 'autoMarkRecurring' | 'rolloverSourceId' | 'rolloverCapCount'
  > & {
    accountType: 'BANK' | 'CREDIT';
    rawDescription: string;
  })[] = [];
  const seenExternalIdsAcrossBundles = new Set<string>();

  for (const bundle of bundles) {
    if (bundle.truncated) truncated = true;
    const effectiveCardId =
      previewMode === 'single' && bundle.account.type === 'CREDIT'
        ? selectedCardId
        : bundle.cardId;

    const mapped = mapPluggyTransactionsToStatementResult(
      bundle.account,
      bundle.transactions,
      {
        includePending,
        defaultOutflowType,
        creditCardId: effectiveCardId,
      },
    );

    skippedCount += mapped.result.skipped.length;
    pendingSkippedCount += mapped.pendingSkippedCount;

    const expandedRefs: Record<string, string> = { ...knownRefs };
    for (const [primary, fallback] of Object.entries(mapped.fallbackExternalIds)) {
      if (!expandedRefs[primary] && knownRefs[fallback]) {
        expandedRefs[primary] = knownRefs[fallback];
      }
    }

    const enrichedRows = mapped.result.rows.map((row) => {
      const mappedTagName = resolvePluggyCategoryHintToTagName(row.categoryHint, tags);
      return mappedTagName ? { ...row, categoryHint: mappedTagName } : row;
    });

    const { items } = buildBankImportPreview(
      { ...mapped.result, rows: enrichedRows },
      {
        existingTransactions,
        tags,
        tagKeywords,
        creditCards,
        defaultOutflowType,
        knownExternalIdToTxId: expandedRefs,
      },
    );

    items.forEach((item, idx) => {
      const sourceRow = enrichedRows[idx];
      const rawTx = sourceRow ? bundle.transactions[sourceRow.rowIndex] : undefined;
      const classification: PluggyTxClassification = rawTx
        ? classifyPluggyTransaction(rawTx)
        : {
            isSamePersonTransfer: false,
            isBankFeeAlert: false,
            feeKind: null,
            isYieldOrRedemption: false,
          };

      const uniqueKey = `${bundle.account.id}:${item.key}`;
      let isDuplicate = item.isDuplicate;
      let duplicateReason = item.duplicateReason;

      if (!isDuplicate && item.externalId) {
        if (seenExternalIdsAcrossBundles.has(item.externalId)) {
          isDuplicate = true;
          duplicateReason = 'intra_file';
        } else {
          seenExternalIdsAcrossBundles.add(item.externalId);
        }
      }

      const isInstallment =
        typeof item.totalInstallments === 'number' && item.totalInstallments >= 2;

      const billMatch =
        item.direction === 'outflow' && !item.isBillPayment && !isInstallment
          ? classifyRecurringBill(item.description, sourceRow?.categoryHint)
          : null;

      // Auto-promote bank utility/recurring bills from 'daily' to 'expense'
      // and reserve/RDB applications from 'daily' to 'savings' unless user overrode.
      const smartDefaultType =
        item.direction === 'outflow' && bundle.account.type !== 'CREDIT' && item.type === 'daily'
          ? classification.isYieldOrRedemption && !billMatch
            ? 'savings'
            : billMatch !== null
              ? 'expense'
              : item.type
          : item.type;

      const overriddenType =
        item.direction === 'outflow'
          ? (rowTypeOverrides[uniqueKey] ?? smartDefaultType)
          : item.type;

      const cardId =
        overriddenType === 'credit'
          ? bundle.account.type === 'CREDIT'
            ? effectiveCardId
            : (item.cardId ??
              selectedCardId ??
              (creditCards.length === 1 ? creditCards[0].id : null))
          : null;

      const defaultExpandFuture = Boolean(
        item.expandFutureInstallments ??
          (typeof item.installmentNumber === 'number' &&
            typeof item.totalInstallments === 'number' &&
            item.installmentNumber < item.totalInstallments),
      );
      const expandFutureInstallments =
        expandFutureOverrides[uniqueKey] !== undefined
          ? expandFutureOverrides[uniqueKey]
          : defaultExpandFuture;

      const resolvedKey =
        item.direction === 'outflow' && !item.isBillPayment && !isInstallment
          ? (billMatch?.merchantKey ?? resolveRecurringMerchantKey(item.description, sourceRow?.categoryHint))
          : '';

      draftItems.push({
        ...item,
        key: uniqueKey,
        type: overriddenType,
        isDuplicate,
        duplicateReason,
        cardId,
        expandFutureInstallments,
        accountId: bundle.account.id,
        accountType: bundle.account.type,
        rawDescription: rawTx?.description ?? item.description,
        inferredBankName: bundle.bankName,
        classification,
        detectedBillCategory: billMatch?.category ?? null,
        detectedBillMerchantKey: resolvedKey || null,
      });
    });
  }

  const THIRD_PARTY_MERCHANT_RE =
    /\b(?:compra\s+no\s+debito|compra\s+debito|atacadao|assai|carrefour|supermercado|ifood|uber|rappi|care\s+plus|farmacia|drogaria|droga\s+raia|drogasil|cinemark|cinepolis|restaurante|padaria|mercado\s+livre|amazon)\b/;

  const mirrorKeySet = detectCrossAccountMirrorPairs(
    draftItems
      .filter(
        (row) =>
          row.accountType === 'BANK' &&
          !row.isBillPayment &&
          !row.classification.isSamePersonTransfer &&
          !row.classification.isYieldOrRedemption,
      )
      .map((row) => {
        const cleanedParty = cleanTransactionDescription(row.rawDescription || row.description);
        const normRaw = `${row.rawDescription} ${row.description}`
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        const isThirdPartyMerchant = THIRD_PARTY_MERCHANT_RE.test(normRaw);
        return {
          key: row.key,
          accountId: row.accountId,
          dateYmd: row.dateYmd,
          amount: row.amount,
          direction: row.direction,
          externalId: row.externalId,
          counterpartyKey: cleanedParty || null,
          isThirdPartyMerchant,
        };
      }),
  );

  // Detect recurring bills across BOTH fetched batch and existing local ledger
  const detectedRecurringBills = detectSmartRecurringBills(
    draftItems
      .filter(
        (row) =>
          !row.isBillPayment &&
          !row.classification.isSamePersonTransfer &&
          !mirrorKeySet.has(row.key),
      )
      .map((row) => ({
        dateYmd: row.dateYmd,
        amount: row.amount,
        description: row.description,
        type: row.type,
        isInstallment:
          typeof row.totalInstallments === 'number' && row.totalInstallments >= 2,
      })),
    existingTransactions,
    { dismissedKeys: dismissedRecurringKeys },
  );

  const detectedBillByKey = new Map<string, DetectedRecurringBillSummary>();
  for (const bill of detectedRecurringBills) {
    detectedBillByKey.set(bill.merchantKey, bill);
  }

  // Track earliest new non-duplicate date per merchantKey for lossless monthly rollover capping
  const earliestNewDateByKey = new Map<string, string>();
  for (const row of draftItems) {
    const key = row.detectedBillMerchantKey;
    if (!key || row.isDuplicate || row.isBillPayment) continue;
    if (row.classification.isSamePersonTransfer || mirrorKeySet.has(row.key)) continue;
    if (typeof row.totalInstallments === 'number' && row.totalInstallments >= 2) continue;
    const prev = earliestNewDateByKey.get(key);
    if (!prev || row.dateYmd < prev) {
      earliestNewDateByKey.set(key, row.dateYmd);
    }
  }

  let shieldedCount = 0;
  let feeAlertCount = 0;

  const sortedDraft = [...draftItems].sort((a, b) => b.dateYmd.localeCompare(a.dateYmd));
  const claimedRecurringMerchantKeys = new Set<string>();

  const finalItems: PluggySmartPreviewItem[] = sortedDraft.map((row) => {
    const isMirrorPair = mirrorKeySet.has(row.key);
    const isShielded = row.classification.isSamePersonTransfer || isMirrorPair;
    if (isShielded) shieldedCount += 1;
    if (row.classification.isBankFeeAlert) feeAlertCount += 1;

    const defaultSelected = !row.isDuplicate && !row.isBillPayment && !isShielded;
    const override = selectionOverrides[row.key];
    const selected = override !== undefined ? override : defaultSelected;

    const merchantKey = row.detectedBillMerchantKey;
    const billSummary = merchantKey ? detectedBillByKey.get(merchantKey) : undefined;
    const isInstallment =
      typeof row.totalInstallments === 'number' && row.totalInstallments >= 2;
    const eligibleForRecurring =
      Boolean(merchantKey) &&
      !row.isDuplicate &&
      !row.isBillPayment &&
      !isShielded &&
      !isInstallment &&
      row.direction === 'outflow';

    let defaultAutoRecurring = false;
    let rolloverSourceId: string | null = null;
    let rolloverCapCount: number | null = null;

    if (
      eligibleForRecurring &&
      merchantKey &&
      billSummary &&
      !claimedRecurringMerchantKeys.has(merchantKey)
    ) {
      const existingRule = activeRecurringMap.get(merchantKey) ?? null;
      if (!existingRule) {
        defaultAutoRecurring = true;
        claimedRecurringMerchantKeys.add(merchantKey);
      } else if (existingRule.recurringFrequency === 'monthly') {
        const earliestNewYmd = earliestNewDateByKey.get(merchantKey) ?? row.dateYmd;
        const cap = computeRecurringRolloverCap(
          getDateKey(existingRule.date),
          earliestNewYmd,
          existingRule.recurringIndefinite,
          existingRule.recurringCount,
        );
        if (cap !== null) {
          defaultAutoRecurring = true;
          rolloverSourceId = existingRule.id;
          rolloverCapCount = cap;
          claimedRecurringMerchantKeys.add(merchantKey);
        }
      }
    }

    const recurringOverride = recurringOverrides[row.key];
    const autoMarkRecurring =
      eligibleForRecurring && recurringOverride !== undefined
        ? recurringOverride
        : defaultAutoRecurring;

    return {
      ...row,
      isMirrorPair,
      isShielded,
      selected,
      detectedBillCategory: billSummary?.category ?? row.detectedBillCategory,
      autoMarkRecurring,
      rolloverSourceId: autoMarkRecurring ? rolloverSourceId : null,
      rolloverCapCount: autoMarkRecurring ? rolloverCapCount : null,
    };
  });

  return {
    items: finalItems,
    detectedRecurringBills,
    skippedCount,
    pendingSkippedCount,
    truncated,
    shieldedCount,
    feeAlertCount,
  };
}

/**
 * Convert selected Pluggy preview rows into `CommitBankImportRow[]` with
 * installment group keys, reconciliation targets, projected future parcels,
 * automatic monthly recurring flags, and lossless rollover caps.
 */
export function buildPluggyCommitPayload(
  selectedRows: readonly PluggySmartPreviewItem[],
  existingTransactions: readonly Transaction[],
): CommitBankImportRow[] {
  const existingById = new Map<string, Transaction>();
  for (const tx of existingTransactions) {
    existingById.set(tx.id, tx);
  }

  return selectedRows.map((item) => {
    const hasInstallment =
      typeof item.installmentNumber === 'number' &&
      typeof item.totalInstallments === 'number' &&
      item.totalInstallments >= 2;

    const shouldProjectFuture =
      hasInstallment &&
      Boolean(item.expandFutureInstallments) &&
      (item.installmentNumber as number) < (item.totalInstallments as number);

    const projectedFutureRows = shouldProjectFuture
      ? buildRemainingInstallmentProjections({
          info: {
            installmentNumber: item.installmentNumber as number,
            totalInstallments: item.totalInstallments as number,
            baseDescription: stripPluggyInstallmentCues(item.description) || item.description,
          },
          currentDateYmd: item.dateYmd,
          perInstallmentAmount: item.amount,
          groupId: item.reconcileGroupId ?? '',
          existingTransactions,
        }).map((proj) => ({
          dateYmd: proj.dateYmd,
          amount: proj.amount,
          description: proj.description,
          installmentIndex: proj.installmentIndex,
          installmentTotal: proj.installmentTotal,
        }))
      : undefined;

    const shouldMarkRecurring = !hasInstallment && Boolean(item.autoMarkRecurring);
    const rolloverSource =
      shouldMarkRecurring && item.rolloverSourceId
        ? existingById.get(item.rolloverSourceId)
        : undefined;
    const tagId = item.tagId ?? rolloverSource?.tagId ?? null;

    return {
      dateYmd: item.dateYmd,
      amount: item.amount,
      type: item.type as Transaction['type'],
      description: item.description,
      tagId,
      cardId: item.type === 'credit' ? item.cardId : null,
      externalId: item.externalId,
      installmentGroupId: item.reconcileGroupId ?? null,
      installmentGroupKey: hasInstallment ? (item.installmentGroupKey ?? null) : null,
      installmentIndex: hasInstallment ? item.installmentNumber : null,
      installmentTotal: hasInstallment ? item.totalInstallments : null,
      reconcileTargetId: item.reconcileTargetId ?? null,
      projectedFutureRows,
      isRecurring: shouldMarkRecurring,
      recurringFrequency: shouldMarkRecurring ? 'monthly' : null,
      recurringIndefinite: shouldMarkRecurring ? true : null,
      rolloverRecurringSourceId:
        shouldMarkRecurring && item.rolloverSourceId ? item.rolloverSourceId : null,
      rolloverRecurringCapCount:
        shouldMarkRecurring && item.rolloverSourceId && item.rolloverCapCount
          ? item.rolloverCapCount
          : null,
    };
  });
}
