import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  FlatList,
  LayoutAnimation,
  useWindowDimensions,
} from 'react-native';
import {
  useSQL,
  useConfigValue,
  type Transaction,
  type BudgetCategory,
  type CreditCard,
} from '../../src/db/db';
import {
  startOfMonth,
  endOfMonth,
  isToday,
} from 'date-fns';
import { LedgerRow, type TransactionType } from '../../src/components/Ledger/LedgerRow';
import { DesktopLedgerGrid } from '../../src/components/Ledger/DesktopLedgerGrid';
import { FilterSheet, type FilterType } from '../../src/components/Ledger/FilterSheet';
import { OnboardingModal } from '../../src/components/Onboarding/OnboardingModal';
import { OnboardingNudgeBanner } from '../../src/components/Onboarding/OnboardingNudgeBanner';
import { ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FadeSlideIn } from '../../src/components/ui/Motion';
import { getDirectionOffset } from '../../src/utils/motionConfig';
import {
  consumePendingJumpToToday,
  isSameYearMonth,
  subscribeJumpToToday,
} from '../../src/utils/jumpTodayBus';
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
import { useFilteredTransactions } from '../../src/hooks/useFilteredTransactions';
import { useDailyStatus } from '../../src/hooks/useDailyStatus';
import { useLanguage } from '../../src/context/LanguageContext';
import { TypeIcon } from '../../src/components/Ledger/TypeIcon';
import { calculateDailyBudget } from '../../src/utils/budgetCalc';
import { useAppTheme } from '../../src/styles/theme';
import { toDateKey } from '../../src/utils/dateKey';
import { formatCurrency, formatMonthShort } from '../../src/utils/format';
import { computeDailyLedger, computeFutureBalances } from '../../src/utils/ledgerEngine';

interface DailyEntry {
  date: Date;
  dateKey: string;
  dayTransactions: Transaction[];
  balance: number;
  isChecked: boolean;
}

export default function LedgerScreen() {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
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

  const monthStart = useMemo(() => startOfMonth(currentDate), [currentDate]);
  const monthEnd = useMemo(() => endOfMonth(currentDate), [currentDate]);

  // Load all active transactions so opening balance carry-over and recurring rules work accurately
  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
  );
  const filteredAllTransactions = useFilteredTransactions(allTransactions, 'calcSaldos');

  const categories = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL'
  );
  const creditCards = useSQL<CreditCard>(
    'SELECT * FROM credit_cards WHERE deleted_at IS NULL'
  );
  const divisorStr = useConfigValue('daily_divisor', '30');
  const dailyDivisor = Math.max(1, Number(divisorStr) || 30);
  const { daily: dailyPredictionValue } = useMemo(
    () => calculateDailyBudget(categories, dailyDivisor),
    [categories, dailyDivisor]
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

  const futureBalances = useMemo(() => {
    if (isDesktop) return [];
    return computeFutureBalances({
      transactions: filteredAllTransactions,
      creditCards,
      dailyAllowance: dailyPredictionValue,
      count: 9,
    });
  }, [isDesktop, filteredAllTransactions, creditCards, dailyPredictionValue]);

  const handleCellClick = useCallback(
    (type: TransactionType, date: Date) => {
      router.push(`/transactions?type=${type}&date=${toDateKey(date)}`);
    },
    [router]
  );

  const handleCellLongPress = useCallback(
    (type: TransactionType, date: Date) => {
      router.push(`/add?type=${type}&date=${toDateKey(date)}`);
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
        onCellClick={handleCellClick}
        onCellLongPress={handleCellLongPress}
        onToggleCheckIn={toggleDate}
      />
    ),
    [filter, handleCellClick, handleCellLongPress, toggleDate]
  );

  const keyExtractor = useCallback((item: DailyEntry) => item.dateKey, []);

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
          { backgroundColor: colors.bg, borderBottomColor: colors.border },
        ]}
      >
        <Pressable
          onPress={jumpToToday}
          style={styles.todayContainer}
          accessibilityRole="button"
          accessibilityLabel={t('desktop.go_today')}
        >
          <TodayCalendarIcon />
        </Pressable>

        <View style={styles.monthSelector}>
          <Pressable
            onPress={() => changeMonth(-1)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('calendar.prev_month')}
          >
            <ChevronLeft size={24} color={colors.textPrimary} />
          </Pressable>
          <View style={{ overflow: 'hidden' }}>
            <FadeSlideIn
              triggerKey={monthKey}
              offsetX={getDirectionOffset(monthDir)}
              offsetY={0}
              variant="scroll"
              duration={220}
            >
              <Text style={[styles.monthText, { color: colors.textPrimary }]}>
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
            <ChevronRight size={24} color={colors.textPrimary} />
          </Pressable>
        </View>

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

      <View
        style={[
          styles.columnsHeader,
          {
            backgroundColor: colors.surface,
            borderBottomColor: colors.border,
            borderTopColor: colors.border,
          },
        ]}
      >
        <Text style={[styles.colText, { width: '12%', textAlign: 'center' }]}>
          {t('ledger.day')}
        </Text>

        <View style={{ flex: 1, paddingHorizontal: 4 }}>
          <Pressable
            onPress={() => setIsFilterOpen(true)}
            style={[
              styles.filterBtn,
              { backgroundColor: colors.bg, borderColor: colors.border },
            ]}
          >
            <View style={styles.filterIconWrapper}>
              {filter === 'all' ? (
                <View style={{ flexDirection: 'row', gap: 2 }}>
                  <View style={[styles.dot, { backgroundColor: colors.green }]} />
                  <View style={[styles.dot, { backgroundColor: colors.red }]} />
                  <View style={[styles.dot, { backgroundColor: colors.pink }]} />
                </View>
              ) : (
                <TypeIcon type={filter as TransactionType} size={16} />
              )}
            </View>
            <Text style={[styles.filterText, { color: colors.textPrimary }]} numberOfLines={1}>
              {filterLabel}
            </Text>
            <ChevronDown size={14} color={colors.textSecondary} />
          </Pressable>
        </View>

        <Text style={[styles.colText, { width: '40%', textAlign: 'right', paddingRight: 14 }]}>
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
                    { color: openingBalance < 0 ? colors.red : colors.green },
                  ]}
                >
                  {formatCurrency(openingBalance, language)}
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
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  todayContainer: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calendarIcon: {
    width: 28,
    height: 28,
    overflow: 'hidden',
  },
  calendarTop: {
    height: 9,
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
    flexDirection: 'row',
    justifyContent: 'space-evenly',
    alignItems: 'center',
  },
  calendarPin: {
    width: 3,
    height: 5,
    borderRadius: 1.5,
  },
  calendarBody: {
    flex: 1,
    borderLeftWidth: 2,
    borderRightWidth: 2,
    borderBottomWidth: 2,
    borderBottomLeftRadius: 4,
    borderBottomRightRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calendarDay: {
    fontSize: 11,
    fontWeight: '800',
    marginTop: -1,
  },
  monthSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  monthText: {
    fontSize: 21,
    fontWeight: '700',
    minWidth: 88,
    textAlign: 'center',
  },
  columnsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
  colText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#888',
  },
  filterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    paddingVertical: 7,
    paddingHorizontal: 12,
    borderRadius: 40,
    width: '100%',
  },
  filterIconWrapper: {
    width: 22,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterText: {
    fontSize: 14,
    fontWeight: 'bold',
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
    borderBottomWidth: 1,
  },
  openingLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  openingValue: {
    fontSize: 14,
    fontWeight: '700',
  },
  ledgerList: {
    flex: 1,
  },
});
