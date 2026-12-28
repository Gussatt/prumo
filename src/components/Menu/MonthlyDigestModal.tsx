import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { Check, Copy, Download, EyeOff, Share2, X } from 'lucide-react-native';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { useAppTheme } from '../../styles/theme';
import { parseDateKey, toDateKey } from '../../utils/dateKey';
import { formatMonthLong } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import {
  buildDigestMonthOptions,
  computeMonthlyDigest,
  formatMonthlyDigestMarkdown,
  formatMonthlyDigestPlainText,
} from '../../utils/monthlyDigest';
import { ResponsiveModal } from '../ui/ResponsiveModal';

export type DigestFormat = 'markdown' | 'plain';
export type DigestExportMode = 'copy' | 'download' | 'share';

export interface DigestExportResult {
  status: 'copied' | 'downloaded' | 'shared' | 'cancelled' | 'error';
  message?: string;
}

export interface MonthlyDigestModalProps {
  visible: boolean;
  onClose: () => void;
  isExporting?: boolean;
  onExportDigest: (params: {
    monthKey: string;
    format: DigestFormat;
    content: string;
    mode: DigestExportMode;
  }) => Promise<DigestExportResult>;
}

const COMPACT_KPI_BREAKPOINT = 460;

export const MonthlyDigestModal: React.FC<MonthlyDigestModalProps> = ({
  visible,
  onClose,
  isExporting = false,
  onExportDigest,
}) => {
  const { width } = useWindowDimensions();
  const isCompactKpi = width < COMPACT_KPI_BREAKPOINT;
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const { transactions, saldosTransactions, tags, creditCards } = useFinanceData();

  const todayKey = toDateKey(new Date());
  const monthOptions = useMemo(() => buildDigestMonthOptions(todayKey, 12), [todayKey]);
  const defaultMonthKey = monthOptions[0] ?? todayKey.slice(0, 7);
  const currentYear = defaultMonthKey.slice(0, 4);

  const [selectedMonthKey, setSelectedMonthKey] = useState(defaultMonthKey);
  const [format, setFormat] = useState<DigestFormat>('markdown');
  const [pendingMode, setPendingMode] = useState<DigestExportMode | null>(null);
  const [inlineFeedback, setInlineFeedback] = useState<string | null>(null);
  const [prevVisible, setPrevVisible] = useState(visible);

  const isMountedRef = useRef(true);
  const visibleRef = useRef(visible);
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearFeedbackTimer = useCallback(() => {
    if (feedbackTimerRef.current !== null) {
      clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = null;
    }
  }, []);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setSelectedMonthKey(defaultMonthKey);
      setPendingMode(null);
      setInlineFeedback(null);
    } else {
      setPendingMode(null);
      setInlineFeedback(null);
    }
  }

  useEffect(() => {
    visibleRef.current = visible;
    if (!visible) {
      clearFeedbackTimer();
    }
  }, [visible, clearFeedbackTimer]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      clearFeedbackTimer();
    };
  }, [clearFeedbackTimer]);

  const showInlineFeedback = useCallback(
    (message: string) => {
      clearFeedbackTimer();
      if (!isMountedRef.current || !visibleRef.current) return;
      setInlineFeedback(message);
      feedbackTimerRef.current = setTimeout(() => {
        feedbackTimerRef.current = null;
        if (isMountedRef.current) {
          setInlineFeedback(null);
        }
      }, 4000);
    },
    [clearFeedbackTimer],
  );

  const activeMonthKey = monthOptions.includes(selectedMonthKey)
    ? selectedMonthKey
    : defaultMonthKey;
  const effectivePendingMode = hideBalances ? pendingMode : null;

  const digest = useMemo(
    () =>
      computeMonthlyDigest({
        transactions: saldosTransactions,
        upcomingTransactions: transactions,
        tags,
        creditCards,
        today: todayKey,
        monthKey: activeMonthKey,
        language,
        untaggedLabel: t('digest.untagged'),
      }),
    [saldosTransactions, transactions, tags, creditCards, todayKey, activeMonthKey, language, t],
  );

  const previewContent = useMemo(
    () =>
      format === 'markdown'
        ? formatMonthlyDigestMarkdown(digest, language)
        : formatMonthlyDigestPlainText(digest, language),
    [digest, format, language],
  );

  const handleClose = useCallback(() => {
    if (isExporting) return;
    clearFeedbackTimer();
    setPendingMode(null);
    setInlineFeedback(null);
    onClose();
  }, [clearFeedbackTimer, isExporting, onClose]);

  const runExport = useCallback(
    async (mode: DigestExportMode) => {
      if (isExporting) return;
      setPendingMode(null);
      const result = await onExportDigest({
        monthKey: digest.monthKey,
        format,
        content: previewContent,
        mode,
      });
      if (!isMountedRef.current || !visibleRef.current) return;
      if ((result.status === 'copied' || result.status === 'downloaded') && result.message) {
        showInlineFeedback(result.message);
      }
    },
    [digest.monthKey, format, isExporting, onExportDigest, previewContent, showInlineFeedback],
  );

  const handleRequestExport = useCallback(
    (mode: DigestExportMode) => {
      if (isExporting) return;
      if (hideBalances) {
        setInlineFeedback(null);
        setPendingMode(mode);
        return;
      }
      void runExport(mode);
    },
    [hideBalances, isExporting, runExport],
  );

  const netColor =
    digest.netResult < 0
      ? isDark
        ? colors.redDark
        : colors.red
      : digest.netResult > 0
        ? isDark
          ? colors.greenDark
          : colors.green
        : colors.textPrimary;

  const extLabel = format === 'markdown' ? '.md' : '.txt';

  const kpiItems = [
    {
      key: 'income',
      label: t('sd_v2.kpi_income'),
      value: formatMoney(digest.income, language),
      color: colors.textPrimary,
    },
    {
      key: 'spending',
      label: t('sd_v2.kpi_spending'),
      value: formatMoney(digest.totalSpending, language),
      color: colors.textPrimary,
    },
    {
      key: 'saved',
      label: t('sd_v2.kpi_saved'),
      value: formatMoney(digest.saved, language),
      color: colors.textPrimary,
    },
    {
      key: 'net',
      label: t('sd_v2.kpi_net'),
      value: formatMoney(digest.netResult, language),
      color: hideBalances ? colors.textPrimary : netColor,
    },
  ];

  return (
    <ResponsiveModal visible={visible} onClose={handleClose} maxWidth={560}>
      <View style={styles.container}>
        <View style={styles.header}>
          <View style={styles.headerTextWrap}>
            <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
              {t('sd_v2.modal_title')}
            </Text>
            <Text style={[styles.headerSubtitle, { color: colors.textSecondary }]}>
              {t('sd_v2.modal_subtitle')}
            </Text>
          </View>
          <Pressable
            onPress={handleClose}
            disabled={isExporting}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            accessibilityState={{ disabled: isExporting }}
            style={({ pressed }) => [
              styles.closeBtn,
              { backgroundColor: colors.surface, opacity: isExporting ? 0.5 : pressed ? 0.72 : 1 },
            ]}
          >
            <X size={18} color={colors.textPrimary} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={styles.bodyScrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.monthStripContent}
          >
            {monthOptions.map((mk) => {
              const parsed = parseDateKey(`${mk}-01`);
              const monthName = Number.isNaN(parsed.getTime())
                ? mk
                : formatMonthLong(parsed, language);
              const year = mk.slice(0, 4);
              const label = year !== currentYear ? `${monthName} ${year}` : monthName;
              const isSelected = mk === activeMonthKey;

              return (
                <Pressable
                  key={mk}
                  onPress={() => {
                    setSelectedMonthKey(mk);
                    setPendingMode(null);
                    setInlineFeedback(null);
                  }}
                  disabled={isExporting}
                  hitSlop={{ top: 5, bottom: 5, left: 2, right: 2 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected, disabled: isExporting }}
                  accessibilityLabel={interpolate(t('sd_v2.a11y_month_chip'), {
                    month: `${monthName} ${year}`,
                  })}
                  style={({ pressed }) => [
                    styles.monthChip,
                    {
                      backgroundColor: isSelected ? colors.brandSoft : colors.surface,
                      opacity: isExporting ? 0.6 : pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.monthChipText,
                      {
                        color: isSelected ? colors.brandText : colors.textSecondary,
                        fontWeight: isSelected ? '600' : '500',
                      },
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={[styles.segmentedControl, { backgroundColor: colors.surface }]}>
            {(
              [
                { id: 'markdown', label: t('sd_v2.format_markdown') },
                { id: 'plain', label: t('sd_v2.format_plain') },
              ] as const
            ).map((option) => {
              const isSelected = format === option.id;
              return (
                <Pressable
                  key={option.id}
                  onPress={() => {
                    setFormat(option.id);
                    setPendingMode(null);
                    setInlineFeedback(null);
                  }}
                  disabled={isExporting}
                  hitSlop={{ top: 4, bottom: 4, left: 0, right: 0 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected, disabled: isExporting }}
                  accessibilityLabel={interpolate(t('sd_v2.a11y_format_toggle'), {
                    format: option.label,
                  })}
                  style={({ pressed }) => [
                    styles.segmentBtn,
                    {
                      backgroundColor: isSelected ? colors.brandSoft : 'transparent',
                      opacity: isExporting ? 0.6 : pressed ? 0.75 : 1,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.segmentBtnText,
                      {
                        color: isSelected ? colors.brandText : colors.textSecondary,
                        fontWeight: isSelected ? '600' : '500',
                      },
                    ]}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {isCompactKpi ? (
            <View style={[styles.kpiGrid, { backgroundColor: colors.surface }]}>
              <View style={styles.kpiGridRow}>
                <View style={styles.kpiCell}>
                  <Text style={[styles.kpiLabel, { color: colors.textMuted }]} numberOfLines={1}>
                    {kpiItems[0].label}
                  </Text>
                  <Text style={[styles.kpiValue, { color: kpiItems[0].color }]} numberOfLines={1}>
                    {kpiItems[0].value}
                  </Text>
                </View>
                <View style={[styles.kpiDivider, { backgroundColor: colors.border }]} />
                <View style={styles.kpiCell}>
                  <Text style={[styles.kpiLabel, { color: colors.textMuted }]} numberOfLines={1}>
                    {kpiItems[1].label}
                  </Text>
                  <Text style={[styles.kpiValue, { color: kpiItems[1].color }]} numberOfLines={1}>
                    {kpiItems[1].value}
                  </Text>
                </View>
              </View>
              <View style={[styles.kpiRowDivider, { backgroundColor: colors.border }]} />
              <View style={styles.kpiGridRow}>
                <View style={styles.kpiCell}>
                  <Text style={[styles.kpiLabel, { color: colors.textMuted }]} numberOfLines={1}>
                    {kpiItems[2].label}
                  </Text>
                  <Text style={[styles.kpiValue, { color: kpiItems[2].color }]} numberOfLines={1}>
                    {kpiItems[2].value}
                  </Text>
                </View>
                <View style={[styles.kpiDivider, { backgroundColor: colors.border }]} />
                <View style={styles.kpiCell}>
                  <Text style={[styles.kpiLabel, { color: colors.textMuted }]} numberOfLines={1}>
                    {kpiItems[3].label}
                  </Text>
                  <Text style={[styles.kpiValue, { color: kpiItems[3].color }]} numberOfLines={1}>
                    {kpiItems[3].value}
                  </Text>
                </View>
              </View>
            </View>
          ) : (
            <View style={[styles.kpiStrip, { backgroundColor: colors.surface }]}>
              {kpiItems.map((item, idx) => (
                <React.Fragment key={item.key}>
                  {idx > 0 && (
                    <View style={[styles.kpiDivider, { backgroundColor: colors.border }]} />
                  )}
                  <View style={styles.kpiCell}>
                    <Text style={[styles.kpiLabel, { color: colors.textMuted }]} numberOfLines={1}>
                      {item.label}
                    </Text>
                    <Text style={[styles.kpiValue, { color: item.color }]} numberOfLines={1}>
                      {item.value}
                    </Text>
                  </View>
                </React.Fragment>
              ))}
            </View>
          )}

          <View style={[styles.hairline, { backgroundColor: colors.border }]} />

          <View style={styles.previewSection}>
            <Text style={[styles.previewHeading, { color: colors.textSecondary }]}>
              {t('sd_v2.preview_label')}
            </Text>

            {hideBalances ? (
              <View style={[styles.discreetBox, { backgroundColor: colors.surface }]}>
                <View style={[styles.discreetIconBadge, { backgroundColor: colors.brandSoft }]}>
                  <EyeOff size={18} color={colors.brandText} />
                </View>
                <Text style={[styles.discreetTitle, { color: colors.textPrimary }]}>
                  {t('sd_v2.privacy_preview_title')}
                </Text>
                <Text style={[styles.discreetBody, { color: colors.textSecondary }]}>
                  {t('sd_v2.privacy_preview_body')}
                </Text>
              </View>
            ) : (
              <ScrollView
                nestedScrollEnabled
                style={[styles.previewScroll, { backgroundColor: colors.surface }]}
                contentContainerStyle={styles.previewScrollContent}
                showsVerticalScrollIndicator
              >
                <Text selectable style={[styles.previewText, { color: colors.textPrimary }]}>
                  {previewContent}
                </Text>
              </ScrollView>
            )}
          </View>

          {inlineFeedback && (
            <View
              accessible
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              style={[styles.feedbackBanner, { backgroundColor: colors.brandSoft }]}
            >
              <Check size={15} color={colors.brandText} strokeWidth={2.3} />
              <Text style={[styles.feedbackText, { color: colors.brandText }]} numberOfLines={2}>
                {inlineFeedback}
              </Text>
            </View>
          )}

          {effectivePendingMode !== null && (
            <View
              accessible
              accessibilityRole="alert"
              style={[styles.confirmBox, { backgroundColor: colors.brandSoft }]}
            >
              <Text style={[styles.confirmTitle, { color: colors.brandText }]}>
                {t('digest.privacy_confirm_title')}
              </Text>
              <Text style={[styles.confirmBody, { color: colors.textPrimary }]}>
                {t('digest.privacy_confirm_body')}
              </Text>
              <View style={styles.confirmActions}>
                <Pressable
                  onPress={() => setPendingMode(null)}
                  disabled={isExporting}
                  hitSlop={{ top: 2, bottom: 2 }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.confirmCancelBtn,
                    { backgroundColor: colors.cardBg, opacity: pressed ? 0.75 : 1 },
                  ]}
                >
                  <Text style={[styles.actionBtnText, { color: colors.textPrimary }]} numberOfLines={1}>
                    {t('common.cancel')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    void runExport(effectivePendingMode);
                  }}
                  disabled={isExporting}
                  hitSlop={{ top: 2, bottom: 2 }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.confirmContinueBtn,
                    {
                      backgroundColor: colors.brand,
                      opacity: isExporting ? 0.55 : pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.actionBtnText, { color: colors.brandOn }]} numberOfLines={1}>
                    {t('digest.privacy_confirm_cta')}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </ScrollView>

        <View style={styles.footerActions}>
          {Platform.OS === 'web' ? (
            <>
              <Pressable
                onPress={() => handleRequestExport('download')}
                disabled={isExporting}
                accessibilityRole="button"
                accessibilityState={{ disabled: isExporting }}
                style={({ pressed }) => [
                  styles.secondaryBtn,
                  {
                    backgroundColor: colors.surface,
                    opacity: isExporting ? 0.55 : pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Download size={16} color={colors.textPrimary} />
                <Text
                  style={[styles.actionBtnText, { color: colors.textPrimary }]}
                  numberOfLines={1}
                >
                  {interpolate(t('sd_v2.download_btn'), { ext: extLabel })}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => handleRequestExport('copy')}
                disabled={isExporting}
                accessibilityRole="button"
                accessibilityState={{ disabled: isExporting }}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: colors.brand,
                    opacity: isExporting ? 0.55 : pressed ? 0.82 : 1,
                  },
                ]}
              >
                <Copy size={16} color={colors.brandOn} />
                <Text
                  style={[styles.actionBtnText, { color: colors.brandOn }]}
                  numberOfLines={1}
                >
                  {t('sd_v2.copy_btn')}
                </Text>
              </Pressable>
            </>
          ) : (
            <Pressable
              onPress={() => handleRequestExport('share')}
              disabled={isExporting}
              accessibilityRole="button"
              accessibilityState={{ disabled: isExporting }}
              style={({ pressed }) => [
                styles.primaryBtn,
                {
                  backgroundColor: colors.brand,
                  opacity: isExporting ? 0.55 : pressed ? 0.82 : 1,
                },
              ]}
            >
              <Share2 size={16} color={colors.brandOn} />
              <Text style={[styles.actionBtnText, { color: colors.brandOn }]} numberOfLines={1}>
                {t('sd_v2.share_btn')}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  container: {
    padding: 20,
    gap: 12,
    flexShrink: 1,
    width: '100%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerTextWrap: {
    flex: 1,
    gap: 3,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '600',
  },
  headerSubtitle: {
    fontSize: 13,
    lineHeight: 18,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bodyScroll: {
    flexShrink: 1,
  },
  bodyScrollContent: {
    gap: 12,
  },
  monthStripContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 2,
  },
  monthChip: {
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    justifyContent: 'center',
  },
  monthChipText: {
    fontSize: 13,
    fontVariant: ['tabular-nums'],
  },
  segmentedControl: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 10,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    minHeight: 36,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnText: {
    fontSize: 13,
  },
  kpiStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
  },
  kpiGrid: {
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  kpiGridRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
  },
  kpiRowDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 6,
  },
  kpiCell: {
    flex: 1,
    minWidth: 0,
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 6,
  },
  kpiDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: '500',
  },
  kpiValue: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
  previewSection: {
    gap: 6,
  },
  previewHeading: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  previewScroll: {
    borderRadius: 10,
    maxHeight: 240,
  },
  previewScrollContent: {
    padding: 12,
  },
  previewText: {
    fontSize: 12.5,
    lineHeight: 19,
    fontVariant: ['tabular-nums'],
  },
  discreetBox: {
    borderRadius: 10,
    paddingVertical: 20,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 8,
  },
  discreetIconBadge: {
    width: 36,
    height: 36,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  discreetTitle: {
    fontSize: 14.5,
    fontWeight: '600',
    textAlign: 'center',
  },
  discreetBody: {
    fontSize: 12.5,
    lineHeight: 18,
    textAlign: 'center',
  },
  feedbackBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 8,
  },
  feedbackText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  confirmBox: {
    borderRadius: 10,
    padding: 12,
    gap: 6,
  },
  confirmTitle: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  confirmBody: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  confirmCancelBtn: {
    flex: 1,
    minHeight: 42,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmContinueBtn: {
    flex: 1,
    minHeight: 42,
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 2,
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  primaryBtn: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 10,
  },
  actionBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
});
