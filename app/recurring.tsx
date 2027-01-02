import React, { useCallback, useMemo, useRef, useState } from 'react';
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
import { ArrowLeft, ChevronRight, Info, Repeat } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../src/components/ui/ToastHost';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import type { Language, TranslationKey } from '../src/context/translations';
import { db, nowIso, setConfigValue, useConfigValue } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { compositeHex, ensureBadgeTextTone, hexToRgba } from '../src/utils/color';
import { parseDateKey, toDateKey } from '../src/utils/dateKey';
import { getDateLocale } from '../src/utils/format';
import { interpolate } from '../src/utils/interpolate';
import { isPluggyPassportOwner } from '../src/utils/pluggyAccess';
import { cleanTransactionDescription } from '../src/utils/transactionDescription';
import {
  detectSmartRecurringBills,
  type DetectedRecurringBillSummary,
  type RecurringBillCategory,
} from '../src/utils/recurringBillClassifier';
import {
  computeRecurringHub,
  type RecurringFrequency,
  type RecurringHubItem,
} from '../src/utils/recurringHub';
import { buildRecurringMonthRhythm } from '../src/utils/recurringRhythm';
import {
  DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
  parseDismissedSubscriptionsConfig,
  serializeDismissedSubscriptionsConfig,
} from '../src/utils/subscriptionDetector';

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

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

interface ActivateSnapshot {
  id: string;
  label: string;
  type: string;
  isRecurring: boolean;
  recurringFrequency: string | null;
  recurringIndefinite: boolean | null;
  recurringCount: number | null;
}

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
  const rawDismissed = useConfigValue(DISMISSED_SUBSCRIPTIONS_CONFIG_KEY, '[]');

  const isOwner = useMemo(() => isPluggyPassportOwner(user), [user]);
  const busyIdRef = useRef<string | null>(null);
  const [showDetectedInfo, setShowDetectedInfo] = useState(false);
  const todayKey = toDateKey(new Date());

  const dismissedKeys = useMemo(
    () => parseDismissedSubscriptionsConfig(rawDismissed),
    [rawDismissed],
  );

  const detectedBills = useMemo(
    () =>
      detectSmartRecurringBills([], transactions, { dismissedKeys }).filter(
        (b) => !b.alreadyRecurring && Boolean(b.latestTxId),
      ),
    [transactions, dismissedKeys],
  );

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

  const rhythm = useMemo(
    () =>
      buildRecurringMonthRhythm({
        rules: hub.outflows,
        detectedBills,
        referenceDateKey: todayKey,
      }),
    [hub.outflows, detectedBills, todayKey],
  );

  const isWide = windowWidth >= 560;
  const isCompact = windowWidth < 440;
  const okBase = isDark ? '#34D399' : '#047857';
  const okPillColor = useMemo(
    () => ensureBadgeTextTone(okBase, compositeHex(okBase, colors.cardBg, 0.12), isDark),
    [colors.cardBg, isDark, okBase],
  );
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

  const readTxSnapshot = useCallback(async (id: string, label: string): Promise<ActivateSnapshot | null> => {
    const rawRows = await db.query<{
      id: string;
      type: string;
      isRecurring: number | boolean;
      recurringFrequency: string | null;
      rawIndefinite: number | boolean | null;
      rawCount: number | null;
    }>(READ_TX_META_SQL, [id]);
    const r = rawRows[0];
    if (!r) return null;
    const rawCountNum =
      r.rawCount === null || r.rawCount === undefined ? null : Number(r.rawCount);
    return {
      id: r.id,
      label,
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
      recurringCount: rawCountNum !== null && Number.isFinite(rawCountNum) ? rawCountNum : null,
    };
  }, []);

  const handleRestoreSnapshots = useCallback(
    async (snapshots: ActivateSnapshot[], toastLabel: string) => {
      if (busyIdRef.current !== null || snapshots.length === 0) return;
      busyIdRef.current = 'restore';
      try {
        const now = nowIso();
        await db.withTransactionAsync(async () => {
          for (const snap of snapshots) {
            await db.exec(RESTORE_TX_META_SQL, [
              snap.isRecurring ? 1 : 0,
              snap.recurringFrequency,
              snap.recurringIndefinite,
              snap.recurringCount,
              snap.type,
              now,
              snap.id,
            ]);
          }
        });
        if (user) void syncNow();
        showToast({ message: interpolate(t('bills_smart.undone_toast'), { name: toastLabel }) });
      } catch {
        showToast({ message: t('bills_cal.error_toast') });
      } finally {
        busyIdRef.current = null;
      }
    },
    [syncNow, t, user],
  );

  const handleActivateBill = useCallback(
    async (bill: DetectedRecurringBillSummary) => {
      if (!bill.latestTxId || busyIdRef.current !== null) return;
      busyIdRef.current = bill.latestTxId;
      try {
        const snap = await readTxSnapshot(bill.latestTxId, bill.label);
        if (!snap) return;
        const nextType = snap.type === 'daily' ? 'expense' : snap.type;
        await db.exec(ACTIVATE_RECURRING_SQL, [nextType, nowIso(), snap.id]);
        if (user) void syncNow();
        showToast({
          message: interpolate(t('bills_smart.activated_toast'), { name: bill.label }),
          actionLabel: t('toast.undo'),
          durationMs: 5000,
          onAction: () => {
            void handleRestoreSnapshots([snap], bill.label);
          },
        });
      } catch {
        showToast({ message: t('bills_cal.error_toast') });
      } finally {
        busyIdRef.current = null;
      }
    },
    [handleRestoreSnapshots, readTxSnapshot, syncNow, t, user],
  );

  const handleActivateAllBills = useCallback(async () => {
    if (detectedBills.length === 0 || busyIdRef.current !== null) return;
    busyIdRef.current = 'activate-all';
    try {
      const snapshots: ActivateSnapshot[] = [];
      const now = nowIso();
      await db.withTransactionAsync(async () => {
        for (const bill of detectedBills) {
          if (!bill.latestTxId) continue;
          const snap = await readTxSnapshot(bill.latestTxId, bill.label);
          if (!snap) continue;
          snapshots.push(snap);
          const nextType = snap.type === 'daily' ? 'expense' : snap.type;
          await db.exec(ACTIVATE_RECURRING_SQL, [nextType, now, snap.id]);
        }
      });
      if (snapshots.length === 0) return;
      if (user) void syncNow();
      const summaryLabel = `${snapshots.length}`;
      showToast({
        message: interpolate(t('bills_smart.activated_all_toast'), { count: snapshots.length }),
        actionLabel: t('toast.undo'),
        durationMs: 6000,
        onAction: () => {
          void handleRestoreSnapshots(snapshots, summaryLabel);
        },
      });
    } catch {
      showToast({ message: t('bills_cal.error_toast') });
    } finally {
      busyIdRef.current = null;
    }
  }, [detectedBills, handleRestoreSnapshots, readTxSnapshot, syncNow, t, user]);

  const handleDismissBill = useCallback(
    async (bill: DetectedRecurringBillSummary) => {
      if (busyIdRef.current !== null) return;
      busyIdRef.current = `dismiss:${bill.merchantKey}`;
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
        busyIdRef.current = null;
      }
    },
    [syncNow, t, user],
  );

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
      const label = cleanTransactionDescription(item.description) || t('upcoming.untitled_bill');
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

          <View style={[styles.rhythmWrap, { backgroundColor: colors.surface }]}>
            <View style={styles.rhythmHeader}>
              <Text style={[styles.rhythmTitle, { color: colors.textSecondary }]}>
                {t('recCalm.strip_title')}
              </Text>
              <Text style={[styles.rhythmStatus, { color: colors.textMuted }]}>
                {rhythm.activeDaysCount === 0
                  ? t('recCalm.no_bills')
                  : interpolate(t('recCalm.days_with_bills'), { count: rhythm.activeDaysCount })}
              </Text>
            </View>

            <View style={styles.rhythmDotRow}>
              {rhythm.days.map((entry) => {
                const isToday = entry.day === rhythm.todayDay;
                const activeDotColor = isDark ? colors.brand : colors.brandText;
                const isDetectedOnly = entry.activeCount === 0 && entry.detectedCount > 0;
                const dotSize =
                  entry.totalCount >= 3
                    ? 7
                    : entry.totalCount === 2
                      ? 6
                      : entry.totalCount === 1
                        ? 5
                        : 3;
                const dotColor =
                  entry.activeCount > 0 || isToday
                    ? activeDotColor
                    : colors.textGhost;
                const dotOpacity =
                  entry.activeCount > 0 || isDetectedOnly || isToday ? 1 : 0.45;
                const todaySuffix = isToday ? ` · ${t('bills_cal.due_today')}` : '';

                return (
                  <View
                    key={entry.day}
                    style={styles.rhythmDaySlot}
                    accessible
                    accessibilityLabel={interpolate(t('recCalm.day_marker_a11y'), {
                      day: entry.day,
                      active: entry.activeCount,
                      detected: entry.detectedCount,
                      today: todaySuffix,
                    })}
                  >
                    <View
                      style={
                        isDetectedOnly
                          ? {
                              width: dotSize,
                              height: dotSize,
                              borderRadius: dotSize / 2,
                              backgroundColor: 'transparent',
                              borderWidth: 1.5,
                              borderColor: colors.brandText,
                              opacity: 1,
                            }
                          : {
                              width: dotSize,
                              height: dotSize,
                              borderRadius: dotSize / 2,
                              backgroundColor: dotColor,
                              opacity: dotOpacity,
                            }
                      }
                    />
                    <View
                      style={[
                        styles.rhythmTodayBar,
                        { backgroundColor: isToday ? activeDotColor : 'transparent' },
                      ]}
                    />
                  </View>
                );
              })}
            </View>

            <View
              style={styles.rhythmTickRow}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
            >
              <Text style={[styles.rhythmTick, { color: colors.textMuted }]}>1</Text>
              <Text style={[styles.rhythmTick, { color: colors.textMuted }]}>15</Text>
              <Text style={[styles.rhythmTick, { color: colors.textMuted }]}>
                {rhythm.daysInMonth}
              </Text>
            </View>

            <View style={styles.rhythmTodayRow}>
              <View
                style={[
                  styles.rhythmLegendDot,
                  { backgroundColor: isDark ? colors.brand : colors.brandText },
                ]}
              />
              <Text style={[styles.rhythmTodayText, { color: colors.brandText }]}>
                {interpolate(t('recCalm.today_label'), { day: rhythm.todayDay })}
              </Text>
            </View>
          </View>
        </View>

        {/* Owner Open Finance auto-sync shortcut */}
        {isOwner ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('pluggy_auto.open_finance_link')}
            onPress={() => router.push('/pluggy')}
            style={({ pressed }: WebPressableState) => [
              styles.openFinanceStrip,
              {
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <View style={styles.openFinanceLeft}>
              <Repeat size={15} color={colors.brandText} />
              <Text style={[styles.openFinanceText, { color: colors.textPrimary }]} numberOfLines={1}>
                {t('pluggy_auto.open_finance_link')}
              </Text>
            </View>
            <ChevronRight size={16} color={colors.textSecondary} />
          </Pressable>
        ) : null}

        {/* Smart Detected Bills & Utilities (works offline for all users) */}
        {detectedBills.length > 0 ? (
          <View style={styles.groupSection}>
            <View style={styles.detectedHeaderRow}>
              <View style={styles.detectedTitleWrap}>
                <Text style={[styles.groupTitle, { color: colors.textSecondary }]} numberOfLines={1}>
                  {t('bills_smart.section_title')}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('bills_smart.section_sub')}
                  accessibilityState={{ expanded: showDetectedInfo }}
                  onPress={() => setShowDetectedInfo((prev) => !prev)}
                  style={({ pressed, hovered }: WebPressableState) => [
                    styles.infoToggleBtn,
                    {
                      opacity: pressed ? 0.65 : hovered ? 0.85 : 1,
                      transform: [{ scale: pressed ? 0.94 : 1 }],
                    },
                  ]}
                >
                  <Info
                    size={15}
                    color={showDetectedInfo ? colors.brandText : colors.textMuted}
                  />
                </Pressable>
              </View>
              {detectedBills.length >= 2 ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={interpolate(t('bills_smart.activate_all_cta'), {
                    count: detectedBills.length,
                  })}
                  onPress={() => void handleActivateAllBills()}
                  style={({ pressed }: WebPressableState) => [
                    styles.activateAllBtn,
                    {
                      backgroundColor: colors.brandSoft,
                      opacity: pressed ? 0.7 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.activateAllText, { color: colors.brandText }]}>
                    {interpolate(t('bills_smart.activate_all_cta'), {
                      count: detectedBills.length,
                    })}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            {showDetectedInfo ? (
              <Text style={[styles.detectedSub, { color: colors.textMuted }]}>
                {t('bills_smart.section_sub')}
              </Text>
            ) : null}

            <View style={[styles.groupCard, { backgroundColor: colors.cardBg }]}>
              {detectedBills.map((bill, idx) => {
                const isLast = idx === detectedBills.length - 1;
                const catLabel = t(BILL_CAT_KEY_MAP[bill.category]);
                const avgDisplay = formatMoney(bill.averageAmount, language);
                const metaBits = [
                  interpolate(t('bills_smart.typical_day'), { day: bill.typicalDayOfMonth }),
                ];
                if (bill.distinctMonths >= 2) {
                  metaBits.push(
                    interpolate(t('bills_smart.months_count'), { count: bill.distinctMonths }),
                  );
                }
                if (bill.isVariableAmount) {
                  metaBits.push(t('bills_smart.variable_cue'));
                }

                return (
                  <View
                    key={bill.merchantKey}
                    style={[
                      styles.detectedRow,
                      !isLast && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                      },
                    ]}
                  >
                    <View style={styles.detectedTop}>
                      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                        <Text
                          style={[styles.rowTitle, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {bill.label}
                        </Text>
                        <View style={styles.detectedMetaRow}>
                          <View
                            style={[
                              styles.catPill,
                              { backgroundColor: hexToRgba(okBase, 0.12) },
                            ]}
                          >
                            <Text style={[styles.catPillText, { color: okPillColor }]}>
                              {catLabel}
                            </Text>
                          </View>
                          <Text
                            style={[styles.rowMeta, { color: colors.textSecondary, flexShrink: 1 }]}
                            numberOfLines={1}
                          >
                            {metaBits.join(' · ')}
                          </Text>
                        </View>
                      </View>
                      <Text
                        style={[styles.rowAmount, { color: colors.textPrimary }]}
                        accessibilityLabel={`${bill.label}, ${avgDisplay}`}
                        numberOfLines={1}
                      >
                        {avgDisplay}
                      </Text>
                    </View>

                    <View style={styles.detectedActions}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${t('bills_smart.activate_cta')}: ${bill.label}`}
                        onPress={() => void handleActivateBill(bill)}
                        style={({ pressed, hovered }: WebPressableState) => [
                          styles.detectedPrimaryBtn,
                          {
                            backgroundColor: colors.brandSoft,
                            opacity: pressed ? 0.76 : hovered ? 0.9 : 1,
                            transform: [{ scale: pressed ? 0.97 : 1 }],
                          },
                        ]}
                      >
                        <Repeat size={13} color={colors.brandText} />
                        <Text style={[styles.detectedPrimaryText, { color: colors.brandText }]}>
                          {t('bills_smart.activate_cta')}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={interpolate(t('bills_smart.dismiss_a11y'), {
                          name: bill.label,
                        })}
                        onPress={() => void handleDismissBill(bill)}
                        style={({ pressed, hovered }: WebPressableState) => [
                          styles.detectedSecondaryBtn,
                          {
                            backgroundColor: colors.surface,
                            opacity: pressed ? 0.68 : hovered ? 0.86 : 1,
                            transform: [{ scale: pressed ? 0.97 : 1 }],
                          },
                        ]}
                      >
                        <Text style={[styles.stopBtnText, { color: colors.textSecondary }]}>
                          {t('bills_smart.dismiss_cta')}
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
        ) : null}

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
                  const label = cleanTransactionDescription(item.description) || t('upcoming.untitled_bill');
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
  openFinanceStrip: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  openFinanceLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  openFinanceText: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  detectedSub: {
    fontSize: 12,
    lineHeight: 17,
    paddingHorizontal: 4,
    marginTop: -4,
  },
  activateAllBtn: {
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activateAllText: {
    fontSize: 12,
    fontWeight: '700',
  },
  detectedRow: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  detectedTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  detectedMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  catPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  catPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  detectedActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  detectedPrimaryBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  detectedPrimaryText: {
    fontSize: 13,
    fontWeight: '600',
  },
  detectedSecondaryBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  rhythmWrap: {
    marginTop: 14,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 8,
  },
  rhythmHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    columnGap: 8,
    rowGap: 2,
  },
  rhythmTitle: {
    fontSize: 12,
    fontWeight: '500',
  },
  rhythmStatus: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  rhythmDotRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    width: '100%',
    minHeight: 16,
  },
  rhythmDaySlot: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 3,
    minWidth: 0,
  },
  rhythmTodayBar: {
    width: 6,
    height: 2,
    borderRadius: 1,
  },
  rhythmTickRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: -2,
  },
  rhythmTick: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  rhythmTodayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: -2,
  },
  rhythmLegendDot: {
    width: 6,
    height: 2,
    borderRadius: 1,
  },
  rhythmTodayText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  detectedHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 4,
    gap: 8,
    minHeight: 44,
  },
  detectedTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
  },
  infoToggleBtn: {
    minWidth: 44,
    minHeight: 44,
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
});
