import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  CreditCard as CardIcon,
  ExternalLink,
  Landmark,
  Layers,
  Lock,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react-native';
import { db, setConfigValue, type Transaction } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { softDeleteTransactions } from '../src/hooks/useTransaction';
import { commitBankImport, loadImportedStatementRefs } from '../src/services/bankImportCommit';
import {
  PluggyServiceError,
  fetchPluggyAccountTransactions,
  fetchPluggyStatus,
  loadStoredPluggyItems,
  saveStoredPluggyItems,
  syncPluggyItems,
} from '../src/services/pluggyPassport';
import { showToast } from '../src/components/ui/ToastHost';
import { compositeHex, ensureBadgeTextTone, hexToRgba } from '../src/utils/color';
import {
  buildBankImportPreview,
  summarizeBankImportPreview,
  type BankImportPreviewItem,
} from '../src/utils/bankImport';
import { interpolate } from '../src/utils/interpolate';
import { isPluggyPassportOwner } from '../src/utils/pluggyAccess';
import {
  buildRemainingInstallmentProjections,
  stripPluggyInstallmentCues,
} from '../src/utils/pluggyInstallments';
import {
  MAX_PLUGGY_ITEMS,
  PLUGGY_SYNC_RANGE_OPTIONS,
  computePluggyDateRange,
  getConsentDaysRemaining,
  isValidPluggyUuid,
  mapPluggyTransactionsToStatementResult,
  suggestCreditCardForPluggyAccount,
  type PluggyAccountSummary,
  type PluggyItemSummary,
  type PluggyRawTransaction,
  type PluggySyncRangeDays,
  type StoredPluggyItem,
} from '../src/utils/pluggyPassport';
import {
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  buildPluggyAccountsSnapshot,
  classifyPluggyTransaction,
  detectCrossAccountMirrorPairs,
  detectDuplicatePluggyItems,
  inferPluggyBankName,
  parsePluggyAccountsSnapshot,
  resolvePluggyCategoryHintToTagName,
  runWithConcurrency,
  type PluggyAccountsSnapshotV1,
  type PluggyTxClassification,
} from '../src/utils/pluggySmart';

type PreviewFilter = 'all' | 'new' | 'duplicates';
type PreviewMode = 'none' | 'single' | 'batch';

interface FetchedAccountBundle {
  account: PluggyAccountSummary;
  bankName: string;
  cardId: string | null;
  transactions: PluggyRawTransaction[];
  truncated: boolean;
}

interface SmartPreviewItem extends BankImportPreviewItem {
  accountId: string;
  inferredBankName: string;
  classification: PluggyTxClassification;
  isMirrorPair: boolean;
  isShielded: boolean;
}

const OUTFLOW_OPTIONS: ('daily' | 'expense')[] = ['daily', 'expense'];
const BATCH_FETCH_CONCURRENCY = 2;

function formatSyncTime(iso: string | null, language: 'pt' | 'en'): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat(language === 'pt' ? 'pt-BR' : 'en-US', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(dt);
  } catch {
    return iso.slice(0, 16);
  }
}

function snapshotToSyncedItems(snap: PluggyAccountsSnapshotV1): PluggyItemSummary[] {
  return snap.items.map((item) => ({
    id: item.id,
    status: item.status,
    executionStatus: item.executionStatus ?? null,
    connector: item.connectorName
      ? { id: 0, name: item.connectorName }
      : null,
    lastUpdatedAt: item.lastUpdatedAt ?? null,
    consentExpiresAt: item.consentExpiresAt ?? null,
  }));
}

function snapshotToAccounts(snap: PluggyAccountsSnapshotV1): PluggyAccountSummary[] {
  return snap.accounts.map((acc) => ({
    id: acc.id,
    itemId: acc.itemId,
    type: acc.type,
    subtype: acc.subtype ?? null,
    number: acc.number ?? null,
    name: acc.name,
    marketingName: acc.marketingName ?? null,
    balance: acc.balance,
    currencyCode: acc.currencyCode,
    updatedAt: acc.updatedAt ?? null,
    creditData: acc.creditData ?? null,
  }));
}

export default function PluggyPassportScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ accountId?: string | string[] }>();
  const requestedAccountId = useMemo(() => {
    const raw = Array.isArray(params.accountId) ? params.accountId[0] : params.accountId;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  }, [params.accountId]);
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { user, loading: authLoading, syncNow } = useAuth();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const { transactions: existingTransactions, tags, tagKeywords, creditCards } = useFinanceData();

  const isOwner = useMemo(() => isPluggyPassportOwner(user), [user]);

  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [serverDefaultItemIds, setServerDefaultItemIds] = useState<string[]>([]);
  const [guideOpen, setGuideOpen] = useState(false);

  const [storedItems, setStoredItems] = useState<StoredPluggyItem[]>([]);
  const [itemIdInput, setItemIdInput] = useState('');
  const [nicknameInput, setNicknameInput] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [syncedItems, setSyncedItems] = useState<PluggyItemSummary[]>([]);
  const [accounts, setAccounts] = useState<PluggyAccountSummary[]>([]);
  const [snapshot, setSnapshot] = useState<PluggyAccountsSnapshotV1 | null>(null);
  const [isShowingCachedSnapshot, setIsShowingCachedSnapshot] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);

  const [rangeDays, setRangeDays] = useState<PluggySyncRangeDays>(30);
  const [includePending, setIncludePending] = useState(false);
  const [defaultOutflowType, setDefaultOutflowType] = useState<'daily' | 'expense'>('daily');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('none');
  const [selectedAccount, setSelectedAccount] = useState<PluggyAccountSummary | null>(null);
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [fetchedBundles, setFetchedBundles] = useState<FetchedAccountBundle[]>([]);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchFailedCount, setBatchFailedCount] = useState(0);
  const [batchSkippedDupesCount, setBatchSkippedDupesCount] = useState(0);
  const [isBatchFetching, setIsBatchFetching] = useState(false);
  const [knownRefs, setKnownRefs] = useState<Record<string, string>>({});
  const [isFetchingTx, setIsFetchingTx] = useState(false);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('all');
  const [selectionOverrides, setSelectionOverrides] = useState<Record<string, boolean>>({});
  const [rowTypeOverrides, setRowTypeOverrides] = useState<
    Record<string, 'daily' | 'expense' | 'credit'>
  >({});
  const [expandFutureOverrides, setExpandFutureOverrides] = useState<Record<string, boolean>>({});
  const [isImporting, setIsImporting] = useState(false);
  const importingRef = useRef(false);
  const syncingRef = useRef(false);
  const fetchingRef = useRef(false);
  const autoSelectedAccountIdRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const isOwnerRef = useRef(isOwner);
  isOwnerRef.current = isOwner;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const dangerBase = isDark ? '#FB7185' : '#BE123C';
  const okBase = isDark ? '#34D399' : '#047857';
  const warnBase = isDark ? '#FBBF24' : '#B45309';

  const dangerColor = useMemo(
    () => ensureBadgeTextTone(dangerBase, colors.cardBg, isDark),
    [colors.cardBg, dangerBase, isDark],
  );
  const dangerBannerColor = useMemo(
    () => ensureBadgeTextTone(dangerBase, compositeHex(dangerBase, colors.cardBg, 0.1), isDark),
    [colors.cardBg, dangerBase, isDark],
  );
  const okColor = useMemo(
    () => ensureBadgeTextTone(okBase, colors.cardBg, isDark),
    [colors.cardBg, isDark, okBase],
  );
  const okPillColor = useMemo(
    () => ensureBadgeTextTone(okBase, compositeHex(okBase, colors.cardBg, 0.12), isDark),
    [colors.cardBg, isDark, okBase],
  );
  const warnColor = useMemo(
    () => ensureBadgeTextTone(warnBase, colors.cardBg, isDark),
    [colors.cardBg, isDark, warnBase],
  );
  const warnPillColor = useMemo(
    () =>
      ensureBadgeTextTone(
        warnBase,
        compositeHex(warnBase, isDark ? colors.cardBg : colors.surface, 0.14),
        isDark,
      ),
    [colors.cardBg, colors.surface, isDark, warnBase],
  );

  const formatError = useCallback(
    (err: unknown): string => {
      if (err instanceof PluggyServiceError) {
        if (err.code === 'missing_session') return t('pluggy.err_missing_session');
        if (err.code === 'forbidden') return t('pluggy.err_forbidden');
        if (err.code === 'not_configured') return t('pluggy.status_missing_hint');
        return err.message || t('pluggy.err_generic');
      }
      return t('pluggy.err_generic');
    },
    [t],
  );

  const persistSnapshot = useCallback(
    async (
      nextItems: readonly PluggyItemSummary[],
      nextAccounts: readonly PluggyAccountSummary[],
      nextStoredItems: readonly StoredPluggyItem[],
      nextSyncedAt: string,
    ) => {
      if (!isOwnerRef.current) return;
      const nextSnap = buildPluggyAccountsSnapshot(
        nextItems,
        nextAccounts,
        nextStoredItems,
        nextSyncedAt,
      );
      if (mountedRef.current) {
        setSnapshot(nextSnap);
      }
      try {
        await setConfigValue(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY, JSON.stringify(nextSnap));
      } catch {
        // Ignore non-fatal local snapshot cache write errors.
      }
    },
    [],
  );

  // Load local item IDs, offline cached accounts snapshot, and server status strictly for owner.
  useEffect(() => {
    if (authLoading || !isOwner) return;
    let cancelled = false;
    (async () => {
      try {
        const [localItems, refs, snapRows] = await Promise.all([
          loadStoredPluggyItems(),
          loadImportedStatementRefs(),
          db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY],
          ),
        ]);
        if (!cancelled) {
          setStoredItems(localItems);
          setKnownRefs(refs);
          const parsedSnap = parsePluggyAccountsSnapshot(snapRows[0]?.value);
          if (parsedSnap) {
            setSnapshot(parsedSnap);
            setSyncedItems((prev) => (prev.length > 0 ? prev : snapshotToSyncedItems(parsedSnap)));
            setAccounts((prev) => (prev.length > 0 ? prev : snapshotToAccounts(parsedSnap)));
            setLastSyncedAt((prev) => prev ?? parsedSnap.syncedAt);
            setIsShowingCachedSnapshot(true);
          }
        }
      } catch {
        // Ignore initial local read errors cleanly.
      }
      try {
        const status = await fetchPluggyStatus();
        if (!cancelled) {
          setServerConfigured(status.configured);
          setServerDefaultItemIds(status.defaultItemIds);
          setStatusError(null);
        }
      } catch (err) {
        if (!cancelled) {
          if (err instanceof PluggyServiceError && err.code === 'not_configured') {
            setServerConfigured(false);
          } else {
            setStatusError(formatError(err));
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, formatError, isOwner]);

  const duplicateInfo = useMemo(
    () => detectDuplicatePluggyItems(syncedItems, accounts),
    [accounts, syncedItems],
  );

  const duplicateItemSet = useMemo(
    () => new Set(duplicateInfo.duplicateItemIds.map((id) => id.toLowerCase())),
    [duplicateInfo.duplicateItemIds],
  );

  const inferredBankByItemId = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of storedItems) {
      const idLower = entry.itemId.toLowerCase();
      const synced = syncedItems.find((it) => it.id.toLowerCase() === idLower);
      const itemAccounts = accounts.filter((acc) => acc.itemId.toLowerCase() === idLower);
      map.set(idLower, inferPluggyBankName(synced, itemAccounts, entry.nickname));
    }
    return map;
  }, [accounts, storedItems, syncedItems]);

  const nonDuplicateAccounts = useMemo(
    () => accounts.filter((acc) => !duplicateItemSet.has(acc.itemId.toLowerCase())),
    [accounts, duplicateItemSet],
  );

  const activeTotals = useMemo(() => {
    if (snapshot) return snapshot;
    if (accounts.length === 0) return null;
    return buildPluggyAccountsSnapshot(
      syncedItems,
      accounts,
      storedItems,
      lastSyncedAt ?? new Date().toISOString(),
    );
  }, [accounts, lastSyncedAt, snapshot, storedItems, syncedItems]);

  const handleSyncAll = useCallback(
    async (itemsOverride?: StoredPluggyItem[]) => {
      if (!isOwner || syncingRef.current) return;
      const targetItems = itemsOverride ?? storedItems;
      const ids = targetItems.map((entry) => entry.itemId);
      if (ids.length === 0) return;

      syncingRef.current = true;
      setIsSyncing(true);
      setStatusError(null);
      try {
        const res = await syncPluggyItems(ids);
        if (!mountedRef.current || !isOwnerRef.current) return;
        setSyncedItems(res.items);
        setAccounts(res.accounts);
        setLastSyncedAt(res.syncedAt);
        setIsShowingCachedSnapshot(false);
        setServerConfigured(true);
        await persistSnapshot(res.items, res.accounts, targetItems, res.syncedAt);
      } catch (err) {
        if (mountedRef.current && isOwnerRef.current) {
          setStatusError(formatError(err));
        }
      } finally {
        syncingRef.current = false;
        if (mountedRef.current) {
          setIsSyncing(false);
        }
      }
    },
    [formatError, isOwner, persistSnapshot, storedItems],
  );

  const handleAddItem = useCallback(async () => {
    setFormError(null);
    const cleanedId = itemIdInput.trim().toLowerCase();
    if (!isValidPluggyUuid(cleanedId)) {
      setFormError(t('pluggy.invalid_uuid'));
      return;
    }
    if (storedItems.some((item) => item.itemId === cleanedId)) {
      setItemIdInput('');
      setNicknameInput('');
      return;
    }
    if (storedItems.length >= MAX_PLUGGY_ITEMS) {
      setFormError(t('pluggy.max_items'));
      return;
    }

    const nickname = nicknameInput.trim().slice(0, 48);
    const nextItems: StoredPluggyItem[] = [
      ...storedItems,
      nickname ? { itemId: cleanedId, nickname } : { itemId: cleanedId },
    ];
    setStoredItems(nextItems);
    setItemIdInput('');
    setNicknameInput('');
    await saveStoredPluggyItems(nextItems);
    if (serverConfigured) {
      void handleSyncAll(nextItems);
    }
  }, [handleSyncAll, itemIdInput, nicknameInput, serverConfigured, storedItems, t]);

  const handleRemoveItem = useCallback(
    async (itemId: string) => {
      const targetLower = itemId.toLowerCase();
      const nextItems = storedItems.filter((item) => item.itemId.toLowerCase() !== targetLower);
      const nextSyncedItems = syncedItems.filter((item) => item.id.toLowerCase() !== targetLower);
      const nextAccounts = accounts.filter((acc) => acc.itemId.toLowerCase() !== targetLower);

      setStoredItems(nextItems);
      setSyncedItems(nextSyncedItems);
      setAccounts(nextAccounts);

      if (selectedAccount && selectedAccount.itemId.toLowerCase() === targetLower) {
        setSelectedAccount(null);
        setPreviewMode('none');
        setFetchedBundles([]);
      } else {
        setFetchedBundles((prev) =>
          prev.filter((bundle) => bundle.account.itemId.toLowerCase() !== targetLower),
        );
      }

      await saveStoredPluggyItems(nextItems);
      await persistSnapshot(
        nextSyncedItems,
        nextAccounts,
        nextItems,
        lastSyncedAt ?? new Date().toISOString(),
      );
    },
    [accounts, lastSyncedAt, persistSnapshot, selectedAccount, storedItems, syncedItems],
  );

  const handleUseServerItems = useCallback(async () => {
    const existingIds = new Set(storedItems.map((entry) => entry.itemId));
    const merged: StoredPluggyItem[] = [...storedItems];
    for (const id of serverDefaultItemIds) {
      if (existingIds.has(id) || merged.length >= MAX_PLUGGY_ITEMS) continue;
      merged.push({ itemId: id });
      existingIds.add(id);
    }
    setStoredItems(merged);
    await saveStoredPluggyItems(merged);
    if (merged.length > 0 && serverConfigured) {
      void handleSyncAll(merged);
    }
  }, [handleSyncAll, serverConfigured, serverDefaultItemIds, storedItems]);

  const handlePullTransactions = useCallback(
    async (account: PluggyAccountSummary, overrideDays?: PluggySyncRangeDays) => {
      if (!isOwner || fetchingRef.current) return;
      const days = overrideDays ?? rangeDays;
      const { dateFrom, dateTo } = computePluggyDateRange(days);
      const suggestedCard = suggestCreditCardForPluggyAccount(account, creditCards);
      const bankName =
        inferredBankByItemId.get(account.itemId.toLowerCase()) ??
        inferPluggyBankName(null, [account]);

      fetchingRef.current = true;
      setPreviewMode('single');
      setSelectedAccount(account);
      setSelectedCardId(suggestedCard);
      setBatchFailedCount(0);
      setBatchSkippedDupesCount(0);
      setSelectionOverrides({});
      setRowTypeOverrides({});
      setExpandFutureOverrides({});
      setPreviewFilter('all');
      setIsFetchingTx(true);
      setStatusError(null);

      try {
        const [txRes, refs] = await Promise.all([
          fetchPluggyAccountTransactions({
            accountId: account.id,
            dateFrom,
            dateTo,
          }),
          loadImportedStatementRefs(),
        ]);
        if (!mountedRef.current || !isOwnerRef.current) return;
        setKnownRefs(refs);
        setFetchedBundles([
          {
            account,
            bankName,
            cardId: suggestedCard,
            transactions: txRes.transactions,
            truncated: txRes.truncated,
          },
        ]);
      } catch (err) {
        if (mountedRef.current && isOwnerRef.current) {
          setFetchedBundles([]);
          setStatusError(formatError(err));
        }
      } finally {
        fetchingRef.current = false;
        if (mountedRef.current) {
          setIsFetchingTx(false);
        }
      }
    },
    [creditCards, formatError, inferredBankByItemId, isOwner, rangeDays],
  );

  // Auto-select & pull transactions when deep-linked via /pluggy?accountId=<id> once accounts load.
  useEffect(() => {
    if (!requestedAccountId || !isOwner || authLoading || accounts.length === 0) return;
    if (autoSelectedAccountIdRef.current === requestedAccountId) return;
    const match = accounts.find(
      (acc) => acc.id.toLowerCase() === requestedAccountId.toLowerCase(),
    );
    if (!match) return;
    const timer = setTimeout(() => {
      if (autoSelectedAccountIdRef.current === requestedAccountId) return;
      autoSelectedAccountIdRef.current = requestedAccountId;
      void handlePullTransactions(match);
    }, 0);
    return () => clearTimeout(timer);
  }, [accounts, authLoading, handlePullTransactions, isOwner, requestedAccountId]);

  const handleBatchSyncAll = useCallback(
    async (overrideDays?: PluggySyncRangeDays) => {
      if (!isOwner || fetchingRef.current || nonDuplicateAccounts.length === 0) return;
      const days = overrideDays ?? rangeDays;
      const { dateFrom, dateTo } = computePluggyDateRange(days);

      fetchingRef.current = true;
      setPreviewMode('batch');
      setSelectedAccount(null);
      setSelectedCardId(null);
      setSelectionOverrides({});
      setRowTypeOverrides({});
      setExpandFutureOverrides({});
      setPreviewFilter('all');
      setBatchFailedCount(0);
      setBatchSkippedDupesCount(duplicateInfo.duplicateItemIds.length);
      setBatchProgress({ done: 0, total: nonDuplicateAccounts.length });
      setIsBatchFetching(true);
      setIsFetchingTx(true);
      setStatusError(null);

      try {
        const refs = await loadImportedStatementRefs();
        if (!mountedRef.current || !isOwnerRef.current) return;
        setKnownRefs(refs);

        let doneCount = 0;
        let failCount = 0;

        const results = await runWithConcurrency(
          nonDuplicateAccounts,
          BATCH_FETCH_CONCURRENCY,
          async (account): Promise<FetchedAccountBundle | null> => {
            if (!mountedRef.current || !isOwnerRef.current) return null;
            try {
              const txRes = await fetchPluggyAccountTransactions({
                accountId: account.id,
                dateFrom,
                dateTo,
              });
              const bankName =
                inferredBankByItemId.get(account.itemId.toLowerCase()) ??
                inferPluggyBankName(null, [account]);
              return {
                account,
                bankName,
                cardId: suggestCreditCardForPluggyAccount(account, creditCards),
                transactions: txRes.transactions,
                truncated: txRes.truncated,
              };
            } catch {
              failCount += 1;
              return null;
            } finally {
              doneCount += 1;
              if (mountedRef.current && isOwnerRef.current) {
                setBatchProgress({ done: doneCount, total: nonDuplicateAccounts.length });
              }
            }
          },
        );

        if (!mountedRef.current || !isOwnerRef.current) return;
        const validBundles = results.filter(
          (entry): entry is FetchedAccountBundle => entry !== null,
        );
        setFetchedBundles(validBundles);
        setBatchFailedCount(failCount);
        if (validBundles.length === 0 && failCount > 0) {
          setStatusError(t('pluggy.err_generic'));
        }
      } catch (err) {
        if (mountedRef.current && isOwnerRef.current) {
          setFetchedBundles([]);
          setStatusError(formatError(err));
        }
      } finally {
        fetchingRef.current = false;
        if (mountedRef.current) {
          setBatchProgress(null);
          setIsBatchFetching(false);
          setIsFetchingTx(false);
        }
      }
    },
    [
      creditCards,
      duplicateInfo.duplicateItemIds.length,
      formatError,
      inferredBankByItemId,
      isOwner,
      nonDuplicateAccounts,
      rangeDays,
      t,
    ],
  );

  const previewData = useMemo(() => {
    if (fetchedBundles.length === 0) {
      return {
        items: [] as SmartPreviewItem[],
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

    const draftItems: Omit<SmartPreviewItem, 'isMirrorPair' | 'isShielded'>[] = [];
    const seenExternalIdsAcrossBundles = new Set<string>();

    for (const bundle of fetchedBundles) {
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

    const finalItems: SmartPreviewItem[] = draftItems.map((row) => {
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
  }, [
    creditCards,
    defaultOutflowType,
    existingTransactions,
    expandFutureOverrides,
    fetchedBundles,
    includePending,
    knownRefs,
    previewMode,
    rowTypeOverrides,
    selectedCardId,
    selectionOverrides,
    tagKeywords,
    tags,
  ]);

  const previewItems = previewData.items;

  const summary = useMemo(
    () => summarizeBankImportPreview(previewItems, previewData.skippedCount),
    [previewData.skippedCount, previewItems],
  );

  const filteredPreview = useMemo(() => {
    if (previewFilter === 'new') return previewItems.filter((item) => !item.isDuplicate);
    if (previewFilter === 'duplicates') return previewItems.filter((item) => item.isDuplicate);
    return previewItems;
  }, [previewFilter, previewItems]);

  const handleToggleRow = useCallback((key: string, currentSelected: boolean) => {
    setSelectionOverrides((prev) => ({ ...prev, [key]: !currentSelected }));
  }, []);

  const handleSetRowType = useCallback(
    (key: string, nextType: 'daily' | 'expense' | 'credit') => {
      setRowTypeOverrides((prev) => ({ ...prev, [key]: nextType }));
    },
    [],
  );

  const handleToggleExpandFuture = useCallback((key: string, currentExpand: boolean) => {
    setExpandFutureOverrides((prev) => ({ ...prev, [key]: !currentExpand }));
  }, []);

  const handleSelectToggleAll = useCallback(() => {
    const next: Record<string, boolean> = {};
    if (summary.selectedCount > 0) {
      for (const item of previewItems) next[item.key] = false;
    } else {
      for (const item of previewItems) {
        next[item.key] = !item.isDuplicate && !item.isBillPayment && !item.isShielded;
      }
    }
    setSelectionOverrides(next);
  }, [previewItems, summary.selectedCount]);

  const handleUndoImport = useCallback(
    async (ids: string[]) => {
      try {
        await softDeleteTransactions(ids);
        if (user) void syncNow();
        showToast({ message: t('pluggy.toast_undone') });
      } catch {
        showToast({ message: t('common.error') });
      }
    },
    [syncNow, t, user],
  );

  const handleCommit = useCallback(async () => {
    if (importingRef.current) return;
    const selectedRows = previewItems.filter((item) => item.selected);
    if (selectedRows.length === 0) return;

    importingRef.current = true;
    setIsImporting(true);
    setStatusError(null);
    try {
      const result = await commitBankImport(
        selectedRows.map((item) => {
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
                  baseDescription:
                    stripPluggyInstallmentCues(item.description) || item.description,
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
        }),
        { userId: user?.id ?? null },
      );

      const updatedRefs = await loadImportedStatementRefs();
      setKnownRefs(updatedRefs);
      setSelectionOverrides({});
      setRowTypeOverrides({});
      setExpandFutureOverrides({});
      if (user) void syncNow();

      let msg: string;
      if (result.insertedCount > 0 && result.updatedCount > 0) {
        msg = interpolate(t('pluggy_inst.toast_imported_and_updated'), {
          inserted: result.insertedCount,
          updated: result.updatedCount,
        });
      } else if (result.updatedCount > 0) {
        msg =
          result.updatedCount === 1
            ? t('pluggy_inst.toast_updated_one')
            : interpolate(t('pluggy_inst.toast_updated'), { count: result.updatedCount });
      } else {
        msg =
          result.insertedCount === 1
            ? t('pluggy.toast_imported_one')
            : interpolate(t('pluggy.toast_imported'), { count: result.insertedCount });
      }

      if (result.insertedIds.length > 0) {
        showToast({
          message: msg,
          actionLabel: t('toast.undo'),
          durationMs: 7000,
          onAction: () => {
            void handleUndoImport(result.insertedIds);
          },
        });
      } else if (result.updatedCount > 0) {
        showToast({
          message: msg,
          durationMs: 5000,
        });
      }
    } catch {
      setStatusError(t('pluggy.err_generic'));
    } finally {
      importingRef.current = false;
      setIsImporting(false);
    }
  }, [existingTransactions, handleUndoImport, previewItems, syncNow, t, user]);

  // Strict owner gate before rendering any private UI.
  if (authLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.bg }]}>
        <ActivityIndicator color={colors.brand} />
      </View>
    );
  }

  if (!isOwner) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.bg, padding: 24 }]}>
        <View style={[styles.restrictedCard, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
          <Lock size={28} color={colors.textSecondary} />
          <Text style={[styles.restrictedTitle, { color: colors.textPrimary }]}>
            {t('pluggy.restricted_title')}
          </Text>
          <Text style={[styles.restrictedBody, { color: colors.textSecondary }]}>
            {t('pluggy.restricted_body')}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.replace('/')}
            style={[styles.primaryBtn, { backgroundColor: colors.brand }]}
          >
            <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
              {t('pluggy.back_home')}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const headerTopPad = Platform.OS === 'web' ? 16 : Math.max(insets.top, 12);
  const previewHeaderTitle =
    previewMode === 'batch'
      ? interpolate(t('pluggy_smart.batch_preview_title'), { count: fetchedBundles.length })
      : `${t('pluggy.preview_title')} · ${selectedAccount?.marketingName || selectedAccount?.name || ''}`;

  return (
    <View style={[styles.container, { backgroundColor: colors.surface }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: headerTopPad,
            backgroundColor: colors.bg,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/menu'))}
          style={styles.iconBtn}
        >
          <ArrowLeft size={22} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.headerTitleWrap}>
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
            {t('pluggy.title')}
          </Text>
          <Text style={[styles.headerSub, { color: colors.brandText }]} numberOfLines={1}>
            {t('pluggy.private_badge')}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('pluggy.sync_all')}
          disabled={isSyncing || storedItems.length === 0 || serverConfigured === false}
          onPress={() => void handleSyncAll()}
          style={[styles.iconBtn, { opacity: storedItems.length === 0 ? 0.4 : 1 }]}
        >
          {isSyncing ? (
            <ActivityIndicator size="small" color={colors.brandText} />
          ) : (
            <RefreshCw size={20} color={colors.textPrimary} />
          )}
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, 24) + 72 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {/* Server Status & Setup Guide */}
        <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
          <View style={styles.rowBetween}>
            <View style={styles.statusRow}>
              <View
                style={[
                  styles.statusDot,
                  {
                    backgroundColor:
                      serverConfigured === true
                        ? okBase
                        : serverConfigured === false
                          ? warnBase
                          : colors.textMuted,
                  },
                ]}
              />
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                {serverConfigured === true
                  ? t('pluggy.status_configured')
                  : serverConfigured === false
                    ? t('pluggy.status_missing')
                    : t('pluggy.title')}
              </Text>
            </View>
          </View>

          {serverConfigured === false ? (
            <Text style={[styles.helperText, { color: colors.textSecondary }]}>
              {t('pluggy.status_missing_hint')}
            </Text>
          ) : null}

          {statusError ? (
            <View
              style={[
                styles.errorBanner,
                { backgroundColor: hexToRgba(dangerBase, 0.1), borderColor: hexToRgba(dangerBase, 0.28) },
              ]}
            >
              <Text style={[styles.errorText, { color: dangerBannerColor }]}>{statusError}</Text>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            onPress={() => setGuideOpen((prev) => !prev)}
            style={[styles.disclosureBtn, { borderTopColor: colors.border }]}
          >
            <Text style={[styles.disclosureLabel, { color: colors.textSecondary }]}>
              {t('pluggy.guide_toggle')}
            </Text>
            {guideOpen ? (
              <ChevronUp size={18} color={colors.textSecondary} />
            ) : (
              <ChevronDown size={18} color={colors.textSecondary} />
            )}
          </Pressable>

          {guideOpen ? (
            <View style={styles.guideBody}>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>{t('pluggy.guide_step_1')}</Text>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>{t('pluggy.guide_step_2')}</Text>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>{t('pluggy.guide_step_3')}</Text>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>{t('pluggy.guide_step_4')}</Text>
              <Pressable
                accessibilityRole="link"
                onPress={() => void Linking.openURL('https://passport.pluggy.ai')}
                style={[styles.secondaryBtn, { borderColor: colors.border }]}
              >
                <ExternalLink size={16} color={colors.brandText} />
                <Text style={[styles.secondaryBtnText, { color: colors.brandText }]}>
                  {t('pluggy.open_passport')}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        {/* Deduplicated Balance Summary & 1-Tap Batch Sync */}
        {activeTotals && accounts.length > 0 ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                {t('pluggy_smart.totals_dedup_note')}
              </Text>
              {isShowingCachedSnapshot ? (
                <View
                  style={[
                    styles.pill,
                    {
                      backgroundColor: hexToRgba(warnBase, 0.14),
                      borderColor: hexToRgba(warnBase, 0.35),
                    },
                  ]}
                >
                  <Text style={[styles.pillText, { color: warnPillColor }]}>
                    {t('pluggy_smart.cached_snapshot_badge')}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={styles.totalsGrid}>
              <View style={[styles.totalBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                  {t('pluggy_smart.totals_bank')}
                </Text>
                <Text
                  style={[styles.totalValue, { color: colors.textPrimary }]}
                  accessibilityLabel={`${t('pluggy_smart.totals_bank')}, ${formatMoney(activeTotals.totalBankBalance, language)}`}
                >
                  {formatMoney(activeTotals.totalBankBalance, language)}
                </Text>
              </View>
              <View style={[styles.totalBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                  {t('pluggy_smart.totals_credit_owed')}
                </Text>
                <Text
                  style={[styles.totalValue, { color: colors.textPrimary }]}
                  accessibilityLabel={`${t('pluggy_smart.totals_credit_owed')}, ${formatMoney(activeTotals.totalCreditBalance, language)}`}
                >
                  {formatMoney(activeTotals.totalCreditBalance, language)}
                </Text>
              </View>
              <View style={[styles.totalBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                  {t('pluggy_smart.totals_credit_limit')}
                </Text>
                <Text
                  style={[styles.totalValue, { color: hideBalances ? colors.textPrimary : okColor }]}
                  accessibilityLabel={`${t('pluggy_smart.totals_credit_limit')}, ${formatMoney(activeTotals.totalAvailableCreditLimit, language)}`}
                >
                  {formatMoney(activeTotals.totalAvailableCreditLimit, language)}
                </Text>
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              disabled={isBatchFetching || isFetchingTx || nonDuplicateAccounts.length === 0 || serverConfigured === false}
              onPress={() => void handleBatchSyncAll()}
              style={[
                styles.primaryBtn,
                {
                  backgroundColor: colors.brand,
                  marginTop: 12,
                  opacity:
                    isBatchFetching || isFetchingTx || nonDuplicateAccounts.length === 0 || serverConfigured === false
                      ? 0.5
                      : 1,
                },
              ]}
            >
              {isBatchFetching ? (
                <ActivityIndicator size="small" color={colors.brandOn} />
              ) : (
                <Layers size={16} color={colors.brandOn} />
              )}
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {isBatchFetching && batchProgress
                  ? interpolate(t('pluggy_smart.batch_syncing'), {
                      done: batchProgress.done,
                      total: batchProgress.total,
                    })
                  : t('pluggy_smart.batch_sync_cta')}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* Connected Banks (Items) */}
        <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
            {t('pluggy.items_title')}
          </Text>
          <Text style={[styles.helperText, { color: colors.textSecondary }]}>
            {t('pluggy.items_hint')}
          </Text>

          {serverDefaultItemIds.length > 0 &&
          serverDefaultItemIds.some((id) => !storedItems.some((item) => item.itemId === id)) ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void handleUseServerItems()}
              style={[styles.secondaryBtn, { borderColor: colors.brand, marginTop: 8 }]}
            >
              <Plus size={16} color={colors.brandText} />
              <Text style={[styles.secondaryBtnText, { color: colors.brandText }]}>
                {interpolate(t('pluggy.use_server_items'), { count: serverDefaultItemIds.length })}
              </Text>
            </Pressable>
          ) : null}

          <View style={styles.formStack}>
            <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
              {t('pluggy.item_id_label')}
            </Text>
            <TextInput
              value={itemIdInput}
              onChangeText={(txt) => {
                setItemIdInput(txt);
                if (formError) setFormError(null);
              }}
              placeholder={t('pluggy.item_id_placeholder')}
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surface,
                  borderColor: formError ? dangerBase : colors.border,
                  color: colors.textPrimary,
                },
              ]}
            />

            <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
              {t('pluggy.item_name_label')}
            </Text>
            <TextInput
              value={nicknameInput}
              onChangeText={setNicknameInput}
              placeholder={t('pluggy.item_name_placeholder')}
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  color: colors.textPrimary,
                },
              ]}
            />

            {formError ? (
              <Text style={[styles.errorText, { color: dangerColor }]}>{formError}</Text>
            ) : null}

            <View style={styles.btnRow}>
              <Pressable
                accessibilityRole="button"
                onPress={() => void handleAddItem()}
                style={[styles.secondaryBtn, { borderColor: colors.border, flex: 1 }]}
              >
                <Plus size={16} color={colors.textPrimary} />
                <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                  {t('pluggy.add_item')}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={isSyncing || storedItems.length === 0 || serverConfigured === false}
                onPress={() => void handleSyncAll()}
                style={[
                  styles.primaryBtn,
                  {
                    backgroundColor: colors.brand,
                    flex: 1,
                    opacity: isSyncing || storedItems.length === 0 || serverConfigured === false ? 0.5 : 1,
                  },
                ]}
              >
                <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                  {isSyncing ? t('pluggy.syncing') : t('pluggy.sync_all')}
                </Text>
              </Pressable>
            </View>
          </View>

          {lastSyncedAt ? (
            <Text style={[styles.metaText, { color: colors.textMuted, marginTop: 10 }]}>
              {interpolate(t('pluggy.last_sync'), { time: formatSyncTime(lastSyncedAt, language) })}
            </Text>
          ) : null}

          {storedItems.length === 0 ? (
            <Text style={[styles.emptyText, { color: colors.textMuted }]}>
              {t('pluggy.empty_items')}
            </Text>
          ) : (
            <View style={styles.itemsList}>
              {storedItems.map((entry) => {
                const entryIdLower = entry.itemId.toLowerCase();
                const synced = syncedItems.find((it) => it.id.toLowerCase() === entryIdLower);
                const itemAccounts = accounts.filter(
                  (acc) => acc.itemId.toLowerCase() === entryIdLower,
                );
                const displayBankName =
                  inferredBankByItemId.get(entryIdLower) ??
                  inferPluggyBankName(synced, itemAccounts, entry.nickname);
                const rawConnectorName = synced?.connector?.name?.trim() || null;
                const showRawConnector =
                  rawConnectorName !== null &&
                  rawConnectorName.toLowerCase() !== displayBankName.toLowerCase();
                const isDuplicateItem = Object.prototype.hasOwnProperty.call(
                  duplicateInfo.duplicateOfMap,
                  entryIdLower,
                );

                const consentDays = getConsentDaysRemaining(synced?.consentExpiresAt);
                const isExpired =
                  synced?.executionStatus === 'USER_AUTHORIZATION_EXPIRED' ||
                  synced?.error?.code === 'USER_AUTHORIZATION_EXPIRED';
                const statusColor = isExpired
                  ? dangerColor
                  : synced?.status === 'UPDATED'
                    ? okColor
                    : synced
                      ? warnColor
                      : colors.textMuted;
                const statusLabel = isExpired
                  ? t('pluggy.item_status_expired')
                  : synced?.status === 'UPDATED'
                    ? t('pluggy.item_status_updated')
                    : synced
                      ? t('pluggy.item_status_error')
                      : `${entry.itemId.slice(0, 8)}...`;

                return (
                  <View
                    key={entry.itemId}
                    style={[
                      styles.itemBlock,
                      {
                        backgroundColor: colors.surface,
                        borderColor: isDuplicateItem ? hexToRgba(warnBase, 0.5) : colors.border,
                        opacity: isDuplicateItem ? 0.85 : 1,
                      },
                    ]}
                  >
                    <View style={styles.rowBetween}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={styles.titleRow}>
                          <Text style={[styles.itemName, { color: colors.textPrimary }]} numberOfLines={1}>
                            {displayBankName}
                          </Text>
                          {isDuplicateItem ? (
                            <View
                              style={[
                                styles.pill,
                                {
                                  backgroundColor: hexToRgba(warnBase, 0.14),
                                  borderColor: hexToRgba(warnBase, 0.35),
                                },
                              ]}
                            >
                              <AlertTriangle size={11} color={warnPillColor} />
                              <Text style={[styles.pillText, { color: warnPillColor }]}>
                                {t('pluggy_smart.duplicate_badge')}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                        {showRawConnector ? (
                          <Text style={[styles.connectorCaption, { color: colors.textMuted }]} numberOfLines={1}>
                            {rawConnectorName}
                          </Text>
                        ) : null}
                        <Text style={[styles.itemMeta, { color: statusColor }]}>
                          {statusLabel}
                          {consentDays !== null && consentDays <= 30 && consentDays > 0
                            ? ` · ${interpolate(t('pluggy.consent_expiring'), { days: consentDays })}`
                            : ''}
                        </Text>
                        {isDuplicateItem ? (
                          <Text style={[styles.metaText, { color: warnColor, marginTop: 2 }]}>
                            {t('pluggy_smart.duplicate_hint')}
                          </Text>
                        ) : null}
                      </View>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t('pluggy.remove_item')}
                        onPress={() => void handleRemoveItem(entry.itemId)}
                        style={styles.iconBtn}
                      >
                        <Trash2 size={18} color={colors.textMuted} />
                      </Pressable>
                    </View>

                    {itemAccounts.length > 0 ? (
                      <View style={styles.accountsList}>
                        {itemAccounts.map((acc) => {
                          const isCredit = acc.type === 'CREDIT';
                          const accTypeLabel = isCredit
                            ? t('pluggy.account_credit')
                            : acc.subtype === 'SAVINGS_ACCOUNT'
                              ? t('pluggy.account_savings')
                              : t('pluggy.account_checking');
                          const maskedBalance = formatMoney(acc.balance, language);
                          const isSelected =
                            previewMode === 'single' && selectedAccount?.id === acc.id;

                          return (
                            <View
                              key={acc.id}
                              style={[
                                styles.accountRow,
                                {
                                  backgroundColor: colors.cardBg,
                                  borderColor: isSelected ? colors.brand : colors.border,
                                },
                              ]}
                            >
                              <View style={styles.accountHeader}>
                                {isCredit ? (
                                  <CardIcon size={18} color={colors.brandText} />
                                ) : (
                                  <Landmark size={18} color={colors.brandText} />
                                )}
                                <View style={{ flex: 1, minWidth: 0 }}>
                                  <Text
                                    style={[styles.accountName, { color: colors.textPrimary }]}
                                    numberOfLines={1}
                                  >
                                    {acc.marketingName || acc.name}
                                  </Text>
                                  <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                                    {accTypeLabel}
                                    {acc.number ? ` · ${acc.number}` : ''}
                                  </Text>
                                </View>
                                <Text
                                  style={[styles.accountBalance, { color: colors.textPrimary }]}
                                  accessibilityLabel={`${acc.marketingName || acc.name}, ${maskedBalance}`}
                                >
                                  {maskedBalance}
                                </Text>
                              </View>
                              {isCredit && typeof acc.creditData?.availableCreditLimit === 'number' ? (
                                <Text style={[styles.metaText, { color: colors.textMuted }]}>
                                  {interpolate(t('pluggy.credit_limit'), {
                                    value: formatMoney(acc.creditData.availableCreditLimit, language),
                                  })}
                                </Text>
                              ) : null}
                              <Pressable
                                accessibilityRole="button"
                                disabled={isFetchingTx || isBatchFetching}
                                onPress={() => void handlePullTransactions(acc)}
                                style={[
                                  styles.secondaryBtn,
                                  { borderColor: isSelected ? colors.brand : colors.border, marginTop: 8 },
                                ]}
                              >
                                <Text
                                  style={[
                                    styles.secondaryBtnText,
                                    { color: isSelected ? colors.brandText : colors.textPrimary },
                                  ]}
                                >
                                  {isFetchingTx && isSelected
                                    ? t('pluggy.fetching_tx')
                                    : t('pluggy.fetch_transactions')}
                                </Text>
                              </Pressable>
                            </View>
                          );
                        })}
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          )}
        </View>

        {/* Transaction Import Preview (Single or Unified Batch) */}
        {previewMode !== 'none' ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {previewHeaderTitle}
            </Text>

            {previewMode === 'batch' && batchSkippedDupesCount > 0 ? (
              <Text style={[styles.metaText, { color: warnColor, marginTop: 6 }]}>
                {interpolate(t('pluggy_smart.batch_skipped_dupes'), {
                  count: batchSkippedDupesCount,
                })}
              </Text>
            ) : null}

            {previewMode === 'batch' && batchFailedCount > 0 ? (
              <Text style={[styles.metaText, { color: dangerColor, marginTop: 4 }]}>
                {interpolate(t('pluggy_smart.batch_partial_error'), {
                  count: batchFailedCount,
                })}
              </Text>
            ) : null}

            {previewData.shieldedCount > 0 ? (
              <View style={[styles.noticeRow, { marginTop: 8 }]}>
                <ShieldCheck size={14} color={colors.brandText} />
                <Text style={[styles.metaText, { color: colors.brandText }]}>
                  {interpolate(t('pluggy_smart.shield_summary'), {
                    count: previewData.shieldedCount,
                  })}
                </Text>
              </View>
            ) : null}

            {previewData.feeAlertCount > 0 ? (
              <View style={[styles.noticeRow, { marginTop: 4 }]}>
                <AlertTriangle size={14} color={hideBalances ? colors.textSecondary : warnColor} />
                <Text style={[styles.metaText, { color: hideBalances ? colors.textSecondary : warnColor }]}>
                  {interpolate(t('pluggy_smart.fee_summary'), {
                    count: previewData.feeAlertCount,
                  })}
                </Text>
              </View>
            ) : null}

            <View style={styles.chipSection}>
              <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
                {t('pluggy.range_label')}
              </Text>
              <View style={styles.chipRow}>
                {PLUGGY_SYNC_RANGE_OPTIONS.map((days) => {
                  const active = rangeDays === days;
                  return (
                    <Pressable
                      key={days}
                      accessibilityRole="button"
                      disabled={isBatchFetching || isFetchingTx}
                      onPress={() => {
                        if (fetchingRef.current) return;
                        setRangeDays(days);
                        if (previewMode === 'batch') {
                          void handleBatchSyncAll(days);
                        } else if (selectedAccount) {
                          void handlePullTransactions(selectedAccount, days);
                        }
                      }}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: active ? colors.brand : colors.surface,
                          borderColor: active ? colors.brand : colors.border,
                          opacity: isBatchFetching || isFetchingTx ? 0.6 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.chipText,
                          { color: active ? colors.brandOn : colors.textPrimary },
                        ]}
                      >
                        {`${days}d`}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setIncludePending((prev) => !prev)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: includePending ? colors.brandSoft : colors.surface,
                      borderColor: includePending ? colors.brand : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      { color: includePending ? colors.brandText : colors.textSecondary },
                    ]}
                  >
                    {t('pluggy.include_pending')}
                  </Text>
                </Pressable>
              </View>
            </View>

            {previewMode === 'batch' || selectedAccount?.type === 'BANK' ? (
              <View style={styles.chipSection}>
                <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
                  {t('pluggy.default_outflow')}
                </Text>
                <View style={styles.chipRow}>
                  {OUTFLOW_OPTIONS.map((opt) => {
                    const active = defaultOutflowType === opt;
                    return (
                      <Pressable
                        key={opt}
                        accessibilityRole="button"
                        onPress={() => setDefaultOutflowType(opt)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: active ? colors.brandSoft : colors.surface,
                            borderColor: active ? colors.brand : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            { color: active ? colors.brandText : colors.textSecondary },
                          ]}
                        >
                          {opt === 'daily' ? t('type.daily') : t('type.expense')}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : creditCards.length > 0 ? (
              <View style={styles.chipSection}>
                <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
                  {t('pluggy.card_target')}
                </Text>
                <View style={styles.chipRow}>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setSelectedCardId(null)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: selectedCardId === null ? colors.brandSoft : colors.surface,
                        borderColor: selectedCardId === null ? colors.brand : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        { color: selectedCardId === null ? colors.brandText : colors.textSecondary },
                      ]}
                    >
                      {t('pluggy.no_card')}
                    </Text>
                  </Pressable>
                  {creditCards.map((card) => {
                    const active = selectedCardId === card.id;
                    return (
                      <Pressable
                        key={card.id}
                        accessibilityRole="button"
                        onPress={() => setSelectedCardId(card.id)}
                        style={[
                          styles.chip,
                          {
                            backgroundColor: active ? colors.brandSoft : colors.surface,
                            borderColor: active ? colors.brand : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.chipText,
                            { color: active ? colors.brandText : colors.textSecondary },
                          ]}
                        >
                          {card.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {previewData.truncated ? (
              <Text style={[styles.metaText, { color: warnColor, marginTop: 8 }]}>
                {t('pluggy.truncated_notice')}
              </Text>
            ) : null}

            {previewData.pendingSkippedCount > 0 ? (
              <Text style={[styles.metaText, { color: colors.textMuted, marginTop: 4 }]}>
                {interpolate(t('pluggy.pending_skipped'), {
                  count: previewData.pendingSkippedCount,
                })}
              </Text>
            ) : null}

            <View style={[styles.chipRow, { marginTop: 12 }]}>
              {([
                ['all', interpolate(t('pluggy.filter_all'), { count: summary.totalParsed })],
                ['new', interpolate(t('pluggy.filter_new'), { count: summary.newCount })],
                ['duplicates', interpolate(t('pluggy.filter_dupes'), { count: summary.duplicateCount })],
              ] as const).map(([key, label]) => {
                const active = previewFilter === key;
                return (
                  <Pressable
                    key={key}
                    accessibilityRole="button"
                    onPress={() => setPreviewFilter(key)}
                    style={[
                      styles.chip,
                      {
                        backgroundColor: active ? colors.brandSoft : colors.surface,
                        borderColor: active ? colors.brand : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        { color: active ? colors.brandText : colors.textSecondary },
                      ]}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                accessibilityRole="button"
                onPress={handleSelectToggleAll}
                style={[styles.chip, { backgroundColor: colors.surface, borderColor: colors.border }]}
              >
                <Text style={[styles.chipText, { color: colors.textPrimary }]}>
                  {summary.selectedCount > 0
                    ? t('pluggy.clear_selection')
                    : t('pluggy.select_new')}
                </Text>
              </Pressable>
            </View>

            {isFetchingTx ? (
              <View style={{ paddingVertical: 28, alignItems: 'center' }}>
                <ActivityIndicator color={colors.brand} />
              </View>
            ) : filteredPreview.length === 0 ? (
              <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                {t('pluggy.no_transactions')}
              </Text>
            ) : (
              <View style={styles.previewList}>
                {filteredPreview.map((item) => {
                  const amountText = formatMoney(item.amount, language);
                  const signedAmountText = hideBalances
                    ? amountText
                    : `${item.direction === 'inflow' ? '+' : '-'}${amountText}`;
                  const amountColor = hideBalances
                    ? colors.textPrimary
                    : item.direction === 'inflow'
                      ? okColor
                      : colors.textPrimary;
                  const tagTone = item.tagColor
                    ? ensureBadgeTextTone(item.tagColor, colors.cardBg, isDark)
                    : colors.textSecondary;
                  const feeLabel =
                    item.classification.feeKind === 'iof'
                      ? t('pluggy_smart.badge_fee_iof')
                      : item.classification.feeKind === 'overdraft'
                        ? t('pluggy_smart.badge_fee_overdraft')
                        : item.classification.feeKind === 'tarifa'
                          ? t('pluggy_smart.badge_fee_tarifa')
                          : null;

                  const hasInstallment =
                    typeof item.installmentNumber === 'number' &&
                    typeof item.totalInstallments === 'number' &&
                    item.totalInstallments >= 2;
                  const remainingInstallments = hasInstallment
                    ? Math.max(0, (item.totalInstallments as number) - (item.installmentNumber as number))
                    : 0;
                  const canProjectFuture = hasInstallment && remainingInstallments > 0;
                  const isReconciling = Boolean(item.reconcileTargetId);
                  const installmentBadgeLabel = hasInstallment
                    ? canProjectFuture && item.expandFutureInstallments
                      ? interpolate(t('pluggy_inst.badge_installment_with_future'), {
                          current: item.installmentNumber as number,
                          total: item.totalInstallments as number,
                          remaining: remainingInstallments,
                        })
                      : interpolate(t('pluggy_inst.badge_installment'), {
                          current: item.installmentNumber as number,
                          total: item.totalInstallments as number,
                        })
                    : null;
                  const showOutflowSwitcher = item.direction === 'outflow' && !item.isBillPayment;
                  const hasAnyBadge = Boolean(
                    installmentBadgeLabel ||
                      isReconciling ||
                      item.classification.isSamePersonTransfer ||
                      item.isMirrorPair ||
                      feeLabel ||
                      item.classification.isYieldOrRedemption,
                  );

                  return (
                    <View
                      key={item.key}
                      style={[
                        styles.previewRowWrap,
                        {
                          borderBottomColor: colors.border,
                          opacity: item.isDuplicate || item.isShielded ? 0.84 : 1,
                        },
                      ]}
                    >
                      <Pressable
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: item.selected }}
                        accessibilityLabel={`${item.description}, ${signedAmountText}`}
                        onPress={() => handleToggleRow(item.key, item.selected)}
                        style={styles.previewRow}
                      >
                        <View
                          style={[
                            styles.checkbox,
                            {
                              backgroundColor: item.selected ? colors.brand : 'transparent',
                              borderColor: item.selected ? colors.brand : colors.border,
                            },
                          ]}
                        >
                          {item.selected ? <Check size={14} color={colors.brandOn} /> : null}
                        </View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text
                            style={[styles.previewDesc, { color: colors.textPrimary }]}
                            numberOfLines={2}
                          >
                            {item.description}
                          </Text>
                          <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                            {item.dateYmd}
                            {previewMode === 'batch' ? ` · ${item.inferredBankName}` : ''}
                            {item.tagName ? ' · ' : ''}
                            {item.tagName ? (
                              <Text style={{ color: tagTone, fontWeight: '600' }}>
                                {item.tagName}
                              </Text>
                            ) : null}
                            {item.isDuplicate ? ` · ${t('pluggy.badge_duplicate')}` : ''}
                            {item.isBillPayment ? ` · ${t('pluggy.badge_bill_payment')}` : ''}
                          </Text>
                          {hasAnyBadge ? (
                            <View style={styles.badgeRow}>
                              {installmentBadgeLabel ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: colors.brandSoft,
                                      borderColor: hexToRgba(colors.brand, 0.35),
                                    },
                                  ]}
                                >
                                  <CalendarClock size={11} color={colors.brandText} />
                                  <Text style={[styles.pillText, { color: colors.brandText }]}>
                                    {installmentBadgeLabel}
                                  </Text>
                                </View>
                              ) : null}
                              {isReconciling ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: hexToRgba(okBase, 0.12),
                                      borderColor: hexToRgba(okBase, 0.32),
                                    },
                                  ]}
                                >
                                  <Check size={11} color={okPillColor} />
                                  <Text style={[styles.pillText, { color: okPillColor }]}>
                                    {t('pluggy_inst.badge_reconcile')}
                                  </Text>
                                </View>
                              ) : null}
                              {item.classification.isSamePersonTransfer ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: colors.brandSoft,
                                      borderColor: hexToRgba(colors.brand, 0.35),
                                    },
                                  ]}
                                >
                                  <ShieldCheck size={11} color={colors.brandText} />
                                  <Text style={[styles.pillText, { color: colors.brandText }]}>
                                    {t('pluggy_smart.badge_self_transfer')}
                                  </Text>
                                </View>
                              ) : null}
                              {item.isMirrorPair ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: colors.brandSoft,
                                      borderColor: hexToRgba(colors.brand, 0.35),
                                    },
                                  ]}
                                >
                                  <ShieldCheck size={11} color={colors.brandText} />
                                  <Text style={[styles.pillText, { color: colors.brandText }]}>
                                    {t('pluggy_smart.badge_mirror')}
                                  </Text>
                                </View>
                              ) : null}
                              {feeLabel ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: hideBalances
                                        ? colors.surface
                                        : hexToRgba(warnBase, 0.14),
                                      borderColor: hideBalances
                                        ? colors.border
                                        : hexToRgba(warnBase, 0.35),
                                    },
                                  ]}
                                >
                                  <AlertTriangle
                                    size={11}
                                    color={hideBalances ? colors.textSecondary : warnPillColor}
                                  />
                                  <Text
                                    style={[
                                      styles.pillText,
                                      { color: hideBalances ? colors.textSecondary : warnPillColor },
                                    ]}
                                  >
                                    {feeLabel}
                                  </Text>
                                </View>
                              ) : null}
                              {item.classification.isYieldOrRedemption ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: hideBalances
                                        ? colors.surface
                                        : hexToRgba(okBase, 0.12),
                                      borderColor: hideBalances
                                        ? colors.border
                                        : hexToRgba(okBase, 0.3),
                                    },
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.pillText,
                                      { color: hideBalances ? colors.textSecondary : okPillColor },
                                    ]}
                                  >
                                    {t('pluggy_smart.badge_yield')}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                          ) : null}
                        </View>
                        <Text
                          style={[styles.previewAmount, { color: amountColor }]}
                          accessibilityLabel={`${item.description}, ${signedAmountText}`}
                        >
                          {signedAmountText}
                        </Text>
                      </Pressable>

                      {showOutflowSwitcher || canProjectFuture ? (
                        <View style={styles.rowControls}>
                          {showOutflowSwitcher
                            ? (
                                [
                                  ['daily', t('pluggy_inst.type_debit_daily')],
                                  ['expense', t('pluggy_inst.type_debit_expense')],
                                  ['credit', t('pluggy_inst.type_credit')],
                                ] as const
                              ).map(([typeOpt, label]) => {
                                const active = item.type === typeOpt;
                                return (
                                  <Pressable
                                    key={typeOpt}
                                    accessibilityRole="radio"
                                    accessibilityState={{ selected: active }}
                                    accessibilityLabel={interpolate(
                                      t('pluggy_inst.type_switch_a11y'),
                                      { type: label },
                                    )}
                                    onPress={() => handleSetRowType(item.key, typeOpt)}
                                    style={[
                                      styles.rowControlChip,
                                      {
                                        backgroundColor: active ? colors.brandSoft : colors.surface,
                                        borderColor: active ? colors.brand : colors.border,
                                      },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.rowControlChipText,
                                        { color: active ? colors.brandText : colors.textSecondary },
                                      ]}
                                    >
                                      {label}
                                    </Text>
                                  </Pressable>
                                );
                              })
                            : null}

                          {canProjectFuture ? (
                            <Pressable
                              accessibilityRole="switch"
                              accessibilityState={{ checked: Boolean(item.expandFutureInstallments) }}
                              accessibilityLabel={t('pluggy_inst.toggle_project_future')}
                              onPress={() =>
                                handleToggleExpandFuture(
                                  item.key,
                                  Boolean(item.expandFutureInstallments),
                                )
                              }
                              style={[
                                styles.rowControlChip,
                                {
                                  backgroundColor: item.expandFutureInstallments
                                    ? colors.brandSoft
                                    : colors.surface,
                                  borderColor: item.expandFutureInstallments
                                    ? colors.brand
                                    : colors.border,
                                },
                              ]}
                            >
                              <CalendarClock
                                size={13}
                                color={
                                  item.expandFutureInstallments
                                    ? colors.brandText
                                    : colors.textSecondary
                                }
                              />
                              <Text
                                style={[
                                  styles.rowControlChipText,
                                  {
                                    color: item.expandFutureInstallments
                                      ? colors.brandText
                                      : colors.textSecondary,
                                  },
                                ]}
                              >
                                {t('pluggy_inst.toggle_project_future')}
                              </Text>
                            </Pressable>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}

            <Pressable
              accessibilityRole="button"
              disabled={isImporting || summary.selectedCount === 0}
              onPress={() => void handleCommit()}
              style={[
                styles.primaryBtn,
                {
                  backgroundColor: colors.brand,
                  marginTop: 16,
                  opacity: isImporting || summary.selectedCount === 0 ? 0.45 : 1,
                },
              ]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {summary.selectedCount === 1
                  ? t('pluggy.import_cta_one')
                  : interpolate(t('pluggy.import_cta'), { count: summary.selectedCount })}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  restrictedCard: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  restrictedTitle: { fontSize: 18, fontWeight: '700' },
  restrictedBody: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  headerTitleWrap: { flex: 1, minWidth: 0 },
  headerTitle: { fontSize: 18, fontWeight: '700', lineHeight: 22 },
  headerSub: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  iconBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  scrollContent: {
    padding: 16,
    gap: 16,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  card: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
  },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  helperText: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  metaText: { fontSize: 12, lineHeight: 17 },
  connectorCaption: { fontSize: 11, lineHeight: 15, marginTop: 1 },
  rowBetween: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    flexWrap: 'wrap',
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  noticeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 },
  statusDot: { width: 10, height: 10, borderRadius: 5 },
  errorBanner: {
    marginTop: 12,
    padding: 12,
    borderRadius: 10,
    borderWidth: 1,
  },
  errorText: { fontSize: 13, lineHeight: 18 },
  disclosureBtn: {
    marginTop: 12,
    paddingTop: 12,
    minHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  disclosureLabel: { fontSize: 13, fontWeight: '600' },
  guideBody: { gap: 6, marginTop: 6 },
  guideStep: { fontSize: 13, lineHeight: 19 },
  totalsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  totalBox: {
    flex: 1,
    minWidth: 120,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
    gap: 2,
  },
  totalValue: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  formStack: { gap: 8, marginTop: 12 },
  inputLabel: { fontSize: 12, fontWeight: '600', marginTop: 4 },
  input: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 6, flexWrap: 'wrap' },
  primaryBtn: {
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 8,
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
  secondaryBtn: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '600' },
  emptyText: { fontSize: 13, lineHeight: 19, paddingVertical: 14 },
  itemsList: { gap: 12, marginTop: 14 },
  itemBlock: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 10,
  },
  itemName: { fontSize: 15, fontWeight: '700' },
  itemMeta: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  accountsList: { gap: 8 },
  accountRow: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 12,
  },
  accountHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  accountName: { fontSize: 14, fontWeight: '600' },
  accountBalance: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 0 },
  chipSection: { marginTop: 12, gap: 6 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 12, fontWeight: '600' },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 5,
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  previewList: { marginTop: 10 },
  previewRowWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 6,
  },
  previewRow: {
    minHeight: 54,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  rowControls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    paddingLeft: 32,
    paddingBottom: 6,
  },
  rowControlChip: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  rowControlChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewDesc: { fontSize: 14, fontWeight: '600', lineHeight: 19 },
  previewAmount: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'], flexShrink: 0 },
});
