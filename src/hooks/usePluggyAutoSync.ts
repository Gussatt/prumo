import { useCallback, useEffect, useMemo, useRef } from 'react';
import * as Crypto from 'expo-crypto';
import { AppState, Platform } from 'react-native';
import { showToast } from '../components/ui/ToastHost';
import { useAuth } from '../context/AuthContext';
import { useFinanceData } from '../context/FinanceDataContext';
import { useLanguage } from '../context/LanguageContext';
import { db, nowIso, setConfigValue, type CreditCard } from '../db/db';
import { softDeleteTransactions } from './useTransaction';
import {
  commitBankImport,
  loadImportedStatementRefs,
  rollbackBankImportRollovers,
} from '../services/bankImportCommit';
import {
  fetchPluggyAccountTransactions,
  fetchPluggyStatus,
  loadStoredPluggyItems,
  saveStoredPluggyItems,
  syncPluggyItems,
} from '../services/pluggyPassport';
import { interpolate } from '../utils/interpolate';
import { isPluggyPassportOwner } from '../utils/pluggyAccess';
import {
  buildPluggyBatchPreview,
  buildPluggyCommitPayload,
  type PluggyFetchedAccountBundle,
} from '../utils/pluggyAutoImport';
import {
  PLUGGY_AUTO_SYNC_ENABLED_KEY,
  PLUGGY_AUTO_SYNC_INTERVAL_KEY,
  PLUGGY_AUTO_SYNC_LAST_AT_KEY,
  PLUGGY_AUTO_SYNC_LAST_SUMMARY_KEY,
  computePluggyAutoSyncRangeDays,
  parsePluggyAutoSyncEnabled,
  parsePluggyAutoSyncIntervalHours,
  serializePluggyAutoSyncSummary,
  shouldRunPluggyAutoSync,
} from '../utils/pluggyAutoSync';
import {
  MAX_PLUGGY_ITEMS,
  computePluggyDateRange,
  suggestCreditCardForPluggyAccount,
} from '../utils/pluggyPassport';
import {
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  buildPluggyAccountsSnapshot,
  detectDuplicatePluggyItems,
  inferPluggyBankName,
  runWithConcurrency,
} from '../utils/pluggySmart';
import {
  CREDIT_CARD_LIMITS_CONFIG_KEY,
  parseCardLimitsConfig,
  serializeCardLimitsConfig,
} from '../utils/creditCardCycle';
import { planPluggyCreditCardSync } from '../utils/pluggyParity';
import {
  DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
  parseDismissedSubscriptionsConfig,
} from '../utils/subscriptionDetector';

const AUTO_SYNC_CONCURRENCY = 2;

export function usePluggyAutoSync(): void {
  const { user, loading: authLoading, syncNow } = useAuth();
  const { transactions, tags, tagKeywords, creditCards } = useFinanceData();
  const { t } = useLanguage();

  const isOwner = useMemo(() => isPluggyPassportOwner(user), [user]);
  const runningRef = useRef(false);
  const mountedRef = useRef(true);
  const dataRef = useRef({
    transactions,
    tags,
    tagKeywords,
    creditCards,
    userId: user?.id ?? null,
  });
  dataRef.current = {
    transactions,
    tags,
    tagKeywords,
    creditCards,
    userId: user?.id ?? null,
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const runAutoSyncIfDue = useCallback(async () => {
    if (!isOwner || authLoading || runningRef.current) return;
    const isOnline =
      Platform.OS !== 'web' || typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!isOnline) return;

    runningRef.current = true;
    try {
      const cfgRows = await db.query<{ key: string; value: string }>(
        'SELECT key, value FROM config WHERE key IN (?, ?, ?, ?) AND deleted_at IS NULL',
        [
          PLUGGY_AUTO_SYNC_ENABLED_KEY,
          PLUGGY_AUTO_SYNC_INTERVAL_KEY,
          PLUGGY_AUTO_SYNC_LAST_AT_KEY,
          DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
        ],
      );
      const cfgMap = new Map<string, string>();
      for (const row of cfgRows) {
        cfgMap.set(row.key, row.value);
      }

      const enabled = parsePluggyAutoSyncEnabled(cfgMap.get(PLUGGY_AUTO_SYNC_ENABLED_KEY));
      const intervalHours = parsePluggyAutoSyncIntervalHours(
        cfgMap.get(PLUGGY_AUTO_SYNC_INTERVAL_KEY),
      );
      const lastIso = cfgMap.get(PLUGGY_AUTO_SYNC_LAST_AT_KEY) ?? null;
      const dismissedKeys = parseDismissedSubscriptionsConfig(
        cfgMap.get(DISMISSED_SUBSCRIPTIONS_CONFIG_KEY),
      );

      if (
        !shouldRunPluggyAutoSync({
          isOwner,
          enabled,
          isOnline,
          nowMs: Date.now(),
          lastAutoSyncIso: lastIso,
          intervalHours,
        })
      ) {
        return;
      }

      const status = await fetchPluggyStatus();
      if (!mountedRef.current || !status.configured) return;

      let storedItems = await loadStoredPluggyItems();
      if (storedItems.length === 0 && status.defaultItemIds.length > 0) {
        storedItems = status.defaultItemIds
          .slice(0, MAX_PLUGGY_ITEMS)
          .map((itemId) => ({ itemId }));
        await saveStoredPluggyItems(storedItems);
      }
      if (storedItems.length === 0) return;

      const ids = storedItems.map((entry) => entry.itemId);
      const syncRes = await syncPluggyItems(ids);
      if (!mountedRef.current) return;

      const nextSnap = buildPluggyAccountsSnapshot(
        syncRes.items,
        syncRes.accounts,
        storedItems,
        syncRes.syncedAt,
      );
      await setConfigValue(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY, JSON.stringify(nextSnap));

      const dupInfo = detectDuplicatePluggyItems(syncRes.items, syncRes.accounts);
      const dupSet = new Set(dupInfo.duplicateItemIds.map((id) => id.toLowerCase()));
      const targetAccounts = syncRes.accounts.filter(
        (acc) => !dupSet.has(acc.itemId.toLowerCase()),
      );

      const rangeDays = computePluggyAutoSyncRangeDays(lastIso);
      const syncedAtIso = new Date().toISOString();

      if (targetAccounts.length === 0) {
        await setConfigValue(PLUGGY_AUTO_SYNC_LAST_AT_KEY, syncedAtIso, null);
        await setConfigValue(
          PLUGGY_AUTO_SYNC_LAST_SUMMARY_KEY,
          serializePluggyAutoSyncSummary({
            syncedAtIso,
            insertedCount: 0,
            updatedCount: 0,
            detectedRecurringCount: 0,
            accountsChecked: 0,
            rangeDays,
          }),
          null,
        );
        return;
      }

      const { dateFrom, dateTo } = computePluggyDateRange(rangeDays);
      const refs = await loadImportedStatementRefs();
      const snap = dataRef.current;
      let effectiveCreditCards: CreditCard[] = snap.creditCards;
      try {
        const rawLimitsRows = await db.query<{ value: string }>(
          'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL LIMIT 1',
          [CREDIT_CARD_LIMITS_CONFIG_KEY],
        );
        const existingLimits = parseCardLimitsConfig(rawLimitsRows[0]?.value);
        const missingCards = planPluggyCreditCardSync(
          nextSnap.accounts,
          snap.creditCards,
          nextSnap.duplicateItemIds,
          existingLimits,
        );
        if (missingCards.length > 0) {
          const ts = nowIso();
          const createdCards: CreditCard[] = [];
          const nextLimits: Record<string, number> = { ...existingLimits };
          await db.withTransactionAsync(async () => {
            for (const draft of missingCards) {
              const cardId = Crypto.randomUUID();
              await db.exec(
                'INSERT INTO credit_cards (id, user_id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)',
                [cardId, snap.userId, draft.name, draft.closingDay, draft.dueDay, draft.color, ts],
              );
              createdCards.push({
                id: cardId,
                userId: snap.userId,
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
              snap.userId,
            );
          });
          effectiveCreditCards = [...snap.creditCards, ...createdCards];
        }
      } catch (err) {
        console.warn('[usePluggyAutoSync] Auto card creation skipped:', err);
      }

      const bankNameMap = new Map<string, string>();
      for (const entry of storedItems) {
        const idLower = entry.itemId.toLowerCase();
        const synced = syncRes.items.find((it) => it.id.toLowerCase() === idLower);
        const itemAccounts = syncRes.accounts.filter((acc) => acc.itemId.toLowerCase() === idLower);
        bankNameMap.set(idLower, inferPluggyBankName(synced, itemAccounts, entry.nickname));
      }

      const bundles = await runWithConcurrency(
        targetAccounts,
        AUTO_SYNC_CONCURRENCY,
        async (account): Promise<PluggyFetchedAccountBundle | null> => {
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
              cardId: suggestCreditCardForPluggyAccount(account, effectiveCreditCards),
              transactions: txRes.transactions,
              truncated: txRes.truncated,
            };
          } catch {
            return null;
          }
        },
      );

      const validBundles = bundles.filter(
        (entry): entry is PluggyFetchedAccountBundle => entry !== null,
      );
      if (!mountedRef.current) return;

      let insertedCount = 0;
      let updatedCount = 0;
      let detectedRecurringCount = 0;

      if (validBundles.length > 0) {
        const preview = buildPluggyBatchPreview({
          bundles: validBundles,
          existingTransactions: snap.transactions,
          tags: snap.tags,
          tagKeywords: snap.tagKeywords,
          creditCards: effectiveCreditCards,
          knownRefs: refs,
          includePending: true,
          defaultOutflowType: 'daily',
          previewMode: 'batch',
          dismissedRecurringKeys: dismissedKeys,
        });
        detectedRecurringCount = preview.detectedRecurringBills.filter(
          (b) => !b.alreadyRecurring,
        ).length;

        const selectedRows = preview.items.filter((row) => row.selected);
        if (selectedRows.length > 0) {
          const payload = buildPluggyCommitPayload(selectedRows, snap.transactions);
          const result = await commitBankImport(payload, { userId: snap.userId });
          insertedCount = result.insertedCount;
          updatedCount = result.updatedCount;
          if (insertedCount > 0 || updatedCount > 0) {
            void syncNow();
            const msg =
              insertedCount > 0 && updatedCount > 0
                ? interpolate(t('pluggy_auto.toast_synced_both'), {
                    inserted: insertedCount,
                    updated: updatedCount,
                  })
                : insertedCount > 0
                  ? interpolate(t('pluggy_auto.toast_synced_new'), {
                      count: insertedCount,
                    })
                  : interpolate(t('pluggy_auto.toast_synced_updated'), {
                      count: updatedCount,
                    });

            const capturedRollovers = result.rolledOverRules;
            const capturedInsertedIds = result.insertedIds;
            showToast({
              message: msg,
              ...(capturedInsertedIds.length > 0
                ? {
                    actionLabel: t('toast.undo'),
                    durationMs: 7000,
                    onAction: () => {
                      void (async () => {
                        await softDeleteTransactions(capturedInsertedIds);
                        await rollbackBankImportRollovers(capturedRollovers);
                        void syncNow();
                        showToast({ message: t('pluggy.toast_undone') });
                      })();
                    },
                  }
                : { durationMs: 5000 }),
            });
          }
        }
      }

      const finishIso = new Date().toISOString();
      await setConfigValue(PLUGGY_AUTO_SYNC_LAST_AT_KEY, finishIso, null);
      await setConfigValue(
        PLUGGY_AUTO_SYNC_LAST_SUMMARY_KEY,
        serializePluggyAutoSyncSummary({
          syncedAtIso: finishIso,
          insertedCount,
          updatedCount,
          detectedRecurringCount,
          accountsChecked: validBundles.length,
          rangeDays,
        }),
        null,
      );
    } catch {
      // Background auto-sync stays silent on transient errors; user can always sync manually in /pluggy.
    } finally {
      runningRef.current = false;
    }
  }, [authLoading, isOwner, syncNow, t]);

  useEffect(() => {
    if (!isOwner || authLoading) return;
    const startTimer = setTimeout(() => {
      void runAutoSyncIfDue();
    }, 2500);

    if (Platform.OS !== 'web') {
      const sub = AppState.addEventListener('change', (nextState) => {
        if (nextState === 'active') {
          void runAutoSyncIfDue();
        }
      });
      return () => {
        clearTimeout(startTimer);
        sub.remove();
      };
    }

    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        void runAutoSyncIfDue();
      }
    };
    const onOnline = () => {
      void runAutoSyncIfDue();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', onOnline);
    }
    return () => {
      clearTimeout(startTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    };
  }, [authLoading, isOwner, runAutoSyncIfDue]);
}
