import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { format } from 'date-fns';
import {
  CalendarClock,
  ChevronDown,
  ChevronRight,
  CreditCard as CreditCardIcon,
  Layers,
  RotateCw,
} from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import type { Language } from '../../context/translations';
import { formatCurrency, getDateLocale } from '../../utils/format';
import { parseDateKey } from '../../utils/dateKey';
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
  isDesktop?: boolean;
}

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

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

function formatShortDueDate(dueDateKey: string, language: Language): string {
  const parsed = parseDateKey(dueDateKey);
  if (Number.isNaN(parsed.getTime())) return dueDateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function formatRelativeDue(daysUntil: number, t: (key: string) => string): string {
  if (daysUntil <= 0) return t('upcoming.due_today');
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
  isDesktop = false,
}: UpcomingBillsStripProps) {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();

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
  const cautionColor = colors.amber;
  const cardFallbackColor = isDark ? colors.purpleDark : colors.purple;
  const pillAlpha = isDark ? 0.18 : 0.13;

  const headerIconColor =
    summary.dueTodayCount > 0
      ? dangerColor
      : summary.dueSoonCount > 0
        ? colors.brandText
        : colors.textSecondary;

  const urgencyBadge =
    summary.dueTodayCount > 0
      ? {
          label:
            summary.dueTodayCount === 1
              ? t('upcoming.today_badge_one')
              : interpolate(t('upcoming.today_badge_many'), {
                  count: String(summary.dueTodayCount),
                }),
          bg: hexToRgba(dangerColor, pillAlpha),
          text: dangerColor,
        }
      : summary.dueSoonCount > 0
        ? {
            label:
              summary.dueSoonCount === 1
                ? t('upcoming.soon_badge_one')
                : interpolate(t('upcoming.soon_badge_many'), {
                    count: String(summary.dueSoonCount),
                  }),
            bg: hexToRgba(cautionColor, pillAlpha),
            text: colors.brandText,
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
          { opacity: pressed ? 0.78 : hovered ? 0.92 : 1 },
        ]}
      >
        <View style={styles.headerLeft}>
          <CalendarClock size={15} color={headerIconColor} />
          <Text
            style={[styles.headerTitle, { color: colors.textPrimary }]}
            numberOfLines={1}
          >
            {t('upcoming.title')}
          </Text>
          <View
            style={[
              styles.countPill,
              {
                backgroundColor: colors.cardBg,
                borderColor: colors.border,
              },
            ]}
          >
            <Text style={[styles.countPillText, { color: colors.textSecondary }]}>
              {summary.itemCount} · {t('upcoming.window_badge')}
            </Text>
          </View>
          {urgencyBadge && (
            <View
              style={[
                styles.urgencyPill,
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
            <Text
              style={[styles.totalText, { color: colors.textPrimary }]}
              numberOfLines={1}
            >
              {formatCurrency(summary.totalAmount, language)}
            </Text>
          )}
          <AnimatedChevron expanded={expanded} style={styles.chevronWrap}>
            <ChevronDown size={16} color={colors.textSecondary} />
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
                : formatCurrency(item.amount, language);
              const metaLabel = getItemMetaLabel(item, t);

              const dueBg =
                item.urgency === 'today'
                  ? hexToRgba(dangerColor, pillAlpha)
                  : item.urgency === 'soon'
                    ? hexToRgba(cautionColor, pillAlpha)
                    : colors.surface;
              const dueTextColor =
                item.urgency === 'today'
                  ? dangerColor
                  : item.urgency === 'soon'
                    ? colors.brandText
                    : colors.textSecondary;

              const chipBorderColor =
                item.urgency === 'today'
                  ? hexToRgba(dangerColor, isDark ? 0.52 : 0.42)
                  : colors.border;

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
                      borderColor: chipBorderColor,
                      opacity: pressed ? 0.78 : hovered ? 0.94 : 1,
                    },
                  ]}
                >
                  <View style={styles.chipTopRow}>
                    {item.kind === 'card_due' ? (
                      <View
                        style={[
                          styles.kindBadge,
                          { backgroundColor: item.cardColor || cardFallbackColor },
                        ]}
                      >
                        <CreditCardIcon size={12} color="#FFFFFF" />
                      </View>
                    ) : item.kind === 'installment' ? (
                      <View
                        style={[
                          styles.kindBadge,
                          { backgroundColor: colors.brandSoft },
                        ]}
                      >
                        <Layers size={12} color={colors.brandText} />
                      </View>
                    ) : (
                      <View
                        style={[
                          styles.kindBadge,
                          { backgroundColor: colors.surface },
                        ]}
                      >
                        <RotateCw size={12} color={colors.textSecondary} />
                      </View>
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
                    numberOfLines={1}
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
    borderBottomWidth: 1,
  },
  headerRow: {
    minHeight: 42,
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
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    gap: 7,
    flexWrap: 'nowrap',
  },
  headerTitle: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
  countPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  countPillText: {
    fontSize: 11,
    fontWeight: '600',
  },
  urgencyPill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    flexShrink: 1,
  },
  urgencyPillText: {
    fontSize: 11,
    fontWeight: '700',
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
    minWidth: 174,
    maxWidth: 226,
    borderRadius: 12,
    borderWidth: 1,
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
  kindBadge: {
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  duePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    flexShrink: 1,
  },
  duePillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  chipTitle: {
    fontSize: 13,
    fontWeight: '700',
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
});
