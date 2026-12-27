import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import { format } from 'date-fns';
import { CheckCircle2, ChevronRight, EyeOff, Repeat, RotateCcw, X } from 'lucide-react-native';
import { db, nowIso, setConfigValue, useConfigValue } from '../../db/db';
import { useAuth } from '../../context/AuthContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { useAppTheme } from '../../styles/theme';
import { parseDateKey, toDateKey } from '../../utils/dateKey';
import { getDateLocale } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import {
  DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
  detectUnflaggedSubscriptions,
  parseDismissedSubscriptionsConfig,
  serializeDismissedSubscriptionsConfig,
  type DetectedSubscriptionCandidate,
} from '../../utils/subscriptionDetector';
import { appAlert } from '../ui/AppAlertHost';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { showToast } from '../ui/ToastHost';

const CONVERT_TO_RECURRING_SQL =
  'UPDATE transactions SET is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ?, deleted_at = NULL WHERE id = ? AND deleted_at IS NULL';

const UNDO_BANNER_DURATION_MS = 5000;

type PendingUndoAction =
  | { kind: 'convert'; candidate: DetectedSubscriptionCandidate; message: string }
  | { kind: 'dismiss'; key: string; label: string; message: string };

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

export const SubscriptionAuditSection: React.FC = () => {
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { user, syncNow } = useAuth();
  const { transactions, tags } = useFinanceData();
  const rawDismissed = useConfigValue(DISMISSED_SUBSCRIPTIONS_CONFIG_KEY, '[]');

  const todayYmd = toDateKey(new Date());

  const dismissedKeys = useMemo(
    () => parseDismissedSubscriptionsConfig(rawDismissed),
    [rawDismissed],
  );

  const summary = useMemo(
    () => detectUnflaggedSubscriptions(transactions, { todayYmd, dismissedKeys }),
    [transactions, todayYmd, dismissedKeys],
  );

  const tagById = useMemo(() => {
    const map = new Map<string, (typeof tags)[number]>();
    for (const tg of tags) {
      map.set(tg.id, tg);
    }
    return map;
  }, [tags]);

  const [modalOpen, setModalOpen] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [inlineUndo, setInlineUndo] = useState<PendingUndoAction | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inlineUndoRef = useRef<PendingUndoAction | null>(null);
  const busyRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const setPendingInlineUndo = useCallback((action: PendingUndoAction | null) => {
    inlineUndoRef.current = action;
    if (isMountedRef.current) {
      setInlineUndo(action);
    }
  }, []);

  const setActiveBusyKey = useCallback((nextKey: string | null) => {
    busyRef.current = nextKey;
    if (isMountedRef.current) {
      setBusyKey(nextKey);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      inlineUndoRef.current = null;
      clearUndoTimer();
    };
  }, [clearUndoTimer]);

  // Mango light uses `brandText` (#92400E) over `green` (#A25904) for stronger contrast on `surface` (#F5EFE6).
  const successColor =
    colorScheme === 'mango' && !isDark
      ? colors.brandText
      : isDark
        ? colors.greenDark
        : colors.green;

  const handleUndo = useCallback(
    async (action: PendingUndoAction, options?: { fromInline?: boolean }) => {
      if (busyRef.current) return;
      const lockKey =
        action.kind === 'convert'
          ? `convert:${action.candidate.latestTxId}`
          : `dismiss:${action.key}`;
      clearUndoTimer();
      setPendingInlineUndo(null);
      setActiveBusyKey(lockKey);
      try {
        if (action.kind === 'convert') {
          await db.exec(CONVERT_TO_RECURRING_SQL, [
            action.candidate.previousState.isRecurring,
            action.candidate.previousState.recurringFrequency ?? null,
            action.candidate.previousState.recurringIndefinite ?? null,
            action.candidate.previousState.recurringCount ?? null,
            nowIso(),
            action.candidate.latestTxId,
          ]);
        } else {
          await db.withTransactionAsync(async () => {
            const rows = await db.query<{ value: string }>(
              'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
              [DISMISSED_SUBSCRIPTIONS_CONFIG_KEY],
            );
            const nextSet = new Set(parseDismissedSubscriptionsConfig(rows[0]?.value));
            nextSet.delete(action.key);
            await setConfigValue(
              DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
              serializeDismissedSubscriptionsConfig(nextSet),
              user?.id ?? null,
            );
          });
        }
        if (user) {
          void syncNow();
        }
        if (!isMountedRef.current) {
          if (!options?.fromInline) {
            showToast({
              message:
                action.kind === 'convert'
                  ? interpolate(t('subs.undone_toast'), { name: action.candidate.label })
                  : interpolate(t('subs_v2.dismiss_undone_toast'), { name: action.label }),
            });
          }
          return;
        }
        // Skip global ToastHost on inline undo because native/web Modals render above ToastHost;
        // the reverted row immediately reappears in the open modal list.
        if (!options?.fromInline) {
          showToast({
            message:
              action.kind === 'convert'
                ? interpolate(t('subs.undone_toast'), { name: action.candidate.label })
                : interpolate(t('subs_v2.dismiss_undone_toast'), { name: action.label }),
          });
        }
      } catch {
        if (isMountedRef.current) {
          setModalOpen(false);
        }
        showToast({ message: t('tx.save_error') });
      } finally {
        if (busyRef.current === lockKey) {
          setActiveBusyKey(null);
        }
      }
    },
    [clearUndoTimer, setActiveBusyKey, setPendingInlineUndo, syncNow, t, user],
  );

  const executeConvert = useCallback(
    async (candidate: DetectedSubscriptionCandidate) => {
      if (busyRef.current) return;
      const isLastCandidate = summary.candidates.length <= 1;
      const lockKey = `convert:${candidate.latestTxId}`;
      setActiveBusyKey(lockKey);
      try {
        await db.exec(CONVERT_TO_RECURRING_SQL, [
          true,
          'monthly',
          true,
          null,
          nowIso(),
          candidate.latestTxId,
        ]);
        if (user) {
          void syncNow();
        }

        const toastMessage = interpolate(t('subs.converted_toast'), {
          name: candidate.label,
        });
        const undoAction: PendingUndoAction = {
          kind: 'convert',
          candidate,
          message: toastMessage,
        };

        if (!isMountedRef.current) {
          clearUndoTimer();
          setPendingInlineUndo(null);
          showToast({
            message: toastMessage,
            actionLabel: t('subs.undo'),
            onAction: () => {
              void handleUndo(undoAction);
            },
          });
          return;
        }

        if (isLastCandidate) {
          clearUndoTimer();
          setPendingInlineUndo(null);
          setModalOpen(false);
          showToast({
            message: toastMessage,
            actionLabel: t('subs.undo'),
            onAction: () => {
              void handleUndo(undoAction);
            },
          });
        } else {
          clearUndoTimer();
          setPendingInlineUndo(undoAction);
          undoTimerRef.current = setTimeout(() => {
            undoTimerRef.current = null;
            setPendingInlineUndo(null);
          }, UNDO_BANNER_DURATION_MS);
        }
      } catch {
        if (isMountedRef.current) {
          setModalOpen(false);
        }
        showToast({ message: t('tx.save_error') });
      } finally {
        if (busyRef.current === lockKey) {
          setActiveBusyKey(null);
        }
      }
    },
    [
      clearUndoTimer,
      handleUndo,
      setActiveBusyKey,
      setPendingInlineUndo,
      summary.candidates.length,
      syncNow,
      t,
      user,
    ],
  );

  const handleConvert = useCallback(
    (candidate: DetectedSubscriptionCandidate) => {
      if (busyRef.current) return;
      if (candidate.futureManualDuplicates.length > 0) {
        appAlert(
          t('subs_v2.future_dup_title'),
          interpolate(t('subs_v2.future_dup_body'), {
            name: candidate.label,
            count: String(candidate.futureManualDuplicates.length),
          }),
          [
            { text: t('common.cancel'), style: 'cancel' },
            {
              text: t('subs_v2.convert_anyway'),
              style: 'default',
              onPress: () => {
                void executeConvert(candidate);
              },
            },
          ],
        );
        return;
      }
      void executeConvert(candidate);
    },
    [executeConvert, t],
  );

  const handleDismiss = useCallback(
    async (candidate: DetectedSubscriptionCandidate) => {
      if (busyRef.current) return;
      const isLastCandidate = summary.candidates.length <= 1;
      const lockKey = `dismiss:${candidate.key}`;
      setActiveBusyKey(lockKey);
      try {
        await db.withTransactionAsync(async () => {
          const rows = await db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [DISMISSED_SUBSCRIPTIONS_CONFIG_KEY],
          );
          const nextSet = new Set(parseDismissedSubscriptionsConfig(rows[0]?.value));
          nextSet.add(candidate.key);
          await setConfigValue(
            DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
            serializeDismissedSubscriptionsConfig(nextSet),
            user?.id ?? null,
          );
        });
        if (user) {
          void syncNow();
        }

        const toastMessage = interpolate(t('subs_v2.dismissed_toast'), {
          name: candidate.label,
        });
        const undoAction: PendingUndoAction = {
          kind: 'dismiss',
          key: candidate.key,
          label: candidate.label,
          message: toastMessage,
        };

        if (!isMountedRef.current) {
          clearUndoTimer();
          setPendingInlineUndo(null);
          showToast({
            message: toastMessage,
            actionLabel: t('subs.undo'),
            onAction: () => {
              void handleUndo(undoAction);
            },
          });
          return;
        }

        if (isLastCandidate) {
          clearUndoTimer();
          setPendingInlineUndo(null);
          setModalOpen(false);
          showToast({
            message: toastMessage,
            actionLabel: t('subs.undo'),
            onAction: () => {
              void handleUndo(undoAction);
            },
          });
        } else {
          clearUndoTimer();
          setPendingInlineUndo(undoAction);
          undoTimerRef.current = setTimeout(() => {
            undoTimerRef.current = null;
            setPendingInlineUndo(null);
          }, UNDO_BANNER_DURATION_MS);
        }
      } catch {
        if (isMountedRef.current) {
          setModalOpen(false);
        }
        showToast({ message: t('tx.save_error') });
      } finally {
        if (busyRef.current === lockKey) {
          setActiveBusyKey(null);
        }
      }
    },
    [
      clearUndoTimer,
      handleUndo,
      setActiveBusyKey,
      setPendingInlineUndo,
      summary.candidates.length,
      syncNow,
      t,
      user,
    ],
  );

  const handleResetDismissed = useCallback(async () => {
    if (busyRef.current) return;
    const lockKey = 'reset';
    setActiveBusyKey(lockKey);
    try {
      let previousCount = dismissedKeys.length;
      await db.withTransactionAsync(async () => {
        const rows = await db.query<{ value: string }>(
          'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
          [DISMISSED_SUBSCRIPTIONS_CONFIG_KEY],
        );
        previousCount = parseDismissedSubscriptionsConfig(rows[0]?.value).length;
        await setConfigValue(DISMISSED_SUBSCRIPTIONS_CONFIG_KEY, '[]', user?.id ?? null);
      });
      if (user) {
        void syncNow();
      }
      if (!isMountedRef.current) return;
      if (inlineUndoRef.current?.kind === 'dismiss') {
        clearUndoTimer();
        setPendingInlineUndo(null);
      }
      if (!modalOpen && previousCount > 0) {
        showToast({
          message: interpolate(t('subs_v2.reset_dismissed_toast'), {
            count: String(previousCount),
          }),
        });
      }
    } catch {
      if (isMountedRef.current) {
        setModalOpen(false);
      }
      showToast({ message: t('tx.save_error') });
    } finally {
      if (busyRef.current === lockKey) {
        setActiveBusyKey(null);
      }
    }
  }, [
    clearUndoTimer,
    dismissedKeys.length,
    modalOpen,
    setActiveBusyKey,
    setPendingInlineUndo,
    syncNow,
    t,
    user,
  ]);

  const handleCloseModal = useCallback(() => {
    const pendingUndo = inlineUndoRef.current;
    clearUndoTimer();
    setPendingInlineUndo(null);
    if (isMountedRef.current) {
      setModalOpen(false);
    }
    if (pendingUndo) {
      showToast({
        message: pendingUndo.message,
        actionLabel: t('subs.undo'),
        onAction: () => {
          void handleUndo(pendingUndo);
        },
      });
    }
  }, [clearUndoTimer, handleUndo, setPendingInlineUndo, t]);

  const formatLatestDate = useCallback(
    (dateKey: string) => {
      const parsed = parseDateKey(dateKey);
      if (Number.isNaN(parsed.getTime())) return dateKey;
      return format(parsed, language === 'en' ? 'MMM d, yyyy' : 'dd/MM/yyyy', {
        locale: getDateLocale(language),
      });
    },
    [language],
  );

  const count = summary.candidates.length;
  const countLabel =
    count === 1
      ? t('subs.found_one')
      : interpolate(t('subs.found_many'), { count: String(count) });
  const monthlyFormatted = formatMoney(summary.totalMonthly, language);
  const annualizedFormatted = formatMoney(summary.totalAnnualized, language);
  const dismissedCountLabel = interpolate(t('subs_v2.reset_dismissed'), {
    count: String(dismissedKeys.length),
  });
  const resetA11yLabel = interpolate(t('subs_v2.a11y_reset_dismissed'), {
    count: String(dismissedKeys.length),
  });

  const renderResetDismissedButton = () => {
    if (dismissedKeys.length === 0) return null;
    return (
      <Pressable
        onPress={() => void handleResetDismissed()}
        disabled={Boolean(busyKey)}
        accessibilityRole="button"
        accessibilityState={{ disabled: Boolean(busyKey), busy: busyKey === 'reset' }}
        accessibilityLabel={resetA11yLabel}
        style={({ pressed, hovered }: WebPressableState) => [
          styles.resetDismissedBtn,
          {
            backgroundColor: hovered || pressed ? colors.surface : 'transparent',
            opacity: busyKey ? 0.55 : pressed ? 0.78 : 1,
          },
        ]}
      >
        <RotateCcw size={13} color={colors.textSecondary} />
        <Text style={[styles.resetDismissedText, { color: colors.textSecondary }]}>
          {dismissedCountLabel}
        </Text>
      </Pressable>
    );
  };

  return (
    <View style={styles.sectionWrapper}>
      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('subs.section_title')}
        </Text>
        {renderResetDismissedButton()}
      </View>

      {count === 0 ? (
        <View style={styles.emptyRow}>
          <View style={[styles.iconBadge, { backgroundColor: colors.surface }]}>
            <CheckCircle2 size={18} color={successColor} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('subs.empty_title')}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('subs.empty_body')}
            </Text>
          </View>
        </View>
      ) : (
        <Pressable
          onPress={() => setModalOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={interpolate(t('subs.a11y_open_modal'), {
            count: String(count),
            monthly: monthlyFormatted,
          })}
          style={({ pressed, hovered }: WebPressableState) => [
            styles.summaryRow,
            {
              backgroundColor: hovered || pressed ? colors.surface : 'transparent',
              borderBottomColor: colors.cellBorder,
              opacity: pressed ? 0.82 : 1,
            },
          ]}
        >
          <View style={[styles.iconBadge, { backgroundColor: colors.brandSoft }]}>
            <Repeat size={18} color={colors.brandText} />
          </View>

          <View style={styles.summaryTextCol}>
            <Text numberOfLines={1} style={[styles.summaryTitle, { color: colors.textPrimary }]}>
              {countLabel}
            </Text>
            <Text numberOfLines={2} style={[styles.summaryAmounts, { color: colors.textSecondary }]}>
              {interpolate(t('subs.summary_line'), {
                monthly: monthlyFormatted,
                annualized: annualizedFormatted,
              })}
            </Text>
          </View>

          <View style={[styles.reviewPill, { backgroundColor: colors.brandSoft }]}>
            <Text style={[styles.reviewPillText, { color: colors.brandText }]}>
              {t('subs.review_cta')}
            </Text>
            <ChevronRight size={14} color={colors.brandText} />
          </View>
        </Pressable>
      )}

      <ResponsiveModal visible={modalOpen} onClose={handleCloseModal} maxWidth={480}>
        <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
              {t('subs.modal_title')}
            </Text>
            <Pressable
              onPress={handleCloseModal}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
            >
              <X size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
            {t('subs.modal_subtitle')}
          </Text>

          {/* Totals strip */}
          <View style={[styles.totalsStrip, { backgroundColor: colors.surface }]}>
            <View style={styles.totalCol}>
              <Text style={[styles.totalLabel, { color: colors.textMuted }]}>
                {t('subs.total_monthly')}
              </Text>
              <Text style={[styles.totalValue, { color: colors.textPrimary }]}>
                {monthlyFormatted}
              </Text>
            </View>
            <View style={[styles.totalsDivider, { backgroundColor: colors.cellBorder }]} />
            <View style={styles.totalCol}>
              <Text style={[styles.totalLabel, { color: colors.textMuted }]}>
                {t('subs.total_annualized')}
              </Text>
              <Text style={[styles.totalValue, { color: colors.brandText }]}>
                {annualizedFormatted}
              </Text>
            </View>
          </View>

          {/* Inline 5s Undo banner while staying inside modal */}
          {inlineUndo && (
            <View
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              style={[styles.undoBanner, { backgroundColor: colors.brandSoft }]}
            >
              <CheckCircle2 size={16} color={colors.brandText} />
              <Text
                numberOfLines={2}
                style={[styles.undoBannerText, { color: colors.textPrimary }]}
              >
                {inlineUndo.message}
              </Text>
              <Pressable
                onPress={() => void handleUndo(inlineUndo, { fromInline: true })}
                disabled={Boolean(busyKey)}
                accessibilityRole="button"
                accessibilityState={{ disabled: Boolean(busyKey) }}
                hitSlop={10}
                style={({ pressed }) => [
                  styles.undoBtn,
                  {
                    backgroundColor: colors.brand,
                    opacity: busyKey ? 0.55 : pressed ? 0.8 : 1,
                  },
                ]}
              >
                <RotateCcw size={12} color={colors.brandOn} />
                <Text style={[styles.undoBtnText, { color: colors.brandOn }]}>
                  {t('subs.undo')}
                </Text>
              </Pressable>
            </View>
          )}

          {/* Detected candidate rows */}
          {summary.candidates.length === 0 ? (
            <View style={styles.modalEmptyState}>
              <CheckCircle2 size={24} color={successColor} />
              <Text style={[styles.modalEmptyText, { color: colors.textSecondary }]}>
                {t('subs.all_converted')}
              </Text>
            </View>
          ) : (
            <View style={styles.candidateList}>
              {summary.candidates.map((item, idx) => {
                const linkedTag = item.tagId ? tagById.get(item.tagId) : undefined;
                const isConvertBusy = busyKey === `convert:${item.latestTxId}`;
                const isDismissBusy = busyKey === `dismiss:${item.key}`;
                const itemMonthly = formatMoney(item.monthlyAmount, language);
                const itemAnnual = formatMoney(item.annualizedAmount, language);
                const itemAvg = formatMoney(item.averageAmount, language);

                return (
                  <View
                    key={item.key}
                    style={[
                      styles.candidateRow,
                      {
                        borderBottomColor: colors.cellBorder,
                        borderBottomWidth:
                          idx < summary.candidates.length - 1 ? StyleSheet.hairlineWidth : 0,
                      },
                    ]}
                  >
                    <View style={styles.candidateTopRow}>
                      <View style={styles.candidateTitleCol}>
                        <Text
                          numberOfLines={1}
                          style={[styles.candidateLabel, { color: colors.textPrimary }]}
                        >
                          {item.label}
                        </Text>
                        <View style={styles.metaLineRow}>
                          <Text style={[styles.metaInlineText, { color: colors.textSecondary }]}>
                            {t(`type.${item.type}`)}
                          </Text>
                          {linkedTag && (
                            <>
                              <Text style={[styles.metaInlineText, { color: colors.textMuted }]}>·</Text>
                              <View
                                style={[
                                  styles.tagDot,
                                  { backgroundColor: linkedTag.color || colors.brand },
                                ]}
                              />
                              <Text
                                numberOfLines={1}
                                style={[styles.metaInlineText, { color: colors.textSecondary }]}
                              >
                                {linkedTag.name}
                              </Text>
                            </>
                          )}
                        </View>
                      </View>

                      <View style={styles.candidateAmountCol}>
                        <Text style={[styles.candidateMonthly, { color: colors.textPrimary }]}>
                          {itemMonthly}
                        </Text>
                        <Text style={[styles.candidateAnnual, { color: colors.textMuted }]}>
                          {interpolate(t('subs.annualized_short'), { amount: itemAnnual })}
                        </Text>
                      </View>
                    </View>

                    <Text style={[styles.candidateMeta, { color: colors.textMuted }]}>
                      {[
                        interpolate(t('subs.months_count'), {
                          count: String(item.monthKeys.length),
                        }),
                        interpolate(t('subs.occurrences_count'), {
                          count: String(item.occurrenceCount),
                        }),
                        interpolate(t('subs.avg_label'), { amount: itemAvg }),
                        interpolate(t('subs.latest_label'), {
                          date: formatLatestDate(item.latestDateKey),
                        }),
                      ].join(' · ')}
                    </Text>

                    <View style={styles.candidateActionsRow}>
                      <Pressable
                        onPress={() => handleConvert(item)}
                        disabled={Boolean(busyKey)}
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: Boolean(busyKey), busy: isConvertBusy }}
                        accessibilityLabel={interpolate(t('subs.a11y_convert'), {
                          name: item.label,
                        })}
                        style={({ pressed }) => [
                          styles.convertBtn,
                          {
                            backgroundColor: colors.surface,
                            borderColor: colors.border,
                            opacity: busyKey ? 0.55 : pressed ? 0.78 : 1,
                          },
                        ]}
                      >
                        <Repeat size={14} color={colors.textSecondary} />
                        <Text style={[styles.convertBtnText, { color: colors.textPrimary }]}>
                          {isConvertBusy ? t('subs.converting') : t('subs.convert_cta')}
                        </Text>
                      </Pressable>

                      <Pressable
                        onPress={() => void handleDismiss(item)}
                        disabled={Boolean(busyKey)}
                        hitSlop={4}
                        accessibilityRole="button"
                        accessibilityState={{ disabled: Boolean(busyKey), busy: isDismissBusy }}
                        accessibilityLabel={interpolate(t('subs_v2.a11y_dismiss'), {
                          name: item.label,
                        })}
                        style={({ pressed, hovered }: WebPressableState) => [
                          styles.dismissBtn,
                          {
                            backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                            opacity: busyKey ? 0.55 : pressed ? 0.78 : 1,
                          },
                        ]}
                      >
                        <EyeOff size={14} color={colors.textSecondary} />
                        <Text style={[styles.dismissBtnText, { color: colors.textSecondary }]}>
                          {t('subs_v2.dismiss_cta')}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          )}

          {dismissedKeys.length > 0 && (
            <View style={[styles.modalFooter, { borderTopColor: colors.cellBorder }]}>
              {renderResetDismissedButton()}
            </View>
          )}
        </ScrollView>
      </ResponsiveModal>
    </View>
  );
};

const styles = StyleSheet.create({
  sectionWrapper: { marginTop: 22 },
  sectionHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '600',
  },
  resetDismissedBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  resetDismissedText: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  emptyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 4,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconBadge: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  emptyTitle: { fontSize: 14, fontWeight: '600' },
  emptyBody: { fontSize: 12.5, lineHeight: 18, marginTop: 2 },
  summaryTextCol: { flex: 1, minWidth: 0, gap: 2 },
  summaryTitle: { fontSize: 15, fontWeight: '600', fontVariant: ['tabular-nums'] },
  summaryAmounts: { fontSize: 12.5, lineHeight: 17, fontVariant: ['tabular-nums'] },
  reviewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    flexShrink: 0,
  },
  reviewPillText: { fontSize: 12, fontWeight: '600' },
  modalBody: { padding: 20, gap: 12 },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  modalTitle: { fontSize: 17, fontWeight: '600', flex: 1 },
  modalSubtitle: { fontSize: 13, lineHeight: 18 },
  totalsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 12,
  },
  totalCol: { flex: 1, minWidth: 0, gap: 2 },
  totalLabel: {
    fontSize: 12,
    fontWeight: '500',
  },
  totalValue: {
    fontSize: 17,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  totalsDivider: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
  },
  undoBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  undoBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  undoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    flexShrink: 0,
  },
  undoBtnText: { fontSize: 12, fontWeight: '600' },
  modalEmptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 28,
    gap: 8,
  },
  modalEmptyText: { fontSize: 14, fontWeight: '600', textAlign: 'center' },
  candidateList: { gap: 0 },
  candidateRow: {
    paddingVertical: 14,
    gap: 8,
  },
  candidateTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  candidateTitleCol: { flex: 1, minWidth: 0, gap: 3 },
  candidateLabel: { fontSize: 15, fontWeight: '600' },
  metaLineRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  tagDot: { width: 7, height: 7, borderRadius: 999 },
  metaInlineText: { fontSize: 12, fontWeight: '500', flexShrink: 1 },
  candidateAmountCol: { alignItems: 'flex-end', flexShrink: 0, gap: 2 },
  candidateMonthly: {
    fontSize: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  candidateAnnual: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  candidateMeta: {
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  candidateActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  convertBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 36,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  convertBtnText: { fontSize: 12.5, fontWeight: '600' },
  dismissBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 36,
    borderRadius: 8,
  },
  dismissBtnText: { fontSize: 12.5, fontWeight: '500' },
  modalFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    alignItems: 'flex-start',
  },
});
