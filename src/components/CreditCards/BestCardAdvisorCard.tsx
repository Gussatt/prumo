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
import { format } from 'date-fns';
import { ChevronDown } from 'lucide-react-native';
import type { CreditCard } from '../../db/db';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { useAppTheme } from '../../styles/theme';
import {
  computeCardFloatAdvisor,
  type CardFloatRecommendation,
  type CardFloatWindowState,
  type CardUtilizationInput,
} from '../../utils/cardFloatAdvisor';
import { compositeHex, ensureBadgeTextTone, hexToRgba } from '../../utils/color';
import { parseDateKey, toDateKey } from '../../utils/dateKey';
import { getDateLocale } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import { AnimatedChevron } from '../ui/Motion';

export interface BestCardAdvisorCardProps {
  cards: CreditCard[];
  utilizationByCardId?: Record<string, CardUtilizationInput | null | undefined>;
  todayKey?: string;
}

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

interface ChipPalette {
  bg: string;
  text: string;
  label: string;
}

function formatShortDate(dateKey: string, language: Language): string {
  const parsed = parseDateKey(dateKey);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

export const BestCardAdvisorCard: React.FC<BestCardAdvisorCardProps> = ({
  cards,
  utilizationByCardId,
  todayKey,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { width } = useWindowDimensions();
  const isUltraNarrow = width < 340;

  const [expanded, setExpanded] = useState(false);

  const effectiveTodayKey = useMemo(
    () => todayKey || toDateKey(new Date()),
    [todayKey],
  );

  const advisor = useMemo(
    () =>
      computeCardFloatAdvisor({
        cards,
        today: effectiveTodayKey,
        utilizationByCardId,
      }),
    [cards, effectiveTodayKey, utilizationByCardId],
  );

  const handleToggle = useCallback(() => {
    if (Platform.OS !== 'web') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setExpanded((prev) => !prev);
  }, []);

  const rawColorByCardId = useMemo(() => {
    const map: Record<string, string | null> = Object.create(null);
    for (const card of cards) {
      if (!card || card.deletedAt != null) continue;
      map[card.id] = card.color?.trim() || null;
    }
    return map;
  }, [cards]);

  const cardFallbackColor = isDark ? colors.purpleDark : colors.purple;
  const pillAlpha = isDark ? 0.18 : 0.12;
  const healthyColor = isDark ? colors.greenDark : colors.green;
  const dangerColor = isDark ? colors.redDark : colors.red;

  const chipPalettes = useMemo(() => {
    const healthyBg = hexToRgba(healthyColor, pillAlpha);
    const healthyText = ensureBadgeTextTone(
      healthyColor,
      compositeHex(healthyColor, colors.cardBg, pillAlpha),
      isDark,
    );
    const dangerBg = hexToRgba(dangerColor, pillAlpha);
    const dangerText = ensureBadgeTextTone(
      dangerColor,
      compositeHex(dangerColor, colors.cardBg, pillAlpha),
      isDark,
    );
    const neutralBg = colors.surface;
    const neutralText = ensureBadgeTextTone(
      colors.textSecondary,
      colors.surface,
      isDark,
    );
    return {
      healthyBg,
      healthyText,
      dangerBg,
      dangerText,
      neutralBg,
      neutralText,
    };
  }, [colors.cardBg, colors.surface, colors.textSecondary, dangerColor, healthyColor, isDark, pillAlpha]);

  const getWindowChip = useCallback(
    (windowState: CardFloatWindowState): ChipPalette | null => {
      switch (windowState) {
        case 'just_opened':
          return {
            bg: chipPalettes.healthyBg,
            text: chipPalettes.healthyText,
            label: t('card_advisor.chip_just_opened'),
          };
        case 'closes_today':
          return {
            bg: chipPalettes.dangerBg,
            text: chipPalettes.dangerText,
            label: t('card_advisor.chip_closes_today'),
          };
        case 'closing_soon':
          return {
            bg: chipPalettes.neutralBg,
            text: chipPalettes.neutralText,
            label: t('card_advisor.chip_closing_soon'),
          };
        default:
          return null;
      }
    },
    [chipPalettes, t],
  );

  const limitFullChip: ChipPalette = useMemo(
    () => ({
      bg: chipPalettes.dangerBg,
      text: chipPalettes.dangerText,
      label: t('card_advisor.chip_limit_full'),
    }),
    [chipPalettes, t],
  );

  if (!advisor.bestCard || advisor.rankedCards.length === 0) {
    return null;
  }

  const { bestCard, rankedCards, unconfiguredCardCount, allConfiguredLimitsFull } =
    advisor;
  const isSingleCard = rankedCards.length === 1;

  const collapsedSummaryText = isSingleCard
    ? interpolate(t('card_advisor.single_card_summary'), {
        days: String(bestCard.floatDays),
        dueDate: formatShortDate(bestCard.dueDateKey, language),
        bestDate: formatShortDate(bestCard.nextBestBuyDateKey, language),
      })
    : allConfiguredLimitsFull
      ? interpolate(t('card_advisor.all_full_summary'), {
          days: String(bestCard.floatDays),
          date: formatShortDate(bestCard.dueDateKey, language),
        })
      : interpolate(t('card_advisor.best_today_summary'), {
          days: String(bestCard.floatDays),
          date: formatShortDate(bestCard.dueDateKey, language),
        });

  const bestChip = bestCard.isLimitFull
    ? limitFullChip
    : getWindowChip(bestCard.windowState);

  const bestDotColor = rawColorByCardId[bestCard.cardId] ?? cardFallbackColor;

  const maxFloatDays = Math.max(
    1,
    ...rankedCards.map((item) => item.floatDays),
  );

  const toggleA11yLabel = expanded
    ? t('card_advisor.a11y_toggle_collapse')
    : interpolate(t('card_advisor.a11y_toggle_expand'), {
        card: bestCard.cardName,
        summary: collapsedSummaryText,
      });

  const renderRow = (rec: CardFloatRecommendation, index: number) => {
    const rowChip = rec.isLimitFull
      ? limitFullChip
      : getWindowChip(rec.windowState);
    const barPercent =
      rec.floatDays > 0
        ? Math.max(8, Math.min(100, Math.round((rec.floatDays / maxFloatDays) * 100)))
        : 0;
    const dotColor = rawColorByCardId[rec.cardId] ?? cardFallbackColor;
    const dueLabel = interpolate(t('card_advisor.due_short'), {
      date: formatShortDate(rec.dueDateKey, language),
    });
    const bestBuyLabel = interpolate(
      t('card_advisor.next_best_buy'),
      {
        date: formatShortDate(rec.nextBestBuyDateKey, language),
        days: String(rec.expectedPeakFloatDays),
      },
    );

    return (
      <View
        key={rec.cardId}
        style={[
          styles.rowBlock,
          index > 0 && {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.cellBorder,
          },
        ]}
      >
        <View style={styles.rowTop}>
          <View style={styles.rowTitleGroup}>
            <View style={[styles.rowDot, { backgroundColor: dotColor }]} />
            <Text
              style={[
                styles.rowCardName,
                {
                  color: rec.isLimitFull ? colors.textSecondary : colors.textPrimary,
                  fontWeight: index === 0 && !rec.isLimitFull ? '700' : '600',
                },
              ]}
              numberOfLines={1}
            >
              {rec.cardName}
            </Text>
            {rowChip && (
              <View style={[styles.chip, { backgroundColor: rowChip.bg }]}>
                <Text
                  style={[styles.chipText, { color: rowChip.text }]}
                  numberOfLines={1}
                >
                  {rowChip.label}
                </Text>
              </View>
            )}
          </View>

          <View
            style={[
              styles.rowRightMetric,
              isUltraNarrow && styles.rowRightMetricNarrow,
            ]}
          >
            <Text
              style={[
                styles.rowFloatValue,
                {
                  color:
                    index === 0 && !rec.isLimitFull
                      ? colors.textPrimary
                      : colors.textSecondary,
                },
              ]}
            >
              {interpolate(t('card_advisor.float_days_short'), {
                days: String(rec.floatDays),
              })}
            </Text>
            <Text style={[styles.rowDueText, { color: colors.textMuted }]}>
              {dueLabel}
            </Text>
          </View>
        </View>

        <View style={[styles.floatBarTrack, { backgroundColor: colors.surface }]}>
          <View
            style={[
              styles.floatBarFill,
              {
                width: `${barPercent}%`,
                backgroundColor: rec.isLimitFull ? colors.textMuted : dotColor,
                opacity: rec.isLimitFull ? 0.45 : index === 0 ? 1 : 0.72,
              },
            ]}
          />
        </View>

        <View style={styles.rowMetaBottom}>
          <Text style={[styles.rowMetaText, { color: colors.textSecondary }]}>
            {bestBuyLabel}
          </Text>
          {rec.availableAmount != null && (
            <Text
              style={[
                styles.rowMetaText,
                {
                  color: rec.isLimitFull ? dangerColor : colors.textSecondary,
                },
              ]}
            >
              {rec.availableAmount < 0
                ? interpolate(t('cards.utilization_over'), {
                    amount: formatMoney(Math.abs(rec.availableAmount), language),
                  })
                : interpolate(t('card_advisor.available_short'), {
                    amount: formatMoney(rec.availableAmount, language),
                  })}
            </Text>
          )}
        </View>
      </View>
    );
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
      <Pressable
        onPress={handleToggle}
        accessibilityRole="button"
        accessibilityLabel={toggleA11yLabel}
        accessibilityState={{ expanded }}
        style={({ pressed, hovered }: WebPressableState) => [
          styles.headerPressable,
          isUltraNarrow && styles.headerPressableNarrow,
          {
            opacity: pressed ? 0.78 : hovered ? 0.94 : 1,
          },
        ]}
      >
        <View style={styles.headerLeft}>
          <View
            style={[
              styles.winnerDot,
              { backgroundColor: bestDotColor },
            ]}
          />
          <View style={styles.headerTextCol}>
            <View style={styles.headerTitleRow}>
              <Text
                style={[styles.winnerName, { color: colors.textPrimary }]}
                numberOfLines={1}
              >
                {bestCard.cardName}
              </Text>
              {bestChip && (
                <View style={[styles.chip, { backgroundColor: bestChip.bg }]}>
                  <Text
                    style={[styles.chipText, { color: bestChip.text }]}
                    numberOfLines={1}
                  >
                    {bestChip.label}
                  </Text>
                </View>
              )}
            </View>
            <Text
              style={[styles.summaryText, { color: colors.textSecondary }]}
              numberOfLines={3}
            >
              {collapsedSummaryText}
            </Text>
          </View>
        </View>

        <View style={styles.chevronSlot}>
          <AnimatedChevron expanded={expanded}>
            <ChevronDown size={18} color={colors.textSecondary} />
          </AnimatedChevron>
        </View>
      </Pressable>

      {expanded && (
        <View
          style={[
            styles.expandedBody,
            isUltraNarrow && styles.expandedBodyNarrow,
            {
              borderTopWidth: StyleSheet.hairlineWidth,
              borderTopColor: colors.cellBorder,
            },
          ]}
        >
          {rankedCards.map((rec, index) => renderRow(rec, index))}

          {unconfiguredCardCount > 0 && (
            <View
              style={[
                styles.unconfiguredRow,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderTopColor: colors.cellBorder,
                },
              ]}
            >
              <Text style={[styles.unconfiguredText, { color: colors.textMuted }]}>
                {unconfiguredCardCount === 1
                  ? t('card_advisor.unconfigured_one')
                  : interpolate(
                      t('card_advisor.unconfigured_many'),
                      { count: String(unconfiguredCardCount) },
                    )}
              </Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  headerPressable: {
    minHeight: 56,
    paddingHorizontal: 15,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerPressableNarrow: {
    paddingHorizontal: 12,
    gap: 8,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  winnerDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    flexShrink: 0,
  },
  headerTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  winnerName: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  summaryText: {
    fontSize: 12,
    fontWeight: '500',
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  chevronSlot: {
    width: 28,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  chip: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 0,
    maxWidth: '100%',
  },
  chipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  expandedBody: {
    paddingHorizontal: 15,
    paddingBottom: 6,
  },
  expandedBodyNarrow: {
    paddingHorizontal: 12,
  },
  rowBlock: {
    paddingVertical: 11,
    gap: 7,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  rowTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  rowDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  rowCardName: {
    fontSize: 13.5,
    flexShrink: 1,
  },
  rowRightMetric: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6,
    flexShrink: 0,
  },
  rowRightMetricNarrow: {
    flexDirection: 'column',
    alignItems: 'flex-end',
    gap: 1,
  },
  rowFloatValue: {
    fontSize: 13.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  rowDueText: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  floatBarTrack: {
    height: 4,
    borderRadius: 2,
    overflow: 'hidden',
  },
  floatBarFill: {
    height: '100%',
    borderRadius: 2,
  },
  rowMetaBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  rowMetaText: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  unconfiguredRow: {
    paddingVertical: 10,
  },
  unconfiguredText: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
});
