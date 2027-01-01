import React, { useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import type { Transaction } from '../../src/db/db';
import { useFinanceData } from '../../src/context/FinanceDataContext';
import {
  startOfMonth,
  endOfMonth,
  eachDayOfInterval,
  getDaysInMonth,
  isAfter,
  isSameMonth,
  startOfDay,
} from 'date-fns';
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { usePrivacy } from '../../src/context/PrivacyContext';
import { filterTransactionsByMetric } from '../../src/hooks/useFilteredTransactions';
import { AppIcon, type AppIconName } from '../../src/components/AppIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { BalanceMovementsDrawer, type DrawerFilterType } from '../../src/components/Ledger/BalanceMovementsDrawer';
import { MovementModal } from '../../src/components/Forms/MovementModal';
import { AnimatedProgressBar, FadeSlideIn } from '../../src/components/ui/Motion';
import { getDirectionOffset } from '../../src/utils/motionConfig';
import { formatMonthShort } from '../../src/utils/format';
import { expandRecurringTransactions } from '../../src/utils/recurrence';
import { computeDailyAverage } from '../../src/utils/ledgerEngine';
import { getDateKey, parseDateKey, toDateKey } from '../../src/utils/dateKey';
import { computeMonthlySpendingInsights } from '../../src/utils/spendingInsights';
import { SpendingInsightsSection } from '../../src/components/Performance/SpendingInsightsSection';
import { TopMerchantsSection } from '../../src/components/Performance/TopMerchantsSection';
import { computeSixMonthComparison } from '../../src/utils/spendingCharts';
import { SixMonthComparisonChart } from '../../src/components/Charts/SixMonthComparisonChart';
import { SavingsGoalsSection } from '../../src/components/Performance/SavingsGoalsSection';
import { FinancialHealthCard } from '../../src/components/Performance/FinancialHealthCard';
import { SubscriptionAuditSection } from '../../src/components/Performance/SubscriptionAuditSection';
import { SpendingPaceSection } from '../../src/components/Performance/SpendingPaceSection';

const DESKTOP_BREAKPOINT = 900;

interface BentoMetricCardProps {
  label: string;
  value: string | number;
  subvalue?: React.ReactNode;
  math?: React.ReactNode;
  isNegative?: boolean;
  onPress?: () => void;
}

const BentoMetricCard = ({
  label,
  value,
  subvalue,
  math,
  isNegative,
  onPress,
}: BentoMetricCardProps) => {
  const { colors, isDark } = useAppTheme();
  const { language } = useLanguage();
  const { formatMoney } = usePrivacy();

  const inner = (
    <>
      <View style={styles.metricRowLeft}>
        <Text style={[styles.metricCardLabel, { color: colors.textPrimary }]}>{label}</Text>
        <View style={styles.metricMath}>{math}</View>
      </View>

      <View style={styles.metricRowRight}>
        <Text
          style={[
            styles.metricCardValue,
            {
              color: isNegative
                ? isDark
                  ? colors.redDark
                  : colors.red
                : colors.textPrimary,
            },
          ]}
        >
          {typeof value === 'number' ? formatMoney(value, language) : value}
        </Text>
        {typeof subvalue === 'string' ? (
          <Text
            style={[
              styles.metricCardSub,
              {
                color: isNegative
                  ? isDark
                    ? colors.redDark
                    : colors.red
                  : colors.brandText,
              },
            ]}
          >
            {subvalue}
          </Text>
        ) : (
          <View style={{ marginTop: 3, alignItems: 'flex-end' }}>{subvalue}</View>
        )}
      </View>
    </>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        style={({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
          styles.metricCard,
          {
            backgroundColor: hovered || pressed ? colors.surface : 'transparent',
            borderBottomColor: colors.cellBorder,
          },
        ]}
      >
        {inner}
      </Pressable>
    );
  }

  return (
    <View
      style={[
        styles.metricCard,
        {
          backgroundColor: 'transparent',
          borderBottomColor: colors.cellBorder,
        },
      ]}
    >
      {inner}
    </View>
  );
};

const MovementItem = ({
  label,
  value,
  iconName,
  onPress,
}: {
  label: string;
  value: number;
  iconName: AppIconName;
  onPress: () => void;
}) => {
  const { colors } = useAppTheme();
  const { language } = useLanguage();
  const { formatMoney } = usePrivacy();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
        styles.movementContainer,
        {
          borderBottomColor: colors.border,
          opacity: pressed ? 0.7 : 1,
          backgroundColor: hovered ? colors.surface : 'transparent',
        },
      ]}
    >
      <View style={styles.movementLeft}>
        <AppIcon name={iconName} size={18} />
        <Text style={[styles.movementLabel, { color: colors.textPrimary }]}>{label}</Text>
      </View>
      <Text style={[styles.movementValue, { color: colors.textPrimary }]}>
        {formatMoney(value, language)}
      </Text>
    </Pressable>
  );
};

function sumByType(txs: Transaction[], type: Transaction['type']): number {
  return txs.reduce((sum, tx) => (tx.type === type ? sum + Number(tx.amount) : sum), 0);
}

function computeRemainingVirtualDaily(
  txs: Transaction[],
  dailyPlanned: number,
  start: Date,
  end: Date,
): { remainingVirtualDaily: number; remainingDailyCount: number } {
  if (dailyPlanned <= 0) return { remainingVirtualDaily: 0, remainingDailyCount: 0 };
  const today = startOfDay(new Date());
  const daysWithRealDaily = new Set(
    txs.filter((tx) => tx.type === 'daily').map((tx) => getDateKey(tx.date)),
  );
  const days = eachDayOfInterval({ start, end });
  let count = 0;
  for (const d of days) {
    if (isAfter(startOfDay(d), today) && !daysWithRealDaily.has(toDateKey(d))) {
      count += 1;
    }
  }
  return { remainingVirtualDaily: count * dailyPlanned, remainingDailyCount: count };
}

export default function PerformanceScreen() {
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const { colors, isDark } = useAppTheme();
  const pinkColor = isDark ? colors.pinkDark : colors.pink;
  const lightGreenColor = isDark ? colors.lightGreenDark : colors.lightGreen;
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const isPt = language === 'pt';
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;

  const [drawerFilter, setDrawerFilter] = useState<DrawerFilterType | null>(null);
  const [modalState, setModalState] = useState<{
    visible: boolean;
    editId?: string;
    initialType: Transaction['type'];
    initialDateKey?: string;
  }>({ visible: false, initialType: 'expense' });

  const start = useMemo(() => startOfMonth(currentDate), [currentDate]);
  const end = useMemo(() => endOfMonth(currentDate), [currentDate]);

  const {
    transactions: allTransactions,
    tags,
    dailyAllowance: dailyPlanned,
  } = useFinanceData();

  const expandedMonth = useMemo(
    () => expandRecurringTransactions(allTransactions, start, end),
    [allTransactions, start, end],
  );

  const perfTxs = useMemo(
    () => filterTransactionsByMetric(expandedMonth, tags, 'calcPerformance'),
    [expandedMonth, tags],
  );
  const savedTxs = useMemo(
    () => filterTransactionsByMetric(expandedMonth, tags, 'calcEconomizado'),
    [expandedMonth, tags],
  );
  const costTxs = useMemo(
    () => filterTransactionsByMetric(expandedMonth, tags, 'calcCustoVida'),
    [expandedMonth, tags],
  );
  const dailyTxs = useMemo(
    () => filterTransactionsByMetric(expandedMonth, tags, 'calcDiarioMedio'),
    [expandedMonth, tags],
  );

  const income = useMemo(() => sumByType(perfTxs, 'income'), [perfTxs]);
  const expense = useMemo(() => sumByType(perfTxs, 'expense'), [perfTxs]);
  const daily = useMemo(() => sumByType(perfTxs, 'daily'), [perfTxs]);
  const savings = useMemo(() => sumByType(perfTxs, 'savings'), [perfTxs]);
  const credit = useMemo(() => sumByType(perfTxs, 'credit'), [perfTxs]);

  const savedIncome = useMemo(() => sumByType(savedTxs, 'income'), [savedTxs]);
  const savedTotal = useMemo(() => sumByType(savedTxs, 'savings'), [savedTxs]);
  const dailyForAvg = useMemo(() => sumByType(dailyTxs, 'daily'), [dailyTxs]);

  const daysInMonth = getDaysInMonth(currentDate);

  const { remainingVirtualDaily, remainingDailyCount } = useMemo(
    () => computeRemainingVirtualDaily(perfTxs, dailyPlanned, start, end),
    [dailyPlanned, perfTxs, start, end],
  );
  const { remainingVirtualDaily: costRemainingVirtualDaily } = useMemo(
    () => computeRemainingVirtualDaily(costTxs, dailyPlanned, start, end),
    [dailyPlanned, costTxs, start, end],
  );

  const performance = income - expense - daily - savings - credit - remainingVirtualDaily;
  const costOfLiving =
    sumByType(costTxs, 'expense') +
    sumByType(costTxs, 'daily') +
    sumByType(costTxs, 'credit') +
    costRemainingVirtualDaily;

  const hasAnyActivity =
    income !== 0 ||
    expense !== 0 ||
    daily !== 0 ||
    savings !== 0 ||
    credit !== 0 ||
    remainingVirtualDaily !== 0;

  const savedPercentNum = savedIncome > 0 ? (savedTotal / savedIncome) * 100 : 0;
  const clampedSavedPercent = Math.min(100, Math.max(0, savedPercentNum));
  const savedPercentFormatted = isPt
    ? `${savedPercentNum.toFixed(2).replace('.', ',')}%`
    : `${savedPercentNum.toFixed(2)}%`;

  const today = new Date();
  const todayKey = toDateKey(today);
  const isCurrentMonth = isSameMonth(currentDate, today);
  const elapsedDays = isCurrentMonth ? Math.max(1, today.getDate()) : daysInMonth;
  const avgDaily = computeDailyAverage(dailyForAvg, currentDate, today);

  const insights = useMemo(
    () =>
      computeMonthlySpendingInsights({
        transactions: allTransactions,
        tags,
        monthDate: currentDate,
        dailyAllowance: dailyPlanned,
        today: parseDateKey(todayKey),
      }),
    [allTransactions, tags, currentDate, dailyPlanned, todayKey],
  );

  const sixMonthComparison = useMemo(
    () =>
      computeSixMonthComparison({
        transactions: allTransactions,
        tags,
        anchorMonth: currentDate,
      }),
    [allTransactions, tags, currentDate],
  );

  const activeMonthKey = useMemo(() => toDateKey(start).slice(0, 7), [start]);

  const perfSubtitle = !hasAnyActivity
    ? t('perf.no_activity')
    : performance < 0
      ? t('perf.shortfall')
      : t('perf.on_target');

  const costSubtitle = !hasAnyActivity
    ? t('perf.no_activity')
    : costOfLiving > income
      ? t('perf.above_income')
      : t('perf.within_income');

  const savedSubtitle =
    savedTotal <= 0
      ? isPt
        ? 'Sem reserva no mês'
        : 'Nothing saved'
      : savedPercentNum >= 20
        ? t('perf.saved_great')
        : savedPercentNum >= 10
          ? t('perf.saved_ok')
          : t('perf.saved_low');

  const futureBalances = useMemo(() => {
    const result: number[] = [performance];
    let balance = performance;
    for (let i = 1; i < 9; i++) {
      balance -= dailyPlanned;
      result.push(balance);
    }
    return result;
  }, [performance, dailyPlanned]);

  const [monthDir, setMonthDir] = useState<-1 | 0 | 1>(0);
  const monthKey = `${currentDate.getFullYear()}-${currentDate.getMonth()}`;

  const changeMonth = useCallback((delta: number) => {
    setMonthDir(delta > 0 ? 1 : -1);
    setCurrentDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + delta, 1));
  }, []);

  const handleSelectChartMonth = useCallback(
    (targetDate: Date) => {
      const targetOrd = targetDate.getFullYear() * 12 + targetDate.getMonth();
      const currentOrd = currentDate.getFullYear() * 12 + currentDate.getMonth();
      if (targetOrd === currentOrd) return;
      setMonthDir(targetOrd > currentOrd ? 1 : -1);
      setCurrentDate(new Date(targetDate.getFullYear(), targetDate.getMonth(), 1));
    },
    [currentDate],
  );

  const openMovement = (filterType: DrawerFilterType) => {
    if (isDesktop) {
      setDrawerFilter(filterType);
      return;
    }
    if (filterType === 'all') {
      router.push(`/transactions?date=${toDateKey(start)}&month=1`);
    } else {
      router.push(`/transactions?type=${filterType}&date=${toDateKey(start)}&month=1`);
    }
  };

  const monthHeaderLabel = useMemo(() => {
    const m = formatMonthShort(currentDate, language).split('/')[0];
    return `${m}/${currentDate.getFullYear()}`;
  }, [currentDate, language]);

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {isDesktop ? (
        <View style={[styles.desktopTopBar, { borderBottomColor: colors.border }]}>
          <Text style={[styles.desktopPageTitle, { color: colors.textPrimary }]}>
            {t('tabs.totals')}
          </Text>

          <View style={styles.monthSelector}>
            <Pressable onPress={() => changeMonth(-1)} hitSlop={10}>
              <ChevronLeft size={18} color={colors.textPrimary} />
            </Pressable>
            <View
              style={[
                styles.monthPill,
                { backgroundColor: colors.surface, overflow: 'hidden' },
              ]}
            >
              <FadeSlideIn
                triggerKey={monthKey}
                offsetX={getDirectionOffset(monthDir)}
                offsetY={0}
                variant="scroll"
                duration={220}
              >
                <Text style={[styles.monthPillText, { color: colors.textPrimary }]}>
                  {monthHeaderLabel}
                </Text>
              </FadeSlideIn>
            </View>
            <Pressable onPress={() => changeMonth(1)} hitSlop={10}>
              <ChevronRight size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          <View style={{ width: 120 }} />
        </View>
      ) : (
        <View
          style={[
            styles.header,
            { backgroundColor: colors.bg, borderBottomColor: colors.border },
          ]}
        >
          <Pressable
            onPress={() => setCurrentDate(new Date())}
            style={styles.todayContainer}
            hitSlop={6}
          >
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

          <Pressable onPress={() => router.push('/horizonte')} style={styles.moreBtn} hitSlop={8}>
            <HorizonteGridButton balances={futureBalances} />
          </Pressable>
        </View>
      )}

      <ScrollView
        style={{ flex: 1, overflow: 'hidden', backgroundColor: isDark ? colors.bg : colors.surface }}
        contentContainerStyle={styles.scrollContent}
      >
        <FadeSlideIn
          triggerKey={monthKey}
          offsetX={getDirectionOffset(monthDir)}
          offsetY={0}
          variant="scroll"
        >
          <View style={[styles.centerCol, isDesktop && { maxWidth: 640 }]}>
            <FinancialHealthCard
              income={income}
              costOfLiving={costOfLiving}
              savedIncome={savedIncome}
              savedTotal={savedTotal}
              todayKey={todayKey}
              isCurrentMonth={isCurrentMonth}
              monthLabel={monthHeaderLabel}
            />

            <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
              {t('perf.calculations_title')}
            </Text>

            {/* 2x2 Grid of Calculation Cards */}
            <View style={styles.calcGrid}>
              <BentoMetricCard
                label={t('perf.performance')}
                value={performance}
                isNegative={performance < 0}
                subvalue={perfSubtitle}
                math={
                  <View style={styles.mathRow}>
                    <AppIcon name="entradas" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
                    <AppIcon name="saidas" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
                    <AppIcon name="diario" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
                    <AppIcon name="economia" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
                    <AppIcon name="cartao" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
                    <AppIcon name="previsao_diario" size={14} color={pinkColor} />
                  </View>
                }
              />

              <BentoMetricCard
                label={t('perf.saved')}
                value={savedPercentFormatted}
                subvalue={savedSubtitle}
                math={
                  <View style={styles.mathRow}>
                    <AppIcon name="economia" size={14} />
                    <View style={[styles.progressTrack, { backgroundColor: colors.surface }]}>
                      <AnimatedProgressBar
                        percent={clampedSavedPercent}
                        color={lightGreenColor}
                        style={styles.progressFill}
                      />
                    </View>
                    <AppIcon name="entradas" size={14} />
                  </View>
                }
              />

              <BentoMetricCard
                label={t('perf.cost_of_living')}
                value={costOfLiving}
                subvalue={costSubtitle}
                math={
                  <View style={styles.mathRow}>
                    <AppIcon name="saidas" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>+</Text>
                    <AppIcon name="diario" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>+</Text>
                    <AppIcon name="cartao" size={14} />
                    <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>+</Text>
                    <AppIcon name="previsao_diario" size={14} color={pinkColor} />
                  </View>
                }
              />

              <BentoMetricCard
                label={t('perf.avg_daily')}
                value={avgDaily}
                onPress={() => router.push('/diario-medio')}
                math={
                  <View style={[styles.elapsedPill, { backgroundColor: colors.surface }]}>
                    <AppIcon name="diario" size={14} />
                    <Text style={[styles.elapsedText, { color: colors.textSecondary }]}>
                      / {elapsedDays}
                    </Text>
                  </View>
                }
                subvalue={
                  <View style={[styles.mathRow, { gap: 5 }]}>
                    <AppIcon name="previsao_diario" size={14} color={pinkColor} />
                    <Text style={[styles.metricCardSub, { color: colors.textSecondary }]}>
                      {formatMoney(dailyPlanned, language)}
                    </Text>
                  </View>
                }
              />
            </View>

            {/* Monthly Spending Insights & Burn-Rate Forecast */}
            <SpendingInsightsSection
              insights={insights}
              onPressDailyTarget={() => router.push('/daily-calculation')}
              onPressTag={(tagId) =>
                router.push(`/transactions?tagId=${tagId}&date=${toDateKey(start)}&month=1`)
              }
              onPressLargestOutflow={(sourceId) => {
                if (isDesktop) {
                  setModalState({
                    visible: true,
                    editId: sourceId,
                    initialType: 'expense',
                  });
                } else {
                  router.push(`/add?id=${sourceId}`);
                }
              }}
            />

            {/* Top Merchants Insights */}
            <TopMerchantsSection
              monthDate={currentDate}
              todayKey={todayKey}
              onEditTransaction={
                isDesktop
                  ? (sourceId) =>
                      setModalState({
                        visible: true,
                        editId: sourceId,
                        initialType: 'expense',
                      })
                  : undefined
              }
            />

            {/* 6-Month Stacked Income vs Spending Comparison Chart */}
            <SixMonthComparisonChart
              data={sixMonthComparison}
              activeMonthKey={activeMonthKey}
              onSelectMonth={handleSelectChartMonth}
            />

            {/* Cumulative Spending Pace & Alerts */}
            <SpendingPaceSection monthDate={currentDate} todayKey={todayKey} />

            {/* Savings Goals & Reserve Buckets */}
            <SavingsGoalsSection />

            {/* Subscription & Recurring Audit Detector */}
            <SubscriptionAuditSection />

            {/* Monthly Movements Card */}
            <Text style={[styles.sectionHeader, { color: colors.textSecondary, marginTop: 22 }]}>
              {t('perf.movements')}
            </Text>
            <View style={[styles.movementsCard, { backgroundColor: colors.cardBg }]}>
              <MovementItem
                label={t('filter.income')}
                value={income}
                iconName="entradas"
                onPress={() => openMovement('income')}
              />
              <MovementItem
                label={t('filter.expense')}
                value={expense}
                iconName="saidas"
                onPress={() => openMovement('expense')}
              />
              <MovementItem
                label={t('filter.daily')}
                value={daily}
                iconName="diario"
                onPress={() => openMovement('daily')}
              />
              <MovementItem
                label={t('filter.savings')}
                value={savings}
                iconName="economia"
                onPress={() => openMovement('savings')}
              />
              <MovementItem
                label={t('type.credit')}
                value={credit}
                iconName="cartao"
                onPress={() => openMovement('credit')}
              />

              <Pressable
                onPress={() => openMovement('all')}
                style={({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                  styles.viewAllButton,
                  { backgroundColor: hovered ? colors.surface : 'transparent' },
                ]}
              >
                <MoreHorizontal size={18} color={colors.textPrimary} />
                <Text style={[styles.viewAllText, { color: colors.textPrimary }]}>
                  {t('perf.view_all')}
                </Text>
              </Pressable>
            </View>

            {/* Monthly Daily Target Card */}
            <Text style={[styles.sectionHeader, { color: colors.textSecondary, marginTop: 22 }]}>
              {isPt ? 'Meta diária projetada' : 'Projected daily target'}
            </Text>
            <Pressable
              onPress={() => router.push('/daily-calculation')}
              style={({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.forecastRowCard,
                {
                  backgroundColor: hovered ? colors.surface : colors.cardBg,
                },
              ]}
            >
              <View style={styles.movementLeft}>
                <AppIcon name="previsao_diario" size={18} color={pinkColor} />
                <Text style={[styles.movementLabel, { color: colors.textPrimary }]}>
                  {isPt
                    ? `Meta diária x ${remainingDailyCount}`
                    : `Daily target x ${remainingDailyCount}`}
                </Text>
              </View>
              <Text style={[styles.movementValue, { color: colors.textPrimary }]}>
                {formatMoney(remainingVirtualDaily, language)}
              </Text>
            </Pressable>
          </View>
        </FadeSlideIn>
      </ScrollView>

      <BalanceMovementsDrawer
        visible={drawerFilter !== null}
        onClose={() => setDrawerFilter(null)}
        date={start}
        mode="month"
        initialFilter={drawerFilter ?? 'all'}
        dailyPredictionValue={dailyPlanned}
        onAddMovement={(addType, dKey) => {
          setDrawerFilter(null);
          setModalState({
            visible: true,
            editId: undefined,
            initialType: addType,
            initialDateKey: dKey,
          });
        }}
        onEditMovement={(sourceId) => {
          setDrawerFilter(null);
          setModalState({
            visible: true,
            editId: sourceId,
            initialType: 'expense',
          });
        }}
      />

      <MovementModal
        visible={modalState.visible}
        onClose={() => setModalState((prev) => ({ ...prev, visible: false }))}
        editId={modalState.editId}
        initialType={modalState.initialType}
        initialDateKey={modalState.initialDateKey}
        onOpenEdit={(newId) => {
          setModalState({
            visible: true,
            editId: newId,
            initialType: 'expense',
          });
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  desktopTopBar: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  desktopPageTitle: { fontSize: 20, fontWeight: '700', minWidth: 120 },
  monthPill: {
    height: 30,
    paddingHorizontal: 14,
    borderRadius: 8,
    justifyContent: 'center',
  },
  monthPillText: { fontSize: 13, fontWeight: '700' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  todayContainer: { width: 34, height: 34, justifyContent: 'center', alignItems: 'center' },
  monthSelector: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  monthText: { fontSize: 18, fontWeight: '700' },
  moreBtn: { padding: 4 },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 100,
    alignItems: 'center',
  },
  centerCol: {
    width: '100%',
  },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 10,
  },
  calcGrid: {
    flexDirection: 'column',
  },
  metricCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 15,
    paddingHorizontal: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  metricRowLeft: {
    flex: 1,
    gap: 7,
  },
  metricRowRight: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  metricCardLabel: {
    fontSize: 16,
    fontWeight: '700',
  },
  metricMath: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  mathRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexWrap: 'wrap',
  },
  mathSymbol: {
    fontSize: 12,
    fontWeight: '700',
  },
  elapsedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  elapsedText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    width: 96,
    height: 9,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  metricCardValue: {
    fontSize: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  metricCardSub: {
    fontSize: 12.5,
    fontWeight: '600',
    marginTop: 2,
    fontVariant: ['tabular-nums'],
  },
  movementsCard: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  movementContainer: {
    minHeight: 50,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  movementLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  movementLabel: {
    fontSize: 15,
    fontWeight: '600',
  },
  movementValue: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  viewAllButton: {
    minHeight: 46,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  viewAllText: {
    fontSize: 14,
    fontWeight: '700',
  },
  forecastRowCard: {
    minHeight: 52,
    paddingHorizontal: 14,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
