import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  ArrowLeftRight,
  CheckCircle2,
  CreditCard as CreditCardIcon,
  EyeOff,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react-native';
import {
  db,
  setConfigValue,
  useConfigValue,
  type CreditCard,
  type Tag,
  type Transaction,
} from '../../db/db';
import { useAuth } from '../../context/AuthContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { restoreTransactions, softDeleteTransactions } from '../../hooks/useTransaction';
import { useAppTheme } from '../../styles/theme';
import { getDateKey } from '../../utils/dateKey';
import {
  detectDuplicateTransactions,
  getClusterMemberKey,
  getClusterPairKeys,
  IGNORED_DUPLICATES_CONFIG_KEY,
  parseIgnoredDuplicatesConfig,
  serializeIgnoredDuplicatesConfig,
  type DuplicateCluster,
} from '../../utils/duplicateDetector';
import { interpolate } from '../../utils/interpolate';
import { AppIcon, type AppIconName } from '../AppIcon';
import { appAlert } from '../ui/AppAlertHost';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { showToast } from '../ui/ToastHost';

export interface DuplicateCleanupModalProps {
  visible: boolean;
  onClose: () => void;
}

type UndoBannerState =
  | { kind: 'delete'; ids: string[]; message: string }
  | { kind: 'ignore'; pairKeys: string[]; message: string };

const TYPE_TO_ICON: Record<Transaction['type'], AppIconName> = {
  income: 'entradas',
  expense: 'saidas',
  daily: 'diario',
  savings: 'economia',
  credit: 'cartao',
};

const TYPE_LABEL_KEY: Record<Transaction['type'], string> = {
  income: 'type.income',
  expense: 'type.expense',
  daily: 'type.daily',
  savings: 'type.savings',
  credit: 'type.credit',
};

function formatDateDisplay(dateValue: Date | string, language: 'pt' | 'en'): string {
  const key = getDateKey(dateValue);
  if (!key) return '';
  const parts = key.split('-');
  if (parts.length !== 3) return key;
  const [y, m, d] = parts;
  return language === 'en' ? `${m}/${d}/${y}` : `${d}/${m}/${y}`;
}

function darkenHex(hex: string, factor: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const raw = match[1];
  const r = Math.max(0, Math.min(255, Math.round(parseInt(raw.slice(0, 2), 16) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(parseInt(raw.slice(2, 4), 16) * factor)));
  const b = Math.max(0, Math.min(255, Math.round(parseInt(raw.slice(4, 6), 16) * factor)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

export const DuplicateCleanupModal: React.FC<DuplicateCleanupModalProps> = ({
  visible,
  onClose,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { transactions, tags, creditCards } = useFinanceData();
  const { user, syncNow } = useAuth();
  const { formatMoney } = usePrivacy();

  const rawIgnoredConfig = useConfigValue(IGNORED_DUPLICATES_CONFIG_KEY, '[]');
  const ignoredPairKeys = useMemo(
    () => parseIgnoredDuplicatesConfig(rawIgnoredConfig),
    [rawIgnoredConfig],
  );

  const [isBusy, setIsBusy] = useState(false);
  const [undoBanner, setUndoBanner] = useState<UndoBannerState | null>(null);
  const [keepOverrides, setKeepOverrides] = useState<Map<string, string>>(() => new Map());
  const [prevVisible, setPrevVisible] = useState(visible);

  const busyRef = useRef(false);
  const isMountedRef = useRef(true);
  const visibleRef = useRef(visible);
  const undoBannerRef = useRef<UndoBannerState | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (!visible) {
      setUndoBanner(null);
      setKeepOverrides(new Map());
    }
  }

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    undoBannerRef.current = undoBanner;
  }, [undoBanner]);

  useEffect(() => {
    visibleRef.current = visible;
    if (!visible) {
      clearUndoTimer();
    }
  }, [visible, clearUndoTimer]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearUndoTimer();
    };
  }, [clearUndoTimer]);

  const detection = useMemo(
    () => detectDuplicateTransactions(transactions, { ignoredPairKeys }),
    [transactions, ignoredPairKeys],
  );

  const { effectiveClusters, effectiveDuplicateCount, effectivePotentialSavings } = useMemo(() => {
    let totalWastedCents = 0;
    let totalDupes = 0;
    const nextClusters: DuplicateCluster[] = [];

    for (const cluster of detection.clusters) {
      const memberKey = getClusterMemberKey(cluster);
      const overrideKeepId = keepOverrides.get(memberKey);

      if (!overrideKeepId || overrideKeepId === cluster.keep.id) {
        let clusterWastedCents = 0;
        for (const dup of cluster.duplicates) {
          clusterWastedCents += Math.round(Number(dup.amount) * 100);
        }
        totalDupes += cluster.duplicates.length;
        totalWastedCents += clusterWastedCents;
        nextClusters.push(cluster);
        continue;
      }

      const allMembers = [cluster.keep, ...cluster.duplicates];
      const nextKeep = allMembers.find((tx) => tx.id === overrideKeepId);
      if (!nextKeep) {
        let clusterWastedCents = 0;
        for (const dup of cluster.duplicates) {
          clusterWastedCents += Math.round(Number(dup.amount) * 100);
        }
        totalDupes += cluster.duplicates.length;
        totalWastedCents += clusterWastedCents;
        nextClusters.push(cluster);
        continue;
      }

      const nextDuplicates = allMembers
        .filter((tx) => tx.id !== nextKeep.id)
        .sort((a, b) => {
          const keyA = getDateKey(a.date);
          const keyB = getDateKey(b.date);
          if (keyA !== keyB) return keyA < keyB ? -1 : 1;
          if (a.id === b.id) return 0;
          return a.id < b.id ? -1 : 1;
        });

      let clusterWastedCents = 0;
      for (const dup of nextDuplicates) {
        clusterWastedCents += Math.round(Number(dup.amount) * 100);
      }

      totalDupes += nextDuplicates.length;
      totalWastedCents += clusterWastedCents;

      nextClusters.push({
        ...cluster,
        keep: nextKeep,
        duplicates: nextDuplicates,
        amount: nextKeep.amount,
        dateKey: getDateKey(nextKeep.date) || cluster.dateKey,
        totalWastedAmount: clusterWastedCents / 100,
      });
    }

    return {
      effectiveClusters: nextClusters,
      effectiveDuplicateCount: totalDupes,
      effectivePotentialSavings: totalWastedCents / 100,
    };
  }, [detection.clusters, keepOverrides]);

  const tagMap = useMemo(() => {
    const map = new Map<string, Tag>();
    for (const tag of tags) {
      if (tag.deletedAt || !tag.name?.trim()) continue;
      map.set(tag.id, tag);
    }
    return map;
  }, [tags]);

  const cardMap = useMemo(() => {
    const map = new Map<string, CreditCard>();
    for (const card of creditCards) {
      if (card.deletedAt || !card.name?.trim()) continue;
      map.set(card.id, card);
    }
    return map;
  }, [creditCards]);

  const showInlineUndo = useCallback(
    (banner: UndoBannerState) => {
      clearUndoTimer();
      if (!isMountedRef.current || !visibleRef.current) return;
      setUndoBanner(banner);
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null;
        if (isMountedRef.current) {
          setUndoBanner(null);
        }
      }, 5000);
    },
    [clearUndoTimer],
  );

  const handleRestore = useCallback(
    async (ids: string[], fromInline = false) => {
      if (ids.length === 0 || busyRef.current) return;
      busyRef.current = true;
      if (isMountedRef.current) setIsBusy(true);
      try {
        if (fromInline) {
          clearUndoTimer();
          if (isMountedRef.current) setUndoBanner(null);
        }
        await restoreTransactions(ids);
        if (user) {
          void syncNow();
        }
        if (!fromInline) {
          showToast({ message: t('dupes.restored_toast') });
        }
      } catch {
        showToast({ message: t('common.error') });
      } finally {
        busyRef.current = false;
        if (isMountedRef.current) setIsBusy(false);
      }
    },
    [clearUndoTimer, syncNow, t, user],
  );

  const handleUndoIgnore = useCallback(
    async (pairKeys: string[], fromInline = false) => {
      const uniqueKeys = Array.from(new Set(pairKeys.filter(Boolean)));
      if (uniqueKeys.length === 0 || busyRef.current) return;
      busyRef.current = true;
      if (isMountedRef.current) setIsBusy(true);
      try {
        await db.withTransactionAsync(async () => {
          const rows = await db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [IGNORED_DUPLICATES_CONFIG_KEY],
          );
          const nextSet = new Set(parseIgnoredDuplicatesConfig(rows[0]?.value));
          for (const key of uniqueKeys) {
            nextSet.delete(key);
          }
          await setConfigValue(
            IGNORED_DUPLICATES_CONFIG_KEY,
            serializeIgnoredDuplicatesConfig(nextSet),
            user?.id ?? null,
          );
        });
        if (fromInline) {
          clearUndoTimer();
          if (isMountedRef.current) setUndoBanner(null);
        }
        if (user) {
          void syncNow();
        }
        if (!fromInline) {
          showToast({ message: t('dupes_v2.ignore_restored_toast') });
        }
      } catch {
        showToast({ message: t('common.error') });
      } finally {
        busyRef.current = false;
        if (isMountedRef.current) setIsBusy(false);
      }
    },
    [clearUndoTimer, syncNow, t, user],
  );

  const handleClose = useCallback(() => {
    if (busyRef.current) return;
    clearUndoTimer();
    const activeBanner = undoBanner;
    setUndoBanner(null);
    setKeepOverrides(new Map());
    if (activeBanner) {
      showToast({
        message: activeBanner.message,
        actionLabel: t('toast.undo'),
        durationMs: 5000,
        onAction: () => {
          if (activeBanner.kind === 'delete') {
            void handleRestore(activeBanner.ids, false);
          } else {
            void handleUndoIgnore(activeBanner.pairKeys, false);
          }
        },
      });
    }
    onClose();
  }, [clearUndoTimer, handleRestore, handleUndoIgnore, onClose, t, undoBanner]);

  const handleDeleteIds = useCallback(
    async (ids: string[]) => {
      const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
      if (uniqueIds.length === 0 || busyRef.current) return;

      const removesAllRemaining = effectiveDuplicateCount - uniqueIds.length <= 0;
      const message =
        uniqueIds.length === 1
          ? t('dupes.removed_one_toast')
          : interpolate(t('dupes.removed_many_toast'), { count: uniqueIds.length });

      busyRef.current = true;
      if (isMountedRef.current) setIsBusy(true);
      try {
        await softDeleteTransactions(uniqueIds);
        if (user) {
          void syncNow();
        }

        if (removesAllRemaining || !isMountedRef.current || !visibleRef.current) {
          clearUndoTimer();
          if (isMountedRef.current) {
            setUndoBanner(null);
            if (removesAllRemaining) {
              setKeepOverrides(new Map());
            }
          }
          if (removesAllRemaining && isMountedRef.current && visibleRef.current) {
            onClose();
          }
          showToast({
            message,
            actionLabel: t('toast.undo'),
            durationMs: 5000,
            onAction: () => {
              void handleRestore(uniqueIds, false);
            },
          });
          return;
        }

        showInlineUndo({ kind: 'delete', ids: uniqueIds, message });
      } catch {
        showToast({ message: t('common.error') });
      } finally {
        busyRef.current = false;
        if (isMountedRef.current) setIsBusy(false);
      }
    },
    [
      clearUndoTimer,
      effectiveDuplicateCount,
      handleRestore,
      onClose,
      showInlineUndo,
      syncNow,
      t,
      user,
    ],
  );

  const handleIgnoreCluster = useCallback(
    async (cluster: DuplicateCluster) => {
      const pairKeys = getClusterPairKeys(cluster);
      if (pairKeys.length === 0 || busyRef.current) return;

      const message = t('dupes_v2.ignored_toast');
      const memberKey = getClusterMemberKey(cluster);

      busyRef.current = true;
      if (isMountedRef.current) setIsBusy(true);
      try {
        const addedKeys: string[] = [];
        await db.withTransactionAsync(async () => {
          const rows = await db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [IGNORED_DUPLICATES_CONFIG_KEY],
          );
          const nextSet = new Set(parseIgnoredDuplicatesConfig(rows[0]?.value));
          for (const key of pairKeys) {
            if (!nextSet.has(key)) {
              nextSet.add(key);
              addedKeys.push(key);
            }
          }
          await setConfigValue(
            IGNORED_DUPLICATES_CONFIG_KEY,
            serializeIgnoredDuplicatesConfig(nextSet),
            user?.id ?? null,
          );
        });
        if (user) {
          void syncNow();
        }
        if (isMountedRef.current) {
          setKeepOverrides((prev) => {
            if (!prev.has(memberKey)) return prev;
            const next = new Map(prev);
            next.delete(memberKey);
            return next;
          });
        }

        if (addedKeys.length === 0) {
          showToast({ message });
          return;
        }

        if (!isMountedRef.current || !visibleRef.current) {
          clearUndoTimer();
          showToast({
            message,
            actionLabel: t('toast.undo'),
            durationMs: 5000,
            onAction: () => {
              void handleUndoIgnore(addedKeys, false);
            },
          });
          return;
        }

        showInlineUndo({ kind: 'ignore', pairKeys: addedKeys, message });
      } catch {
        showToast({ message: t('common.error') });
      } finally {
        busyRef.current = false;
        if (isMountedRef.current) setIsBusy(false);
      }
    },
    [clearUndoTimer, handleUndoIgnore, showInlineUndo, syncNow, t, user],
  );

  const handleResetIgnored = useCallback(async () => {
    if (busyRef.current || ignoredPairKeys.length === 0) return;
    busyRef.current = true;
    if (isMountedRef.current) setIsBusy(true);
    try {
      await db.withTransactionAsync(async () => {
        await setConfigValue(
          IGNORED_DUPLICATES_CONFIG_KEY,
          serializeIgnoredDuplicatesConfig([]),
          user?.id ?? null,
        );
      });
      if (undoBannerRef.current?.kind === 'ignore') {
        clearUndoTimer();
        if (isMountedRef.current) {
          setUndoBanner(null);
        }
      }
      if (user) {
        void syncNow();
      }
      showToast({ message: t('dupes_v2.reset_ignored_toast') });
    } catch {
      showToast({ message: t('common.error') });
    } finally {
      busyRef.current = false;
      if (isMountedRef.current) setIsBusy(false);
    }
  }, [clearUndoTimer, ignoredPairKeys.length, syncNow, t, user]);

  const handleSwapKeep = useCallback((cluster: DuplicateCluster, nextKeepId: string) => {
    if (busyRef.current) return;
    const memberKey = getClusterMemberKey(cluster);
    setKeepOverrides((prev) => {
      const next = new Map(prev);
      next.set(memberKey, nextKeepId);
      return next;
    });
  }, []);

  const handleCleanAll = useCallback(() => {
    if (busyRef.current || effectiveClusters.length === 0) return;
    const allIds = effectiveClusters.flatMap((cluster) =>
      cluster.duplicates.map((dup) => dup.id),
    );
    if (allIds.length === 0) return;

    const body = interpolate(t('dupes_v2.clean_all_confirm_body'), {
      count: allIds.length,
      amount: formatMoney(effectivePotentialSavings, language),
    });

    appAlert(t('dupes_v2.clean_all_confirm_title'), body, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('dupes_v2.clean_all_confirm_cta'),
        style: 'destructive',
        onPress: () => {
          void handleDeleteIds(allIds);
        },
      },
    ]);
  }, [
    effectiveClusters,
    effectivePotentialSavings,
    formatMoney,
    handleDeleteIds,
    language,
    t,
  ]);

  const handleCleanCluster = useCallback(
    (cluster: DuplicateCluster) => {
      const clusterIds = cluster.duplicates.map((dup) => dup.id);
      void handleDeleteIds(clusterIds);
    },
    [handleDeleteIds],
  );

  const countLabel =
    effectiveDuplicateCount === 1
      ? t('dupes.summary_count_one')
      : interpolate(t('dupes.summary_count_many'), { count: effectiveDuplicateCount });

  const undoBgColor = isDark ? colors.surface : colors.primary;
  const undoTextColor = isDark ? colors.textPrimary : '#FFFFFF';
  const dangerColor = isDark ? colors.redDark : darkenHex(colors.red, 0.72);
  const safeGreen = isDark ? colors.greenDark : darkenHex(colors.green, 0.68);

  return (
    <ResponsiveModal visible={visible} onClose={handleClose} maxWidth={540}>
      <View style={styles.modalContainer}>
        <View style={styles.header}>
          <View style={styles.headerTextWrap}>
            <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
              {t('dupes.modal_title')}
            </Text>
            <Text style={[styles.headerSubtitle, { color: colors.textSecondary }]}>
              {t('dupes.modal_subtitle')}
            </Text>
          </View>
          <Pressable
            onPress={handleClose}
            disabled={isBusy}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            accessibilityState={{ disabled: isBusy }}
            style={({ pressed }) => [
              styles.closeBtn,
              { backgroundColor: colors.surface, opacity: isBusy ? 0.5 : pressed ? 0.7 : 1 },
            ]}
          >
            <X size={18} color={colors.textPrimary} />
          </Pressable>
        </View>

        {undoBanner && (
          <View
            accessible
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            style={[styles.inlineUndoBanner, { backgroundColor: undoBgColor }]}
          >
            <Text style={[styles.inlineUndoText, { color: undoTextColor }]} numberOfLines={2}>
              {undoBanner.message}
            </Text>
            <Pressable
              onPress={() => {
                if (undoBanner.kind === 'delete') {
                  void handleRestore(undoBanner.ids, true);
                } else {
                  void handleUndoIgnore(undoBanner.pairKeys, true);
                }
              }}
              disabled={isBusy}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityState={{ disabled: isBusy }}
              style={({ pressed }) => [
                styles.inlineUndoBtn,
                { backgroundColor: colors.brand, opacity: isBusy ? 0.5 : pressed ? 0.8 : 1 },
              ]}
            >
              <RotateCcw size={13} color={colors.brandOn} strokeWidth={2.2} />
              <Text style={[styles.inlineUndoBtnText, { color: colors.brandOn }]}>
                {t('toast.undo')}
              </Text>
            </Pressable>
          </View>
        )}

        {effectiveClusters.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.surface }]}>
            <CheckCircle2 size={34} color={safeGreen} strokeWidth={2} />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('dupes.empty_title')}
            </Text>
            <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
              {t('dupes.empty_subtitle')}
            </Text>
            {ignoredPairKeys.length > 0 && (
              <Pressable
                onPress={() => {
                  void handleResetIgnored();
                }}
                disabled={isBusy}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityState={{ disabled: isBusy }}
                style={({ pressed }) => [
                  styles.resetIgnoredBtn,
                  {
                    backgroundColor: colors.cardBg,
                    opacity: isBusy ? 0.5 : pressed ? 0.7 : 1,
                  },
                ]}
              >
                <RotateCcw size={13} color={colors.textSecondary} strokeWidth={2} />
                <Text style={[styles.resetIgnoredText, { color: colors.textSecondary }]}>
                  {interpolate(t('dupes_v2.reset_ignored'), { count: ignoredPairKeys.length })}
                </Text>
              </Pressable>
            )}
          </View>
        ) : (
          <>
            <View style={[styles.summaryBar, { backgroundColor: colors.surface }]}>
              <View style={styles.summaryStats}>
                <Text style={[styles.summaryCount, { color: colors.textPrimary }]}>
                  {countLabel}
                </Text>
                <Text style={[styles.summarySavings, { color: colors.textSecondary }]}>
                  {t('dupes.potential_savings')}:{' '}
                  <Text style={[styles.tabularValue, { color: colors.brandText, fontWeight: '600' }]}>
                    {formatMoney(effectivePotentialSavings, language)}
                  </Text>
                </Text>
              </View>
              <Pressable
                onPress={handleCleanAll}
                disabled={isBusy}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityState={{ disabled: isBusy }}
                style={({ pressed }) => [
                  styles.cleanAllBtn,
                  {
                    backgroundColor: colors.brand,
                    opacity: isBusy ? 0.5 : pressed ? 0.85 : 1,
                  },
                ]}
              >
                <Trash2 size={14} color={colors.brandOn} strokeWidth={2.2} />
                <Text style={[styles.cleanAllText, { color: colors.brandOn }]}>
                  {t('dupes.clean_all')}
                </Text>
              </Pressable>
            </View>

            <ScrollView
              style={styles.scrollArea}
              contentContainerStyle={styles.scrollContent}
              showsVerticalScrollIndicator={false}
            >
              {effectiveClusters.map((cluster) => {
                const keepTag = cluster.keep.tagId ? tagMap.get(cluster.keep.tagId) : undefined;
                const keepCard = cluster.keep.cardId ? cardMap.get(cluster.keep.cardId) : undefined;
                const keepDesc = cluster.keep.description.trim();

                return (
                  <View
                    key={cluster.id}
                    style={[styles.clusterCard, { backgroundColor: colors.surface }]}
                  >
                    <View style={styles.clusterHeader}>
                      <View style={styles.clusterHeaderLeft}>
                        <AppIcon name={TYPE_TO_ICON[cluster.type]} size={26} />
                        <View style={styles.clusterHeaderMeta}>
                          <Text
                            style={[styles.clusterTypeText, { color: colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {t(TYPE_LABEL_KEY[cluster.type])}
                          </Text>
                          <Text style={[styles.clusterWastedText, { color: colors.textSecondary }]}>
                            <Text style={styles.tabularValue}>
                              {formatMoney(cluster.totalWastedAmount, language)}
                            </Text>
                          </Text>
                        </View>
                      </View>
                      <View style={styles.clusterHeaderActions}>
                        <Pressable
                          onPress={() => {
                            void handleIgnoreCluster(cluster);
                          }}
                          disabled={isBusy}
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityLabel={interpolate(t('dupes_v2.ignore_cluster_a11y'), {
                            description: keepDesc,
                          })}
                          accessibilityState={{ disabled: isBusy }}
                          style={({ pressed }) => [
                            styles.ignoreClusterBtn,
                            { opacity: isBusy ? 0.5 : pressed ? 0.7 : 1 },
                          ]}
                        >
                          <EyeOff size={13} color={colors.textSecondary} strokeWidth={2} />
                          <Text style={[styles.ignoreClusterText, { color: colors.textSecondary }]}>
                            {t('dupes_v2.ignore_cluster')}
                          </Text>
                        </Pressable>
                        {cluster.duplicates.length > 1 && (
                          <Pressable
                            onPress={() => handleCleanCluster(cluster)}
                            disabled={isBusy}
                            hitSlop={6}
                            accessibilityRole="button"
                            accessibilityState={{ disabled: isBusy }}
                            style={({ pressed }) => [
                              styles.cleanClusterBtn,
                              { opacity: isBusy ? 0.5 : pressed ? 0.7 : 1 },
                            ]}
                          >
                            <Text style={[styles.cleanClusterText, { color: colors.brandText }]}>
                              {t('dupes.clean_cluster')}
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    </View>

                    <View style={[styles.hairline, { backgroundColor: colors.border }]} />

                    <View style={styles.txRow}>
                      <View style={styles.txInfo}>
                        <Text
                          style={[styles.txDesc, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {keepDesc}
                        </Text>
                        <View style={styles.txMetaLine}>
                          <Text style={[styles.roleLabel, { color: safeGreen }]}>
                            {t('dupes.keep_label')}
                          </Text>
                          <Text style={[styles.txDate, { color: colors.textSecondary }]}>
                            {formatDateDisplay(cluster.keep.date, language)}
                          </Text>
                          {keepCard && (
                            <View style={styles.cardInline}>
                              <CreditCardIcon
                                size={11}
                                color={colors.textSecondary}
                                strokeWidth={2}
                              />
                              <Text
                                style={[styles.cardName, { color: colors.textSecondary }]}
                                numberOfLines={1}
                              >
                                {keepCard.name}
                              </Text>
                            </View>
                          )}
                          {keepTag && (
                            <View style={styles.tagInline}>
                              <View style={[styles.tagDot, { backgroundColor: keepTag.color }]} />
                              <Text
                                style={[styles.tagName, { color: colors.textSecondary }]}
                                numberOfLines={1}
                              >
                                {keepTag.name}
                              </Text>
                            </View>
                          )}
                        </View>
                      </View>
                      <Text style={[styles.txAmount, { color: colors.textPrimary }]}>
                        {formatMoney(cluster.keep.amount, language)}
                      </Text>
                    </View>

                    {cluster.duplicates.map((dup) => {
                      const dupTag = dup.tagId ? tagMap.get(dup.tagId) : undefined;
                      const dupCard = dup.cardId ? cardMap.get(dup.cardId) : undefined;
                      const dupDesc = dup.description.trim();
                      return (
                        <React.Fragment key={dup.id}>
                          <View style={[styles.hairline, { backgroundColor: colors.border }]} />
                          <View style={styles.txRow}>
                            <View style={styles.txInfo}>
                              <Text
                                style={[styles.txDesc, { color: colors.textSecondary }]}
                                numberOfLines={1}
                              >
                                {dupDesc}
                              </Text>
                              <View style={styles.txMetaLine}>
                                <Text style={[styles.roleLabel, { color: dangerColor }]}>
                                  {t('dupes.dupe_label')}
                                </Text>
                                <Text style={[styles.txDate, { color: colors.textMuted }]}>
                                  {formatDateDisplay(dup.date, language)}
                                </Text>
                                {dupCard && (
                                  <View style={styles.cardInline}>
                                    <CreditCardIcon
                                      size={11}
                                      color={colors.textMuted}
                                      strokeWidth={2}
                                    />
                                    <Text
                                      style={[styles.cardName, { color: colors.textMuted }]}
                                      numberOfLines={1}
                                    >
                                      {dupCard.name}
                                    </Text>
                                  </View>
                                )}
                                {dupTag && (
                                  <View style={styles.tagInline}>
                                    <View
                                      style={[styles.tagDot, { backgroundColor: dupTag.color }]}
                                    />
                                    <Text
                                      style={[styles.tagName, { color: colors.textMuted }]}
                                      numberOfLines={1}
                                    >
                                      {dupTag.name}
                                    </Text>
                                  </View>
                                )}
                              </View>
                            </View>

                            <View style={styles.dupActions}>
                              <Text style={[styles.txAmount, { color: colors.textSecondary }]}>
                                {formatMoney(dup.amount, language)}
                              </Text>
                              <View style={styles.dupBtnGroup}>
                                <Pressable
                                  onPress={() => handleSwapKeep(cluster, dup.id)}
                                  disabled={isBusy}
                                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                                  accessibilityRole="button"
                                  accessibilityLabel={interpolate(t('dupes_v2.swap_keep_a11y'), {
                                    description: dupDesc,
                                  })}
                                  accessibilityState={{ disabled: isBusy }}
                                  style={({ pressed }) => [
                                    styles.swapBtn,
                                    {
                                      backgroundColor: colors.cardBg,
                                      opacity: isBusy ? 0.5 : pressed ? 0.7 : 1,
                                    },
                                  ]}
                                >
                                  <ArrowLeftRight
                                    size={14}
                                    color={colors.textSecondary}
                                    strokeWidth={2.1}
                                  />
                                </Pressable>
                                <Pressable
                                  onPress={() => {
                                    void handleDeleteIds([dup.id]);
                                  }}
                                  disabled={isBusy}
                                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                                  accessibilityRole="button"
                                  accessibilityLabel={`${t('dupes.remove_one')} ${dupDesc}`}
                                  accessibilityState={{ disabled: isBusy }}
                                  style={({ pressed }) => [
                                    styles.removeBtn,
                                    {
                                      backgroundColor: colors.cardBg,
                                      opacity: isBusy ? 0.5 : pressed ? 0.7 : 1,
                                    },
                                  ]}
                                >
                                  <Trash2 size={14} color={dangerColor} strokeWidth={2.2} />
                                </Pressable>
                              </View>
                            </View>
                          </View>
                        </React.Fragment>
                      );
                    })}
                  </View>
                );
              })}
            </ScrollView>

            {ignoredPairKeys.length > 0 && (
              <View style={styles.resetIgnoredFooter}>
                <Pressable
                  onPress={() => {
                    void handleResetIgnored();
                  }}
                  disabled={isBusy}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: isBusy }}
                  style={({ pressed }) => [
                    styles.resetIgnoredQuietBtn,
                    { opacity: isBusy ? 0.5 : pressed ? 0.7 : 1 },
                  ]}
                >
                  <RotateCcw size={13} color={colors.textSecondary} strokeWidth={2} />
                  <Text style={[styles.resetIgnoredText, { color: colors.textSecondary }]}>
                    {interpolate(t('dupes_v2.reset_ignored'), { count: ignoredPairKeys.length })}
                  </Text>
                </Pressable>
              </View>
            )}
          </>
        )}
      </View>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  modalContainer: {
    padding: 20,
    gap: 14,
    flexShrink: 1,
    width: '100%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerTextWrap: {
    flex: 1,
    gap: 4,
  },
  headerTitle: {
    fontSize: 19,
    fontWeight: '600',
  },
  headerSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineUndoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
  },
  inlineUndoText: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '500',
  },
  inlineUndoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  inlineUndoBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  summaryBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 10,
  },
  summaryStats: {
    flex: 1,
    minWidth: 120,
    gap: 2,
  },
  summaryCount: {
    fontSize: 14.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  summarySavings: {
    fontSize: 12.5,
  },
  tabularValue: {
    fontVariant: ['tabular-nums'],
  },
  cleanAllBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  cleanAllText: {
    fontSize: 13,
    fontWeight: '600',
  },
  scrollArea: {
    flexShrink: 1,
  },
  scrollContent: {
    gap: 12,
    paddingBottom: 4,
  },
  clusterCard: {
    borderRadius: 10,
    overflow: 'hidden',
  },
  clusterHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  clusterHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    minWidth: 120,
  },
  clusterHeaderMeta: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'column',
    gap: 1,
  },
  clusterTypeText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  clusterWastedText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  clusterHeaderActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 12,
  },
  ignoreClusterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 32,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 8,
    justifyContent: 'center',
  },
  ignoreClusterText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  cleanClusterBtn: {
    minHeight: 32,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderRadius: 8,
    justifyContent: 'center',
  },
  cleanClusterText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
  txRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  txInfo: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  roleLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  txDesc: {
    fontSize: 14,
    fontWeight: '600',
  },
  txMetaLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 7,
    rowGap: 2,
  },
  txDate: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  cardInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  cardName: {
    fontSize: 12,
    flexShrink: 1,
  },
  tagInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  tagDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  tagName: {
    fontSize: 12,
    flexShrink: 1,
  },
  txAmount: {
    fontSize: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  dupActions: {
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 6,
  },
  dupBtnGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  swapBtn: {
    minWidth: 36,
    minHeight: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  removeBtn: {
    minWidth: 36,
    minHeight: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCard: {
    borderRadius: 10,
    paddingVertical: 32,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '600',
    marginTop: 4,
  },
  emptySubtitle: {
    fontSize: 13.5,
    textAlign: 'center',
    lineHeight: 19,
  },
  resetIgnoredBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  resetIgnoredFooter: {
    alignItems: 'center',
    paddingTop: 2,
  },
  resetIgnoredQuietBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  resetIgnoredText: {
    fontSize: 12.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
});
