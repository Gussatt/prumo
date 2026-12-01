import React, { useState, useMemo, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { useSQL, useConfigValue } from '../../src/db/db';
import type { BudgetCategory, Transaction } from '../../src/db/db';
import { calculateDailyBudget } from '../../src/utils/budgetCalc';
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
import { useFilteredTransactions } from '../../src/hooks/useFilteredTransactions';
import { AppIcon } from '../../src/components/AppIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { AnimatedProgressBar, FadeSlideIn } from '../../src/components/ui/Motion';
import { getDirectionOffset } from '../../src/utils/motionConfig';
import { formatCurrency, formatMonthShort } from '../../src/utils/format';
import { expandRecurringTransactions } from '../../src/utils/recurrence';
import { getDateKey, toDateKey } from '../../src/utils/dateKey';

const DESKTOP_BREAKPOINT = 900;

interface MetricItemProps {
  label: string;
  value: string | number;
  subvalue?: React.ReactNode;
  color?: string;
  math?: React.ReactNode;
  secondaryValue?: string;
  isLast?: boolean;
}

const MetricItem = ({
  label,
  value,
  subvalue,
  color,
  math,
  secondaryValue,
  isLast,
}: MetricItemProps) => {
  const { colors } = useAppTheme();
  const { language } = useLanguage();
  return (
    <View
      style={[
        styles.metricContainer,
        {
          borderBottomColor: colors.border,
          borderBottomWidth: isLast ? 0 : 1,
        },
      ]}
    >
      <View style={styles.metricLeft}>
        <Text style={[styles.metricLabel, { color: colors.textPrimary }]}>{label}</Text>
        <View style={styles.metricMath}>{math}</View>
      </View>
      <View style={styles.metricRight}>
        <View style={styles.metricValueRow}>
          {secondaryValue ? (
            <Text style={[styles.metricSecondary, { color: colors.pink }]}>{secondaryValue}</Text>
          ) : null}
          <Text
            style={[
              styles.metricValue,
              {
                color:
                  typeof value === 'number' && value < 0
                    ? colors.red
                    : color || colors.textPrimary,
              },
            ]}
          >
            {typeof value === 'number' ? formatCurrency(value, language) : value}
          </Text>
        </View>
        {typeof subvalue === 'string' ? (
          <Text style={[styles.metricSubvalue, { color: colors.textSecondary }]}>{subvalue}</Text>
        ) : (
          <View style={styles.metricSubvalue}>{subvalue}</View>
        )}
      </View>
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
  iconName: string;
  onPress: () => void;
}) => {
  const { colors } = useAppTheme();
  const { language } = useLanguage();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed, hovered }: any) => [
        styles.movementContainer,
        {
          borderBottomColor: colors.border,
          opacity: pressed ? 0.7 : 1,
          backgroundColor: hovered ? colors.bg : 'transparent',
        },
      ]}
    >
      <View style={styles.movementLeft}>
        <AppIcon name={iconName as any} size={22} />
        <Text style={[styles.movementLabel, { color: colors.textPrimary }]}>{label}</Text>
      </View>
      <Text style={[styles.movementValue, { color: colors.textPrimary }]}>
        {formatCurrency(value, language)}
      </Text>
    </Pressable>
  );
};

function sumByType(txs: Transaction[], type: Transaction['type']): number {
  return txs.reduce((sum, tx) => (tx.type === type ? sum + Number(tx.amount) : sum), 0);
}

export default function PerformanceScreen() {
  const [currentDate, setCurrentDate] = useState(() => new Date());
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;

  const start = useMemo(() => startOfMonth(currentDate), [currentDate]);
  const end = useMemo(() => endOfMonth(currentDate), [currentDate]);

  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL'
  );
  const budgets = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL'
  );
  const divisorStr = useConfigValue('daily_divisor', '30');
  const dailyDivisor = Math.max(1, Number(divisorStr) || 30);

  const expandedMonth = useMemo(
    () => expandRecurringTransactions(allTransactions, start, end),
    [allTransactions, start, end]
  );

  const perfTxs = useFilteredTransactions(expandedMonth, 'calcPerformance');
  const savedTxs = useFilteredTransactions(expandedMonth, 'calcEconomizado');
  const costTxs = useFilteredTransactions(expandedMonth, 'calcCustoVida');
  const dailyTxs = useFilteredTransactions(expandedMonth, 'calcDiarioMedio');

  const income = useMemo(() => sumByType(perfTxs, 'income'), [perfTxs]);
  const expense = useMemo(() => sumByType(perfTxs, 'expense'), [perfTxs]);
  const daily = useMemo(() => sumByType(perfTxs, 'daily'), [perfTxs]);
  const savings = useMemo(() => sumByType(perfTxs, 'savings'), [perfTxs]);
  const credit = useMemo(() => sumByType(perfTxs, 'credit'), [perfTxs]);

  const savedIncome = useMemo(() => sumByType(savedTxs, 'income'), [savedTxs]);
  const savedTotal = useMemo(() => sumByType(savedTxs, 'savings'), [savedTxs]);
  const dailyForAvg = useMemo(() => sumByType(dailyTxs, 'daily'), [dailyTxs]);

  const daysInMonth = getDaysInMonth(currentDate);
  const { daily: dailyPlanned } = useMemo(
    () => calculateDailyBudget(budgets, dailyDivisor),
    [budgets, dailyDivisor]
  );

  const remainingVirtualDaily = useMemo(() => {
    if (dailyPlanned <= 0) return 0;
    const today = startOfDay(new Date());
    const daysWithRealDaily = new Set(
      expandedMonth.filter((tx) => tx.type === 'daily').map((tx) => getDateKey(tx.date))
    );
    const days = eachDayOfInterval({ start, end });
    let virtualSum = 0;
    for (const d of days) {
      if (isAfter(startOfDay(d), today) && !daysWithRealDaily.has(toDateKey(d))) {
        virtualSum += dailyPlanned;
      }
    }
    return virtualSum;
  }, [dailyPlanned, expandedMonth, start, end]);

  const performance = income - expense - daily - savings - credit - remainingVirtualDaily;
  const costOfLiving =
    sumByType(costTxs, 'expense') +
    sumByType(costTxs, 'daily') +
    sumByType(costTxs, 'credit') +
    remainingVirtualDaily;

  const hasAnyActivity =
    income !== 0 ||
    expense !== 0 ||
    daily !== 0 ||
    savings !== 0 ||
    credit !== 0 ||
    remainingVirtualDaily !== 0;

  const savedPercent = savedIncome > 0 ? Math.round((savedTotal / savedIncome) * 100) : 0;
  const clampedSavedPercent = Math.min(100, Math.max(0, savedPercent));

  const today = new Date();
  const elapsedDays = isSameMonth(currentDate, today) ? Math.max(1, today.getDate()) : daysInMonth;
  const avgDaily = elapsedDays > 0 ? dailyForAvg / elapsedDays : 0;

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

  const savedSubtitle = !hasAnyActivity
    ? t('perf.no_activity')
    : savedPercent >= 20
      ? t('perf.saved_great')
      : savedPercent >= 10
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

  const openMovement = (type: Transaction['type']) => {
    router.push(`/transactions?type=${type}&date=${toDateKey(start)}`);
  };

  const metricsSection = (
    <View
      style={
        isDesktop
          ? [
              styles.bentoCard,
              { backgroundColor: colors.surface, borderColor: colors.border, flex: 1.35 },
            ]
          : styles.metricsList
      }
    >
      <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
        {t('perf.calculations_title')}
      </Text>

      <MetricItem
        label={t('perf.performance')}
        value={performance}
        subvalue={perfSubtitle}
        math={
          <View style={styles.mathRow}>
            <AppIcon name="entradas" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
            <AppIcon name="saidas" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
            <AppIcon name="diario" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
            <AppIcon name="economia" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
            <AppIcon name="cartao" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>-</Text>
            <AppIcon name="previsao_diario" size={16} color={colors.pink} />
          </View>
        }
      />

      <MetricItem
        label={t('perf.saved')}
        value={`${savedPercent}%`}
        subvalue={savedSubtitle}
        color={colors.textPrimary}
        math={
          <View style={styles.mathRow}>
            <AppIcon name="economia" size={16} />
            <View style={[styles.progressTrack, { borderColor: colors.green }]}>
              <AnimatedProgressBar
                percent={clampedSavedPercent}
                color={colors.lightGreen}
                style={styles.progressFill}
              />
            </View>
            <AppIcon name="entradas" size={16} />
          </View>
        }
      />

      <MetricItem
        label={t('perf.cost_of_living')}
        value={costOfLiving}
        subvalue={costSubtitle}
        math={
          <View style={styles.mathRow}>
            <AppIcon name="saidas" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>+</Text>
            <AppIcon name="diario" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>+</Text>
            <AppIcon name="cartao" size={16} />
            <Text style={[styles.mathSymbol, { color: colors.textSecondary }]}>+</Text>
            <AppIcon name="previsao_diario" size={16} color={colors.pink} />
          </View>
        }
      />

      <Pressable onPress={() => router.push('/diario-medio')}>
        <MetricItem
          label={t('perf.avg_daily')}
          value={avgDaily}
          isLast={isDesktop}
          math={
            <View style={[styles.mathRow, { gap: 4 }]}>
              <AppIcon name="diario" size={18} />
              <Text style={[styles.mathMarker, { color: colors.textSecondary }]}>
                / {elapsedDays}
              </Text>
            </View>
          }
          subvalue={
            <View style={[styles.mathRow, { gap: 5 }]}>
              <AppIcon name="previsao_diario" size={16} color={colors.pink} />
              <Text style={{ color: colors.textSecondary, fontSize: 14, fontWeight: '500' }}>
                {formatCurrency(dailyPlanned, language)}
              </Text>
            </View>
          }
        />
      </Pressable>
    </View>
  );

  const movementsSection = (
    <View
      style={
        isDesktop
          ? [
              styles.bentoCard,
              { backgroundColor: colors.surface, borderColor: colors.border, flex: 1 },
            ]
          : styles.movementsSection
      }
    >
      <Text
        style={[
          styles.sectionHeader,
          { color: colors.textSecondary, marginBottom: 6 },
        ]}
      >
        {t('perf.movements')}
      </Text>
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

      <Pressable onPress={() => router.push('/')} style={styles.viewAllButton}>
        <MoreHorizontal size={22} color={colors.textPrimary} />
        <Text style={[styles.viewAllText, { color: colors.textPrimary }]}>
          {t('perf.view_all')}
        </Text>
      </Pressable>
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {isDesktop ? (
        <View style={[styles.desktopTopBar, { borderBottomColor: colors.border }]}>
          <Text style={[styles.desktopPageTitle, { color: colors.textPrimary }]}>
            {t('tabs.totals').toLowerCase()}
          </Text>

          <View style={styles.monthSelector}>
            <Pressable onPress={() => changeMonth(-1)} hitSlop={10}>
              <ChevronLeft size={20} color={colors.textPrimary} />
            </Pressable>
            <View
              style={[
                styles.monthPill,
                { borderColor: colors.border, backgroundColor: colors.surface, overflow: 'hidden' },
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
                  {formatMonthShort(currentDate, language)}
                </Text>
              </FadeSlideIn>
            </View>
            <Pressable onPress={() => changeMonth(1)} hitSlop={10}>
              <ChevronRight size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          <View style={{ width: 90 }} />
        </View>
      ) : (
        <View
          style={[
            styles.header,
            { backgroundColor: colors.bg, borderBottomColor: colors.border },
          ]}
        >
          <Pressable onPress={() => setCurrentDate(new Date())} style={styles.todayContainer}>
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
        style={{ flex: 1, overflow: 'hidden' }}
        contentContainerStyle={
          isDesktop ? styles.bentoContainer : { paddingBottom: 100 }
        }
      >
        <FadeSlideIn
          triggerKey={monthKey}
          offsetX={getDirectionOffset(monthDir)}
          offsetY={0}
          variant="scroll"
        >
          {isDesktop ? (
            <View style={styles.bentoGrid}>
              {metricsSection}
              {movementsSection}
            </View>
          ) : (
            <>
              {metricsSection}
              {movementsSection}
            </>
          )}
        </FadeSlideIn>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  desktopTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  desktopPageTitle: { fontSize: 22, fontWeight: '700', minWidth: 90 },
  monthPill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  monthPillText: { fontSize: 14, fontWeight: '600', minWidth: 64, textAlign: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  todayContainer: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthSelector: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  monthText: {
    fontSize: 21,
    fontWeight: 'bold',
    minWidth: 88,
    textAlign: 'center',
  },
  moreBtn: { padding: 8 },
  bentoContainer: {
    padding: 24,
    paddingBottom: 64,
    maxWidth: 1120,
    width: '100%',
    alignSelf: 'center',
  },
  bentoGrid: {
    flexDirection: 'row',
    gap: 24,
    alignItems: 'flex-start',
  },
  bentoCard: {
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 22,
    paddingVertical: 18,
  },
  metricsList: { paddingHorizontal: 16, paddingTop: 18 },
  sectionHeader: { fontSize: 14, fontWeight: '700', marginBottom: 4, textTransform: 'uppercase', letterSpacing: 0.6 },
  metricContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 18,
  },
  metricLeft: { flex: 1, marginRight: 8 },
  metricLabel: { fontSize: 17, fontWeight: '700', marginBottom: 8 },
  metricMath: { marginTop: 2 },
  mathRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  mathSymbol: { fontSize: 14, fontWeight: '600' },
  mathMarker: { fontSize: 15, fontWeight: '500' },
  metricRight: { alignItems: 'flex-end' },
  metricValueRow: { flexDirection: 'row', alignItems: 'baseline', gap: 4 },
  metricSecondary: { fontSize: 14, fontWeight: '600' },
  metricValue: { fontSize: 20, fontWeight: '700' },
  metricSubvalue: { fontSize: 13, marginTop: 4 },
  progressTrack: {
    width: 92,
    height: 13,
    borderRadius: 7,
    borderWidth: 1.5,
    padding: 2,
    overflow: 'hidden',
  },
  progressFill: { height: '100%', borderRadius: 5 },
  movementsSection: { paddingHorizontal: 16, marginTop: 28 },
  movementContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 6,
    borderRadius: 8,
    borderBottomWidth: 1,
  },
  movementLeft: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  movementLabel: { fontSize: 15, fontWeight: '600' },
  movementValue: { fontSize: 15, fontWeight: '600' },
  viewAllButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 16,
    paddingHorizontal: 6,
  },
  viewAllText: { fontSize: 15, fontWeight: '600' },
});
