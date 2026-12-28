import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  LayoutAnimation,
  useWindowDimensions,
} from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowLeft, ChevronLeft, ChevronRight, ChevronDown } from 'lucide-react-native';
import { AnimatedChevron } from '../src/components/ui/Motion';
import { useSQL } from '../src/db/db';
import type { Transaction } from '../src/db/db';
import { startOfMonth, endOfMonth, getDaysInMonth } from 'date-fns';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { useFilteredTransactions } from '../src/hooks/useFilteredTransactions';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatMonthLong } from '../src/utils/format';
import { expandRecurringTransactions } from '../src/utils/recurrence';
import { computeDailyAverage } from '../src/utils/ledgerEngine';
import { WeekdaySpendingChart } from '../src/components/Charts/WeekdaySpendingChart';

export default function DiarioMedioScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const insets = useSafeAreaInsets();
  const [currentYear, setCurrentYear] = useState(() => new Date().getFullYear());
  const [showExplanation, setShowExplanation] = useState(true);

  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL'
  );
  const filteredTransactions = useFilteredTransactions(allTransactions, 'calcDiarioMedio');

  const { monthData, annualAvg } = useMemo(() => {
    const today = new Date();
    const months = Array.from({ length: 12 }, (_, i) => new Date(currentYear, i, 1));
    let totalYearDaily = 0;
    let totalYearDays = 0;

    const data = months.map((date) => {
      const monthStart = startOfMonth(date);
      const monthEnd = endOfMonth(date);
      const daysInMonth = getDaysInMonth(date);
      const isCurrentMonth =
        date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth();
      const isFutureMonth =
        date.getFullYear() > today.getFullYear() ||
        (date.getFullYear() === today.getFullYear() && date.getMonth() > today.getMonth());
      const elapsedDays = isFutureMonth
        ? 0
        : isCurrentMonth
          ? Math.min(daysInMonth, Math.max(1, today.getDate()))
          : daysInMonth;

      const expanded = expandRecurringTransactions(filteredTransactions, monthStart, monthEnd);
      const dailyExpenses = expanded
        .filter((tx) => tx.type === 'daily')
        .reduce((sum, tx) => sum + Number(tx.amount), 0);

      if (dailyExpenses > 0 && elapsedDays > 0) {
        totalYearDaily += dailyExpenses;
        totalYearDays += elapsedDays;
      }

      return {
        name: formatMonthLong(date, language),
        avg: computeDailyAverage(dailyExpenses, date, today),
        total: dailyExpenses,
        days: elapsedDays || daysInMonth,
      };
    });

    return {
      monthData: data,
      annualAvg: totalYearDays > 0 ? totalYearDaily / totalYearDays : 0,
    };
  }, [currentYear, filteredTransactions, language]);

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/performance'))}
            style={styles.iconBtn}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('onboarding.back')}
          >
            <ArrowLeft size={22} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {t('diario_medio.title')}
          </Text>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          isDesktop && { maxWidth: 640, width: '100%', alignSelf: 'center' },
        ]}
      >
        <View
          style={[
            styles.yearSelector,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Pressable
            onPress={() => setCurrentYear((y) => y - 1)}
            style={styles.iconBtn}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={language === 'pt' ? 'Ano anterior' : 'Previous year'}
          >
            <ChevronLeft size={24} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.yearText, { color: colors.textPrimary }]}>{currentYear}</Text>
          <Pressable
            onPress={() => setCurrentYear((y) => y + 1)}
            style={styles.iconBtn}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={language === 'pt' ? 'Próximo ano' : 'Next year'}
          >
            <ChevronRight size={24} color={colors.textPrimary} />
          </Pressable>
        </View>

        <View
          style={[
            styles.summaryCard,
            { backgroundColor: colors.surface },
          ]}
        >
          <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
            {t('diario_medio.annual_avg')} ({currentYear})
          </Text>
          <Text style={[styles.summaryValue, { color: colors.textPrimary }]}>
            {formatMoney(annualAvg, language)}
          </Text>
        </View>

        <WeekdaySpendingChart
          transactions={filteredTransactions}
          year={currentYear}
        />

        <View
          style={[
            styles.explanationSection,
            { borderBottomColor: colors.border, paddingBottom: showExplanation ? 20 : 14 },
          ]}
        >
          <Pressable
            onPress={() => {
              LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
              setShowExplanation(!showExplanation);
            }}
            accessibilityRole="button"
            accessibilityLabel={t('diario_medio.how_title')}
            accessibilityState={{ expanded: showExplanation }}
            style={[styles.explanationHeader, { marginBottom: showExplanation ? 12 : 0 }]}
          >
            <Text style={[styles.explanationTitle, { color: colors.textSecondary }]}>
              {t('diario_medio.how_title')}
            </Text>
            <AnimatedChevron expanded={showExplanation}>
              <ChevronDown size={20} color={colors.textSecondary} />
            </AnimatedChevron>
          </Pressable>

          {showExplanation && (
            <Text style={[styles.explanationText, { color: colors.textPrimary }]}>
              {t('diario_medio.how_body')}
            </Text>
          )}
        </View>

        <View style={styles.list}>
          {monthData.map((data, idx) => (
            <View
              key={idx}
              style={[styles.listItem, { borderBottomColor: colors.border }]}
            >
              <Text style={[styles.listMonth, { color: colors.textPrimary }]}>{data.name}</Text>
              <View style={styles.listRight}>
                <Text style={[styles.listAvg, { color: colors.textPrimary }]}>
                  {formatMoney(data.avg, language)}
                </Text>
                <Text style={[styles.listDetail, { color: colors.textSecondary }]}>
                  {formatMoney(data.total, language)} / {data.days}
                </Text>
              </View>
            </View>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    maxWidth: 640,
    width: '100%',
    alignSelf: 'center',
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  iconBtn: { padding: 4 },
  title: { fontSize: 22, fontWeight: 'bold' },
  content: { padding: 20, paddingBottom: 60, maxWidth: 760, width: '100%', alignSelf: 'center' },
  yearSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 16,
  },
  yearText: { fontSize: 18, fontWeight: 'bold' },
  summaryCard: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderRadius: 16,
    marginBottom: 20,
  },
  summaryLabel: { fontSize: 14, fontWeight: '600' },
  summaryValue: { fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  explanationSection: { borderBottomWidth: StyleSheet.hairlineWidth, marginBottom: 20 },
  explanationHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  explanationTitle: { fontSize: 15, fontWeight: '600' },
  explanationText: { fontSize: 14, lineHeight: 21 },
  list: { gap: 2 },
  listItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listMonth: { fontSize: 16, fontWeight: '700' },
  listRight: { alignItems: 'flex-end', gap: 2 },
  listAvg: { fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'] },
  listDetail: { fontSize: 13 },
});
