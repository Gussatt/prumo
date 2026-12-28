import React, { useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import {
  Calendar,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Info,
  Layers,
  Minus,
  Plus,
  RotateCw,
  Square,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { format, addDays, startOfDay, endOfDay, startOfMonth, endOfMonth } from 'date-fns';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSQL, type Transaction, type Tag } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { useAuth } from '../src/context/AuthContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { TypeIcon, type TransactionType } from '../src/components/Ledger/TypeIcon';
import { FilterSheet, type FilterType } from '../src/components/Ledger/FilterSheet';
import { TagTrapezoid } from '../src/components/Ledger/TagTrapezoid';
import { ResponsiveModal } from '../src/components/ui/ResponsiveModal';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { showToast } from '../src/components/ui/ToastHost';
import { FadeSlideIn } from '../src/components/ui/Motion';
import { getDirectionOffset } from '../src/utils/motionConfig';
import { parseDateKey, toDateKey, toLocalNoonDate } from '../src/utils/dateKey';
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

const BATCH_TYPES: BatchTxType[] = ['income', 'expense', 'daily', 'savings', 'credit'];
const SHIFT_PRESETS = [-30, -7, -1, 1, 7, 30] as const;

export default function TransactionsPage() {
  const { colors, isDark } = useAppTheme();
  const { user, syncNow } = useAuth();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const dangerColor = isDark ? colors.redDark : colors.red;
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
  const [activeBatchModal, setActiveBatchModal] = useState<'tag' | 'type' | 'date' | null>(null);
  const [shiftDaysInput, setShiftDaysInput] = useState('1');
  const [isApplying, setIsApplying] = useState(false);
  const busyRef = useRef(false);

  const isMonthScope = monthParam === '1' || Boolean(tagIdParam);
  const dateStr = toDateKey(currentDate);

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

  const parsedShiftDelta = useMemo(() => {
    const trimmed = shiftDaysInput.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) return null;
    const num = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(num) || num === 0 || num < -365 || num > 365) return null;
    return num;
  }, [shiftDaysInput]);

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

  const changeDay = (offset: number) => {
    setDayDir(offset > 0 ? 1 : -1);
    setCurrentDate((prev) => addDays(prev, offset));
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

  const handleApplyDateShift = () => {
    if (parsedShiftDelta === null) return;
    const plan = planBatchShiftDate(allTransactions, summary.selectedIds, parsedShiftDelta);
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

  const selectionCountLabel =
    summary.count === 0
      ? t('batch_tx.select_prompt')
      : summary.count === 1
        ? t('batch_tx.selected_one')
        : interpolate(t('batch_tx.selected_many'), { count: String(summary.count) });

  const inlineHintText =
    summary.hasRecurring && summary.hasPartialInstallments
      ? t('batch_tx.hint_both')
      : summary.hasRecurring
        ? t('batch_tx.hint_recurring')
        : summary.hasPartialInstallments
          ? t('batch_tx.hint_partial_installments')
          : null;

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
              {tx.description || typeLabel(tx.type)}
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

        <View style={styles.dayNav}>
          <Pressable
            onPress={() => changeDay(-1)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={language === 'pt' ? 'Dia anterior' : 'Previous day'}
          >
            <ChevronLeft size={20} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.dayText, styles.tabularNums, { color: colors.textPrimary }]}>
            {format(currentDate, 'dd/MM')}
          </Text>
          <Pressable
            onPress={() => changeDay(1)}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={language === 'pt' ? 'Próximo dia' : 'Next day'}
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
                borderColor: isSelectMode ? colors.brand : colors.border,
                opacity: pressed ? 0.75 : 1,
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
          style={[styles.filterChip, { borderColor: colors.border, backgroundColor: colors.cardBg }]}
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
        <View style={styles.selectionBannerWrap}>
          <View
            style={[
              styles.selectionBanner,
              { backgroundColor: colors.cardBg, borderColor: colors.border },
            ]}
          >
            <View style={styles.selectionBannerTop}>
              <View style={styles.selectionSummaryTextWrap}>
                <Text
                  style={[
                    styles.selectionCountText,
                    styles.tabularNums,
                    { color: colors.textPrimary },
                  ]}
                  numberOfLines={1}
                >
                  {selectionCountLabel}
                  {summary.count > 0 ? ` · ${formatMoney(summary.totalAmount, language)}` : ''}
                </Text>
              </View>
              <View style={styles.selectionQuickBtns}>
                {selectableSourceIds.length > 0 && (
                  <Pressable
                    onPress={handleSelectAllOrClear}
                    hitSlop={6}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.selectionChipBtn,
                      {
                        backgroundColor: allVisibleSelected ? colors.surface : colors.brandSoft,
                        borderColor: allVisibleSelected ? colors.border : colors.brand,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.selectionChipText,
                        { color: allVisibleSelected ? colors.textPrimary : colors.brandText },
                      ]}
                    >
                      {allVisibleSelected
                        ? t('batch_tx.clear_selection')
                        : t('batch_tx.select_all')}
                    </Text>
                  </Pressable>
                )}
                {!allVisibleSelected && summary.count > 0 && (
                  <Pressable
                    onPress={() => setSelectedIds([])}
                    hitSlop={6}
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.selectionChipBtn,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Text style={[styles.selectionChipText, { color: colors.textSecondary }]}>
                      {t('batch_tx.clear_selection')}
                    </Text>
                  </Pressable>
                )}
              </View>
            </View>

            {inlineHintText && (
              <View
                style={[
                  styles.inlineHintRow,
                  { backgroundColor: colors.brandSoft, borderColor: colors.border },
                ]}
              >
                <Info size={14} color={colors.brandText} />
                <Text style={[styles.inlineHintText, { color: colors.brandText }]}>
                  {inlineHintText}
                </Text>
              </View>
            )}
          </View>
        </View>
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
        <View
          pointerEvents="box-none"
          style={[
            styles.floatingBarWrap,
            { paddingBottom: Math.max(insets.bottom, 14) },
          ]}
        >
          <View
            style={[
              styles.floatingBar,
              {
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
              },
              Platform.OS === 'web' ? styles.floatingBarWeb : styles.floatingBarNative,
            ]}
          >
            <Pressable
              disabled={actionsDisabled}
              onPress={() => setActiveBatchModal('tag')}
              style={({ pressed }) => [
                styles.floatingActionBtn,
                { opacity: actionsDisabled ? 0.42 : pressed ? 0.72 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityState={{ disabled: actionsDisabled }}
              accessibilityLabel={t('batch_tx.action_tag')}
            >
              <TagIcon size={18} color={colors.textPrimary} />
              <Text style={[styles.floatingActionLabel, { color: colors.textPrimary }]}>
                {t('batch_tx.action_tag')}
              </Text>
            </Pressable>

            <View style={[styles.floatingDivider, { backgroundColor: colors.border }]} />

            <Pressable
              disabled={actionsDisabled}
              onPress={() => setActiveBatchModal('type')}
              style={({ pressed }) => [
                styles.floatingActionBtn,
                { opacity: actionsDisabled ? 0.42 : pressed ? 0.72 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityState={{ disabled: actionsDisabled }}
              accessibilityLabel={t('batch_tx.action_type')}
            >
              <Layers size={18} color={colors.textPrimary} />
              <Text style={[styles.floatingActionLabel, { color: colors.textPrimary }]}>
                {t('batch_tx.action_type')}
              </Text>
            </Pressable>

            <View style={[styles.floatingDivider, { backgroundColor: colors.border }]} />

            <Pressable
              disabled={actionsDisabled}
              onPress={() => {
                setShiftDaysInput('1');
                setActiveBatchModal('date');
              }}
              style={({ pressed }) => [
                styles.floatingActionBtn,
                { opacity: actionsDisabled ? 0.42 : pressed ? 0.72 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityState={{ disabled: actionsDisabled }}
              accessibilityLabel={t('batch_tx.action_date')}
            >
              <Calendar size={18} color={colors.textPrimary} />
              <Text style={[styles.floatingActionLabel, { color: colors.textPrimary }]}>
                {t('batch_tx.action_date')}
              </Text>
            </Pressable>

            <View style={[styles.floatingDivider, { backgroundColor: colors.border }]} />

            <Pressable
              disabled={actionsDisabled}
              onPress={handleRequestBatchDelete}
              style={({ pressed }) => [
                styles.floatingActionBtn,
                { opacity: actionsDisabled ? 0.42 : pressed ? 0.72 : 1 },
              ]}
              accessibilityRole="button"
              accessibilityState={{ disabled: actionsDisabled }}
              accessibilityLabel={t('batch_tx.action_delete')}
            >
              <Trash2 size={18} color={dangerColor} />
              <Text style={[styles.floatingActionLabel, { color: dangerColor }]}>
                {t('batch_tx.action_delete')}
              </Text>
            </Pressable>
          </View>
        </View>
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

      {/* BATCH TAG MODAL */}
      <ResponsiveModal
        visible={activeBatchModal === 'tag'}
        onClose={() => setActiveBatchModal(null)}
        maxWidth={440}
        maxHeight="70%"
      >
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('batch_tx.modal_tag_title')}
          </Text>
          <Pressable
            onPress={() => setActiveBatchModal(null)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>
        <ScrollView style={styles.modalScroll}>
          <Pressable
            onPress={() => handleApplyTag(null)}
            accessibilityRole="button"
            style={({
              pressed,
              hovered,
            }: PressableStateCallbackType & { hovered?: boolean }) => [
              styles.modalOption,
              {
                borderBottomColor: colors.border,
                borderBottomWidth: StyleSheet.hairlineWidth,
                backgroundColor: hovered || pressed ? colors.surface : 'transparent',
              },
            ]}
          >
            <Square size={18} color={colors.textSecondary} />
            <Text style={[styles.modalOptionText, { color: colors.textSecondary }]}>
              {t('form.no_tag')}
            </Text>
          </Pressable>
          {tags.map((tag, idx) => (
            <Pressable
              key={tag.id}
              onPress={() => handleApplyTag(tag.id)}
              accessibilityRole="button"
              style={({
                pressed,
                hovered,
              }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.modalOption,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth: idx < tags.length - 1 ? StyleSheet.hairlineWidth : 0,
                  backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <TagTrapezoid color={tag.color || colors.textSecondary} size={16} />
              <Text style={[styles.modalOptionText, { color: colors.textPrimary }]}>
                {tag.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </ResponsiveModal>

      {/* BATCH TYPE MODAL */}
      <ResponsiveModal
        visible={activeBatchModal === 'type'}
        onClose={() => setActiveBatchModal(null)}
        maxWidth={420}
      >
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('batch_tx.modal_type_title')}
          </Text>
          <Pressable
            onPress={() => setActiveBatchModal(null)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>
        <View style={styles.modalListBody}>
          {BATCH_TYPES.map((opt, idx) => (
            <Pressable
              key={opt}
              onPress={() => handleApplyType(opt)}
              accessibilityRole="button"
              style={({
                pressed,
                hovered,
              }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.modalOption,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth:
                    idx < BATCH_TYPES.length - 1 ? StyleSheet.hairlineWidth : 0,
                  backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <TypeIcon type={opt} size={20} />
              <Text style={[styles.modalOptionText, { color: colors.textPrimary }]}>
                {typeLabel(opt)}
              </Text>
            </Pressable>
          ))}
        </View>
      </ResponsiveModal>

      {/* BATCH DATE SHIFT MODAL */}
      <ResponsiveModal
        visible={activeBatchModal === 'date'}
        onClose={() => setActiveBatchModal(null)}
        maxWidth={420}
      >
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('batch_tx.modal_date_title')}
          </Text>
          <Pressable
            onPress={() => setActiveBatchModal(null)}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>
        <View style={styles.dateShiftBody}>
          <Text style={[styles.dateShiftSubtitle, { color: colors.textSecondary }]}>
            {t('batch_tx.date_shift_subtitle')}
          </Text>

          <View style={styles.presetRow}>
            {SHIFT_PRESETS.map((preset) => {
              const isSelectedPreset = parsedShiftDelta === preset;
              const label = preset > 0 ? `+${preset}d` : `${preset}d`;
              return (
                <Pressable
                  key={preset}
                  onPress={() => setShiftDaysInput(String(preset))}
                  hitSlop={4}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelectedPreset }}
                  style={({ pressed }) => [
                    styles.presetChip,
                    {
                      backgroundColor: isSelectedPreset ? colors.brand : colors.cardBg,
                      borderColor: isSelectedPreset ? colors.brand : colors.border,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.presetChipText,
                      styles.tabularNums,
                      { color: isSelectedPreset ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.dateShiftLabel, { color: colors.textSecondary }]}>
            {t('batch_tx.date_shift_days_label')}
          </Text>
          <View style={styles.stepperRow}>
            <Pressable
              onPress={() => {
                const current = parsedShiftDelta ?? 0;
                const next = Math.max(-365, current === 1 ? -1 : current - 1);
                setShiftDaysInput(String(next));
              }}
              style={[
                styles.stepperBtn,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t('batch_tx.date_shift_dec')}
            >
              <Minus size={18} color={colors.textPrimary} />
            </Pressable>

            <TextInput
              value={shiftDaysInput}
              onChangeText={setShiftDaysInput}
              keyboardType="numbers-and-punctuation"
              returnKeyType="done"
              onSubmitEditing={() => {
                if (parsedShiftDelta !== null && !actionsDisabled) {
                  handleApplyDateShift();
                }
              }}
              accessibilityLabel={t('batch_tx.date_shift_days_label')}
              placeholder="1"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.shiftInput,
                styles.tabularNums,
                {
                  color: colors.textPrimary,
                  backgroundColor: colors.cardBg,
                  borderColor:
                    shiftDaysInput.trim() !== '' && parsedShiftDelta === null
                      ? dangerColor
                      : colors.border,
                },
              ]}
            />

            <Pressable
              onPress={() => {
                const current = parsedShiftDelta ?? 0;
                const next = Math.min(365, current === -1 ? 1 : current + 1);
                setShiftDaysInput(String(next));
              }}
              style={[
                styles.stepperBtn,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t('batch_tx.date_shift_inc')}
            >
              <Plus size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          {shiftDaysInput.trim() !== '' && parsedShiftDelta === null && (
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.validationText, { color: dangerColor }]}
            >
              {t('batch_tx.date_shift_invalid')}
            </Text>
          )}

          <Pressable
            disabled={parsedShiftDelta === null || actionsDisabled}
            onPress={handleApplyDateShift}
            accessibilityRole="button"
            accessibilityState={{ disabled: parsedShiftDelta === null || actionsDisabled }}
            style={({ pressed }) => [
              styles.applyShiftBtn,
              {
                backgroundColor:
                  parsedShiftDelta !== null && !actionsDisabled ? colors.brand : colors.surface,
                borderColor: colors.border,
                borderWidth: parsedShiftDelta !== null && !actionsDisabled ? 0 : 1,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.applyShiftText,
                {
                  color:
                    parsedShiftDelta !== null && !actionsDisabled
                      ? colors.brandOn
                      : colors.textMuted,
                },
              ]}
            >
              {t('batch_tx.date_shift_apply')}
            </Text>
          </Pressable>
        </View>
      </ResponsiveModal>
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
    gap: 16,
  },
  dayText: {
    fontSize: 20,
    fontWeight: '700',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  selectToggleBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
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
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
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
  selectionBannerWrap: {
    paddingHorizontal: 16,
    marginBottom: 8,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  selectionBanner: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    width: '100%',
    gap: 8,
  },
  selectionBannerTop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 10,
    rowGap: 8,
    width: '100%',
  },
  selectionSummaryTextWrap: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 160,
  },
  selectionCountText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  selectionQuickBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  selectionChipBtn: {
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
  },
  selectionChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  inlineHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  inlineHintText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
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
    fontWeight: '700',
  },
  txDesc: {
    fontSize: 12,
  },
  floatingBarWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    alignItems: 'center',
    zIndex: 50,
  },
  floatingBar: {
    width: '100%',
    maxWidth: 520,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  floatingBarWeb: {
    boxShadow: '0 10px 28px rgba(0, 0, 0, 0.16)',
  },
  floatingBarNative: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.18,
    shadowRadius: 14,
    elevation: 10,
  },
  floatingActionBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    gap: 4,
  },
  floatingActionLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  floatingDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  modalScroll: {
    maxHeight: 380,
  },
  modalListBody: {
    paddingBottom: 12,
  },
  modalOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 22,
    paddingVertical: 14,
  },
  modalOptionText: {
    fontSize: 15,
    fontWeight: '500',
    flex: 1,
  },
  dateShiftBody: {
    paddingHorizontal: 22,
    paddingTop: 16,
    paddingBottom: 22,
    gap: 12,
  },
  dateShiftSubtitle: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
  },
  presetChipText: {
    fontSize: 13,
    fontWeight: '700',
  },
  dateShiftLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    marginTop: 2,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepperBtn: {
    width: 42,
    height: 42,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shiftInput: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  validationText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  applyShiftBtn: {
    marginTop: 4,
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyShiftText: {
    fontSize: 15,
    fontWeight: '700',
  },
});
