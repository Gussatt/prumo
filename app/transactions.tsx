import React, { useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  RotateCw,
  X,
} from 'lucide-react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import {
  addDays,
  addMonths,
  endOfDay,
  endOfMonth,
  format,
  startOfDay,
  startOfMonth,
} from 'date-fns';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSQL, type Transaction, type Tag } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { useAuth } from '../src/context/AuthContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { cleanTransactionDescription } from '../src/utils/transactionDescription';
import { TypeIcon, type TransactionType } from '../src/components/Ledger/TypeIcon';
import { FilterSheet, type FilterType } from '../src/components/Ledger/FilterSheet';
import { TagTrapezoid } from '../src/components/Ledger/TagTrapezoid';
import { BatchSelectionBanner } from '../src/components/Transactions/BatchSelectionBanner';
import {
  BatchActionBar,
  type BatchModalKind,
} from '../src/components/Transactions/BatchActionBar';
import { BatchActionModals } from '../src/components/Transactions/BatchActionModals';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { showToast } from '../src/components/ui/ToastHost';
import { FadeSlideIn } from '../src/components/ui/Motion';
import { getDirectionOffset } from '../src/utils/motionConfig';
import { parseDateKey, toDateKey, toLocalNoonDate } from '../src/utils/dateKey';
import { getDateLocale } from '../src/utils/format';
import { interpolate } from '../src/utils/interpolate';
import { expandRecurringTransactions, type ExpandedTransaction } from '../src/utils/recurrence';
import {
  extractRealSourceIds,
  planBatchAssignTag,
  planBatchChangeType,
  planBatchShiftDate,
  summarizeBatchSelection,
  type BatchPlanResult,
  type BatchTxType,
} from '../src/utils/batchTransactions';
import {
  applyBatchTransactionUpdates,
  restoreTransactions,
  softDeleteActiveTransactions,
} from '../src/hooks/useTransaction';

export default function TransactionsPage() {
  const { colors, isDark } = useAppTheme();
  const { user, syncNow } = useAuth();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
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
    dateParam ? parseDateKey(dateParam) : toLocalNoonDate(new Date())
  );
  const [filter, setFilter] = useState<FilterType>((typeParam as FilterType) || 'all');
  const [isFilterOpen, setIsFilterOpen] = useState(false);
  const [dayDir, setDayDir] = useState<-1 | 0 | 1>(0);

  const [isSelectMode, setIsSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [activeBatchModal, setActiveBatchModal] = useState<BatchModalKind | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const busyRef = useRef(false);

  const isMonthScope = monthParam === '1' || Boolean(tagIdParam);
  const dateStr = toDateKey(currentDate);
  const headerDateLabel = useMemo(() => {
    if (!isMonthScope) return format(currentDate, 'dd/MM');
    const raw = format(currentDate, 'MMM/yyyy', { locale: getDateLocale(language) }).replace('.', '');
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }, [currentDate, isMonthScope, language]);

  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
  );
  const tags = useSQL<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY name ASC');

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

  const selectableSourceIds = useMemo(
    () => extractRealSourceIds(filteredTransactions),
    [filteredTransactions]
  );
  const selectableIdSet = useMemo(() => new Set(selectableSourceIds), [selectableSourceIds]);

  const summary = useMemo(
    () => summarizeBatchSelection(allTransactions, selectedIds),
    [allTransactions, selectedIds]
  );
  const selectedIdSet = useMemo(() => new Set(summary.selectedIds), [summary.selectedIds]);

  const allVisibleSelected =
    selectableSourceIds.length > 0 &&
    selectableSourceIds.every((sourceId) => selectedIdSet.has(sourceId));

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

  const exitSelectMode = () => {
    setIsSelectMode(false);
    setSelectedIds([]);
    setActiveBatchModal(null);
  };

  const enterSelectMode = (initialSourceId?: string) => {
    setIsSelectMode(true);
    setActiveBatchModal(null);
    if (initialSourceId && selectableIdSet.has(initialSourceId)) {
      setSelectedIds((prev) =>
        prev.includes(initialSourceId) ? prev : [...prev, initialSourceId]
      );
    }
  };

  const toggleSelection = (sourceId: string) => {
    if (!selectableIdSet.has(sourceId)) return;
    setSelectedIds((prev) =>
      prev.includes(sourceId)
        ? prev.filter((item) => item !== sourceId)
        : [...prev, sourceId]
    );
  };

  const handleSelectAllOrClear = () => {
    if (allVisibleSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(selectableSourceIds);
    }
  };

  const changePeriod = (offset: number) => {
    setDayDir(offset > 0 ? 1 : -1);
    setCurrentDate((prev) =>
      isMonthScope ? toLocalNoonDate(addMonths(startOfMonth(prev), offset)) : addDays(prev, offset)
    );
    if (isSelectMode || selectedIds.length > 0) {
      exitSelectMode();
    }
  };

  const executeUpdatePlan = async (plan: BatchPlanResult, toastKey: string) => {
    if (busyRef.current) return;
    if (plan.updates.length === 0) {
      setActiveBatchModal(null);
      return;
    }
    busyRef.current = true;
    setIsApplying(true);
    const updatedCount = plan.updates.length;
    const snapshot = plan.beforeSnapshot;

    try {
      await applyBatchTransactionUpdates(plan.updates);
      if (user) {
        void syncNow();
      }
      exitSelectMode();
      showToast({
        message: interpolate(t(toastKey), { count: String(updatedCount) }),
        actionLabel: t('toast.undo'),
        durationMs: 5000,
        onAction: () => {
          void applyBatchTransactionUpdates(snapshot)
            .then(() => {
              if (user) {
                void syncNow();
              }
            })
            .catch((err) => {
              console.error('Failed to undo batch update:', err);
              appAlert(t('common.error'), t('tx.save_error'));
            });
        },
      });
    } catch (error) {
      console.error('Batch update failed:', error);
      appAlert(t('common.error'), t('tx.save_error'));
    } finally {
      busyRef.current = false;
      setIsApplying(false);
    }
  };

  const handleApplyTag = (tagId: string | null) => {
    const plan = planBatchAssignTag(allTransactions, summary.selectedIds, tagId);
    void executeUpdatePlan(plan, 'batch_tx.toast_tagged');
  };

  const handleApplyType = (nextType: BatchTxType) => {
    const plan = planBatchChangeType(allTransactions, summary.selectedIds, nextType);
    void executeUpdatePlan(plan, 'batch_tx.toast_typed');
  };

  const handleApplyDateShift = (deltaDays: number) => {
    const plan = planBatchShiftDate(allTransactions, summary.selectedIds, deltaDays);
    void executeUpdatePlan(plan, 'batch_tx.toast_shifted');
  };

  const runBatchDelete = async () => {
    if (busyRef.current || summary.selectedIds.length === 0) return;
    busyRef.current = true;
    setIsApplying(true);
    const targetIds = [...summary.selectedIds];

    try {
      const deletedIds = await softDeleteActiveTransactions(targetIds);
      exitSelectMode();
      if (deletedIds.length === 0) return;
      if (user) {
        void syncNow();
      }
      showToast({
        message: interpolate(t('batch_tx.toast_deleted'), { count: String(deletedIds.length) }),
        actionLabel: t('toast.undo'),
        durationMs: 5000,
        onAction: () => {
          void restoreTransactions(deletedIds)
            .then(() => {
              if (user) {
                void syncNow();
              }
            })
            .catch((err) => {
              console.error('Failed to undo batch delete:', err);
              appAlert(t('common.error'), t('tx.save_error'));
            });
        },
      });
    } catch (error) {
      console.error('Batch delete failed:', error);
      appAlert(t('common.error'), t('tx.delete_error'));
    } finally {
      busyRef.current = false;
      setIsApplying(false);
    }
  };

  const handleRequestBatchDelete = () => {
    if (summary.count === 0 || busyRef.current) return;
    const confirmMessage =
      summary.count === 1
        ? t('batch_tx.delete_confirm_one')
        : interpolate(t('batch_tx.delete_confirm_many'), { count: String(summary.count) });

    appAlert(t('batch_tx.delete_confirm_title'), confirmMessage, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('batch_tx.action_delete'),
        style: 'destructive',
        onPress: () => {
          void runBatchDelete();
        },
      },
    ]);
  };

  const renderItem = ({ item: tx }: { item: ExpandedTransaction }) => {
    const tag = tx.tagId ? tagMap.get(tx.tagId) : undefined;
    const isSelectable = selectableIdSet.has(tx.sourceId);
    const isSelected = isSelectMode && selectedIdSet.has(tx.sourceId);

    return (
      <Pressable
        disabled={isSelectMode && !isSelectable}
        onPress={() => {
          if (isSelectMode) {
            toggleSelection(tx.sourceId);
          } else {
            router.push(`/add?id=${tx.sourceId}`);
          }
        }}
        onLongPress={() => {
          if (!isSelectMode && isSelectable) {
            enterSelectMode(tx.sourceId);
          }
        }}
        accessibilityRole={isSelectMode ? 'checkbox' : 'button'}
        accessibilityState={
          isSelectMode ? { checked: isSelected, disabled: !isSelectable } : undefined
        }
        style={({ pressed }) => [
          styles.txRow,
          {
            backgroundColor: isSelected ? colors.brandSoft : colors.cardBg,
            borderBottomColor: colors.border,
            opacity: pressed ? 0.78 : 1,
          },
        ]}
      >
        <View style={styles.txLeft}>
          {isSelectMode && (
            <View
              style={[
                styles.checkbox,
                {
                  backgroundColor: isSelected ? colors.brand : colors.cardBg,
                  borderColor: isSelected ? colors.brand : colors.border,
                  opacity: isSelectable ? 1 : 0.4,
                },
              ]}
            >
              {isSelected && <Check size={14} color={colors.brandOn} strokeWidth={3} />}
            </View>
          )}
          <TypeIcon type={tx.type as TransactionType} size={20} />
          <View style={styles.txInfo}>
            <Text style={[styles.txTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              {cleanTransactionDescription(tx.description) || typeLabel(tx.type)}
            </Text>
            <View style={styles.metaRow}>
              <Text style={[styles.txDate, styles.tabularNums, { color: colors.textSecondary }]}>
                {format(toLocalNoonDate(tx.date), 'dd/MM')}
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
                  <TagTrapezoid color={tag.color || colors.textSecondary} size={11} />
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
              styles.tabularNums,
              { color: tx.type === 'income' ? (isDark ? colors.greenDark : colors.green) : colors.textPrimary },
            ]}
          >
            {formatMoney(Number(tx.amount), language)}
          </Text>
          <Text style={[styles.txDesc, { color: colors.textSecondary }]}>
            {typeLabel(tx.type)}
          </Text>
        </View>
      </Pressable>
    );
  };

  const actionsDisabled = summary.count === 0 || isApplying;

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          style={styles.backBtn}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('onboarding.back')}
        >
          <ChevronLeft size={24} color={colors.textSecondary} />
        </Pressable>

        <View style={[styles.dayNav, isMonthScope && styles.monthNav]}>
          <Pressable
            onPress={() => changePeriod(-1)}
            hitSlop={10}
            style={styles.navArrowBtn}
            accessibilityRole="button"
            accessibilityLabel={
              isMonthScope ? t('calendar.prev_month') : t('forms_mod_prev_day')
            }
          >
            <ChevronLeft size={20} color={colors.textPrimary} />
          </Pressable>
          <Text
            numberOfLines={1}
            style={[
              styles.dayText,
              isMonthScope && styles.monthText,
              styles.tabularNums,
              { color: colors.textPrimary },
            ]}
          >
            {headerDateLabel}
          </Text>
          <Pressable
            onPress={() => changePeriod(1)}
            hitSlop={10}
            style={styles.navArrowBtn}
            accessibilityRole="button"
            accessibilityLabel={
              isMonthScope ? t('calendar.next_month') : t('forms_mod_next_day')
            }
          >
            <ChevronRight size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        <View style={styles.headerActions}>
          <Pressable
            onPress={() => {
              if (isSelectMode) {
                exitSelectMode();
              } else {
                enterSelectMode();
              }
            }}
            style={({ pressed }) => [
              styles.selectToggleBtn,
              {
                backgroundColor: isSelectMode ? colors.brandSoft : 'transparent',
                opacity: pressed ? 0.75 : 1,
                ...(isSelectMode
                  ? { borderWidth: StyleSheet.hairlineWidth, borderColor: colors.brand }
                  : undefined),
              },
            ]}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityState={{ selected: isSelectMode }}
            accessibilityLabel={
              isSelectMode ? t('batch_tx.cancel_select') : t('batch_tx.enter_select')
            }
          >
            {isSelectMode ? (
              <X size={18} color={colors.brandText} />
            ) : (
              <CheckSquare size={18} color={colors.textSecondary} />
            )}
          </Pressable>

          <Pressable
            onPress={() =>
              router.push(`/add?type=${filter === 'all' ? 'expense' : filter}&date=${dateStr}`)
            }
            style={styles.addBtn}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('tx.new')}
          >
            <Plus size={24} color={colors.textSecondary} />
          </Pressable>
        </View>
      </View>

      <View style={styles.filterRow}>
        <Pressable
          onPress={() => setIsFilterOpen(true)}
          accessibilityRole="button"
          accessibilityLabel={`${t('filter.title')}: ${typeLabel(filter)}`}
          style={[styles.filterChip, { backgroundColor: colors.surface }]}
        >
          <View style={styles.filterChipLeft}>
            {filter === 'all' ? (
              <View style={styles.dotsRow}>
                <View style={[styles.dot, { backgroundColor: isDark ? colors.greenDark : colors.green }]} />
                <View style={[styles.dot, { backgroundColor: isDark ? colors.redDark : colors.red }]} />
                <View style={[styles.dot, { backgroundColor: isDark ? colors.pinkDark : colors.pink }]} />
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

      {isSelectMode && (
        <BatchSelectionBanner
          summary={summary}
          selectableCount={selectableSourceIds.length}
          allVisibleSelected={allVisibleSelected}
          onSelectAllOrClear={handleSelectAllOrClear}
          onClearSelection={() => setSelectedIds([])}
        />
      )}

      <FadeSlideIn
        style={{ flex: 1, overflow: 'hidden' }}
        triggerKey={dateStr}
        offsetX={getDirectionOffset(dayDir)}
        offsetY={0}
        variant="scroll"
      >
        <FlatList
          data={filteredTransactions}
          extraData={`${isSelectMode}:${summary.selectedIds.join(',')}:${isDark}`}
          renderItem={renderItem}
          keyExtractor={(item) => item.id}
          style={styles.list}
          contentContainerStyle={{
            paddingBottom: isSelectMode
              ? 112 + insets.bottom
              : Math.max(24, insets.bottom + 16),
          }}
          ListEmptyComponent={
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              {t('tx.empty')}
            </Text>
          }
        />
      </FadeSlideIn>

      {isSelectMode && (
        <BatchActionBar
          disabled={actionsDisabled}
          bottomInset={insets.bottom}
          onOpenModal={setActiveBatchModal}
          onRequestDelete={handleRequestBatchDelete}
        />
      )}

      <FilterSheet
        isOpen={isFilterOpen}
        selected={filter}
        onClose={() => setIsFilterOpen(false)}
        onSelect={(next) => {
          setFilter(next);
          setIsFilterOpen(false);
          if (isSelectMode || selectedIds.length > 0) {
            exitSelectMode();
          }
        }}
      />

      <BatchActionModals
        activeModal={activeBatchModal}
        tags={tags}
        actionsDisabled={actionsDisabled}
        typeLabel={typeLabel}
        onClose={() => setActiveBatchModal(null)}
        onApplyTag={handleApplyTag}
        onApplyType={handleApplyType}
        onApplyDateShift={handleApplyDateShift}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  tabularNums: {
    fontVariant: ['tabular-nums'],
  },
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
    gap: 12,
    flexShrink: 1,
  },
  monthNav: {
    gap: 8,
  },
  navArrowBtn: {
    minWidth: 32,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayText: {
    fontSize: 20,
    fontWeight: '700',
  },
  monthText: {
    fontSize: 18,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  selectToggleBtn: {
    width: 34,
    height: 34,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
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
    borderRadius: 8,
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
    paddingVertical: 14,
    paddingHorizontal: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  txLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    minWidth: 0,
    marginRight: 12,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  txInfo: {
    flexDirection: 'column',
    gap: 4,
    flex: 1,
    minWidth: 0,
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
    flexShrink: 0,
  },
  txAmount: {
    fontSize: 16,
    fontWeight: '700',
  },
  txDesc: {
    fontSize: 12,
  },
});
