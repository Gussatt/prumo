import React, { useMemo, useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView, Platform } from 'react-native';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Plus,
} from 'lucide-react-native';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  isAfter,
  isToday,
  startOfDay,
  startOfMonth,
} from 'date-fns';
import type { Transaction } from '../../db/db';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { TypeIcon, type TransactionType } from './TypeIcon';
import { getBalanceColor } from '../../utils/balanceStatus';
import { formatCurrency, formatMonthLong, formatMonthShort } from '../../utils/format';
import { getDateKey, toDateKey } from '../../utils/dateKey';
import { AnimatedPop, FadeSlideIn } from '../ui/Motion';
import { computeHorizontalMonthStep, getDirectionOffset } from '../../utils/motionConfig';
import {
  calculateOpeningBalance,
  expandRecurringTransactions,
  transactionDelta,
} from '../../utils/recurrence';

interface DesktopLedgerGridProps {
  startMonth: Date;
  monthsCount?: number;
  transactions: Transaction[];
  dailyPredictionValue: number;
  checkedDates: Set<string>;
  onToggleCheckIn: (dateKey: string) => void;
  onCellClick: (type: TransactionType, date: Date) => void;
  onCellLongPress: (type: TransactionType, date: Date) => void;
  onShiftMonths: (delta: number) => void;
}

const COLUMNS: { type: TransactionType; labelKey: string }[] = [
  { type: 'income', labelKey: 'filter.income' },
  { type: 'expense', labelKey: 'filter.expense' },
  { type: 'daily', labelKey: 'filter.daily' },
  { type: 'savings', labelKey: 'filter.savings' },
  { type: 'credit', labelKey: 'filter.credit' },
];

interface MonthDayRow {
  date: Date;
  dateKey: string;
  totals: Record<TransactionType, number>;
  isVirtualDaily: boolean;
  balance: number;
  isChecked: boolean;
}

interface MonthBlock {
  year: number;
  month: number;
  title: string;
  rows: MonthDayRow[];
  columnSums: Record<TransactionType, number>;
}

const COL_DAY_W = 44;
const COL_TYPE_W = 132;
const COL_BAL_W = 134;
const MONTH_CARD_W = COL_DAY_W + COLUMNS.length * COL_TYPE_W + COL_BAL_W + 2;
const MONTH_STRIDE = MONTH_CARD_W + 20;

interface DayCheckCellProps {
  date: Date;
  dateKey: string;
  isTodayRow: boolean;
  isChecked: boolean;
  onToggleCheckIn: (dateKey: string) => void;
}

const DayCheckCell = React.memo<DayCheckCellProps>(
  ({ date, dateKey, isTodayRow, isChecked, onToggleCheckIn }) => {
    const { colors } = useAppTheme();
    const initialCheckedRef = useRef(isChecked);
    const shouldPop = isChecked && !initialCheckedRef.current;

    return (
      <Pressable
        onPress={() => onToggleCheckIn(dateKey)}
        style={[
          styles.dayCell,
          {
            borderRightColor: colors.border,
            backgroundColor: isTodayRow ? colors.primary : 'transparent',
          },
        ]}
      >
        <Text
          style={[
            styles.dayNum,
            { color: isTodayRow ? colors.bg : colors.textPrimary },
          ]}
        >
          {date.getDate()}
        </Text>
        {isChecked && (
          <AnimatedPop
            animateOnMount={shouldPop}
            triggerKey={isChecked}
            style={[
              styles.checkDot,
              { backgroundColor: isTodayRow ? colors.bg : colors.green },
            ]}
          >
            <View />
          </AnimatedPop>
        )}
      </Pressable>
    );
  },
);

interface GridTypeCellProps {
  type: TransactionType;
  val: number;
  isVirtual: boolean;
  date: Date;
  formattedValue: string;
  onCellClick: (type: TransactionType, date: Date) => void;
  onCellLongPress: (type: TransactionType, date: Date) => void;
}

const GridTypeCell = React.memo<GridTypeCellProps>(
  ({ type, val, isVirtual, date, formattedValue, onCellClick, onCellLongPress }) => {
    const { colors } = useAppTheme();
    const [hovered, setHovered] = useState(false);

    return (
      <View
        {...(Platform.OS === 'web'
          ? ({
              onMouseEnter: () => setHovered(true),
              onMouseLeave: () => setHovered(false),
            } as any)
          : {})}
        style={[
          styles.typeCell,
          {
            borderRightColor: colors.border,
            backgroundColor: hovered ? colors.surface : 'transparent',
            opacity: val === 0 && !hovered ? 0.42 : isVirtual ? 0.72 : 1,
          },
        ]}
      >
        <Pressable
          onPress={() => onCellClick(type, date)}
          onLongPress={() => onCellLongPress(type, date)}
          style={({ pressed }) => [
            StyleSheet.absoluteFill,
            { opacity: pressed ? 0.55 : 1 },
          ]}
        />
        {hovered ? (
          <Pressable
            onPress={() => onCellLongPress(type, date)}
            hitSlop={6}
            style={[
              styles.quickAddBtn,
              { backgroundColor: colors.brand, zIndex: 2 },
              Platform.OS === 'web'
                ? ({ transition: 'transform 120ms ease' } as any)
                : undefined,
            ]}
          >
            <Plus size={11} color="#FFFFFF" strokeWidth={3} />
          </Pressable>
        ) : (
          <View pointerEvents="none">
            <TypeIcon type={type} size={14} />
          </View>
        )}
        <Text
          pointerEvents="none"
          style={[
            styles.cellValue,
            {
              color:
                type === 'income' && val > 0
                  ? colors.green
                  : isVirtual
                    ? colors.pink
                    : colors.textPrimary,
              fontStyle: isVirtual ? 'italic' : 'normal',
            },
          ]}
          numberOfLines={1}
        >
          {formattedValue}
        </Text>
      </View>
    );
  },
);

export const DesktopLedgerGrid: React.FC<DesktopLedgerGridProps> = ({
  startMonth,
  monthsCount = 12,
  transactions,
  dailyPredictionValue,
  checkedDates,
  onToggleCheckIn,
  onCellClick,
  onCellLongPress,
  onShiftMonths,
}) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();

  const horizontalScrollRef = useRef<ScrollView>(null);
  const scrollXRef = useRef(0);
  const viewportWRef = useRef(0);
  const contentWRef = useRef(0);
  const pendingScrollRef = useRef<{ instantX: number; targetX: number } | null>(null);
  const yearGlideDirRef = useRef<-1 | 0 | 1>(0);
  const hasMountedRangeRef = useRef(false);
  const [yearGlideKey, setYearGlideKey] = useState(0);

  const rangeStart = useMemo(() => startOfMonth(startMonth), [startMonth]);
  const rangeEnd = useMemo(
    () => endOfMonth(addMonths(rangeStart, monthsCount - 1)),
    [rangeStart, monthsCount]
  );

  const scrollToX = useCallback((x: number, animated: boolean) => {
    const scroller = horizontalScrollRef.current as any;
    if (!scroller) return;
    if (!animated && Platform.OS === 'web') {
      const node = scroller.getScrollableNode?.();
      if (node) {
        node.scrollLeft = x;
        return;
      }
    }
    scroller.scrollTo?.({ x, animated });
  }, []);

  const handleStepMonth = useCallback(
    (delta: -1 | 1) => {
      const fallbackContentW = monthsCount * MONTH_STRIDE + 40;
      const effectiveContentW = contentWRef.current > 0 ? contentWRef.current : fallbackContentW;
      const maxScroll = Math.max(0, effectiveContentW - viewportWRef.current);
      const step = computeHorizontalMonthStep(
        scrollXRef.current,
        maxScroll,
        MONTH_STRIDE,
        delta,
      );
      if (step.action === 'scroll') {
        scrollXRef.current = step.targetX;
        scrollToX(step.targetX, true);
      } else if (step.monthDelta) {
        pendingScrollRef.current = {
          instantX: step.instantX ?? 0,
          targetX: step.targetX,
        };
        onShiftMonths(step.monthDelta);
      }
    },
    [monthsCount, onShiftMonths, scrollToX],
  );

  const handleShiftYear = useCallback(
    (delta: -12 | 12) => {
      pendingScrollRef.current = null;
      yearGlideDirRef.current = delta > 0 ? 1 : -1;
      setYearGlideKey((k) => k + 1);
      onShiftMonths(delta);
    },
    [onShiftMonths],
  );

  useLayoutEffect(() => {
    if (!hasMountedRangeRef.current) {
      hasMountedRangeRef.current = true;
      return;
    }
    const pending = pendingScrollRef.current;
    if (pending) {
      pendingScrollRef.current = null;
      scrollToX(pending.instantX, false);
      scrollXRef.current = pending.targetX;
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(() => scrollToX(pending.targetX, true));
      } else {
        scrollToX(pending.targetX, true);
      }
    } else {
      scrollXRef.current = 0;
      scrollToX(0, true);
    }
  }, [rangeStart, scrollToX]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;

      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handleStepMonth(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        handleStepMonth(1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleStepMonth]);

  const monthBlocks = useMemo<MonthBlock[]>(() => {
    const opening = calculateOpeningBalance(transactions, rangeStart);
    const expanded = expandRecurringTransactions(transactions, rangeStart, rangeEnd);

    const byDay = new Map<string, Transaction[]>();
    for (const tx of expanded) {
      const key = getDateKey(tx.date);
      const list = byDay.get(key);
      if (list) list.push(tx);
      else byDay.set(key, [tx]);
    }

    let runningBalance = opening;
    const today = startOfDay(new Date());
    const blocks: MonthBlock[] = [];

    for (let m = 0; m < monthsCount; m++) {
      const mDate = addMonths(rangeStart, m);
      const mStart = startOfMonth(mDate);
      const mEnd = endOfMonth(mDate);
      const days = eachDayOfInterval({ start: mStart, end: mEnd });

      const columnSums: Record<TransactionType, number> = {
        income: 0,
        expense: 0,
        daily: 0,
        savings: 0,
        credit: 0,
      };

      const rows: MonthDayRow[] = days.map((date) => {
        const dateKey = toDateKey(date);
        const dayTxs = byDay.get(dateKey) ?? [];

        const totals: Record<TransactionType, number> = {
          income: 0,
          expense: 0,
          daily: 0,
          savings: 0,
          credit: 0,
        };

        let hasRealDaily = false;
        for (const tx of dayTxs) {
          totals[tx.type] += Number(tx.amount) || 0;
          if (tx.type === 'daily') hasRealDaily = true;
          runningBalance += transactionDelta(tx);
        }

        const isFuture = isAfter(startOfDay(date), today);
        const isVirtualDaily = isFuture && !hasRealDaily && dailyPredictionValue > 0;
        if (isVirtualDaily) {
          totals.daily = dailyPredictionValue;
          runningBalance -= dailyPredictionValue;
        }

        for (const col of COLUMNS) {
          columnSums[col.type] += totals[col.type];
        }

        return {
          date,
          dateKey,
          totals,
          isVirtualDaily,
          balance: Number(runningBalance.toFixed(2)),
          isChecked: checkedDates.has(dateKey),
        };
      });

      const title = `${formatMonthLong(mDate, language).toLowerCase()}/${mDate.getFullYear()}`;
      blocks.push({
        year: mDate.getFullYear(),
        month: mDate.getMonth(),
        title,
        rows,
        columnSums,
      });
    }

    return blocks;
  }, [transactions, rangeStart, rangeEnd, monthsCount, dailyPredictionValue, checkedDates, language]);

  const rangeLabel = useMemo(() => {
    const first = formatMonthShort(rangeStart, language).toLowerCase();
    const last = formatMonthShort(rangeEnd, language).toLowerCase();
    return `${first} – ${last}`;
  }, [rangeStart, rangeEnd, language]);

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      {/* Desktop Top Bar */}
      <View style={[styles.topBar, { borderBottomColor: colors.border }]}>
        <Text style={[styles.pageTitle, { color: colors.textPrimary }]}>
          {t('tabs.ledger').toLowerCase()}
        </Text>

        <View style={styles.rangeNav}>
          <Pressable onPress={() => handleShiftYear(-12)} style={styles.navIconBtn} hitSlop={8}>
            <ChevronsLeft size={18} color={colors.textPrimary} />
          </Pressable>
          <Pressable onPress={() => handleStepMonth(-1)} style={styles.navCircleBtn} hitSlop={6}>
            <ChevronLeft size={16} color={colors.textPrimary} />
          </Pressable>

          <View style={[styles.rangePill, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <Text style={[styles.rangePillText, { color: colors.textPrimary }]}>{rangeLabel}</Text>
          </View>

          <Pressable onPress={() => handleStepMonth(1)} style={styles.navCircleBtn} hitSlop={6}>
            <ChevronRight size={16} color={colors.textPrimary} />
          </Pressable>
          <Pressable onPress={() => handleShiftYear(12)} style={styles.navIconBtn} hitSlop={8}>
            <ChevronsRight size={18} color={colors.textPrimary} />
          </Pressable>
        </View>

        <View style={{ width: 90 }} />
      </View>

      {/* Horizontal Multi-Month Spreadsheet Viewport */}
      <FadeSlideIn
        style={{ flex: 1, overflow: 'hidden' }}
        variant="scroll"
        triggerKey={yearGlideKey}
        offsetX={getDirectionOffset(yearGlideDirRef.current)}
        offsetY={0}
      >
        <ScrollView
          ref={horizontalScrollRef}
          horizontal
          style={styles.horizontalViewport}
          contentContainerStyle={styles.horizontalContent}
          showsHorizontalScrollIndicator
          scrollEventThrottle={16}
          onScroll={(e) => {
            scrollXRef.current = e.nativeEvent.contentOffset.x;
          }}
          onLayout={(e) => {
            viewportWRef.current = e.nativeEvent.layout.width;
          }}
          onContentSizeChange={(w) => {
            contentWRef.current = w;
          }}
        >
        {monthBlocks.map((block) => (
          <View key={`${block.year}-${block.month}`} style={styles.monthWrapper}>
            <Text style={[styles.monthTitle, { color: colors.textPrimary }]}>{block.title}</Text>

            <View style={[styles.monthCard, { borderColor: colors.border, backgroundColor: colors.bg }]}>
              {/* Sticky Column Headers */}
              <View style={[styles.tableHeader, { borderBottomColor: colors.border, backgroundColor: colors.surface }]}>
                <View style={[styles.dayHeaderCell, { borderRightColor: colors.border }]}>
                  <Text style={[styles.headerLabel, { color: colors.textSecondary }]}>
                    {t('ledger.day').toLowerCase()}
                  </Text>
                </View>

                {COLUMNS.map((col) => (
                  <View
                    key={col.type}
                    style={[styles.typeHeaderCell, { borderRightColor: colors.border }]}
                  >
                    <TypeIcon type={col.type} size={15} />
                    <Text style={[styles.headerLabel, { color: colors.textPrimary }]}>
                      {t(col.labelKey).toLowerCase()}
                    </Text>
                  </View>
                ))}

                <View style={styles.balanceHeaderCell}>
                  <Text style={[styles.headerLabel, { color: colors.textPrimary }]}>
                    {t('ledger.balances').toLowerCase()}
                  </Text>
                </View>
              </View>

              {/* Scrollable 1..31 Day Rows */}
              <ScrollView style={styles.monthBodyScroll} showsVerticalScrollIndicator={false}>
                {block.rows.map((row) => {
                  const isTodayRow = isToday(row.date);
                  return (
                    <View
                      key={row.dateKey}
                      style={[
                        styles.dataRow,
                        {
                          borderBottomColor: isTodayRow ? colors.textPrimary : colors.border,
                          borderBottomWidth: isTodayRow ? 2 : 1,
                        },
                      ]}
                    >
                      <DayCheckCell
                        date={row.date}
                        dateKey={row.dateKey}
                        isTodayRow={isTodayRow}
                        isChecked={row.isChecked}
                        onToggleCheckIn={onToggleCheckIn}
                      />

                      {COLUMNS.map((col) => {
                        const val = row.totals[col.type];
                        const isVirtual = col.type === 'daily' && row.isVirtualDaily;
                        return (
                          <GridTypeCell
                            key={col.type}
                            type={col.type}
                            val={val}
                            isVirtual={isVirtual}
                            date={row.date}
                            formattedValue={formatCurrency(val, language)}
                            onCellClick={onCellClick}
                            onCellLongPress={onCellLongPress}
                          />
                        );
                      })}

                      <View
                        style={[
                          styles.balanceCell,
                          { backgroundColor: getBalanceColor(row.balance, colors) },
                        ]}
                      >
                        <Text style={styles.balanceValue} numberOfLines={1}>
                          {formatCurrency(row.balance, language)}
                        </Text>
                      </View>
                    </View>
                  );
                })}
              </ScrollView>

              {/* Monthly Column Totals Footer */}
              <View
                style={[
                  styles.tableFooter,
                  { borderTopColor: colors.border, backgroundColor: colors.surface },
                ]}
              >
                <View style={[styles.dayHeaderCell, { borderRightColor: colors.border }]} />
                {COLUMNS.map((col) => (
                  <View
                    key={col.type}
                    style={[styles.typeCell, { borderRightColor: colors.border }]}
                  >
                    <TypeIcon type={col.type} size={14} />
                    <Text
                      style={[styles.footerValue, { color: colors.textPrimary }]}
                      numberOfLines={1}
                    >
                      {formatCurrency(block.columnSums[col.type], language)}
                    </Text>
                  </View>
                ))}
                <View style={styles.balanceHeaderCell} />
              </View>
            </View>
          </View>
        ))}
        </ScrollView>
      </FadeSlideIn>
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  pageTitle: { fontSize: 22, fontWeight: '700', minWidth: 90 },
  rangeNav: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  navIconBtn: { padding: 6 },
  navCircleBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangePill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  rangePillText: { fontSize: 13, fontWeight: '600' },
  horizontalViewport: { flex: 1 },
  horizontalContent: { padding: 20, gap: 20, alignItems: 'stretch' },
  monthWrapper: { flexDirection: 'column' },
  monthTitle: { fontSize: 16, fontWeight: '700', marginBottom: 10 },
  monthCard: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  tableHeader: {
    flexDirection: 'row',
    height: 36,
    borderBottomWidth: 1,
    alignItems: 'center',
  },
  dayHeaderCell: {
    width: COL_DAY_W,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
  },
  typeHeaderCell: {
    width: COL_TYPE_W,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    borderRightWidth: 1,
  },
  balanceHeaderCell: {
    width: COL_BAL_W,
    height: '100%',
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  headerLabel: { fontSize: 12, fontWeight: '700' },
  monthBodyScroll: { flex: 1 },
  dataRow: {
    flexDirection: 'row',
    height: 34,
    alignItems: 'center',
  },
  dayCell: {
    width: COL_DAY_W,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
    position: 'relative',
  },
  dayNum: { fontSize: 13, fontWeight: '600' },
  checkDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  typeCell: {
    width: COL_TYPE_W,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    borderRightWidth: 1,
  },
  cellValue: { fontSize: 12, fontWeight: '600' },
  quickAddBtn: {
    width: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceCell: {
    width: COL_BAL_W,
    height: '100%',
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  balanceValue: { fontSize: 12, fontWeight: '700', color: '#1A1A1A' },
  tableFooter: {
    flexDirection: 'row',
    height: 38,
    borderTopWidth: 1,
    alignItems: 'center',
  },
  footerValue: { fontSize: 12, fontWeight: '700' },
});
