import React, { useCallback, useMemo, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Minus, Plus, Users } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { formatAmountDigits } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import {
  calculateInstallmentPreview,
  type InstallmentAmountMode,
} from '../../utils/installments';
import {
  applySplitNote,
  calculateBillSplit,
  formatSplitNote,
  formatSplitPercent,
  MAX_SPLIT_PEOPLE,
  MIN_SPLIT_PEOPLE,
  parseSplitPercent,
  type BillSplitErrorCode,
  type BillSplitMode,
  type BillSplitResult,
} from '../../utils/billSplit';
import { formatInstallmentDescription, stripInstallmentSuffix } from '../../utils/installments';
import type { Transaction } from '../../db/db';
import { parseAmountDigits } from './useTransactionFormState';

export function getSplitErrorMessage(
  errorCode: BillSplitErrorCode,
  t: (key: string) => string
): string {
  switch (errorCode) {
    case 'invalid_total':
      return t('bill_split.err_invalid_total');
    case 'invalid_people_count':
      return t('bill_split.err_invalid_people');
    case 'invalid_custom_amount':
      return t('bill_split.err_invalid_custom_amount');
    case 'custom_amount_exceeds_total':
      return t('bill_split.err_exceeds_total');
    case 'invalid_percent':
      return t('bill_split.err_invalid_percent');
    default:
      return t('bill_split.err_zero_share');
  }
}

export interface UseBillSplitOptions {
  totalAmount: number;
  type: Transaction['type'];
  isInstallmentActive: boolean;
  installmentCount: number;
  installmentMode: InstallmentAmountMode;
}

export interface BillSplitController {
  canUse: boolean;
  isActive: boolean;
  enabled: boolean;
  mode: BillSplitMode;
  people: number;
  userAbsorbsRemainder: boolean;
  customAmount: number;
  percentText: string;
  customAmountTouched: boolean;
  percentTouched: boolean;
  submitAttempted: boolean;
  result: BillSplitResult;
  parsedPercent: number | null;
  pillLabel: string;
  isReady: boolean;
  installmentPreview: ReturnType<typeof calculateInstallmentPreview> | null;
  toggleEnabled: () => void;
  selectMode: (nextMode: BillSplitMode) => void;
  setPeople: React.Dispatch<React.SetStateAction<number>>;
  toggleRemainder: () => void;
  changeCustomAmount: (raw: string) => void;
  changePercentText: (raw: string) => void;
  markSubmitAttempted: () => void;
  reset: () => void;
  applyToPayload: (
    payload: Partial<Transaction>,
    fallbackDescription: string,
    installmentMeta?: Pick<Transaction, 'installmentGroupId' | 'installmentIndex' | 'installmentTotal'>
  ) => Partial<Transaction>;
}

export function useBillSplit(options: UseBillSplitOptions): BillSplitController {
  const { totalAmount, type, isInstallmentActive, installmentCount, installmentMode } = options;
  const { language, t } = useLanguage();

  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<BillSplitMode>('equal');
  const [people, setPeople] = useState(2);
  const [userAbsorbsRemainder, setUserAbsorbsRemainder] = useState(true);
  const [customAmount, setCustomAmount] = useState(0);
  const [percentText, setPercentText] = useState('50');
  const [customAmountTouched, setCustomAmountTouched] = useState(false);
  const [percentTouched, setPercentTouched] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);

  const canUse = type === 'expense' || type === 'daily' || type === 'credit';
  const isActive = canUse && enabled;

  const result = useMemo(
    () =>
      calculateBillSplit({
        total: totalAmount,
        mode,
        peopleCount: people,
        userAbsorbsRemainder,
        customAmount,
        customPercent: percentText,
      }),
    [totalAmount, mode, people, userAbsorbsRemainder, customAmount, percentText]
  );

  const installmentPreview = useMemo(() => {
    if (!isActive || !result.valid || result.userShare <= 0 || !isInstallmentActive) {
      return null;
    }
    return calculateInstallmentPreview(result.userShare, installmentCount, installmentMode);
  }, [isActive, result.valid, result.userShare, isInstallmentActive, installmentCount, installmentMode]);

  const parsedPercent = useMemo(() => parseSplitPercent(percentText), [percentText]);

  const pillLabel = useMemo(() => {
    if (!isActive) return t('bill_split.off');
    if (mode === 'equal') return `1/${result.peopleCount}`;
    if (mode === 'custom_percent') {
      return parsedPercent !== null && parsedPercent > 0 && parsedPercent <= 100
        ? formatSplitPercent(parsedPercent, language)
        : '%';
    }
    return t('bill_split.custom_badge');
  }, [isActive, mode, result.peopleCount, parsedPercent, language, t]);

  const isReady = !isActive || (result.valid && result.userShare > 0);

  const animateNext = useCallback(() => {
    if (Platform.OS !== 'web') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
  }, []);

  const toggleEnabled = useCallback(() => {
    animateNext();
    setEnabled((prev) => {
      const next = !prev;
      if (!next) {
        setCustomAmountTouched(false);
        setPercentTouched(false);
        setSubmitAttempted(false);
      }
      return next;
    });
  }, [animateNext]);

  const selectMode = useCallback(
    (nextMode: BillSplitMode) => {
      animateNext();
      setMode(nextMode);
      setSubmitAttempted(false);
      if (nextMode === 'custom_amount') {
        setCustomAmountTouched(false);
      } else if (nextMode === 'custom_percent') {
        setPercentTouched(false);
      }
    },
    [animateNext]
  );

  const toggleRemainder = useCallback(() => {
    setUserAbsorbsRemainder((prev) => !prev);
  }, []);

  const changeCustomAmount = useCallback((raw: string) => {
    setCustomAmountTouched(true);
    setCustomAmount(parseAmountDigits(raw));
  }, []);

  const changePercentText = useCallback((raw: string) => {
    setPercentTouched(true);
    setPercentText(raw);
  }, []);

  const markSubmitAttempted = useCallback(() => {
    setSubmitAttempted(true);
    if (mode === 'custom_amount') {
      setCustomAmountTouched(true);
    } else if (mode === 'custom_percent') {
      setPercentTouched(true);
    }
  }, [mode]);

  const reset = useCallback(() => {
    setEnabled(false);
    setMode('equal');
    setPeople(2);
    setUserAbsorbsRemainder(true);
    setCustomAmount(0);
    setPercentText('50');
    setCustomAmountTouched(false);
    setPercentTouched(false);
    setSubmitAttempted(false);
  }, []);

  const applyToPayload = useCallback(
    (
      payload: Partial<Transaction>,
      fallbackDescription: string,
      installmentMeta?: Pick<
        Transaction,
        'installmentGroupId' | 'installmentIndex' | 'installmentTotal'
      >
    ): Partial<Transaction> => {
      if (!isActive) return payload;
      const note = formatSplitNote({
        mode,
        totalAmount: result.totalAmount,
        language,
        peopleCount: result.peopleCount,
        percent: parsedPercent ?? 0,
      });
      const baseDesc = payload.description ?? fallbackDescription;
      const nextDesc =
        installmentMeta?.installmentGroupId &&
        installmentMeta.installmentIndex &&
        installmentMeta.installmentTotal
          ? formatInstallmentDescription(
              applySplitNote(stripInstallmentSuffix(baseDesc), note),
              installmentMeta.installmentIndex,
              installmentMeta.installmentTotal
            )
          : applySplitNote(baseDesc, note);
      return {
        ...payload,
        amount: result.userShare,
        description: nextDesc,
      };
    },
    [isActive, mode, result.totalAmount, result.peopleCount, result.userShare, language, parsedPercent]
  );

  return {
    canUse,
    isActive,
    enabled,
    mode,
    people,
    userAbsorbsRemainder,
    customAmount,
    percentText,
    customAmountTouched,
    percentTouched,
    submitAttempted,
    result,
    parsedPercent,
    pillLabel,
    isReady,
    installmentPreview,
    toggleEnabled,
    selectMode,
    setPeople,
    toggleRemainder,
    changeCustomAmount,
    changePercentText,
    markSubmitAttempted,
    reset,
    applyToPayload,
  };
}

export interface BillSplitSectionProps {
  totalAmount: number;
  split: BillSplitController;
  variant?: 'row' | 'card';
}

export const BillSplitSection: React.FC<BillSplitSectionProps> = ({
  totalAmount,
  split,
  variant = 'row',
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const splitErrorColor = isDark ? colors.redDark : colors.red;
  const isCard = variant === 'card';

  if (!split.canUse) return null;

  const hasValidTotal = Number.isFinite(totalAmount) && totalAmount > 0;
  const isInvalidSplit = !split.result.valid || split.result.userShare <= 0;
  const shouldSuppressUntouchedCustomAmountError =
    split.mode === 'custom_amount' &&
    split.result.errorCode === 'invalid_custom_amount' &&
    !split.customAmountTouched &&
    !split.submitAttempted;
  const shouldSuppressUntouchedPercentError =
    split.mode === 'custom_percent' &&
    split.result.errorCode === 'invalid_percent' &&
    !split.percentTouched &&
    !split.submitAttempted;
  const showInlineError =
    hasValidTotal &&
    isInvalidSplit &&
    !shouldSuppressUntouchedCustomAmountError &&
    !shouldSuppressUntouchedPercentError;

  const panelBg = isCard ? colors.cardBg : colors.surface;
  const inactiveChipBg = isCard ? colors.cardBg : colors.surface;

  return (
    <View
      style={
        isCard
          ? styles.cardContainer
          : [styles.rowContainer, { borderBottomColor: colors.border }]
      }
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${t('bill_split.toggle')}: ${split.pillLabel}`}
        accessibilityState={{ expanded: split.isActive }}
        onPress={split.toggleEnabled}
        style={
          isCard
            ? [
                styles.cardHeader,
                { borderColor: colors.border, backgroundColor: colors.surface },
              ]
            : styles.rowHeader
        }
      >
        <Users
          size={isCard ? 16 : 24}
          color={split.isActive ? colors.brandText : colors.textSecondary}
        />
        <Text
          numberOfLines={1}
          style={[
            isCard ? styles.cardHeaderLabel : styles.rowHeaderLabel,
            { color: colors.textPrimary },
          ]}
        >
          {t('bill_split.toggle')}
        </Text>
        <View
          style={[
            styles.pillToggle,
            {
              backgroundColor: split.isActive
                ? colors.brand
                : isCard
                  ? colors.cardBg
                  : colors.surface,
            },
          ]}
        >
          <Text
            style={[
              styles.pillToggleText,
              { color: split.isActive ? colors.brandOn : colors.textPrimary },
            ]}
          >
            {split.pillLabel}
          </Text>
        </View>
      </Pressable>

      {split.isActive && (
        <View
          style={
            isCard
              ? [
                  styles.cardBody,
                  { borderColor: colors.border, backgroundColor: colors.surface },
                ]
              : styles.rowBody
          }
        >
          <View style={styles.splitModeRow}>
            {(
              [
                { mode: 'equal', label: t('bill_split.mode_equal') },
                { mode: 'custom_amount', label: t('bill_split.mode_amount') },
                { mode: 'custom_percent', label: t('bill_split.mode_percent') },
              ] as const
            ).map((opt) => {
              const active = split.mode === opt.mode;
              return (
                <Pressable
                  key={opt.mode}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  onPress={() => split.selectMode(opt.mode)}
                  style={[
                    styles.splitModeChip,
                    {
                      backgroundColor: active ? colors.brand : inactiveChipBg,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.splitModeChipText,
                      { color: active ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {split.mode === 'equal' && (
            <View style={styles.splitSectionGap}>
              <Text style={[styles.splitInputLabel, { color: colors.textSecondary }]}>
                {t('bill_split.people_label')}
              </Text>
              <View style={styles.presetRow}>
                {[2, 3, 4, 5, 6].map((preset) => {
                  const active = split.people === preset;
                  return (
                    <Pressable
                      key={preset}
                      accessibilityRole="button"
                      accessibilityLabel={`${preset} ${t('bill_split.people_label').toLowerCase()}`}
                      accessibilityState={{ selected: active }}
                      onPress={() => split.setPeople(preset)}
                      style={[
                        styles.splitPresetChip,
                        {
                          backgroundColor: active ? colors.brand : inactiveChipBg,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.splitPresetChipText,
                          { color: active ? colors.brandOn : colors.textPrimary },
                        ]}
                      >
                        {preset}
                      </Text>
                    </Pressable>
                  );
                })}
                <View style={[styles.splitStepper, { backgroundColor: inactiveChipBg }]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('forms_mod_split_decrease_people')}
                    accessibilityState={{ disabled: split.people <= MIN_SPLIT_PEOPLE }}
                    disabled={split.people <= MIN_SPLIT_PEOPLE}
                    hitSlop={4}
                    onPress={() =>
                      split.setPeople((c) => Math.max(MIN_SPLIT_PEOPLE, c - 1))
                    }
                    style={[
                      styles.splitStepperBtn,
                      { opacity: split.people <= MIN_SPLIT_PEOPLE ? 0.35 : 1 },
                    ]}
                  >
                    <Minus size={16} color={colors.textPrimary} />
                  </Pressable>
                  <Text style={[styles.miniStepperText, { color: colors.textPrimary }]}>
                    {split.people}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('forms_mod_split_increase_people')}
                    accessibilityState={{ disabled: split.people >= MAX_SPLIT_PEOPLE }}
                    disabled={split.people >= MAX_SPLIT_PEOPLE}
                    hitSlop={4}
                    onPress={() =>
                      split.setPeople((c) => Math.min(MAX_SPLIT_PEOPLE, c + 1))
                    }
                    style={[
                      styles.splitStepperBtn,
                      { opacity: split.people >= MAX_SPLIT_PEOPLE ? 0.35 : 1 },
                    ]}
                  >
                    <Plus size={16} color={colors.textPrimary} />
                  </Pressable>
                </View>
              </View>

              {split.result.remainderCents > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ selected: split.userAbsorbsRemainder }}
                  onPress={split.toggleRemainder}
                  style={[styles.splitRemainderBtn, { backgroundColor: inactiveChipBg }]}
                >
                  <Text style={[styles.splitHintText, { color: colors.textSecondary }]}>
                    {interpolate(
                      t(
                        split.userAbsorbsRemainder
                          ? 'bill_split.remainder_absorbs_you'
                          : 'bill_split.remainder_absorbs_other'
                      ),
                      {
                        remainder: formatMoney(split.result.remainderCents / 100, language),
                      }
                    )}
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {split.mode === 'custom_amount' && (
            <View style={styles.splitSectionGap}>
              <Text style={[styles.splitInputLabel, { color: colors.textSecondary }]}>
                {t('bill_split.your_share_input_label')}
              </Text>
              <View style={[styles.splitInputBox, { backgroundColor: inactiveChipBg }]}>
                <Text style={[styles.splitInputAffix, { color: colors.textSecondary }]}>
                  R$
                </Text>
                <TextInput
                  accessibilityLabel={t('bill_split.your_share_input_label')}
                  keyboardType="numeric"
                  returnKeyType="done"
                  value={formatAmountDigits(split.customAmount, language)}
                  onChangeText={split.changeCustomAmount}
                  style={[
                    styles.splitTextInput,
                    { color: colors.textPrimary },
                    Platform.OS === 'web'
                      ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                      : null,
                  ]}
                />
              </View>
            </View>
          )}

          {split.mode === 'custom_percent' && (
            <View style={styles.splitSectionGap}>
              <Text style={[styles.splitInputLabel, { color: colors.textSecondary }]}>
                {t('bill_split.your_percent_input_label')}
              </Text>
              <View style={styles.presetRow}>
                {(['25', '50', '75'] as const).map((pct) => {
                  const active =
                    split.parsedPercent !== null &&
                    Math.abs(split.parsedPercent - Number(pct)) < 0.001;
                  return (
                    <Pressable
                      key={pct}
                      accessibilityRole="button"
                      accessibilityLabel={`${pct}%`}
                      accessibilityState={{ selected: active }}
                      onPress={() => split.changePercentText(pct)}
                      style={[
                        styles.splitPresetChip,
                        {
                          backgroundColor: active ? colors.brand : inactiveChipBg,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.splitPresetChipText,
                          { color: active ? colors.brandOn : colors.textPrimary },
                        ]}
                      >
                        {pct}%
                      </Text>
                    </Pressable>
                  );
                })}
                <View
                  style={[
                    styles.splitInputBox,
                    styles.splitPercentBox,
                    { backgroundColor: inactiveChipBg },
                  ]}
                >
                  <TextInput
                    accessibilityLabel={t('bill_split.your_percent_input_label')}
                    keyboardType="decimal-pad"
                    returnKeyType="done"
                    placeholder="50"
                    placeholderTextColor={colors.textSecondary}
                    value={split.percentText}
                    onChangeText={split.changePercentText}
                    style={[
                      styles.splitTextInput,
                      { color: colors.textPrimary },
                      Platform.OS === 'web'
                        ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                        : null,
                    ]}
                  />
                  <Text style={[styles.splitInputAffix, { color: colors.textSecondary }]}>
                    %
                  </Text>
                </View>
              </View>
            </View>
          )}

          <View
            accessibilityLiveRegion="polite"
            style={[styles.splitPreviewCard, { backgroundColor: panelBg }]}
          >
            {!hasValidTotal ? (
              <Text style={[styles.splitHintText, { color: colors.textSecondary }]}>
                {t('bill_split.enter_total_hint')}
              </Text>
            ) : showInlineError ? (
              <Text
                accessibilityRole="alert"
                style={[styles.splitErrorText, { color: splitErrorColor }]}
              >
                {!split.result.valid
                  ? getSplitErrorMessage(split.result.errorCode, t)
                  : t('bill_split.err_zero_share')}
              </Text>
            ) : shouldSuppressUntouchedCustomAmountError ? (
              <Text style={[styles.splitHintText, { color: colors.textSecondary }]}>
                {t('forms_mod_split_custom_amount_hint')}
              </Text>
            ) : shouldSuppressUntouchedPercentError ? (
              <Text style={[styles.splitHintText, { color: colors.textSecondary }]}>
                {t('bill_split.err_invalid_percent')}
              </Text>
            ) : (
              <>
                <View style={styles.splitPreviewRow}>
                  <Text style={[styles.splitPreviewLabel, { color: colors.textSecondary }]}>
                    {t('bill_split.your_share_label')}
                  </Text>
                  <Text style={[styles.splitPreviewValueStrong, { color: colors.textPrimary }]}>
                    {formatMoney(split.result.userShare, language)}
                  </Text>
                </View>
                <View style={styles.splitPreviewRow}>
                  <Text style={[styles.splitPreviewLabel, { color: colors.textSecondary }]}>
                    {t('bill_split.others_share_label')}
                  </Text>
                  <Text style={[styles.splitPreviewValue, { color: colors.textPrimary }]}>
                    {formatMoney(split.result.othersTotal, language)}
                  </Text>
                </View>
                {split.mode === 'equal' && split.result.peopleCount > 2 && (() => {
                  const othersCount = split.result.peopleCount - 1;
                  const isExact =
                    Math.round(split.result.othersTotal * 100) % othersCount === 0;
                  return (
                    <Text style={[styles.splitHintText, { color: colors.textSecondary }]}>
                      {interpolate(t('bill_split.per_other_hint'), {
                        count: String(othersCount),
                        amount: `${isExact ? '' : '~'}${formatMoney(
                          split.result.perOtherShare,
                          language
                        )}`,
                      })}
                    </Text>
                  );
                })()}
                {split.installmentPreview && (
                  <Text style={[styles.splitHintText, { color: colors.textSecondary }]}>
                    {interpolate(t('bill_split.installment_preview'), {
                      count: String(split.installmentPreview.count),
                      per: formatMoney(split.installmentPreview.perInstallment, language),
                      total: formatMoney(split.installmentPreview.totalAmount, language),
                    })}
                  </Text>
                )}
              </>
            )}
          </View>
        </View>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  rowContainer: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 14 },
  rowHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 4,
    minHeight: 44,
  },
  rowHeaderLabel: { fontSize: 17, fontWeight: '600', flex: 1 },
  rowBody: { marginTop: 12, gap: 12 },
  cardContainer: { gap: 8 },
  cardHeader: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  cardHeaderLabel: { fontSize: 14, fontWeight: '600', flex: 1 },
  cardBody: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 10,
    gap: 10,
  },
  pillToggle: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 6 },
  pillToggleText: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  miniStepperText: {
    fontSize: 14,
    fontWeight: '700',
    minWidth: 20,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  splitModeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  splitModeChip: {
    flexGrow: 1,
    minHeight: 44,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitModeChipText: { fontSize: 13, fontWeight: '700' },
  splitPresetChip: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitPresetChipText: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  splitStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 4,
    minHeight: 44,
    borderRadius: 8,
  },
  splitStepperBtn: {
    minWidth: 40,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  splitSectionGap: { gap: 8 },
  splitRemainderBtn: {
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 44,
    justifyContent: 'center',
  },
  splitInputLabel: { fontSize: 12, fontWeight: '500' },
  splitInputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 44,
  },
  splitPercentBox: { minWidth: 96, flex: 1 },
  splitInputAffix: { fontSize: 14, fontWeight: '600' },
  splitTextInput: {
    flex: 1,
    fontSize: 16,
    fontWeight: '600',
    padding: 0,
    minWidth: 36,
    fontVariant: ['tabular-nums'],
  },
  splitPreviewCard: {
    borderRadius: 8,
    padding: 12,
    gap: 6,
  },
  splitPreviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  splitPreviewLabel: { fontSize: 13, fontWeight: '500', flexShrink: 1 },
  splitPreviewValueStrong: {
    fontSize: 15,
    fontWeight: '600',
    flexShrink: 0,
    fontVariant: ['tabular-nums'],
  },
  splitPreviewValue: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 0,
    fontVariant: ['tabular-nums'],
  },
  splitHintText: { fontSize: 12, fontWeight: '500', fontVariant: ['tabular-nums'] },
  splitErrorText: { fontSize: 13, fontWeight: '600' },
});
