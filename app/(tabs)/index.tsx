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
} from '../../src/db/db';
import {
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  isToday,
  startOfDay,
  isAfter,
} from 'date-fns';
import { LedgerRow, type TransactionType } from '../../src/components/Ledger/LedgerRow';
import { DesktopLedgerGrid } from '../../src/components/Ledger/DesktopLedgerGrid';
import { FilterSheet, type FilterType } from '../../src/components/Ledger/FilterSheet';
import { ChevronLeft, ChevronRight, ChevronDown, Plus, X } from 'lucide-react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FadeSlideIn } from '../../src/components/ui/Motion';
import { getDirectionOffset } from '../../src/utils/motionConfig';
import {
  consumePendingJumpToToday,
  isSameYearMonth,
  subscribeJumpToToday,
} from '../../src/utils/jumpTodayBus';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { useFilteredTransactions } from '../../src/hooks/useFilteredTransactions';
import { useDailyStatus } from '../../src/hooks/useDailyStatus';
import { useLanguage } from '../../src/context/LanguageContext';
import { TypeIcon } from '../../src/components/Ledger/TypeIcon';
import { calculateDailyBudget } from '../../src/utils/budgetCalc';
import { useAppTheme } from '../../src/styles/theme';
import { toDateKey, getDateKey } from '../../src/utils/dateKey';
import { formatCurrency, formatMonthShort } from '../../src/utils/format';
import {
  expandRecurringTransactions,
  calculateOpeningBalance,
  transactionDelta,
} from '../../src/utils/recurrence';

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

  const [currentDate, setCurrentDate] = useState(() => startOfMonth(new Date()));
  const [filter, setFilter] = useState<FilterType>('all');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [shouldScrollToToday, setShouldScrollToToday] = useState(false);
  const [jumpTodayTick, setJumpTodayTick] = useState(0);
  const [dismissedWelcome, setDismissedWelcome] = useState(false);
  const listRef = useRef<FlatList<DailyEntry>>(null);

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
    if (consumePendingJumpToToday()) {
      jumpToToday();
    }
    return subscribeJumpToToday(jumpToToday);
  }, [jumpToToday]);

  useEffect(() => {
    if (jumpToday) {
      jumpToToday();
    }
  }, [jumpToday, jumpToToday]);

  const monthStart = useMemo(() => startOfMonth(currentDate), [currentDate]);
  const monthEnd = useMemo(() => endOfMonth(currentDate), [currentDate]);
  const daysInMonth = useMemo(
    () => (isDesktop ? [] : eachDayOfInterval({ start: monthStart, end: monthEnd })),
    [isDesktop, monthStart, monthEnd]
  );

  // Load all active transactions so opening balance carry-over and recurring rules work accurately
  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
  );
  const filteredAllTransactions = useFilteredTransactions(allTransactions, 'calcSaldos');

  const categories = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL'
  );
  const divisorStr = useConfigValue('daily_divisor', '30');
  const dailyDivisor = Math.max(1, Number(divisorStr) || 30);
  const { daily: dailyPredictionValue } = useMemo(
    () => calculateDailyBudget(categories, dailyDivisor),
    [categories, dailyDivisor]
  );

  const openingBalance = useMemo(
    () => (isDesktop ? 0 : calculateOpeningBalance(filteredAllTransactions, monthStart)),
    [isDesktop, filteredAllTransactions, monthStart]
  );

  const dailyData = useMemo<DailyEntry[]>(() => {
    if (isDesktop) return [];
    const expandedMonth = expandRecurringTransactions(
      filteredAllTransactions,
      monthStart,
      monthEnd
    );

    const byDay = new Map<string, Transaction[]>();
    for (const tx of expandedMonth) {
      const key = getDateKey(tx.date);
      const list = byDay.get(key);
      if (list) list.push(tx);
      else byDay.set(key, [tx]);
    }

    let runningBalance = openingBalance;
    const today = startOfDay(new Date());
    const result: DailyEntry[] = [];

    for (const date of daysInMonth) {
      const dateKey = toDateKey(date);
      let dayTransactions = byDay.get(dateKey) ?? [];

      const isFuture = isAfter(startOfDay(date), today);
      const hasRealDaily = dayTransactions.some((tx) => tx.type === 'daily');
      const virtualDaily = isFuture && !hasRealDaily ? dailyPredictionValue : 0;

      if (virtualDaily > 0) {
        dayTransactions = [
          ...dayTransactions,
          {
            id: `virtual-${dateKey}`,
            amount: virtualDaily,
            type: 'daily',
            date: date.toISOString(),
            description: t('ledger.virtual_daily'),
            tagId: '',
            isRecurring: false,
          },
        ];
      }

      for (const tx of dayTransactions) {
        runningBalance += transactionDelta(tx);
      }

      result.push({
        date,
        dateKey,
        dayTransactions,
        balance: Number(runningBalance.toFixed(2)),
        isChecked: checkedDates.has(dateKey),
      });
    }

    return result;
  }, [
    isDesktop,
    filteredAllTransactions,
    monthStart,
    monthEnd,
    openingBalance,
    daysInMonth,
    dailyPredictionValue,
    checkedDates,
    t,
  ]);

  const futureBalances = useMemo(() => {
    if (dailyData.length === 0) return [];
    const lastEntry = dailyData[dailyData.length - 1];
    let balance = lastEntry.balance;
    const result: number[] = [balance];
    for (let i = 1; i < 9; i++) {
      balance -= dailyPredictionValue;
      result.push(balance);
    }
    return result;
  }, [dailyData, dailyPredictionValue]);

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
    if (todayIndex >= 0) {
      const timer = setTimeout(() => {
        listRef.current?.scrollToIndex({
          index: todayIndex,
          animated: true,
          viewPosition: 0.25,
        });
        setShouldScrollToToday(false);
      }, 120);
      return () => clearTimeout(timer);
    }
    setShouldScrollToToday(false);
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
  const showWelcome =
    !dismissedWelcome && allTransactions.length === 0 && categories.length === 0;

  const welcomeBanner = showWelcome ? (
    <View
      style={[
        styles.welcomeBanner,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      <View style={styles.welcomeTextCol}>
        <Text style={[styles.welcomeTitle, { color: colors.textPrimary }]}>
          {t('ledger.welcome_title')}
        </Text>
        <Text style={[styles.welcomeSub, { color: colors.textSecondary }]}>
          {t('ledger.welcome_sub')}
        </Text>
      </View>
      <View style={styles.welcomeActions}>
        <Pressable
          onPress={() => router.push('/add?type=expense')}
          style={[styles.welcomePrimaryBtn, { backgroundColor: colors.brand }]}
        >
          <Plus size={14} color="#FFFFFF" />
          <Text style={styles.welcomePrimaryText}>{t('ledger.welcome_add')}</Text>
        </Pressable>
        <Pressable
          onPress={() => router.push('/daily-calculation')}
          style={[
            styles.welcomeSecondaryBtn,
            { borderColor: colors.border, backgroundColor: colors.bg },
          ]}
        >
          <Text style={[styles.welcomeSecondaryText, { color: colors.textPrimary }]}>
            {t('ledger.welcome_daily')}
          </Text>
        </Pressable>
        <Pressable onPress={() => setDismissedWelcome(true)} hitSlop={8} style={{ padding: 4 }}>
          <X size={16} color={colors.textSecondary} />
        </Pressable>
      </View>
    </View>
  ) : null;

  if (isDesktop) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        {welcomeBanner}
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
        <Pressable onPress={jumpToToday} style={styles.todayContainer} accessibilityLabel="Today">
          <TodayCalendarIcon />
        </Pressable>

        <View style={styles.monthSelector}>
          <Pressable onPress={() => changeMonth(-1)} hitSlop={10}>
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
          <Pressable onPress={() => changeMonth(1)} hitSlop={10}>
            <ChevronRight size={24} color={colors.textPrimary} />
          </Pressable>
        </View>

        <Pressable onPress={() => router.push('/horizonte')} style={{ padding: 4 }} hitSlop={8}>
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
            {welcomeBanner}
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
  welcomeBanner: {
    marginHorizontal: 16,
    marginTop: 12,
    marginBottom: 4,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  welcomeTextCol: { flex: 1, minWidth: 200, gap: 2 },
  welcomeTitle: { fontSize: 15, fontWeight: '700' },
  welcomeSub: { fontSize: 13 },
  welcomeActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  welcomePrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 18,
  },
  welcomePrimaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  welcomeSecondaryBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 18,
    borderWidth: 1,
  },
  welcomeSecondaryText: { fontSize: 13, fontWeight: '600' },
});
