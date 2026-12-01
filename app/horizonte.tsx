import React, { useMemo, useState } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { useSQL, useConfigValue } from '../src/db/db';
import type { BudgetCategory, Transaction } from '../src/db/db';
import { calculateProjection } from '../src/utils/projection';
import { HorizonteGrid } from '../src/components/Ledger/HorizonteGrid';
import { calculateDailyBudget } from '../src/utils/budgetCalc';
import { calculateOpeningBalance } from '../src/utils/recurrence';
import { useRouter } from 'expo-router';
import { ChevronLeft, Plus } from 'lucide-react-native';
import { useFilteredTransactions } from '../src/hooks/useFilteredTransactions';
import { startOfMonth } from 'date-fns';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useDailyStatus } from '../src/hooks/useDailyStatus';

const HORIZON_OPTIONS = [4, 6, 12] as const;

export default function HorizonteScreen() {
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const insets = useSafeAreaInsets();
  const { checkedDates, toggleDate } = useDailyStatus();
  const [monthsCount, setMonthsCount] = useState<4 | 6 | 12>(4);

  const now = useMemo(() => new Date(), []);
  const monthStart = useMemo(() => startOfMonth(now), [now]);

  const categories = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL'
  );
  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL'
  );
  const filteredTransactions = useFilteredTransactions(allTransactions, 'calcSaldos');

  const divisorStr = useConfigValue('daily_divisor', '30');
  const dailyDivisor = Math.max(1, Number(divisorStr) || 30);

  const balanceAtStartOfMonth = useMemo(
    () => calculateOpeningBalance(filteredTransactions, monthStart),
    [filteredTransactions, monthStart]
  );

  const { daily: dailyPlanned } = useMemo(
    () => calculateDailyBudget(categories, dailyDivisor),
    [categories, dailyDivisor]
  );

  const projections = useMemo(
    () =>
      calculateProjection(
        now,
        balanceAtStartOfMonth,
        dailyPlanned,
        filteredTransactions,
        monthsCount,
        language
      ),
    [now, balanceAtStartOfMonth, dailyPlanned, filteredTransactions, monthsCount, language]
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Pressable onPress={() => router.back()} style={styles.iconBtn} hitSlop={10}>
            <ChevronLeft size={28} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {t('horizonte.title')}
          </Text>
        </View>
        <Pressable onPress={() => router.push('/add')} style={styles.iconBtn} hitSlop={10}>
          <Plus size={28} color={colors.textPrimary} />
        </Pressable>
      </View>

      <View
        style={[
          styles.rangeBar,
          { backgroundColor: colors.surface, borderBottomColor: colors.border },
        ]}
      >
        {HORIZON_OPTIONS.map((m) => {
          const active = monthsCount === m;
          return (
            <Pressable
              key={m}
              onPress={() => setMonthsCount(m)}
              style={[
                styles.rangePill,
                active && { backgroundColor: colors.primary },
              ]}
            >
              <Text
                style={[
                  styles.rangeText,
                  { color: active ? (isDark ? '#000' : '#fff') : colors.textSecondary },
                ]}
              >
                {t(`horizonte.months_${m}`)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <HorizonteGrid
        projections={projections}
        checkedDates={checkedDates}
        onToggleDay={toggleDate}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderBottomWidth: 1,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  iconBtn: { padding: 4 },
  title: {
    fontSize: 22,
    fontWeight: 'bold',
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
    fontWeight: '600',
  },
});
