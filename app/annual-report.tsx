import React, { useCallback, useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  Award,
  BarChart3,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Copy,
  Flame,
  PiggyBank,
  TrendingUp,
} from 'lucide-react-native';
import {
  AnimatedProgressBar,
  FadeSlideIn,
  ScalePressable,
} from '../src/components/ui/Motion';
import { showToast } from '../src/components/ui/ToastHost';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { useAppTheme } from '../src/styles/theme';
import {
  computeAnnualReport,
  formatAnnualSummaryMarkdown,
  type AnnualMonthSummary,
} from '../src/utils/annualReport';
import { parseDateKey } from '../src/utils/dateKey';
import { formatMonthLong, formatMonthShort } from '../src/utils/format';
import {
  computeNiceAxisScale,
  formatCompactAxisValue,
  resolveSparklineStrokeColor,
} from '../src/utils/spendingCharts';

const CHART_HEIGHT = 180;
const CHART_TOP_PAD = 10;
const BAR_RADIUS = 3;

function topRoundedBarPath(x: number, y: number, w: number, h: number, radius: number): string {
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

function getMonthNameLong(monthKey: string, language: 'pt' | 'en'): string {
  const date = parseDateKey(`${monthKey}-01`);
  return Number.isNaN(date.getTime()) ? monthKey : formatMonthLong(date, language);
}

function getMonthLabelShort(
  monthKey: string,
  language: 'pt' | 'en',
  compact: boolean,
): string {
  const date = parseDateKey(`${monthKey}-01`);
  if (Number.isNaN(date.getTime())) return monthKey.slice(5);
  const short = formatMonthShort(date, language).split('/')[0];
  return compact ? short.charAt(0).toUpperCase() : short;
}

export default function AnnualReportScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { transactions, tags, creditCards } = useFinanceData();

  const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
  const [selectedMonthIndex, setSelectedMonthIndex] = useState<number | null>(null);
  const [chartPlotWidth, setChartPlotWidth] = useState(300);

  const isCompactMobile = windowWidth < 460;
  const isTwoCol = windowWidth >= 560;

  const report = useMemo(
    () =>
      computeAnnualReport({
        year: selectedYear,
        transactions,
        tags,
        creditCards,
        untaggedLabel: t('annual.untagged'),
      }),
    [selectedYear, transactions, tags, creditCards, t],
  );

  const incomeColor = isDark ? colors.greenDark : colors.green;
  const spendingColor = isDark ? colors.redDark : colors.red;
  const savedColor = isDark ? colors.purpleDark : colors.purple;

  const defaultMonthIndex = useMemo(() => {
    if (report.bestMonth) return report.bestMonth.monthIndex;
    const active = report.months.find((m) => m.income > 0 || m.spending > 0 || m.saved > 0);
    return active ? active.monthIndex : 0;
  }, [report]);

  const activeMonthIndex =
    selectedMonthIndex !== null && selectedMonthIndex >= 0 && selectedMonthIndex <= 11
      ? selectedMonthIndex
      : defaultMonthIndex;
  const activeMonth: AnnualMonthSummary = report.months[activeMonthIndex] ?? report.months[0];

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/menu');
    }
  }, [router]);

  const handleYearDelta = useCallback((delta: number) => {
    setSelectedYear((prev) => prev + delta);
    setSelectedMonthIndex(null);
  }, []);

  const handleCopySummary = useCallback(async () => {
    const markdown = formatAnnualSummaryMarkdown(report, language);
    try {
      if (Platform.OS === 'web') {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(markdown);
        }
      } else {
        await Share.share({
          title: `${t('annual.title')} ${report.year}`,
          message: markdown,
        });
      }
      showToast({ message: t('annual.copied_toast') });
    } catch {
      // Ignore user-cancelled share sheets or clipboard denials
    }
  }, [report, language, t]);

  const handleChartLayout = useCallback((event: LayoutChangeEvent) => {
    const nextW = Math.max(180, Math.round(event.nativeEvent.layout.width));
    setChartPlotWidth((prev) => (prev === nextW ? prev : nextW));
  }, []);

  const effectivePlotWidth = Math.min(
    chartPlotWidth,
    Math.max(180, Math.round(Math.min(windowWidth, 720) - 110)),
  );

  const chartGeometry = useMemo(() => {
    let rawMax = 0;
    for (const m of report.months) {
      if (m.income > rawMax) rawMax = m.income;
      if (m.spending > rawMax) rawMax = m.spending;
    }

    const { axisMax, ticks } = computeNiceAxisScale(rawMax, 3);
    const usableH = CHART_HEIGHT - CHART_TOP_PAD;
    const colW = effectivePlotWidth / 12;
    const clusterPad = Math.max(2, Math.min(6, colW * 0.14));
    const clusterW = Math.max(6, colW - clusterPad * 2);
    const barGap = Math.max(1.5, Math.min(3, clusterW * 0.12));
    const barW = Math.max(3, Math.min(14, (clusterW - barGap) / 2));

    const columns = report.months.map((m, idx) => {
      const colX = idx * colW;
      const totalClusterW = barW * 2 + barGap;
      const startX = colX + (colW - totalClusterW) / 2;

      const incH =
        axisMax > 0 && m.income > 0
          ? Math.min(usableH, Math.max(2, (m.income / axisMax) * usableH))
          : 0;
      const spendH =
        axisMax > 0 && m.spending > 0
          ? Math.min(usableH, Math.max(2, (m.spending / axisMax) * usableH))
          : 0;

      const centerX = colX + colW / 2;
      const clampedNet = Math.max(0, m.net);
      const netY =
        axisMax > 0
          ? CHART_HEIGHT - Math.min(usableH, (clampedNet / axisMax) * usableH)
          : CHART_HEIGHT;

      return {
        month: m,
        colX,
        colW,
        centerX,
        netY,
        incBar:
          incH > 0
            ? { x: startX, y: CHART_HEIGHT - incH, width: barW, height: incH }
            : null,
        spendBar:
          spendH > 0
            ? {
                x: startX + barW + barGap,
                y: CHART_HEIGHT - spendH,
                width: barW,
                height: spendH,
              }
            : null,
      };
    });

    const netPolyline = columns
      .map((c) => `${Math.round(c.centerX * 10) / 10},${Math.round(c.netY * 10) / 10}`)
      .join(' ');

    return { axisMax, ticks, usableH, columns, netPolyline };
  }, [report.months, effectivePlotWidth]);

  const netIsPositive = report.netResult >= 0;
  const netAccentColor = netIsPositive ? incomeColor : spendingColor;
  const savingsRateValue = report.savingsRatePercent;

  return (
    <View style={[styles.root, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {/* Sticky Header */}
      <View style={[styles.headerOuter, { borderBottomColor: colors.border }]}>
        <View style={styles.headerInner}>
          <View style={styles.headerLeft}>
            <Pressable
              onPress={handleBack}
              accessibilityRole="button"
              accessibilityLabel={t('annual.back')}
              hitSlop={10}
              style={({ pressed }) => [
                styles.backBtn,
                {
                  backgroundColor: pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <ArrowLeft size={21} color={colors.textPrimary} />
            </Pressable>
            <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
              {t('annual.title')}
            </Text>
          </View>

          <ScalePressable
            onPress={() => {
              void handleCopySummary();
            }}
            accessibilityRole="button"
            accessibilityLabel={t('annual.copy_summary')}
            style={[
              styles.copyBtn,
              {
                backgroundColor: colors.brandSoft,
                borderColor: colors.border,
              },
            ]}
          >
            <Copy size={14} color={colors.brandText} />
            <Text style={[styles.copyBtnText, { color: colors.brandText }]} numberOfLines={1}>
              {t('annual.copy_summary')}
            </Text>
          </ScalePressable>
        </View>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(40, insets.bottom + 28) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Year Selector Pill */}
        <View
          style={[
            styles.yearBar,
            { backgroundColor: colors.cardBg, borderColor: colors.border },
          ]}
        >
          <ScalePressable
            onPress={() => handleYearDelta(-1)}
            accessibilityRole="button"
            accessibilityLabel={`${selectedYear - 1}`}
            hitSlop={8}
            style={[styles.yearNavBtn, { backgroundColor: colors.surface }]}
          >
            <ChevronLeft size={19} color={colors.textPrimary} />
          </ScalePressable>

          <View style={styles.yearCenter}>
            <Calendar size={16} color={colors.brandText} />
            <Text style={[styles.yearText, { color: colors.textPrimary }]}>{selectedYear}</Text>
          </View>

          <ScalePressable
            onPress={() => handleYearDelta(1)}
            accessibilityRole="button"
            accessibilityLabel={`${selectedYear + 1}`}
            hitSlop={8}
            style={[styles.yearNavBtn, { backgroundColor: colors.surface }]}
          >
            <ChevronRight size={19} color={colors.textPrimary} />
          </ScalePressable>
        </View>

        {!report.hasActivity ? (
          <FadeSlideIn triggerKey={selectedYear}>
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: colors.cardBg, borderColor: colors.border },
              ]}
            >
              <View style={[styles.emptyIconWrap, { backgroundColor: colors.brandSoft }]}>
                <BarChart3 size={26} color={colors.brandText} />
              </View>
              <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                {selectedYear}
              </Text>
              <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
                {t('annual.no_activity')}
              </Text>
            </View>
          </FadeSlideIn>
        ) : (
          <FadeSlideIn triggerKey={selectedYear} style={styles.bentoStack}>
            {/* Row 1: Hero Bento — Net Result + Savings Rate */}
            <View style={[styles.bentoRow, !isTwoCol && styles.bentoRowStacked]}>
              <View
                style={[
                  styles.heroCard,
                  styles.heroCardPrimary,
                  { backgroundColor: colors.cardBg, borderColor: colors.border },
                ]}
              >
                <View style={styles.cardTopRow}>
                  <Text style={[styles.metricLabel, { color: colors.textSecondary }]}>
                    {t('annual.net_result')}
                  </Text>
                  <View
                    style={[
                      styles.iconChip,
                      { backgroundColor: colors.surface },
                    ]}
                  >
                    {netIsPositive ? (
                      <ArrowUpRight size={16} color={incomeColor} />
                    ) : (
                      <ArrowDownRight size={16} color={spendingColor} />
                    )}
                  </View>
                </View>
                <Text
                  style={[styles.heroValue, { color: netAccentColor }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {report.netResult > 0 ? '+' : ''}
                  {formatMoney(report.netResult, language)}
                </Text>
              </View>

              <View
                style={[
                  styles.heroCard,
                  styles.heroCardSecondary,
                  { backgroundColor: colors.cardBg, borderColor: colors.border },
                ]}
              >
                <View style={styles.cardTopRow}>
                  <Text style={[styles.metricLabel, { color: colors.textSecondary }]}>
                    {t('annual.savings_rate')}
                  </Text>
                  <View style={[styles.iconChip, { backgroundColor: colors.brandSoft }]}>
                    <PiggyBank size={16} color={colors.brandText} />
                  </View>
                </View>
                <Text style={[styles.heroValue, { color: colors.textPrimary }]}>
                  {savingsRateValue !== null ? `${savingsRateValue}%` : '—'}
                </Text>
                <View style={[styles.progressTrack, { backgroundColor: colors.surface }]}>
                  <AnimatedProgressBar
                    percent={savingsRateValue ?? 0}
                    color={colors.brand}
                    height={6}
                  />
                </View>
              </View>
            </View>

            {/* Row 2: Three Summary Bento Tiles (Income, Spending, Saved) */}
            <View style={[styles.trioRow, isCompactMobile && styles.trioRowCompact]}>
              <View
                style={[
                  styles.trioCard,
                  { backgroundColor: colors.cardBg, borderColor: colors.border },
                ]}
              >
                <View style={styles.trioLabelRow}>
                  <View style={[styles.colorDot, { backgroundColor: incomeColor }]} />
                  <Text
                    style={[styles.trioLabel, { color: colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {t('annual.total_income')}
                  </Text>
                </View>
                <Text
                  style={[styles.trioValue, { color: incomeColor }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatMoney(report.totalIncome, language)}
                </Text>
              </View>

              <View
                style={[
                  styles.trioCard,
                  { backgroundColor: colors.cardBg, borderColor: colors.border },
                ]}
              >
                <View style={styles.trioLabelRow}>
                  <View style={[styles.colorDot, { backgroundColor: spendingColor }]} />
                  <Text
                    style={[styles.trioLabel, { color: colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {t('annual.total_spending')}
                  </Text>
                </View>
                <Text
                  style={[styles.trioValue, { color: spendingColor }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatMoney(report.totalSpending, language)}
                </Text>
              </View>

              <View
                style={[
                  styles.trioCard,
                  isCompactMobile && styles.trioCardFullSpan,
                  { backgroundColor: colors.cardBg, borderColor: colors.border },
                ]}
              >
                <View style={styles.trioLabelRow}>
                  <View style={[styles.colorDot, { backgroundColor: savedColor }]} />
                  <Text
                    style={[styles.trioLabel, { color: colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {t('annual.total_saved')}
                  </Text>
                </View>
                <Text
                  style={[styles.trioValue, { color: savedColor }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {formatMoney(report.totalSaved, language)}
                </Text>
              </View>
            </View>

            {/* Row 3: 12-Month Cashflow Chart Card */}
            <View
              style={[
                styles.sectionCard,
                { backgroundColor: colors.cardBg, borderColor: colors.border },
              ]}
            >
              <View style={styles.chartHeader}>
                <View style={styles.sectionTitleRow}>
                  <TrendingUp size={16} color={colors.brandText} />
                  <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                    {t('annual.monthly_cashflow')}
                  </Text>
                </View>

                <View style={styles.legendRow}>
                  <View style={styles.legendItem}>
                    <View style={[styles.colorDot, { backgroundColor: incomeColor }]} />
                    <Text style={[styles.legendText, { color: colors.textSecondary }]}>
                      {t('filter.income')}
                    </Text>
                  </View>
                  <View style={styles.legendItem}>
                    <View style={[styles.colorDot, { backgroundColor: spendingColor }]} />
                    <Text style={[styles.legendText, { color: colors.textSecondary }]}>
                      {t('filter.expense')}
                    </Text>
                  </View>
                </View>
              </View>

              <View style={styles.plotRow}>
                {/* Y-axis ticks */}
                <View style={styles.yAxisCol}>
                  {chartGeometry.ticks.map((tick) => {
                    const ratio =
                      chartGeometry.axisMax > 0 ? tick / chartGeometry.axisMax : 0;
                    const yPos = CHART_HEIGHT - ratio * chartGeometry.usableH;
                    const clampedTop = Math.max(0, Math.min(CHART_HEIGHT - 12, yPos - 6));
                    return (
                      <Text
                        key={tick}
                        style={[
                          styles.yAxisLabel,
                          { color: colors.textMuted, top: clampedTop },
                        ]}
                        numberOfLines={1}
                      >
                        {formatCompactAxisValue(tick, language)}
                      </Text>
                    );
                  })}
                </View>

                {/* SVG Plot + X-Axis + Interactive Column Hit Targets */}
                <View style={styles.canvasCol}>
                  <View style={styles.svgBox} onLayout={handleChartLayout}>
                    <Svg
                      width={effectivePlotWidth}
                      height={CHART_HEIGHT}
                      viewBox={`0 0 ${effectivePlotWidth} ${CHART_HEIGHT}`}
                    >
                      {/* Horizontal gridlines */}
                      {chartGeometry.ticks.map((tick) => {
                        const ratio =
                          chartGeometry.axisMax > 0 ? tick / chartGeometry.axisMax : 0;
                        const yPos =
                          Math.round((CHART_HEIGHT - ratio * chartGeometry.usableH) * 100) /
                          100;
                        const isZero = tick === 0;
                        return (
                          <Line
                            key={tick}
                            x1={0}
                            y1={isZero ? CHART_HEIGHT - 0.5 : yPos}
                            x2={effectivePlotWidth}
                            y2={isZero ? CHART_HEIGHT - 0.5 : yPos}
                            stroke={isZero ? colors.border : colors.cellBorder}
                            strokeWidth={1}
                            strokeDasharray={isZero ? undefined : '3,3'}
                          />
                        );
                      })}

                      {/* Active month highlight band */}
                      {chartGeometry.columns.map((col) => {
                        if (col.month.monthIndex !== activeMonthIndex) return null;
                        return (
                          <Rect
                            key={`hi_${col.month.monthKey}`}
                            x={col.colX + 1}
                            y={0}
                            width={Math.max(0, col.colW - 2)}
                            height={CHART_HEIGHT}
                            rx={6}
                            fill={colors.brandSoft}
                          />
                        );
                      })}

                      {/* Paired Income & Spending Bars */}
                      {chartGeometry.columns.map((col) => {
                        const isSelected = col.month.monthIndex === activeMonthIndex;
                        const opacity = isSelected ? 1 : 0.82;
                        return (
                          <React.Fragment key={col.month.monthKey}>
                            {col.incBar && (
                              <Path
                                d={topRoundedBarPath(
                                  col.incBar.x,
                                  col.incBar.y,
                                  col.incBar.width,
                                  col.incBar.height,
                                  BAR_RADIUS,
                                )}
                                fill={incomeColor}
                                opacity={opacity}
                              />
                            )}
                            {col.spendBar && (
                              <Path
                                d={topRoundedBarPath(
                                  col.spendBar.x,
                                  col.spendBar.y,
                                  col.spendBar.width,
                                  col.spendBar.height,
                                  BAR_RADIUS,
                                )}
                                fill={spendingColor}
                                opacity={opacity}
                              />
                            )}
                          </React.Fragment>
                        );
                      })}

                      {/* Net Cashflow Sparkline Overlay */}
                      {chartGeometry.axisMax > 0 && (
                        <>
                          <Polyline
                            points={chartGeometry.netPolyline}
                            fill="none"
                            stroke={colors.brand}
                            strokeWidth={1.75}
                            strokeLinejoin="round"
                            strokeLinecap="round"
                            opacity={0.9}
                          />
                          {chartGeometry.columns.map((col) => {
                            const isSelected = col.month.monthIndex === activeMonthIndex;
                            const hasMonthActivity =
                              col.month.income > 0 ||
                              col.month.spending > 0 ||
                              col.month.saved > 0;
                            if (!isSelected && !hasMonthActivity) return null;
                            return (
                              <Circle
                                key={`dot_${col.month.monthKey}`}
                                cx={col.centerX}
                                cy={col.netY}
                                r={isSelected ? 3.5 : 2}
                                fill={isSelected ? colors.brand : colors.cardBg}
                                stroke={colors.brand}
                                strokeWidth={1.5}
                              />
                            );
                          })}
                        </>
                      )}
                    </Svg>
                  </View>

                  {/* X-axis month labels */}
                  <View style={styles.xAxisRow}>
                    {report.months.map((m) => {
                      const isSelected = m.monthIndex === activeMonthIndex;
                      return (
                        <View key={m.monthKey} style={styles.xAxisCell}>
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
                            {getMonthLabelShort(m.monthKey, language, isCompactMobile)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>

                  {/* Full-height hit-target columns */}
                  <View style={styles.hitOverlayRow}>
                    {report.months.map((m) => {
                      const isSelected = m.monthIndex === activeMonthIndex;
                      return (
                        <Pressable
                          key={m.monthKey}
                          onPress={() => setSelectedMonthIndex(m.monthIndex)}
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          accessibilityLabel={getMonthNameLong(m.monthKey, language)}
                          style={styles.hitCol}
                        />
                      );
                    })}
                  </View>
                </View>
              </View>

              {/* Selected Month Inspector Strip */}
              <View
                style={[
                  styles.inspectorStrip,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                ]}
              >
                <View style={styles.inspectorHeaderRow}>
                  <Text style={[styles.inspectorMonthName, { color: colors.textPrimary }]}>
                    {getMonthNameLong(activeMonth.monthKey, language)} {report.year}
                  </Text>
                  <View
                    style={[
                      styles.inspectorNetPill,
                      { backgroundColor: colors.cardBg, borderColor: colors.border },
                    ]}
                  >
                    <Text
                      style={[
                        styles.inspectorNetText,
                        { color: activeMonth.net >= 0 ? incomeColor : spendingColor },
                      ]}
                    >
                      {activeMonth.net > 0 ? '+' : ''}
                      {formatMoney(activeMonth.net, language)}
                    </Text>
                  </View>
                </View>

                <View style={styles.inspectorMetricsRow}>
                  <View style={styles.inspectorMetricItem}>
                    <Text style={[styles.inspectorMetricLabel, { color: colors.textMuted }]}>
                      {t('filter.income')}
                    </Text>
                    <Text style={[styles.inspectorMetricVal, { color: incomeColor }]}>
                      {formatMoney(activeMonth.income, language)}
                    </Text>
                  </View>
                  <View style={styles.inspectorMetricItem}>
                    <Text style={[styles.inspectorMetricLabel, { color: colors.textMuted }]}>
                      {t('filter.expense')}
                    </Text>
                    <Text style={[styles.inspectorMetricVal, { color: spendingColor }]}>
                      {formatMoney(activeMonth.spending, language)}
                    </Text>
                  </View>
                  <View style={styles.inspectorMetricItem}>
                    <Text style={[styles.inspectorMetricLabel, { color: colors.textMuted }]}>
                      {t('filter.savings')}
                    </Text>
                    <Text style={[styles.inspectorMetricVal, { color: savedColor }]}>
                      {formatMoney(activeMonth.saved, language)}
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            {/* Row 4: Best Month & Heaviest Spending Month Highlight Cards */}
            {(report.bestMonth !== null || report.heaviestSpendingMonth !== null) && (
              <View style={[styles.bentoRow, !isTwoCol && styles.bentoRowStacked]}>
                {report.bestMonth && (
                  <View
                    style={[
                      styles.highlightCard,
                      { backgroundColor: colors.cardBg, borderColor: colors.border },
                    ]}
                  >
                    <View style={styles.cardTopRow}>
                      <Text style={[styles.metricLabel, { color: colors.textSecondary }]}>
                        {t('annual.best_month')}
                      </Text>
                      <View style={[styles.iconChip, { backgroundColor: colors.surface }]}>
                        <Award size={16} color={incomeColor} />
                      </View>
                    </View>
                    <Text style={[styles.highlightMonth, { color: colors.textPrimary }]}>
                      {getMonthNameLong(report.bestMonth.monthKey, language)}
                    </Text>
                    <Text
                      style={[
                        styles.highlightAmount,
                        { color: report.bestMonth.net >= 0 ? incomeColor : spendingColor },
                      ]}
                    >
                      {report.bestMonth.net > 0 ? '+' : ''}
                      {formatMoney(report.bestMonth.net, language)}
                    </Text>
                  </View>
                )}

                {report.heaviestSpendingMonth && (
                  <View
                    style={[
                      styles.highlightCard,
                      { backgroundColor: colors.cardBg, borderColor: colors.border },
                    ]}
                  >
                    <View style={styles.cardTopRow}>
                      <Text style={[styles.metricLabel, { color: colors.textSecondary }]}>
                        {t('annual.heaviest_month')}
                      </Text>
                      <View style={[styles.iconChip, { backgroundColor: colors.surface }]}>
                        <Flame size={16} color={spendingColor} />
                      </View>
                    </View>
                    <Text style={[styles.highlightMonth, { color: colors.textPrimary }]}>
                      {getMonthNameLong(report.heaviestSpendingMonth.monthKey, language)}
                    </Text>
                    <Text style={[styles.highlightAmount, { color: spendingColor }]}>
                      {formatMoney(report.heaviestSpendingMonth.spending, language)}
                    </Text>
                  </View>
                )}
              </View>
            )}

            {/* Row 5: Top 5 Categories of the Year */}
            {report.topTags.length > 0 && (
              <View
                style={[
                  styles.sectionCard,
                  { backgroundColor: colors.cardBg, borderColor: colors.border },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: colors.textPrimary }]}>
                  {t('annual.top_tags')}
                </Text>

                <View style={styles.tagsList}>
                  {report.topTags.map((tag, index) => {
                    const barColor = resolveSparklineStrokeColor(
                      tag.color,
                      isDark,
                      colors.brand,
                    );
                    return (
                      <View key={tag.tagId ?? `untagged_${index}`} style={styles.tagRow}>
                        <View style={styles.tagHeaderRow}>
                          <View style={styles.tagNameGroup}>
                            <View style={[styles.tagDot, { backgroundColor: barColor }]} />
                            <Text
                              style={[styles.tagName, { color: colors.textPrimary }]}
                              numberOfLines={1}
                            >
                              {tag.name}
                            </Text>
                          </View>

                          <View style={styles.tagAmountGroup}>
                            <Text style={[styles.tagAmount, { color: colors.textPrimary }]}>
                              {formatMoney(tag.amount, language)}
                            </Text>
                            <View
                              style={[
                                styles.shareBadge,
                                { backgroundColor: colors.surface },
                              ]}
                            >
                              <Text
                                style={[styles.shareText, { color: colors.textSecondary }]}
                              >
                                {tag.sharePercent}%
                              </Text>
                            </View>
                          </View>
                        </View>

                        <View
                          style={[
                            styles.tagProgressTrack,
                            { backgroundColor: colors.surface },
                          ]}
                        >
                          <AnimatedProgressBar
                            percent={tag.sharePercent}
                            color={barColor}
                            height={7}
                          />
                        </View>
                      </View>
                    );
                  })}
                </View>
              </View>
            )}
          </FadeSlideIn>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  headerOuter: {
    borderBottomWidth: 1,
    width: '100%',
  },
  headerInner: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexShrink: 1,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    flexShrink: 1,
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    flexShrink: 0,
  },
  copyBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  scrollContent: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    gap: 14,
  },
  yearBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 14,
    borderWidth: 1,
  },
  yearNavBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  yearCenter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  yearText: {
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  emptyCard: {
    borderWidth: 1,
    borderRadius: 18,
    paddingVertical: 44,
    paddingHorizontal: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyIconWrap: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '800',
  },
  emptyBody: {
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    maxWidth: 320,
  },
  bentoStack: {
    gap: 14,
  },
  bentoRow: {
    flexDirection: 'row',
    gap: 12,
  },
  bentoRowStacked: {
    flexDirection: 'column',
  },
  heroCard: {
    borderRadius: 18,
    padding: 18,
    gap: 10,
  },
  heroCardPrimary: {
    flex: 1.35,
  },
  heroCardSecondary: {
    flex: 1,
  },
  cardTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  metricLabel: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  iconChip: {
    width: 30,
    height: 30,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  heroValue: {
    fontSize: 30,
    fontWeight: '800',
    letterSpacing: -0.6,
    fontVariant: ['tabular-nums'],
  },
  progressTrack: {
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
    width: '100%',
  },
  trioRow: {
    flexDirection: 'row',
    gap: 10,
  },
  trioRowCompact: {
    flexWrap: 'wrap',
  },
  trioCard: {
    flex: 1,
    minWidth: 140,
    borderRadius: 16,
    padding: 14,
    gap: 6,
  },
  trioCardFullSpan: {
    flexBasis: '100%',
  },
  trioLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  colorDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  trioLabel: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  trioValue: {
    fontSize: 17,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  sectionCard: {
    borderRadius: 18,
    padding: 18,
    gap: 14,
  },
  chartHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  sectionTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  legendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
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
  yAxisCol: {
    width: 40,
    height: CHART_HEIGHT,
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
  canvasCol: {
    flex: 1,
    position: 'relative',
  },
  svgBox: {
    width: '100%',
    height: CHART_HEIGHT,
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
    fontSize: 10,
  },
  hitOverlayRow: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
  },
  hitCol: {
    flex: 1,
    borderRadius: 6,
  },
  inspectorStrip: {
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  inspectorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  inspectorMonthName: {
    fontSize: 14,
    fontWeight: '700',
  },
  inspectorNetPill: {
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
  },
  inspectorNetText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  inspectorMetricsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  inspectorMetricItem: {
    flex: 1,
    gap: 2,
  },
  inspectorMetricLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  inspectorMetricVal: {
    fontSize: 13,
    fontWeight: '700',
  },
  highlightCard: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 16,
    padding: 16,
    gap: 6,
  },
  highlightMonth: {
    fontSize: 18,
    fontWeight: '800',
    marginTop: 2,
  },
  highlightAmount: {
    fontSize: 16,
    fontWeight: '700',
  },
  tagsList: {
    gap: 14,
  },
  tagRow: {
    gap: 7,
  },
  tagHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tagNameGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  tagDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    flexShrink: 0,
  },
  tagName: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  tagAmountGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  tagAmount: {
    fontSize: 14,
    fontWeight: '700',
  },
  shareBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    minWidth: 38,
    alignItems: 'center',
  },
  shareText: {
    fontSize: 11,
    fontWeight: '700',
  },
  tagProgressTrack: {
    height: 7,
    borderRadius: 999,
    overflow: 'hidden',
    width: '100%',
  },
});
