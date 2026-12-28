import React, { useCallback, useState } from 'react';
import {
  LayoutAnimation,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { format } from 'date-fns';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { formatCurrency, getDateLocale } from '../../utils/format';
import { parseDateKey } from '../../utils/dateKey';
import {
  DEFAULT_WHAT_IF_SCENARIO,
  type SimulateHorizonteResult,
  type WhatIfScenario,
} from '../../utils/whatIfSimulator';
import { AnimatedChevron } from '../ui/Motion';

export interface WhatIfSimulatorPanelProps {
  scenario: WhatIfScenario;
  onChange: (next: WhatIfScenario) => void;
  onReset: () => void;
  result: SimulateHorizonteResult;
  isActive: boolean;
  isDesktop?: boolean;
}

const INSTALLMENT_OPTIONS = [1, 3, 6, 12] as const;

interface PresetOption {
  id: string;
  labelPt: string;
  labelEn: string;
  scenario: WhatIfScenario;
}

const PRESETS: PresetOption[] = [
  {
    id: 'cut-daily',
    labelPt: '-R$ 15/dia',
    labelEn: '-R$ 15/day',
    scenario: { ...DEFAULT_WHAT_IF_SCENARIO, dailyDelta: -15 },
  },
  {
    id: 'extra-income',
    labelPt: '+R$ 500/mês',
    labelEn: '+R$ 500/mo',
    scenario: { ...DEFAULT_WHAT_IF_SCENARIO, monthlyIncomeDelta: 500 },
  },
  {
    id: 'purchase-6x',
    labelPt: 'Compra R$ 1.200 6x',
    labelEn: 'Buy R$ 1,200 6x',
    scenario: { ...DEFAULT_WHAT_IF_SCENARIO, oneOffPurchaseAmount: 1200, installments: 6 },
  },
];

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(128, 128, 128, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function ensureBadgeTextTone(hex: string, isDark: boolean): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const target = isDark ? 255 : 0;
  const amt = 0.2;
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r + (target - r) * amt)}${toHex(g + (target - g) * amt)}${toHex(b + (target - b) * amt)}`;
}

function parseLocaleNumber(raw: string, allowNegative: boolean): number {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned || cleaned === '-' || cleaned === '+' || cleaned === ',' || cleaned === '.') {
    return 0;
  }
  const normalized = cleaned.replace(',', '.');
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return 0;
  if (!allowNegative && parsed < 0) return Math.abs(parsed);
  return parsed;
}

function sanitizeInputText(raw: string, allowNegative: boolean): string {
  let out = '';
  let hasDecimal = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch >= '0' && ch <= '9') {
      out += ch;
    } else if ((ch === ',' || ch === '.') && !hasDecimal) {
      hasDecimal = true;
      out += ch;
    } else if (allowNegative && ch === '-' && out.length === 0) {
      out += ch;
    }
  }
  return out;
}

function formatNumberDraft(value: number): string {
  if (!Number.isFinite(value) || value === 0) return '';
  return String(value);
}

function formatShortDate(dateKey: string, language: Language): string {
  const parsed = parseDateKey(dateKey);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM/yyyy');
  }
  return format(parsed, 'MMM d, yyyy', { locale: getDateLocale(language) });
}

function isPresetMatched(current: WhatIfScenario, preset: WhatIfScenario): boolean {
  return (
    current.oneOffPurchaseAmount === preset.oneOffPurchaseAmount &&
    current.installments === preset.installments &&
    current.dailyDelta === preset.dailyDelta &&
    current.monthlyIncomeDelta === preset.monthlyIncomeDelta
  );
}

export function WhatIfSimulatorPanel({
  scenario,
  onChange,
  onReset,
  result,
  isActive,
  isDesktop = false,
}: WhatIfSimulatorPanelProps) {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();

  const [expanded, setExpanded] = useState(false);
  const [purchaseText, setPurchaseText] = useState(() =>
    formatNumberDraft(scenario.oneOffPurchaseAmount),
  );
  const [dailyText, setDailyText] = useState(() => formatNumberDraft(scenario.dailyDelta));
  const [incomeText, setIncomeText] = useState(() =>
    formatNumberDraft(scenario.monthlyIncomeDelta),
  );

  const handleToggle = useCallback(() => {
    if (Platform.OS !== 'web') {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setExpanded((prev) => !prev);
  }, []);

  const syncDraftsFromScenario = useCallback((next: WhatIfScenario) => {
    setPurchaseText(formatNumberDraft(next.oneOffPurchaseAmount));
    setDailyText(formatNumberDraft(next.dailyDelta));
    setIncomeText(formatNumberDraft(next.monthlyIncomeDelta));
  }, []);

  const handleReset = useCallback(() => {
    syncDraftsFromScenario(DEFAULT_WHAT_IF_SCENARIO);
    onReset();
  }, [onReset, syncDraftsFromScenario]);

  const handleApplyPreset = useCallback(
    (preset: PresetOption) => {
      if (isPresetMatched(scenario, preset.scenario)) {
        handleReset();
        return;
      }
      syncDraftsFromScenario(preset.scenario);
      onChange(preset.scenario);
    },
    [handleReset, onChange, scenario, syncDraftsFromScenario],
  );

  const handlePurchaseChange = useCallback(
    (text: string) => {
      const clean = sanitizeInputText(text, false);
      setPurchaseText(clean);
      const amount = parseLocaleNumber(clean, false);
      onChange({ ...scenario, oneOffPurchaseAmount: amount });
    },
    [onChange, scenario],
  );

  const handleInstallmentsChange = useCallback(
    (installments: number) => {
      onChange({ ...scenario, installments });
    },
    [onChange, scenario],
  );

  const handleDailyChange = useCallback(
    (text: string) => {
      const clean = sanitizeInputText(text, true);
      setDailyText(clean);
      const dailyDelta = parseLocaleNumber(clean, true);
      onChange({ ...scenario, dailyDelta });
    },
    [onChange, scenario],
  );

  const handleToggleDailySign = useCallback(() => {
    if (dailyText.startsWith('-')) {
      const nextText = dailyText.slice(1);
      setDailyText(nextText);
      onChange({ ...scenario, dailyDelta: parseLocaleNumber(nextText, true) });
    } else {
      const nextText = dailyText ? `-${dailyText}` : '-';
      setDailyText(nextText);
      onChange({ ...scenario, dailyDelta: parseLocaleNumber(nextText, true) });
    }
  }, [dailyText, onChange, scenario]);

  const handleIncomeChange = useCallback(
    (text: string) => {
      const clean = sanitizeInputText(text, true);
      setIncomeText(clean);
      const monthlyIncomeDelta = parseLocaleNumber(clean, true);
      onChange({ ...scenario, monthlyIncomeDelta });
    },
    [onChange, scenario],
  );

  const handleToggleIncomeSign = useCallback(() => {
    if (incomeText.startsWith('-')) {
      const nextText = incomeText.slice(1);
      setIncomeText(nextText);
      onChange({ ...scenario, monthlyIncomeDelta: parseLocaleNumber(nextText, true) });
    } else {
      const nextText = incomeText ? `-${incomeText}` : '-';
      setIncomeText(nextText);
      onChange({ ...scenario, monthlyIncomeDelta: parseLocaleNumber(nextText, true) });
    }
  }, [incomeText, onChange, scenario]);

  const positiveColor = isDark ? colors.greenDark : colors.green;
  const negativeColor = isDark ? colors.redDark : colors.red;
  const positiveBadgeText = ensureBadgeTextTone(positiveColor, isDark);
  const negativeBadgeText = ensureBadgeTextTone(negativeColor, isDark);
  const pillAlpha = isDark ? 0.18 : 0.12;

  const impactColor =
    result.deltaEndBalance > 0
      ? positiveColor
      : result.deltaEndBalance < 0
        ? negativeColor
        : colors.textSecondary;
  const impactBadgeText =
    result.deltaEndBalance > 0
      ? positiveBadgeText
      : result.deltaEndBalance < 0
        ? negativeBadgeText
        : colors.textSecondary;

  const impactPrefix = result.deltaEndBalance > 0 ? '+' : '';
  const impactFormatted = hideBalances
    ? formatMoney(result.deltaEndBalance, language)
    : `${impactPrefix}${formatCurrency(result.deltaEndBalance, language)}`;

  const simulatedEndColor =
    result.simulatedEndBalance < 0 ? negativeColor : colors.textPrimary;
  const signToggleLabel = language === 'pt' ? 'Alternar sinal +/-' : 'Toggle +/-';

  return (
    <View
      style={[
        styles.wrapper,
        {
          backgroundColor: colors.surface,
          borderBottomColor: colors.border,
        },
        isDesktop && styles.wrapperDesktop,
      ]}
    >
      <View
        style={[
          styles.card,
          { backgroundColor: colors.cardBg },
        ]}
      >
        {/* Collapsible Header Row */}
        <Pressable
          onPress={handleToggle}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          accessibilityLabel={t('whatif.toggle')}
          style={({ pressed }) => [
            styles.headerRow,
            pressed && { opacity: 0.85 },
          ]}
        >
          <View style={styles.headerLeft}>
            <SlidersHorizontal
              size={15}
              color={isActive ? colors.brandText : colors.textSecondary}
            />
            <Text
              style={[styles.headerTitle, { color: colors.textPrimary }]}
              numberOfLines={1}
            >
              {expanded ? t('whatif.title') : t('whatif.toggle')}
            </Text>
          </View>

          <View style={styles.headerRight}>
            {isActive && (
              <View
                style={[
                  styles.impactPill,
                  { backgroundColor: hexToRgba(impactColor, pillAlpha) },
                ]}
              >
                <Text
                  style={[styles.impactPillText, { color: impactBadgeText }]}
                  numberOfLines={1}
                >
                  {impactFormatted}
                </Text>
              </View>
            )}
            <AnimatedChevron expanded={expanded}>
              <ChevronDown size={18} color={colors.textSecondary} />
            </AnimatedChevron>
          </View>
        </Pressable>

        {/* Expanded Bento Body */}
        {expanded && (
          <View style={[styles.body, { borderTopColor: colors.border }]}>
            {/* Subtitle + Reset Row */}
            <View style={styles.subtitleRow}>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                {t('whatif.subtitle')}
              </Text>
              {isActive && (
                <Pressable
                  onPress={handleReset}
                  hitSlop={{ top: 9, bottom: 9, left: 6, right: 6 }}
                  accessibilityRole="button"
                  accessibilityLabel={t('whatif.reset')}
                  style={({ pressed }) => [
                    styles.resetBtn,
                    { backgroundColor: colors.surface },
                    pressed && { opacity: 0.75 },
                  ]}
                >
                  <RotateCcw size={12} color={colors.textSecondary} />
                  <Text style={[styles.resetText, { color: colors.textPrimary }]}>
                    {t('whatif.reset')}
                  </Text>
                </Pressable>
              )}
            </View>

            {/* Quick Preset Chips */}
            <View style={styles.presetsRow}>
              {PRESETS.map((preset) => {
                const matched = isPresetMatched(scenario, preset.scenario);
                return (
                  <Pressable
                    key={preset.id}
                    onPress={() => handleApplyPreset(preset)}
                    hitSlop={{ top: 8, bottom: 8, left: 3, right: 3 }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: matched }}
                    style={({ pressed }) => [
                      styles.presetChip,
                      {
                        backgroundColor: matched ? colors.brand : colors.surface,
                      },
                      pressed && { opacity: 0.8 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.presetText,
                        { color: matched ? colors.brandOn : colors.textPrimary },
                      ]}
                      numberOfLines={1}
                    >
                      {language === 'pt' ? preset.labelPt : preset.labelEn}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Compact Inputs Grid */}
            <View style={[styles.inputsGrid, isDesktop && styles.inputsGridDesktop]}>
              {/* Hypothetical Purchase + Installments */}
              <View
                style={[
                  styles.inputBlock,
                  styles.purchaseBlock,
                  !isDesktop && [
                    styles.inputBlockDivider,
                    { borderBottomColor: colors.border },
                  ],
                ]}
              >
                <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
                  {t('whatif.purchase_label')}
                </Text>
                <View style={styles.purchaseInputRow}>
                  <TextInput
                    value={purchaseText}
                    onChangeText={handlePurchaseChange}
                    placeholder="0,00"
                    placeholderTextColor={colors.textMuted}
                    keyboardType={Platform.OS === 'ios' ? 'decimal-pad' : 'numeric'}
                    accessibilityLabel={t('whatif.purchase_label')}
                    style={[
                      styles.textInput,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        color: colors.textPrimary,
                      },
                    ]}
                  />
                  <View style={styles.installmentsGroup}>
                    <Text style={[styles.installmentsLabel, { color: colors.textMuted }]}>
                      {t('whatif.installments_label')}
                    </Text>
                    <View style={styles.installmentPills}>
                      {INSTALLMENT_OPTIONS.map((opt) => {
                        const selected = scenario.installments === opt;
                        return (
                          <Pressable
                            key={opt}
                            onPress={() => handleInstallmentsChange(opt)}
                            hitSlop={{ top: 9, bottom: 9, left: 3, right: 3 }}
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                            style={[
                              styles.installmentPill,
                              {
                                backgroundColor: selected ? colors.primary : colors.surface,
                              },
                            ]}
                          >
                            <Text
                              style={[
                                styles.installmentPillText,
                                { color: selected ? colors.bg : colors.textSecondary },
                              ]}
                            >
                              {opt}x
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>
                  </View>
                </View>
              </View>

              {/* Daily Delta + Monthly Income Delta */}
              <View style={styles.deltaRow}>
                <View style={[styles.inputBlock, styles.deltaBlock]}>
                  <Text
                    style={[styles.inputLabel, { color: colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {t('whatif.daily_delta_label')}
                  </Text>
                  <View style={styles.signedInputRow}>
                    <Pressable
                      onPress={handleToggleDailySign}
                      hitSlop={{ top: 2, bottom: 2, left: 6, right: 0 }}
                      accessibilityRole="button"
                      accessibilityLabel={signToggleLabel}
                      style={[
                        styles.signBtn,
                        {
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <Text style={[styles.signBtnText, { color: colors.textPrimary }]}>
                        {dailyText.startsWith('-') ? '−' : '+'}
                      </Text>
                    </Pressable>
                    <TextInput
                      value={dailyText}
                      onChangeText={handleDailyChange}
                      placeholder="-15"
                      placeholderTextColor={colors.textMuted}
                      keyboardType={
                        Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'
                      }
                      accessibilityLabel={t('whatif.daily_delta_label')}
                      style={[
                        styles.textInput,
                        {
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                          color: colors.textPrimary,
                        },
                      ]}
                    />
                  </View>
                </View>

                <View style={[styles.inputBlock, styles.deltaBlock]}>
                  <Text
                    style={[styles.inputLabel, { color: colors.textSecondary }]}
                    numberOfLines={1}
                  >
                    {t('whatif.monthly_income_delta')}
                  </Text>
                  <View style={styles.signedInputRow}>
                    <Pressable
                      onPress={handleToggleIncomeSign}
                      hitSlop={{ top: 2, bottom: 2, left: 6, right: 0 }}
                      accessibilityRole="button"
                      accessibilityLabel={signToggleLabel}
                      style={[
                        styles.signBtn,
                        {
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <Text style={[styles.signBtnText, { color: colors.textPrimary }]}>
                        {incomeText.startsWith('-') ? '−' : '+'}
                      </Text>
                    </Pressable>
                    <TextInput
                      value={incomeText}
                      onChangeText={handleIncomeChange}
                      placeholder="+500"
                      placeholderTextColor={colors.textMuted}
                      keyboardType={
                        Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'
                      }
                      accessibilityLabel={t('whatif.monthly_income_delta')}
                      style={[
                        styles.textInput,
                        {
                          backgroundColor: colors.surface,
                          borderColor: colors.border,
                          color: colors.textPrimary,
                        },
                      ]}
                    />
                  </View>
                </View>
              </View>
            </View>

            {/* 3-Metric Comparison Bar */}
            <View style={styles.metricsRow}>
              <View
                style={[
                  styles.metricCell,
                  { backgroundColor: colors.surface },
                ]}
              >
                <Text
                  style={[styles.metricLabel, { color: colors.textMuted }]}
                  numberOfLines={1}
                >
                  {t('whatif.baseline_end')}
                </Text>
                <Text
                  style={[styles.metricValue, { color: colors.textPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                >
                  {formatMoney(result.baselineEndBalance, language)}
                </Text>
              </View>

              <View
                style={[
                  styles.metricCell,
                  { backgroundColor: colors.surface },
                ]}
              >
                <Text
                  style={[styles.metricLabel, { color: colors.textMuted }]}
                  numberOfLines={1}
                >
                  {t('whatif.simulated_end')}
                </Text>
                <Text
                  style={[styles.metricValue, { color: simulatedEndColor }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                >
                  {formatMoney(result.simulatedEndBalance, language)}
                </Text>
              </View>

              <View
                style={[
                  styles.metricCell,
                  {
                    backgroundColor: isActive
                      ? hexToRgba(impactColor, isDark ? 0.14 : 0.09)
                      : colors.surface,
                  },
                ]}
              >
                <Text
                  style={[styles.metricLabel, { color: colors.textMuted }]}
                  numberOfLines={1}
                >
                  {t('whatif.impact')}
                </Text>
                <Text
                  style={[
                    styles.metricValue,
                    { color: isActive ? impactBadgeText : impactColor },
                  ]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                >
                  {impactFormatted}
                </Text>
              </View>
            </View>

            {/* Negative Balance Warning / Health Status Badge */}
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor: result.firstNegativeDateKey
                    ? hexToRgba(negativeColor, pillAlpha)
                    : hexToRgba(positiveColor, pillAlpha),
                },
              ]}
            >
              {result.firstNegativeDateKey ? (
                <>
                  <AlertTriangle size={14} color={negativeBadgeText} />
                  <Text
                    style={[styles.statusText, { color: negativeBadgeText }]}
                    numberOfLines={2}
                  >
                    {t('whatif.first_negative')}{' '}
                    {formatShortDate(result.firstNegativeDateKey, language)}
                  </Text>
                </>
              ) : (
                <>
                  <CheckCircle2 size={14} color={positiveBadgeText} />
                  <Text
                    style={[styles.statusText, { color: positiveBadgeText }]}
                    numberOfLines={2}
                  >
                    {t('whatif.no_negative')}
                  </Text>
                </>
              )}
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  wrapperDesktop: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  card: {
    borderRadius: 14,
    overflow: 'hidden',
  },
  headerRow: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
  },
  impactPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
  },
  impactPillText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  body: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 14,
    gap: 12,
  },
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 17,
    flex: 1,
    minWidth: 0,
  },
  resetBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    flexShrink: 0,
  },
  resetText: {
    fontSize: 12,
    fontWeight: '600',
  },
  presetsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 8,
  },
  presetText: {
    fontSize: 12,
    fontWeight: '600',
  },
  inputsGrid: {
    gap: 10,
  },
  inputsGridDesktop: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 12,
  },
  inputBlock: {
    gap: 7,
  },
  inputBlockDivider: {
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  purchaseBlock: {
    flex: 1.25,
    minWidth: 0,
  },
  purchaseInputRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  installmentsGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  installmentsLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  installmentPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  installmentPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
  },
  installmentPillText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  deltaRow: {
    flexDirection: 'row',
    gap: 10,
    flex: 1.4,
    minWidth: 0,
  },
  deltaBlock: {
    flex: 1,
    minWidth: 0,
  },
  inputLabel: {
    fontSize: 11.5,
    lineHeight: 15,
    fontWeight: '600',
  },
  signedInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minWidth: 0,
  },
  signBtn: {
    width: 34,
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  signBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
  textInput: {
    flex: 1,
    minWidth: 72,
    height: 40,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 9,
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  metricsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  metricCell: {
    flex: 1,
    minWidth: 0,
    borderRadius: 12,
    paddingHorizontal: 8,
    paddingVertical: 9,
    gap: 3,
  },
  metricLabel: {
    fontSize: 11,
    lineHeight: 14,
    fontWeight: '600',
  },
  metricValue: {
    fontSize: 13.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 12,
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
});
