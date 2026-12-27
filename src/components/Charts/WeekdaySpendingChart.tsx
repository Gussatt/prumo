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
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { CalendarDays } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Transaction } from '../../db/db';
import { formatCurrency, formatMonthShort } from '../../utils/format';
import { formatCompactAxisValue } from '../../utils/spendingCharts';
import {
  computeWeekdayAnalytics,
  formatSharePercent,
  formatWeekdayA11yLabel,
  getWeekdayLongLabel,
  getWeekdayShortLabel,
  type WeekdayIndex,
} from '../../utils/weekdayAnalytics';

export interface WeekdaySpendingChartProps {
  transactions: Transaction[];
  year: number;
  today?: Date;
}

const PLOT_HEIGHT = 148;
const PLOT_TOP_HEADROOM = 12;
const BAR_CORNER_RADIUS = 4;
/** Horizontal chrome on DiarioMedioScreen: content padding (40) + card padding (32) + y-axis (42) + gap (8). */
const PLOT_HORIZONTAL_CHROME = 122;
const MIN_PLOT_WIDTH = 70;
const LIGHT_DAILY_DARKEN_FACTOR = 0.75;
const WEEKDAY_INDICES: readonly WeekdayIndex[] = [0, 1, 2, 3, 4, 5, 6];
const HEATMAP_OPACITIES: Record<0 | 1 | 2 | 3 | 4, number> = {
  0: 0,
  1: 0.24,
  2: 0.48,
  3: 0.72,
  4: 1,
};

function darkenHex(hex: string, factor: number): string {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return hex;
  const raw = match[1];
  const channel = (offset: number) =>
    Math.max(0, Math.min(255, Math.round(parseInt(raw.slice(offset, offset + 2), 16) * factor)))
      .toString(16)
      .padStart(2, '0');
  return `#${channel(0)}${channel(2)}${channel(4)}`;
}

function interpolate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : match,
  );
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

function formatRatioValue(ratio: number, language: 'pt' | 'en'): string {
  const trimmed = ratio.toFixed(2).replace(/\.?0+$/, '');
  return language === 'pt' ? trimmed.replace('.', ',') : trimmed;
}

export const WeekdaySpendingChart: React.FC<WeekdaySpendingChartProps> = ({
  transactions,
  year,
  today,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances } = usePrivacy();
  const { width: windowWidth } = useWindowDimensions();

  const [selectedDay, setSelectedDay] = useState<WeekdayIndex | null>(null);
  const [measuredPlotWidth, setMeasuredPlotWidth] = useState<number | null>(null);

  const maxContainerWidth = windowWidth >= 900 ? 640 : Math.min(windowWidth, 760);
  const estimatedPlotWidth = Math.max(
    MIN_PLOT_WIDTH,
    Math.round(maxContainerWidth - PLOT_HORIZONTAL_CHROME),
  );
  const effectivePlotWidth =
    measuredPlotWidth !== null
      ? Math.min(
          measuredPlotWidth,
          Math.max(MIN_PLOT_WIDTH, Math.round(windowWidth - PLOT_HORIZONTAL_CHROME)),
        )
      : estimatedPlotWidth;

  const nativeA11yHide =
    Platform.OS !== 'web'
      ? {
          accessibilityElementsHidden: true,
          importantForAccessibility: 'no-hide-descendants' as const,
        }
      : {};

  // Darken light-mode daily series slightly (preserving hue) so 0.72/0.86 bars and level-4 cells clear 3:1 contrast across all 5 schemes.
  const dailyColor = isDark ? colors.pinkDark : darkenHex(colors.pink, LIGHT_DAILY_DARKEN_FACTOR);

  const data = useMemo(
    () => computeWeekdayAnalytics({ transactions, year, today }),
    [transactions, year, today],
  );

  const handlePlotLayout = useCallback((event: LayoutChangeEvent) => {
    const rawWidth = event.nativeEvent.layout.width;
    if (!Number.isFinite(rawWidth) || rawWidth <= 0) return;
    const nextWidth = Math.max(MIN_PLOT_WIDTH, Math.round(rawWidth));
    setMeasuredPlotWidth((prev) => (prev === nextWidth ? prev : nextWidth));
  }, []);

  // Synchronous derivation of selected weekday (no useEffect calling setState).
  const effectiveSelectedDay: WeekdayIndex = selectedDay ?? data.peakDayIndex ?? 0;
  const selectedBucket = data.buckets[effectiveSelectedDay] ?? data.buckets[0];

  const monthLabels = useMemo(
    () =>
      data.monthlyRows.map(
        (row) => formatMonthShort(new Date(year, row.monthIndex, 12), language).split('/')[0],
      ),
    [data.monthlyRows, year, language],
  );

  if (!data.hasActivity) {
    return (
      <View style={[styles.emptyCard, { backgroundColor: colors.cardBg }]}>
        <View style={styles.emptyHeader}>
          <View style={[styles.emptyIconBadge, { backgroundColor: colors.brandSoft }]}>
            <CalendarDays size={16} color={colors.brandText} />
          </View>
          <View style={styles.emptyTextCol}>
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {interpolate(t('weekday.empty_title'), { year: String(year) })}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('weekday.empty_body')}
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const usableHeight = PLOT_HEIGHT - PLOT_TOP_HEADROOM;
  const colW = effectivePlotWidth / 7;
  const barW = Math.max(4, Math.min(28, Math.round(colW * 0.56)));

  const weekdayElapsedDays = data.buckets.slice(0, 5).reduce((sum, b) => sum + b.dayCount, 0);
  const weekendElapsedDays = data.buckets.slice(5, 7).reduce((sum, b) => sum + b.dayCount, 0);

  const weekdayAvgText = hideBalances
    ? '•••'
    : formatCurrency(data.weekdayAverage, language);
  const weekendAvgText = hideBalances
    ? '•••'
    : formatCurrency(data.weekendAverage, language);

  const weekdayMetricText =
    weekdayElapsedDays === 0
      ? '—'
      : interpolate(t('weekday.per_day'), { amount: weekdayAvgText });
  const weekendMetricText =
    weekendElapsedDays === 0
      ? '—'
      : interpolate(t('weekday.per_day'), { amount: weekendAvgText });

  const ratioLabel =
    data.weekendToWeekdayRatio !== null
      ? interpolate(t('weekday.ratio_badge'), {
          ratio: formatRatioValue(data.weekendToWeekdayRatio, language),
        })
      : t('weekday.ratio_none');

  const selectedAvgText = hideBalances
    ? '•••'
    : formatCurrency(selectedBucket.average, language);
  const selectedTotalText = hideBalances
    ? '•••'
    : formatCurrency(selectedBucket.total, language);

  const shareText = formatSharePercent(selectedBucket.sharePercent, language);
  const dayUnit = selectedBucket.dayCount === 1 ? t('weekday.day_one') : t('weekday.day_other');
  const selectedMetaText =
    selectedBucket.transactionCount === 1
      ? interpolate(t('weekday.share_entries_one'), {
          share: shareText,
          days: String(selectedBucket.dayCount),
          dayUnit,
        })
      : interpolate(t('weekday.share_entries'), {
          share: shareText,
          count: String(selectedBucket.transactionCount),
          days: String(selectedBucket.dayCount),
          dayUnit,
        });

  return (
    <View style={[styles.chartCard, { backgroundColor: colors.cardBg }]}>
      {/* Header */}
      <View style={styles.cardHeaderRow}>
        <View style={styles.headerTitleCol}>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]} numberOfLines={1}>
            {t('weekday.title')}
          </Text>
          <Text style={[styles.cardSubtitle, { color: colors.textMuted }]}>
            {interpolate(t('weekday.subtitle'), { year: String(year) })}
          </Text>
        </View>
        <View style={[styles.ratioPill, { backgroundColor: colors.surface }]}>
          <View style={[styles.seriesDot, { backgroundColor: dailyColor }]} />
          <Text style={[styles.ratioPillText, { color: colors.textSecondary }]}>
            {ratioLabel}
          </Text>
        </View>
      </View>

      {/* Compact Weekday vs Weekend Ratio Strip */}
      <View
        style={[
          styles.ratioStrip,
          { borderTopColor: colors.border, borderBottomColor: colors.border },
        ]}
      >
        <View style={styles.ratioMetric}>
          <Text style={[styles.ratioMetricLabel, { color: colors.textMuted }]}>
            {t('weekday.weekdays_label')}
          </Text>
          <Text style={[styles.ratioMetricValue, { color: colors.textPrimary }]}>
            {weekdayMetricText}
          </Text>
        </View>

        <View style={[styles.ratioDivider, { backgroundColor: colors.border }]} />

        <View style={styles.ratioMetric}>
          <Text style={[styles.ratioMetricLabel, { color: colors.textMuted }]}>
            {t('weekday.weekend_label')}
          </Text>
          <Text style={[styles.ratioMetricValue, { color: colors.textPrimary }]}>
            {weekendMetricText}
          </Text>
        </View>
      </View>

      {/* 7-Bar SVG Chart */}
      <View
        style={styles.plotRow}
        accessibilityLabel={interpolate(t('weekday.a11y_bar_chart'), {
          year: String(year),
        })}
      >
        {/* Left Y-axis labels */}
        <View style={styles.yAxisColumn} {...nativeA11yHide}>
          {data.yAxisTicks.map((tick) => {
            const ratio = data.axisMax > 0 ? tick / data.axisMax : 0;
            const yPos = PLOT_HEIGHT - ratio * usableHeight;
            const clampedTop = Math.max(0, Math.min(PLOT_HEIGHT - 12, yPos - 6));
            return (
              <Text
                key={tick}
                style={[
                  styles.yAxisLabel,
                  { color: colors.textMuted, top: clampedTop },
                ]}
                numberOfLines={1}
              >
                {hideBalances ? '•••' : formatCompactAxisValue(tick, language)}
              </Text>
            );
          })}
        </View>

        {/* Plot Canvas + X-axis + Overlay Hit Targets */}
        <View style={styles.canvasColumn}>
          <View style={styles.svgContainer} onLayout={handlePlotLayout}>
            <Svg
              width={effectivePlotWidth}
              height={PLOT_HEIGHT}
              viewBox={`0 0 ${effectivePlotWidth} ${PLOT_HEIGHT}`}
              {...nativeA11yHide}
            >
              {/* Horizontal gridlines */}
              {data.yAxisTicks.map((tick) => {
                const ratio = data.axisMax > 0 ? tick / data.axisMax : 0;
                const yPos = Math.round((PLOT_HEIGHT - ratio * usableHeight) * 100) / 100;
                const isBaseline = tick === 0;
                return (
                  <Line
                    key={tick}
                    x1={0}
                    y1={isBaseline ? PLOT_HEIGHT - 0.5 : yPos}
                    x2={effectivePlotWidth}
                    y2={isBaseline ? PLOT_HEIGHT - 0.5 : yPos}
                    stroke={isBaseline ? colors.border : colors.cellBorder}
                    strokeWidth={1}
                    strokeDasharray={isBaseline ? undefined : '3,3'}
                  />
                );
              })}

              {/* Selected weekday subtle tint column */}
              {data.buckets.map((bucket) => {
                if (bucket.index !== effectiveSelectedDay) return null;
                const colX = bucket.index * colW;
                return (
                  <Rect
                    key={`sel_${bucket.index}`}
                    x={colX + 2}
                    y={0}
                    width={Math.max(0, colW - 4)}
                    height={PLOT_HEIGHT}
                    rx={8}
                    fill={colors.brandSoft}
                  />
                );
              })}

              {/* 7 Weekday Bars + Peak Indicator */}
              {data.buckets.map((bucket) => {
                const isSelected = bucket.index === effectiveSelectedDay;
                const isPeak = bucket.index === data.peakDayIndex;
                const colX = bucket.index * colW;
                const barX = colX + (colW - barW) / 2;

                const hasBar = bucket.average > 0 && data.axisMax > 0;
                const barH = hasBar
                  ? Math.min(usableHeight, Math.max(2, (bucket.average / data.axisMax) * usableHeight))
                  : 0;
                const barY = PLOT_HEIGHT - barH;
                const barOpacity = isSelected ? 1 : bucket.isWeekend ? 0.86 : 0.72;

                return (
                  <React.Fragment key={bucket.index}>
                    {hasBar && (
                      <Path
                        d={topRoundedRectPath(barX, barY, barW, barH, BAR_CORNER_RADIUS)}
                        fill={dailyColor}
                        opacity={barOpacity}
                      />
                    )}
                    {isPeak && hasBar && (
                      <Circle
                        cx={barX + barW / 2}
                        cy={Math.max(4, barY - 6)}
                        r={3}
                        fill={colors.brandText}
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </Svg>
          </View>

          {/* X-axis weekday labels */}
          <View style={styles.xAxisRow} {...nativeA11yHide}>
            {data.buckets.map((bucket) => {
              const isSelected = bucket.index === effectiveSelectedDay;
              return (
                <View key={bucket.index} style={styles.xAxisCell}>
                  <Text
                    style={[
                      styles.xAxisLabel,
                      {
                        color: isSelected
                          ? colors.textPrimary
                          : bucket.isWeekend
                            ? colors.textSecondary
                            : colors.textMuted,
                        fontWeight: isSelected ? '700' : '500',
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {getWeekdayShortLabel(bucket.index, language)}
                  </Text>
                </View>
              );
            })}
          </View>

          {/* Full-height accessible hit columns */}
          <View style={styles.overlayHitRow}>
            {data.buckets.map((bucket) => {
              const isSelected = bucket.index === effectiveSelectedDay;
              return (
                <Pressable
                  key={bucket.index}
                  onPress={() => setSelectedDay(bucket.index)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={formatWeekdayA11yLabel(bucket, language, hideBalances)}
                  style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                    styles.hitColumn,
                    !isSelected &&
                      (hovered || pressed) && {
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

      {/* Inline Selected-Day Detail Row */}
      <View
        style={[styles.detailBox, { backgroundColor: colors.surface }]}
        accessibilityLiveRegion="polite"
      >
        <View style={styles.detailHeader}>
          <View style={styles.detailTitleRow}>
            <Text style={[styles.detailDayName, { color: colors.textPrimary }]}>
              {getWeekdayLongLabel(selectedBucket.index, language)}
            </Text>
            {selectedBucket.index === data.peakDayIndex && (
              <View
                style={[
                  styles.peakBadge,
                  {
                    backgroundColor: colors.cardBg,
                    borderColor: colors.brandSoft,
                    borderWidth: 1,
                  },
                ]}
              >
                <Text style={[styles.peakBadgeText, { color: colors.brandText }]}>
                  {t('weekday.peak_badge')}
                </Text>
              </View>
            )}
          </View>
          <Text style={[styles.detailMeta, { color: colors.textMuted }]}>
            {selectedMetaText}
          </Text>
        </View>

        <View style={[styles.detailValuesRow, { borderTopColor: colors.border }]}>
          <View style={styles.detailStat}>
            <Text style={[styles.detailStatLabel, { color: colors.textSecondary }]}>
              {t('weekday.avg_per_day')}
            </Text>
            <Text style={[styles.detailStatValue, { color: colors.textPrimary }]}>
              {selectedAvgText}
            </Text>
          </View>
          <View style={[styles.detailStat, styles.detailStatRight]}>
            <Text style={[styles.detailStatLabel, { color: colors.textSecondary }]}>
              {t('weekday.total_spent')}
            </Text>
            <Text style={[styles.detailStatValue, { color: colors.textPrimary }]}>
              {selectedTotalText}
            </Text>
          </View>
        </View>
      </View>

      {/* 12x7 Monthly Intensity Mini-Heatmap */}
      <View
        style={[styles.heatmapSection, { borderTopColor: colors.border }]}
        accessible
        accessibilityLabel={interpolate(t('weekday.a11y_heatmap'), { year: String(year) })}
      >
        <View style={styles.heatmapHeaderRow}>
          <Text style={[styles.heatmapTitle, { color: colors.textSecondary }]}>
            {t('weekday.heatmap_title')}
          </Text>
          <View style={styles.heatmapLegend} {...nativeA11yHide}>
            <Text style={[styles.heatmapLegendText, { color: colors.textMuted }]}>
              {t('weekday.heatmap_less')}
            </Text>
            {([0, 1, 2, 3, 4] as const).map((level) => (
              <View
                key={level}
                style={[styles.heatmapLegendSwatch, { backgroundColor: colors.surface }]}
              >
                {level > 0 && (
                  <View
                    style={[
                      StyleSheet.absoluteFill,
                      { backgroundColor: dailyColor, opacity: HEATMAP_OPACITIES[level] },
                    ]}
                  />
                )}
              </View>
            ))}
            <Text style={[styles.heatmapLegendText, { color: colors.textMuted }]}>
              {t('weekday.heatmap_more')}
            </Text>
          </View>
        </View>

        <View style={styles.heatmapGrid} {...nativeA11yHide}>
          {/* Weekday Column Headers */}
          <View style={styles.heatmapRow}>
            <View style={styles.heatmapMonthLabelCol} />
            <View style={styles.heatmapCellsRow}>
              {WEEKDAY_INDICES.map((dayIdx) => {
                const isSelected = dayIdx === effectiveSelectedDay;
                return (
                  <View key={dayIdx} style={styles.heatmapColHeaderCell}>
                    <Text
                      style={[
                        styles.heatmapColHeaderText,
                        {
                          color: isSelected ? colors.textPrimary : colors.textMuted,
                          fontWeight: isSelected ? '700' : '500',
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {getWeekdayShortLabel(dayIdx, language)}
                    </Text>
                  </View>
                );
              })}
            </View>
          </View>

          {/* 12 Month Rows */}
          {data.monthlyRows.map((row, rowIdx) => (
            <View key={row.month} style={styles.heatmapRow}>
              <View style={styles.heatmapMonthLabelCol}>
                <Text
                  style={[
                    styles.heatmapMonthText,
                    {
                      color: colors.textMuted,
                      fontWeight: row.hasElapsedDays ? '600' : '400',
                    },
                  ]}
                  numberOfLines={1}
                >
                  {monthLabels[rowIdx]}
                </Text>
              </View>
              <View style={styles.heatmapCellsRow}>
                {row.cells.map((cell) => {
                  const isSelectedCol = cell.weekday === effectiveSelectedDay;
                  return (
                    <View
                      key={cell.weekday}
                      style={[
                        styles.heatmapCell,
                        {
                          backgroundColor: colors.surface,
                          opacity: row.hasElapsedDays ? 1 : 0.45,
                          borderColor:
                            isSelectedCol && row.hasElapsedDays
                              ? colors.textPrimary
                              : 'transparent',
                          borderWidth: isSelectedCol && row.hasElapsedDays ? 1.5 : 0,
                        },
                      ]}
                    >
                      {cell.level > 0 && (
                        <View
                          style={[
                            StyleSheet.absoluteFill,
                            {
                              backgroundColor: dailyColor,
                              opacity: HEATMAP_OPACITIES[cell.level],
                            },
                          ]}
                        />
                      )}
                    </View>
                  );
                })}
              </View>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  emptyCard: {
    borderRadius: 18,
    padding: 16,
    marginBottom: 20,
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
    borderRadius: 18,
    padding: 16,
    gap: 14,
    marginBottom: 20,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerTitleCol: {
    flex: 1,
    gap: 2,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  cardSubtitle: {
    fontSize: 12,
    fontWeight: '500',
  },
  ratioPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    flexShrink: 0,
  },
  seriesDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  ratioPillText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  ratioStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  ratioMetric: {
    flex: 1,
    gap: 2,
  },
  ratioMetricLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  ratioMetricValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  ratioDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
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
    fontVariant: ['tabular-nums'],
  },
  canvasColumn: {
    flex: 1,
    position: 'relative',
  },
  svgContainer: {
    width: '100%',
    height: PLOT_HEIGHT,
    overflow: 'hidden',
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
  detailBox: {
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  detailHeader: {
    gap: 2,
  },
  detailTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  detailDayName: {
    fontSize: 14,
    fontWeight: '700',
  },
  peakBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  peakBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  detailMeta: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  detailValuesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 8,
    gap: 12,
  },
  detailStat: {
    flex: 1,
    gap: 2,
  },
  detailStatRight: {
    alignItems: 'flex-end',
  },
  detailStatLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  detailStatValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heatmapSection: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    gap: 10,
  },
  heatmapHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  heatmapTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  heatmapLegend: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  heatmapLegendText: {
    fontSize: 10,
    fontWeight: '500',
    marginHorizontal: 2,
  },
  heatmapLegendSwatch: {
    width: 10,
    height: 10,
    borderRadius: 2.5,
    overflow: 'hidden',
  },
  heatmapGrid: {
    gap: 4,
  },
  heatmapRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  heatmapMonthLabelCol: {
    width: 30,
  },
  heatmapMonthText: {
    fontSize: 10,
    fontWeight: '600',
  },
  heatmapCellsRow: {
    flex: 1,
    flexDirection: 'row',
    gap: 4,
  },
  heatmapColHeaderCell: {
    flex: 1,
    alignItems: 'center',
  },
  heatmapColHeaderText: {
    fontSize: 10,
  },
  heatmapCell: {
    flex: 1,
    height: 13,
    borderRadius: 3.5,
    overflow: 'hidden',
  },
});
