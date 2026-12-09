import React, { useCallback, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type PressableStateCallbackType,
} from 'react-native';
import Svg, { Line, Path, Rect } from 'react-native-svg';
import { BarChart3, ChevronRight } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { parseDateKey } from '../../utils/dateKey';
import { formatCurrency, formatMonthShort } from '../../utils/format';
import {
  buildStackedBarLayout,
  formatCompactAxisValue,
  formatComparisonMonthA11yLabel,
  type ComparisonSeriesKey,
  type SixMonthComparisonResult,
} from '../../utils/spendingCharts';

export interface SixMonthComparisonChartProps {
  data: SixMonthComparisonResult;
  /** Currently viewed month key (YYYY-MM) from PerformanceScreen */
  activeMonthKey: string;
  onSelectMonth?: (date: Date) => void;
}

const PLOT_HEIGHT = 164;
const PLOT_TOP_HEADROOM = 4;
const BAR_CORNER_RADIUS = 4;

function interpolate(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    out = out.replace(`{${key}}`, value);
  }
  return out;
}

function topRoundedRectPath(x: number, y: number, w: number, h: number, radius: number): string {
  if (w <= 0 || h <= 0) return '';
  const r = Math.min(radius, w / 2, h);
  const right = x + w;
  const bottom = y + h;
  return [
    `M ${x} ${bottom}`,
    `L ${x} ${y + r}`,
    `Q ${x} ${y} ${x + r} ${y}`,
    `L ${right - r} ${y}`,
    `Q ${right} ${y} ${right} ${y + r}`,
    `L ${right} ${bottom}`,
    'Z',
  ].join(' ');
}

function formatMonthTitle(startDateKey: string, language: 'pt' | 'en'): string {
  const date = parseDateKey(startDateKey);
  const shortMonth = formatMonthShort(date, language).split('/')[0];
  return `${shortMonth}/${date.getFullYear()}`;
}

export const SixMonthComparisonChart: React.FC<SixMonthComparisonChartProps> = ({
  data,
  activeMonthKey,
  onSelectMonth,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { width: windowWidth } = useWindowDimensions();

  const [selectedMonthKey, setSelectedMonthKey] = useState<string | null>(null);
  const [hiddenSeries, setHiddenSeries] = useState<Set<ComparisonSeriesKey>>(() => new Set());
  const [plotWidth, setPlotWidth] = useState(280);
  const effectivePlotWidth = Math.min(plotWidth, Math.max(180, Math.round(windowWidth - 110)));
  const nativeA11yHide =
    Platform.OS !== 'web'
      ? {
          accessibilityElementsHidden: true,
          importantForAccessibility: 'no-hide-descendants' as const,
        }
      : {};

  const seriesColors = useMemo(
    () => ({
      income: isDark ? colors.greenDark : colors.green,
      expense: isDark ? colors.redDark : colors.red,
      daily: isDark ? colors.pinkDark : colors.pink,
      credit: isDark ? colors.purpleDark : colors.purple,
    }),
    [colors, isDark],
  );

  const legendItems = useMemo(
    () =>
      [
        { key: 'income' as const, label: t('charts.series_income'), color: seriesColors.income },
        { key: 'expense' as const, label: t('charts.series_expense'), color: seriesColors.expense },
        { key: 'daily' as const, label: t('charts.series_daily'), color: seriesColors.daily },
        { key: 'credit' as const, label: t('charts.series_credit'), color: seriesColors.credit },
      ] as const,
    [seriesColors, t],
  );

  const handleToggleSeries = useCallback((seriesKey: ComparisonSeriesKey) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(seriesKey)) {
        next.delete(seriesKey);
      } else {
        next.add(seriesKey);
        if (next.size >= 4) {
          // Never allow all 4 series to disappear; reset to showing all.
          next.clear();
        }
      }
      return next;
    });
  }, []);

  const handlePlotLayout = useCallback((event: LayoutChangeEvent) => {
    const nextWidth = Math.max(180, Math.round(event.nativeEvent.layout.width));
    setPlotWidth((prev) => (prev === nextWidth ? prev : nextWidth));
  }, []);

  // Derive effective selected month synchronously (no useEffect calling setState).
  const fallbackPoint = data.months[data.months.length - 1] ?? null;
  const selectedPoint =
    (selectedMonthKey ? data.months.find((m) => m.monthKey === selectedMonthKey) : undefined) ??
    fallbackPoint;
  const effectiveSelectedKey = selectedPoint?.monthKey ?? '';

  const layout = useMemo(
    () => buildStackedBarLayout(data.months, hiddenSeries, effectivePlotWidth, PLOT_HEIGHT),
    [data.months, hiddenSeries, effectivePlotWidth],
  );

  const rangeBadge = useMemo(() => {
    if (data.months.length === 0) return '';
    const first = formatMonthShort(parseDateKey(data.months[0].startDateKey), language);
    const last = formatMonthShort(
      parseDateKey(data.months[data.months.length - 1].startDateKey),
      language,
    );
    return `${first} – ${last}`;
  }, [data.months, language]);

  if (!data.hasActivity) {
    return (
      <View style={styles.sectionWrapper}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('charts.six_month_title')}
        </Text>
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: colors.cardBg, borderColor: colors.border },
          ]}
        >
          <View style={styles.emptyHeader}>
            <View style={[styles.emptyIconBadge, { backgroundColor: colors.brandSoft }]}>
              <BarChart3 size={16} color={colors.brandText} />
            </View>
            <View style={styles.emptyTextCol}>
              <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                {t('charts.empty_title')}
              </Text>
              <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
                {t('charts.empty_body')}
              </Text>
            </View>
          </View>
        </View>
      </View>
    );
  }

  const usableHeight = PLOT_HEIGHT - PLOT_TOP_HEADROOM;
  const netPositive = (selectedPoint?.net ?? 0) >= 0;
  const netColor = netPositive ? seriesColors.income : seriesColors.expense;
  const canJumpToMonth =
    Boolean(onSelectMonth) && Boolean(selectedPoint) && effectiveSelectedKey !== activeMonthKey;

  return (
    <View style={styles.sectionWrapper}>
      <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
        {t('charts.six_month_title')}
      </Text>

      <View
        style={[
          styles.chartCard,
          { backgroundColor: colors.cardBg, borderColor: colors.border },
        ]}
      >
        {/* Header Row */}
        <View style={styles.cardHeaderRow}>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]} numberOfLines={1}>
            {t('charts.six_month_subtitle')}
          </Text>
          {rangeBadge.length > 0 && (
            <View style={[styles.rangePill, { backgroundColor: colors.surface }]}>
              <Text style={[styles.rangePillText, { color: colors.textSecondary }]}>
                {rangeBadge}
              </Text>
            </View>
          )}
        </View>

        {/* Interactive Legend Pills */}
        <View style={styles.legendRow}>
          {legendItems.map((item) => {
            const isVisible = !hiddenSeries.has(item.key);
            return (
              <Pressable
                key={item.key}
                onPress={() => handleToggleSeries(item.key)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: isVisible }}
                accessibilityLabel={interpolate(t('charts.a11y_toggle_series'), {
                  series: item.label,
                })}
                style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                  styles.legendPill,
                  {
                    backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                    borderColor: isVisible ? colors.border : colors.cellBorder,
                    opacity: isVisible ? 1 : 0.45,
                  },
                ]}
              >
                <View style={[styles.legendDot, { backgroundColor: item.color }]} />
                <Text style={[styles.legendText, { color: colors.textSecondary }]}>
                  {item.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Chart Area: Left Y-Axis + SVG Plot + Overlay Interactive Columns */}
        <View
          style={styles.plotRow}
          accessibilityLabel={t('charts.a11y_bar_chart')}
        >
          {/* Left Y-axis labels */}
          <View style={styles.yAxisColumn} {...nativeA11yHide}>
            {layout.yAxisTicks.map((tick) => {
              const ratio = layout.axisMax > 0 ? tick / layout.axisMax : 0;
              const yPos = PLOT_HEIGHT - ratio * usableHeight;
              const clampedTop = Math.max(0, Math.min(PLOT_HEIGHT - 12, yPos - 6));
              return (
                <Text
                  key={tick}
                  style={[
                    styles.yAxisLabel,
                    {
                      color: colors.textMuted,
                      top: clampedTop,
                    },
                  ]}
                  numberOfLines={1}
                >
                  {formatCompactAxisValue(tick, language)}
                </Text>
              );
            })}
          </View>

          {/* Plot Canvas + X-axis + Full-Height Hit Targets */}
          <View style={styles.canvasColumn}>
            <View style={styles.svgContainer} onLayout={handlePlotLayout}>
              <Svg
                width={effectivePlotWidth}
                height={PLOT_HEIGHT}
                viewBox={`0 0 ${effectivePlotWidth} ${PLOT_HEIGHT}`}
                {...nativeA11yHide}
              >
                {/* Horizontal gridlines */}
                {layout.yAxisTicks.map((tick) => {
                  const ratio = layout.axisMax > 0 ? tick / layout.axisMax : 0;
                  const yPos = Math.round((PLOT_HEIGHT - ratio * usableHeight) * 100) / 100;
                  const isBaseline = tick === 0;
                  return (
                    <Line
                      key={tick}
                      x1={0}
                      y1={isBaseline ? PLOT_HEIGHT - 0.5 : yPos}
                      x2={plotWidth}
                      y2={isBaseline ? PLOT_HEIGHT - 0.5 : yPos}
                      stroke={isBaseline ? colors.border : colors.cellBorder}
                      strokeWidth={1}
                      strokeDasharray={isBaseline ? undefined : '3,3'}
                    />
                  );
                })}

                {/* Selected column subtle tint band */}
                {layout.columns.map((col) => {
                  if (col.monthKey !== effectiveSelectedKey) return null;
                  return (
                    <Rect
                      key={`sel_${col.monthKey}`}
                      x={col.x + 2}
                      y={0}
                      width={Math.max(0, col.width - 4)}
                      height={PLOT_HEIGHT}
                      rx={8}
                      fill={colors.brandSoft}
                    />
                  );
                })}

                {/* Paired Income & Stacked Spending Bars */}
                {layout.columns.map((col) => {
                  const isSelected = col.monthKey === effectiveSelectedKey;
                  const barOpacity = isSelected ? 1 : 0.86;
                  return (
                    <React.Fragment key={col.monthKey}>
                      {col.incomeRect && (
                        <Path
                          d={topRoundedRectPath(
                            col.incomeRect.x,
                            col.incomeRect.y,
                            col.incomeRect.width,
                            col.incomeRect.height,
                            BAR_CORNER_RADIUS,
                          )}
                          fill={seriesColors.income}
                          opacity={barOpacity}
                        />
                      )}

                      {col.spendingSegments.map((seg) =>
                        seg.isTopSegment ? (
                          <Path
                            key={`${col.monthKey}_${seg.series}`}
                            d={topRoundedRectPath(
                              seg.x,
                              seg.y,
                              seg.width,
                              seg.height,
                              BAR_CORNER_RADIUS,
                            )}
                            fill={seriesColors[seg.series]}
                            opacity={barOpacity}
                          />
                        ) : (
                          <Rect
                            key={`${col.monthKey}_${seg.series}`}
                            x={seg.x}
                            y={seg.y}
                            width={seg.width}
                            height={seg.height}
                            fill={seriesColors[seg.series]}
                            opacity={barOpacity}
                          />
                        ),
                      )}
                    </React.Fragment>
                  );
                })}
              </Svg>
            </View>

            {/* X-axis month labels */}
            <View style={styles.xAxisRow} {...nativeA11yHide}>
              {data.months.map((point) => {
                const isSelected = point.monthKey === effectiveSelectedKey;
                const shortLabel = formatMonthShort(
                  parseDateKey(point.startDateKey),
                  language,
                ).split('/')[0];
                return (
                  <View key={point.monthKey} style={styles.xAxisCell}>
                    <Text
                      style={[
                        styles.xAxisLabel,
                        {
                          color: isSelected ? colors.textPrimary : colors.textMuted,
                          fontWeight: isSelected ? '700' : '500',
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {shortLabel}
                    </Text>
                  </View>
                );
              })}
            </View>

            {/* Full-height interactive month hit-target columns */}
            <View style={styles.overlayHitRow}>
              {data.months.map((point) => {
                const isSelected = point.monthKey === effectiveSelectedKey;
                return (
                  <Pressable
                    key={point.monthKey}
                    onPress={() => setSelectedMonthKey(point.monthKey)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isSelected }}
                    accessibilityLabel={formatComparisonMonthA11yLabel({
                      point,
                      language,
                      isSelected,
                    })}
                    style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                      styles.hitColumn,
                      !isSelected && (hovered || pressed) && {
                        backgroundColor: colors.surface,
                        opacity: 0.35,
                      },
                    ]}
                  />
                );
              })}
            </View>
          </View>
        </View>

        {/* Inline Selected-Month Breakdown Inspector */}
        {selectedPoint && (
          <View
            style={[
              styles.inspectorBox,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={styles.inspectorHeader}>
              <View style={styles.inspectorTitleRow}>
                <Text style={[styles.inspectorMonth, { color: colors.textPrimary }]}>
                  {formatMonthTitle(selectedPoint.startDateKey, language)}
                </Text>
                <View
                  style={[
                    styles.netPill,
                    { backgroundColor: colors.cardBg, borderColor: colors.border },
                  ]}
                >
                  <Text style={[styles.netPillText, { color: netColor }]}>
                    {selectedPoint.net > 0 ? '+' : ''}
                    {formatCurrency(selectedPoint.net, language)}
                  </Text>
                </View>
              </View>

              {canJumpToMonth && (
                <Pressable
                  onPress={() => {
                    const targetDate = parseDateKey(selectedPoint.startDateKey);
                    setSelectedMonthKey(null);
                    onSelectMonth?.(targetDate);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={interpolate(t('charts.a11y_view_month'), {
                    month: formatMonthTitle(selectedPoint.startDateKey, language),
                  })}
                  style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                    styles.jumpMonthBtn,
                    {
                      backgroundColor: colors.brandSoft,
                      opacity: pressed ? 0.78 : hovered ? 0.92 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.jumpMonthText, { color: colors.brandText }]}>
                    {t('charts.view_month')}
                  </Text>
                  <ChevronRight size={13} color={colors.brandText} />
                </Pressable>
              )}
            </View>

            <View style={styles.inspectorGrid}>
              {legendItems.map((item) => {
                const isHidden = hiddenSeries.has(item.key);
                const val = selectedPoint[item.key];
                return (
                  <View
                    key={item.key}
                    style={[styles.inspectorCell, { opacity: isHidden ? 0.5 : 1 }]}
                  >
                    <View style={styles.inspectorCellLabelRow}>
                      <View style={[styles.legendDot, { backgroundColor: item.color }]} />
                      <Text
                        style={[styles.inspectorCellLabel, { color: colors.textSecondary }]}
                        numberOfLines={1}
                      >
                        {item.label}
                      </Text>
                    </View>
                    <Text
                      style={[styles.inspectorCellValue, { color: colors.textPrimary }]}
                      numberOfLines={1}
                    >
                      {formatCurrency(val, language)}
                    </Text>
                  </View>
                );
              })}
            </View>

            <View style={[styles.inspectorFooter, { borderTopColor: colors.border }]}>
              <Text style={[styles.inspectorFooterLabel, { color: colors.textMuted }]}>
                {t('charts.total_spending')}
              </Text>
              <Text style={[styles.inspectorFooterValue, { color: colors.textPrimary }]}>
                {formatCurrency(selectedPoint.totalSpending, language)}
              </Text>
            </View>
          </View>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  sectionWrapper: {
    marginTop: 22,
  },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 10,
  },
  emptyCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 16,
  },
  emptyHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  emptyIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  emptyTextCol: {
    flex: 1,
    gap: 3,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 18,
  },
  chartCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 18,
    gap: 14,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  rangePill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    flexShrink: 0,
  },
  rangePillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  legendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  legendPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  legendText: {
    fontSize: 12,
    fontWeight: '600',
  },
  plotRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  yAxisColumn: {
    width: 42,
    height: PLOT_HEIGHT,
    position: 'relative',
  },
  yAxisLabel: {
    position: 'absolute',
    right: 0,
    fontSize: 10,
    fontWeight: '600',
    textAlign: 'right',
    lineHeight: 12,
  },
  canvasColumn: {
    flex: 1,
    position: 'relative',
  },
  svgContainer: {
    width: '100%',
    height: PLOT_HEIGHT,
  },
  xAxisRow: {
    flexDirection: 'row',
    marginTop: 6,
    height: 18,
  },
  xAxisCell: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  xAxisLabel: {
    fontSize: 11,
  },
  overlayHitRow: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
  },
  hitColumn: {
    flex: 1,
    borderRadius: 8,
  },
  inspectorBox: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  inspectorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  inspectorTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  inspectorMonth: {
    fontSize: 14,
    fontWeight: '700',
  },
  netPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  netPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  jumpMonthBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  jumpMonthText: {
    fontSize: 12,
    fontWeight: '700',
  },
  inspectorGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  inspectorCell: {
    flexBasis: '46%',
    flexGrow: 1,
    gap: 2,
  },
  inspectorCellLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  inspectorCellLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  inspectorCellValue: {
    fontSize: 13,
    fontWeight: '700',
  },
  inspectorFooter: {
    borderTopWidth: 1,
    paddingTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  inspectorFooterLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  inspectorFooterValue: {
    fontSize: 13,
    fontWeight: '700',
  },
});
