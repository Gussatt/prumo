import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { Platform, View, Text, StyleSheet, Pressable, useWindowDimensions } from 'react-native';
import { useSQL, useConfigValue } from '../src/db/db';
import type { BudgetCategory, CreditCard, Transaction } from '../src/db/db';
import {
  DEFAULT_WHAT_IF_SCENARIO,
  isScenarioActive,
  simulateHorizonteScenario,
  type WhatIfScenario,
} from '../src/utils/whatIfSimulator';
import { WhatIfSimulatorPanel } from '../src/components/Horizonte/WhatIfSimulatorPanel';
import { ForecastRiskBar } from '../src/components/Horizonte/ForecastRiskBar';
import { HorizonteGrid } from '../src/components/Ledger/HorizonteGrid';
import { BalanceMovementsDrawer } from '../src/components/Ledger/BalanceMovementsDrawer';
import { UpcomingBillsStrip } from '../src/components/Ledger/UpcomingBillsStrip';
import { MovementModal } from '../src/components/Forms/MovementModal';
import { calculateDailyBudget } from '../src/utils/budgetCalc';
import { calculateOpeningBalance } from '../src/utils/recurrence';
import { aggregateUpcomingBills } from '../src/utils/upcomingBills';
import { analyzeForecastCashflowRisks } from '../src/utils/forecastAlerts';
import { useRouter } from 'expo-router';
import { ArrowLeft, ChevronLeft, Plus } from 'lucide-react-native';
import { useFilteredTransactions } from '../src/hooks/useFilteredTransactions';
import { startOfMonth } from 'date-fns';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDailyStatus } from '../src/hooks/useDailyStatus';
import { parseDateKey, toDateKey } from '../src/utils/dateKey';

const HORIZON_OPTIONS = [4, 6, 12] as const;

export default function HorizonteScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const isPt = language === 'pt';
  const insets = useSafeAreaInsets();
  const { checkedDates, toggleDate } = useDailyStatus();
  const [mobileMonthsCount, setMobileMonthsCount] = useState<4 | 6 | 12>(4);
  const [whatIfScenario, setWhatIfScenario] = useState<WhatIfScenario>(DEFAULT_WHAT_IF_SCENARIO);
  const [drawerDate, setDrawerDate] = useState<Date | null>(null);
  const [scrollToDateKey, setScrollToDateKey] = useState<string | null>(null);
  const [scrollRequestId, setScrollRequestId] = useState(0);
  const [highlightedDateKey, setHighlightedDateKey] = useState<string | null>(null);
  const [modalState, setModalState] = useState<{
    visible: boolean;
    editId?: string;
    initialType: Transaction['type'];
    initialDateKey?: string;
  }>({ visible: false, initialType: 'expense' });
  const modalHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scrollResetTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
      if (scrollResetTimerRef.current) clearTimeout(scrollResetTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    };
  }, []);

  const effectiveMonths = isDesktop ? 12 : mobileMonthsCount;

  const now = useMemo(() => new Date(), []);
  const monthStart = useMemo(() => startOfMonth(now), [now]);

  const categories = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL',
  );
  const creditCards = useSQL<CreditCard>(
    'SELECT * FROM credit_cards WHERE deleted_at IS NULL',
  );
  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL',
  );
  const filteredTransactions = useFilteredTransactions(allTransactions, 'calcSaldos');

  const divisorStr = useConfigValue('daily_divisor', '30');
  const dailyDivisor = Math.max(1, Number(divisorStr) || 30);

  const balanceAtStartOfMonth = useMemo(
    () => calculateOpeningBalance(filteredTransactions, monthStart),
    [filteredTransactions, monthStart],
  );

  const { daily: dailyPlanned } = useMemo(
    () => calculateDailyBudget(categories, dailyDivisor),
    [categories, dailyDivisor],
  );

  const scenarioActive = useMemo(
    () => isScenarioActive(whatIfScenario),
    [whatIfScenario],
  );

  const simulation = useMemo(
    () =>
      simulateHorizonteScenario({
        startDate: now,
        initialBalance: balanceAtStartOfMonth,
        dailyAllowance: dailyPlanned,
        transactions: filteredTransactions,
        creditCards,
        monthsToProject: effectiveMonths,
        language,
        todayOverride: now,
        scenario: whatIfScenario,
      }),
    [
      now,
      balanceAtStartOfMonth,
      dailyPlanned,
      filteredTransactions,
      creditCards,
      effectiveMonths,
      language,
      whatIfScenario,
    ],
  );

  const handleResetWhatIf = useCallback(() => {
    setWhatIfScenario(DEFAULT_WHAT_IF_SCENARIO);
  }, []);

  const upcomingBillsSummary = useMemo(
    () =>
      aggregateUpcomingBills({
        transactions: filteredTransactions,
        creditCards,
        today: now,
      }),
    [filteredTransactions, creditCards, now],
  );

  const forecastRiskAnalysis = useMemo(
    () =>
      analyzeForecastCashflowRisks({
        transactions: filteredTransactions,
        creditCards,
        dailyAllowance: dailyPlanned,
        today: now,
      }),
    [filteredTransactions, creditCards, dailyPlanned, now],
  );

  const handleJumpToDate = useCallback(
    (dateKey: string) => {
      if (!dateKey) return;
      const parsed = parseDateKey(dateKey);

      if (!isDesktop && !Number.isNaN(parsed.getTime())) {
        const monthsAhead =
          (parsed.getFullYear() - monthStart.getFullYear()) * 12 +
          (parsed.getMonth() - monthStart.getMonth());
        const requiredMonths = monthsAhead + 1;
        if (requiredMonths > mobileMonthsCount) {
          const expanded = HORIZON_OPTIONS.find((opt) => opt >= requiredMonths) ?? 12;
          setMobileMonthsCount(expanded);
        }
      }

      setScrollToDateKey(dateKey);
      setScrollRequestId((id) => id + 1);
      setHighlightedDateKey(dateKey);

      if (scrollResetTimerRef.current) clearTimeout(scrollResetTimerRef.current);
      scrollResetTimerRef.current = setTimeout(() => {
        setScrollToDateKey(null);
      }, 450);

      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = setTimeout(() => {
        setHighlightedDateKey(null);
      }, 2600);

      if (isDesktop && !Number.isNaN(parsed.getTime())) {
        setDrawerDate(parsed);
      }
    },
    [isDesktop, mobileMonthsCount, monthStart],
  );

  const handlePressUpcomingTransaction = useCallback(
    (sourceId: string) => {
      if (isDesktop) {
        setModalState({
          visible: true,
          editId: sourceId,
          initialType: 'expense',
        });
      } else {
        router.push(`/add?id=${encodeURIComponent(sourceId)}`);
      }
    },
    [isDesktop, router],
  );

  const handlePressUpcomingCard = useCallback(
    (cardId: string) => {
      router.push(`/credit-cards?cardId=${encodeURIComponent(cardId)}`);
    },
    [router],
  );

  const handleBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Pressable onPress={handleBack} style={styles.iconBtn} hitSlop={10}>
            {isDesktop ? (
              <ArrowLeft size={20} color={colors.textPrimary} />
            ) : (
              <ChevronLeft size={28} color={colors.textPrimary} />
            )}
          </Pressable>
          <Text
            style={[styles.title, { color: colors.textPrimary }]}
            numberOfLines={1}
          >
            {isDesktop
              ? isPt
                ? 'Projeção de saldos'
                : 'Balance forecast'
              : t('horizonte.title')}
          </Text>
          {scenarioActive && (
            <View
              style={[
                styles.simulatedBadge,
                { backgroundColor: colors.brandSoft },
              ]}
            >
              <Text
                style={[styles.simulatedBadgeText, { color: colors.brandText }]}
                numberOfLines={1}
              >
                {t('whatif.simulated_end')}
              </Text>
            </View>
          )}
        </View>
        {!isDesktop && (
          <Pressable onPress={() => router.push('/add')} style={styles.iconBtn} hitSlop={10}>
            <Plus size={26} color={colors.textPrimary} />
          </Pressable>
        )}
      </View>

      {!isDesktop && (
        <View
          style={[
            styles.rangeBar,
            { backgroundColor: colors.surface, borderBottomColor: colors.border },
          ]}
        >
          {HORIZON_OPTIONS.map((m) => {
            const active = mobileMonthsCount === m;
            return (
              <Pressable
                key={m}
                onPress={() => setMobileMonthsCount(m)}
                hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[
                  styles.rangePill,
                  active && { backgroundColor: colors.primary },
                ]}
              >
                <Text
                  style={[
                    styles.rangeText,
                    { color: active ? colors.bg : colors.textSecondary },
                  ]}
                >
                  {t(`horizonte.months_${m}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <WhatIfSimulatorPanel
        scenario={whatIfScenario}
        onChange={setWhatIfScenario}
        onReset={handleResetWhatIf}
        result={simulation}
        isActive={scenarioActive}
        isDesktop={isDesktop}
      />

      <UpcomingBillsStrip
        summary={upcomingBillsSummary}
        onPressTransaction={handlePressUpcomingTransaction}
        onPressCard={handlePressUpcomingCard}
        isDesktop={isDesktop}
      />

      <ForecastRiskBar
        analysis={forecastRiskAnalysis}
        onJumpToDate={handleJumpToDate}
        isSimulated={scenarioActive}
        isDesktop={isDesktop}
      />

      <HorizonteGrid
        projections={simulation.simulatedProjections}
        checkedDates={checkedDates}
        onToggleDay={toggleDate}
        scrollToDateKey={scrollToDateKey}
        scrollRequestId={scrollRequestId}
        highlightedDateKey={highlightedDateKey}
        onSelectDate={(d) => {
          if (isDesktop) {
            setDrawerDate(d);
          } else {
            router.push(`/transactions?date=${toDateKey(d)}`);
          }
        }}
      />

      <BalanceMovementsDrawer
        visible={Boolean(drawerDate)}
        onClose={() => setDrawerDate(null)}
        date={drawerDate ?? now}
        dailyPredictionValue={dailyPlanned}
        onAddMovement={(addType, dKey) => {
          setDrawerDate(null);
          const openModal = () => {
            setModalState({
              visible: true,
              editId: undefined,
              initialType: addType,
              initialDateKey: dKey,
            });
          };
          if (Platform.OS === 'ios') {
            if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
            modalHandoffTimerRef.current = setTimeout(openModal, 80);
          } else {
            openModal();
          }
        }}
        onEditMovement={(sourceId) => {
          setDrawerDate(null);
          const openModal = () => {
            setModalState({
              visible: true,
              editId: sourceId,
              initialType: 'expense',
            });
          };
          if (Platform.OS === 'ios') {
            if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
            modalHandoffTimerRef.current = setTimeout(openModal, 80);
          } else {
            openModal();
          }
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
  header: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconBtn: {
    padding: 4,
    flexShrink: 0,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    flexShrink: 1,
  },
  simulatedBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    flexShrink: 1,
  },
  simulatedBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  rangeBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rangePill: {
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderRadius: 8,
  },
  rangeText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
