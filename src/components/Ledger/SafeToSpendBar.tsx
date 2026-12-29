import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { format } from 'date-fns';
import {
  ChevronRight,
  CreditCard as CreditCardIcon,
  PiggyBank,
  Receipt,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react-native';
import type { CreditCard } from '../../db/db';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { useAppTheme } from '../../styles/theme';
import { BALANCE_THRESHOLDS, getBalanceSemaphore } from '../../utils/balanceStatus';
import { ensureBadgeTextTone } from '../../utils/color';
import { parseDateKey } from '../../utils/dateKey';
import { getDateLocale } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import { MOTION } from '../../utils/motionConfig';
import type {
  SafeToSpendObligation,
  SafeToSpendResult,
} from '../../utils/safeToSpend';
import { ResponsiveModal } from '../ui/ResponsiveModal';

export interface SafeToSpendBarProps {
  result: SafeToSpendResult;
  creditCards?: CreditCard[];
  onPressTransaction: (sourceId: string) => void;
  onPressCard: (cardId: string) => void;
  isDesktop?: boolean;
}

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

function formatShortDate(dateKey: string, language: Language): string {
  const parsed = parseDateKey(dateKey);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function getObligationKindLabel(
  kind: SafeToSpendObligation['kind'],
  t: (key: string) => string,
): string {
  switch (kind) {
    case 'card_due':
      return t('safe_spend.kind_card_due');
    case 'savings':
      return t('safe_spend.kind_savings');
    case 'scheduled_daily':
      return t('safe_spend.kind_scheduled_daily');
    case 'expense':
    default:
      return t('safe_spend.kind_expense');
  }
}

export function SafeToSpendBar({
  result,
  creditCards = [],
  onPressTransaction,
  onPressCard,
  isDesktop = false,
}: SafeToSpendBarProps) {
  const { width } = useWindowDimensions();
  const isCompact = !isDesktop && width < 360;
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const [modalOpen, setModalOpen] = useState(false);
  const handoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearHandoffTimer = useCallback(() => {
    if (handoffTimerRef.current !== null) {
      clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearHandoffTimer, [clearHandoffTimer]);

  const cardById = useMemo(() => {
    const map = new Map<string, CreditCard>();
    for (const card of creditCards) {
      if (card && card.deletedAt == null) {
        map.set(card.id, card);
      }
    }
    return map;
  }, [creditCards]);

  const handleOpen = useCallback(() => {
    clearHandoffTimer();
    setModalOpen(true);
  }, [clearHandoffTimer]);

  const handleClose = useCallback(() => {
    clearHandoffTimer();
    setModalOpen(false);
  }, [clearHandoffTimer]);

  const navigateAfterModalClose = useCallback(
    (action: () => void) => {
      clearHandoffTimer();
      setModalOpen(false);
      // Avoid iOS modal dismissal colliding with route push animation
      if (Platform.OS === 'ios') {
        handoffTimerRef.current = setTimeout(() => {
          handoffTimerRef.current = null;
          action();
        }, MOTION.modalExit + 80);
        return;
      }
      action();
    },
    [clearHandoffTimer],
  );

  const handlePressObligation = useCallback(
    (ob: SafeToSpendObligation) => {
      if (ob.kind === 'card_due' && ob.cardId) {
        if (!cardById.has(ob.cardId)) return;
        const cardId = ob.cardId;
        navigateAfterModalClose(() => onPressCard(cardId));
        return;
      }
      if (ob.sourceId) {
        const sourceId = ob.sourceId;
        navigateAfterModalClose(() => onPressTransaction(sourceId));
      }
    },
    [cardById, navigateAfterModalClose, onPressCard, onPressTransaction],
  );

  if (result.status === 'no_data') {
    return null;
  }

  const isDeficit = result.status === 'deficit';
  const isTight = result.status === 'tight';

  const deficitBalanceProbe = hideBalances
    ? BALANCE_THRESHOLDS.negativeBelow - 1
    : BALANCE_THRESHOLDS.negativeBelow - Math.max(1, result.deficitAmount);
  const deficitSem = getBalanceSemaphore(
    deficitBalanceProbe,
    isDark,
    colorScheme,
  );
  const tightSem = getBalanceSemaphore(
    BALANCE_THRESHOLDS.warningBelow - 1,
    isDark,
    colorScheme,
  );
  const comfortableSem = getBalanceSemaphore(
    BALANCE_THRESHOLDS.goodBelow + 1,
    isDark,
    colorScheme,
  );

  const deficitBadgeBg = deficitSem.bg;
  const deficitBadgeText = ensureBadgeTextTone(
    deficitSem.text,
    deficitBadgeBg,
    isDark,
    4.5,
  );
  const tightBadgeBg = tightSem.bg;
  const tightBadgeText = ensureBadgeTextTone(
    tightSem.text,
    tightBadgeBg,
    isDark,
    4.5,
  );
  const comfortableBadgeBg = comfortableSem.bg;
  const comfortableBadgeText = ensureBadgeTextTone(
    comfortableSem.text,
    comfortableBadgeBg,
    isDark,
    4.5,
  );

  const barTightValueText = ensureBadgeTextTone(
    tightSem.text,
    colors.bg,
    isDark,
    4.5,
  );

  const activeStatusBadge = isDeficit
    ? {
        bg: deficitBadgeBg,
        text: deficitBadgeText,
        label: t('safe_spend.status_deficit'),
      }
    : isTight
      ? {
          bg: tightBadgeBg,
          text: tightBadgeText,
          label: t('safe_spend.status_tight'),
        }
      : {
          bg: comfortableBadgeBg,
          text: comfortableBadgeText,
          label: t('safe_spend.status_comfortable'),
        };

  const countdownLabel =
    result.windowSource === 'month_end'
      ? t('safe_spend.countdown_month_end')
      : interpolate(t('safe_spend.countdown_days'), {
          days: String(result.daysUntilPayday),
        });
  const barCountdownLabel =
    isCompact && result.windowSource === 'month_end'
      ? interpolate(t('safe_spend.countdown_days'), {
          days: String(result.daysRemaining),
        })
      : countdownLabel;

  const safePerDayFormatted = `${formatMoney(result.safePerDay, language)}${t('safe_spend.per_day_suffix')}`;
  const deficitHeroFormatted = formatMoney(-result.deficitAmount, language);
  const deficitMagnitudeFormatted = formatMoney(result.deficitAmount, language);

  const barA11yLabel = isDeficit
    ? interpolate(t('safe_spend.a11y_bar_deficit'), {
        amount: deficitMagnitudeFormatted,
        window: countdownLabel,
      })
    : interpolate(t('safe_spend.a11y_bar'), {
        amount: formatMoney(result.safePerDay, language),
        window: countdownLabel,
      });

  const formattedPaydayDate = formatShortDate(result.paydayDateKey, language);
  const modalWindowSubtitle =
    result.windowSource === 'month_end'
      ? interpolate(t('safe_spend.window_month_end'), {
          date: formattedPaydayDate,
          days: String(result.daysRemaining),
        })
      : interpolate(t('safe_spend.window_payday'), {
          date: formattedPaydayDate,
          days: String(result.daysUntilPayday),
        });

  const positiveIncomeDisplay =
    !hideBalances && result.todayIncome > 0
      ? `+${formatMoney(result.todayIncome, language)}`
      : formatMoney(result.todayIncome, language);
  const dailySpentDisplay =
    !hideBalances && result.todayDailySpent > 0
      ? `−${formatMoney(result.todayDailySpent, language)}`
      : formatMoney(result.todayDailySpent, language);
  const obligationsDisplay =
    !hideBalances && result.committedOutflowsTotal > 0
      ? `−${formatMoney(result.committedOutflowsTotal, language)}`
      : formatMoney(result.committedOutflowsTotal, language);

  const cardFallbackColor = isDark ? colors.purpleDark : colors.purple;
  const incomeAccent = ensureBadgeTextTone(
    isDark ? colors.greenDark : colors.green,
    colors.surface,
    isDark,
    4.5,
  );
  const outflowAccent = ensureBadgeTextTone(
    isDark ? colors.redDark : colors.red,
    colors.surface,
    isDark,
    4.5,
  );

  return (
    <>
      <View
        style={[
          styles.wrapper,
          {
            backgroundColor: colors.bg,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Pressable
          onPress={handleOpen}
          accessibilityRole="button"
          accessibilityLabel={barA11yLabel}
          style={({ pressed, hovered }: WebPressableState) => [
            styles.barRow,
            isCompact && styles.barRowCompact,
            isDesktop && styles.barRowDesktop,
            {
              opacity: pressed ? 0.72 : hovered ? 0.9 : 1,
            },
          ]}
        >
          <View style={styles.barLeft}>
            {!isCompact && <Wallet size={14} color={colors.textSecondary} />}
            <Text
              style={[
                styles.barLabel,
                isCompact && styles.barLabelCompact,
                { color: colors.textSecondary },
              ]}
              numberOfLines={1}
            >
              {t('safe_spend.label')}
            </Text>
          </View>

          <View style={[styles.barRight, isCompact && styles.barRightCompact]}>
            {isDeficit ? (
              <View
                style={[
                  styles.deficitBadge,
                  { backgroundColor: deficitBadgeBg },
                ]}
              >
                <Text
                  style={[
                    styles.deficitBadgeText,
                    isCompact && styles.deficitBadgeTextCompact,
                    { color: deficitBadgeText },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.78}
                >
                  {t('safe_spend.deficit_badge')} · {deficitMagnitudeFormatted}
                </Text>
              </View>
            ) : (
              <Text
                style={[
                  styles.safePerDayText,
                  isCompact && styles.safePerDayTextCompact,
                  {
                    color: isTight ? barTightValueText : colors.textPrimary,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.78}
              >
                {safePerDayFormatted}
              </Text>
            )}

            <View
              style={[
                styles.countdownChip,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.countdownChipText,
                  { color: colors.textSecondary },
                ]}
                numberOfLines={1}
              >
                {barCountdownLabel}
              </Text>
            </View>

            <ChevronRight size={14} color={colors.textMuted} />
          </View>
        </Pressable>
      </View>

      <ResponsiveModal visible={modalOpen} onClose={handleClose} maxWidth={480}>
        <View
          style={[
            styles.modalHeader,
            { borderBottomColor: colors.border },
          ]}
        >
          <View style={styles.modalHeaderText}>
            <Text
              style={[styles.modalTitle, { color: colors.textPrimary }]}
              numberOfLines={1}
            >
              {t('safe_spend.modal_title')}
            </Text>
            <Text
              style={[styles.modalSubtitle, { color: colors.textSecondary }]}
              numberOfLines={2}
            >
              {modalWindowSubtitle}
            </Text>
          </View>
          <Pressable
            onPress={handleClose}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            hitSlop={6}
            style={({ pressed }) => [
              styles.closeBtn,
              {
                backgroundColor: colors.surface,
                opacity: pressed ? 0.7 : 1,
              },
            ]}
          >
            <X size={18} color={colors.textSecondary} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.modalScroll}
          contentContainerStyle={styles.modalContent}
        >
          <View
            style={[
              styles.heroCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={styles.heroTopRow}>
              <View
                style={[
                  styles.statusBadge,
                  { backgroundColor: activeStatusBadge.bg },
                ]}
              >
                <Text
                  style={[
                    styles.statusBadgeText,
                    { color: activeStatusBadge.text },
                  ]}
                  numberOfLines={1}
                >
                  {activeStatusBadge.label}
                </Text>
              </View>
              <View
                style={[
                  styles.countdownChip,
                  {
                    backgroundColor: colors.cardBg,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.countdownChipText,
                    { color: colors.textSecondary },
                  ]}
                  numberOfLines={1}
                >
                  {countdownLabel}
                </Text>
              </View>
            </View>

            <Text
              style={[
                styles.heroAmount,
                {
                  color:
                    isDeficit && !hideBalances
                      ? outflowAccent
                      : colors.textPrimary,
                },
              ]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              {isDeficit ? deficitHeroFormatted : safePerDayFormatted}
            </Text>
          </View>

          <View
            style={[
              styles.breakdownCard,
              {
                backgroundColor: colors.surface,
                borderColor: colors.border,
              },
            ]}
          >
            <View style={styles.mathRow}>
              <Text style={[styles.mathLabel, { color: colors.textSecondary }]}>
                {t('safe_spend.row_opening')}
              </Text>
              <Text style={[styles.mathValue, { color: colors.textPrimary }]}>
                {formatMoney(result.todayOpeningBalance, language)}
              </Text>
            </View>

            <View style={styles.mathRow}>
              <Text style={[styles.mathLabel, { color: colors.textSecondary }]}>
                {t('safe_spend.row_today_income')}
              </Text>
              <Text
                style={[
                  styles.mathValue,
                  {
                    color:
                      !hideBalances && result.todayIncome > 0
                        ? incomeAccent
                        : colors.textSecondary,
                  },
                ]}
              >
                {positiveIncomeDisplay}
              </Text>
            </View>

            <View style={styles.mathRow}>
              <Text style={[styles.mathLabel, { color: colors.textSecondary }]}>
                {t('safe_spend.row_today_daily')}
              </Text>
              <Text
                style={[
                  styles.mathValue,
                  {
                    color:
                      !hideBalances && result.todayDailySpent > 0
                        ? outflowAccent
                        : colors.textSecondary,
                  },
                ]}
              >
                {dailySpentDisplay}
              </Text>
            </View>

            <View style={styles.mathRow}>
              <Text style={[styles.mathLabel, { color: colors.textSecondary }]}>
                {t('safe_spend.row_obligations')}
              </Text>
              <Text
                style={[
                  styles.mathValue,
                  {
                    color:
                      !hideBalances && result.committedOutflowsTotal > 0
                        ? outflowAccent
                        : colors.textSecondary,
                  },
                ]}
              >
                {obligationsDisplay}
              </Text>
            </View>

            <View
              style={[
                styles.mathDivider,
                { backgroundColor: colors.border },
              ]}
            />

            <View style={styles.mathRow}>
              <Text
                style={[styles.mathTotalLabel, { color: colors.textPrimary }]}
              >
                {interpolate(t('safe_spend.row_safe_total'), {
                  days: String(result.daysRemaining),
                })}
              </Text>
              <Text
                style={[
                  styles.mathTotalValue,
                  {
                    color:
                      !hideBalances && result.safeRemainingTotal < 0
                        ? outflowAccent
                        : colors.textPrimary,
                  },
                ]}
              >
                {formatMoney(result.safeRemainingTotal, language)}
              </Text>
            </View>
          </View>

          <View style={styles.obligationsSection}>
            <Text
              style={[
                styles.obligationsTitle,
                { color: colors.textSecondary },
              ]}
            >
              {t('safe_spend.obligations_title')} · {result.obligations.length}
            </Text>

            {result.obligations.length === 0 ? (
              <View
                style={[
                  styles.emptyObligationsCard,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.emptyObligationsText,
                    { color: colors.textMuted },
                  ]}
                >
                  {t('safe_spend.obligations_empty')}
                </Text>
              </View>
            ) : (
              <View style={styles.obligationsList}>
                {result.obligations.map((ob) => {
                  const linkedCard = ob.cardId
                    ? cardById.get(ob.cardId)
                    : undefined;
                  const isOrphanCard =
                    ob.kind === 'card_due' && Boolean(ob.cardId) && !linkedCard;
                  const isTodayObligation = ob.dateKey === result.todayKey;
                  const displayTitle =
                    ob.kind === 'card_due'
                      ? linkedCard?.name?.trim() ||
                        ob.title ||
                        t('safe_spend.untitled_card')
                      : ob.title || t('safe_spend.untitled_obligation');
                  const resolvedTitle =
                    ob.kind === 'card_due' &&
                    displayTitle === 'Credit Card' &&
                    !linkedCard?.name?.trim()
                      ? t('safe_spend.untitled_card')
                      : displayTitle;

                  const kindLabel = getObligationKindLabel(ob.kind, t);
                  const dateLabel = isTodayObligation
                    ? t('safe_spend.today_tag')
                    : formatShortDate(ob.dateKey, language);
                  const amountFormatted = formatMoney(ob.amount, language);
                  const rowA11yLabel = isTodayObligation
                    ? interpolate(t('safe_spend.a11y_obligation_today'), {
                        title: resolvedTitle,
                        kind: kindLabel,
                        amount: amountFormatted,
                      })
                    : interpolate(t('safe_spend.a11y_obligation'), {
                        title: resolvedTitle,
                        kind: kindLabel,
                        date: dateLabel,
                        amount: amountFormatted,
                      });

                  const iconColor =
                    ob.kind === 'card_due'
                      ? ensureBadgeTextTone(
                          linkedCard?.color?.trim() || cardFallbackColor,
                          colors.surface,
                          isDark,
                          3.0,
                        )
                      : ob.kind === 'savings'
                        ? isDark
                          ? colors.pinkDark
                          : colors.pink
                        : ob.kind === 'scheduled_daily'
                          ? colors.brandText
                          : colors.textSecondary;

                  const rowInner = (
                    <>
                      <View
                        style={[
                          styles.obligationIconBox,
                          { backgroundColor: colors.surface },
                        ]}
                      >
                        {ob.kind === 'card_due' ? (
                          <CreditCardIcon size={15} color={iconColor} />
                        ) : ob.kind === 'savings' ? (
                          <PiggyBank size={15} color={iconColor} />
                        ) : ob.kind === 'scheduled_daily' ? (
                          <Sparkles size={15} color={iconColor} />
                        ) : (
                          <Receipt size={15} color={iconColor} />
                        )}
                      </View>

                      <View style={styles.obligationMeta}>
                        <Text
                          style={[
                            styles.obligationTitle,
                            { color: colors.textPrimary },
                          ]}
                          numberOfLines={1}
                        >
                          {resolvedTitle}
                        </Text>
                        <Text
                          style={[
                            styles.obligationSubtitle,
                            { color: colors.textSecondary },
                          ]}
                          numberOfLines={1}
                        >
                          {dateLabel} · {kindLabel}
                        </Text>
                      </View>

                      <View style={styles.obligationRight}>
                        <Text
                          style={[
                            styles.obligationAmount,
                            { color: colors.textPrimary },
                          ]}
                          numberOfLines={1}
                        >
                          {amountFormatted}
                        </Text>
                        {!isOrphanCard && (
                          <ChevronRight size={14} color={colors.textMuted} />
                        )}
                      </View>
                    </>
                  );

                  if (isOrphanCard) {
                    return (
                      <View
                        key={ob.id}
                        accessibilityLabel={rowA11yLabel}
                        style={[
                          styles.obligationRow,
                          {
                            backgroundColor: colors.cardBg,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        {rowInner}
                      </View>
                    );
                  }

                  return (
                    <Pressable
                      key={ob.id}
                      onPress={() => handlePressObligation(ob)}
                      accessibilityRole="button"
                      accessibilityLabel={rowA11yLabel}
                      style={({ pressed, hovered }: WebPressableState) => [
                        styles.obligationRow,
                        {
                          backgroundColor: colors.cardBg,
                          borderColor: colors.border,
                          opacity: pressed ? 0.76 : hovered ? 0.94 : 1,
                        },
                      ]}
                    >
                      {rowInner}
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        </ScrollView>
      </ResponsiveModal>
    </>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  barRow: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  barRowCompact: {
    paddingHorizontal: 12,
    gap: 6,
  },
  barRowDesktop: {
    paddingHorizontal: 16,
  },
  barLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    minWidth: 0,
    gap: 6,
  },
  barLabel: {
    fontSize: 13,
    fontWeight: '500',
    flexShrink: 1,
  },
  barLabelCompact: {
    fontSize: 12,
  },
  barRight: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 6,
    flexShrink: 1,
    minWidth: 0,
  },
  barRightCompact: {
    gap: 5,
  },
  safePerDayText: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  safePerDayTextCompact: {
    fontSize: 12,
  },
  deficitBadge: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 3,
    flexShrink: 1,
    minWidth: 0,
  },
  deficitBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  deficitBadgeTextCompact: {
    fontSize: 11,
  },
  countdownChip: {
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 0,
  },
  countdownChipText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  modalHeaderText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  modalSubtitle: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  modalScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  modalContent: {
    padding: 18,
    gap: 14,
  },
  heroCard: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 8,
  },
  heroTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  statusBadge: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  heroAmount: {
    fontSize: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  breakdownCard: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 9,
  },
  mathRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  mathLabel: {
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
    minWidth: 0,
  },
  mathValue: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  mathDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 2,
  },
  mathTotalLabel: {
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
    minWidth: 0,
  },
  mathTotalValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  obligationsSection: {
    gap: 8,
  },
  obligationsTitle: {
    fontSize: 12,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    fontVariant: ['tabular-nums'],
  },
  emptyObligationsCard: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  emptyObligationsText: {
    fontSize: 13,
  },
  obligationsList: {
    gap: 8,
  },
  obligationRow: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  obligationIconBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  obligationMeta: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  obligationTitle: {
    fontSize: 13,
    fontWeight: '600',
  },
  obligationSubtitle: {
    fontSize: 11,
    fontWeight: '500',
  },
  obligationRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  obligationAmount: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
