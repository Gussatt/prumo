import React, { useState, useMemo } from 'react';
import { View, Text, StyleSheet, Pressable, FlatList } from 'react-native';
import { ChevronLeft, ChevronRight, Plus, ChevronDown, RotateCw } from 'lucide-react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSQL, type Transaction, type Tag } from '../src/db/db';
import { format, addDays, startOfDay, endOfDay, startOfMonth, endOfMonth } from 'date-fns';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { TypeIcon, type TransactionType } from '../src/components/Ledger/TypeIcon';
import { FilterSheet, type FilterType } from '../src/components/Ledger/FilterSheet';
import { TagTrapezoid } from '../src/components/Ledger/TagTrapezoid';
import { parseDateKey, toDateKey } from '../src/utils/dateKey';
import { formatCurrency } from '../src/utils/format';
import { expandRecurringTransactions, type ExpandedTransaction } from '../src/utils/recurrence';
import { FadeSlideIn } from '../src/components/ui/Motion';
import { getDirectionOffset } from '../src/utils/motionConfig';

export default function TransactionsPage() {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const {
    date: dateParam,
    type: typeParam,
    tagId: tagIdParam,
    month: monthParam,
  } = useLocalSearchParams<{
    date: string;
    type: string;
    tagId?: string;
    month?: string;
  }>();

  const [currentDate, setCurrentDate] = useState(() =>
    dateParam ? parseDateKey(dateParam) : new Date()
  );
  const [filter, setFilter] = useState<FilterType>((typeParam as FilterType) || 'all');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [dayDir, setDayDir] = useState<-1 | 0 | 1>(0);
  const isMonthScope = monthParam === '1' || Boolean(tagIdParam);

  const dateStr = toDateKey(currentDate);

  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
  );
  const tags = useSQL<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL');

  const tagMap = useMemo(() => new Map(tags.map((tag) => [tag.id, tag])), [tags]);

  const dayTransactions = useMemo(
    () =>
      expandRecurringTransactions(
        allTransactions,
        isMonthScope ? startOfMonth(currentDate) : startOfDay(currentDate),
        isMonthScope ? endOfMonth(currentDate) : endOfDay(currentDate)
      ),
    [allTransactions, currentDate, isMonthScope]
  );

  const filteredTransactions = useMemo(() => {
    let base = filter === 'all' ? dayTransactions : dayTransactions.filter((tx) => tx.type === filter);
    if (tagIdParam) {
      base = base.filter((tx) => tx.tagId === tagIdParam);
    }
    return base;
  }, [dayTransactions, filter, tagIdParam]);

  const typeLabel = (type: string) => {
    const map: Record<string, string> = {
      all: t('filter.all'),
      income: t('filter.income'),
      expense: t('filter.expense'),
      daily: t('filter.daily'),
      savings: t('filter.savings'),
      credit: t('filter.credit'),
    };
    return map[type] || type;
  };

  const changeDay = (offset: number) => {
    setDayDir(offset > 0 ? 1 : -1);
    setCurrentDate((prev) => addDays(prev, offset));
  };

  const renderItem = ({ item: tx }: { item: ExpandedTransaction }) => {
    const tag = tx.tagId ? tagMap.get(tx.tagId) : undefined;
    return (
      <Pressable
        onPress={() => router.push(`/add?id=${tx.sourceId}`)}
        style={({ pressed }) => [
          styles.txRow,
          { borderBottomColor: colors.border, opacity: pressed ? 0.7 : 1 },
        ]}
      >
        <View style={styles.txLeft}>
          <TypeIcon type={tx.type as TransactionType} size={20} />
          <View style={styles.txInfo}>
            <Text style={[styles.txTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              {tx.description || typeLabel(tx.type)}
            </Text>
            <View style={styles.metaRow}>
              <Text style={[styles.txDate, { color: colors.textSecondary }]}>
                {format(new Date(tx.date), 'dd/MM')}
              </Text>
              {tx.isRecurring && (
                <View style={styles.recurringBadge}>
                  <RotateCw size={11} color={colors.textSecondary} />
                  <Text style={[styles.txDate, { color: colors.textSecondary }]}>
                    {t('tx.recurring_badge')}
                  </Text>
                </View>
              )}
              {tag && (
                <View style={styles.tagBadge}>
                  <TagTrapezoid color={tag.color || '#E0E0E0'} size={11} />
                  <Text style={[styles.txDate, { color: colors.textSecondary }]} numberOfLines={1}>
                    {tag.name}
                  </Text>
                </View>
              )}
            </View>
          </View>
        </View>
        <View style={styles.txRight}>
          <Text
            style={[
              styles.txAmount,
              { color: tx.type === 'income' ? colors.green : colors.textPrimary },
            ]}
          >
            {formatCurrency(Number(tx.amount), language)}
          </Text>
          <Text style={[styles.txDesc, { color: colors.textSecondary }]}>
            {typeLabel(tx.type)}
          </Text>
        </View>
      </Pressable>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          style={styles.backBtn}
          hitSlop={10}
        >
          <ChevronLeft size={24} color={colors.textSecondary} />
        </Pressable>

        <View style={styles.dayNav}>
          <Pressable onPress={() => changeDay(-1)} hitSlop={10}>
            <ChevronLeft size={20} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.dayText, { color: colors.textPrimary }]}>
            {format(currentDate, 'dd/MM')}
          </Text>
          <Pressable onPress={() => changeDay(1)} hitSlop={10}>
            <ChevronRight size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        <Pressable
          onPress={() =>
            router.push(`/add?type=${filter === 'all' ? 'expense' : filter}&date=${dateStr}`)
          }
          style={styles.addBtn}
          hitSlop={10}
        >
          <Plus size={24} color={colors.textSecondary} />
        </Pressable>
      </View>

      <View style={styles.filterRow}>
        <Pressable
          onPress={() => setIsFilterOpen(true)}
          style={[styles.filterChip, { borderColor: colors.border }]}
        >
          <View style={styles.filterChipLeft}>
            {filter === 'all' ? (
              <View style={styles.dotsRow}>
                <View style={[styles.dot, { backgroundColor: colors.green }]} />
                <View style={[styles.dot, { backgroundColor: colors.red }]} />
                <View style={[styles.dot, { backgroundColor: colors.pink }]} />
              </View>
            ) : (
              <TypeIcon type={filter as TransactionType} size={18} />
            )}
            <Text style={[styles.filterText, { color: colors.textPrimary }]}>
              {typeLabel(filter)}
            </Text>
          </View>
          <ChevronDown size={20} color={colors.textSecondary} />
        </Pressable>
      </View>

      <FadeSlideIn
        style={{ flex: 1, overflow: 'hidden' }}
        triggerKey={dateStr}
        offsetX={getDirectionOffset(dayDir)}
        offsetY={0}
        variant="scroll"
      >
        <FlatList
          data={filteredTransactions}
          renderItem={renderItem}
          keyExtractor={(item) => item.id}
          style={styles.list}
          ListEmptyComponent={
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              {t('tx.empty')}
            </Text>
          }
        />
      </FadeSlideIn>

      <FilterSheet
        isOpen={isFilterOpen}
        selected={filter}
        onClose={() => setIsFilterOpen(false)}
        onSelect={(next) => {
          setFilter(next);
          setIsFilterOpen(false);
        }}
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
    borderBottomWidth: StyleSheet.hairlineWidth,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  backBtn: { padding: 4 },
  dayNav: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  dayText: {
    fontSize: 20,
    fontWeight: '700',
  },
  addBtn: { padding: 4 },
  filterRow: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 999,
    width: '100%',
  },
  filterChipLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  dotsRow: {
    flexDirection: 'row',
    gap: 2,
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
  },
  filterText: {
    fontSize: 15,
    fontWeight: '600',
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
  list: {
    flex: 1,
    paddingHorizontal: 16,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  emptyText: {
    textAlign: 'center',
    marginTop: 64,
    fontSize: 16,
  },
  txRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 15,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  txLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    flex: 1,
    marginRight: 12,
  },
  txInfo: {
    flexDirection: 'column',
    gap: 4,
    flex: 1,
  },
  txTitle: {
    fontSize: 16,
    fontWeight: '500',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexWrap: 'wrap',
  },
  recurringBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  tagBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  txDate: {
    fontSize: 12,
  },
  txRight: {
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 2,
  },
  txAmount: {
    fontSize: 16,
    fontWeight: 'bold',
  },
  txDesc: {
    fontSize: 12,
  },
});
