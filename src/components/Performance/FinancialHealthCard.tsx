import React, { useCallback, useMemo, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import { Activity, ChevronDown, Info } from 'lucide-react-native';
import { useConfigValue } from '../../db/db';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { useAppTheme, type AppColors } from '../../styles/theme';
import {
  CREDIT_CARD_LIMITS_CONFIG_KEY,
  buildCreditCardsOverview,
  parseCardLimitsConfig,
} from '../../utils/creditCardCycle';
import { parseDateKey } from '../../utils/dateKey';
import {
  computeFinancialHealthScore,
  type FinancialHealthBand,
  type FinancialHealthPillar,
  type FinancialHealthPillarId,
} from '../../utils/financialHealth';
import { AnimatedChevron, AnimatedProgressBar } from '../ui/Motion';

export interface FinancialHealthCardProps {
  income: number;
  costOfLiving: number;
  savedIncome: number;
  savedTotal: number;
  todayKey: string;
}

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

function interpolate(template: string, vars: Record<string, string>): string {
  let out = template;
  for (const [k, v] of Object.entries(vars)) {
    out = out.replace(`{${k}}`, () => v);
  }
  return out;
}

function formatPercentValue(value: number, language: Language): string {
  const fixed = value.toFixed(1);
  return language === 'pt' ? `${fixed.replace('.', ',')}%` : `${fixed}%`;
}

function getBandColors(
  band: FinancialHealthBand,
  colors: AppColors,
  isDark: boolean,
): { badgeBg: string; badgeText: string; barColor: string } {
  const goodAccent = isDark ? colors.greenDark : colors.green;
  const okAccent = colors.brand;
  const warnAccent = colors.amber;
  const badAccent = isDark ? colors.redDark : colors.red;

  switch (band) {
    case 'excellent':
      return {
        badgeBg: colors.balanceHealthy,
        badgeText: colors.balanceText,
        barColor: goodAccent,
      };
    case 'good':
      return {
        badgeBg: colors.balanceGood,
        badgeText: colors.balanceText,
        barColor: okAccent,
      };
    case 'attention':
      return {
        badgeBg: colors.balanceWarning,
        badgeText: colors.balanceText,
        barColor: warnAccent,
      };
    case 'critical':
      return {
        badgeBg: colors.balanceCritical,
        badgeText: colors.balanceText,
        barColor: badAccent,
      };
    case 'no_data':
    default:
      return {
        badgeBg: colors.surface,
        badgeText: colors.textSecondary,
        barColor: colors.textGhost,
      };
  }
}

function getPillarAccentColor(
  pillar: FinancialHealthPillar,
  colors: AppColors,
  isDark: boolean,
): string {
  if (!pillar.available || pillar.score === null) {
    return colors.textGhost;
  }
  if (pillar.score >= 80) return isDark ? colors.greenDark : colors.green;
  if (pillar.score >= 60) return colors.brand;
  if (pillar.score >= 40) return colors.amber;
  return isDark ? colors.redDark : colors.red;
}

function getPillarLabel(id: FinancialHealthPillarId, t: (key: string) => string): string {
  switch (id) {
    case 'savings_rate':
      return t('health.pillar_savings_rate');
    case 'expense_ratio':
      return t('health.pillar_expense_ratio');
    case 'credit_utilization':
      return t('health.pillar_credit_utilization');
    case 'cash_runway':
      return t('health.pillar_cash_runway');
  }
}

function getPillarDetail(
  pillar: FinancialHealthPillar,
  language: Language,
  t: (key: string) => string,
  formatMoney: (value: number, lang?: Language) => string,
): string {
  if (!pillar.available) {
    switch (pillar.id) {
      case 'savings_rate':
        return t('health.detail_savings_unavailable');
      case 'expense_ratio':
        return t('health.detail_expense_unavailable');
      case 'credit_utilization':
        return t('health.detail_credit_unavailable');
      case 'cash_runway':
        return t('health.detail_cash_unavailable');
    }
  }

  switch (pillar.id) {
    case 'savings_rate': {
      const saved = formatMoney(pillar.primaryAmount ?? 0, language);
      if (pillar.ratioPercent === null) {
        return interpolate(t('health.detail_savings_no_income'), { saved });
      }
      return interpolate(t('health.detail_savings_rate'), {
        rate: formatPercentValue(pillar.ratioPercent, language),
        saved,
        income: formatMoney(pillar.secondaryAmount ?? 0, language),
      });
    }
    case 'expense_ratio': {
      const cost = formatMoney(pillar.primaryAmount ?? 0, language);
      if (pillar.ratioPercent === null) {
        return interpolate(t('health.detail_expense_no_income'), { cost });
      }
      return interpolate(t('health.detail_expense_ratio'), {
        rate: formatPercentValue(pillar.ratioPercent, language),
        cost,
        income: formatMoney(pillar.secondaryAmount ?? 0, language),
      });
    }
    case 'credit_utilization': {
      const rate = formatPercentValue(pillar.ratioPercent ?? 0, language);
      if (pillar.primaryAmount !== null && pillar.secondaryAmount !== null) {
        return interpolate(t('health.detail_credit_utilization'), {
          rate,
          used: formatMoney(pillar.primaryAmount, language),
          limit: formatMoney(pillar.secondaryAmount, language),
        });
      }
      return interpolate(t('health.detail_credit_utilization_pct'), { rate });
    }
    case 'cash_runway': {
      const days = pillar.runwayDays ?? 30;
      if (days >= 30) {
        return t('health.detail_cash_runway_full');
      }
      const balance = formatMoney(pillar.firstNegativeBalance ?? 0, language);
      if (days === 0) {
        return interpolate(t('health.detail_cash_runway_today'), { balance });
      }
      return interpolate(t('health.detail_cash_runway_days'), {
        days: String(days),
        balance,
      });
    }
  }
}

export const FinancialHealthCard: React.FC<FinancialHealthCardProps> = ({
  income,
  costOfLiving,
  savedIncome,
  savedTotal,
  todayKey,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { saldosTransactions, creditCards, dailyAllowance } = useFinanceData();
  const rawLimitsConfig = useConfigValue(CREDIT_CARD_LIMITS_CONFIG_KEY, '{}');

  const [expanded, setExpanded] = useState(false);

  const anchorToday = useMemo(() => parseDateKey(todayKey), [todayKey]);

  const limitsByCardId = useMemo(
    () => parseCardLimitsConfig(rawLimitsConfig),
    [rawLimitsConfig],
  );

  const cardsOverview = useMemo(
    () =>
      buildCreditCardsOverview({
        creditCards,
        transactions: saldosTransactions,
        today: anchorToday,
        limitsByCardId,
      }),
    [creditCards, saldosTransactions, anchorToday, limitsByCardId],
  );

  const health = useMemo(
    () =>
      computeFinancialHealthScore({
        income,
        costOfLiving,
        savedIncome,
        savedTotal,
        creditCardsOverview: cardsOverview,
        saldosTransactions,
        creditCards,
        dailyAllowance,
        today: anchorToday,
      }),
    [
      income,
      costOfLiving,
      savedIncome,
      savedTotal,
      cardsOverview,
      saldosTransactions,
      creditCards,
      dailyAllowance,
      anchorToday,
    ],
  );

  const handleToggle = useCallback(() => {
    if (Platform.OS !== 'web') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setExpanded((prev) => !prev);
  }, []);

  const bandColors = getBandColors(health.band, colors, isDark);
  const bandLabel = t(`health.band_${health.band}`);

  let summaryLine: string;
  if (health.score === null || health.weakestPillar === null) {
    summaryLine = t('health.summary_no_data');
  } else if (health.tipKey === 'all_strong') {
    summaryLine = interpolate(t('health.summary_all_strong'), {
      score: String(health.score),
    });
  } else {
    const weakestObj = health.pillarsById[health.weakestPillar];
    summaryLine = interpolate(t('health.summary_weakest'), {
      pillar: getPillarLabel(health.weakestPillar, t),
      score: String(weakestObj.score ?? 0),
    });
  }

  const tipText = health.tipKey ? t(`health.tip_${health.tipKey}`) : null;

  return (
    <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
      <Pressable
        onPress={handleToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={
          expanded ? t('health.a11y_toggle_collapse') : t('health.a11y_toggle_expand')
        }
        style={({ pressed, hovered }: WebPressableState) => [
          styles.summaryPressable,
          {
            backgroundColor: hovered || pressed ? colors.surface : 'transparent',
          },
        ]}
      >
        <View style={styles.topRow}>
          <View style={styles.titleCluster}>
            <View style={[styles.iconCircle, { backgroundColor: colors.surface }]}>
              <Activity size={15} color={colors.textPrimary} />
            </View>
            <Text style={[styles.title, { color: colors.textPrimary }]} numberOfLines={1}>
              {t('health.title')}
            </Text>
          </View>

          <View style={styles.rightCluster}>
            <View style={[styles.bandPill, { backgroundColor: bandColors.badgeBg }]}>
              <Text style={[styles.bandPillText, { color: bandColors.badgeText }]} numberOfLines={1}>
                {bandLabel}
              </Text>
            </View>

            <View style={styles.scoreWrap}>
              <Text style={[styles.scoreValue, { color: colors.textPrimary }]}>
                {health.score !== null ? String(health.score) : '—'}
              </Text>
              <Text style={[styles.scoreDenom, { color: colors.textSecondary }]}>/100</Text>
            </View>

            <AnimatedChevron expanded={expanded} style={styles.chevronWrap}>
              <ChevronDown size={18} color={colors.textSecondary} />
            </AnimatedChevron>
          </View>
        </View>

        <View style={[styles.miniTrack, { backgroundColor: colors.surface }]}>
          <AnimatedProgressBar
            percent={health.score ?? 0}
            color={bandColors.barColor}
            height={6}
            borderRadius={999}
          />
        </View>

        <Text style={[styles.summaryLine, { color: colors.textSecondary }]} numberOfLines={1}>
          {summaryLine}
        </Text>
      </Pressable>

      {expanded && (
        <View style={[styles.expandedBody, { borderTopColor: colors.cellBorder }]}>
          <View style={styles.pillarsList}>
            {health.pillars.map((pillar, idx) => {
              const accent = getPillarAccentColor(pillar, colors, isDark);
              const detailText = getPillarDetail(pillar, language, t, formatMoney);
              const scoreText =
                pillar.available && pillar.score !== null
                  ? `${pillar.score}/100`
                  : t('health.pillar_unavailable');

              return (
                <View
                  key={pillar.id}
                  style={[
                    styles.pillarRow,
                    idx < health.pillars.length - 1 && {
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      borderBottomColor: colors.cellBorder,
                    },
                  ]}
                >
                  <View style={styles.pillarHeader}>
                    <View style={styles.pillarNameWrap}>
                      <View style={[styles.pillarDot, { backgroundColor: accent }]} />
                      <Text
                        style={[styles.pillarName, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {getPillarLabel(pillar.id, t)}
                      </Text>
                      {pillar.available && (
                        <Text style={[styles.weightTag, { color: colors.textSecondary }]}>
                          {interpolate(t('health.weight_label'), {
                            weight: String(pillar.normalizedWeight),
                          })}
                        </Text>
                      )}
                    </View>

                    <Text
                      style={[
                        styles.pillarScore,
                        {
                          color: pillar.available ? colors.textPrimary : colors.textSecondary,
                        },
                      ]}
                    >
                      {scoreText}
                    </Text>
                  </View>

                  <View style={[styles.pillarTrack, { backgroundColor: colors.surface }]}>
                    <AnimatedProgressBar
                      percent={pillar.available && pillar.score !== null ? pillar.score : 0}
                      color={accent}
                      height={5}
                      borderRadius={999}
                    />
                  </View>

                  <Text
                    style={[styles.pillarDetail, { color: colors.textSecondary }]}
                    numberOfLines={2}
                  >
                    {detailText}
                  </Text>
                </View>
              );
            })}
          </View>

          {tipText && (
            <View style={[styles.tipBox, { backgroundColor: colors.surface }]}>
              <Text style={[styles.tipText, { color: colors.textPrimary }]}>{tipText}</Text>
            </View>
          )}

          <View style={styles.noteRow}>
            <Info size={13} color={colors.textSecondary} />
            <Text style={[styles.noteText, { color: colors.textSecondary }]}>
              {t('health.live_metrics_note')}
            </Text>
          </View>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    overflow: 'hidden',
    marginBottom: 18,
  },
  summaryPressable: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  titleCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  iconCircle: {
    width: 28,
    height: 28,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  title: {
    fontSize: 15,
    fontWeight: '700',
    flexShrink: 1,
  },
  rightCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  bandPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
  },
  bandPillText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  scoreWrap: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 1,
  },
  scoreValue: {
    fontSize: 18,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  scoreDenom: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  chevronWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniTrack: {
    width: '100%',
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
  },
  summaryLine: {
    fontSize: 12.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  expandedBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 6,
    paddingBottom: 14,
    gap: 12,
  },
  pillarsList: {
    gap: 0,
  },
  pillarRow: {
    paddingVertical: 11,
    gap: 6,
  },
  pillarHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  pillarNameWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1,
    minWidth: 0,
    flexWrap: 'wrap',
  },
  pillarDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  pillarName: {
    fontSize: 13.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  weightTag: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  pillarScore: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  pillarTrack: {
    width: '100%',
    height: 5,
    borderRadius: 999,
    overflow: 'hidden',
  },
  pillarDetail: {
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  tipBox: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  tipText: {
    fontSize: 12.5,
    lineHeight: 18,
    fontWeight: '600',
  },
  noteRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  noteText: {
    flex: 1,
    fontSize: 11.5,
    lineHeight: 16,
  },
});
