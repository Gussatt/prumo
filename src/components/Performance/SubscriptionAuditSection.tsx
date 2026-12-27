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
import { CheckCircle2, ChevronRight, Repeat, RotateCcw, X } from 'lucide-react-native';
import { db, nowIso } from '../../db/db';
import { useAuth } from '../../context/AuthContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { useAppTheme } from '../../styles/theme';
import { parseDateKey, toDateKey } from '../../utils/dateKey';
import { getDateLocale } from '../../utils/format';
import {
  detectUnflaggedSubscriptions,
  type DetectedSubscriptionCandidate,
} from '../../utils/subscriptionDetector';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { showToast } from '../ui/ToastHost';

const CONVERT_TO_RECURRING_SQL =
  'UPDATE transactions SET is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ?, deleted_at = NULL WHERE id = ? AND deleted_at IS NULL';

const UNDO_BANNER_DURATION_MS = 5000;

function interpolate(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    out = out.replace(`{${key}}`, value);
  }
  return out;
}

export const SubscriptionAuditSection: React.FC = () => {
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { user, syncNow } = useAuth();
  const { transactions, tags } = useFinanceData();

  const todayYmd = toDateKey(new Date());

  const summary = useMemo(
    () => detectUnflaggedSubscriptions(transactions, { todayYmd }),
    [transactions, todayYmd],
  );

  const tagById = useMemo(() => {
    const map = new Map<string, (typeof tags)[number]>();
    for (const tg of tags) {
      map.set(tg.id, tg);
    }
    return map;
  }, [tags]);

  const [modalOpen, setModalOpen] = useState(false);
  const [busyTxId, setBusyTxId] = useState<string | null>(null);
  const [inlineUndoCandidate, setInlineUndoCandidate] =
    useState<DetectedSubscriptionCandidate | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inlineUndoRef = useRef<DetectedSubscriptionCandidate | null>(null);
  const busyTxIdRef = useRef<string | null>(null);
  const isMountedRef = useRef(true);

  const clearUndoTimer = useCallback(() => {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
  }, []);

  const setPendingInlineUndo = useCallback(
    (candidate: DetectedSubscriptionCandidate | null) => {
      inlineUndoRef.current = candidate;
      if (isMountedRef.current) {
        setInlineUndoCandidate(candidate);
      }
    },
    [],
  );

  const setActiveBusyTxId = useCallback((nextId: string | null) => {
    busyTxIdRef.current = nextId;
    if (isMountedRef.current) {
      setBusyTxId(nextId);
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

  // Mango light's `green` (#D97706) is only 2.79:1 on `surface`; `brandText` (#B45309) reaches 4.39:1.
  const successColor =
    colorScheme === 'mango' && !isDark
      ? colors.brandText
      : isDark
        ? colors.greenDark
        : colors.green;

  const handleUndo = useCallback(
    async (
      candidate: DetectedSubscriptionCandidate,
      options?: { fromInline?: boolean },
    ) => {
      if (busyTxIdRef.current) return;
      clearUndoTimer();
      setPendingInlineUndo(null);
      setActiveBusyTxId(candidate.latestTxId);
      try {
        await db.exec(CONVERT_TO_RECURRING_SQL, [
          candidate.previousState.isRecurring,
          candidate.previousState.recurringFrequency ?? null,
          candidate.previousState.recurringIndefinite ?? null,
          candidate.previousState.recurringCount ?? null,
          nowIso(),
          candidate.latestTxId,
        ]);
        if (user) {
          void syncNow();
        }
        // Skip global ToastHost on inline undo because native/web Modals render above ToastHost;
        // the reverted row immediately reappears in the open modal list.
        if (!options?.fromInline) {
          showToast({
            message: interpolate(t('subs.undone_toast'), { name: candidate.label }),
          });
        }
      } catch {
        if (isMountedRef.current) {
          setModalOpen(false);
        }
        showToast({ message: t('tx.save_error') });
      } finally {
        if (busyTxIdRef.current === candidate.latestTxId) {
          setActiveBusyTxId(null);
        }
      }
    },
    [clearUndoTimer, setActiveBusyTxId, setPendingInlineUndo, syncNow, t, user],
  );

  const handleConvert = useCallback(
    async (candidate: DetectedSubscriptionCandidate) => {
      if (busyTxIdRef.current) return;
      const isLastCandidate = summary.candidates.length <= 1;
      setActiveBusyTxId(candidate.latestTxId);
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

        if (isLastCandidate || !isMountedRef.current) {
          clearUndoTimer();
          setPendingInlineUndo(null);
          if (isMountedRef.current) {
            setModalOpen(false);
          }
          showToast({
            message: toastMessage,
            actionLabel: t('subs.undo'),
            onAction: () => {
              void handleUndo(candidate);
            },
          });
        } else {
          clearUndoTimer();
          setPendingInlineUndo(candidate);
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
        if (busyTxIdRef.current === candidate.latestTxId) {
          setActiveBusyTxId(null);
        }
      }
    },
    [
      clearUndoTimer,
      handleUndo,
      setActiveBusyTxId,
      setPendingInlineUndo,
      summary.candidates.length,
      syncNow,
      t,
      user,
    ],
  );

  const handleCloseModal = useCallback(() => {
    const pendingUndo = inlineUndoRef.current;
    clearUndoTimer();
    setPendingInlineUndo(null);
    if (isMountedRef.current) {
      setModalOpen(false);
    }
    if (pendingUndo) {
      showToast({
        message: interpolate(t('subs.converted_toast'), { name: pendingUndo.label }),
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

  return (
    <View style={styles.sectionWrapper}>
      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('subs.section_title')}
        </Text>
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
          style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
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
          {inlineUndoCandidate && (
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
                {interpolate(t('subs.converted_toast'), { name: inlineUndoCandidate.label })}
              </Text>
              <Pressable
                onPress={() => void handleUndo(inlineUndoCandidate, { fromInline: true })}
                disabled={busyTxId === inlineUndoCandidate.latestTxId}
                accessibilityRole="button"
                accessibilityState={{ disabled: busyTxId === inlineUndoCandidate.latestTxId }}
                hitSlop={10}
                style={({ pressed }) => [
                  styles.undoBtn,
                  {
                    backgroundColor: colors.brand,
                    opacity:
                      busyTxId === inlineUndoCandidate.latestTxId ? 0.55 : pressed ? 0.8 : 1,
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
                const isBusy = busyTxId === item.latestTxId;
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
                        <View style={styles.pillsRow}>
                          <View style={[styles.metaPill, { backgroundColor: colors.surface }]}>
                            <Text style={[styles.metaPillText, { color: colors.textSecondary }]}>
                              {t(`type.${item.type}`)}
                            </Text>
                          </View>
                          {linkedTag && (
                            <View style={[styles.metaPill, { backgroundColor: colors.surface }]}>
                              <View
                                style={[
                                  styles.tagDot,
                                  { backgroundColor: linkedTag.color || colors.brand },
                                ]}
                              />
                              <Text
                                numberOfLines={1}
                                style={[styles.metaPillText, { color: colors.textSecondary }]}
                              >
                                {linkedTag.name}
                              </Text>
                            </View>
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

                    <Pressable
                      onPress={() => void handleConvert(item)}
                      disabled={Boolean(busyTxId)}
                      hitSlop={4}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: Boolean(busyTxId), busy: isBusy }}
                      accessibilityLabel={interpolate(t('subs.a11y_convert'), {
                        name: item.label,
                      })}
                      style={({ pressed }) => [
                        styles.convertBtn,
                        {
                          backgroundColor: colors.brandSoft,
                          opacity: busyTxId ? 0.55 : pressed ? 0.78 : 1,
                        },
                      ]}
                    >
                      <Repeat size={14} color={colors.brandText} />
                      <Text style={[styles.convertBtnText, { color: colors.brandText }]}>
                        {isBusy ? t('subs.converting') : t('subs.convert_cta')}
                      </Text>
                    </Pressable>
                  </View>
                );
              })}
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
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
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
    width: 38,
    height: 38,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  emptyTitle: { fontSize: 14, fontWeight: '700' },
  emptyBody: { fontSize: 12.5, lineHeight: 18, marginTop: 2 },
  summaryTextCol: { flex: 1, minWidth: 0, gap: 2 },
  summaryTitle: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  summaryAmounts: { fontSize: 12.5, lineHeight: 17, fontVariant: ['tabular-nums'] },
  reviewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    flexShrink: 0,
  },
  reviewPillText: { fontSize: 12, fontWeight: '700' },
  modalBody: { padding: 20, gap: 12 },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  modalTitle: { fontSize: 17, fontWeight: '700', flex: 1 },
  modalSubtitle: { fontSize: 13, lineHeight: 18 },
  totalsStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 12,
  },
  totalCol: { flex: 1, minWidth: 0, gap: 2 },
  totalLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  totalValue: {
    fontSize: 16,
    fontWeight: '800',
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
    borderRadius: 12,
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
    borderRadius: 999,
    flexShrink: 0,
  },
  undoBtnText: { fontSize: 12, fontWeight: '700' },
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
  candidateTitleCol: { flex: 1, minWidth: 0, gap: 5 },
  candidateLabel: { fontSize: 15, fontWeight: '700' },
  pillsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  metaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    maxWidth: 160,
  },
  tagDot: { width: 7, height: 7, borderRadius: 999 },
  metaPillText: { fontSize: 11.5, fontWeight: '600' },
  candidateAmountCol: { alignItems: 'flex-end', flexShrink: 0, gap: 2 },
  candidateMonthly: {
    fontSize: 15,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  candidateAnnual: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  candidateMeta: {
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  convertBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 36,
    borderRadius: 999,
    marginTop: 2,
  },
  convertBtnText: { fontSize: 12.5, fontWeight: '700' },
});
