import { useCallback, useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { db, setConfigValue } from '../db/db';
import { useAuth } from '../context/AuthContext';
import { useFinanceData } from '../context/FinanceDataContext';
import { useLanguage } from '../context/LanguageContext';
import { softDeleteTransactions } from '../hooks/useTransaction';
import { commitBankImport, loadImportedStatementRefs } from '../services/bankImportCommit';
import {
  fetchPluggyAccountTransactions,
  fetchPluggyStatus,
  loadStoredPluggyItems,
  saveStoredPluggyItems,
  syncPluggyItems,
} from '../services/pluggyPassport';
import { showToast } from '../components/ui/ToastHost';
import { interpolate } from '../utils/interpolate';
import { isPluggyPassportOwner } from '../utils/pluggyAccess';
import {
  buildPluggyBatchPreview,
  buildPluggyCommitPayload,
  type PluggyFetchedAccountBundle,
} from '../utils/pluggyAutoImport';
import {
  PLUGGY_AUTO_SYNC_ENABLED_KEY,
  PLUGGY_AUTO_SYNC_LAST_AT_KEY,
  computePluggyAutoSyncRangeDays,
  parsePluggyAutoSyncEnabled,
  shouldRunPluggyAutoSync,
} from '../utils/pluggyAutoSync';
import {
  computePluggyDateRange,
  suggestCreditCardForPluggyAccount,
  type StoredPluggyItem,
} from '../utils/pluggyPassport';
import {
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  buildPluggyAccountsSnapshot,
  detectDuplicatePluggyItems,
  inferPluggyBankName,
  runWithConcurrency,
} from '../utils/pluggySmart';

const AUTO_SYNC_CONCURRENCY = 2;

/**
 * Owner-only zero-tap Pluggy auto-sync runner.
 * Runs quietly on startup and foreground resume when the 4-hour cooldown has elapsed:
 * auto-hydrates server Pluggy items if local list is empty, refreshes balances, pulls
 * debit/credit/installment/utility transactions, commits new safe rows into SQLite,
 * and shows a calm Undo toast only when new rows were added or updated.
 */
export function usePluggyAutoSync(): void {
  const { user, loading: authLoading, syncNow } = useAuth();
  const { transactions, tags, tagKeywords, creditCards } = useFinanceData();
  const { t } = useLanguage();

  const isOwner = isPluggyPassportOwner(user);
  const runningRef = useRef(false);
  const mountedRef = useRef(true);

  const dataRef = useRef({ transactions, tags, tagKeywords, creditCards, userId: user?.id ?? null });
  dataRef.current = { transactions, tags, tagKeywords, creditCards, userId: user?.id ?? null };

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
        'SELECT key, value FROM config WHERE key IN (?, ?) AND deleted_at IS NULL',
        [PLUGGY_AUTO_SYNC_ENABLED_KEY, PLUGGY_AUTO_SYNC_LAST_AT_KEY],
      );
      const cfgMap = new Map(cfgRows.map((r) => [r.key, r.value]));
      const enabled = parsePluggyAutoSyncEnabled(cfgMap.get(PLUGGY_AUTO_SYNC_ENABLED_KEY));
      const lastIso = cfgMap.get(PLUGGY_AUTO_SYNC_LAST_AT_KEY) ?? null;

      if (
        !shouldRunPluggyAutoSync({
          isOwner,
          enabled,
          isOnline,
          nowMs: Date.now(),
          lastAutoSyncIso: lastIso,
        })
      ) {
        return;
      }

      let storedItems: StoredPluggyItem[] = await loadStoredPluggyItems();
      if (storedItems.length === 0) {
        const status = await fetchPluggyStatus();
        if (!status.configured || status.defaultItemIds.length === 0) return;
        storedItems = status.defaultItemIds.map((itemId) => ({ itemId }));
        await saveStoredPluggyItems(storedItems);
      }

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

      if (targetAccounts.length === 0) {
        await setConfigValue(PLUGGY_AUTO_SYNC_LAST_AT_KEY, syncRes.syncedAt, null);
        return;
      }

      const rangeDays = computePluggyAutoSyncRangeDays(lastIso);
      const { dateFrom, dateTo } = computePluggyDateRange(rangeDays);
      const refs = await loadImportedStatementRefs();
      const snap = dataRef.current;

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
              cardId: suggestCreditCardForPluggyAccount(account, snap.creditCards),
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

      if (validBundles.length > 0) {
        const preview = buildPluggyBatchPreview({
          bundles: validBundles,
          existingTransactions: snap.transactions,
          tags: snap.tags,
          tagKeywords: snap.tagKeywords,
          creditCards: snap.creditCards,
          knownRefs: refs,
          includePending: true,
          defaultOutflowType: 'daily',
          previewMode: 'batch',
        });

        const selectedRows = preview.items.filter((row) => row.selected);
        if (selectedRows.length > 0) {
          const payload = buildPluggyCommitPayload(selectedRows, snap.transactions);
          const result = await commitBankImport(payload, { userId: snap.userId });
          if (result.insertedCount > 0 || result.updatedCount > 0) {
            void syncNow();
            const msg =
              result.insertedCount > 0 && result.updatedCount > 0
                ? interpolate(t('pluggy_auto.toast_synced_both'), {
                    inserted: result.insertedCount,
                    updated: result.updatedCount,
                  })
                : result.insertedCount > 0
                  ? interpolate(t('pluggy_auto.toast_synced_new'), {
                      count: result.insertedCount,
                    })
                  : interpolate(t('pluggy_auto.toast_synced_updated'), {
                      count: result.updatedCount,
                    });

            showToast({
              message: msg,
              ...(result.insertedIds.length > 0
                ? {
                    actionLabel: t('toast.undo'),
                    durationMs: 7000,
                    onAction: () => {
                      void softDeleteTransactions(result.insertedIds).then(() => {
                        void syncNow();
                        showToast({ message: t('pluggy.toast_undone') });
                      });
                    },
                  }
                : { durationMs: 5000 }),
            });
          }
        }
      }

      await setConfigValue(PLUGGY_AUTO_SYNC_LAST_AT_KEY, new Date().toISOString(), null);
    } catch {
      // Background auto-sync stays silent on transient network errors; user can always sync in /pluggy.
    } finally {
      runningRef.current = false;
    }
  }, [authLoading, isOwner, syncNow, t]);

  useEffect(() => {
    if (!isOwner || authLoading) return;
    // Slight startup delay so initial SQLite hydration & UI render finish first.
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
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisible);
    }
    return () => {
      clearTimeout(startTimer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
    };
  }, [authLoading, isOwner, runAutoSyncIfDue]);
}
