import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { format } from 'date-fns';
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronRight,
  CreditCard as CreditCardIcon,
  Layers,
  RotateCw,
} from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { getDateLocale } from '../../utils/format';
import { BALANCE_THRESHOLDS, getBalanceSemaphore } from '../../utils/balanceStatus';
import { hexToRgba } from '../../utils/color';
import { parseDateKey } from '../../utils/dateKey';
import { interpolate } from '../../utils/interpolate';
import { cleanTransactionDescription } from '../../utils/transactionDescription';
import type {
  UpcomingBillItem,
  UpcomingBillsSummary,
} from '../../utils/upcomingBills';
import { AnimatedChevron } from '../ui/Motion';

const UPCOMING_EXPANDED_KEY = '@prumo_upcoming_bills_expanded';

export interface UpcomingBillsStripProps {
  summary: UpcomingBillsSummary;
  onPressTransaction: (sourceId: string) => void;
  onPressCard: (cardId: string) => void;
  onMarkPaid?: (item: UpcomingBillItem) => void;
  isDesktop?: boolean;
}

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

function formatShortDueDate(dueDateKey: string, language: Language): string {
  const parsed = parseDateKey(dueDateKey);
  if (Number.isNaN(parsed.getTime())) return dueDateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function formatRelativeDue(daysUntil: number, t: (key: string) => string): string {
  if (daysUntil < 0) {
    return interpolate(t('upcoming.overdue_days'), { days: String(Math.abs(daysUntil)) });
  }
  if (daysUntil === 0) return t('upcoming.due_today');
  if (daysUntil === 1) return t('upcoming.due_tomorrow');
  return interpolate(t('upcoming.due_in_days'), { days: String(daysUntil) });
}

function getItemMetaLabel(item: UpcomingBillItem, t: (key: string) => string): string {
  if (item.kind === 'card_due') {
    const count = item.statementChargeCount ?? 0;
    if (count === 1) return t('upcoming.statement_charges_one');
    if (count > 1) {
      return interpolate(t('upcoming.statement_charges_many'), { count: String(count) });
    }
    return t('upcoming.kind_card_due');
  }
  if (item.kind === 'installment') {
    if (item.installmentIndex != null && item.installmentTotal != null) {
      return interpolate(t('upcoming.installment_progress'), {
        index: String(item.installmentIndex),
        total: String(item.installmentTotal),
      });
    }
    return t('upcoming.kind_installment');
  }
  return t('upcoming.kind_recurring');
}

export function UpcomingBillsStrip({
  summary,
  onPressTransaction,
  onPressCard,
  onMarkPaid,
  isDesktop = false,
}: UpcomingBillsStripProps) {
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { width } = useWindowDimensions();
  const isUltraNarrow = !isDesktop && width < 360;
  const isStackedHeader = !isDesktop && width < 480;

  const [expanded, setExpanded] = useState<boolean>(() => {
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      try {
        return localStorage.getItem(UPCOMING_EXPANDED_KEY) === 'true';
      } catch {
        // Ignore storage read errors
      }
    }
    return false;
  });

  useEffect(() => {
    if (Platform.OS === 'web') return;
    let cancelled = false;
    AsyncStorage.getItem(UPCOMING_EXPANDED_KEY)
      .then((saved) => {
        if (cancelled) return;
        if (saved === 'true') setExpanded(true);
        else if (saved === 'false') setExpanded(false);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggle = useCallback(() => {
    if (Platform.OS !== 'web') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setExpanded((prev) => {
      const next = !prev;
      const serialized = next ? 'true' : 'false';
      if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(UPCOMING_EXPANDED_KEY, serialized);
        } catch {
          // Ignore storage write errors
        }
      } else {
        AsyncStorage.setItem(UPCOMING_EXPANDED_KEY, serialized).catch(() => {});
      }
      return next;
    });
  }, []);

  const handlePressItem = useCallback(
    (item: UpcomingBillItem) => {
      if (item.kind === 'card_due' && item.cardId) {
        onPressCard(item.cardId);
        return;
      }
      if (item.sourceId) {
        onPressTransaction(item.sourceId);
        return;
      }
      if (item.cardId) {
        onPressCard(item.cardId);
      }
    },
    [onPressCard, onPressTransaction],
  );

  if (summary.itemCount === 0) {
    return null;
  }

  const dangerColor = isDark ? colors.redDark : colors.red;
  const criticalSem = getBalanceSemaphore(
    BALANCE_THRESHOLDS.criticalBelow - 1,
    isDark,
    colorScheme,
  );
  const cautionColor = colors.amber;
  const cardFallbackColor = isDark ? colors.purpleDark : colors.purple;
  const pillAlpha = isDark ? 0.18 : 0.13;

  const headerIconColor =
    summary.overdueCount > 0 || summary.dueTodayCount > 0
      ? dangerColor
      : summary.dueSoonCount > 0
        ? colors.brandText
        : colors.textSecondary;

  const urgencyBadge =
    summary.overdueCount > 0
      ? {
          label:
            summary.overdueCount === 1
              ? t('upcoming.overdue_badge_one')
              : interpolate(t('upcoming.overdue_badge_many'), {
                  count: String(summary.overdueCount),
                }),
          bg: criticalSem.bg,
          text: criticalSem.text,
        }
      : summary.dueTodayCount > 0
        ? {
            label:
              summary.dueTodayCount === 1
                ? t('upcoming.today_badge_one')
                : interpolate(t('upcoming.today_badge_many'), {
                    count: String(summary.dueTodayCount),
                  }),
            bg: criticalSem.bg,
            text: criticalSem.text,
          }
        : null;

  const toggleA11yLabel = expanded
    ? t('upcoming.a11y_toggle_collapse')
    : interpolate(t('upcoming.a11y_toggle_expand'), { count: String(summary.itemCount) });

  return (
    <View
      style={[
        styles.wrapper,
        {
          backgroundColor: colors.surface,
          borderBottomColor: colors.border,
        },
      ]}
    >
      <Pressable
        onPress={handleToggle}
        accessibilityRole="button"
        accessibilityLabel={toggleA11yLabel}
        accessibilityState={{ expanded }}
        style={({ pressed, hovered }: WebPressableState) => [
          styles.headerRow,
          isDesktop && styles.headerRowDesktop,
          isUltraNarrow && styles.headerRowNarrow,
          { opacity: pressed ? 0.78 : hovered ? 0.92 : 1 },
        ]}
      >
        <View
          style={[
            styles.headerLeft,
            isStackedHeader && styles.headerLeftStacked,
            isUltraNarrow && styles.headerLeftNarrow,
          ]}
        >
          <View style={[styles.headerTitleGroup, isStackedHeader && styles.headerTitleGroupStacked]}>
            <CalendarClock size={15} color={headerIconColor} />
            <Text
              style={[styles.headerTitle, { color: colors.textPrimary }]}
              numberOfLines={1}
            >
              {t('upcoming.title')}
            </Text>
            <Text style={[styles.countPillText, { color: colors.textMuted }]} numberOfLines={1}>
              · {summary.itemCount}
            </Text>
          </View>
          {urgencyBadge && (
            <View
              style={[
                styles.urgencyPill,
                isStackedHeader && styles.urgencyPillStacked,
                { backgroundColor: urgencyBadge.bg },
              ]}
            >
              <Text
                style={[styles.urgencyPillText, { color: urgencyBadge.text }]}
                numberOfLines={1}
              >
                {urgencyBadge.label}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.headerRight}>
          {summary.totalAmount > 0 && (
            <View style={[styles.urgencyPill, { backgroundColor: colors.brandSoft }]}>
              <Text
                style={[styles.totalText, { color: colors.brandText }]}
                numberOfLines={1}
              >
                {formatMoney(summary.totalAmount, language)}
              </Text>
            </View>
          )}
          <AnimatedChevron expanded={expanded} style={styles.chevronWrap}>
            <ChevronDown size={16} color={colors.textMuted} />
          </AnimatedChevron>
        </View>
      </Pressable>

      {expanded && (
        <View style={[styles.body, { borderTopColor: colors.border }]}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={Platform.OS === 'web'}
            contentContainerStyle={[
              styles.scrollContent,
              isDesktop && styles.scrollContentDesktop,
            ]}
          >
            {summary.items.map((item) => {
              const displayTitle =
                cleanTransactionDescription(item.title) ||
                item.title ||
                (item.kind === 'card_due'
                  ? t('upcoming.untitled_card')
                  : t('upcoming.untitled_bill'));
              const relativeDue = formatRelativeDue(item.daysUntil, t);
              const shortDate = formatShortDueDate(item.dueDateKey, language);
              const dueLabel =
                item.daysUntil === 0 ? relativeDue : `${relativeDue} · ${shortDate}`;
              const isZeroChargeCard = item.kind === 'card_due' && item.amount === 0;
              const formattedAmount = isZeroChargeCard
                ? t('upcoming.statement_no_charges')
                : formatMoney(item.amount, language);
              const metaLabel = getItemMetaLabel(item, t);

              const isUrgent = item.urgency === 'overdue' || item.urgency === 'today';
              const dueBg = isUrgent
                ? criticalSem.bg
                : item.urgency === 'soon'
                  ? hexToRgba(cautionColor, pillAlpha)
                  : colors.surface;
              const dueTextColor = isUrgent
                ? criticalSem.text
                : item.urgency === 'soon'
                  ? colors.brandText
                  : colors.textSecondary;

              const canMarkPaid =
                Boolean(onMarkPaid) && item.kind === 'recurring' && isUrgent;

              const itemA11yLabel = interpolate(
                item.kind === 'card_due'
                  ? t('upcoming.a11y_open_card')
                  : t('upcoming.a11y_open_bill'),
                {
                  title: displayTitle,
                  when: dueLabel,
                  amount: formattedAmount,
                },
              );

              return (
                <Pressable
                  key={item.id}
                  onPress={() => handlePressItem(item)}
                  accessibilityRole="button"
                  accessibilityLabel={itemA11yLabel}
                  style={({ pressed, hovered }: WebPressableState) => [
                    styles.chip,
                    {
                      backgroundColor: colors.cardBg,
                      borderColor: colors.border,
                      opacity: pressed ? 0.78 : hovered ? 0.94 : 1,
                    },
                  ]}
                >
                  <View style={styles.chipTopRow}>
                    {item.kind === 'card_due' ? (
                      <CreditCardIcon size={14} color={item.cardColor || cardFallbackColor} />
                    ) : item.kind === 'installment' ? (
                      <Layers size={14} color={colors.brandText} />
                    ) : (
                      <RotateCw size={14} color={colors.textSecondary} />
                    )}

                    <View style={[styles.duePill, { backgroundColor: dueBg }]}>
                      <Text
                        style={[styles.duePillText, { color: dueTextColor }]}
                        numberOfLines={1}
                      >
                        {dueLabel}
                      </Text>
                    </View>
                  </View>

                  <Text
                    style={[styles.chipTitle, { color: colors.textPrimary }]}
                    numberOfLines={2}
                  >
                    {displayTitle}
                  </Text>

                  <View style={styles.chipBottomRow}>
                    <View style={styles.chipBottomLeft}>
                      <Text
                        style={[
                          isZeroChargeCard ? styles.chipMutedAmount : styles.chipAmount,
                          {
                            color: isZeroChargeCard ? colors.textMuted : colors.textPrimary,
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {formattedAmount}
                      </Text>
                      <Text
                        style={[styles.chipMeta, { color: colors.textSecondary }]}
                        numberOfLines={1}
                      >
                        {metaLabel}
                      </Text>
                    </View>
                    <ChevronRight size={14} color={colors.textMuted} />
                  </View>

                  {canMarkPaid && onMarkPaid && (
                    <Pressable
                      onPress={(e) => {
                        e.stopPropagation?.();
                        onMarkPaid(item);
                      }}
                      hitSlop={6}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('upcoming.mark_paid')}: ${displayTitle}`}
                      style={({ pressed, hovered }: WebPressableState) => [
                        styles.markPaidBtn,
                        {
                          backgroundColor: colors.brandSoft,
                          opacity: pressed ? 0.72 : hovered ? 0.88 : 1,
                        },
                      ]}
                    >
                      <Check size={13} color={colors.brandText} strokeWidth={2.4} />
                      <Text
                        style={[styles.markPaidText, { color: colors.brandText }]}
                        numberOfLines={1}
                      >
                        {t('upcoming.mark_paid')}
                      </Text>
                    </Pressable>
                  )}
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerRowDesktop: {
    paddingHorizontal: 16,
  },
  headerRowNarrow: {
    paddingHorizontal: 12,
    alignItems: 'center',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    gap: 7,
    flexWrap: 'nowrap',
  },
  headerLeftStacked: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 4,
  },
  headerLeftNarrow: {
    rowGap: 4,
    columnGap: 6,
  },
  headerTitleGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  headerTitleGroupStacked: {
    flexShrink: 0,
  },
  headerTitle: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  countPillText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  urgencyPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    flexShrink: 1,
  },
  urgencyPillStacked: {
    flexShrink: 0,
    alignSelf: 'flex-start',
  },
  urgencyPillNarrow: {
    flexShrink: 0,
  },
  urgencyPillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  totalText: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  chevronWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
    flexDirection: 'row',
  },
  scrollContentDesktop: {
    paddingHorizontal: 16,
  },
  chip: {
    minWidth: 184,
    maxWidth: 236,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 5,
  },
  chipTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  duePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
    flexShrink: 1,
  },
  duePillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  chipTitle: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 17,
  },
  chipBottomRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: 6,
  },
  chipBottomLeft: {
    flex: 1,
    minWidth: 0,
  },
  chipAmount: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  chipMutedAmount: {
    fontSize: 12,
    fontWeight: '600',
  },
  chipMeta: {
    fontSize: 11,
    marginTop: 1,
  },
  markPaidBtn: {
    marginTop: 4,
    minHeight: 34,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
  },
  markPaidText: {
    fontSize: 12,
    fontWeight: '600',
  },
});
