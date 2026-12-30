import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  FlatList,
  LayoutAnimation,
  Platform,
  useWindowDimensions,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { setConfigValue, useConfigValue, type Transaction } from '../../src/db/db';
import { useFinanceData } from '../../src/context/FinanceDataContext';
import {
  startOfMonth,
  endOfMonth,
  isToday,
  subDays,
} from 'date-fns';
import { LedgerRow, type TransactionType } from '../../src/components/Ledger/LedgerRow';
import { DesktopLedgerGrid } from '../../src/components/Ledger/DesktopLedgerGrid';
import { SafeToSpendBar } from '../../src/components/Ledger/SafeToSpendBar';
import { UpcomingBillsStrip } from '../../src/components/Ledger/UpcomingBillsStrip';
import { FilterSheet, type FilterType } from '../../src/components/Ledger/FilterSheet';
import { OnboardingModal } from '../../src/components/Onboarding/OnboardingModal';
import { OnboardingNudgeBanner } from '../../src/components/Onboarding/OnboardingNudgeBanner';
import { ChevronLeft, ChevronRight, ChevronDown, Eye, EyeOff, MessageCircle, Rows2, Rows3, Search } from 'lucide-react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FadeSlideIn } from '../../src/components/ui/Motion';
import { showToast } from '../../src/components/ui/ToastHost';
import { getDirectionOffset } from '../../src/utils/motionConfig';
import {
  consumePendingJumpToToday,
  isSameYearMonth,
  subscribeJumpToToday,
} from '../../src/utils/jumpTodayBus';
import { emitOpenCommandPalette } from '../../src/components/ui/CommandPaletteModal';
import {
  canDisplayOnboardingWizard,
  consumePendingOnboardingReset,
  consumePendingOnboardingStep,
  shouldLatchOnboardingAutoOpen,
  subscribeOpenOnboarding,
  subscribeResetOnboarding,
  type OnboardingStep,
} from '../../src/utils/onboardingSchedule';
import { useOnboardingState } from '../../src/hooks/useOnboardingState';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { useDailyStatus } from '../../src/hooks/useDailyStatus';
import { useAuth } from '../../src/context/AuthContext';
import { useLanguage } from '../../src/context/LanguageContext';
import { usePrivacy } from '../../src/context/PrivacyContext';
import { TypeIcon } from '../../src/components/Ledger/TypeIcon';
import { useAppTheme } from '../../src/styles/theme';
import { toDateKey } from '../../src/utils/dateKey';
import { formatMonthShort } from '../../src/utils/format';
import { interpolate } from '../../src/utils/interpolate';
import { computeDailyLedger } from '../../src/utils/ledgerEngine';
import { computeSafeToSpend } from '../../src/utils/safeToSpend';
import {
  aggregateUpcomingBills,
  CONFIRMED_BILLS_CONFIG_KEY,
  DEFAULT_OVERDUE_WINDOW_DAYS,
  makeBillConfirmationKey,
  parseConfirmedBillsConfig,
  serializeConfirmedBillsConfig,
  type UpcomingBillItem,
} from '../../src/utils/upcomingBills';

const COMPACT_DAYS_KEY = '@prumo_mobile_compact_days';
const SINGLE_FILTER_ROW_HEIGHT = 49;

interface DailyEntry {
  date: Date;
  dateKey: string;
  dayTransactions: Transaction[];
  balance: number;
  isChecked: boolean;
}

export default function LedgerScreen() {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, togglePrivacy, formatMoney } = usePrivacy();
  const router = useRouter();
  const { jumpToday } = useLocalSearchParams<{ jumpToday?: string }>();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const { checkedDates, toggleDate } = useDailyStatus();

  const [initialJumpPending] = useState<boolean>(
    () => consumePendingJumpToToday() || Boolean(jumpToday)
  );
  const [prevJumpTodayParam, setPrevJumpTodayParam] = useState(jumpToday);
  const [currentDate, setCurrentDate] = useState(() => startOfMonth(new Date()));
  const [filter, setFilter] = useState<FilterType>('all');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [compactDays, setCompactDays] = useState<boolean>(() => {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      try {
        const saved = localStorage.getItem(COMPACT_DAYS_KEY);
        if (saved === 'false') return false;
        if (saved === 'true') return true;
      } catch {
        // Ignore storage read errors
      }
    }
    return true;
  });
  const [shouldScrollToToday, setShouldScrollToToday] = useState<boolean>(
    () => !isDesktop && initialJumpPending
  );
  const [jumpTodayTick, setJumpTodayTick] = useState<number>(() =>
    isDesktop && initialJumpPending ? 1 : 0
  );
  const [initialPendingStep] = useState<OnboardingStep | null>(() => {
    consumePendingOnboardingReset();
    return consumePendingOnboardingStep();
  });
  const [manualWizardOpen, setManualWizardOpen] = useState<boolean>(initialPendingStep !== null);
  const [wizardInitialStep, setWizardInitialStep] = useState<OnboardingStep>(
    initialPendingStep ?? 1
  );
  const [wizardSessionKey, setWizardSessionKey] = useState(0);
  const [dismissedAutoOpenSession, setDismissedAutoOpenSession] = useState(false);
  const [latchedAutoOpenSession, setLatchedAutoOpenSession] = useState(false);
  const listRef = useRef<FlatList<DailyEntry>>(null);

  if (jumpToday !== prevJumpTodayParam) {
    setPrevJumpTodayParam(jumpToday);
    if (jumpToday) {
      const todayMonth = startOfMonth(new Date());
      if (!isSameYearMonth(currentDate, todayMonth)) {
        setCurrentDate(todayMonth);
      }
      if (isDesktop) {
        setJumpTodayTick((n) => n + 1);
      } else {
        setShouldScrollToToday(true);
      }
    }
  }

  const { isDbHydrated, txCount, shouldAutoOpenWizard, nudgeKind, markSeen, dismissNudge } =
    useOnboardingState(manualWizardOpen || latchedAutoOpenSession);

  const nextLatchedAutoOpen = shouldLatchOnboardingAutoOpen({
    isDbHydrated,
    shouldAutoOpenWizard,
    dismissedAutoOpenSession,
    latchedAutoOpenSession,
  });
  if (nextLatchedAutoOpen !== latchedAutoOpenSession) {
    setLatchedAutoOpenSession(nextLatchedAutoOpen);
  }

  const effectiveWizardOpen = canDisplayOnboardingWizard({
    isDbHydrated,
    manualWizardOpen,
    shouldAutoOpenWizard,
    dismissedAutoOpenSession,
    latchedAutoOpenSession: nextLatchedAutoOpen,
  });

  useEffect(() => {
    return subscribeOpenOnboarding((step) => {
      setWizardInitialStep(step);
      setWizardSessionKey((k) => k + 1);
      setManualWizardOpen(true);
    });
  }, []);

  useEffect(() => {
    return subscribeResetOnboarding(() => {
      setDismissedAutoOpenSession(false);
      setLatchedAutoOpenSession(false);
      setManualWizardOpen(false);
      setWizardInitialStep(1);
      setWizardSessionKey((k) => k + 1);
    });
  }, []);

  const jumpToToday = useCallback(() => {
    const todayMonth = startOfMonth(new Date());
    setCurrentDate((prev) => (isSameYearMonth(prev, todayMonth) ? prev : todayMonth));
    if (isDesktop) {
      setJumpTodayTick((n) => n + 1);
    } else {
      setShouldScrollToToday(true);
    }
  }, [isDesktop]);

  useEffect(() => {
    return subscribeJumpToToday(jumpToToday);
  }, [jumpToToday]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    let cancelled = false;
    AsyncStorage.getItem(COMPACT_DAYS_KEY)
      .then((saved) => {
        if (cancelled) return;
        if (saved === 'false') setCompactDays(false);
        else if (saved === 'true') setCompactDays(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const toggleCompactDays = useCallback(() => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setCompactDays((prev) => {
      const next = !prev;
      const serialized = next ? 'true' : 'false';
      if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(COMPACT_DAYS_KEY, serialized);
        } catch {
          // Ignore storage write errors
        }
      } else {
        AsyncStorage.setItem(COMPACT_DAYS_KEY, serialized).catch(() => {});
      }
      return next;
    });
  }, []);

  const monthStart = useMemo(() => startOfMonth(currentDate), [currentDate]);
  const monthEnd = useMemo(() => endOfMonth(currentDate), [currentDate]);

  const {
    saldosTransactions: filteredAllTransactions,
    budgetCategories: categories,
    creditCards,
    dailyDivisor,
    dailyAllowance: dailyPredictionValue,
    futureBalances9: futureBalances,
  } = useFinanceData();

  const { user, syncNow } = useAuth();
  const rawConfirmedBills = useConfigValue(CONFIRMED_BILLS_CONFIG_KEY, '{}');
  const confirmedBills = useMemo(
    () => parseConfirmedBillsConfig(rawConfirmedBills),
    [rawConfirmedBills],
  );
  const confirmedBillsRef = useRef<Record<string, string>>(confirmedBills);
  const latestDbConfirmedBillsRef = useRef<Record<string, string>>(confirmedBills);
  const pendingBillConfirmOpsRef = useRef(0);
  const billConfirmQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    latestDbConfirmedBillsRef.current = confirmedBills;
    if (pendingBillConfirmOpsRef.current === 0) {
      confirmedBillsRef.current = confirmedBills;
    }
  }, [confirmedBills]);

  const todayKey = useMemo(() => toDateKey(new Date()), []);

  const upcomingBillsSummary = useMemo(
    () =>
      aggregateUpcomingBills({
        transactions: filteredAllTransactions,
        creditCards,
        today: todayKey,
        overdueWindowDays: DEFAULT_OVERDUE_WINDOW_DAYS,
        confirmedBillKeys: confirmedBills,
      }),
    [filteredAllTransactions, creditCards, todayKey, confirmedBills],
  );

  const handleMarkBillPaid = useCallback(
    (item: UpcomingBillItem) => {
      const key = makeBillConfirmationKey(item);
      if (Object.prototype.hasOwnProperty.call(confirmedBillsRef.current, key)) {
        return;
      }

      const nextMap: Record<string, string> = {
        ...confirmedBillsRef.current,
        [key]: todayKey,
      };
      confirmedBillsRef.current = nextMap;
      const ninetyDaysAgoKey = toDateKey(subDays(new Date(), 90));
      const serialized = serializeConfirmedBillsConfig(nextMap, ninetyDaysAgoKey);

      pendingBillConfirmOpsRef.current += 1;
      billConfirmQueueRef.current = billConfirmQueueRef.current
        .then(async () => {
          await setConfigValue(CONFIRMED_BILLS_CONFIG_KEY, serialized, user?.id);
          if (user) {
            void Promise.resolve(syncNow()).catch(() => {});
          }
          const billTitle = item.title || t('upcoming.untitled_bill');
          showToast({
            message: interpolate(t('upcoming.marked_paid_toast'), { title: billTitle }),
            actionLabel: t('toast.undo'),
            onAction: () => {
              if (!Object.prototype.hasOwnProperty.call(confirmedBillsRef.current, key)) {
                return;
              }
              const restMap: Record<string, string> = { ...confirmedBillsRef.current };
              delete restMap[key];
              confirmedBillsRef.current = restMap;
              const undoPruneKey = toDateKey(subDays(new Date(), 90));
              const undoSerialized = serializeConfirmedBillsConfig(restMap, undoPruneKey);

              pendingBillConfirmOpsRef.current += 1;
              billConfirmQueueRef.current = billConfirmQueueRef.current
                .then(async () => {
                  await setConfigValue(CONFIRMED_BILLS_CONFIG_KEY, undoSerialized, user?.id);
                  if (user) {
                    void Promise.resolve(syncNow()).catch(() => {});
                  }
                })
                .catch(() => {
                  confirmedBillsRef.current = latestDbConfirmedBillsRef.current;
                })
                .finally(() => {
                  pendingBillConfirmOpsRef.current = Math.max(
                    0,
                    pendingBillConfirmOpsRef.current - 1,
                  );
                });
            },
          });
        })
        .catch(() => {
          const revertedMap: Record<string, string> = { ...confirmedBillsRef.current };
          delete revertedMap[key];
          confirmedBillsRef.current = revertedMap;
        })
        .finally(() => {
          pendingBillConfirmOpsRef.current = Math.max(0, pendingBillConfirmOpsRef.current - 1);
        });
    },
    [todayKey, user, syncNow, t],
  );

  const safeToSpendResult = useMemo(
    () =>
      computeSafeToSpend({
        transactions: filteredAllTransactions,
        creditCards,
        today: todayKey,
      }),
    [filteredAllTransactions, creditCards, todayKey],
  );

  const handlePressUpcomingTransaction = useCallback(
    (sourceId: string) => {
      router.push(`/add?id=${encodeURIComponent(sourceId)}`);
    },
    [router],
  );

  const handlePressUpcomingCard = useCallback(
    (cardId: string) => {
      router.push(`/credit-cards?cardId=${encodeURIComponent(cardId)}`);
    },
    [router],
  );

  const mobileLedger = useMemo(() => {
    if (isDesktop) return null;
    return computeDailyLedger({
      transactions: filteredAllTransactions,
      creditCards,
      startDate: monthStart,
      endDate: monthEnd,
      dailyAllowance: dailyPredictionValue,
    });
  }, [
    isDesktop,
    filteredAllTransactions,
    creditCards,
    monthStart,
    monthEnd,
    dailyPredictionValue,
  ]);

  const openingBalance = mobileLedger?.openingBalance ?? 0;

  const dailyData = useMemo<DailyEntry[]>(() => {
    if (!mobileLedger) return [];
    const virtualLabel = t('ledger.virtual_daily');
    return mobileLedger.days.map((day) => {
      const dayTransactions: Transaction[] = day.isVirtualDaily
        ? [
            ...day.transactions,
            {
              id: `virtual-${day.dateKey}`,
              amount: day.virtualDailyAmount,
              type: 'daily',
              date: day.dateKey,
              description: virtualLabel,
              tagId: '',
              isRecurring: false,
            },
          ]
        : day.transactions;

      return {
        date: day.date,
        dateKey: day.dateKey,
        dayTransactions,
        balance: day.balance,
        isChecked: checkedDates.has(day.dateKey),
      };
    });
  }, [mobileLedger, checkedDates, t]);

  const handleCellClick = useCallback(
    (type: TransactionType, date: Date, total?: number, isVirtual?: boolean) => {
      const dateKey = toDateKey(date);
      if (total === 0 && !isVirtual) {
        router.push(`/add?type=${type}&date=${dateKey}`);
        return;
      }
      router.push(`/transactions?date=${dateKey}&type=${type}`);
    },
    [router]
  );

  const handleCellLongPress = useCallback(
    (type: TransactionType, date: Date) => {
      router.push(`/add?type=${type}&date=${toDateKey(date)}`);
    },
    [router]
  );

  const handleQuickAddDay = useCallback(
    (date: Date) => {
      router.push(`/add?type=daily&date=${toDateKey(date)}`);
    },
    [router]
  );

  const handleSelectFilter = useCallback((nextFilter: FilterType) => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setFilter(nextFilter);
    setIsFilterOpen(false);
  }, []);

  const [monthDir, setMonthDir] = useState<-1 | 0 | 1>(0);
  const monthKey = `${currentDate.getFullYear()}-${currentDate.getMonth()}`;

  const changeMonth = useCallback((offset: number) => {
    setMonthDir(offset > 0 ? 1 : -1);
    setCurrentDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + offset, 1));
  }, []);

  useEffect(() => {
    if (!shouldScrollToToday) return;
    const todayIndex = dailyData.findIndex((d) => isToday(d.date));
    const timer = setTimeout(
      () => {
        if (todayIndex >= 0) {
          listRef.current?.scrollToIndex({
            index: todayIndex,
            animated: true,
            viewPosition: 0.25,
          });
        }
        setShouldScrollToToday(false);
      },
      todayIndex >= 0 ? 120 : 0
    );
    return () => clearTimeout(timer);
  }, [shouldScrollToToday, dailyData]);

  const filterLabel = useMemo(() => {
    const keyMap: Record<FilterType, string> = {
      all: 'filter.all',
      income: 'filter.income',
      expense: 'filter.expense',
      daily: 'filter.daily',
      savings: 'filter.savings',
      credit: 'filter.credit',
    };
    return t(keyMap[filter]);
  }, [filter, t]);

  const renderItem = useCallback(
    ({ item }: { item: DailyEntry }) => (
      <LedgerRow
        date={item.date}
        dateKey={item.dateKey}
        transactions={item.dayTransactions}
        balance={item.balance}
        isCheckedIn={item.isChecked}
        filter={filter}
        compactMode={compactDays}
        onCellClick={handleCellClick}
        onCellLongPress={handleCellLongPress}
        onQuickAddDay={handleQuickAddDay}
        onToggleCheckIn={toggleDate}
      />
    ),
    [filter, compactDays, handleCellClick, handleCellLongPress, handleQuickAddDay, toggleDate]
  );

  const keyExtractor = useCallback((item: DailyEntry) => item.dateKey, []);

  const getSingleFilterItemLayout = useCallback(
    (_data: ArrayLike<DailyEntry> | null | undefined, index: number) => ({
      length: SINGLE_FILTER_ROW_HEIGHT,
      offset: SINGLE_FILTER_ROW_HEIGHT * index,
      index,
    }),
    []
  );

  const handleOpenWizardAtStep = useCallback((step: OnboardingStep) => {
    setWizardInitialStep(step);
    setWizardSessionKey((k) => k + 1);
    setManualWizardOpen(true);
  }, []);

  const handleCloseWizard = useCallback(() => {
    setLatchedAutoOpenSession(false);
    setDismissedAutoOpenSession(true);
    setManualWizardOpen(false);
    void markSeen();
  }, [markSeen]);

  const handleOnboardingCompleted = useCallback(() => {
    setLatchedAutoOpenSession(false);
    setDismissedAutoOpenSession(true);
    setManualWizardOpen(false);
    jumpToToday();
  }, [jumpToToday]);

  const handleDismissNudge = useCallback(() => {
    void dismissNudge();
  }, [dismissNudge]);

  const onboardingBanner =
    !effectiveWizardOpen && nudgeKind ? (
      <OnboardingNudgeBanner
        kind={nudgeKind}
        onAction={handleOpenWizardAtStep}
        onDismiss={handleDismissNudge}
      />
    ) : null;

  const onboardingModal =
    isDbHydrated || effectiveWizardOpen ? (
      <OnboardingModal
        key={wizardSessionKey}
        visible={effectiveWizardOpen}
        initialStep={manualWizardOpen ? wizardInitialStep : 1}
        hasExistingTransactions={txCount > 0 || filteredAllTransactions.length > 0}
        existingTransactions={filteredAllTransactions}
        existingCategories={categories}
        creditCards={creditCards}
        defaultDivisor={dailyDivisor}
        onClose={handleCloseWizard}
        onCompleted={handleOnboardingCompleted}
      />
    ) : null;

  if (isDesktop) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {onboardingBanner}
        <SafeToSpendBar
          result={safeToSpendResult}
          creditCards={creditCards}
          onPressTransaction={handlePressUpcomingTransaction}
          onPressCard={handlePressUpcomingCard}
          isDesktop
        />
        <DesktopLedgerGrid
          startMonth={currentDate}
          monthsCount={12}
          transactions={filteredAllTransactions}
          dailyPredictionValue={dailyPredictionValue}
          checkedDates={checkedDates}
          onToggleCheckIn={toggleDate}
          onCellClick={handleCellClick}
          onCellLongPress={handleCellLongPress}
          onShiftMonths={changeMonth}
          onSelectStartMonth={(nextDate) => setCurrentDate(startOfMonth(nextDate))}
          jumpTodayTick={jumpTodayTick}
          upcomingBillsSummary={upcomingBillsSummary}
          onPressUpcomingCard={handlePressUpcomingCard}
          onMarkUpcomingBillPaid={handleMarkBillPaid}
        />
        {onboardingModal}
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View
        style={[
          styles.header,
          {
            backgroundColor: colors.bg,
            borderBottomColor: colors.border,
            paddingHorizontal: width < 360 ? 10 : 14,
          },
        ]}
      >
        <Pressable
          onPress={jumpToToday}
          hitSlop={6}
          style={styles.todayContainer}
          accessibilityRole="button"
          accessibilityLabel={t('desktop.go_today')}
        >
          <TodayCalendarIcon />
        </Pressable>

        <View style={[styles.monthSelector, { gap: width < 360 ? 4 : 8, flexShrink: 1 }]}>
          <Pressable
            onPress={() => changeMonth(-1)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('calendar.prev_month')}
          >
            <ChevronLeft size={width < 360 ? 20 : 24} color={colors.textPrimary} />
          </Pressable>
          <View style={{ overflow: 'hidden' }}>
            <FadeSlideIn
              triggerKey={monthKey}
              offsetX={getDirectionOffset(monthDir)}
              offsetY={0}
              variant="scroll"
              duration={220}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.monthText,
                  {
                    color: colors.textPrimary,
                    fontSize: width < 360 ? 18 : 20,
                    minWidth: width < 360 ? 64 : 78,
                  },
                ]}
              >
                {formatMonthShort(currentDate, language)}
              </Text>
            </FadeSlideIn>
          </View>
          <Pressable
            onPress={() => changeMonth(1)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('calendar.next_month')}
          >
            <ChevronRight size={width < 360 ? 20 : 24} color={colors.textPrimary} />
          </Pressable>
        </View>

        <View style={[styles.headerRightActions, { gap: width < 360 ? 2 : 4 }]}>
          <Pressable
            onPress={togglePrivacy}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={
              hideBalances ? t('privacy.show_balances') : t('privacy.hide_balances')
            }
            style={({ pressed }) => [
              styles.headerIconBtn,
              {
                backgroundColor: hideBalances ? colors.brandSoft : 'transparent',
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            {hideBalances ? (
              <EyeOff size={15} color={colors.brandText} strokeWidth={2.2} />
            ) : (
              <Eye size={15} color={colors.textSecondary} strokeWidth={2.2} />
            )}
          </Pressable>
          <Pressable
            onPress={emitOpenCommandPalette}
            style={({ pressed }) => [
              styles.headerIconBtn,
              { opacity: pressed ? 0.65 : 1 },
            ]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t('search.trigger')}
          >
            <Search size={19} color={colors.textPrimary} />
          </Pressable>
          <Pressable
            onPress={() => router.push('/ai-chat')}
            hitSlop={6}
            style={({ pressed }) => [
              styles.headerIconBtn,
              { opacity: pressed ? 0.65 : 1 },
            ]}
            accessibilityRole="button"
            accessibilityLabel={t('aiChat.open_a11y')}
          >
            <MessageCircle size={19} color={colors.textPrimary} strokeWidth={2} />
          </Pressable>
          <Pressable
            onPress={() => router.push('/horizonte')}
            style={{ padding: 4 }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('horizonte.title')}
          >
            <HorizonteGridButton balances={futureBalances} />
          </Pressable>
        </View>
      </View>

      <UpcomingBillsStrip
        summary={upcomingBillsSummary}
        onPressTransaction={handlePressUpcomingTransaction}
        onPressCard={handlePressUpcomingCard}
        onMarkPaid={handleMarkBillPaid}
      />

      <SafeToSpendBar
        result={safeToSpendResult}
        creditCards={creditCards}
        onPressTransaction={handlePressUpcomingTransaction}
        onPressCard={handlePressUpcomingCard}
      />

      <View
        style={[
          styles.columnsHeader,
          {
            backgroundColor: colors.bg,
            borderBottomColor: colors.cellBorder,
          },
        ]}
      >
        <Text
          style={[
            styles.colText,
            { width: '13%', minWidth: 44, textAlign: 'center', color: colors.textMuted },
          ]}
        >
          {t('ledger.day')}
        </Text>

        <View style={styles.filterHeaderControls}>
          <Pressable
            onPress={() => setIsFilterOpen(true)}
            hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="button"
            accessibilityLabel={`${t('filter.title')}: ${filterLabel}`}
            style={[
              styles.filterBtn,
              { backgroundColor: colors.surface },
            ]}
          >
            <View style={styles.filterIconWrapper}>
              {filter === 'all' ? (
                <View style={{ flexDirection: 'row', gap: 3 }}>
                  <View
                    style={[
                      styles.dot,
                      { backgroundColor: isDark ? colors.greenDark : colors.green },
                    ]}
                  />
                  <View
                    style={[
                      styles.dot,
                      { backgroundColor: isDark ? colors.redDark : colors.red },
                    ]}
                  />
                  <View
                    style={[
                      styles.dot,
                      { backgroundColor: isDark ? colors.pinkDark : colors.pink },
                    ]}
                  />
                </View>
              ) : (
                <TypeIcon type={filter as TransactionType} size={16} />
              )}
            </View>
            <Text style={[styles.filterText, { color: colors.textPrimary }]} numberOfLines={1}>
              {filterLabel}
            </Text>
            <ChevronDown size={14} color={colors.textMuted} />
          </Pressable>

          <Pressable
            onPress={toggleCompactDays}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={compactDays ? t('ledger.expanded_mode') : t('ledger.compact_mode')}
            accessibilityState={{ selected: compactDays }}
            style={({ pressed }) => [
              styles.compactToggleBtn,
              {
                backgroundColor: compactDays ? colors.brandSoft : colors.surface,
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            {compactDays ? (
              <Rows2 size={15} color={colors.brandText} />
            ) : (
              <Rows3 size={15} color={colors.textMuted} />
            )}
          </Pressable>
        </View>

        <Text style={[styles.colText, { width: '40%', textAlign: 'right', paddingRight: 14, color: colors.textMuted }]}>
          {t('ledger.balances')}
        </Text>
      </View>

      <FadeSlideIn
        style={{ flex: 1, overflow: 'hidden' }}
        triggerKey={monthKey}
        offsetX={getDirectionOffset(monthDir)}
        offsetY={0}
        variant="scroll"
      >
        <FlatList
          ref={listRef}
          data={dailyData}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          getItemLayout={filter !== 'all' ? getSingleFilterItemLayout : undefined}
          style={styles.ledgerList}
        initialNumToRender={16}
        maxToRenderPerBatch={12}
        windowSize={7}
        onScrollToIndexFailed={(info) => {
          listRef.current?.scrollToOffset({
            offset: info.averageItemLength * info.index,
            animated: true,
          });
        }}
        ListHeaderComponent={
          <>
            {onboardingBanner}
            {openingBalance !== 0 ? (
              <View
                style={[
                  styles.openingRow,
                  { backgroundColor: colors.surface, borderBottomColor: colors.border },
                ]}
              >
                <Text style={[styles.openingLabel, { color: colors.textSecondary }]}>
                  {t('ledger.opening_balance')}
                </Text>
                <Text
                  style={[
                    styles.openingValue,
                    {
                      color:
                        openingBalance < 0
                          ? isDark
                            ? colors.redDark
                            : colors.red
                          : isDark
                            ? colors.greenDark
                            : colors.green,
                    },
                  ]}
                >
                  {formatMoney(openingBalance, language)}
                </Text>
              </View>
            ) : null}
          </>
        }
        />
      </FadeSlideIn>

      <FilterSheet
        isOpen={isFilterOpen}
        selected={filter}
        onSelect={handleSelectFilter}
        onClose={() => setIsFilterOpen(false)}
      />
      {onboardingModal}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  todayContainer: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerRightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  headerIconBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  monthText: {
    fontSize: 20,
    fontWeight: '700',
    minWidth: 78,
    textAlign: 'center',
  },
  columnsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  colText: {
    fontSize: 13,
    fontWeight: '600',
  },
  filterHeaderControls: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 4,
  },
  filterBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: 10,
  },
  compactToggleBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterIconWrapper: {
    width: 22,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterText: {
    fontSize: 14,
    fontWeight: '600',
    flex: 1,
    textAlign: 'center',
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  openingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  openingLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  openingValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  ledgerList: {
    flex: 1,
  },
});
