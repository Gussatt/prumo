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
import { format } from 'date-fns';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  ShieldCheck,
  TrendingDown,
} from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { BALANCE_THRESHOLDS, getBalanceSemaphore } from '../../utils/balanceStatus';
import { parseDateKey } from '../../utils/dateKey';
import { getDateLocale } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import type {
  ForecastDriver,
  ForecastRiskAnalysis,
  ForecastRiskEvent,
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
  isDark: boolean,
  colorScheme: Parameters<typeof getBalanceSemaphore>[2],
) {
  switch (event.kind) {
    case 'critical_crossing':
      return getBalanceSemaphore(BALANCE_THRESHOLDS.criticalBelow - 1, isDark, colorScheme);
    case 'already_negative':
    case 'zero_crossing':
      return getBalanceSemaphore(
        event.projectedBalance < BALANCE_THRESHOLDS.criticalBelow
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

export function ForecastRiskBar({
  analysis,
  onJumpToDate,
  isSimulated = false,
  isDesktop = false,
}: ForecastRiskBarProps) {
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();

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
        whenPart = interpolate(t('forecast_risk.negative_in_days'), {
          days: String(headlineEvent.daysUntil),
        });
      } else if (headlineEvent.kind === 'critical_crossing') {
        const hasEarlierNegative = analysis.events.some(
          (e) =>
            e !== headlineEvent &&
            (e.kind === 'already_negative' || e.kind === 'zero_crossing'),
        );
        whenPart = interpolate(
          hasEarlierNegative || headlineEvent.projectedBalance >= 0
            ? t('forecast_risk.critical_in_days')
            : t('forecast_risk.negative_in_days'),
          { days: String(headlineEvent.daysUntil) },
        );
      } else {
        whenPart = interpolate(t('forecast_risk.warning_in_days'), {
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
  }, [analysis, headlineEvent, language, t]);

  const headlineBalance = headlineEvent
    ? headlineEvent.projectedBalance
    : analysis.lowestBalance;
  const headlineBalanceText = formatMoney(headlineBalance, language);

  const detailRows = useMemo<DetailRow[]>(() => {
    const rows: DetailRow[] = [];
    const hasLowestRow = Boolean(analysis.lowestBalanceDateKey);
    const hasRecoveryRow = Boolean(analysis.recoveryDateKey);
    const reservedSlots = (hasLowestRow ? 1 : 0) + (hasRecoveryRow ? 1 : 0);
    const eventSlots = Math.max(0, MAX_DETAIL_ROWS - reservedSlots);

    for (const event of analysis.events.slice(0, eventSlots)) {
      const sem = getSemaphoreForEvent(event, isDark, colorScheme);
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
        dotColor: sem.accent,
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
        dotColor: troughSem.accent,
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
        dotColor: recoverySem.accent,
        a11yLabel: interpolate(t('forecast_risk.a11y_jump_recovery'), {
          date: recoveryDateStr,
        }),
      });
    }

    return rows.slice(0, MAX_DETAIL_ROWS);
  }, [analysis, colorScheme, formatMoney, isDark, language, t]);

  const toggleA11yLabel = expanded
    ? t('forecast_risk.a11y_toggle_collapse')
    : interpolate(t('forecast_risk.a11y_toggle_expand'), {
        summary: `${headlineSummary} ${headlineBalanceText}`,
      });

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
              { backgroundColor: headerSemaphore.bg },
            ]}
          >
            {analysis.status === 'healthy' ? (
              <ShieldCheck size={13} color={headerSemaphore.text} />
            ) : analysis.status === 'warning' ? (
              <TrendingDown size={13} color={headerSemaphore.text} />
            ) : (
              <AlertTriangle size={13} color={headerSemaphore.text} />
            )}
          </View>

          <Text
            style={[styles.headerSummary, { color: colors.textPrimary }]}
            numberOfLines={1}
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
              { backgroundColor: headerSemaphore.bg },
            ]}
          >
            <Text
              style={[styles.balancePillText, { color: headerSemaphore.text }]}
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

      {expanded && detailRows.length > 0 && (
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
                    numberOfLines={1}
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
                      { backgroundColor: row.pillBg },
                    ]}
                  >
                    <ArrowUpRight size={12} color={row.pillText} />
                  </View>
                )}

                <View style={styles.jumpCue}>
                  <Text
                    style={[styles.jumpCueText, { color: colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {t('forecast_risk.jump_cta')}
                  </Text>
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
    borderRadius: 5,
    borderWidth: StyleSheet.hairlineWidth,
  },
  baseChipText: {
    fontSize: 10,
    fontWeight: '600',
  },
  balancePill: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  balancePillText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  chevronWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flexDirection: 'column',
  },
  detailRow: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 8,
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
    gap: 1,
  },
  detailTitle: {
    fontSize: 12,
    fontWeight: '600',
  },
  detailSubtitle: {
    fontSize: 11,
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
  detailBalanceText: {
    fontSize: 12,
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
