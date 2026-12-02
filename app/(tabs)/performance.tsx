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
import { BalanceMovementsDrawer, type DrawerFilterType } from '../../src/components/Ledger/BalanceMovementsDrawer';
import { MovementModal } from '../../src/components/Forms/MovementModal';
import { AnimatedProgressBar, FadeSlideIn } from '../../src/components/ui/Motion';
import { getDirectionOffset } from '../../src/utils/motionConfig';
import { formatCurrency, formatMonthShort } from '../../src/utils/format';
import { expandRecurringTransactions } from '../../src/utils/recurrence';
import { getDateKey, toDateKey } from '../../src/utils/dateKey';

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
  const { colors } = useAppTheme();
  const { language } = useLanguage();

  const inner = (
    <>
      <View style={styles.metricCardTop}>
        <Text style={[styles.metricCardLabel, { color: colors.textPrimary }]}>{label}</Text>
        <View style={styles.metricMath}>{math}</View>
      </View>

      <View style={styles.metricCardBottom}>
        <Text
          style={[
            styles.metricCardValue,
            { color: isNegative ? colors.red : colors.textPrimary },
          ]}
        >
          {typeof value === 'number' ? formatCurrency(value, language) : value}
        </Text>
        {typeof subvalue === 'string' ? (
          <Text style={[styles.metricCardSub, { color: colors.textSecondary }]}>{subvalue}</Text>
        ) : (
          <View style={{ marginTop: 4 }}>{subvalue}</View>
        )}
      </View>
    </>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        style={({ hovered, pressed }: any) => [
          styles.metricCard,
          {
            backgroundColor: hovered || pressed ? colors.surface : colors.cardBg,
            borderColor: colors.border,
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
          backgroundColor: colors.cardBg,
          borderColor: colors.border,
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
          backgroundColor: hovered ? colors.surface : 'transparent',
        },
      ]}
    >
      <View style={styles.movementLeft}>
        <AppIcon name={iconName as any} size={18} />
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

  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL',
  );
  const budgets = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL',
  );
  const divisorStr = useConfigValue('daily_divisor', '30');
  const dailyDivisor = Math.max(1, Number(divisorStr) || 30);

  const expandedMonth = useMemo(
    () => expandRecurringTransactions(allTransactions, start, end),
    [allTransactions, start, end],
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
    [budgets, dailyDivisor],
  );

  const { remainingVirtualDaily, remainingDailyCount } = useMemo(() => {
    if (dailyPlanned <= 0) return { remainingVirtualDaily: 0, remainingDailyCount: 0 };
    const today = startOfDay(new Date());
    const daysWithRealDaily = new Set(
      expandedMonth.filter((tx) => tx.type === 'daily').map((tx) => getDateKey(tx.date)),
    );
    const days = eachDayOfInterval({ start, end });
    let count = 0;
    for (const d of days) {
      if (isAfter(startOfDay(d), today) && !daysWithRealDaily.has(toDateKey(d))) {
        count += 1;
      }
    }
    return { remainingVirtualDaily: count * dailyPlanned, remainingDailyCount: count };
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

  const savedPercentNum = savedIncome > 0 ? (savedTotal / savedIncome) * 100 : 0;
  const clampedSavedPercent = Math.min(100, Math.max(0, savedPercentNum));
  const savedPercentFormatted = isPt
    ? `${savedPercentNum.toFixed(2).replace('.', ',')}%`
    : `${savedPercentNum.toFixed(2)}%`;

  const today = new Date();
  const elapsedDays = isSameMonth(currentDate, today) ? Math.max(1, today.getDate()) : daysInMonth;
  const avgDaily = elapsedDays > 0 ? dailyForAvg / elapsedDays : 0;

  const perfSubtitle = !hasAnyActivity
    ? isPt
      ? 'sem movimentações'
      : t('perf.no_activity')
    : performance < 0
      ? isPt
        ? 'faltou dinheiro'
        : t('perf.shortfall')
      : isPt
        ? 'sobrou dinheiro'
        : t('perf.on_target');

  const costSubtitle = !hasAnyActivity
    ? isPt
      ? 'sem movimentações'
      : t('perf.no_activity')
    : costOfLiving > income
      ? isPt
        ? 'acima da renda'
        : t('perf.above_income')
      : isPt
        ? 'dentro da renda'
        : t('perf.within_income');

  const savedSubtitle =
    savedTotal <= 0
      ? isPt
        ? 'nada guardado'
        : 'nothing saved'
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
            {t('tabs.totals').toLowerCase()}
          </Text>

          <View style={styles.monthSelector}>
            <Pressable onPress={() => changeMonth(-1)} hitSlop={10}>
              <ChevronLeft size={18} color={colors.textPrimary} />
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
        contentContainerStyle={styles.scrollContent}
      >
        <FadeSlideIn
          triggerKey={monthKey}
          offsetX={getDirectionOffset(monthDir)}
          offsetY={0}
          variant="scroll"
        >
          <View style={[styles.centerCol, isDesktop && { maxWidth: 640 }]}>
            <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
              {isPt ? 'cálculos do mês' : t('perf.calculations_title').toLowerCase()}
            </Text>

            {/* 2x2 Grid of Calculation Cards */}
            <View style={styles.calcGrid}>
              <BentoMetricCard
                label={isPt ? 'performance' : t('perf.performance').toLowerCase()}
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
                    <AppIcon name="previsao_diario" size={14} color={colors.pink} />
                  </View>
                }
              />

              <BentoMetricCard
                label={isPt ? 'economizado' : t('perf.saved').toLowerCase()}
                value={savedPercentFormatted}
                subvalue={savedSubtitle}
                math={
                  <View style={styles.mathRow}>
                    <AppIcon name="economia" size={14} />
                    <View style={[styles.progressTrack, { borderColor: colors.lightGreen }]}>
                      <AnimatedProgressBar
                        percent={clampedSavedPercent}
                        color={colors.lightGreen}
                        style={styles.progressFill}
                      />
                    </View>
                    <AppIcon name="entradas" size={14} />
                  </View>
                }
              />

              <BentoMetricCard
                label={isPt ? 'custo de vida' : t('perf.cost_of_living').toLowerCase()}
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
                    <AppIcon name="previsao_diario" size={14} color={colors.pink} />
                  </View>
                }
              />

              <BentoMetricCard
                label={isPt ? 'diário médio' : t('perf.avg_daily').toLowerCase()}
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
                    <AppIcon name="previsao_diario" size={14} color={colors.pink} />
                    <Text style={[styles.metricCardSub, { color: colors.textSecondary }]}>
                      {formatCurrency(dailyPlanned, language)}
                    </Text>
                  </View>
                }
              />
            </View>

            {/* Monthly Movements Card */}
            <Text style={[styles.sectionHeader, { color: colors.textSecondary, marginTop: 22 }]}>
              {isPt ? 'movimentações do mês' : t('perf.movements').toLowerCase()}
            </Text>
            <View
              style={[
                styles.movementsCard,
                { backgroundColor: colors.cardBg, borderColor: colors.border },
              ]}
            >
              <MovementItem
                label={isPt ? 'entradas' : t('filter.income').toLowerCase()}
                value={income}
                iconName="entradas"
                onPress={() => openMovement('income')}
              />
              <MovementItem
                label={isPt ? 'saídas' : t('filter.expense').toLowerCase()}
                value={expense}
                iconName="saidas"
                onPress={() => openMovement('expense')}
              />
              <MovementItem
                label={isPt ? 'diários' : t('filter.daily').toLowerCase()}
                value={daily}
                iconName="diario"
                onPress={() => openMovement('daily')}
              />
              <MovementItem
                label={isPt ? 'economias' : t('filter.savings').toLowerCase()}
                value={savings}
                iconName="economia"
                onPress={() => openMovement('savings')}
              />
              <MovementItem
                label={isPt ? 'gastos com cartão' : t('type.credit').toLowerCase()}
                value={credit}
                iconName="cartao"
                onPress={() => openMovement('credit')}
              />

              <Pressable
                onPress={() => openMovement('all')}
                style={({ hovered }: any) => [
                  styles.viewAllButton,
                  { backgroundColor: hovered ? colors.surface : 'transparent' },
                ]}
              >
                <MoreHorizontal size={18} color={colors.textPrimary} />
                <Text style={[styles.viewAllText, { color: colors.textPrimary }]}>
                  {isPt ? 'ver todas' : t('perf.view_all').toLowerCase()}
                </Text>
              </Pressable>
            </View>

            {/* Monthly Daily Forecast Card (`previsão de diários do mês`) */}
            <Text style={[styles.sectionHeader, { color: colors.textSecondary, marginTop: 22 }]}>
              {isPt ? 'previsão de diários do mês' : 'monthly daily forecast'}
            </Text>
            <Pressable
              onPress={() => router.push('/daily-calculation')}
              style={({ hovered }: any) => [
                styles.forecastRowCard,
                {
                  backgroundColor: hovered ? colors.surface : colors.cardBg,
                  borderColor: colors.border,
                },
              ]}
            >
              <View style={styles.movementLeft}>
                <AppIcon name="previsao_diario" size={18} color={colors.pink} />
                <Text style={[styles.movementLabel, { color: colors.textPrimary }]}>
                  {isPt
                    ? `previsão de diário x ${remainingDailyCount}`
                    : `daily forecast x ${remainingDailyCount}`}
                </Text>
              </View>
              <Text style={[styles.movementValue, { color: colors.textPrimary }]}>
                {formatCurrency(remainingVirtualDaily, language)}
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
    borderBottomWidth: 1,
  },
  desktopPageTitle: { fontSize: 20, fontWeight: '700', minWidth: 120 },
  monthPill: {
    height: 30,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: 'center',
  },
  monthPillText: { fontSize: 13, fontWeight: '700' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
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
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
  },
  metricCard: {
    flexBasis: '47%',
    flexGrow: 1,
    minWidth: 260,
    minHeight: 164,
    borderWidth: 1,
    borderRadius: 14,
    padding: 18,
    justifyContent: 'space-between',
  },
  metricCardTop: {
    gap: 10,
  },
  metricCardLabel: {
    fontSize: 15,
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
    fontSize: 13,
    fontWeight: '700',
  },
  elapsedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  elapsedText: {
    fontSize: 12,
    fontWeight: '700',
  },
  progressTrack: {
    width: 84,
    height: 10,
    borderRadius: 5,
    borderWidth: 1,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
  },
  metricCardBottom: {
    marginTop: 18,
  },
  metricCardValue: {
    fontSize: 22,
    fontWeight: '700',
  },
  metricCardSub: {
    fontSize: 13,
    fontWeight: '500',
    marginTop: 2,
  },
  movementsCard: {
    borderWidth: 1,
    borderRadius: 14,
    overflow: 'hidden',
  },
  movementContainer: {
    minHeight: 50,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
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
  },
  viewAllButton: {
    minHeight: 46,
    paddingHorizontal: 16,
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
    paddingHorizontal: 16,
    borderWidth: 1,
    borderRadius: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
});
