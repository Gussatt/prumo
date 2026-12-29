import React, { useCallback, useMemo, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { format } from 'date-fns';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  EyeOff,
  ShieldCheck,
  TrendingDown,
} from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { BALANCE_THRESHOLDS, getBalanceSemaphore } from '../../utils/balanceStatus';
import { parseDateKey } from '../../utils/dateKey';
import { getDateLocale, MASKED_CURRENCY } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import type {
  ForecastDriver,
  ForecastRiskAnalysis,
  ForecastRiskEvent,
  ForecastRiskKind,
} from '../../utils/forecastAlerts';
import { AnimatedChevron } from '../ui/Motion';

export interface ForecastRiskBarProps {
  analysis: ForecastRiskAnalysis;
  onJumpToDate: (dateKey: string) => void;
  isSimulated?: boolean;
  isDesktop?: boolean;
}

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

interface DetailRow {
  key: string;
  dateKey: string;
  title: string;
  subtitle: string;
  amountText: string | null;
  pillBg: string;
  pillText: string;
  dotColor: string;
  a11yLabel: string;
}

const MAX_DETAIL_ROWS = 4;

const DETAIL_SEVERITY_RANK: Record<ForecastRiskKind, number> = {
  already_negative: 0,
  critical_crossing: 1,
  zero_crossing: 2,
  warning_crossing: 3,
};

function formatShortDateKey(dateKey: string, language: Language): string {
  const parsed = parseDateKey(dateKey);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function formatDriverLabel(driver: ForecastDriver, t: (key: string) => string): string {
  if (driver.kind === 'virtual_daily') {
    return t('forecast_risk.driver_virtual_daily');
  }
  if (driver.kind === 'card_due') {
    return driver.label || t('forecast_risk.driver_untitled_card');
  }
  return driver.label || t('forecast_risk.driver_untitled_tx');
}

function formatRelativeDay(daysUntil: number, t: (key: string) => string): string {
  if (daysUntil <= 0) return t('forecast_risk.today');
  if (daysUntil === 1) return t('forecast_risk.tomorrow');
  return interpolate(t('forecast_risk.in_days'), { days: String(daysUntil) });
}

function getSemaphoreForStatus(
  status: ForecastRiskAnalysis['status'],
  isDark: boolean,
  colorScheme: Parameters<typeof getBalanceSemaphore>[2],
) {
  switch (status) {
    case 'critical':
      return getBalanceSemaphore(BALANCE_THRESHOLDS.criticalBelow - 1, isDark, colorScheme);
    case 'negative':
      return getBalanceSemaphore(-1, isDark, colorScheme);
    case 'warning':
      return getBalanceSemaphore(BALANCE_THRESHOLDS.warningBelow - 1, isDark, colorScheme);
    case 'healthy':
      return getBalanceSemaphore(BALANCE_THRESHOLDS.goodBelow + 1, isDark, colorScheme);
  }
}

function getSemaphoreForEvent(
  event: ForecastRiskEvent,
  isCriticalStatus: boolean,
  isDark: boolean,
  colorScheme: Parameters<typeof getBalanceSemaphore>[2],
) {
  switch (event.kind) {
    case 'critical_crossing':
      return getBalanceSemaphore(BALANCE_THRESHOLDS.criticalBelow - 1, isDark, colorScheme);
    case 'already_negative':
    case 'zero_crossing':
      return getBalanceSemaphore(
        isCriticalStatus && event.projectedBalance < BALANCE_THRESHOLDS.criticalBelow
          ? BALANCE_THRESHOLDS.criticalBelow - 1
          : -1,
        isDark,
        colorScheme,
      );
    case 'warning_crossing':
      return getBalanceSemaphore(BALANCE_THRESHOLDS.warningBelow - 1, isDark, colorScheme);
  }
}

function getEventRowTitle(event: ForecastRiskEvent, t: (key: string) => string): string {
  switch (event.kind) {
    case 'already_negative':
      return t('forecast_risk.event_already_negative');
    case 'zero_crossing':
      return t('forecast_risk.event_zero_crossing');
    case 'critical_crossing':
      return t('forecast_risk.event_critical_crossing');
    case 'warning_crossing':
      return t('forecast_risk.event_warning_crossing');
  }
}

function selectDetailEvents(events: ForecastRiskEvent[], limit: number): ForecastRiskEvent[] {
  if (limit <= 0) return [];
  if (events.length <= limit) return events;

  const prioritized = [...events].sort((a, b) => {
    const rankDiff = DETAIL_SEVERITY_RANK[a.kind] - DETAIL_SEVERITY_RANK[b.kind];
    if (rankDiff !== 0) return rankDiff;
    return a.daysUntil - b.daysUntil;
  });

  const picked = prioritized.slice(0, limit);
  picked.sort((a, b) => {
    if (a.daysUntil !== b.daysUntil) return a.daysUntil - b.daysUntil;
    return DETAIL_SEVERITY_RANK[a.kind] - DETAIL_SEVERITY_RANK[b.kind];
  });
  return picked;
}

export function ForecastRiskBar({
  analysis,
  onJumpToDate,
  isSimulated = false,
  isDesktop = false,
}: ForecastRiskBarProps) {
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const { width } = useWindowDimensions();
  const isCompact = !isDesktop && width < 400;

  const [expanded, setExpanded] = useState(false);

  const handleToggle = useCallback(() => {
    if (Platform.OS !== 'web') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setExpanded((prev) => !prev);
  }, []);

  const headerSemaphore = useMemo(
    () => getSemaphoreForStatus(analysis.status, isDark, colorScheme),
    [analysis.status, isDark, colorScheme],
  );

  const headlineEvent = useMemo(() => {
    if (analysis.events.length === 0) return null;
    const negativeOrCritical = analysis.events.find(
      (e) =>
        e.kind === 'already_negative' ||
        e.kind === 'zero_crossing' ||
        e.kind === 'critical_crossing',
    );
    return negativeOrCritical ?? analysis.events[0];
  }, [analysis.events]);

  const headlineSummary = useMemo(() => {
    if (hideBalances) {
      return interpolate(t('forecast_risk.privacy_summary'), {
        days: String(analysis.horizonDays),
      });
    }

    if (analysis.status === 'healthy') {
      return interpolate(t('forecast_risk.healthy_summary'), {
        days: String(analysis.horizonDays),
      });
    }

    if (headlineEvent) {
      let whenPart: string;
      if (headlineEvent.kind === 'already_negative') {
        whenPart = t('forecast_risk.negative_today');
      } else if (headlineEvent.kind === 'zero_crossing') {
        whenPart =
          headlineEvent.daysUntil <= 0
            ? t('forecast_risk.negative_today')
            : interpolate(t('forecast_risk.negative_in_days'), {
                days: String(headlineEvent.daysUntil),
              });
      } else if (headlineEvent.kind === 'critical_crossing') {
        const hasEarlierNegative = analysis.events.some(
          (e) =>
            e !== headlineEvent &&
            e.daysUntil < headlineEvent.daysUntil &&
            (e.kind === 'already_negative' || e.kind === 'zero_crossing'),
        );
        if (headlineEvent.daysUntil <= 0) {
          whenPart =
            hasEarlierNegative || headlineEvent.projectedBalance >= 0
              ? t('forecast_risk.critical_today')
              : t('forecast_risk.negative_today');
        } else {
          whenPart = interpolate(
            hasEarlierNegative || headlineEvent.projectedBalance >= 0
              ? t('forecast_risk.critical_in_days')
              : t('forecast_risk.negative_in_days'),
            { days: String(headlineEvent.daysUntil) },
          );
        }
      } else {
        whenPart =
          headlineEvent.daysUntil <= 0
            ? t('forecast_risk.warning_today')
            : interpolate(t('forecast_risk.warning_in_days'), {
                days: String(headlineEvent.daysUntil),
              });
      }

      const datePart = formatShortDateKey(headlineEvent.dateKey, language);
      const driverPart = headlineEvent.primaryDriver
        ? formatDriverLabel(headlineEvent.primaryDriver, t)
        : '';
      return [whenPart, datePart, driverPart].filter(Boolean).join(' · ');
    }

    const steadyPart = interpolate(t('forecast_risk.warning_steady'), {
      days: String(analysis.horizonDays),
    });
    const datePart = analysis.lowestBalanceDateKey
      ? formatShortDateKey(analysis.lowestBalanceDateKey, language)
      : '';
    const driverPart = analysis.lowestDayDriver
      ? formatDriverLabel(analysis.lowestDayDriver, t)
      : '';
    return [steadyPart, datePart, driverPart].filter(Boolean).join(' · ');
  }, [analysis, headlineEvent, hideBalances, language, t]);

  const headlineBalance = headlineEvent
    ? headlineEvent.projectedBalance
    : analysis.lowestBalance;
  const headlineBalanceText = hideBalances
    ? MASKED_CURRENCY
    : formatMoney(headlineBalance, language);

  const detailRows = useMemo<DetailRow[]>(() => {
    if (hideBalances) return [];

    const rows: DetailRow[] = [];
    const isCriticalStatus = analysis.status === 'critical';
    const hasLowestRow = Boolean(analysis.lowestBalanceDateKey);
    const hasRecoveryRow = Boolean(analysis.recoveryDateKey);
    const reservedSlots = (hasLowestRow ? 1 : 0) + (hasRecoveryRow ? 1 : 0);
    const eventSlots = Math.max(0, MAX_DETAIL_ROWS - reservedSlots);
    const selectedEvents = selectDetailEvents(analysis.events, eventSlots);

    for (const event of selectedEvents) {
      const sem = getSemaphoreForEvent(event, isCriticalStatus, isDark, colorScheme);
      const title = getEventRowTitle(event, t);
      const dateStr = formatShortDateKey(event.dateKey, language);
      const relative = formatRelativeDay(event.daysUntil, t);
      const driverSuffix = event.primaryDriver
        ? `${formatDriverLabel(event.primaryDriver, t)} (${formatMoney(event.primaryDriver.amount, language)})`
        : '';
      const subtitle = [relative, dateStr, driverSuffix].filter(Boolean).join(' · ');
      const amountText = formatMoney(event.projectedBalance, language);

      rows.push({
        key: `event_${event.id}`,
        dateKey: event.dateKey,
        title,
        subtitle,
        amountText,
        pillBg: sem.bg,
        pillText: sem.text,
        dotColor: sem.text,
        a11yLabel: interpolate(t('forecast_risk.a11y_jump_row'), {
          title,
          date: dateStr,
          balance: amountText,
        }),
      });
    }

    if (hasLowestRow) {
      const troughSem = getSemaphoreForStatus(analysis.status, isDark, colorScheme);
      const troughTitle = interpolate(t('forecast_risk.lowest_trough_title'), {
        days: String(analysis.horizonDays),
      });
      const troughDateStr = formatShortDateKey(analysis.lowestBalanceDateKey, language);
      const driverSuffix = analysis.lowestDayDriver
        ? `${formatDriverLabel(analysis.lowestDayDriver, t)} (${formatMoney(analysis.lowestDayDriver.amount, language)})`
        : '';
      const noRecoveryNote =
        !hasRecoveryRow &&
        (analysis.status === 'negative' || analysis.status === 'critical')
          ? interpolate(t('forecast_risk.no_recovery'), {
              days: String(analysis.horizonDays),
            })
          : '';
      const subtitle = [troughDateStr, driverSuffix, noRecoveryNote]
        .filter(Boolean)
        .join(' · ');
      const amountText = formatMoney(analysis.lowestBalance, language);

      rows.push({
        key: `trough_${analysis.lowestBalanceDateKey}`,
        dateKey: analysis.lowestBalanceDateKey,
        title: troughTitle,
        subtitle,
        amountText,
        pillBg: troughSem.bg,
        pillText: troughSem.text,
        dotColor: troughSem.text,
        a11yLabel: interpolate(t('forecast_risk.a11y_jump_row'), {
          title: troughTitle,
          date: troughDateStr,
          balance: amountText,
        }),
      });
    }

    if (analysis.recoveryDateKey) {
      const recoverySem = getBalanceSemaphore(
        BALANCE_THRESHOLDS.goodBelow + 1,
        isDark,
        colorScheme,
      );
      const recoveryDateStr = formatShortDateKey(analysis.recoveryDateKey, language);
      const recoveryTitle = t('forecast_risk.recovery_on');

      rows.push({
        key: `recovery_${analysis.recoveryDateKey}`,
        dateKey: analysis.recoveryDateKey,
        title: recoveryTitle,
        subtitle: recoveryDateStr,
        amountText: null,
        pillBg: recoverySem.bg,
        pillText: recoverySem.text,
        dotColor: recoverySem.text,
        a11yLabel: interpolate(t('forecast_risk.a11y_jump_recovery'), {
          date: recoveryDateStr,
        }),
      });
    }

    return rows.slice(0, MAX_DETAIL_ROWS);
  }, [analysis, colorScheme, formatMoney, hideBalances, isDark, language, t]);

  const toggleA11yLabel = expanded
    ? t('forecast_risk.a11y_toggle_collapse')
    : hideBalances
      ? t('forecast_risk.a11y_privacy_toggle_expand')
      : interpolate(t('forecast_risk.a11y_toggle_expand'), {
          summary: `${headlineSummary} ${headlineBalanceText}`,
        });

  const neutralChipStyle = {
    backgroundColor: colors.cardBg,
    borderColor: colors.border,
    borderWidth: StyleSheet.hairlineWidth,
  };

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
          <View
            style={[
              styles.statusIconWrap,
              hideBalances
                ? neutralChipStyle
                : { backgroundColor: headerSemaphore.bg },
            ]}
          >
            {hideBalances ? (
              <EyeOff size={13} color={colors.textSecondary} />
            ) : analysis.status === 'healthy' ? (
              <ShieldCheck size={13} color={headerSemaphore.text} />
            ) : analysis.status === 'warning' ? (
              <TrendingDown size={13} color={headerSemaphore.text} />
            ) : (
              <AlertTriangle size={13} color={headerSemaphore.text} />
            )}
          </View>

          <Text
            style={[styles.headerSummary, { color: colors.textPrimary }]}
            numberOfLines={isCompact ? 2 : 1}
            ellipsizeMode="tail"
          >
            {headlineSummary}
          </Text>
        </View>

        <View style={styles.headerRight}>
          {isSimulated && (
            <View
              style={[
                styles.baseChip,
                {
                  backgroundColor: colors.cardBg,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text
                style={[styles.baseChipText, { color: colors.textSecondary }]}
                numberOfLines={1}
              >
                {t('forecast_risk.base_chip')}
              </Text>
            </View>
          )}

          <View
            style={[
              styles.balancePill,
              hideBalances
                ? neutralChipStyle
                : { backgroundColor: headerSemaphore.bg },
            ]}
          >
            <Text
              style={[
                styles.balancePillText,
                { color: hideBalances ? colors.textSecondary : headerSemaphore.text },
              ]}
              numberOfLines={1}
            >
              {headlineBalanceText}
            </Text>
          </View>

          <AnimatedChevron expanded={expanded} style={styles.chevronWrap}>
            <ChevronDown size={16} color={colors.textMuted} />
          </AnimatedChevron>
        </View>
      </Pressable>

      {expanded && hideBalances && (
        <View
          style={[
            styles.privacyRow,
            isDesktop && styles.detailRowDesktop,
            { borderTopColor: colors.border },
          ]}
        >
          <EyeOff size={13} color={colors.textMuted} />
          <Text
            style={[styles.privacyRowText, { color: colors.textSecondary }]}
            numberOfLines={2}
          >
            {t('forecast_risk.privacy_detail_hidden')}
          </Text>
        </View>
      )}

      {expanded && !hideBalances && detailRows.length > 0 && (
        <View style={styles.body}>
          {detailRows.map((row) => (
            <Pressable
              key={row.key}
              onPress={() => onJumpToDate(row.dateKey)}
              accessibilityRole="button"
              accessibilityLabel={row.a11yLabel}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.detailRow,
                isDesktop && styles.detailRowDesktop,
                {
                  borderTopColor: colors.border,
                  backgroundColor: pressed
                    ? colors.cardBg
                    : hovered
                      ? colors.cardBg
                      : 'transparent',
                },
              ]}
            >
              <View style={styles.detailLeft}>
                <View
                  style={[
                    styles.detailDot,
                    { backgroundColor: row.dotColor },
                  ]}
                />
                <View style={styles.detailTextCol}>
                  <Text
                    style={[styles.detailTitle, { color: colors.textPrimary }]}
                    numberOfLines={1}
                  >
                    {row.title}
                  </Text>
                  <Text
                    style={[styles.detailSubtitle, { color: colors.textSecondary }]}
                    numberOfLines={2}
                    ellipsizeMode="tail"
                  >
                    {row.subtitle}
                  </Text>
                </View>
              </View>

              <View style={styles.detailRight}>
                {row.amountText !== null ? (
                  <View
                    style={[
                      styles.detailBalancePill,
                      { backgroundColor: row.pillBg },
                    ]}
                  >
                    <Text
                      style={[styles.detailBalanceText, { color: row.pillText }]}
                      numberOfLines={1}
                    >
                      {row.amountText}
                    </Text>
                  </View>
                ) : (
                  <View
                    style={[
                      styles.detailBalancePill,
                      styles.recoveryIconPill,
                      { backgroundColor: row.pillBg },
                    ]}
                  >
                    <ArrowUpRight size={12} color={row.pillText} />
                  </View>
                )}

                <View style={styles.jumpCue}>
                  {!isCompact && (
                    <Text
                      style={[styles.jumpCueText, { color: colors.textSecondary }]}
                      numberOfLines={1}
                    >
                      {t('forecast_risk.jump_cta')}
                    </Text>
                  )}
                  <ChevronRight size={14} color={colors.textMuted} />
                </View>
              </View>
            </Pressable>
          ))}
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
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    gap: 8,
  },
  statusIconWrap: {
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  headerSummary: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: '600',
    flex: 1,
    minWidth: 0,
    fontVariant: ['tabular-nums'],
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  baseChip: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  baseChipText: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  balancePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  balancePillText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  chevronWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  privacyRow: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  privacyRowText: {
    fontSize: 12,
    lineHeight: 16,
    flex: 1,
  },
  body: {
    flexDirection: 'column',
  },
  detailRow: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  detailRowDesktop: {
    paddingHorizontal: 16,
  },
  detailLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    minWidth: 0,
    gap: 8,
  },
  detailDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    flexShrink: 0,
  },
  detailTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  detailTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  detailSubtitle: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  detailRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  detailBalancePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  recoveryIconPill: {
    minHeight: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailBalanceText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  jumpCue: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 1,
  },
  jumpCueText: {
    fontSize: 11,
    fontWeight: '600',
  },
});
