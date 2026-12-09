import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  type PressableStateCallbackType,
} from 'react-native';
import {
  CalendarClock,
  ChevronRight,
  Flame,
  Minus,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import type { Language } from '../../context/translations';
import { formatCurrency, formatMonthShort } from '../../utils/format';
import type {
  BurnRateStatus,
  MonthlySpendingInsights,
  TagSpendingBucket,
} from '../../utils/spendingInsights';
import { AnimatedProgressBar } from '../ui/Motion';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';

export interface SpendingInsightsSectionProps {
  insights: MonthlySpendingInsights;
  onPressDailyTarget: () => void;
  onPressTag: (tagId: string) => void;
  onPressLargestOutflow: (sourceId: string) => void;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(128, 128, 128, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function interpolate(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    out = out.replace(`{${key}}`, value);
  }
  return out;
}

function formatPercent(value: number, language: Language, signed = false): string {
  const absFormatted = Math.abs(value).toFixed(1);
  const localized = language === 'pt' ? absFormatted.replace('.', ',') : absFormatted;
  if (!signed) return `${localized}%`;
  if (value > 0) return `+${localized}%`;
  if (value < 0) return `-${localized}%`;
  return `${localized}%`;
}

export function SpendingInsightsSection({
  insights,
  onPressDailyTarget,
  onPressTag,
  onPressLargestOutflow,
}: SpendingInsightsSectionProps) {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();

  const { burnRate, monthComparison, spendingMix, topTags, otherTagsCount, otherTagsTotal } =
    insights;

  const successColor = isDark ? colors.greenDark : colors.green;
  const cautionColor = isDark ? colors.amber : colors.brandText;
  const dangerColor = isDark ? colors.redDark : colors.red;
  const fixedColor = isDark ? colors.redDark : colors.red;
  const variableColor = isDark ? colors.pinkDark : colors.pink;
  const cardColor = isDark ? colors.purpleDark : colors.purple;
  const pillAlpha = isDark ? 0.16 : 0.13;

  const isCompletelyEmpty =
    !insights.hasSpendingActivity &&
    burnRate.dailyAllowance <= 0 &&
    insights.period !== 'future';

  if (isCompletelyEmpty) {
    return (
      <View style={styles.sectionWrapper}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('insights.section_title')}
        </Text>
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: colors.cardBg, borderColor: colors.border },
          ]}
        >
          <View style={styles.emptyHeader}>
            <View style={[styles.emptyIconBadge, { backgroundColor: colors.brandSoft }]}>
              <Sparkles size={16} color={colors.brandText} />
            </View>
            <View style={styles.emptyTextCol}>
              <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                {t('insights.empty_title')}
              </Text>
              <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
                {t('insights.empty_body')}
              </Text>
            </View>
          </View>
          <Pressable
            onPress={onPressDailyTarget}
            accessibilityRole="button"
            accessibilityLabel={t('insights.a11y_empty_cta')}
            style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
              styles.emptyCta,
              {
                backgroundColor: colors.brandSoft,
                opacity: pressed ? 0.78 : hovered ? 0.92 : 1,
              },
            ]}
          >
            <Text style={[styles.emptyCtaText, { color: colors.brandText }]}>
              {t('insights.empty_cta')}
            </Text>
            <ChevronRight size={14} color={colors.brandText} />
          </Pressable>
        </View>
      </View>
    );
  }

  // --- Card A: Burn-Rate Forecast derived visuals ---
  const statusConfig: Record<BurnRateStatus, { label: string; color: string }> = {
    on_track: { label: t('insights.status_on_track'), color: successColor },
    caution: { label: t('insights.status_caution'), color: cautionColor },
    over_budget: { label: t('insights.status_over_budget'), color: dangerColor },
    no_target: { label: t('insights.status_no_target'), color: colors.textSecondary },
    no_activity: { label: t('insights.status_no_activity'), color: colors.textSecondary },
    future: { label: t('insights.status_future'), color: colors.brandText },
  };
  const burnBadge = statusConfig[burnRate.status];
  const burnBadgeBg =
    burnRate.status === 'no_target' || burnRate.status === 'no_activity'
      ? colors.surface
      : hexToRgba(burnBadge.color, pillAlpha);

  const burnHeroText =
    burnRate.status === 'no_target'
      ? burnRate.dailyBurnRate > 0
        ? interpolate(t('insights.per_day'), {
            amount: formatCurrency(burnRate.dailyBurnRate, language),
          })
        : t('insights.status_no_target')
      : formatCurrency(burnRate.projectedMonthlyDaily, language);

  const burnProgressPercent =
    burnRate.monthlyDailyTarget > 0
      ? Math.min(100, Math.max(0, (burnRate.projectedMonthlyDaily / burnRate.monthlyDailyTarget) * 100))
      : 0;

  let burnFooterLine1 = '';
  let burnFooterLine1Color = colors.textSecondary;
  if (burnRate.status === 'no_target') {
    burnFooterLine1 = t('insights.configure_target');
    burnFooterLine1Color = colors.brandText;
  } else if (burnRate.status === 'no_activity') {
    burnFooterLine1 = interpolate(t('insights.target_only'), {
      target: formatCurrency(burnRate.monthlyDailyTarget, language),
    });
  } else if (burnRate.projectedVariance !== null) {
    const targetFmt = formatCurrency(burnRate.monthlyDailyTarget, language);
    if (burnRate.projectedVariance < 0) {
      burnFooterLine1 = interpolate(t('insights.target_under'), {
        target: targetFmt,
        amount: formatCurrency(Math.abs(burnRate.projectedVariance), language),
      });
    } else if (burnRate.projectedVariance > 0) {
      burnFooterLine1 = interpolate(t('insights.target_over'), {
        target: targetFmt,
        amount: formatCurrency(burnRate.projectedVariance, language),
      });
    } else {
      burnFooterLine1 = interpolate(t('insights.target_exact'), { target: targetFmt });
    }
  }

  let burnFooterLine2: string;
  let burnFooterLine2Color = colors.textMuted;
  if (burnRate.status === 'no_target') {
    burnFooterLine2 =
      burnRate.realizedDailyTotal > 0
        ? interpolate(t('insights.actual_pace'), {
            amount: formatCurrency(burnRate.dailyBurnRate, language),
          })
        : t('insights.no_daily_yet');
  } else if (insights.period === 'current') {
    if (burnRate.budgetExhausted) {
      burnFooterLine2 = t('insights.budget_exhausted');
      burnFooterLine2Color = dangerColor;
    } else if (burnRate.safeDailySpend !== null) {
      burnFooterLine2 = interpolate(t('insights.safe_daily'), {
        amount: formatCurrency(burnRate.safeDailySpend, language),
      });
    } else {
      burnFooterLine2 = interpolate(t('insights.actual_pace'), {
        amount: formatCurrency(burnRate.dailyBurnRate, language),
      });
    }
  } else if (insights.period === 'past') {
    burnFooterLine2 =
      burnRate.status === 'no_activity'
        ? t('insights.no_daily_yet')
        : interpolate(t('insights.actual_pace'), {
            amount: formatCurrency(burnRate.dailyBurnRate, language),
          });
  } else {
    burnFooterLine2 =
      burnRate.scheduledFutureDailyTotal > 0
        ? interpolate(t('insights.scheduled_daily'), {
            amount: formatCurrency(burnRate.scheduledFutureDailyTotal, language),
          })
        : interpolate(t('insights.per_day'), {
            amount: formatCurrency(burnRate.dailyAllowance, language),
          });
  }

  // --- Card B: Month-over-Month Trend derived visuals ---
  const prevMonthLabel = formatMonthShort(monthComparison.previousMonthDate, language);
  const momScopeLabel =
    insights.period === 'future'
      ? t('insights.scope_scheduled')
      : monthComparison.isPaceAdjusted
        ? interpolate(t('insights.scope_mtd'), { day: String(monthComparison.cutoffDay) })
        : interpolate(t('insights.scope_month'), { month: prevMonthLabel });

  const momHeroColor =
    insights.period === 'future'
      ? colors.textPrimary
      : !monthComparison.available
        ? colors.textMuted
        : monthComparison.direction === 'down'
          ? successColor
          : monthComparison.direction === 'up'
            ? dangerColor
            : colors.textPrimary;

  const momFooterLine1 =
    insights.period === 'future'
      ? t('insights.mom_future_hint')
      : monthComparison.available && monthComparison.direction !== 'new'
        ? interpolate(t('insights.mom_compare_line'), {
            current: formatCurrency(monthComparison.currentAmount, language),
            previous: formatCurrency(monthComparison.previousAmount, language),
            month: prevMonthLabel,
          })
        : t('insights.mom_no_history');

  const momFooterLine2 =
    insights.period === 'past'
      ? interpolate(t('insights.actual_total'), {
          amount: formatCurrency(burnRate.projectedTotalSpend, language),
        })
      : insights.period === 'future'
        ? interpolate(t('insights.scheduled_total'), {
            amount: formatCurrency(burnRate.projectedTotalSpend, language),
          })
        : interpolate(t('insights.projected_total'), {
            amount: formatCurrency(burnRate.projectedTotalSpend, language),
          });

  // --- Card C: Spending Mix slices ---
  const mixSlices = [
    {
      key: 'fixed',
      label: t('insights.mix_fixed'),
      color: fixedColor,
      slice: spendingMix.fixed,
    },
    {
      key: 'variable',
      label: t('insights.mix_variable'),
      color: variableColor,
      slice: spendingMix.variable,
    },
    {
      key: 'card',
      label: t('insights.mix_card'),
      color: cardColor,
      slice: spendingMix.card,
    },
  ].filter((item) => item.slice.amount > 0);

  const renderTagRow = (tag: TagSpendingBucket) => {
    const displayName = tag.isUntagged
      ? t('insights.untagged')
      : tag.tagName || t('insights.untagged');
    const barColor = tag.tagColor || colors.textMuted;
    const formattedAmount = formatCurrency(tag.amount, language);
    const formattedShare = formatPercent(tag.sharePercent, language);
    const isNavigable = !tag.isUntagged && tag.tagId !== null;

    const rowBody = (
      <View style={styles.tagRowInner}>
        <View style={styles.tagRowTop}>
          <View style={styles.tagRowLeft}>
            {tag.tagColor && !tag.isUntagged ? (
              <TagTrapezoid color={tag.tagColor} size={14} />
            ) : (
              <View style={[styles.untaggedDot, { backgroundColor: colors.textMuted }]} />
            )}
            <Text style={[styles.tagRowName, { color: colors.textPrimary }]} numberOfLines={1}>
              {displayName}
            </Text>
          </View>
          <View style={styles.tagRowRight}>
            <Text style={[styles.tagRowShare, { color: colors.textMuted }]}>{formattedShare}</Text>
            <Text style={[styles.tagRowAmount, { color: colors.textPrimary }]}>
              {formattedAmount}
            </Text>
            {isNavigable ? (
              <ChevronRight size={14} color={colors.textMuted} />
            ) : (
              <View style={styles.chevronSpacer} />
            )}
          </View>
        </View>
        <View style={[styles.tagBarTrack, { backgroundColor: colors.surface }]}>
          <View
            style={[
              styles.tagBarFill,
              {
                width: `${Math.min(100, Math.max(2, tag.sharePercent))}%`,
                backgroundColor: barColor,
              },
            ]}
          />
        </View>
      </View>
    );

    if (isNavigable && tag.tagId) {
      const targetTagId = tag.tagId;
      return (
        <Pressable
          key={targetTagId}
          onPress={() => onPressTag(targetTagId)}
          accessibilityRole="button"
          accessibilityLabel={interpolate(t('insights.a11y_tag_row'), {
            name: displayName,
            amount: formattedAmount,
          })}
          style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
            styles.tagRowPressable,
            {
              backgroundColor: hovered || pressed ? colors.surface : 'transparent',
            },
          ]}
        >
          {rowBody}
        </Pressable>
      );
    }

    return (
      <View key="untagged" style={styles.tagRowPressable}>
        {rowBody}
      </View>
    );
  };

  return (
    <View style={styles.sectionWrapper}>
      <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
        {t('insights.section_title')}
      </Text>

      {/* Top Row: 2-Column Bento Grid (Burn-Rate + MoM Trend) */}
      <View style={styles.bentoGrid}>
        {/* Card A: Daily Burn-Rate Forecast */}
        <Pressable
          onPress={onPressDailyTarget}
          accessibilityRole="button"
          accessibilityLabel={t('insights.a11y_burn_card')}
          style={({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
            styles.bentoCard,
            {
              backgroundColor: hovered || pressed ? colors.surface : colors.cardBg,
              borderColor: colors.border,
            },
          ]}
        >
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardTitleGroup}>
              <Flame size={15} color={burnBadge.color} />
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                {t('insights.burn_title')}
              </Text>
            </View>
            <View style={[styles.pillBadge, { backgroundColor: burnBadgeBg }]}>
              <Text style={[styles.pillBadgeText, { color: burnBadge.color }]} numberOfLines={1}>
                {burnBadge.label}
              </Text>
            </View>
          </View>

          <View style={styles.cardBody}>
            <Text
              style={[
                styles.heroValue,
                {
                  color:
                    burnRate.status === 'over_budget' ? dangerColor : colors.textPrimary,
                },
              ]}
              numberOfLines={1}
            >
              {burnHeroText}
            </Text>

            {burnRate.monthlyDailyTarget > 0 && (
              <View style={[styles.burnProgressTrack, { backgroundColor: colors.surface }]}>
                <AnimatedProgressBar
                  percent={burnProgressPercent}
                  color={burnBadge.color}
                  height={6}
                  borderRadius={999}
                />
              </View>
            )}

            <View style={styles.footerLines}>
              {burnFooterLine1.length > 0 && (
                <Text
                  style={[styles.footerPrimary, { color: burnFooterLine1Color }]}
                  numberOfLines={1}
                >
                  {burnFooterLine1}
                </Text>
              )}
              {burnFooterLine2.length > 0 && (
                <Text
                  style={[styles.footerSecondary, { color: burnFooterLine2Color }]}
                  numberOfLines={1}
                >
                  {burnFooterLine2}
                </Text>
              )}
            </View>
          </View>
        </Pressable>

        {/* Card B: Month-over-Month Trend */}
        <View
          style={[
            styles.bentoCard,
            { backgroundColor: colors.cardBg, borderColor: colors.border },
          ]}
        >
          <View style={styles.cardHeaderRow}>
            <View style={styles.cardTitleGroup}>
              {insights.period === 'future' ? (
                <CalendarClock size={15} color={colors.textSecondary} />
              ) : monthComparison.direction === 'down' ? (
                <TrendingDown size={15} color={successColor} />
              ) : monthComparison.direction === 'up' ? (
                <TrendingUp size={15} color={dangerColor} />
              ) : (
                <Minus size={15} color={colors.textSecondary} />
              )}
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                {t('insights.mom_title')}
              </Text>
            </View>
            <View style={[styles.pillBadge, { backgroundColor: colors.surface }]}>
              <Text
                style={[styles.pillBadgeText, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {momScopeLabel}
              </Text>
            </View>
          </View>

          <View style={styles.cardBody}>
            <View style={styles.momHeroRow}>
              {insights.period === 'future' ? (
                <Text style={[styles.heroValue, { color: momHeroColor }]} numberOfLines={1}>
                  {formatCurrency(burnRate.projectedTotalSpend, language)}
                </Text>
              ) : !monthComparison.available ? (
                <Text style={[styles.heroValue, { color: momHeroColor }]}>—</Text>
              ) : monthComparison.direction === 'new' ? (
                <View style={styles.momNewRow}>
                  <Text style={[styles.heroValue, { color: colors.textPrimary }]} numberOfLines={1}>
                    {formatCurrency(monthComparison.currentAmount, language)}
                  </Text>
                  <View style={[styles.pillBadge, { backgroundColor: colors.brandSoft }]}>
                    <Text style={[styles.pillBadgeText, { color: colors.brandText }]}>
                      {t('insights.mom_new')}
                    </Text>
                  </View>
                </View>
              ) : (
                <View style={styles.momTrendHero}>
                  {monthComparison.direction === 'down' ? (
                    <TrendingDown size={20} color={successColor} />
                  ) : monthComparison.direction === 'up' ? (
                    <TrendingUp size={20} color={dangerColor} />
                  ) : (
                    <Minus size={18} color={colors.textSecondary} />
                  )}
                  <Text style={[styles.heroValue, { color: momHeroColor }]} numberOfLines={1}>
                    {formatPercent(monthComparison.deltaPercent ?? 0, language, true)}
                  </Text>
                </View>
              )}
            </View>

            <View style={styles.footerLines}>
              <Text
                style={[styles.footerPrimary, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {momFooterLine1}
              </Text>
              <Text style={[styles.footerSecondary, { color: colors.textMuted }]} numberOfLines={1}>
                {momFooterLine2}
              </Text>
            </View>
          </View>
        </View>
      </View>

      {/* Card C: Spending Breakdown & Mix (only when spending exists) */}
      {insights.hasSpendingActivity && (
        <View
          style={[
            styles.breakdownCard,
            { backgroundColor: colors.cardBg, borderColor: colors.border },
          ]}
        >
          <View style={styles.breakdownHeader}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('insights.breakdown_title')}
            </Text>
            <Text style={[styles.breakdownTotal, { color: colors.textPrimary }]}>
              {formatCurrency(spendingMix.total, language)}
            </Text>
          </View>

          {/* 3-segment Spending Mix pill bar */}
          {mixSlices.length > 0 && (
            <View style={styles.mixContainer}>
              <View style={[styles.mixBarTrack, { backgroundColor: colors.surface }]}>
                {mixSlices.map((item) => (
                  <View
                    key={item.key}
                    style={[
                      styles.mixBarSegment,
                      {
                        flex: item.slice.amount,
                        backgroundColor: item.color,
                      },
                    ]}
                  />
                ))}
              </View>
              <View style={styles.mixLegendRow}>
                {mixSlices.map((item) => (
                  <View key={item.key} style={styles.mixLegendItem}>
                    <View style={[styles.mixDot, { backgroundColor: item.color }]} />
                    <Text style={[styles.mixLegendText, { color: colors.textSecondary }]}>
                      {item.label} {formatPercent(item.slice.sharePercent, language)}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {/* Top Tags List */}
          {topTags.length > 0 && (
            <View style={styles.tagList}>{topTags.map((tag) => renderTagRow(tag))}</View>
          )}

          {otherTagsCount > 0 && (
            <Text style={[styles.otherTagsText, { color: colors.textMuted }]}>
              {interpolate(
                otherTagsCount === 1
                  ? t('insights.other_tags_one')
                  : t('insights.other_tags'),
                {
                  count: String(otherTagsCount),
                  amount: formatCurrency(otherTagsTotal, language),
                },
              )}
            </Text>
          )}

          {/* Largest Outflow Footer */}
          {insights.largestOutflow && (
            <Pressable
              onPress={() => onPressLargestOutflow(insights.largestOutflow!.sourceId)}
              accessibilityRole="button"
              accessibilityLabel={interpolate(t('insights.a11y_largest_outflow'), {
                name:
                  insights.largestOutflow.description.trim() ||
                  t('insights.largest_outflow_fallback'),
                amount: formatCurrency(insights.largestOutflow.amount, language),
              })}
              style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.largestRow,
                {
                  borderTopColor: colors.border,
                  backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <Text
                style={[styles.largestLabel, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {insights.largestOutflow.description.trim()
                  ? interpolate(t('insights.largest_outflow'), {
                      name: insights.largestOutflow.description.trim(),
                    })
                  : t('insights.largest_outflow_fallback')}
              </Text>
              <View style={styles.largestRight}>
                <Text style={[styles.largestAmount, { color: colors.textPrimary }]}>
                  {formatCurrency(insights.largestOutflow.amount, language)}
                </Text>
                <ChevronRight size={14} color={colors.textMuted} />
              </View>
            </Pressable>
          )}
        </View>
      )}
    </View>
  );
}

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
    gap: 12,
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
  emptyCta: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
  },
  emptyCtaText: {
    fontSize: 13,
    fontWeight: '700',
  },
  bentoGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 16,
  },
  bentoCard: {
    flexBasis: '47%',
    flexGrow: 1,
    minWidth: 260,
    minHeight: 156,
    borderWidth: 1,
    borderRadius: 14,
    padding: 18,
    justifyContent: 'space-between',
    gap: 14,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  cardTitle: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  pillBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    flexShrink: 0,
  },
  pillBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  cardBody: {
    gap: 8,
  },
  heroValue: {
    fontSize: 22,
    fontWeight: '700',
  },
  burnProgressTrack: {
    width: '100%',
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
  },
  footerLines: {
    gap: 2,
  },
  footerPrimary: {
    fontSize: 12,
    fontWeight: '600',
  },
  footerSecondary: {
    fontSize: 12,
    fontWeight: '500',
  },
  momHeroRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  momTrendHero: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  momNewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  breakdownCard: {
    marginTop: 16,
    borderWidth: 1,
    borderRadius: 14,
    padding: 18,
    gap: 14,
  },
  breakdownHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  breakdownTotal: {
    fontSize: 15,
    fontWeight: '700',
  },
  mixContainer: {
    gap: 8,
  },
  mixBarTrack: {
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
    flexDirection: 'row',
    gap: 2,
  },
  mixBarSegment: {
    height: '100%',
  },
  mixLegendRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  mixLegendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  mixDot: {
    width: 7,
    height: 7,
    borderRadius: 999,
  },
  mixLegendText: {
    fontSize: 12,
    fontWeight: '600',
  },
  tagList: {
    gap: 6,
  },
  tagRowPressable: {
    borderRadius: 10,
    paddingHorizontal: 6,
    paddingVertical: 6,
    marginHorizontal: -6,
  },
  tagRowInner: {
    gap: 5,
  },
  tagRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tagRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  untaggedDot: {
    width: 14,
    height: 14,
    borderRadius: 5,
    opacity: 0.45,
    flexShrink: 0,
  },
  tagRowName: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  tagRowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  tagRowShare: {
    fontSize: 12,
    fontWeight: '600',
  },
  tagRowAmount: {
    fontSize: 14,
    fontWeight: '700',
  },
  chevronSpacer: {
    width: 14,
  },
  tagBarTrack: {
    height: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
  tagBarFill: {
    height: '100%',
    borderRadius: 999,
  },
  otherTagsText: {
    fontSize: 12,
    fontWeight: '600',
  },
  largestRow: {
    marginTop: 2,
    paddingTop: 12,
    paddingHorizontal: 6,
    paddingBottom: 2,
    marginHorizontal: -6,
    borderTopWidth: 1,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  largestLabel: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  largestRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  largestAmount: {
    fontSize: 13,
    fontWeight: '700',
  },
});
