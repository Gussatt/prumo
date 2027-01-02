import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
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
  Repeat,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react-native';
import * as Crypto from 'expo-crypto';
import { db, nowIso, setConfigValue, useConfigValue } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import type { TranslationKey } from '../src/context/translations';
import { softDeleteTransactions } from '../src/hooks/useTransaction';
import {
  commitBankImport,
  loadImportedStatementRefs,
  rollbackBankImportRollovers,
  type RolledOverRecurringSnapshot,
} from '../src/services/bankImportCommit';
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
import { summarizeBankImportPreview } from '../src/utils/bankImport';
import { toDateKey, toLocalNoonIso } from '../src/utils/dateKey';
import {
  CREDIT_CARD_LIMITS_CONFIG_KEY,
  parseCardLimitsConfig,
  serializeCardLimitsConfig,
} from '../src/utils/creditCardCycle';
import { interpolate } from '../src/utils/interpolate';
import { isPluggyPassportOwner } from '../src/utils/pluggyAccess';
import { computeBankParityAudit } from '../src/utils/pluggyParity';
import {
  buildPluggyBatchPreview,
  buildPluggyCommitPayload,
  type PluggyFetchedAccountBundle as FetchedAccountBundle,
  type PluggySmartPreviewItem as SmartPreviewItem,
} from '../src/utils/pluggyAutoImport';
import {
  PLUGGY_AUTO_SYNC_ENABLED_KEY,
  PLUGGY_AUTO_SYNC_INTERVAL_KEY,
  PLUGGY_AUTO_SYNC_INTERVAL_OPTIONS,
  PLUGGY_AUTO_SYNC_LAST_AT_KEY,
  PLUGGY_AUTO_SYNC_LAST_SUMMARY_KEY,
  computeNextPluggyAutoSyncIso,
  parsePluggyAutoSyncEnabled,
  parsePluggyAutoSyncIntervalHours,
  parsePluggyAutoSyncSummary,
  type PluggyAutoSyncIntervalHours,
} from '../src/utils/pluggyAutoSync';
import {
  type DetectedRecurringBillSummary,
  type RecurringBillCategory,
} from '../src/utils/recurringBillClassifier';
import {
  DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
  parseDismissedSubscriptionsConfig,
  serializeDismissedSubscriptionsConfig,
} from '../src/utils/subscriptionDetector';
import {
  MAX_PLUGGY_ITEMS,
  PLUGGY_SYNC_RANGE_OPTIONS,
  computePluggyDateRange,
  getConsentDaysRemaining,
  isValidPluggyUuid,
  suggestCreditCardForPluggyAccount,
  type PluggyAccountSummary,
  type PluggyItemSummary,
  type PluggySyncRangeDays,
  type StoredPluggyItem,
} from '../src/utils/pluggyPassport';
import {
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  buildPluggyAccountsSnapshot,
  detectDuplicatePluggyItems,
  inferPluggyBankName,
  parsePluggyAccountsSnapshot,
  runWithConcurrency,
  type PluggyAccountsSnapshotV1,
} from '../src/utils/pluggySmart';

const BILL_CAT_KEY_MAP: Record<RecurringBillCategory, TranslationKey> = {
  water: 'bills_smart.cat_water',
  electricity: 'bills_smart.cat_electricity',
  gas: 'bills_smart.cat_gas',
  telecom: 'bills_smart.cat_telecom',
  housing: 'bills_smart.cat_housing',
  health: 'bills_smart.cat_health',
  subscription: 'bills_smart.cat_subscription',
  recurring_other: 'bills_smart.cat_recurring_other',
};

const ACTIVATE_RECURRING_SQL =
  "UPDATE transactions SET is_recurring = 1, recurring_frequency = 'monthly', recurring_indefinite = 1, recurring_count = NULL, type = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL";
const RESTORE_TX_META_SQL =
  'UPDATE transactions SET is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, type = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL';
const READ_TX_META_SQL =
  'SELECT id, type, is_recurring, recurring_frequency, recurring_indefinite AS raw_indefinite, recurring_count AS raw_count FROM transactions WHERE id = ? AND deleted_at IS NULL';

type PreviewFilter = 'all' | 'new' | 'duplicates';
type PreviewMode = 'none' | 'single' | 'batch';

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

  const rawAutoSyncEnabled = useConfigValue(PLUGGY_AUTO_SYNC_ENABLED_KEY, '1');
  const rawAutoSyncInterval = useConfigValue(PLUGGY_AUTO_SYNC_INTERVAL_KEY, '4');
  const rawAutoSyncLastAt = useConfigValue(PLUGGY_AUTO_SYNC_LAST_AT_KEY, '');
  const rawAutoSyncSummary = useConfigValue(PLUGGY_AUTO_SYNC_LAST_SUMMARY_KEY, '');
  const rawDismissedSubs = useConfigValue(DISMISSED_SUBSCRIPTIONS_CONFIG_KEY, '[]');
  const rawLimitsConfig = useConfigValue(CREDIT_CARD_LIMITS_CONFIG_KEY, '{}');

  const creditCardLimits = useMemo(
    () => parseCardLimitsConfig(rawLimitsConfig),
    [rawLimitsConfig],
  );
  const [isAligningParity, setIsAligningParity] = useState(false);
  const aligningParityRef = useRef(false);

  const autoSyncEnabled = useMemo(
    () => parsePluggyAutoSyncEnabled(rawAutoSyncEnabled),
    [rawAutoSyncEnabled],
  );
  const autoSyncInterval = useMemo(
    () => parsePluggyAutoSyncIntervalHours(rawAutoSyncInterval),
    [rawAutoSyncInterval],
  );
  const autoSyncSummary = useMemo(
    () => parsePluggyAutoSyncSummary(rawAutoSyncSummary),
    [rawAutoSyncSummary],
  );
  const nextAutoSyncIso = useMemo(
    () =>
      autoSyncEnabled
        ? computeNextPluggyAutoSyncIso(rawAutoSyncLastAt || null, autoSyncInterval)
        : null,
    [autoSyncEnabled, autoSyncInterval, rawAutoSyncLastAt],
  );
  const dismissedRecurringKeys = useMemo(
    () => parseDismissedSubscriptionsConfig(rawDismissedSubs),
    [rawDismissedSubs],
  );

  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [serverDefaultItemIds, setServerDefaultItemIds] = useState<string[]>([]);
  const [guideOpen, setGuideOpen] = useState(false);
  const [connectionsExpandedOverride, setConnectionsExpandedOverride] = useState<boolean | null>(
    null,
  );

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

  const [rangeDays, setRangeDays] = useState<PluggySyncRangeDays>(90);
  const [includePending, setIncludePending] = useState(true);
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
  const [recurringOverrides, setRecurringOverrides] = useState<Record<string, boolean>>({});
  const [isImporting, setIsImporting] = useState(false);
  const importingRef = useRef(false);
  const syncingRef = useRef(false);
  const fetchingRef = useRef(false);
  const busyRecurringRef = useRef<string | null>(null);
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

  const todayKey = toDateKey(new Date());
  const parityAudit = useMemo(
    () =>
      computeBankParityAudit({
        snapshot: activeTotals,
        transactions: existingTransactions,
        creditCards,
        creditCardLimits,
        todayKey,
      }),
    [activeTotals, creditCardLimits, creditCards, existingTransactions, todayKey],
  );

  const handleAlignParity = useCallback(async () => {
    if (!parityAudit || !activeTotals || aligningParityRef.current) return;
    if (!parityAudit.hasAnyAction) return;

    aligningParityRef.current = true;
    setIsAligningParity(true);

    try {
      const ts = nowIso();
      const userId = user?.id ?? null;

      const descSnapshots: { id: string; description: string; updatedAt: string | null }[] = [];
      const fpSnapshots: {
        id: string;
        isRecurring: number;
        recurringFrequency: string | null;
        recurringIndefinite: number | null;
        recurringCount: number | null;
        updatedAt: string | null;
      }[] = [];
      const createdCardIds: string[] = [];
      const prevLimitsJson = rawLimitsConfig;
      let prevAnchor: {
        id: string;
        amount: number;
        type: string;
        date: string;
        description: string;
        updatedAt: string | null;
      } | null = null;
      let createdAnchorId: string | null = null;

      const descCleanupMap = new Map(
        parityAudit.descriptionCleanups.map((item) => [item.id, item.after]),
      );
      const fpIdSet = new Set(parityAudit.falsePositiveRecurring.map((item) => item.id));

      const dupBillIdSet = new Set(parityAudit.duplicateBillPayments.map((item) => item.id));
      const deletedDupBillIds: string[] = [];

      await db.withTransactionAsync(async () => {
        // 0. Soft-delete already-imported bank-side credit card bill payments (they double-subtract with credit purchases)
        for (const dup of parityAudit.duplicateBillPayments) {
          await db.exec(
            'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
            [ts, ts, dup.id],
          );
          deletedDupBillIds.push(dup.id);
        }

        // 1. Clean noisy Pix/bank descriptions
        for (const cleanup of parityAudit.descriptionCleanups) {
          const rows = await db.query<{ description: string; updatedAt: string | null }>(
            'SELECT description, updated_at FROM transactions WHERE id = ? LIMIT 1',
            [cleanup.id],
          );
          if (!rows[0]) continue;
          descSnapshots.push({
            id: cleanup.id,
            description: rows[0].description ?? '',
            updatedAt: rows[0].updatedAt ?? null,
          });
          await db.exec(
            'UPDATE transactions SET description = ?, updated_at = ? WHERE id = ?',
            [cleanup.after, ts, cleanup.id],
          );
        }

        // 2. Unflag false-positive recurring rows (aliased columns avoid BOOLEAN_FIELDS coercing NULL -> 0)
        for (const fp of parityAudit.falsePositiveRecurring) {
          const rows = await db.query<{
            isRecurring: number | boolean;
            recurringFrequency: string | null;
            rawIndefinite: number | boolean | null;
            rawCount: number | null;
            updatedAt: string | null;
          }>(
            'SELECT is_recurring, recurring_frequency, recurring_indefinite AS rawIndefinite, recurring_count AS rawCount, updated_at FROM transactions WHERE id = ? LIMIT 1',
            [fp.id],
          );
          if (!rows[0]) continue;
          fpSnapshots.push({
            id: fp.id,
            isRecurring: rows[0].isRecurring ? 1 : 0,
            recurringFrequency: rows[0].recurringFrequency ?? null,
            recurringIndefinite:
              rows[0].rawIndefinite === null || rows[0].rawIndefinite === undefined
                ? null
                : rows[0].rawIndefinite
                  ? 1
                  : 0,
            recurringCount:
              rows[0].rawCount === null || rows[0].rawCount === undefined
                ? null
                : Number(rows[0].rawCount),
            updatedAt: rows[0].updatedAt ?? null,
          });
          await db.exec(
            'UPDATE transactions SET is_recurring = 0, recurring_frequency = NULL, recurring_indefinite = 1, recurring_count = NULL, updated_at = ? WHERE id = ?',
            [ts, fp.id],
          );
        }

        // 3. Create missing Pluggy credit cards & update limits
        const createdCardObjects = [...creditCards];
        if (parityAudit.missingCreditCards.length > 0) {
          const nextLimits: Record<string, number> = { ...creditCardLimits };
          for (const draft of parityAudit.missingCreditCards) {
            const cardId = Crypto.randomUUID();
            await db.exec(
              'INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
              [cardId, userId, draft.name, draft.closingDay, draft.dueDay, draft.color, ts],
            );
            createdCardIds.push(cardId);
            createdCardObjects.push({
              id: cardId,
              userId,
              name: draft.name,
              closingDay: draft.closingDay,
              dueDay: draft.dueDay,
              color: draft.color,
              updatedAt: ts,
              deletedAt: null,
            });
            if (draft.creditLimit !== null && draft.creditLimit > 0) {
              nextLimits[cardId] = draft.creditLimit;
            }
          }
          await setConfigValue(
            CREDIT_CARD_LIMITS_CONFIG_KEY,
            serializeCardLimitsConfig(nextLimits),
            userId,
          );
        }

        // 4. Recompute exact opening balance anchor against the cleaned state and insert/update
        const updatedTxs = existingTransactions
          .filter((tx) => !dupBillIdSet.has(tx.id))
          .map((tx) => ({
            ...tx,
            description: descCleanupMap.get(tx.id) ?? tx.description,
            ...(fpIdSet.has(tx.id)
              ? {
                  isRecurring: false,
                  recurringFrequency: undefined,
                  recurringIndefinite: true,
                  recurringCount: undefined,
                }
              : {}),
          }));
        const finalAudit = computeBankParityAudit({
          snapshot: activeTotals,
          transactions: updatedTxs,
          creditCards: createdCardObjects,
          creditCardLimits,
          todayKey,
        });
        const anchorPlan = finalAudit?.openingBalanceAnchor;
        if (anchorPlan) {
          if (anchorPlan.existingAnchorId) {
            const rows = await db.query<{
              id: string;
              amount: number;
              type: string;
              date: string;
              description: string;
              updatedAt: string | null;
            }>(
              'SELECT id, amount, type, date, description, updated_at FROM transactions WHERE id = ? LIMIT 1',
              [anchorPlan.existingAnchorId],
            );
            if (rows[0]) {
              prevAnchor = rows[0];
              if (anchorPlan.amountCents === 0) {
                await db.exec(
                  'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ?',
                  [ts, ts, anchorPlan.existingAnchorId],
                );
              } else {
                await db.exec(
                  'UPDATE transactions SET amount = ?, type = ?, date = ?, description = ?, updated_at = ? WHERE id = ?',
                  [
                    anchorPlan.amountCents / 100,
                    anchorPlan.type,
                    toLocalNoonIso(anchorPlan.anchorDateYmd),
                    anchorPlan.description,
                    ts,
                    anchorPlan.existingAnchorId,
                  ],
                );
              }
            }
          } else if (anchorPlan.amountCents > 0) {
            const newId = Crypto.randomUUID();
            createdAnchorId = newId;
            await db.exec(
              `INSERT INTO transactions (
                id, user_id, amount, type, date, description, tag_id, card_id,
                is_recurring, recurring_frequency, recurring_indefinite, recurring_count,
                installment_group_id, installment_index, installment_total, updated_at, deleted_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0, NULL, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
              [
                newId,
                userId,
                anchorPlan.amountCents / 100,
                anchorPlan.type,
                toLocalNoonIso(anchorPlan.anchorDateYmd),
                anchorPlan.description,
                '',
                ts,
              ],
            );
          }
        }
      });

      if (user) void syncNow();

      const cleanedCount = descSnapshots.length;
      const fpCount = fpSnapshots.length;
      const cardsCount = createdCardIds.length;

      showToast({
        message: interpolate(t('pluggy_parity.toast_aligned'), {
          bills: deletedDupBillIds.length,
          cleaned: cleanedCount,
          fp: fpCount,
          cards: cardsCount,
        }),
        actionLabel: t('toast.undo'),
        durationMs: 7000,
        onAction: () => {
          void (async () => {
            try {
              const undoTs = nowIso();
              await db.withTransactionAsync(async () => {
                for (const dupId of deletedDupBillIds) {
                  await db.exec(
                    'UPDATE transactions SET deleted_at = NULL, updated_at = ? WHERE id = ?',
                    [undoTs, dupId],
                  );
                }
                for (const d of descSnapshots) {
                  await db.exec(
                    'UPDATE transactions SET description = ?, updated_at = ? WHERE id = ?',
                    [d.description, undoTs, d.id],
                  );
                }
                for (const f of fpSnapshots) {
                  await db.exec(
                    'UPDATE transactions SET is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ? WHERE id = ?',
                    [
                      f.isRecurring,
                      f.recurringFrequency,
                      f.recurringIndefinite,
                      f.recurringCount,
                      undoTs,
                      f.id,
                    ],
                  );
                }
                if (createdCardIds.length > 0) {
                  for (const cid of createdCardIds) {
                    await db.exec(
                      'UPDATE credit_cards SET deleted_at = ?, updated_at = ? WHERE id = ?',
                      [undoTs, undoTs, cid],
                    );
                  }
                  await setConfigValue(CREDIT_CARD_LIMITS_CONFIG_KEY, prevLimitsJson, userId);
                }
                if (createdAnchorId) {
                  await db.exec(
                    'UPDATE transactions SET deleted_at = ?, updated_at = ? WHERE id = ?',
                    [undoTs, undoTs, createdAnchorId],
                  );
                } else if (prevAnchor) {
                  await db.exec(
                    'UPDATE transactions SET amount = ?, type = ?, date = ?, description = ?, deleted_at = NULL, updated_at = ? WHERE id = ?',
                    [
                      prevAnchor.amount,
                      prevAnchor.type,
                      prevAnchor.date,
                      prevAnchor.description,
                      undoTs,
                      prevAnchor.id,
                    ],
                  );
                }
              });
              if (user) void syncNow();
              showToast({ message: t('pluggy_parity.toast_undone') });
            } catch {
              showToast({ message: t('common.error') });
            }
          })();
        },
      });
    } catch {
      showToast({ message: t('pluggy_parity.error') });
    } finally {
      aligningParityRef.current = false;
      if (mountedRef.current) {
        setIsAligningParity(false);
      }
    }
  }, [
    activeTotals,
    creditCardLimits,
    creditCards,
    existingTransactions,
    parityAudit,
    rawLimitsConfig,
    syncNow,
    t,
    todayKey,
    user,
  ]);

  const handleToggleAutoSync = useCallback(
    async (next: boolean) => {
      await setConfigValue(PLUGGY_AUTO_SYNC_ENABLED_KEY, next ? '1' : '0', user?.id ?? null);
    },
    [user?.id],
  );

  const handleSelectInterval = useCallback(
    async (hours: PluggyAutoSyncIntervalHours) => {
      await setConfigValue(PLUGGY_AUTO_SYNC_INTERVAL_KEY, String(hours), user?.id ?? null);
    },
    [user?.id],
  );

  const handleUndoImport = useCallback(
    async (ids: string[], rollovers: readonly RolledOverRecurringSnapshot[] = []) => {
      try {
        await softDeleteTransactions(ids);
        await rollbackBankImportRollovers(rollovers);
        if (user) void syncNow();
        showToast({ message: t('pluggy.toast_undone') });
      } catch {
        showToast({ message: t('common.error') });
      }
    },
    [syncNow, t, user],
  );

  const commitSelectedPreviewRows = useCallback(
    async (selectedRows: readonly SmartPreviewItem[], notifyWhenEmpty = false) => {
      if (importingRef.current) return;
      if (selectedRows.length === 0) {
        if (notifyWhenEmpty) {
          showToast({ message: t('pluggy_inst.toast_nothing_new') });
        }
        return;
      }

      importingRef.current = true;
      setIsImporting(true);
      setStatusError(null);
      try {
        const payload = buildPluggyCommitPayload(selectedRows, existingTransactions);
        const result = await commitBankImport(payload, { userId: user?.id ?? null });

        const updatedRefs = await loadImportedStatementRefs();
        setKnownRefs(updatedRefs);
        setSelectionOverrides({});
        setRowTypeOverrides({});
        setExpandFutureOverrides({});
        setRecurringOverrides({});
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
          const capturedRollovers = result.rolledOverRules;
          showToast({
            message: msg,
            actionLabel: t('toast.undo'),
            durationMs: 7000,
            onAction: () => {
              void handleUndoImport(result.insertedIds, capturedRollovers);
            },
          });
        } else if (result.updatedCount > 0) {
          showToast({
            message: msg,
            durationMs: 5000,
          });
        } else if (notifyWhenEmpty) {
          showToast({ message: t('pluggy_inst.toast_nothing_new') });
        }
      } catch {
        setStatusError(t('pluggy.err_generic'));
      } finally {
        importingRef.current = false;
        if (mountedRef.current) {
          setIsImporting(false);
        }
      }
    },
    [existingTransactions, handleUndoImport, syncNow, t, user],
  );

  const handleBatchSyncAll = useCallback(
    async (
      overrideDays?: PluggySyncRangeDays,
      options?: {
        accountsOverride?: PluggyAccountSummary[];
        itemsOverride?: PluggyItemSummary[];
        storedItemsOverride?: StoredPluggyItem[];
        autoCommit?: boolean;
      },
    ) => {
      const targetAllAccounts = options?.accountsOverride ?? accounts;
      const targetItems = options?.itemsOverride ?? syncedItems;
      const targetStoredItems = options?.storedItemsOverride ?? storedItems;
      const dupInfo = options?.accountsOverride
        ? detectDuplicatePluggyItems(targetItems, targetAllAccounts)
        : duplicateInfo;
      const dupSet = new Set(dupInfo.duplicateItemIds.map((id) => id.toLowerCase()));
      const targetAccounts = targetAllAccounts.filter(
        (acc) => !dupSet.has(acc.itemId.toLowerCase()),
      );

      if (!isOwner || fetchingRef.current || targetAccounts.length === 0) return;
      const days = overrideDays ?? rangeDays;
      const { dateFrom, dateTo } = computePluggyDateRange(days);

      const bankNameMap = new Map<string, string>();
      for (const entry of targetStoredItems) {
        const idLower = entry.itemId.toLowerCase();
        const synced = targetItems.find((it) => it.id.toLowerCase() === idLower);
        const itemAccounts = targetAllAccounts.filter(
          (acc) => acc.itemId.toLowerCase() === idLower,
        );
        bankNameMap.set(idLower, inferPluggyBankName(synced, itemAccounts, entry.nickname));
      }

      fetchingRef.current = true;
      setPreviewMode('batch');
      setSelectedAccount(null);
      setSelectedCardId(null);
      setSelectionOverrides({});
      setRowTypeOverrides({});
      setExpandFutureOverrides({});
      setPreviewFilter('all');
      setBatchFailedCount(0);
      setBatchSkippedDupesCount(dupInfo.duplicateItemIds.length);
      setBatchProgress({ done: 0, total: targetAccounts.length });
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
          targetAccounts,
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
                bankNameMap.get(account.itemId.toLowerCase()) ??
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
                setBatchProgress({ done: doneCount, total: targetAccounts.length });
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
          return;
        }

        if (options?.autoCommit && validBundles.length > 0) {
          const autoPreview = buildPluggyBatchPreview({
            bundles: validBundles,
            existingTransactions,
            tags,
            tagKeywords,
            creditCards,
            knownRefs: refs,
            includePending,
            defaultOutflowType,
            previewMode: 'batch',
          });
          const selectedToImport = autoPreview.items.filter((row) => row.selected);
          await commitSelectedPreviewRows(selectedToImport, true);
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
      accounts,
      commitSelectedPreviewRows,
      creditCards,
      defaultOutflowType,
      duplicateInfo,
      existingTransactions,
      formatError,
      includePending,
      isOwner,
      rangeDays,
      storedItems,
      syncedItems,
      t,
      tagKeywords,
      tags,
    ],
  );

  const handleSyncAll = useCallback(
    async (
      itemsOverride?: StoredPluggyItem[],
      options?: { autoImportTransactions?: boolean },
    ) => {
      if (!isOwner || syncingRef.current) return;
      const targetItems = itemsOverride ?? storedItems;
      const ids = targetItems.map((entry) => entry.itemId);
      if (ids.length === 0) return;

      syncingRef.current = true;
      setIsSyncing(true);
      setStatusError(null);
      let syncedResult: { items: PluggyItemSummary[]; accounts: PluggyAccountSummary[] } | null =
        null;
      try {
        const res = await syncPluggyItems(ids);
        if (!mountedRef.current || !isOwnerRef.current) return;
        setSyncedItems(res.items);
        setAccounts(res.accounts);
        setLastSyncedAt(res.syncedAt);
        setIsShowingCachedSnapshot(false);
        setServerConfigured(true);
        await persistSnapshot(res.items, res.accounts, targetItems, res.syncedAt);
        syncedResult = { items: res.items, accounts: res.accounts };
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

      if (
        options?.autoImportTransactions &&
        syncedResult &&
        syncedResult.accounts.length > 0 &&
        mountedRef.current &&
        isOwnerRef.current
      ) {
        await handleBatchSyncAll(undefined, {
          accountsOverride: syncedResult.accounts,
          itemsOverride: syncedResult.items,
          storedItemsOverride: targetItems,
          autoCommit: true,
        });
      }
    },
    [formatError, handleBatchSyncAll, isOwner, persistSnapshot, storedItems],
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
      void handleSyncAll(nextItems, { autoImportTransactions: true });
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
      void handleSyncAll(merged, { autoImportTransactions: true });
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

  const connectionsOpen =
    connectionsExpandedOverride ?? (serverConfigured !== null && storedItems.length === 0);

  const previewData = useMemo(
    () =>
      buildPluggyBatchPreview({
        bundles: fetchedBundles,
        existingTransactions,
        tags,
        tagKeywords,
        creditCards,
        knownRefs,
        includePending,
        defaultOutflowType,
        previewMode,
        selectedCardId,
        selectionOverrides,
        rowTypeOverrides,
        expandFutureOverrides,
        recurringOverrides,
        dismissedRecurringKeys,
      }),
    [
      creditCards,
      defaultOutflowType,
      dismissedRecurringKeys,
      existingTransactions,
      expandFutureOverrides,
      fetchedBundles,
      includePending,
      knownRefs,
      previewMode,
      recurringOverrides,
      rowTypeOverrides,
      selectedCardId,
      selectionOverrides,
      tagKeywords,
      tags,
    ],
  );

  const previewItems = previewData.items;
  const detectedRecurringBills = useMemo(
    () => previewData.detectedRecurringBills,
    [previewData.detectedRecurringBills],
  );
  const unflaggedDetectedBills = useMemo(
    () => detectedRecurringBills.filter((b) => !b.alreadyRecurring && Boolean(b.latestTxId)),
    [detectedRecurringBills],
  );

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

  const handleToggleRowRecurring = useCallback((key: string, currentRecurring: boolean) => {
    setRecurringOverrides((prev) => ({ ...prev, [key]: !currentRecurring }));
  }, []);

  const handleActivateRecurringBill = useCallback(
    async (bill: DetectedRecurringBillSummary) => {
      if (!bill.latestTxId || busyRecurringRef.current !== null) return;
      busyRecurringRef.current = bill.latestTxId;
      try {
        const rows = await db.query<{
          id: string;
          type: string;
          isRecurring: number | boolean;
          recurringFrequency: string | null;
          rawIndefinite: number | boolean | null;
          rawCount: number | null;
        }>(READ_TX_META_SQL, [bill.latestTxId]);
        const r = rows[0];
        if (!r) return;
        const prevCount =
          r.rawCount === null || r.rawCount === undefined ? null : Number(r.rawCount);
        const snap = {
          id: r.id,
          type: r.type,
          isRecurring: Boolean(r.isRecurring),
          recurringFrequency:
            typeof r.recurringFrequency === 'string' && r.recurringFrequency.length > 0
              ? r.recurringFrequency
              : null,
          recurringIndefinite:
            r.rawIndefinite === null || r.rawIndefinite === undefined
              ? null
              : Boolean(r.rawIndefinite),
          recurringCount: prevCount !== null && Number.isFinite(prevCount) ? prevCount : null,
        };
        const nextType = snap.type === 'daily' ? 'expense' : snap.type;
        await db.exec(ACTIVATE_RECURRING_SQL, [nextType, nowIso(), snap.id]);
        if (user) void syncNow();
        showToast({
          message: interpolate(t('bills_smart.activated_toast'), { name: bill.label }),
          actionLabel: t('toast.undo'),
          durationMs: 5000,
          onAction: () => {
            void (async () => {
              await db.exec(RESTORE_TX_META_SQL, [
                snap.isRecurring ? 1 : 0,
                snap.recurringFrequency,
                snap.recurringIndefinite,
                snap.recurringCount,
                snap.type,
                nowIso(),
                snap.id,
              ]);
              if (user) void syncNow();
              showToast({ message: interpolate(t('bills_smart.undone_toast'), { name: bill.label }) });
            })();
          },
        });
      } catch {
        showToast({ message: t('bills_cal.error_toast') });
      } finally {
        busyRecurringRef.current = null;
      }
    },
    [syncNow, t, user],
  );

  const handleActivateAllRecurringBills = useCallback(async () => {
    if (unflaggedDetectedBills.length === 0 || busyRecurringRef.current !== null) return;
    busyRecurringRef.current = 'all';
    try {
      const snaps: {
        id: string;
        type: string;
        isRecurring: boolean;
        recurringFrequency: string | null;
        recurringIndefinite: boolean | null;
        recurringCount: number | null;
      }[] = [];
      const now = nowIso();
      await db.withTransactionAsync(async () => {
        for (const bill of unflaggedDetectedBills) {
          if (!bill.latestTxId) continue;
          const rows = await db.query<{
            id: string;
            type: string;
            isRecurring: number | boolean;
            recurringFrequency: string | null;
            rawIndefinite: number | boolean | null;
            rawCount: number | null;
          }>(READ_TX_META_SQL, [bill.latestTxId]);
          const r = rows[0];
          if (!r) continue;
          const prevCount =
            r.rawCount === null || r.rawCount === undefined ? null : Number(r.rawCount);
          snaps.push({
            id: r.id,
            type: r.type,
            isRecurring: Boolean(r.isRecurring),
            recurringFrequency:
              typeof r.recurringFrequency === 'string' && r.recurringFrequency.length > 0
                ? r.recurringFrequency
                : null,
            recurringIndefinite:
              r.rawIndefinite === null || r.rawIndefinite === undefined
                ? null
                : Boolean(r.rawIndefinite),
            recurringCount: prevCount !== null && Number.isFinite(prevCount) ? prevCount : null,
          });
          const nextType = r.type === 'daily' ? 'expense' : r.type;
          await db.exec(ACTIVATE_RECURRING_SQL, [nextType, now, r.id]);
        }
      });
      if (snaps.length === 0) return;
      if (user) void syncNow();
      showToast({
        message: interpolate(t('bills_smart.activated_all_toast'), { count: snaps.length }),
        actionLabel: t('toast.undo'),
        durationMs: 6000,
        onAction: () => {
          void (async () => {
            const ts = nowIso();
            await db.withTransactionAsync(async () => {
              for (const snap of snaps) {
                await db.exec(RESTORE_TX_META_SQL, [
                  snap.isRecurring ? 1 : 0,
                  snap.recurringFrequency,
                  snap.recurringIndefinite,
                  snap.recurringCount,
                  snap.type,
                  ts,
                  snap.id,
                ]);
              }
            });
            if (user) void syncNow();
            showToast({
              message: interpolate(t('bills_smart.undone_toast'), { name: `${snaps.length}` }),
            });
          })();
        },
      });
    } catch {
      showToast({ message: t('bills_cal.error_toast') });
    } finally {
      busyRecurringRef.current = null;
    }
  }, [syncNow, t, unflaggedDetectedBills, user]);

  const handleDismissRecurringBill = useCallback(
    async (bill: DetectedRecurringBillSummary) => {
      if (busyRecurringRef.current !== null) return;
      busyRecurringRef.current = `dismiss:${bill.merchantKey}`;
      try {
        await db.withTransactionAsync(async () => {
          const rows = await db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [DISMISSED_SUBSCRIPTIONS_CONFIG_KEY],
          );
          const nextSet = new Set(parseDismissedSubscriptionsConfig(rows[0]?.value));
          nextSet.add(bill.merchantKey);
          await setConfigValue(
            DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
            serializeDismissedSubscriptionsConfig(nextSet),
            user?.id ?? null,
          );
        });
        if (user) void syncNow();
        showToast({
          message: interpolate(t('bills_smart.dismissed_toast'), { name: bill.label }),
          actionLabel: t('toast.undo'),
          durationMs: 5000,
          onAction: () => {
            void (async () => {
              await db.withTransactionAsync(async () => {
                const rows = await db.query<{ value: string }>(
                  'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
                  [DISMISSED_SUBSCRIPTIONS_CONFIG_KEY],
                );
                const nextSet = new Set(parseDismissedSubscriptionsConfig(rows[0]?.value));
                nextSet.delete(bill.merchantKey);
                await setConfigValue(
                  DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
                  serializeDismissedSubscriptionsConfig(nextSet),
                  user?.id ?? null,
                );
              });
              if (user) void syncNow();
              showToast({ message: interpolate(t('bills_smart.undone_toast'), { name: bill.label }) });
            })();
          },
        });
      } catch {
        showToast({ message: t('bills_cal.error_toast') });
      } finally {
        busyRecurringRef.current = null;
      }
    },
    [syncNow, t, user],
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

  const handleCommit = useCallback(async () => {
    const selectedRows = previewItems.filter((item) => item.selected);
    await commitSelectedPreviewRows(selectedRows, false);
  }, [commitSelectedPreviewRows, previewItems]);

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
          onPress={() => void handleSyncAll(undefined, { autoImportTransactions: true })}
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
        {/* Automatic Open Finance Sync Hub */}
        <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
          <View style={styles.autoSyncHeader}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <View style={styles.titleRow}>
                <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                  {t('pluggy_auto.hub_title')}
                </Text>
                <View
                  style={[
                    styles.pill,
                    {
                      backgroundColor: autoSyncEnabled
                        ? hexToRgba(okBase, 0.12)
                        : colors.surface,
                      borderColor: autoSyncEnabled
                        ? hexToRgba(okBase, 0.35)
                        : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.pillText,
                      { color: autoSyncEnabled ? okPillColor : colors.textSecondary },
                    ]}
                  >
                    {autoSyncEnabled
                      ? interpolate(t('pluggy_auto.status_active'), { hours: autoSyncInterval })
                      : t('pluggy_auto.status_paused')}
                  </Text>
                </View>
              </View>
              <Text style={[styles.helperText, { color: colors.textSecondary }]}>
                {t('pluggy_auto.hub_sub')}
              </Text>
            </View>
            <Switch
              value={autoSyncEnabled}
              onValueChange={(next) => void handleToggleAutoSync(next)}
              accessibilityLabel={t('pluggy_auto.toggle_label')}
              trackColor={{ false: colors.border, true: colors.brand }}
              thumbColor="#FFFFFF"
            />
          </View>

          <View style={styles.quickRangeWrap}>
            <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
              {t('pluggy_auto.interval_label')}
            </Text>
            <View style={styles.rangeRow}>
              {PLUGGY_AUTO_SYNC_INTERVAL_OPTIONS.map((hours) => {
                const active = autoSyncInterval === hours;
                return (
                  <Pressable
                    key={hours}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    onPress={() => void handleSelectInterval(hours)}
                    style={[
                      styles.rangeChip,
                      {
                        backgroundColor: active ? colors.brandSoft : colors.surface,
                        borderColor: active ? colors.brand : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.rangeChipText,
                        { color: active ? colors.brandText : colors.textSecondary },
                      ]}
                    >
                      {interpolate(t('pluggy_auto.interval_option'), { hours })}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View style={styles.quickRangeWrap}>
            <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
              {t('pluggy_auto.range_label')}
            </Text>
            <View style={styles.rangeRow}>
              {PLUGGY_SYNC_RANGE_OPTIONS.map((days) => {
                const active = rangeDays === days;
                return (
                  <Pressable
                    key={days}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    onPress={() => setRangeDays(days)}
                    style={[
                      styles.rangeChip,
                      {
                        backgroundColor: active ? colors.brandSoft : colors.surface,
                        borderColor: active ? colors.brand : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.rangeChipText,
                        { color: active ? colors.brandText : colors.textSecondary },
                      ]}
                    >
                      {days}d
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {autoSyncSummary ? (
            <Text style={[styles.metaText, { color: colors.textMuted, marginTop: 10 }]}>
              {autoSyncSummary.insertedCount > 0 || autoSyncSummary.updatedCount > 0
                ? interpolate(t('pluggy_auto.last_summary'), {
                    inserted: autoSyncSummary.insertedCount,
                    updated: autoSyncSummary.updatedCount,
                    accounts: autoSyncSummary.accountsChecked,
                    days: autoSyncSummary.rangeDays,
                  })
                : interpolate(t('pluggy_auto.last_summary_none'), {
                    accounts: autoSyncSummary.accountsChecked,
                    days: autoSyncSummary.rangeDays,
                  })}
              {nextAutoSyncIso
                ? ` · ${interpolate(t('pluggy_auto.next_sync'), {
                    time: formatSyncTime(nextAutoSyncIso, language),
                  })}`
                : ''}
            </Text>
          ) : null}

          <View style={styles.hubBtnRow}>
            <Pressable
              accessibilityRole="button"
              disabled={
                isSyncing ||
                isBatchFetching ||
                isFetchingTx ||
                storedItems.length === 0 ||
                serverConfigured === false
              }
              onPress={() => void handleSyncAll(undefined, { autoImportTransactions: true })}
              style={[
                styles.primaryBtn,
                {
                  backgroundColor: colors.brand,
                  flex: 1,
                  opacity:
                    isSyncing ||
                    isBatchFetching ||
                    isFetchingTx ||
                    storedItems.length === 0 ||
                    serverConfigured === false
                      ? 0.5
                      : 1,
                },
              ]}
            >
              {isSyncing || isBatchFetching ? (
                <ActivityIndicator size="small" color={colors.brandOn} />
              ) : (
                <RefreshCw size={15} color={colors.brandOn} />
              )}
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {isBatchFetching && batchProgress
                  ? interpolate(t('pluggy_smart.batch_syncing'), {
                      done: batchProgress.done,
                      total: batchProgress.total,
                    })
                  : t('pluggy_auto.sync_now_cta')}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push('/recurring')}
              style={[styles.secondaryBtn, { borderColor: colors.border }]}
            >
              <Repeat size={15} color={colors.textPrimary} />
              <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                {t('pluggy_auto.open_recurring')}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Bank Parity & Cleanup Card */}
        {parityAudit ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.cardTitle, { color: colors.textPrimary, flex: 1 }]}>
                {t('pluggy_parity.title')}
              </Text>
              <View
                style={[
                  styles.pill,
                  {
                    backgroundColor: hexToRgba(
                      parityAudit.isAligned ? okBase : warnBase,
                      0.14,
                    ),
                    borderColor: hexToRgba(
                      parityAudit.isAligned ? okBase : warnBase,
                      0.35,
                    ),
                  },
                ]}
              >
                <Text
                  style={[
                    styles.pillText,
                    { color: parityAudit.isAligned ? okPillColor : warnPillColor },
                  ]}
                >
                  {parityAudit.isAligned
                    ? t('pluggy_parity.aligned')
                    : `${parityAudit.driftCents >= 0 ? '+' : '−'}${formatMoney(Math.abs(parityAudit.driftCents) / 100, language)}`}
                </Text>
              </View>
            </View>
            <Text style={[styles.metaText, { color: colors.textSecondary, marginTop: 4 }]}>
              {t('pluggy_parity.subtitle')}
            </Text>

            <View style={styles.totalsGrid}>
              <View style={[styles.totalBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                  {t('pluggy_parity.bank_cash')}
                </Text>
                <Text
                  style={[styles.totalValue, { color: colors.textPrimary }]}
                  accessibilityLabel={`${t('pluggy_parity.bank_cash')}, ${formatMoney(parityAudit.bankCashCents / 100, language)}`}
                >
                  {formatMoney(parityAudit.bankCashCents / 100, language)}
                </Text>
              </View>
              <View style={[styles.totalBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                  {t('pluggy_parity.prumo_cash')}
                </Text>
                <Text
                  style={[styles.totalValue, { color: colors.textPrimary }]}
                  accessibilityLabel={`${t('pluggy_parity.prumo_cash')}, ${formatMoney(parityAudit.prumoTodayCents / 100, language)}`}
                >
                  {formatMoney(parityAudit.prumoTodayCents / 100, language)}
                </Text>
              </View>
              <View style={[styles.totalBox, { backgroundColor: colors.surface, borderColor: colors.border }]}>
                <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                  {t('pluggy_parity.diff')}
                </Text>
                <Text
                  style={[
                    styles.totalValue,
                    {
                      color: hideBalances
                        ? colors.textPrimary
                        : parityAudit.isAligned
                          ? okColor
                          : warnColor,
                    },
                  ]}
                  accessibilityLabel={`${t('pluggy_parity.diff')}, ${parityAudit.driftCents >= 0 ? '+' : '−'}${formatMoney(Math.abs(parityAudit.driftCents) / 100, language)}`}
                >
                  {parityAudit.driftCents >= 0 ? '+' : '−'}
                  {formatMoney(Math.abs(parityAudit.driftCents) / 100, language)}
                </Text>
              </View>
            </View>

            {parityAudit.creditOwedCents > 0 ? (
              <Text style={[styles.metaText, { color: colors.textMuted, marginTop: 8, fontVariant: ['tabular-nums'] }]}>
                {interpolate(t('pluggy_parity.credit_owed_note'), {
                  amount: formatMoney(parityAudit.creditOwedCents / 100, language),
                })}
              </Text>
            ) : null}

            {(parityAudit.descriptionCleanups.length > 0 ||
              parityAudit.falsePositiveRecurring.length > 0 ||
              parityAudit.duplicateBillPayments.length > 0 ||
              parityAudit.missingCreditCards.length > 0 ||
              (!parityAudit.isAligned && parityAudit.openingBalanceAnchor)) ? (
              <View style={styles.parityChipList}>
                {parityAudit.duplicateBillPayments.length > 0 ? (
                  <View
                    style={[
                      styles.parityChip,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    <AlertTriangle size={13} color={warnColor} />
                    <Text style={[styles.parityChipText, { color: colors.textPrimary }]}>
                      {interpolate(t('pluggy_parity.chip_dup_bills'), {
                        count: parityAudit.duplicateBillPayments.length,
                      })}
                    </Text>
                  </View>
                ) : null}
                {parityAudit.descriptionCleanups.length > 0 ? (
                  <View
                    style={[
                      styles.parityChip,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    <Sparkles size={13} color={colors.brandText} />
                    <Text style={[styles.parityChipText, { color: colors.textPrimary }]}>
                      {interpolate(t('pluggy_parity.chip_clean_desc'), {
                        count: parityAudit.descriptionCleanups.length,
                      })}{' '}
                      ({interpolate(t('pluggy_parity.chip_clean_desc_example'), {
                        after: parityAudit.descriptionCleanups[0].after,
                      })})
                    </Text>
                  </View>
                ) : null}
                {parityAudit.falsePositiveRecurring.length > 0 ? (
                  <View
                    style={[
                      styles.parityChip,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    <AlertTriangle size={13} color={warnColor} />
                    <Text style={[styles.parityChipText, { color: colors.textPrimary }]}>
                      {interpolate(t('pluggy_parity.chip_fp_recurring'), {
                        count: parityAudit.falsePositiveRecurring.length,
                      })}
                    </Text>
                  </View>
                ) : null}
                {parityAudit.missingCreditCards.length > 0 ? (
                  <View
                    style={[
                      styles.parityChip,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    <CardIcon size={13} color={colors.textSecondary} />
                    <Text style={[styles.parityChipText, { color: colors.textPrimary }]}>
                      {interpolate(t('pluggy_parity.chip_missing_cards'), {
                        count: parityAudit.missingCreditCards.length,
                      })}
                    </Text>
                  </View>
                ) : null}
                {parityAudit.openingBalanceAnchor && !parityAudit.isAligned ? (
                  <View
                    style={[
                      styles.parityChip,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    <Landmark size={13} color={colors.textSecondary} />
                    <Text style={[styles.parityChipText, { color: colors.textPrimary, fontVariant: ['tabular-nums'] }]}>
                      {interpolate(t('pluggy_parity.chip_anchor'), {
                        amount: `${parityAudit.openingBalanceAnchor.type === 'income' ? '+' : '−'}${formatMoney(parityAudit.openingBalanceAnchor.amountCents / 100, language)}`,
                      })}
                    </Text>
                  </View>
                ) : null}
              </View>
            ) : null}

            <Pressable
              accessibilityRole="button"
              disabled={!parityAudit.hasAnyAction || isAligningParity}
              onPress={() => void handleAlignParity()}
              style={[
                styles.primaryBtn,
                {
                  backgroundColor: parityAudit.hasAnyAction ? colors.brand : colors.surface,
                  marginTop: 12,
                  opacity: isAligningParity ? 0.6 : 1,
                },
              ]}
            >
              {isAligningParity ? (
                <ActivityIndicator size="small" color={colors.brandOn} />
              ) : parityAudit.hasAnyAction ? (
                <Sparkles size={15} color={colors.brandOn} />
              ) : (
                <Check size={15} color={okColor} />
              )}
              <Text
                style={[
                  styles.primaryBtnText,
                  { color: parityAudit.hasAnyAction ? colors.brandOn : okColor },
                ]}
              >
                {parityAudit.hasAnyAction
                  ? t('pluggy_parity.align_cta')
                  : t('pluggy_parity.aligned_done')}
              </Text>
            </Pressable>
          </View>
        ) : null}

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
              onPress={() => void handleBatchSyncAll(undefined, { autoCommit: true })}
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

        {/* Smart Recurring & Utility Bills */}
        {detectedRecurringBills.length > 0 ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
            <View style={styles.rowBetween}>
              <Text style={[styles.cardTitle, { color: colors.textPrimary, flex: 1 }]}>
                {t('bills_smart.section_title')}
              </Text>
              {unflaggedDetectedBills.length >= 2 ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void handleActivateAllRecurringBills()}
                  style={[
                    styles.pill,
                    {
                      backgroundColor: colors.brandSoft,
                      borderColor: hexToRgba(colors.brand, 0.35),
                      minHeight: 32,
                      paddingHorizontal: 10,
                    },
                  ]}
                >
                  <Text style={[styles.pillText, { color: colors.brandText }]}>
                    {interpolate(t('bills_smart.activate_all_cta'), {
                      count: unflaggedDetectedBills.length,
                    })}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            <Text style={[styles.helperText, { color: colors.textSecondary, marginTop: 2 }]}>
              {t('bills_smart.section_sub')}
            </Text>

            <View style={styles.recurringList}>
              {detectedRecurringBills.map((bill) => {
                const catLabel = t(BILL_CAT_KEY_MAP[bill.category]);
                const avgDisplay = formatMoney(bill.averageAmount, language);
                const metaParts = [
                  interpolate(t('bills_smart.typical_day'), { day: bill.typicalDayOfMonth }),
                ];
                if (bill.distinctMonths >= 2) {
                  metaParts.push(
                    interpolate(t('bills_smart.months_count'), { count: bill.distinctMonths }),
                  );
                }
                if (bill.isVariableAmount) {
                  metaParts.push(t('bills_smart.variable_cue'));
                }

                return (
                  <View
                    key={bill.merchantKey}
                    style={[
                      styles.recurringRow,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <View style={{ flex: 1, minWidth: 160 }}>
                      <Text
                        style={[styles.recurringLabel, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {bill.label}
                      </Text>
                      <View style={styles.recurringMetaRow}>
                        <View
                          style={[
                            styles.pill,
                            {
                              backgroundColor: hexToRgba(okBase, 0.12),
                              borderColor: hexToRgba(okBase, 0.32),
                            },
                          ]}
                        >
                          <Text style={[styles.pillText, { color: okPillColor }]}>
                            {catLabel}
                          </Text>
                        </View>
                        <Text
                          style={[styles.metaText, { color: colors.textSecondary }]}
                          accessibilityLabel={`${bill.label}, ${avgDisplay}`}
                        >
                          {avgDisplay} · {metaParts.join(' · ')}
                        </Text>
                      </View>
                    </View>

                    {bill.alreadyRecurring ? (
                      <View
                        style={[
                          styles.pill,
                          {
                            backgroundColor: hexToRgba(okBase, 0.12),
                            borderColor: hexToRgba(okBase, 0.35),
                            paddingHorizontal: 9,
                            paddingVertical: 4,
                          },
                        ]}
                      >
                        <Check size={11} color={okPillColor} />
                        <Text style={[styles.pillText, { color: okPillColor }]}>
                          {t('bills_smart.active_badge')}
                        </Text>
                      </View>
                    ) : bill.latestTxId ? (
                      <View style={styles.recurringActionGroup}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`${t('bills_smart.activate_cta')}: ${bill.label}`}
                          onPress={() => void handleActivateRecurringBill(bill)}
                          style={[
                            styles.recurringActionBtn,
                            {
                              backgroundColor: colors.brandSoft,
                              borderColor: hexToRgba(colors.brand, 0.4),
                            },
                          ]}
                        >
                          <Repeat size={13} color={colors.brandText} />
                          <Text style={[styles.recurringActionText, { color: colors.brandText }]}>
                            {t('bills_smart.activate_cta')}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={interpolate(t('bills_smart.dismiss_a11y'), {
                            name: bill.label,
                          })}
                          onPress={() => void handleDismissRecurringBill(bill)}
                          style={[
                            styles.recurringActionBtn,
                            {
                              backgroundColor: colors.cardBg,
                              borderColor: colors.border,
                            },
                          ]}
                        >
                          <Text style={[styles.recurringActionText, { color: colors.textSecondary }]}>
                            {t('bills_smart.dismiss_cta')}
                          </Text>
                        </Pressable>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

        {/* Connected Banks (Collapsible UUID Setup) */}
        <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: connectionsOpen }}
            onPress={() => setConnectionsExpandedOverride(!connectionsOpen)}
            style={styles.connectionsHeaderBtn}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                {interpolate(t('pluggy_auto.manage_connections'), { count: storedItems.length })}
              </Text>
              <Text style={[styles.helperText, { color: colors.textSecondary, marginTop: 2 }]}>
                {t('pluggy.items_hint')}
              </Text>
            </View>
            {connectionsOpen ? (
              <ChevronUp size={18} color={colors.textSecondary} />
            ) : (
              <ChevronDown size={18} color={colors.textSecondary} />
            )}
          </Pressable>

          {connectionsOpen ? (
            <>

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
            </>
          ) : null}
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
                  const recurringBadgeLabel = item.detectedBillCategory
                    ? interpolate(t('pluggy_auto.recurring_badge'), {
                        category: t(BILL_CAT_KEY_MAP[item.detectedBillCategory]),
                      })
                    : null;
                  const canToggleRowRecurring =
                    item.direction === 'outflow' &&
                    !item.isBillPayment &&
                    !item.isDuplicate &&
                    !item.isShielded &&
                    !hasInstallment &&
                    Boolean(item.detectedBillMerchantKey);
                  const showOutflowSwitcher = item.direction === 'outflow' && !item.isBillPayment;
                  const hasAnyBadge = Boolean(
                    installmentBadgeLabel ||
                      recurringBadgeLabel ||
                      item.rolloverSourceId ||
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
                            {item.dueDateYmd && item.dueDateYmd !== item.dateYmd
                              ? ` → ${item.dueDateYmd}`
                              : ''}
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
                              {recurringBadgeLabel ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: hexToRgba(okBase, 0.12),
                                      borderColor: hexToRgba(okBase, 0.35),
                                    },
                                  ]}
                                >
                                  <Repeat size={11} color={okPillColor} />
                                  <Text style={[styles.pillText, { color: okPillColor }]}>
                                    {recurringBadgeLabel}
                                  </Text>
                                </View>
                              ) : null}
                              {item.rolloverSourceId ? (
                                <View
                                  style={[
                                    styles.pill,
                                    {
                                      backgroundColor: colors.brandSoft,
                                      borderColor: hexToRgba(colors.brand, 0.35),
                                    },
                                  ]}
                                >
                                  <Text style={[styles.pillText, { color: colors.brandText }]}>
                                    {t('pluggy_auto.rollover_badge')}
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

                      {showOutflowSwitcher || canProjectFuture || canToggleRowRecurring ? (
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

                          {canToggleRowRecurring ? (
                            <Pressable
                              accessibilityRole="checkbox"
                              accessibilityState={{ checked: item.autoMarkRecurring }}
                              accessibilityLabel={interpolate(t('pluggy_auto.row_recurring_a11y'), {
                                name: item.description,
                              })}
                              onPress={() =>
                                handleToggleRowRecurring(item.key, item.autoMarkRecurring)
                              }
                              style={[
                                styles.rowControlChip,
                                {
                                  backgroundColor: item.autoMarkRecurring
                                    ? hexToRgba(okBase, 0.12)
                                    : colors.surface,
                                  borderColor: item.autoMarkRecurring
                                    ? hexToRgba(okBase, 0.4)
                                    : colors.border,
                                },
                              ]}
                            >
                              <Repeat
                                size={12}
                                color={item.autoMarkRecurring ? okPillColor : colors.textSecondary}
                              />
                              <Text
                                style={[
                                  styles.rowControlChipText,
                                  {
                                    color: item.autoMarkRecurring
                                      ? okPillColor
                                      : colors.textSecondary,
                                  },
                                ]}
                              >
                                {item.autoMarkRecurring
                                  ? t('pluggy_auto.row_recurring_on')
                                  : t('pluggy_auto.row_recurring_off')}
                              </Text>
                            </Pressable>
                          ) : null}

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
  autoSyncHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  quickRangeWrap: {
    marginTop: 12,
    gap: 6,
  },
  rangeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  rangeChip: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeChipText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  hubBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  recurringList: {
    marginTop: 10,
    gap: 8,
  },
  recurringRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  recurringLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  recurringMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 4,
  },
  recurringActionGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  recurringActionBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  recurringActionText: {
    fontSize: 12,
    fontWeight: '700',
  },
  connectionsHeaderBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  parityChipList: {
    marginTop: 10,
    gap: 6,
  },
  parityChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  parityChipText: {
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
    flexShrink: 1,
  },
});
