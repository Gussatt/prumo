import React, { useCallback, useMemo, useState } from 'react';
import {
  Platform,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { useAppTheme } from '../../styles/theme';
import { parseDateKey } from '../../utils/dateKey';
import { formatMonthShort } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import { formatCompactAxisValue } from '../../utils/spendingCharts';
import { computeSpendingPace } from '../../utils/spendingPace';

export interface SpendingPaceSectionProps {
  monthDate: Date;
  todayKey: string;
}

const PLOT_HEIGHT = 148;
const PLOT_TOP_HEADROOM = 8;
const PLOT_BOTTOM_PAD = 4;
const PLOT_PAD_X = 6;

function roundCoord(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export const SpendingPaceSection: React.FC<SpendingPaceSectionProps> = ({
  monthDate,
  todayKey,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const { saldosTransactions, tags, creditCards } = useFinanceData();
  const { width: windowWidth } = useWindowDimensions();

  const [plotWidth, setPlotWidth] = useState(280);
  // 16*2 scrollContent padding + 16*2 card padding + 42 yAxisColumn + 8 plotRow gap = 114
  const effectivePlotWidth = Math.min(plotWidth, Math.max(120, Math.round(windowWidth - 114)));
  const isNarrowHeader = windowWidth < 430;

  const nativeA11yHide =
    Platform.OS !== 'web'
      ? {
          accessibilityElementsHidden: true,
          importantForAccessibility: 'no-hide-descendants' as const,
        }
      : {
          'aria-hidden': true as const,
        };

  const handlePlotLayout = useCallback((event: LayoutChangeEvent) => {
    const rawWidth = Math.round(event.nativeEvent.layout.width);
    if (rawWidth <= 0) return;
    setPlotWidth((prev) => (prev === rawWidth ? prev : rawWidth));
  }, []);

  const anchorToday = useMemo(() => parseDateKey(todayKey), [todayKey]);

  const pace = useMemo(
    () =>
      computeSpendingPace({
        transactions: saldosTransactions,
        tags,
        creditCards,
        monthDate,
        today: anchorToday,
      }),
    [saldosTransactions, tags, creditCards, monthDate, anchorToday],
  );

  const priorMonthLabel = useMemo(
    () => formatMonthShort(parseDateKey(`${pace.priorMonthKey}-01`), language),
    [pace.priorMonthKey, language],
  );

  const statusColor =
    pace.status === 'under'
      ? isDark
        ? colors.greenDark
        : colors.green
      : pace.status === 'over'
        ? isDark
          ? colors.redDark
          : colors.red
        : colors.textSecondary;

  const statusLabel = t(`pace.status_${pace.status}`);

  const chartGeometry = useMemo(() => {
    const totalDays = pace.series.length;
    const usableHeight = Math.max(1, PLOT_HEIGHT - PLOT_TOP_HEADROOM - PLOT_BOTTOM_PAD);
    const baselineY = PLOT_HEIGHT - PLOT_BOTTOM_PAD;
    const innerWidth = Math.max(1, effectivePlotWidth - PLOT_PAD_X * 2);

    const getDayX = (day: number): number => {
      if (totalDays <= 1) {
        return roundCoord(PLOT_PAD_X + innerWidth / 2);
      }
      return roundCoord(PLOT_PAD_X + ((day - 1) / (totalDays - 1)) * innerWidth);
    };

    const getValueY = (value: number): number => {
      if (pace.axisMax <= 0) {
        return roundCoord(baselineY);
      }
      const ratio = Math.min(1, Math.max(0, value / pace.axisMax));
      return roundCoord(baselineY - ratio * usableHeight);
    };

    const priorPoints = pace.series.map((pt) => ({
      x: getDayX(pt.day),
      y: getValueY(pt.priorCumulative),
    }));

    const currentPoints = pace.series
      .filter((pt): pt is typeof pt & { currentCumulative: number } => pt.currentCumulative !== null)
      .map((pt) => ({
        x: getDayX(pt.day),
        y: getValueY(pt.currentCumulative),
      }));

    const priorPath =
      priorPoints.length >= 2
        ? priorPoints.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ')
        : '';

    const currentPath =
      currentPoints.length >= 2
        ? currentPoints.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ')
        : '';

    const endpoint =
      currentPoints.length > 0 ? currentPoints[currentPoints.length - 1] : null;

    return {
      totalDays,
      usableHeight,
      baselineY,
      priorPath,
      currentPath,
      endpoint,
    };
  }, [pace.series, pace.axisMax, effectivePlotWidth]);

  if (pace.isFutureMonth) {
    return (
      <View style={styles.sectionWrapper}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('pace.section_title')}
        </Text>
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
            {t('pace.future_body')}
          </Text>
        </View>
      </View>
    );
  }

  if (!pace.hasActivity) {
    return (
      <View style={styles.sectionWrapper}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('pace.section_title')}
        </Text>
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <View style={styles.emptyTextCol}>
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('pace.empty_title')}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('pace.empty_body')}
            </Text>
          </View>
        </View>
      </View>
    );
  }

  const subtitleText = pace.isCurrentMonth
    ? interpolate(t('pace.subtitle_day'), { day: String(pace.elapsedDay) })
    : t('pace.subtitle_full');

  const signedDeltaText =
    pace.deltaAmount > 0 && !hideBalances
      ? `+${formatMoney(pace.deltaAmount, language)}`
      : formatMoney(pace.deltaAmount, language);

  const signedPercentText =
    pace.deltaPercent !== null
      ? `${pace.deltaPercent > 0 ? '+' : ''}${pace.deltaPercent}%`
      : '';

  const comparisonLine =
    pace.deltaPercent === null
      ? t('pace.no_baseline')
      : interpolate(t('pace.delta_vs_prior'), {
          delta: signedDeltaText,
          percent: signedPercentText,
          month: priorMonthLabel,
        });

  const chartA11yLabel = interpolate(t('pace.a11y_chart'), {
    day: String(pace.elapsedDay),
    current: formatMoney(pace.currentMtd, language),
    prior: formatMoney(pace.priorMtd, language),
    status: statusLabel,
  });

  const midDay = Math.max(1, Math.ceil(chartGeometry.totalDays / 2));

  return (
    <View style={styles.sectionWrapper}>
      <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
        {t('pace.section_title')}
      </Text>

      <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
        {/* Summary Header */}
        <View style={styles.headerBlock}>
          <View style={styles.headerTopRow}>
            <Text
              style={[styles.heroAmount, { color: colors.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {formatMoney(pace.currentMtd, language)}
            </Text>
            <Text
              style={[styles.statusText, { color: statusColor }]}
              numberOfLines={1}
            >
              {statusLabel}
            </Text>
          </View>

          <View style={[styles.headerSubRow, isNarrowHeader && styles.headerSubRowStacked]}>
            <Text style={[styles.subtitleText, { color: colors.textSecondary }]}>
              {subtitleText}
            </Text>
            <Text
              style={[
                styles.deltaText,
                { color: colors.textSecondary },
                isNarrowHeader && styles.deltaTextLeft,
              ]}
            >
              {comparisonLine}
            </Text>
          </View>
        </View>

        {/* Minimal Inline Legend */}
        <View style={styles.legendRow} {...nativeA11yHide}>
          <View style={styles.legendItem}>
            <View style={[styles.legendLineSolid, { backgroundColor: colors.brandText }]} />
            <Text style={[styles.legendLabel, { color: colors.textSecondary }]}>
              {t('pace.legend_current')}
            </Text>
          </View>
          <View style={styles.legendItem}>
            <View style={styles.legendLineDashed}>
              <View style={[styles.legendDash, { backgroundColor: colors.textMuted }]} />
              <View style={[styles.legendDash, { backgroundColor: colors.textMuted }]} />
            </View>
            <Text style={[styles.legendLabel, { color: colors.textMuted }]}>
              {t('pace.legend_prior')} ({priorMonthLabel})
            </Text>
          </View>
        </View>

        {/* Cumulative Line SVG Chart */}
        <View
          style={styles.plotRow}
          accessible
          accessibilityRole="image"
          accessibilityLabel={chartA11yLabel}
        >
          <View style={styles.yAxisColumn} {...nativeA11yHide}>
            {pace.yAxisTicks.map((tick) => {
              const ratio = pace.axisMax > 0 ? tick / pace.axisMax : 0;
              const yPos = chartGeometry.baselineY - ratio * chartGeometry.usableHeight;
              const clampedTop = Math.max(0, Math.min(PLOT_HEIGHT - 12, yPos - 6));
              return (
                <Text
                  key={tick}
                  style={[styles.yAxisLabel, { color: colors.textMuted, top: clampedTop }]}
                  numberOfLines={1}
                >
                  {hideBalances ? '•••' : formatCompactAxisValue(tick, language)}
                </Text>
              );
            })}
          </View>

          <View style={styles.canvasColumn} {...nativeA11yHide}>
            <View style={styles.svgContainer} onLayout={handlePlotLayout}>
              <Svg
                width={effectivePlotWidth}
                height={PLOT_HEIGHT}
                viewBox={`0 0 ${effectivePlotWidth} ${PLOT_HEIGHT}`}
              >
                {pace.yAxisTicks.map((tick) => {
                  const ratio = pace.axisMax > 0 ? tick / pace.axisMax : 0;
                  const yPos = roundCoord(
                    chartGeometry.baselineY - ratio * chartGeometry.usableHeight,
                  );
                  const isBaseline = tick === 0;
                  const lineY = isBaseline ? chartGeometry.baselineY - 0.5 : yPos;
                  return (
                    <Line
                      key={tick}
                      x1={0}
                      y1={lineY}
                      x2={effectivePlotWidth}
                      y2={lineY}
                      stroke={isBaseline ? colors.border : colors.cellBorder}
                      strokeWidth={1}
                      strokeDasharray={isBaseline ? undefined : '3,3'}
                    />
                  );
                })}

                {chartGeometry.priorPath.length > 0 && (
                  <Path
                    d={chartGeometry.priorPath}
                    fill="none"
                    stroke={colors.textMuted}
                    strokeWidth={1.75}
                    strokeDasharray="4,4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {chartGeometry.currentPath.length > 0 && (
                  <Path
                    d={chartGeometry.currentPath}
                    fill="none"
                    stroke={colors.brandText}
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {chartGeometry.endpoint && (
                  <Circle
                    cx={chartGeometry.endpoint.x}
                    cy={chartGeometry.endpoint.y}
                    r={4}
                    fill={colors.brandText}
                  />
                )}
              </Svg>
            </View>

            <View style={styles.xAxisRow}>
              <Text style={[styles.xAxisLabel, { color: colors.textMuted }]}>1</Text>
              {chartGeometry.totalDays > 2 && (
                <Text style={[styles.xAxisLabel, { color: colors.textMuted }]}>{midDay}</Text>
              )}
              {chartGeometry.totalDays > 1 && (
                <Text style={[styles.xAxisLabel, { color: colors.textMuted }]}>
                  {chartGeometry.totalDays}
                </Text>
              )}
            </View>
          </View>
        </View>

        {/* Hairline Footer: 3-Month Rolling Average */}
        <View style={[styles.footerRow, { borderTopColor: colors.cellBorder }]}>
          <Text style={[styles.footerLabel, { color: colors.textSecondary }]}>
            {t('pace.avg_3m_label')}
          </Text>
          <Text style={[styles.footerValue, { color: colors.textPrimary }]}>
            {formatMoney(pace.avg3mMtd, language)}
          </Text>
        </View>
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
    fontWeight: '600',
    marginBottom: 10,
  },
  card: {
    borderRadius: 8,
    padding: 16,
    gap: 12,
  },
  emptyTextCol: {
    gap: 4,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 18,
  },
  headerBlock: {
    gap: 4,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerSubRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 2,
  },
  headerSubRowStacked: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 2,
  },
  heroAmount: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 20,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  subtitleText: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  statusText: {
    flexShrink: 0,
    fontSize: 13,
    fontWeight: '600',
  },
  deltaText: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
  },
  deltaTextLeft: {
    textAlign: 'left',
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 14,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendLineSolid: {
    width: 14,
    height: 2.5,
    borderRadius: 2,
  },
  legendLineDashed: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    width: 14,
  },
  legendDash: {
    width: 5,
    height: 2,
    borderRadius: 1,
  },
  legendLabel: {
    fontSize: 12,
    fontWeight: '500',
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
    fontWeight: '500',
    textAlign: 'right',
    lineHeight: 12,
    fontVariant: ['tabular-nums'],
  },
  canvasColumn: {
    flex: 1,
  },
  svgContainer: {
    width: '100%',
    height: PLOT_HEIGHT,
  },
  xAxisRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: PLOT_PAD_X,
    marginTop: 4,
  },
  xAxisLabel: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  footerRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 12,
    rowGap: 4,
  },
  footerLabel: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  footerValue: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
});
