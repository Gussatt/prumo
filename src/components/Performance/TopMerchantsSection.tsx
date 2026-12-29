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
import { format, subMonths } from 'date-fns';
import { useRouter } from 'expo-router';
import { ChevronRight, X } from 'lucide-react-native';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { useAppTheme } from '../../styles/theme';
import { stripSplitNote } from '../../utils/billSplit';
import { ensureBadgeTextTone } from '../../utils/color';
import { parseDateKey } from '../../utils/dateKey';
import { formatMonthShort, getDateLocale } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import {
  computeTopMerchants,
  type MerchantRankItem,
  type MerchantTransactionEntry,
  type MerchantTrendDirection,
} from '../../utils/merchantAnalytics';
import { MOTION } from '../../utils/motionConfig';
import { ResponsiveModal } from '../ui/ResponsiveModal';

export interface TopMerchantsSectionProps {
  monthDate: Date;
  todayKey: string;
  onEditTransaction?: (sourceId: string) => void;
}

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

const DEFAULT_VISIBLE_COUNT = 5;
const EXPANDED_VISIBLE_COUNT = 10;

function formatPercentDigits(value: number, language: Language): string {
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  if (abs === 0) return '0';
  const raw = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  const normalized = raw.endsWith('.0') ? raw.slice(0, -2) : raw;
  return language === 'pt' ? normalized.replace('.', ',') : normalized;
}

function formatMomChipLabel(
  item: MerchantRankItem,
  language: Language,
  newLabel: string,
): string | null {
  if (item.direction === 'none') return null;
  if (item.direction === 'new') return newLabel;
  if (item.momDeltaPercent === null || !Number.isFinite(item.momDeltaPercent)) return null;
  if (item.direction === 'flat' && Math.abs(item.momDeltaPercent) < 0.1) {
    return '0%';
  }
  const abs = Math.abs(item.momDeltaPercent);
  const sign = item.momDeltaPercent > 0 ? '+' : item.momDeltaPercent < 0 ? '-' : '';
  if (abs >= 10000) {
    return `${sign}${language === 'pt' ? '9.999' : '9,999'}%+`;
  }
  return `${sign}${formatPercentDigits(item.momDeltaPercent, language)}%`;
}

export const TopMerchantsSection: React.FC<TopMerchantsSectionProps> = ({
  monthDate,
  todayKey,
  onEditTransaction,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const { transactions, tags } = useFinanceData();
  const { height: windowHeight } = useWindowDimensions();
  const router = useRouter();

  const [expandedMonthKey, setExpandedMonthKey] = useState<string | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<{
    monthKey: string;
    merchantKey: string;
  } | null>(null);

  const modalHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isMountedRef = useRef(true);

  const clearModalHandoffTimer = useCallback(() => {
    if (modalHandoffTimerRef.current) {
      clearTimeout(modalHandoffTimerRef.current);
      modalHandoffTimerRef.current = undefined;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearModalHandoffTimer();
    };
  }, [clearModalHandoffTimer]);

  const handleCloseModal = useCallback(() => {
    clearModalHandoffTimer();
    setSelectedTarget(null);
  }, [clearModalHandoffTimer]);

  const summary = useMemo(
    () =>
      computeTopMerchants({
        transactions,
        tags,
        monthDate,
        today: parseDateKey(todayKey),
        limit: EXPANDED_VISIBLE_COUNT,
      }),
    [transactions, tags, monthDate, todayKey],
  );

  const tagNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const tag of tags) {
      if (tag && !tag.deletedAt && typeof tag.id === 'string' && typeof tag.name === 'string') {
        map.set(tag.id, tag.name);
      }
    }
    return map;
  }, [tags]);

  const chipToneColors = useMemo<Record<MerchantTrendDirection, string>>(() => {
    const upRaw = isDark ? colors.redDark : colors.red;
    const downRaw = isDark ? colors.greenDark : colors.green;
    const newRaw = isDark ? colors.brand : colors.brandText;
    const flatRaw = colors.textSecondary;

    return {
      up: ensureBadgeTextTone(upRaw, colors.surface, isDark),
      down: ensureBadgeTextTone(downRaw, colors.surface, isDark),
      new: ensureBadgeTextTone(newRaw, colors.surface, isDark),
      flat: ensureBadgeTextTone(flatRaw, colors.surface, isDark),
      none: colors.textSecondary,
    };
  }, [
    colors.brand,
    colors.brandText,
    colors.green,
    colors.greenDark,
    colors.red,
    colors.redDark,
    colors.surface,
    colors.textSecondary,
    isDark,
  ]);

  const isExpanded = expandedMonthKey === summary.monthKey;
  const hasMore = summary.items.length > DEFAULT_VISIBLE_COUNT;
  const visibleItems = isExpanded
    ? summary.items.slice(0, EXPANDED_VISIBLE_COUNT)
    : summary.items.slice(0, DEFAULT_VISIBLE_COUNT);

  const selectedMerchant = useMemo(() => {
    if (!selectedTarget || selectedTarget.monthKey !== summary.monthKey) {
      return null;
    }
    return summary.items.find((item) => item.merchantKey === selectedTarget.merchantKey) ?? null;
  }, [selectedTarget, summary.items, summary.monthKey]);

  const prevMonthLabel = useMemo(() => {
    const anchor = parseDateKey(`${summary.monthKey}-01`);
    return formatMonthShort(subMonths(anchor, 1), language);
  }, [summary.monthKey, language]);

  const dateLocale = useMemo(() => getDateLocale(language), [language]);
  // Bound modal list height so header, comparison banner, and footer stay visible on 320x568 viewports.
  const modalListMaxHeight = Math.max(140, Math.round(windowHeight * 0.82) - 240);

  const buildTrendA11yText = (item: MerchantRankItem): string => {
    if (item.direction === 'new') return t('merchants.a11y_trend_new');
    if (item.direction === 'flat') return t('merchants.a11y_trend_flat');
    if (item.direction === 'up' && item.momDeltaPercent !== null) {
      return interpolate(t('merchants.a11y_trend_up'), {
        percent: formatPercentDigits(item.momDeltaPercent, language),
      });
    }
    if (item.direction === 'down' && item.momDeltaPercent !== null) {
      return interpolate(t('merchants.a11y_trend_down'), {
        percent: formatPercentDigits(item.momDeltaPercent, language),
      });
    }
    return t('merchants.a11y_trend_none');
  };

  const handlePressEntry = (entry: MerchantTransactionEntry) => {
    const targetId = (entry.sourceId || entry.id || '').trim();
    clearModalHandoffTimer();
    setSelectedTarget(null);
    if (!targetId) return;

    const navigate = () => {
      if (!isMountedRef.current) return;
      if (onEditTransaction) {
        onEditTransaction(targetId);
      } else {
        router.push(`/add?id=${encodeURIComponent(targetId)}`);
      }
    };

    if (Platform.OS === 'ios') {
      // Wait for ResponsiveModal exit before presenting the next screen or modal on iOS.
      modalHandoffTimerRef.current = setTimeout(() => {
        modalHandoffTimerRef.current = undefined;
        navigate();
      }, MOTION.modalExit + 80);
      return;
    }

    navigate();
  };

  if (!summary.hasActivity) {
    return (
      <View style={styles.sectionWrapper}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('merchants.section_title')}
        </Text>
        <View style={[styles.card, styles.emptyCard, { backgroundColor: colors.cardBg }]}>
          <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
            {t('merchants.empty_title')}
          </Text>
          <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
            {t('merchants.empty_body')}
          </Text>
        </View>
      </View>
    );
  }

  const countLabel =
    summary.merchantCount === 1
      ? t('merchants.subtitle_count_one')
      : interpolate(t('merchants.subtitle_count'), {
          count: String(summary.merchantCount),
        });

  const hiddenExtraCount = Math.max(0, summary.items.length - DEFAULT_VISIBLE_COUNT);
  const selectedChipLabel = selectedMerchant
    ? formatMomChipLabel(selectedMerchant, language, t('merchants.chip_new'))
    : null;

  return (
    <View style={styles.sectionWrapper}>
      <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
        {t('merchants.section_title')}
      </Text>

      <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
        <View style={[styles.cardMetaHeader, { borderBottomColor: colors.cellBorder }]}>
          <Text style={[styles.cardMetaText, { color: colors.textMuted }]} numberOfLines={1}>
            {countLabel} · {formatMoney(summary.totalTrackedSpend, language)}
          </Text>
          {summary.isPaceAdjusted && (
            <Text style={[styles.cardScopeText, { color: colors.textMuted }]} numberOfLines={1}>
              {interpolate(t('merchants.scope_mtd'), { day: String(summary.cutoffDay) })}
            </Text>
          )}
        </View>

        {visibleItems.map((item, idx) => {
          const totalFormatted = formatMoney(item.totalAmount, language);
          const avgFormatted = formatMoney(item.avgTicket, language);
          const chipLabel = formatMomChipLabel(item, language, t('merchants.chip_new'));
          const showDivider = idx < visibleItems.length - 1 || hasMore;
          const rowA11yLabel =
            item.visitCount === 1
              ? interpolate(t('merchants.a11y_row_one'), {
                  name: item.displayLabel,
                  total: totalFormatted,
                  trend: buildTrendA11yText(item),
                })
              : interpolate(t('merchants.a11y_row'), {
                  name: item.displayLabel,
                  count: String(item.visitCount),
                  total: totalFormatted,
                  avg: avgFormatted,
                  trend: buildTrendA11yText(item),
                });

          return (
            <Pressable
              key={item.merchantKey}
              onPress={() =>
                setSelectedTarget({
                  monthKey: summary.monthKey,
                  merchantKey: item.merchantKey,
                })
              }
              accessibilityRole="button"
              accessibilityLabel={rowA11yLabel}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.row,
                {
                  borderBottomColor: colors.cellBorder,
                  borderBottomWidth: showDivider ? StyleSheet.hairlineWidth : 0,
                  backgroundColor: pressed || hovered ? colors.surface : 'transparent',
                },
              ]}
            >
              {({ pressed, hovered }: WebPressableState) => (
                <>
                  <View style={styles.rowLeft}>
                    <Text
                      style={[styles.merchantName, { color: colors.textPrimary }]}
                      numberOfLines={1}
                    >
                      {item.displayLabel}
                    </Text>
                    <Text
                      style={[styles.merchantMeta, { color: colors.textMuted }]}
                      numberOfLines={1}
                    >
                      {interpolate(t('merchants.meta_row'), {
                        count: String(item.visitCount),
                        avg: avgFormatted,
                      })}
                    </Text>
                  </View>

                  <View style={styles.rowRight}>
                    <Text
                      style={[styles.merchantTotal, { color: colors.textPrimary }]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.85}
                    >
                      {totalFormatted}
                    </Text>
                    {chipLabel !== null && (
                      <View
                        style={[
                          styles.momChip,
                          {
                            backgroundColor:
                              pressed || hovered ? colors.cardBg : colors.surface,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.momChipText,
                            { color: chipToneColors[item.direction] },
                          ]}
                          numberOfLines={1}
                        >
                          {chipLabel}
                        </Text>
                      </View>
                    )}
                  </View>
                </>
              )}
            </Pressable>
          );
        })}

        {hasMore && (
          <Pressable
            onPress={() => setExpandedMonthKey(isExpanded ? null : summary.monthKey)}
            accessibilityRole="button"
            accessibilityLabel={
              isExpanded
                ? t('merchants.a11y_show_less')
                : interpolate(t('merchants.a11y_show_more'), {
                    count: String(hiddenExtraCount),
                  })
            }
            style={({ pressed, hovered }: WebPressableState) => [
              styles.toggleRow,
              {
                backgroundColor: pressed || hovered ? colors.surface : 'transparent',
              },
            ]}
          >
            <Text style={[styles.toggleText, { color: colors.brandText }]}>
              {isExpanded
                ? t('merchants.show_less')
                : interpolate(t('merchants.show_more'), {
                    count: String(hiddenExtraCount),
                  })}
            </Text>
          </Pressable>
        )}
      </View>

      <ResponsiveModal
        visible={selectedMerchant !== null}
        onClose={handleCloseModal}
        maxWidth={480}
      >
        {selectedMerchant && (
          <View style={styles.modalContainer}>
            <View style={[styles.modalHeader, { borderBottomColor: colors.cellBorder }]}>
              <View style={styles.modalTitleRow}>
                <Text style={[styles.modalTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                  {selectedMerchant.displayLabel}
                </Text>
                <Pressable
                  onPress={handleCloseModal}
                  hitSlop={6}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.close')}
                  style={({ pressed, hovered }: WebPressableState) => [
                    styles.modalCloseBtn,
                    { backgroundColor: pressed || hovered ? colors.surface : 'transparent' },
                  ]}
                >
                  <X size={18} color={colors.textSecondary} />
                </Pressable>
              </View>

              <View style={styles.modalSummaryRow}>
                <Text
                  style={[styles.modalTotal, { color: colors.textPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.85}
                >
                  {formatMoney(selectedMerchant.totalAmount, language)}
                </Text>
                <Text style={[styles.modalMeta, { color: colors.textSecondary }]}>
                  {interpolate(t('merchants.modal_meta'), {
                    count: String(selectedMerchant.visitCount),
                    avg: formatMoney(selectedMerchant.avgTicket, language),
                    share: formatPercentDigits(selectedMerchant.sharePercent, language),
                  })}
                </Text>
              </View>
            </View>

            {selectedMerchant.direction !== 'none' && (
              <View style={[styles.modalSubBanner, { borderBottomColor: colors.cellBorder }]}>
                <Text style={[styles.modalSubText, { color: colors.textMuted }]}>
                  {selectedMerchant.direction === 'new'
                    ? t('merchants.modal_new_line')
                    : `${interpolate(
                        summary.isPaceAdjusted
                          ? t('merchants.modal_mom_line_mtd')
                          : t('merchants.modal_mom_line'),
                        {
                          month: prevMonthLabel,
                          day: String(summary.cutoffDay),
                          delta:
                            selectedMerchant.momDeltaAmount > 0 && !hideBalances
                              ? `+${formatMoney(selectedMerchant.momDeltaAmount, language)}`
                              : formatMoney(selectedMerchant.momDeltaAmount, language),
                        },
                      )}${selectedChipLabel !== null ? ` (${selectedChipLabel})` : ''}`}
                </Text>
              </View>
            )}

            <ScrollView
              style={[styles.modalListScroll, { maxHeight: modalListMaxHeight }]}
              contentContainerStyle={styles.modalListContent}
            >
              {selectedMerchant.transactions.map((entry, idx) => {
                const dateLabel = format(parseDateKey(entry.dateKey), 'dd MMM', {
                  locale: dateLocale,
                });
                const tagName = entry.tagId ? tagNameById.get(entry.tagId) : undefined;
                const rawEntryLabel = entry.description || selectedMerchant.displayLabel;
                const entryLabel = hideBalances
                  ? stripSplitNote(rawEntryLabel) || selectedMerchant.displayLabel
                  : rawEntryLabel;
                const amountFormatted = formatMoney(entry.amount, language);
                const subLine = tagName
                  ? `${dateLabel} · ${tagName}`
                  : `${dateLabel} · ${t(`type.${entry.type}`)}`;

                return (
                  <Pressable
                    key={`${entry.id || entry.sourceId}__${idx}`}
                    onPress={() => handlePressEntry(entry)}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('merchants.a11y_tx_row'), {
                      description: entryLabel,
                      date: dateLabel,
                      amount: amountFormatted,
                    })}
                    style={({ pressed, hovered }: WebPressableState) => [
                      styles.modalTxRow,
                      {
                        borderBottomColor: colors.cellBorder,
                        borderBottomWidth:
                          idx < selectedMerchant.transactions.length - 1
                            ? StyleSheet.hairlineWidth
                            : 0,
                        backgroundColor: pressed || hovered ? colors.surface : 'transparent',
                      },
                    ]}
                  >
                    <View style={styles.modalTxLeft}>
                      <Text
                        style={[styles.modalTxDesc, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {entryLabel}
                      </Text>
                      <Text
                        style={[styles.modalTxDate, { color: colors.textMuted }]}
                        numberOfLines={1}
                      >
                        {subLine}
                      </Text>
                    </View>
                    <View style={styles.modalTxRight}>
                      <Text
                        style={[styles.modalTxAmount, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {amountFormatted}
                      </Text>
                      <ChevronRight size={14} color={colors.textMuted} />
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>

            <View style={[styles.modalFooter, { borderTopColor: colors.cellBorder }]}>
              <Text style={[styles.modalFooterHint, { color: colors.textMuted }]}>
                {selectedMerchant.visitCount > selectedMerchant.transactions.length
                  ? interpolate(t('merchants.modal_tap_hint_capped'), {
                      shown: String(selectedMerchant.transactions.length),
                      total: String(selectedMerchant.visitCount),
                    })
                  : t('merchants.modal_tap_hint')}
              </Text>
            </View>
          </View>
        )}
      </ResponsiveModal>
    </View>
  );
};

const styles = StyleSheet.create({
  sectionWrapper: {
    marginTop: 22,
  },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 10,
  },
  card: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  emptyCard: {
    padding: 16,
    gap: 4,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 18,
  },
  cardMetaHeader: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 8,
    rowGap: 2,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cardMetaText: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  cardScopeText: {
    flexShrink: 0,
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  row: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  rowLeft: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  merchantName: {
    fontSize: 14,
    fontWeight: '600',
  },
  merchantMeta: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  rowRight: {
    flexShrink: 0,
    maxWidth: '52%',
    alignItems: 'flex-end',
    gap: 3,
  },
  merchantTotal: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  momChip: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  momChipText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  toggleRow: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  toggleText: {
    fontSize: 13,
    fontWeight: '600',
  },
  modalContainer: {
    maxHeight: '100%',
    flexShrink: 1,
    minHeight: 0,
  },
  modalHeader: {
    flexShrink: 0,
    gap: 6,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  modalTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 17,
    fontWeight: '700',
  },
  modalCloseBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -10,
    marginVertical: -6,
    flexShrink: 0,
  },
  modalSummaryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    columnGap: 10,
    rowGap: 2,
  },
  modalTotal: {
    fontSize: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  modalMeta: {
    fontSize: 12.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    minWidth: 0,
  },
  modalSubBanner: {
    flexShrink: 0,
    paddingHorizontal: 18,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalSubText: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  modalListScroll: {
    flexGrow: 0,
    flexShrink: 1,
    minHeight: 0,
  },
  modalListContent: {
    paddingVertical: 4,
  },
  modalTxRow: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 10,
  },
  modalTxLeft: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  modalTxDesc: {
    fontSize: 14,
    fontWeight: '600',
  },
  modalTxDate: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  modalTxRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  modalTxAmount: {
    fontSize: 14,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  modalFooter: {
    flexShrink: 0,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
  },
  modalFooterHint: {
    fontSize: 12,
    fontWeight: '500',
    textAlign: 'center',
  },
});
