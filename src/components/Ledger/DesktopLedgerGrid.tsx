import React, {
  useMemo,
  useState,
  useEffect,
  useRef,
  useCallback,
  useLayoutEffect,
} from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  Platform,
  type PressableStateCallbackType,
  type ViewProps,
} from 'react-native';
import {
  Check,
  ChevronDown,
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
  isToday,
  isWeekend,
  startOfMonth,
} from 'date-fns';
import type { Transaction } from '../../db/db';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { TypeIcon, type TransactionType } from './TypeIcon';
import { BalanceMovementsDrawer, type DrawerFilterType } from './BalanceMovementsDrawer';
import { MovementModal } from '../Forms/MovementModal';
import { ResponsiveModal, isAnyWebModalOpen } from '../ui/ResponsiveModal';
import { getBalanceSemaphore, type BalanceSemaphore } from '../../utils/balanceStatus';
import { getContrastOnHex } from '../../utils/color';
import { formatMonthLong, formatMonthShort } from '../../utils/format';
import { toDateKey } from '../../utils/dateKey';
import { AnimatedPop, FadeSlideIn } from '../ui/Motion';
import { computeHorizontalMonthStep, getDirectionOffset } from '../../utils/motionConfig';
import { computeDailyLedger } from '../../utils/ledgerEngine';
import { shouldMountMonthBody } from '../../utils/ledgerWindow';
import type { UpcomingBillItem, UpcomingBillsSummary } from '../../utils/upcomingBills';
import { UpcomingBillsStrip } from './UpcomingBillsStrip';

export type PeriodPreset = 'current_plus_11' | 'prev_plus_11' | 'current_year';

type ThemePalette = ReturnType<typeof useAppTheme>['colors'];

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

type WebHoverViewProps = Partial<ViewProps> & {
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
};

type WebScrollableView = ScrollView & {
  getScrollableNode?: () => HTMLElement | null;
};

interface DesktopLedgerGridProps {
  startMonth: Date;
  monthsCount?: number;
  transactions: Transaction[];
  dailyPredictionValue: number;
  checkedDates: Set<string>;
  onToggleCheckIn: (dateKey: string) => void;
  onCellClick?: (type: TransactionType, date: Date) => void;
  onCellLongPress?: (type: TransactionType, date: Date) => void;
  onShiftMonths: (delta: number) => void;
  onSelectStartMonth?: (date: Date) => void;
  jumpTodayTick?: number;
  upcomingBillsSummary?: UpcomingBillsSummary;
  onPressUpcomingCard?: (cardId: string) => void;
  onMarkUpcomingBillPaid?: (item: UpcomingBillItem) => void;
}

const COLUMNS: { type: TransactionType; pt: string; en: string }[] = [
  { type: 'income', pt: 'Entradas', en: 'Income' },
  { type: 'expense', pt: 'Saídas', en: 'Expenses' },
  { type: 'daily', pt: 'Diários', en: 'Daily' },
  { type: 'savings', pt: 'Economias', en: 'Savings' },
  { type: 'credit', pt: 'Cartão', en: 'Card' },
];

interface MonthDayRow {
  date: Date;
  dayNumber: number;
  dateKey: string;
  isTodayRow: boolean;
  isWeekendRow: boolean;
  totals: Record<TransactionType, number>;
  formattedTotals: Record<TransactionType, string>;
  isVirtualDaily: boolean;
  balance: number;
  formattedBalance: string;
  semaphore: BalanceSemaphore;
  isChecked: boolean;
}

interface MonthBlock {
  year: number;
  month: number;
  monthDate: Date;
  title: string;
  todayRowIndex: number;
  rows: MonthDayRow[];
  columnSums: Record<TransactionType, number>;
  formattedColumnSums: Record<TransactionType, string>;
}

const COL_DAY_W = 48;
const COL_TYPE_W = 168;
const COL_TYPE_COLLAPSED_W = 44;
const COL_BAL_W = 152;
const MONTH_GAP = 18;
const ROW_HEIGHT = 40;

interface DayCheckCellProps {
  dayNumber: number;
  dateKey: string;
  isTodayRow: boolean;
  isWeekendRow: boolean;
  isChecked: boolean;
  isPt: boolean;
  colors: ThemePalette;
  isDark: boolean;
  onToggleCheckIn: (dateKey: string) => void;
}

const DayCheckCell = React.memo<DayCheckCellProps>(
  ({ dayNumber, dateKey, isTodayRow, isWeekendRow, isChecked, isPt, colors, isDark, onToggleCheckIn }) => {
    const initialCheckedRef = useRef(isChecked);
    const shouldPop = isChecked && !initialCheckedRef.current;
    const checkBg = isDark ? colors.greenDark : colors.green;
    const checkInk = getContrastOnHex(checkBg);

    return (
      <Pressable
        onPress={() => onToggleCheckIn(dateKey)}
        accessibilityRole="checkbox"
        accessibilityLabel={isPt ? `Dia ${dayNumber}` : `Day ${dayNumber}`}
        accessibilityState={{ checked: isChecked }}
        style={({ pressed, hovered }: WebPressableState) => [
          styles.dayCell,
          {
            borderRightColor: colors.cellBorder,
            backgroundColor: isTodayRow
              ? colors.brand
              : hovered
                ? colors.surface
                : isWeekendRow
                  ? colors.weekendBg
                  : 'transparent',
            opacity: pressed ? 0.75 : hovered && isTodayRow ? 0.9 : 1,
          },
        ]}
      >
        <Text
          style={[
            styles.dayNum,
            { color: isTodayRow ? colors.brandOn : colors.textPrimary },
          ]}
        >
          {dayNumber}
        </Text>
        {isChecked && (
          <AnimatedPop
            animateOnMount={shouldPop}
            triggerKey={isChecked}
            style={styles.checkRibbon}
          >
            <View
              style={[
                styles.checkDot,
                { backgroundColor: checkBg },
              ]}
            >
              <Check size={9} color={checkInk} strokeWidth={3} />
            </View>
          </AnimatedPop>
        )}
      </Pressable>
    );
  },
);

interface GridTypeCellProps {
  type: TransactionType;
  colLabel: string;
  isPt: boolean;
  val: number;
  isVirtual: boolean;
  isCollapsed: boolean;
  colTypeW: number;
  date: Date;
  formattedValue: string;
  colors: ThemePalette;
  isDark: boolean;
  onOpenDrawer: (type: TransactionType, date: Date) => void;
  onQuickAdd: (type: TransactionType, date: Date) => void;
}

const GridTypeCell = React.memo<GridTypeCellProps>(
  ({
    type,
    colLabel,
    isPt,
    val,
    isVirtual,
    isCollapsed,
    colTypeW,
    date,
    formattedValue,
    colors,
    isDark,
    onOpenDrawer,
    onQuickAdd,
  }) => {
    const [hovered, setHovered] = useState(false);

    if (isCollapsed) {
      return (
        <Pressable
          onPress={() => onOpenDrawer(type, date)}
          accessibilityRole="button"
          accessibilityLabel={`${colLabel}, ${formattedValue}`}
          style={[
            styles.collapsedTypeCell,
            { borderRightColor: colors.cellBorder },
          ]}
        >
          {val > 0 ? (
            <TypeIcon type={type} size={20} />
          ) : (
            <View
              style={[
                styles.placeholderCircleSmall,
                { backgroundColor: colors.iconPlaceholder },
              ]}
            />
          )}
        </Pressable>
      );
    }

    const isZero = val === 0 && !isVirtual;

    const webHoverProps: WebHoverViewProps =
      Platform.OS === 'web'
        ? {
            onMouseEnter: () => setHovered(true),
            onMouseLeave: () => setHovered(false),
          }
        : {};

    return (
      <View
        {...webHoverProps}
        style={[
          styles.typeCell,
          {
            width: colTypeW,
            borderRightColor: colors.cellBorder,
            backgroundColor: hovered ? colors.surface : 'transparent',
          },
        ]}
      >
        <Pressable
          onPress={() => onOpenDrawer(type, date)}
          accessibilityRole="button"
          accessibilityLabel={`${colLabel}, ${formattedValue}`}
          style={({ pressed }) => [
            StyleSheet.absoluteFill,
            { opacity: pressed ? 0.65 : 1 },
          ]}
        />

        {hovered ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPt ? `Adicionar ${colLabel}` : `Add ${colLabel}`}
            onPress={() => onQuickAdd(type, date)}
            hitSlop={6}
            style={[
              styles.quickAddZone,
              { backgroundColor: colors.surface, zIndex: 2 },
            ]}
          >
            <Plus size={14} color={colors.textPrimary} strokeWidth={2.5} />
          </Pressable>
        ) : (
          <View pointerEvents="none" style={styles.iconSlot}>
            {isZero ? (
              <View
                style={[
                  styles.placeholderCircle,
                  { backgroundColor: colors.iconPlaceholder },
                ]}
              />
            ) : (
              <TypeIcon type={type} size={24} />
            )}
          </View>
        )}

        <Text
          pointerEvents="none"
          style={[
            styles.cellValue,
            {
              color: isZero
                ? colors.textGhost
                : type === 'income' && val > 0
                  ? isDark
                    ? colors.greenDark
                    : colors.green
                  : colors.textPrimary,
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

interface MonthCardProps {
  block: MonthBlock;
  isRendered: boolean;
  monthCardWidth: number;
  colTypeW: number;
  colBalW: number;
  collapsedCols: Set<TransactionType>;
  colors: ThemePalette;
  isDark: boolean;
  isPt: boolean;
  dayHeaderLabel: string;
  balancesHeaderLabel: string;
  bodyScrollRef?: React.RefObject<ScrollView | null>;
  onToggleColumnCollapse: (colType: TransactionType) => void;
  onToggleCheckIn: (dateKey: string) => void;
  onOpenCellDrawer: (colType: TransactionType, date: Date) => void;
  onOpenBalanceDrawer: (date: Date) => void;
  onOpenMonthFooterDrawer: (colType: TransactionType, monthDate: Date) => void;
  onQuickAdd: (colType: TransactionType, date: Date) => void;
}

const MonthCard = React.memo<MonthCardProps>(
  ({
    block,
    isRendered,
    monthCardWidth,
    colTypeW,
    colBalW,
    collapsedCols,
    colors,
    isDark,
    isPt,
    dayHeaderLabel,
    balancesHeaderLabel,
    bodyScrollRef,
    onToggleColumnCollapse,
    onToggleCheckIn,
    onOpenCellDrawer,
    onOpenBalanceDrawer,
    onOpenMonthFooterDrawer,
    onQuickAdd,
  }) => {
    return (
      <View style={[styles.monthWrapper, { width: monthCardWidth }]}>
        <View style={styles.monthTitleRow}>
          <Text style={[styles.monthTitle, { color: colors.textPrimary }]}>
            {block.title}
          </Text>
        </View>

        <View
          style={[
            styles.monthCard,
            { borderColor: colors.border, backgroundColor: colors.cardBg },
          ]}
        >
          {/* Sticky Column Headers */}
          <View
            style={[
              styles.tableHeader,
              {
                borderBottomColor: colors.textPrimary,
                backgroundColor: colors.cardBg,
              },
            ]}
          >
            <View style={[styles.dayHeaderCell, { borderRightColor: colors.cellBorder }]}>
              <Text style={[styles.headerLabel, { color: colors.textSecondary }]}>
                {dayHeaderLabel}
              </Text>
            </View>

            {COLUMNS.map((col) => {
              const isCollapsed = collapsedCols.has(col.type);
              return (
                <Pressable
                  key={col.type}
                  accessibilityRole="button"
                  accessibilityLabel={
                    isCollapsed
                      ? isPt
                        ? `Expandir coluna ${col.pt}`
                        : `Expand ${col.en} column`
                      : isPt
                        ? `Encolher coluna ${col.pt}`
                        : `Collapse ${col.en} column`
                  }
                  onPress={() => onToggleColumnCollapse(col.type)}
                  style={[
                    isCollapsed
                      ? styles.collapsedHeaderCell
                      : [styles.typeHeaderCell, { width: colTypeW }],
                    { borderRightColor: colors.cellBorder },
                  ]}
                >
                  <TypeIcon type={col.type} size={isCollapsed ? 20 : 22} />
                  {!isCollapsed && (
                    <Text style={[styles.headerLabel, { color: colors.textPrimary }]}>
                      {isPt ? col.pt : col.en}
                    </Text>
                  )}
                </Pressable>
              );
            })}

            <View style={[styles.balanceHeaderCell, { width: colBalW }]}>
              <Text style={[styles.headerLabel, { color: colors.textPrimary }]}>
                {balancesHeaderLabel}
              </Text>
            </View>
          </View>

          {/* Virtualized Month Body: full interactive rows for visible window, lightweight spacer offscreen */}
          {isRendered ? (
            <ScrollView
              ref={bodyScrollRef}
              style={styles.monthBodyScroll}
              showsVerticalScrollIndicator={false}
            >
              {block.rows.map((row) => (
                <View
                  key={row.dateKey}
                  style={[
                    styles.dataRow,
                    {
                      borderBottomColor: row.isTodayRow
                        ? colors.textPrimary
                        : colors.cellBorder,
                      borderBottomWidth: 1,
                    },
                  ]}
                >
                  <DayCheckCell
                    dayNumber={row.dayNumber}
                    dateKey={row.dateKey}
                    isTodayRow={row.isTodayRow}
                    isWeekendRow={row.isWeekendRow}
                    isChecked={row.isChecked}
                    isPt={isPt}
                    colors={colors}
                    isDark={isDark}
                    onToggleCheckIn={onToggleCheckIn}
                  />

                  {COLUMNS.map((col) => {
                    const val = row.totals[col.type];
                    const isVirtual = col.type === 'daily' && row.isVirtualDaily;
                    return (
                      <GridTypeCell
                        key={col.type}
                        type={col.type}
                        colLabel={isPt ? col.pt : col.en}
                        isPt={isPt}
                        val={val}
                        isVirtual={isVirtual}
                        isCollapsed={collapsedCols.has(col.type)}
                        colTypeW={colTypeW}
                        date={row.date}
                        formattedValue={row.formattedTotals[col.type]}
                        colors={colors}
                        isDark={isDark}
                        onOpenDrawer={onOpenCellDrawer}
                        onQuickAdd={onQuickAdd}
                      />
                    );
                  })}

                  <Pressable
                    onPress={() => onOpenBalanceDrawer(row.date)}
                    accessibilityRole="button"
                    accessibilityLabel={`${balancesHeaderLabel}, ${row.formattedBalance}`}
                    style={({ pressed, hovered }: WebPressableState) => [
                      styles.balanceCell,
                      {
                        width: colBalW,
                        backgroundColor: row.semaphore.bg,
                        borderLeftWidth: 3,
                        borderLeftColor: row.semaphore.accent,
                        opacity: pressed ? 0.76 : hovered ? 0.88 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[styles.balanceValue, { color: row.semaphore.text }]}
                      numberOfLines={1}
                    >
                      {row.formattedBalance}
                    </Text>
                  </Pressable>
                </View>
              ))}
            </ScrollView>
          ) : (
            <View style={styles.monthBodyScroll} />
          )}

          {/* Monthly Column Totals Footer */}
          <View
            style={[
              styles.tableFooter,
              { borderTopColor: colors.border, backgroundColor: colors.cardBg },
            ]}
          >
            <View style={[styles.dayHeaderCell, { borderRightColor: colors.cellBorder }]} />
            {COLUMNS.map((col) => {
              const isCollapsed = collapsedCols.has(col.type);
              if (isCollapsed) {
                return (
                  <Pressable
                    key={col.type}
                    accessibilityRole="button"
                    accessibilityLabel={
                      isPt ? `Expandir coluna ${col.pt}` : `Expand ${col.en} column`
                    }
                    onPress={() => onToggleColumnCollapse(col.type)}
                    style={[
                      styles.collapsedHeaderCell,
                      { borderRightColor: colors.cellBorder },
                    ]}
                  >
                    <TypeIcon type={col.type} size={20} />
                  </Pressable>
                );
              }
              return (
                <Pressable
                  key={col.type}
                  accessibilityRole="button"
                  accessibilityLabel={`${isPt ? col.pt : col.en}, ${block.formattedColumnSums[col.type]}`}
                  onPress={() => onOpenMonthFooterDrawer(col.type, block.monthDate)}
                  style={[
                    styles.footerTypeCell,
                    { width: colTypeW, borderRightColor: colors.cellBorder },
                  ]}
                >
                  <TypeIcon type={col.type} size={22} />
                  <Text
                    style={[styles.footerValue, { color: colors.textPrimary }]}
                    numberOfLines={1}
                  >
                    {block.formattedColumnSums[col.type]}
                  </Text>
                </Pressable>
              );
            })}
            <View style={[styles.balanceHeaderCell, { width: colBalW }]} />
          </View>
        </View>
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
  onShiftMonths,
  onSelectStartMonth,
  jumpTodayTick = 0,
  upcomingBillsSummary,
  onPressUpcomingCard,
  onMarkUpcomingBillPaid,
}) => {
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const isPt = language === 'pt';

  const [collapsedCols, setCollapsedCols] = useState<Set<TransactionType>>(() => new Set());
  const [periodModalOpen, setPeriodModalOpen] = useState(false);
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('current_plus_11');
  const [visibleMonthIdx, setVisibleMonthIdx] = useState(0);
  const [viewportW, setViewportW] = useState(0);

  const { creditCards } = useFinanceData();

  const [hasOpenedDrawer, setHasOpenedDrawer] = useState(false);
  const [drawerState, setDrawerState] = useState<{
    visible: boolean;
    date: Date;
    mode: 'day' | 'month';
    filter: DrawerFilterType;
  }>({
    visible: false,
    date: new Date(),
    mode: 'day',
    filter: 'all',
  });

  const [hasOpenedMovement, setHasOpenedMovement] = useState(false);
  const [movementModalState, setMovementModalState] = useState<{
    visible: boolean;
    editId?: string;
    initialType: TransactionType;
    initialDateKey?: string;
  }>({
    visible: false,
    initialType: 'expense',
  });
  const modalHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
    };
  }, []);

  const toggleColumnCollapse = useCallback((colType: TransactionType) => {
    setCollapsedCols((prev) => {
      const next = new Set(prev);
      if (next.has(colType)) next.delete(colType);
      else next.add(colType);
      return next;
    });
  }, []);

  const { colTypeW, colBalW } = useMemo(() => {
    if (viewportW <= 0 || viewportW >= 1074) {
      return { colTypeW: COL_TYPE_W, colBalW: COL_BAL_W };
    }
    const available = Math.max(600, viewportW - 32) - COL_DAY_W - 2;
    const defaultFlexTotal = COLUMNS.length * COL_TYPE_W + COL_BAL_W;
    const scale = Math.min(1, available / defaultFlexTotal);
    return {
      colTypeW: Math.floor(COL_TYPE_W * scale),
      colBalW: Math.floor(COL_BAL_W * scale),
    };
  }, [viewportW]);

  const monthCardWidth = useMemo(() => {
    let metricTotal = 0;
    for (const col of COLUMNS) {
      metricTotal += collapsedCols.has(col.type) ? COL_TYPE_COLLAPSED_W : colTypeW;
    }
    return COL_DAY_W + metricTotal + colBalW + 2;
  }, [collapsedCols, colTypeW, colBalW]);

  const monthStride = monthCardWidth + MONTH_GAP;

  const horizontalScrollRef = useRef<ScrollView>(null);
  const todayMonthScrollRef = useRef<ScrollView>(null);
  const scrollXRef = useRef(0);
  const viewportWRef = useRef(0);
  const contentWRef = useRef(0);
  const pendingScrollRef = useRef<{ instantX: number; targetX: number } | null>(null);
  const yearGlideDirRef = useRef<-1 | 0 | 1>(0);
  const [yearGlideKey, setYearGlideKey] = useState(0);

  const rangeStart = useMemo(() => startOfMonth(startMonth), [startMonth]);
  const rangeEnd = useMemo(
    () => endOfMonth(addMonths(rangeStart, monthsCount - 1)),
    [rangeStart, monthsCount],
  );

  const scrollToX = useCallback((x: number, animated: boolean) => {
    const scroller = horizontalScrollRef.current as WebScrollableView | null;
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

  const scrollVerticalToToday = useCallback((todayRowIndex: number, animated: boolean) => {
    if (todayRowIndex < 0) return;
    const targetY = Math.max(0, (todayRowIndex - 4) * ROW_HEIGHT);
    const vScroller = todayMonthScrollRef.current as WebScrollableView | null;
    if (!vScroller) return;
    if (!animated && Platform.OS === 'web') {
      const node = vScroller.getScrollableNode?.();
      if (node) {
        node.scrollTop = targetY;
        return;
      }
    }
    vScroller.scrollTo?.({ y: targetY, animated });
  }, []);

  const handleStepMonth = useCallback(
    (delta: -1 | 1) => {
      const fallbackContentW = monthsCount * monthStride + 32;
      const effectiveContentW = contentWRef.current > 0 ? contentWRef.current : fallbackContentW;
      const maxScroll = Math.max(0, effectiveContentW - viewportWRef.current);
      const step = computeHorizontalMonthStep(
        scrollXRef.current,
        maxScroll,
        monthStride,
        delta,
      );
      if (step.action === 'scroll') {
        scrollXRef.current = step.targetX;
        const targetIdx = Math.max(
          0,
          Math.min(monthsCount - 1, Math.floor(step.targetX / monthStride)),
        );
        setVisibleMonthIdx((prev) => (prev === targetIdx ? prev : targetIdx));
        scrollToX(step.targetX, true);
      } else if (step.monthDelta) {
        pendingScrollRef.current = {
          instantX: step.instantX ?? 0,
          targetX: step.targetX,
        };
        onShiftMonths(step.monthDelta);
      }
    },
    [monthsCount, monthStride, onShiftMonths, scrollToX],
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

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.key || e.isComposing) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        drawerState.visible ||
        movementModalState.visible ||
        periodModalOpen ||
        isAnyWebModalOpen()
      ) {
        return;
      }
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
  }, [handleStepMonth, drawerState.visible, movementModalState.visible, periodModalOpen]);

  const zeroCurrency = useMemo(() => formatMoney(0, language), [formatMoney, language]);

  const monthBlocks = useMemo<MonthBlock[]>(() => {
    const ledger = computeDailyLedger({
      transactions,
      creditCards,
      startDate: rangeStart,
      endDate: rangeEnd,
      dailyAllowance: dailyPredictionValue,
    });
    const dayByKey = new Map(ledger.days.map((d) => [d.dateKey, d]));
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

      let todayRowIndex = -1;

      const rows: MonthDayRow[] = days.map((date, rowIdx) => {
        const dateKey = toDateKey(date);
        const ledgerDay = dayByKey.get(dateKey);
        const dayTxs = ledgerDay?.transactions ?? [];
        const isTodayRow = isToday(date);
        if (isTodayRow) todayRowIndex = rowIdx;

        const totals: Record<TransactionType, number> = {
          income: 0,
          expense: 0,
          daily: 0,
          savings: 0,
          credit: 0,
        };

        for (const tx of dayTxs) {
          totals[tx.type] += Number(tx.amount) || 0;
        }

        const isVirtualDaily = ledgerDay?.isVirtualDaily ?? false;
        if (isVirtualDaily) {
          totals.daily = ledgerDay?.virtualDailyAmount ?? dailyPredictionValue;
        }

        const formattedTotals: Record<TransactionType, string> = {
          income: totals.income === 0 ? zeroCurrency : formatMoney(totals.income, language),
          expense: totals.expense === 0 ? zeroCurrency : formatMoney(totals.expense, language),
          daily: totals.daily === 0 ? zeroCurrency : formatMoney(totals.daily, language),
          savings: totals.savings === 0 ? zeroCurrency : formatMoney(totals.savings, language),
          credit: totals.credit === 0 ? zeroCurrency : formatMoney(totals.credit, language),
        };

        for (const col of COLUMNS) {
          columnSums[col.type] += totals[col.type];
        }

        const roundedBalance = ledgerDay?.balance ?? ledger.openingBalance;
        const formattedBalance =
          roundedBalance === 0 ? zeroCurrency : formatMoney(roundedBalance, language);

        return {
          date,
          dayNumber: date.getDate(),
          dateKey,
          isTodayRow,
          isWeekendRow: isWeekend(date),
          totals,
          formattedTotals,
          isVirtualDaily,
          balance: roundedBalance,
          formattedBalance,
          semaphore: getBalanceSemaphore(roundedBalance, isDark, colorScheme),
          isChecked: checkedDates.has(dateKey),
        };
      });

      const formattedColumnSums: Record<TransactionType, string> = {
        income:
          columnSums.income === 0 ? zeroCurrency : formatMoney(columnSums.income, language),
        expense:
          columnSums.expense === 0 ? zeroCurrency : formatMoney(columnSums.expense, language),
        daily: columnSums.daily === 0 ? zeroCurrency : formatMoney(columnSums.daily, language),
        savings:
          columnSums.savings === 0 ? zeroCurrency : formatMoney(columnSums.savings, language),
        credit:
          columnSums.credit === 0 ? zeroCurrency : formatMoney(columnSums.credit, language),
      };

      const rawMonth = formatMonthLong(mDate, language);
      const monthLong = rawMonth.charAt(0).toUpperCase() + rawMonth.slice(1);
      const title = isPt
        ? `${monthLong} de ${mDate.getFullYear()}`
        : `${monthLong} ${mDate.getFullYear()}`;
      blocks.push({
        year: mDate.getFullYear(),
        month: mDate.getMonth(),
        monthDate: mStart,
        title,
        todayRowIndex,
        rows,
        columnSums,
        formattedColumnSums,
      });
    }

    return blocks;
  }, [
    transactions,
    creditCards,
    rangeStart,
    rangeEnd,
    monthsCount,
    dailyPredictionValue,
    checkedDates,
    language,
    isPt,
    isDark,
    colorScheme,
    zeroCurrency,
    formatMoney,
  ]);

  const todayMonthIndex = useMemo(
    () => monthBlocks.findIndex((b) => b.todayRowIndex >= 0),
    [monthBlocks],
  );
  const todayRowIdx = todayMonthIndex >= 0 ? monthBlocks[todayMonthIndex].todayRowIndex : -1;

  // Position today's row comfortably in view on initial mount when today is past row 6
  const didInitialVerticalScrollRef = useRef(false);
  useEffect(() => {
    if (didInitialVerticalScrollRef.current) return;
    if (todayMonthIndex >= 0 && todayRowIdx >= 6) {
      didInitialVerticalScrollRef.current = true;
      scrollVerticalToToday(todayRowIdx, false);
    }
  }, [todayMonthIndex, todayRowIdx, scrollVerticalToToday]);

  // Coordinated horizontal + vertical scroll for rangeStart shifts and `ir pra hoje`
  const prevRangeStartMsRef = useRef(rangeStart.getTime());
  const prevJumpTodayTickRef = useRef(jumpTodayTick);
  useLayoutEffect(() => {
    const jumpChanged = jumpTodayTick !== prevJumpTodayTickRef.current;
    const rangeChanged = rangeStart.getTime() !== prevRangeStartMsRef.current;
    prevJumpTodayTickRef.current = jumpTodayTick;
    prevRangeStartMsRef.current = rangeStart.getTime();

    if (jumpChanged && jumpTodayTick > 0) {
      pendingScrollRef.current = null;
      setPeriodPreset('current_plus_11');
      const targetMonthIdx = todayMonthIndex >= 0 ? todayMonthIndex : 0;
      const targetX = targetMonthIdx * monthStride;
      setVisibleMonthIdx(targetMonthIdx);
      scrollXRef.current = targetX;
      scrollToX(targetX, true);
      if (todayRowIdx >= 0) {
        if (typeof requestAnimationFrame !== 'undefined') {
          requestAnimationFrame(() => scrollVerticalToToday(todayRowIdx, true));
        } else {
          scrollVerticalToToday(todayRowIdx, true);
        }
      }
      return;
    }

    if (!rangeChanged) return;

    const pending = pendingScrollRef.current;
    if (pending) {
      pendingScrollRef.current = null;
      const targetIdx = Math.max(
        0,
        Math.min(monthsCount - 1, Math.floor(pending.targetX / monthStride)),
      );
      setVisibleMonthIdx(targetIdx);
      scrollToX(pending.instantX, false);
      scrollXRef.current = pending.targetX;
      if (typeof requestAnimationFrame !== 'undefined') {
        requestAnimationFrame(() => scrollToX(pending.targetX, true));
      } else {
        scrollToX(pending.targetX, true);
      }
    } else {
      setVisibleMonthIdx(0);
      scrollXRef.current = 0;
      scrollToX(0, true);
    }
  }, [
    rangeStart,
    jumpTodayTick,
    monthsCount,
    monthStride,
    todayMonthIndex,
    todayRowIdx,
    scrollToX,
    scrollVerticalToToday,
  ]);

  const rangeLabel = useMemo(() => {
    const fmt = (d: Date) => {
      const m = formatMonthShort(d, language).split('/')[0].toLowerCase();
      return `${m}/${d.getFullYear()}`;
    };
    return `${fmt(rangeStart)} - ${fmt(rangeEnd)}`;
  }, [rangeStart, rangeEnd, language]);

  const handleOpenCellDrawer = useCallback((colType: TransactionType, date: Date) => {
    setHasOpenedDrawer(true);
    setDrawerState({
      visible: true,
      date,
      mode: 'day',
      filter: colType,
    });
  }, []);

  const handleOpenBalanceDrawer = useCallback((date: Date) => {
    setHasOpenedDrawer(true);
    setDrawerState({
      visible: true,
      date,
      mode: 'day',
      filter: 'all',
    });
  }, []);

  const handleOpenMonthFooterDrawer = useCallback(
    (colType: TransactionType, monthDate: Date) => {
      setHasOpenedDrawer(true);
      setDrawerState({
        visible: true,
        date: monthDate,
        mode: 'month',
        filter: colType,
      });
    },
    [],
  );

  const handleQuickAdd = useCallback((colType: TransactionType, date: Date) => {
    setHasOpenedMovement(true);
    setMovementModalState({
      visible: true,
      editId: undefined,
      initialType: colType,
      initialDateKey: toDateKey(date),
    });
  }, []);

  const handleApplyPreset = (preset: PeriodPreset) => {
    setPeriodPreset(preset);
    setPeriodModalOpen(false);
    const now = new Date();
    let nextStart = startOfMonth(now);
    if (preset === 'prev_plus_11') {
      nextStart = addMonths(startOfMonth(now), -1);
    } else if (preset === 'current_year') {
      nextStart = new Date(now.getFullYear(), 0, 1);
    }
    if (onSelectStartMonth) {
      onSelectStartMonth(nextStart);
    } else {
      const diffMonths =
        (nextStart.getFullYear() - rangeStart.getFullYear()) * 12 +
        (nextStart.getMonth() - rangeStart.getMonth());
      if (diffMonths !== 0) onShiftMonths(diffMonths);
    }
  };

  const dayHeaderLabel = t('ledger.day');
  const balancesHeaderLabel = t('ledger.balances');

  const handleOpenUpcomingTransaction = useCallback((sourceId: string) => {
    setHasOpenedMovement(true);
    setMovementModalState({
      visible: true,
      editId: sourceId,
      initialType: 'expense',
    });
  }, []);

  const handleOpenUpcomingCard = useCallback(
    (cardId: string) => {
      onPressUpcomingCard?.(cardId);
    },
    [onPressUpcomingCard],
  );

  return (
    <View style={[styles.root, { backgroundColor: colors.bg }]}>
      {/* Desktop Top Bar (56px) */}
      <View style={[styles.topBar, { borderBottomColor: colors.border }]}>
        <Text style={[styles.pageTitle, { color: colors.textPrimary }]} numberOfLines={1}>
          {t('tabs.ledger')}
        </Text>

        <View style={styles.rangeNav}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPt ? 'Ano anterior' : 'Previous year'}
            onPress={() => handleShiftYear(-12)}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.navIconBtn,
              {
                backgroundColor: pressed || hovered ? colors.surface : 'transparent',
                opacity: pressed ? 0.78 : 1,
              },
            ]}
            hitSlop={8}
          >
            <ChevronsLeft size={17} color={colors.textPrimary} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPt ? 'Mês anterior' : 'Previous month'}
            onPress={() => handleStepMonth(-1)}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.navCircleBtn,
              {
                backgroundColor: pressed || hovered ? colors.surface : 'transparent',
                opacity: pressed ? 0.78 : 1,
              },
            ]}
            hitSlop={6}
          >
            <ChevronLeft size={16} color={colors.textPrimary} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPt ? 'Selecionar período' : 'Select period'}
            onPress={() => setPeriodModalOpen(true)}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.rangePill,
              {
                borderColor: hovered ? colors.textMuted : colors.border,
                backgroundColor: colors.surface,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <Text style={[styles.rangePillText, { color: colors.textPrimary }]}>
              {rangeLabel}
            </Text>
            <ChevronDown size={14} color={colors.textSecondary} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPt ? 'Próximo mês' : 'Next month'}
            onPress={() => handleStepMonth(1)}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.navCircleBtn,
              {
                backgroundColor: pressed || hovered ? colors.surface : 'transparent',
                opacity: pressed ? 0.78 : 1,
              },
            ]}
            hitSlop={6}
          >
            <ChevronRight size={16} color={colors.textPrimary} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isPt ? 'Próximo ano' : 'Next year'}
            onPress={() => handleShiftYear(12)}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.navIconBtn,
              {
                backgroundColor: pressed || hovered ? colors.surface : 'transparent',
                opacity: pressed ? 0.78 : 1,
              },
            ]}
            hitSlop={8}
          >
            <ChevronsRight size={17} color={colors.textPrimary} />
          </Pressable>
        </View>

        <View style={styles.rightSpacer} />
      </View>

      {upcomingBillsSummary && (
        <UpcomingBillsStrip
          summary={upcomingBillsSummary}
          onPressTransaction={handleOpenUpcomingTransaction}
          onPressCard={handleOpenUpcomingCard}
          onMarkPaid={onMarkUpcomingBillPaid}
          isDesktop
        />
      )}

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
            const x = e.nativeEvent.contentOffset.x;
            scrollXRef.current = x;
            const nextIdx = Math.max(
              0,
              Math.min(monthsCount - 1, Math.floor(x / monthStride)),
            );
            setVisibleMonthIdx((prev) => (prev === nextIdx ? prev : nextIdx));
          }}
          onLayout={(e) => {
            const w = e.nativeEvent.layout.width;
            viewportWRef.current = w;
            setViewportW((prev) => (Math.abs(prev - w) < 1 ? prev : w));
          }}
          onContentSizeChange={(w) => {
            contentWRef.current = w;
          }}
        >
          {monthBlocks.map((block, idx) => {
            const isRendered = shouldMountMonthBody(idx, visibleMonthIdx, todayMonthIndex);
            return (
              <MonthCard
                key={`${block.year}-${block.month}`}
                block={block}
                isRendered={isRendered}
                monthCardWidth={monthCardWidth}
                colTypeW={colTypeW}
                colBalW={colBalW}
                collapsedCols={collapsedCols}
                colors={colors}
                isDark={isDark}
                isPt={isPt}
                dayHeaderLabel={dayHeaderLabel}
                balancesHeaderLabel={balancesHeaderLabel}
                bodyScrollRef={idx === todayMonthIndex ? todayMonthScrollRef : undefined}
                onToggleColumnCollapse={toggleColumnCollapse}
                onToggleCheckIn={onToggleCheckIn}
                onOpenCellDrawer={handleOpenCellDrawer}
                onOpenBalanceDrawer={handleOpenBalanceDrawer}
                onOpenMonthFooterDrawer={handleOpenMonthFooterDrawer}
                onQuickAdd={handleQuickAdd}
              />
            );
          })}
        </ScrollView>
      </FadeSlideIn>

      {/* Period Preset Selector Modal (`mostrar`) */}
      <ResponsiveModal
        visible={periodModalOpen}
        onClose={() => setPeriodModalOpen(false)}
        maxWidth={280}
        sheetStyle={{ borderRadius: 16 }}
      >
        <View style={styles.periodBody}>
          <Text style={[styles.periodHeader, { color: colors.textMuted }]}>
            {isPt ? 'Período' : 'Period'}
          </Text>
          {(
            [
              {
                key: 'current_plus_11',
                pt: 'Mês atual + 11 meses',
                en: 'Current month + 11 months',
              },
              {
                key: 'prev_plus_11',
                pt: 'Mês anterior + 11 meses',
                en: 'Previous month + 11 months',
              },
              {
                key: 'current_year',
                pt: 'Ano atual',
                en: 'Current year',
              },
            ] as { key: PeriodPreset; pt: string; en: string }[]
          ).map((opt) => {
            const isSelected = periodPreset === opt.key;
            const optLabel = isPt ? opt.pt : opt.en;
            return (
              <Pressable
                key={opt.key}
                onPress={() => handleApplyPreset(opt.key)}
                accessibilityRole="button"
                accessibilityLabel={optLabel}
                accessibilityState={{ selected: isSelected }}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.periodOption,
                  {
                    backgroundColor: pressed || hovered ? colors.surface : 'transparent',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.periodOptionText,
                    {
                      color: isSelected ? colors.brandText : colors.textPrimary,
                      fontWeight: isSelected ? '700' : '500',
                    },
                  ]}
                >
                  {optLabel}
                </Text>
                {isSelected && <Check size={16} color={colors.brandText} />}
              </Pressable>
            );
          })}
        </View>
      </ResponsiveModal>

      {/* Right-Side Slide-Over Movements Drawer (lazy-mounted on first open) */}
      {(hasOpenedDrawer || drawerState.visible) && (
        <BalanceMovementsDrawer
          visible={drawerState.visible}
          onClose={() => setDrawerState((prev) => ({ ...prev, visible: false }))}
          date={drawerState.date}
          mode={drawerState.mode}
          initialFilter={drawerState.filter}
          dailyPredictionValue={dailyPredictionValue}
          onAddMovement={(addType, dKey) => {
            setDrawerState((prev) => ({ ...prev, visible: false }));
            const openModal = () => {
              setHasOpenedMovement(true);
              setMovementModalState({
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
            setDrawerState((prev) => ({ ...prev, visible: false }));
            const openModal = () => {
              setHasOpenedMovement(true);
              setMovementModalState({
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
      )}

      {/* Inline Centered Add / Edit Movement Modal (lazy-mounted on first open) */}
      {(hasOpenedMovement || movementModalState.visible) && (
        <MovementModal
          visible={movementModalState.visible}
          onClose={() => setMovementModalState((prev) => ({ ...prev, visible: false }))}
          editId={movementModalState.editId}
          initialType={movementModalState.initialType}
          initialDateKey={movementModalState.initialDateKey}
          onOpenEdit={(newId) => {
            setHasOpenedMovement(true);
            setMovementModalState({
              visible: true,
              editId: newId,
              initialType: 'expense',
            });
          }}
        />
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1 },
  topBar: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    gap: 12,
    borderBottomWidth: 1,
  },
  pageTitle: { fontSize: 20, fontWeight: '700', flex: 1, minWidth: 0 },
  rangeNav: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  rightSpacer: { flex: 1, minWidth: 0 },
  navIconBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  navCircleBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangePill: {
    height: 30,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rangePillText: { fontSize: 13, fontWeight: '700' },
  horizontalViewport: { flex: 1 },
  horizontalContent: {
    paddingHorizontal: 16,
    paddingBottom: 16,
    paddingTop: 8,
    gap: MONTH_GAP,
    alignItems: 'stretch',
  },
  monthWrapper: { flexDirection: 'column' },
  monthTitleRow: {
    height: 40,
    justifyContent: 'center',
  },
  monthTitle: { fontSize: 16, fontWeight: '700' },
  monthCard: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
  },
  tableHeader: {
    flexDirection: 'row',
    minHeight: 41,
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
    paddingHorizontal: 12,
    borderRightWidth: 1,
  },
  collapsedHeaderCell: {
    width: COL_TYPE_COLLAPSED_W,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
  },
  balanceHeaderCell: {
    width: COL_BAL_W,
    height: '100%',
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  headerLabel: { fontSize: 13, fontWeight: '700' },
  monthBodyScroll: { flex: 1 },
  dataRow: {
    flexDirection: 'row',
    height: ROW_HEIGHT,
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
  dayNum: { fontSize: 13, fontWeight: '700' },
  checkRibbon: {
    position: 'absolute',
    top: 3,
    right: 3,
  },
  checkDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  typeCell: {
    width: COL_TYPE_W,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingRight: 12,
    paddingLeft: 10,
    borderRightWidth: 1,
  },
  collapsedTypeCell: {
    width: COL_TYPE_COLLAPSED_W,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
  },
  iconSlot: {
    width: 26,
    height: 26,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickAddZone: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  placeholderCircle: {
    width: 22,
    height: 22,
    borderRadius: 7,
  },
  placeholderCircleSmall: {
    width: 14,
    height: 14,
    borderRadius: 5,
  },
  cellValue: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  balanceCell: {
    width: COL_BAL_W,
    height: '100%',
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  balanceValue: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  tableFooter: {
    flexDirection: 'row',
    height: 41,
    borderTopWidth: 1,
    alignItems: 'center',
  },
  footerTypeCell: {
    width: COL_TYPE_W,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    borderRightWidth: 1,
  },
  footerValue: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  periodBody: {
    padding: 16,
    gap: 4,
  },
  periodHeader: {
    fontSize: 12,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingBottom: 6,
  },
  periodOption: {
    minHeight: 40,
    paddingHorizontal: 8,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  periodOptionText: {
    fontSize: 14,
  },
});
