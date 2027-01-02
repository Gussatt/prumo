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
}

export interface PluggyBatchPreviewResult {
  items: PluggySmartPreviewItem[];
  skippedCount: number;
  pendingSkippedCount: number;
  truncated: boolean;
  shieldedCount: number;
  feeAlertCount: number;
}

/**
 * Pure pipeline that transforms fetched Pluggy account bundles into deduplicated,
 * transfer-shielded, installment-aware preview items shared by both interactive
 * preview and 1-tap auto-import into the ledger.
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
  } = params;

  if (bundles.length === 0) {
    return {
      items: [],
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

  const draftItems: Omit<PluggySmartPreviewItem, 'isMirrorPair' | 'isShielded'>[] = [];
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

      const overriddenType =
        item.direction === 'outflow' ? (rowTypeOverrides[uniqueKey] ?? item.type) : item.type;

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

      draftItems.push({
        ...item,
        key: uniqueKey,
        type: overriddenType,
        isDuplicate,
        duplicateReason,
        cardId,
        expandFutureInstallments,
        accountId: bundle.account.id,
        inferredBankName: bundle.bankName,
        classification,
      });
    });
  }

  const mirrorKeySet = detectCrossAccountMirrorPairs(
    draftItems.map((row) => ({
      key: row.key,
      accountId: row.accountId,
      dateYmd: row.dateYmd,
      amount: row.amount,
      direction: row.direction,
      externalId: row.externalId,
    })),
  );

  let shieldedCount = 0;
  let feeAlertCount = 0;

  const finalItems: PluggySmartPreviewItem[] = draftItems.map((row) => {
    const isMirrorPair = mirrorKeySet.has(row.key);
    const isShielded = row.classification.isSamePersonTransfer || isMirrorPair;
    if (isShielded) shieldedCount += 1;
    if (row.classification.isBankFeeAlert) feeAlertCount += 1;

    const defaultSelected = !row.isDuplicate && !row.isBillPayment && !isShielded;
    const override = selectionOverrides[row.key];

    return {
      ...row,
      isMirrorPair,
      isShielded,
      selected: override !== undefined ? override : defaultSelected,
    };
  });

  finalItems.sort((a, b) => b.dateYmd.localeCompare(a.dateYmd));

  return {
    items: finalItems,
    skippedCount,
    pendingSkippedCount,
    truncated,
    shieldedCount,
    feeAlertCount,
  };
}

/**
 * Convert selected Pluggy preview rows into `CommitBankImportRow[]` with
 * installment group keys, reconciliation targets, and projected future parcels.
 */
export function buildPluggyCommitPayload(
  selectedRows: readonly PluggySmartPreviewItem[],
  existingTransactions: readonly Transaction[],
): CommitBankImportRow[] {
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

    return {
      dateYmd: item.dateYmd,
      amount: item.amount,
      type: item.type as Transaction['type'],
      description: item.description,
      tagId: item.tagId,
      cardId: item.type === 'credit' ? item.cardId : null,
      externalId: item.externalId,
      installmentGroupId: item.reconcileGroupId ?? null,
      installmentGroupKey: hasInstallment ? (item.installmentGroupKey ?? null) : null,
      installmentIndex: hasInstallment ? item.installmentNumber : null,
      installmentTotal: hasInstallment ? item.totalInstallments : null,
      reconcileTargetId: item.reconcileTargetId ?? null,
      projectedFutureRows,
    };
  });
}
