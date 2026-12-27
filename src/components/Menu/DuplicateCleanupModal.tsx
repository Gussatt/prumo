import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { CheckCircle2, RotateCcw, Trash2, X } from 'lucide-react-native';
import type { Tag, Transaction } from '../../db/db';
import { useAuth } from '../../context/AuthContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { restoreTransactions, softDeleteTransactions } from '../../hooks/useTransaction';
import { useAppTheme } from '../../styles/theme';
import { getDateKey } from '../../utils/dateKey';
import {
  detectDuplicateTransactions,
  type DuplicateCluster,
} from '../../utils/duplicateDetector';
import { AppIcon, type AppIconName } from '../AppIcon';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { showToast } from '../ui/ToastHost';

export interface DuplicateCleanupModalProps {
  visible: boolean;
  onClose: () => void;
}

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
  const { transactions, tags } = useFinanceData();
  const { user, syncNow } = useAuth();
  const { formatMoney } = usePrivacy();

  const [isBusy, setIsBusy] = useState(false);
  const [undoBanner, setUndoBanner] = useState<{ ids: string[]; message: string } | null>(null);
  const [prevVisible, setPrevVisible] = useState(visible);

  const busyRef = useRef(false);
  const isMountedRef = useRef(true);
  const visibleRef = useRef(visible);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (!visible) {
      setUndoBanner(null);
    }
  }

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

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
    () => detectDuplicateTransactions(transactions),
    [transactions],
  );

  const tagMap = useMemo(() => {
    const map = new Map<string, Tag>();
    for (const tag of tags) {
      map.set(tag.id, tag);
    }
    return map;
  }, [tags]);

  const showInlineUndo = useCallback(
    (ids: string[], message: string) => {
      clearUndoTimer();
      if (!isMountedRef.current || !visibleRef.current) return;
      setUndoBanner({ ids, message });
      undoTimerRef.current = setTimeout(() => {
        undoTimerRef.current = null;
        if (isMountedRef.current) {
          setUndoBanner(null);
        }
      }, 5000);
    },
    [clearUndoTimer],
  );

  const handleClose = useCallback(() => {
    if (busyRef.current) return;
    clearUndoTimer();
    setUndoBanner(null);
    onClose();
  }, [clearUndoTimer, onClose]);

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

  const handleDeleteIds = useCallback(
    async (ids: string[]) => {
      const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
      if (uniqueIds.length === 0 || busyRef.current) return;

      const removesAllRemaining = detection.duplicateCount - uniqueIds.length <= 0;
      const message =
        uniqueIds.length === 1
          ? t('dupes.removed_one_toast')
          : t('dupes.removed_many_toast').replace('{count}', String(uniqueIds.length));

      busyRef.current = true;
      if (isMountedRef.current) setIsBusy(true);
      try {
        await softDeleteTransactions(uniqueIds);
        if (user) {
          void syncNow();
        }

        if (removesAllRemaining || !isMountedRef.current || !visibleRef.current) {
          clearUndoTimer();
          if (isMountedRef.current) setUndoBanner(null);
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

        showInlineUndo(uniqueIds, message);
      } catch {
        showToast({ message: t('common.error') });
      } finally {
        busyRef.current = false;
        if (isMountedRef.current) setIsBusy(false);
      }
    },
    [
      clearUndoTimer,
      detection.duplicateCount,
      handleRestore,
      onClose,
      showInlineUndo,
      syncNow,
      t,
      user,
    ],
  );

  const handleCleanAll = useCallback(() => {
    const allIds = detection.clusters.flatMap((cluster) =>
      cluster.duplicates.map((dup) => dup.id),
    );
    void handleDeleteIds(allIds);
  }, [detection.clusters, handleDeleteIds]);

  const handleCleanCluster = useCallback(
    (cluster: DuplicateCluster) => {
      const clusterIds = cluster.duplicates.map((dup) => dup.id);
      void handleDeleteIds(clusterIds);
    },
    [handleDeleteIds],
  );

  const countLabel =
    detection.duplicateCount === 1
      ? t('dupes.summary_count_one')
      : t('dupes.summary_count_many').replace('{count}', String(detection.duplicateCount));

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
            style={[
              styles.inlineUndoBanner,
              {
                backgroundColor: undoBgColor,
                borderColor: isDark ? colors.border : 'transparent',
                borderWidth: isDark ? 1 : 0,
              },
            ]}
          >
            <Text style={[styles.inlineUndoText, { color: undoTextColor }]} numberOfLines={2}>
              {undoBanner.message}
            </Text>
            <Pressable
              onPress={() => {
                void handleRestore(undoBanner.ids, true);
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
              <RotateCcw size={13} color={colors.brandOn} strokeWidth={2.4} />
              <Text style={[styles.inlineUndoBtnText, { color: colors.brandOn }]}>
                {t('toast.undo')}
              </Text>
            </Pressable>
          </View>
        )}

        {detection.clusters.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.surface }]}>
            <CheckCircle2 size={36} color={safeGreen} strokeWidth={2} />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('dupes.empty_title')}
            </Text>
            <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
              {t('dupes.empty_subtitle')}
            </Text>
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
                  <Text style={[styles.tabularValue, { color: colors.brandText, fontWeight: '700' }]}>
                    {formatMoney(detection.potentialSavings, language)}
                  </Text>
                </Text>
              </View>
              <Pressable
                onPress={handleCleanAll}
                disabled={isBusy}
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
                <Trash2 size={14} color={colors.brandOn} strokeWidth={2.3} />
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
              {detection.clusters.map((cluster) => {
                const keepTag = cluster.keep.tagId ? tagMap.get(cluster.keep.tagId) : undefined;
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

                    <View style={[styles.hairline, { backgroundColor: colors.border }]} />

                    <View style={styles.txRow}>
                      <View style={styles.txInfo}>
                        <Text
                          style={[styles.txDesc, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {cluster.keep.description.trim()}
                        </Text>
                        <View style={styles.txMetaLine}>
                          <Text style={[styles.roleLabel, { color: safeGreen }]}>
                            {t('dupes.keep_label')}
                          </Text>
                          <Text style={[styles.txDate, { color: colors.textSecondary }]}>
                            {formatDateDisplay(cluster.keep.date, language)}
                          </Text>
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
                              <Pressable
                                onPress={() => {
                                  void handleDeleteIds([dup.id]);
                                }}
                                disabled={isBusy}
                                hitSlop={8}
                                accessibilityRole="button"
                                accessibilityLabel={`${t('dupes.remove_one')} ${dupDesc}`}
                                accessibilityState={{ disabled: isBusy }}
                                style={({ pressed }) => [
                                  styles.removeBtn,
                                  {
                                    backgroundColor: colors.cardBg,
                                    borderColor: colors.border,
                                    opacity: isBusy ? 0.5 : pressed ? 0.7 : 1,
                                  },
                                ]}
                              >
                                <Trash2 size={14} color={dangerColor} strokeWidth={2.2} />
                              </Pressable>
                            </View>
                          </View>
                        </React.Fragment>
                      );
                    })}
                  </View>
                );
              })}
            </ScrollView>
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
    fontWeight: '700',
  },
  headerSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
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
    borderRadius: 12,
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
    fontWeight: '700',
  },
  summaryBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 16,
  },
  summaryStats: {
    flex: 1,
    gap: 2,
  },
  summaryCount: {
    fontSize: 14.5,
    fontWeight: '700',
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
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 20,
  },
  cleanAllText: {
    fontSize: 13,
    fontWeight: '700',
  },
  scrollArea: {
    flexShrink: 1,
  },
  scrollContent: {
    gap: 12,
    paddingBottom: 4,
  },
  clusterCard: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  clusterHeader: {
    flexDirection: 'row',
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
    minWidth: 0,
  },
  clusterHeaderMeta: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'column',
    gap: 1,
  },
  clusterTypeText: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  clusterWastedText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  cleanClusterBtn: {
    minHeight: 36,
    paddingHorizontal: 8,
    paddingVertical: 6,
    justifyContent: 'center',
  },
  cleanClusterText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
  txRow: {
    flexDirection: 'row',
    alignItems: 'center',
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
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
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
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  dupActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  removeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyCard: {
    borderRadius: 16,
    paddingVertical: 32,
    paddingHorizontal: 20,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    marginTop: 4,
  },
  emptySubtitle: {
    fontSize: 13.5,
    textAlign: 'center',
    lineHeight: 19,
  },
});
