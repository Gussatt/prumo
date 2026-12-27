import React, { useCallback, useMemo, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import { CalendarClock, ChevronDown, Layers, Sparkles } from 'lucide-react-native';
import type { CreditCard, Transaction } from '../../db/db';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { parseDateKey } from '../../utils/dateKey';
import { formatMonthShort } from '../../utils/format';
import {
  buildInstallmentPayoffTimeline,
  type InstallmentPayoffMilestone,
  type InstallmentPayoffPlan,
  type InstallmentTimelineMonth,
} from '../../utils/installmentTimeline';
import { AnimatedChevron, AnimatedProgressBar } from '../ui/Motion';

export interface InstallmentPayoffSectionProps {
  transactions: Transaction[];
  creditCards: CreditCard[];
  todayKey: string;
}

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

function interpolate(
  template: string,
  vars: Record<string, string | number>,
): string {
  let out = template;
  for (const [key, value] of Object.entries(vars)) {
    out = out.replace(`{${key}}`, () => String(value));
  }
  return out;
}

export const InstallmentPayoffSection: React.FC<InstallmentPayoffSectionProps> = ({
  transactions,
  creditCards,
  todayKey,
}) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { width } = useWindowDimensions();
  const isNarrow = width < 360;

  const [expanded, setExpanded] = useState(false);
  const [selectedMonthKey, setSelectedMonthKey] = useState<string | null>(null);

  const timeline = useMemo(
    () =>
      buildInstallmentPayoffTimeline({
        transactions,
        creditCards,
        today: todayKey,
      }),
    [transactions, creditCards, todayKey],
  );

  const handleToggle = useCallback(() => {
    if (Platform.OS !== 'web') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setExpanded((prev) => !prev);
  }, []);

  const activeMonth: InstallmentTimelineMonth | null = useMemo(() => {
    if (timeline.months.length === 0) return null;
    if (selectedMonthKey) {
      const matched = timeline.months.find((m) => m.monthKey === selectedMonthKey);
      if (matched) return matched;
    }
    return timeline.months[0];
  }, [timeline.months, selectedMonthKey]);

  if (timeline.activePlanCount === 0) {
    return null;
  }

  const plansCountLabel =
    timeline.activePlanCount === 1
      ? t('payoff.plans_one')
      : interpolate(t('payoff.plans_many'), {
          count: timeline.activePlanCount,
        });

  const formattedTotalRemaining = formatMoney(timeline.totalRemaining, language);
  const formattedCurrentMonth = formatMoney(timeline.currentMonthAmount, language);

  const toggleA11yLabel = expanded
    ? t('payoff.a11y_toggle_collapse')
    : interpolate(t('payoff.a11y_toggle_expand'), {
        plans: plansCountLabel,
        amount: formattedTotalRemaining,
      });

  const debtFreeShort = timeline.debtFreeMonthDate
    ? formatMonthShort(timeline.debtFreeMonthDate, language)
    : null;

  const formatMonthCount = (count: number): string => {
    if (count <= 0) return t('payoff.month_count_zero');
    if (count === 1) return t('payoff.month_count_one');
    return interpolate(t('payoff.month_count_many'), { count });
  };

  const renderPlanRow = (plan: InstallmentPayoffPlan, index: number) => {
    const planTitle = plan.title || t('payoff.untitled_plan');
    const cardLabel = plan.cardName ?? t('payoff.no_card');
    const dotColor = plan.cardColor || colors.brandText;
    const endsShort = formatMonthShort(
      parseDateKey(`${plan.lastDueMonthKey}-01`),
      language,
    );
    const freedShort = formatMonthShort(plan.freedUpMonthDate, language);
    const remainingLabel =
      plan.remainingCount === 1
        ? interpolate(t('payoff.plan_remaining_count_one'), {
            total: plan.totalInstallments,
          })
        : interpolate(t('payoff.plan_remaining_count_many'), {
            remaining: plan.remainingCount,
            total: plan.totalInstallments,
          });

    return (
      <View
        key={plan.groupId}
        style={[
          styles.planRow,
          index > 0 && {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.cellBorder,
          },
        ]}
      >
        <View style={styles.planTopRow}>
          <View style={styles.planTitleWrap}>
            <View style={[styles.planColorDot, { backgroundColor: dotColor }]} />
            <View style={styles.planNameCol}>
              <Text
                style={[styles.planTitle, { color: colors.textPrimary }]}
                numberOfLines={2}
              >
                {planTitle}
              </Text>
              <Text
                style={[styles.planCardLabel, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {cardLabel}
              </Text>
            </View>
          </View>
          <Text
            style={[styles.planRemainingAmount, { color: colors.textPrimary }]}
            numberOfLines={1}
          >
            {formatMoney(plan.totalRemaining, language)}
          </Text>
        </View>

        <View style={[styles.progressTrack, { backgroundColor: colors.surface }]}>
          <AnimatedProgressBar percent={plan.progressPercent} color={dotColor} />
        </View>

        <View style={styles.planMetaRow}>
          <Text style={[styles.planMetaText, { color: colors.textSecondary }]}>
            {remainingLabel} ·{' '}
            {interpolate(t('payoff.plan_ends_in'), { month: endsShort })}
          </Text>
          <Text style={[styles.planFreedText, { color: colors.brandText }]}>
            {interpolate(t('payoff.plan_freed_in'), {
              amount: formatMoney(plan.monthlyAmount, language),
              month: freedShort,
            })}
          </Text>
        </View>
      </View>
    );
  };

  const renderMilestoneRow = (milestone: InstallmentPayoffMilestone, index: number) => {
    const monthLabel = formatMonthShort(milestone.monthDate, language);
    const planCountText =
      milestone.finishingPlanCount === 1
        ? t('payoff.milestone_plans_one')
        : interpolate(t('payoff.milestone_plans_many'), {
            count: milestone.finishingPlanCount,
          });

    return (
      <View
        key={milestone.monthKey}
        style={[
          styles.milestoneRow,
          index > 0 && {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.cellBorder,
          },
        ]}
      >
        <View style={styles.milestoneLeft}>
          <Text style={[styles.milestoneMonth, { color: colors.textPrimary }]}>
            {monthLabel}
          </Text>
          <Text style={[styles.milestonePlansCount, { color: colors.textSecondary }]}>
            {planCountText}
          </Text>
        </View>

        <View
          style={[
            styles.freedPill,
            { backgroundColor: colors.balanceHealthy },
          ]}
        >
          <Text style={[styles.freedPillText, { color: colors.balanceText }]}>
            {interpolate(t('payoff.milestone_freed'), {
              amount: formatMoney(milestone.freedUpAmount, language),
              month: monthLabel,
            })}
          </Text>
        </View>
      </View>
    );
  };

  return (
    <View
      style={[
        styles.card,
        isNarrow && styles.cardNarrow,
        {
          backgroundColor: colors.cardBg,
        },
      ]}
    >
      {/* Collapsible Header */}
      <Pressable
        onPress={handleToggle}
        accessibilityRole="button"
        accessibilityLabel={toggleA11yLabel}
        accessibilityState={{ expanded }}
        style={({ pressed, hovered }: WebPressableState) => [
          styles.headerPressable,
          { opacity: pressed ? 0.78 : hovered ? 0.94 : 1 },
        ]}
      >
        <View style={styles.headerTopRow}>
          <View style={styles.headerLeft}>
            <View style={[styles.iconBadge, { backgroundColor: colors.brandSoft }]}>
              <Layers size={16} color={colors.brandText} />
            </View>
            <View style={styles.headerTitleCol}>
              <Text
                style={[styles.headerTitle, { color: colors.textPrimary }]}
                numberOfLines={2}
              >
                {t('payoff.title')}
              </Text>
              <Text
                style={[styles.headerSubtitle, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {plansCountLabel}
              </Text>
            </View>
          </View>

          <View style={styles.headerRight}>
            <View style={styles.headerTotalCol}>
              <Text style={[styles.headerTotalLabel, { color: colors.textSecondary }]}>
                {t('payoff.total_remaining')}
              </Text>
              <Text
                style={[styles.headerTotalValue, { color: colors.textPrimary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {formattedTotalRemaining}
              </Text>
            </View>
            <AnimatedChevron expanded={expanded}>
              <ChevronDown size={18} color={colors.textSecondary} />
            </AnimatedChevron>
          </View>
        </View>

        <View style={styles.summaryStrip}>
          <Text style={[styles.summaryStripText, { color: colors.textSecondary }]}>
            {interpolate(t('payoff.this_month'), { amount: formattedCurrentMonth })}
          </Text>

          {debtFreeShort && (
            <View
              style={[
                styles.freedPill,
                { backgroundColor: colors.balanceHealthy },
              ]}
            >
              <Sparkles size={11} color={colors.balanceText} />
              <Text style={[styles.freedPillText, { color: colors.balanceText }]}>
                {interpolate(t('payoff.debt_free_by'), { month: debtFreeShort })}
              </Text>
            </View>
          )}
        </View>
      </Pressable>

      {/* Expanded Content */}
      {expanded && (
        <View style={styles.expandedBody}>
          {/* 12-Month Timeline Chart */}
          <View
            style={[
              styles.sectionBlock,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.cellBorder,
              },
            ]}
          >
            <View style={styles.sectionLabelRow}>
              <CalendarClock size={14} color={colors.brandText} />
              <Text style={[styles.sectionLabel, { color: colors.textPrimary }]}>
                {t('payoff.horizon_label')}
              </Text>
            </View>

            <View style={styles.barsRow}>
              {timeline.months.map((month) => {
                const ratio =
                  timeline.maxMonthAmount > 0
                    ? month.totalAmount / timeline.maxMonthAmount
                    : 0;
                const barHeight =
                  month.totalAmount > 0 ? Math.max(5, Math.round(ratio * 56)) : 2;
                const isSelected = activeMonth?.monthKey === month.monthKey;
                const shortLabel = formatMonthShort(month.monthDate, language).slice(0, 3);
                const monthLabelFull = formatMonthShort(month.monthDate, language);
                const barA11y =
                  month.freedUpAmount > 0
                    ? interpolate(t('payoff.a11y_month_bar_freed'), {
                        month: monthLabelFull,
                        amount: formatMoney(month.totalAmount, language),
                        count: formatMonthCount(month.installmentCount),
                        freed: formatMoney(month.freedUpAmount, language),
                      })
                    : interpolate(t('payoff.a11y_month_bar'), {
                        month: monthLabelFull,
                        amount: formatMoney(month.totalAmount, language),
                        count: formatMonthCount(month.installmentCount),
                      });

                return (
                  <Pressable
                    key={month.monthKey}
                    onPress={() => setSelectedMonthKey(month.monthKey)}
                    accessibilityRole="button"
                    accessibilityLabel={barA11y}
                    accessibilityState={{ selected: isSelected }}
                    style={({ pressed }) => [
                      styles.barColumn,
                      { opacity: pressed ? 0.72 : 1 },
                    ]}
                  >
                    <View style={styles.barDotSlot}>
                      {month.freedUpAmount > 0 && (
                        <View
                          style={[
                            styles.barFreedDot,
                            { backgroundColor: colors.brandText },
                          ]}
                        />
                      )}
                    </View>
                    <View
                      style={[
                        styles.barTrack,
                        {
                          backgroundColor: colors.surface,
                          borderColor: isSelected ? colors.brandText : 'transparent',
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.barFill,
                          {
                            height: barHeight,
                            backgroundColor:
                              month.totalAmount <= 0
                                ? colors.cellBorder
                                : isSelected
                                  ? colors.brandText
                                  : colors.textMuted,
                            opacity: month.totalAmount <= 0 ? 0.6 : 1,
                          },
                        ]}
                      />
                    </View>
                    <Text
                      style={[
                        styles.barMonthTick,
                        isNarrow && styles.barMonthTickNarrow,
                        {
                          color: isSelected
                            ? colors.textPrimary
                            : colors.textSecondary,
                          fontWeight: isSelected ? '700' : '500',
                        },
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.7}
                    >
                      {shortLabel}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {activeMonth && (
              <View
                accessibilityLiveRegion="polite"
                style={[
                  styles.selectedMonthReadout,
                  { backgroundColor: colors.surface },
                ]}
              >
                <View style={styles.selectedMonthLeft}>
                  <Text style={[styles.selectedMonthTitle, { color: colors.textPrimary }]}>
                    {formatMonthShort(activeMonth.monthDate, language)} ·{' '}
                    {formatMoney(activeMonth.totalAmount, language)}
                  </Text>
                  <Text style={[styles.selectedMonthMeta, { color: colors.textSecondary }]}>
                    {formatMonthCount(activeMonth.installmentCount)}
                  </Text>
                </View>

                {activeMonth.freedUpAmount > 0 && (
                  <View
                    style={[
                      styles.freedPill,
                      { backgroundColor: colors.balanceHealthy },
                    ]}
                  >
                    <Text style={[styles.freedPillText, { color: colors.balanceText }]}>
                      {interpolate(t('payoff.milestone_freed'), {
                        amount: formatMoney(activeMonth.freedUpAmount, language),
                        month: formatMonthShort(activeMonth.monthDate, language),
                      })}
                    </Text>
                  </View>
                )}
              </View>
            )}

            {timeline.beyondHorizonCount > 0 && (
              <Text style={[styles.beyondHorizonText, { color: colors.textSecondary }]}>
                {timeline.beyondHorizonCount === 1
                  ? interpolate(t('payoff.beyond_horizon_one'), {
                      amount: formatMoney(timeline.beyondHorizonAmount, language),
                    })
                  : interpolate(t('payoff.beyond_horizon_note'), {
                      count: timeline.beyondHorizonCount,
                      amount: formatMoney(timeline.beyondHorizonAmount, language),
                    })}
              </Text>
            )}
          </View>

          {/* Cash Freed Up Milestones */}
          {timeline.milestones.length > 0 && (
            <View
              style={[
                styles.sectionBlock,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.cellBorder,
                },
              ]}
            >
              <Text style={[styles.sectionLabel, { color: colors.textPrimary }]}>
                {t('payoff.milestones_title')}
              </Text>
              <View style={styles.milestonesList}>
                {timeline.milestones.map((m, idx) => renderMilestoneRow(m, idx))}
              </View>
            </View>
          )}

          {/* Individual Active Installment Plans */}
          <View
            style={[
              styles.sectionBlock,
              {
                borderTopWidth: StyleSheet.hairlineWidth,
                borderTopColor: colors.cellBorder,
              },
            ]}
          >
            <Text style={[styles.sectionLabel, { color: colors.textPrimary }]}>
              {interpolate(t('payoff.plans_title'), {
                count: timeline.activePlanCount,
              })}
            </Text>
            <View style={styles.plansList}>
              {timeline.plans.map((plan, idx) => renderPlanRow(plan, idx))}
            </View>
          </View>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    padding: 15,
    marginTop: 14,
  },
  cardNarrow: {
    paddingHorizontal: 12,
    paddingVertical: 14,
  },
  headerPressable: {
    gap: 10,
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  headerTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 19,
  },
  headerSubtitle: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
    maxWidth: '55%',
  },
  headerTotalCol: {
    alignItems: 'flex-end',
    flexShrink: 1,
  },
  headerTotalLabel: {
    fontSize: 10,
    fontWeight: '600',
  },
  headerTotalValue: {
    fontSize: 15,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  summaryStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  summaryStripText: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  freedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    flexShrink: 1,
  },
  freedPillText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  expandedBody: {
    marginTop: 14,
    gap: 14,
  },
  sectionBlock: {
    paddingTop: 12,
    gap: 10,
  },
  sectionLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 2,
  },
  barColumn: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 4,
  },
  barDotSlot: {
    height: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barFreedDot: {
    width: 5,
    height: 5,
    borderRadius: 999,
  },
  barTrack: {
    width: '100%',
    height: 58,
    borderRadius: 6,
    borderWidth: 1,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  barFill: {
    width: '100%',
    borderRadius: 4,
  },
  barMonthTick: {
    fontSize: 9,
    fontVariant: ['tabular-nums'],
  },
  barMonthTickNarrow: {
    fontSize: 8,
  },
  selectedMonthReadout: {
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  selectedMonthLeft: {
    flexShrink: 1,
    minWidth: 0,
    gap: 1,
  },
  selectedMonthTitle: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  selectedMonthMeta: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  beyondHorizonText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  milestonesList: {
    gap: 0,
  },
  milestoneRow: {
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  milestoneLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 1,
  },
  milestoneMonth: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  milestonePlansCount: {
    fontSize: 12,
    fontWeight: '500',
  },
  plansList: {
    gap: 0,
  },
  planRow: {
    paddingVertical: 10,
    gap: 7,
  },
  planTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  planTitleWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  planColorDot: {
    width: 9,
    height: 9,
    borderRadius: 999,
    flexShrink: 0,
  },
  planNameCol: {
    flex: 1,
    minWidth: 0,
  },
  planTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  planCardLabel: {
    fontSize: 11,
    fontWeight: '500',
    marginTop: 1,
  },
  planRemainingAmount: {
    fontSize: 14,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  progressTrack: {
    height: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  planMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  planMetaText: {
    fontSize: 11,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  planFreedText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
