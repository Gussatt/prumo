import React, { useCallback, useMemo, useRef } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { format } from 'date-fns';
import { useRouter } from 'expo-router';
import { ArrowLeft, Repeat } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../src/components/ui/ToastHost';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import type { Language, TranslationKey } from '../src/context/translations';
import { db, nowIso } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { parseDateKey, toDateKey } from '../src/utils/dateKey';
import { getDateLocale } from '../src/utils/format';
import { interpolate } from '../src/utils/interpolate';
import {
  computeRecurringHub,
  type RecurringFrequency,
  type RecurringHubItem,
} from '../src/utils/recurringHub';

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

const READ_RECURRING_META_SQL =
  'SELECT recurring_frequency, recurring_indefinite AS raw_indefinite, recurring_count AS raw_count FROM transactions WHERE id = ? AND deleted_at IS NULL';
const STOP_RECURRING_SQL =
  'UPDATE transactions SET is_recurring = 0, updated_at = ? WHERE id = ? AND deleted_at IS NULL';
const UNDO_STOP_RECURRING_SQL =
  'UPDATE transactions SET is_recurring = 1, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL';

interface StopSnapshot {
  id: string;
  label: string;
  recurringFrequency: string | null;
  recurringIndefinite: boolean | null;
  recurringCount: number | null;
}

const FREQ_KEY_MAP: Record<RecurringFrequency, TranslationKey> = {
  daily: 'bills_cal.freq_daily',
  weekly: 'bills_cal.freq_weekly',
  monthly: 'bills_cal.freq_monthly',
  yearly: 'bills_cal.freq_yearly',
};

function formatDueShortDate(dateKey: string, language: Language): string {
  const parsed = parseDateKey(dateKey);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function formatNextDueLabel(
  item: RecurringHubItem,
  language: Language,
  t: (key: TranslationKey) => string,
): string {
  if (item.daysUntil <= 0) return t('bills_cal.due_today');
  if (item.daysUntil === 1) return t('bills_cal.due_tomorrow');
  return interpolate(t('bills_cal.next_due'), {
    date: formatDueShortDate(item.nextDueDateKey, language),
  });
}

export default function RecurringBillsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { user, syncNow } = useAuth();
  const { transactions, tags, creditCards } = useFinanceData();

  const busyIdRef = useRef<string | null>(null);
  const todayKey = toDateKey(new Date());

  const hub = useMemo(
    () =>
      computeRecurringHub({
        transactions,
        tags,
        creditCards,
        today: todayKey,
      }),
    [transactions, tags, creditCards, todayKey],
  );

  const isWide = windowWidth >= 560;
  const isCompact = windowWidth < 440;
  const surplusColor =
    hub.netSurplusCents === 0
      ? colors.textPrimary
      : hub.netSurplusCents > 0
        ? isDark
          ? colors.greenDark
          : colors.green
        : isDark
          ? colors.redDark
          : colors.red;

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/menu');
    }
  }, [router]);

  const handleUndoStop = useCallback(
    async (snapshot: StopSnapshot) => {
      if (busyIdRef.current !== null) return;
      busyIdRef.current = snapshot.id;
      try {
        await db.exec(UNDO_STOP_RECURRING_SQL, [
          snapshot.recurringFrequency,
          snapshot.recurringIndefinite,
          snapshot.recurringCount,
          nowIso(),
          snapshot.id,
        ]);
        if (user) {
          void syncNow();
        }
        showToast({
          message: interpolate(t('bills_cal.restored_toast'), { name: snapshot.label }),
        });
      } catch {
        showToast({ message: t('bills_cal.error_toast') });
      } finally {
        if (busyIdRef.current === snapshot.id) {
          busyIdRef.current = null;
        }
      }
    },
    [user, syncNow, t],
  );

  const handleStopRecurring = useCallback(
    async (item: RecurringHubItem) => {
      if (busyIdRef.current !== null) return;
      busyIdRef.current = item.id;
      const label = item.description || t('upcoming.untitled_bill');
      try {
        // Read aliased raw columns so db.query's BOOLEAN_FIELDS coercer does not turn legacy NULL into false (0).
        const rawRows = await db.query<{
          recurringFrequency: string | null;
          rawIndefinite: number | boolean | null;
          rawCount: number | null;
        }>(READ_RECURRING_META_SQL, [item.id]);

        const rawRow = rawRows[0];
        if (!rawRow) {
          return;
        }

        const rawCountNum =
          rawRow.rawCount === null || rawRow.rawCount === undefined
            ? null
            : Number(rawRow.rawCount);
        const snapshot: StopSnapshot = {
          id: item.id,
          label,
          recurringFrequency:
            typeof rawRow.recurringFrequency === 'string' && rawRow.recurringFrequency.length > 0
              ? rawRow.recurringFrequency
              : null,
          recurringIndefinite:
            rawRow.rawIndefinite === null || rawRow.rawIndefinite === undefined
              ? null
              : Boolean(rawRow.rawIndefinite),
          recurringCount:
            rawCountNum !== null && Number.isFinite(rawCountNum) ? rawCountNum : null,
        };

        await db.exec(STOP_RECURRING_SQL, [nowIso(), snapshot.id]);
        if (user) {
          void syncNow();
        }
        showToast({
          message: interpolate(t('bills_cal.stopped_toast'), { name: snapshot.label }),
          actionLabel: t('toast.undo'),
          durationMs: 5000,
          onAction: () => {
            void handleUndoStop(snapshot);
          },
        });
      } catch {
        showToast({ message: t('bills_cal.error_toast') });
      } finally {
        if (busyIdRef.current === item.id) {
          busyIdRef.current = null;
        }
      }
    },
    [user, syncNow, t, handleUndoStop],
  );

  const groups = useMemo(
    () =>
      [
        {
          key: 'outflows' as const,
          title: t('bills_cal.group_outflows'),
          items: hub.outflows,
          monthlyTotal: hub.monthlyCommitted,
        },
        {
          key: 'income' as const,
          title: t('bills_cal.group_income'),
          items: hub.income,
          monthlyTotal: hub.monthlyIncome,
        },
        {
          key: 'savings' as const,
          title: t('bills_cal.group_savings'),
          items: hub.savings,
          monthlyTotal: hub.monthlySavings,
        },
      ].filter((g) => g.items.length > 0),
    [hub.outflows, hub.income, hub.savings, hub.monthlyCommitted, hub.monthlyIncome, hub.monthlySavings, t],
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.headerOuter, { borderBottomColor: colors.border }]}>
        <View style={styles.headerInner}>
          <Pressable
            onPress={handleBack}
            accessibilityRole="button"
            accessibilityLabel={t('annual.back')}
            hitSlop={10}
            style={({ pressed }) => [
              styles.backBtn,
              { backgroundColor: pressed ? colors.surface : 'transparent' },
            ]}
          >
            <ArrowLeft size={21} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
            {t('bills_cal.title')}
          </Text>
        </View>
      </View>

      <ScrollView
        style={{ backgroundColor: isDark ? colors.bg : colors.surface }}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(100, insets.bottom + 28) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Summary Header Card */}
        <View style={[styles.summaryCard, { backgroundColor: colors.cardBg }]}>
          <View style={[styles.summaryGrid, !isWide && styles.summaryGridStacked]}>
            <View
              style={styles.summaryCell}
              accessible
              accessibilityLabel={`${t('bills_cal.summary_committed')}: ${formatMoney(hub.monthlyCommitted, language)}`}
            >
              <Text style={[styles.summaryLabel, { color: colors.textSecondary }]} numberOfLines={1}>
                {t('bills_cal.summary_committed')}
              </Text>
              <Text
                style={[styles.summaryValue, { color: colors.textPrimary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {formatMoney(hub.monthlyCommitted, language)}
              </Text>
            </View>

            <View
              style={[
                isWide ? styles.summaryDividerV : styles.summaryDividerH,
                { backgroundColor: colors.border },
              ]}
            />

            <View
              style={styles.summaryCell}
              accessible
              accessibilityLabel={`${t('bills_cal.summary_income')}: ${formatMoney(hub.monthlyIncome, language)}`}
            >
              <Text style={[styles.summaryLabel, { color: colors.textSecondary }]} numberOfLines={1}>
                {t('bills_cal.summary_income')}
              </Text>
              <Text
                style={[styles.summaryValue, { color: colors.textPrimary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {formatMoney(hub.monthlyIncome, language)}
              </Text>
            </View>

            <View
              style={[
                isWide ? styles.summaryDividerV : styles.summaryDividerH,
                { backgroundColor: colors.border },
              ]}
            />

            <View
              style={styles.summaryCell}
              accessible
              accessibilityLabel={`${t('bills_cal.summary_surplus')}: ${formatMoney(hub.netSurplus, language)}`}
            >
              <Text style={[styles.summaryLabel, { color: colors.textSecondary }]} numberOfLines={1}>
                {t('bills_cal.summary_surplus')}
              </Text>
              <Text
                style={[styles.summaryValue, { color: surplusColor }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {formatMoney(hub.netSurplus, language)}
              </Text>
            </View>
          </View>
        </View>

        {hub.activeCount === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: colors.cardBg }]}>
            <View style={[styles.emptyIconWrap, { backgroundColor: colors.surface }]}>
              <Repeat size={22} color={colors.textSecondary} />
            </View>
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('bills_cal.empty_title')}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('bills_cal.empty_body')}
            </Text>
          </View>
        ) : (
          groups.map((group) => (
            <View key={group.key} style={styles.groupSection}>
              <View style={styles.groupHeader}>
                <Text
                  style={[styles.groupTitle, { color: colors.textSecondary }]}
                  numberOfLines={1}
                >
                  {group.title}
                </Text>
                <Text
                  style={[styles.groupSubtotal, { color: colors.textMuted }]}
                  numberOfLines={1}
                >
                  {interpolate(t('bills_cal.per_month'), {
                    amount: formatMoney(group.monthlyTotal, language),
                  })}
                </Text>
              </View>

              <View style={[styles.groupCard, { backgroundColor: colors.cardBg }]}>
                {group.items.map((item, idx) => {
                  const isLast = idx === group.items.length - 1;
                  const dotColor =
                    item.card?.color?.trim() || item.tag?.color?.trim() || colors.textMuted;
                  const label = item.description || t('upcoming.untitled_bill');
                  const freqLabel = t(FREQ_KEY_MAP[item.recurringFrequency]);
                  const dueLabel = formatNextDueLabel(item, language, t);
                  const remainingLabel =
                    !item.isIndefinite && item.remainingCount !== null
                      ? interpolate(t('bills_cal.remaining_count'), {
                          count: String(item.remainingCount),
                        })
                      : null;
                  const contextName = item.card?.name || item.tag?.name || null;

                  const metaParts = [freqLabel, dueLabel];
                  if (remainingLabel) metaParts.push(remainingLabel);
                  if (contextName) metaParts.push(contextName);
                  const metaText = metaParts.join(' · ');

                  const amountDisplay = formatMoney(item.amount, language);
                  const monthlyDisplay =
                    item.recurringFrequency !== 'monthly'
                      ? interpolate(t('bills_cal.per_month'), {
                          amount: formatMoney(item.monthlyEquivalent, language),
                        })
                      : null;

                  const stopButton = (
                    <Pressable
                      onPress={() => {
                        void handleStopRecurring(item);
                      }}
                      accessibilityRole="button"
                      accessibilityLabel={interpolate(t('bills_cal.stop_a11y'), {
                        name: label,
                        amount: amountDisplay,
                      })}
                      hitSlop={8}
                      style={({ pressed, hovered }: WebPressableState) => [
                        styles.stopBtn,
                        {
                          backgroundColor: colors.surface,
                          opacity: pressed ? 0.65 : hovered ? 0.85 : 1,
                        },
                      ]}
                    >
                      <Text style={[styles.stopBtnText, { color: colors.textSecondary }]}>
                        {t('bills_cal.stop_cta')}
                      </Text>
                    </Pressable>
                  );

                  const amountBlock = (
                    <View style={styles.amountCol}>
                      <Text
                        style={[styles.rowAmount, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {amountDisplay}
                      </Text>
                      {monthlyDisplay ? (
                        <Text
                          style={[styles.rowMonthlyEq, { color: colors.textMuted }]}
                          numberOfLines={1}
                        >
                          {monthlyDisplay}
                        </Text>
                      ) : null}
                    </View>
                  );

                  if (isCompact) {
                    return (
                      <View
                        key={item.id}
                        style={[
                          styles.rowCompact,
                          !isLast && {
                            borderBottomWidth: StyleSheet.hairlineWidth,
                            borderBottomColor: colors.border,
                          },
                        ]}
                      >
                        <View style={styles.rowCompactTop}>
                          <View style={[styles.dot, { backgroundColor: dotColor }]} />
                          <Text
                            style={[styles.rowTitle, styles.rowTitleCompact, { color: colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {label}
                          </Text>
                          {amountBlock}
                        </View>
                        <View style={styles.rowCompactBottom}>
                          <Text
                            style={[styles.rowMeta, styles.rowMetaCompact, { color: colors.textSecondary }]}
                            numberOfLines={2}
                          >
                            {metaText}
                          </Text>
                          {stopButton}
                        </View>
                      </View>
                    );
                  }

                  return (
                    <View
                      key={item.id}
                      style={[
                        styles.row,
                        !isLast && {
                          borderBottomWidth: StyleSheet.hairlineWidth,
                          borderBottomColor: colors.border,
                        },
                      ]}
                    >
                      <View style={[styles.dot, { backgroundColor: dotColor }]} />

                      <View style={styles.rowMain}>
                        <Text
                          style={[styles.rowTitle, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {label}
                        </Text>
                        <Text
                          style={[styles.rowMeta, { color: colors.textSecondary }]}
                          numberOfLines={2}
                        >
                          {metaText}
                        </Text>
                      </View>

                      <View style={styles.rowRight}>
                        {amountBlock}
                        {stopButton}
                      </View>
                    </View>
                  );
                })}
              </View>
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  headerOuter: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    width: '100%',
  },
  headerInner: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 10,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '600',
    flexShrink: 1,
  },
  scrollContent: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    gap: 20,
  },
  summaryCard: {
    borderRadius: 10,
    padding: 16,
  },
  summaryGrid: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  summaryGridStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
    gap: 12,
  },
  summaryCell: {
    flex: 1,
    gap: 4,
  },
  summaryDividerV: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
  },
  summaryDividerH: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
  summaryLabel: {
    fontSize: 12,
    fontWeight: '500',
  },
  summaryValue: {
    fontSize: 18,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  groupSection: {
    gap: 8,
  },
  groupHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    gap: 12,
  },
  groupTitle: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  groupSubtotal: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  groupCard: {
    borderRadius: 10,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 12,
  },
  rowCompact: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
  },
  rowCompactTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowTitleCompact: {
    flex: 1,
    minWidth: 0,
  },
  rowCompactBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 18,
    gap: 10,
  },
  rowMetaCompact: {
    flex: 1,
    minWidth: 0,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  rowMain: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  rowMeta: {
    fontSize: 13,
    fontWeight: '400',
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexShrink: 0,
  },
  amountCol: {
    alignItems: 'flex-end',
    gap: 2,
    flexShrink: 0,
  },
  rowAmount: {
    fontSize: 15,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  rowMonthlyEq: {
    fontSize: 12,
    fontWeight: '400',
    fontVariant: ['tabular-nums'],
  },
  stopBtn: {
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    minHeight: 32,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  stopBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  emptyCard: {
    borderRadius: 10,
    paddingVertical: 36,
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '600',
    textAlign: 'center',
  },
  emptyBody: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    maxWidth: 360,
  },
});
