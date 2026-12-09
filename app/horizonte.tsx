import React, { useMemo, useState, useRef, useEffect, useCallback } from 'react';
import { Platform, View, Text, StyleSheet, Pressable, useWindowDimensions } from 'react-native';
import { useSQL, useConfigValue } from '../src/db/db';
import type { BudgetCategory, CreditCard, Transaction } from '../src/db/db';
import { calculateProjection } from '../src/utils/projection';
import { HorizonteGrid } from '../src/components/Ledger/HorizonteGrid';
import { BalanceMovementsDrawer } from '../src/components/Ledger/BalanceMovementsDrawer';
import { UpcomingBillsStrip } from '../src/components/Ledger/UpcomingBillsStrip';
import { MovementModal } from '../src/components/Forms/MovementModal';
import { calculateDailyBudget } from '../src/utils/budgetCalc';
import { calculateOpeningBalance } from '../src/utils/recurrence';
import { aggregateUpcomingBills } from '../src/utils/upcomingBills';
import { useRouter } from 'expo-router';
import { ArrowLeft, ChevronLeft, Plus } from 'lucide-react-native';
import { useFilteredTransactions } from '../src/hooks/useFilteredTransactions';
import { startOfMonth } from 'date-fns';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDailyStatus } from '../src/hooks/useDailyStatus';
import { toDateKey } from '../src/utils/dateKey';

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
  const [drawerDate, setDrawerDate] = useState<Date | null>(null);
  const [modalState, setModalState] = useState<{
    visible: boolean;
    editId?: string;
    initialType: Transaction['type'];
    initialDateKey?: string;
  }>({ visible: false, initialType: 'expense' });
  const modalHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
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

  const projections = useMemo(
    () =>
      calculateProjection(
        now,
        balanceAtStartOfMonth,
        dailyPlanned,
        filteredTransactions,
        effectiveMonths,
        language,
        undefined,
        creditCards,
      ),
    [
      now,
      balanceAtStartOfMonth,
      dailyPlanned,
      filteredTransactions,
      effectiveMonths,
      language,
      creditCards,
    ],
  );

  const upcomingBillsSummary = useMemo(
    () =>
      aggregateUpcomingBills({
        transactions: filteredTransactions,
        creditCards,
        today: now,
      }),
    [filteredTransactions, creditCards, now],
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
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {isDesktop
              ? isPt
                ? 'Projeção de saldos'
                : 'Balance forecast'
              : t('horizonte.title')}
          </Text>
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

      <UpcomingBillsStrip
        summary={upcomingBillsSummary}
        onPressTransaction={handlePressUpcomingTransaction}
        onPressCard={handlePressUpcomingCard}
        isDesktop={isDesktop}
      />

      <HorizonteGrid
        projections={projections}
        checkedDates={checkedDates}
        onToggleDay={toggleDate}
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
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconBtn: { padding: 4 },
  title: {
    fontSize: 20,
    fontWeight: '700',
  },
  rangeBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: 1,
  },
  rangePill: {
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 16,
  },
  rangeText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
