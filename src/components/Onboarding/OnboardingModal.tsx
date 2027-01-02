import React, { useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { format, getDaysInMonth } from 'date-fns';
import { ptBR, enUS } from 'date-fns/locale';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  LogIn,
  Plus,
  Trash2,
  X,
} from 'lucide-react-native';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { BudgetCategory, CreditCard, Transaction } from '../../db/db';
import { commitOnboardingSetup } from '../../hooks/useOnboardingState';
import { useAppTheme } from '../../styles/theme';
import { getBalanceSemaphore } from '../../utils/balanceStatus';
import { formatAmountDigits } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import {
  buildOnboardingDraftPreview,
  finalizeDayDraftText,
  getOnboardingSemanticColors,
  parseCurrencyDigits,
  resolveNextOccurrenceDate,
  sanitizeDayDraftText,
  type BudgetDraftItem,
  type OnboardingDraftPreview,
  type OnboardingStep,
  type RecurringDraftItem,
} from '../../utils/onboardingSchedule';
import { appAlert } from '../ui/AppAlertHost';
import { ResponsiveModal } from '../ui/ResponsiveModal';

export interface OnboardingModalProps {
  visible: boolean;
  initialStep?: OnboardingStep;
  hasExistingTransactions?: boolean;
  existingTransactions: Transaction[];
  existingCategories: BudgetCategory[];
  creditCards: CreditCard[];
  defaultDivisor: number;
  onClose: () => void;
  onCompleted: () => void;
}

interface FixedPreset {
  key: string;
  labelKey:
    | 'onboarding.preset.salary'
    | 'onboarding.preset.extra_income'
    | 'onboarding.preset.rent'
    | 'onboarding.preset.condo'
    | 'onboarding.preset.utilities'
    | 'onboarding.preset.internet'
    | 'onboarding.preset.subscriptions';
  type: 'income' | 'expense';
  defaultDay: number;
}

const FIXED_PRESETS: FixedPreset[] = [
  { key: 'salary', labelKey: 'onboarding.preset.salary', type: 'income', defaultDay: 5 },
  { key: 'extra', labelKey: 'onboarding.preset.extra_income', type: 'income', defaultDay: 20 },
  { key: 'rent', labelKey: 'onboarding.preset.rent', type: 'expense', defaultDay: 10 },
  { key: 'condo', labelKey: 'onboarding.preset.condo', type: 'expense', defaultDay: 10 },
  { key: 'utilities', labelKey: 'onboarding.preset.utilities', type: 'expense', defaultDay: 15 },
  { key: 'internet', labelKey: 'onboarding.preset.internet', type: 'expense', defaultDay: 15 },
  {
    key: 'subscriptions',
    labelKey: 'onboarding.preset.subscriptions',
    type: 'expense',
    defaultDay: 20,
  },
];

const BUDGET_PRESETS = [
  { key: 'groceries', labelKey: 'onboarding.preset.groceries' },
  { key: 'dining', labelKey: 'onboarding.preset.dining' },
  { key: 'transport', labelKey: 'onboarding.preset.transport' },
  { key: 'pharmacy', labelKey: 'onboarding.preset.pharmacy' },
  { key: 'leisure', labelKey: 'onboarding.preset.leisure' },
] as const;

const DIVISOR_OPTIONS = [28, 30, 31] as const;

let draftCounter = 0;
function nextDraftId(): string {
  draftCounter += 1;
  return `ob-${draftCounter}`;
}

export function OnboardingModal({
  visible,
  initialStep = 1,
  hasExistingTransactions = false,
  existingTransactions,
  existingCategories,
  creditCards,
  defaultDivisor,
  onClose,
  onCompleted,
}: OnboardingModalProps) {
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { user } = useAuth();
  const router = useRouter();

  const hasExistingTx = hasExistingTransactions || existingTransactions.length > 0;
  const [prevHasExistingTx, setPrevHasExistingTx] = useState(hasExistingTx);
  const [step, setStep] = useState<OnboardingStep>(initialStep);
  const [openingMagnitude, setOpeningMagnitude] = useState(0);
  const [isNegativeBalance, setIsNegativeBalance] = useState(false);
  const [keepCurrentBalance, setKeepCurrentBalance] = useState(hasExistingTx);

  if (hasExistingTx !== prevHasExistingTx) {
    setPrevHasExistingTx(hasExistingTx);
    if (hasExistingTx) {
      if (openingMagnitude === 0) {
        setKeepCurrentBalance(true);
      }
    } else {
      setKeepCurrentBalance(false);
    }
  }

  const [recurringDrafts, setRecurringDrafts] = useState<RecurringDraftItem[]>([]);
  const [budgetDrafts, setBudgetDrafts] = useState<BudgetDraftItem[]>([]);
  const [divisor, setDivisor] = useState<number>(() =>
    DIVISOR_OPTIONS.includes(defaultDivisor as 28 | 30 | 31) ? defaultDivisor : 30
  );
  const [isSaving, setIsSaving] = useState(false);

  const today = useMemo(() => new Date(), []);
  const dateLocale = language === 'pt' ? ptBR : enUS;
  const positiveChip = useMemo(
    () => getOnboardingSemanticColors('positive', colorScheme, isDark),
    [colorScheme, isDark]
  );
  const negativeChip = useMemo(
    () => getOnboardingSemanticColors('negative', colorScheme, isDark),
    [colorScheme, isDark]
  );

  const signedOpeningBalance = isNegativeBalance ? -openingMagnitude : openingMagnitude;
  const includeOpeningBalance = !keepCurrentBalance && openingMagnitude > 0;

  const preview = useMemo<OnboardingDraftPreview>(() => {
    if (!visible && step !== 3) {
      return {
        dailyAllowance: 0,
        monthlyVariableTotal: 0,
        todayBalance: 0,
        endOfMonthBalance: 0,
      };
    }
    return buildOnboardingDraftPreview({
      existingTransactions,
      existingCategories,
      creditCards,
      openingBalance: signedOpeningBalance,
      includeOpeningBalance,
      recurringDrafts,
      budgetDrafts,
      dailyDivisor: divisor,
      today,
    });
  }, [
    visible,
    step,
    existingTransactions,
    existingCategories,
    creditCards,
    signedOpeningBalance,
    includeOpeningBalance,
    recurringDrafts,
    budgetDrafts,
    divisor,
    today,
  ]);

  const todaySemaphore = getBalanceSemaphore(preview.todayBalance, isDark, colorScheme);
  const eomSemaphore = getBalanceSemaphore(preview.endOfMonthBalance, isDark, colorScheme);
  const isEomNegative = preview.endOfMonthBalance < 0;

  const handleOpeningDigitsChange = (text: string) => {
    const val = parseCurrencyDigits(text);
    setOpeningMagnitude(val);
    if (val > 0 && keepCurrentBalance) {
      setKeepCurrentBalance(false);
    }
  };

  const addFixedRow = (type: 'income' | 'expense', description: string, dayOfMonth: number) => {
    setRecurringDrafts((prev) => [
      ...prev,
      {
        id: nextDraftId(),
        type,
        description,
        amount: 0,
        dayOfMonth,
        dayText: String(dayOfMonth),
      },
    ]);
  };

  const updateFixedRow = (id: string, patch: Partial<RecurringDraftItem>) => {
    setRecurringDrafts((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const removeFixedRow = (id: string) => {
    setRecurringDrafts((prev) => prev.filter((r) => r.id !== id));
  };

  const addBudgetRow = (name: string) => {
    setBudgetDrafts((prev) => [
      ...prev,
      {
        id: nextDraftId(),
        name,
        monthlyAmount: 0,
      },
    ]);
  };

  const updateBudgetRow = (id: string, patch: Partial<BudgetDraftItem>) => {
    setBudgetDrafts((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  };

  const removeBudgetRow = (id: string) => {
    setBudgetDrafts((prev) => prev.filter((b) => b.id !== id));
  };

  const handleSignInPress = () => {
    onClose();
    router.push('/auth/login');
  };

  const handleFinish = async () => {
    if (isSaving) return;
    setIsSaving(true);
    try {
      await commitOnboardingSetup({
        openingBalance: signedOpeningBalance,
        includeOpeningBalance,
        openingDescription: t('onboarding.opening_balance_desc'),
        recurringDrafts,
        budgetDrafts,
        dailyDivisor: divisor,
        userId: user?.id ?? null,
        today,
      });
      onCompleted();
    } catch (err) {
      console.error('Onboarding save failed:', err);
      appAlert(t('common.error'), String(err));
    } finally {
      setIsSaving(false);
    }
  };

  const stepIndicator = interpolate(t('onboarding.step_of'), {
    current: step,
    total: 3,
  });

  return (
    <ResponsiveModal visible={visible} onClose={onClose} maxWidth={540}>
      <View style={styles.wrapper}>
        <View style={[styles.header, { borderBottomColor: colors.border }]}>
          <View style={styles.progressCol}>
            <Text style={[styles.stepLabel, { color: colors.brandText }]}>{stepIndicator}</Text>
            <View style={styles.dotsRow}>
              {([1, 2, 3] as const).map((idx) => (
                <Pressable
                  key={idx}
                  onPress={() => setStep(idx)}
                  hitSlop={{ top: 19, bottom: 19, left: 5, right: 5 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: idx === step }}
                  accessibilityLabel={interpolate(t('onboarding.a11y_step_dot'), {
                    current: idx,
                    total: 3,
                  })}
                  style={[
                    styles.dot,
                    {
                      backgroundColor: idx <= step ? colors.brandText : colors.border,
                      width: idx === step ? 24 : 10,
                    },
                  ]}
                />
              ))}
            </View>
          </View>

          <View style={styles.headerRight}>
            <Pressable
              onPress={onClose}
              style={styles.skipBtn}
              hitSlop={10}
              accessibilityRole="button"
            >
              <Text style={[styles.skipText, { color: colors.textSecondary }]}>
                {t('onboarding.skip')}
              </Text>
            </Pressable>
            <Pressable
              onPress={onClose}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              style={styles.closeIconBtn}
            >
              <X size={20} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>

        <View
          style={{
            paddingHorizontal: 20,
            paddingTop: 10,
            paddingBottom: 4,
            alignItems: 'flex-start',
          }}
        >
          <Pressable
            onPress={() => {
              onClose();
              if (Platform.OS === 'web') {
                router.push('/ai-chat');
              } else {
                setTimeout(() => router.push('/ai-chat'), 220);
              }
            }}
            accessibilityRole="button"
            accessibilityLabel={t('onboarding.ask_prumo')}
            style={({ pressed }) => ({
              minHeight: 44,
              paddingHorizontal: 12,
              borderRadius: 10,
              backgroundColor: colors.brandSoft,
              justifyContent: 'center',
              opacity: pressed ? 0.75 : 1,
            })}
          >
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.brandText }}>
              {t('onboarding.ask_prumo')}
            </Text>
          </Pressable>
        </View>

        <ScrollView
          style={styles.body}
          contentContainerStyle={styles.bodyContent}
          keyboardShouldPersistTaps="handled"
        >
          {step === 1 && (
            <View style={styles.stepSection}>
              <Text style={[styles.title, { color: colors.textPrimary }]}>
                {t('onboarding.step1_title')}
              </Text>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                {t('onboarding.step1_sub')}
              </Text>

              {hasExistingTx && (
                <Pressable
                  onPress={() => setKeepCurrentBalance((prev) => !prev)}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: keepCurrentBalance }}
                  accessibilityLabel={t('onboarding.keep_current_balance')}
                  style={[
                    styles.keepExistingRow,
                    {
                      backgroundColor: keepCurrentBalance ? colors.brandSoft : colors.bg,
                      borderColor: keepCurrentBalance ? colors.brandText : colors.border,
                    },
                  ]}
                >
                  <View
                    style={[
                      styles.checkbox,
                      {
                        backgroundColor: keepCurrentBalance ? colors.brand : 'transparent',
                        borderColor: keepCurrentBalance ? colors.brand : colors.border,
                      },
                    ]}
                  >
                    {keepCurrentBalance && <Check size={13} color={colors.brandOn} />}
                  </View>
                  <Text style={[styles.keepExistingText, { color: colors.textPrimary }]}>
                    {t('onboarding.keep_current_balance')}
                  </Text>
                </Pressable>
              )}

              <View
                style={[
                  styles.amountCard,
                  {
                    backgroundColor: colors.surface,
                    opacity: keepCurrentBalance ? 0.55 : 1,
                  },
                ]}
              >
                <View style={styles.signToggleRow}>
                  <Pressable
                    onPress={() => {
                      setIsNegativeBalance(false);
                      setKeepCurrentBalance(false);
                    }}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityState={{ selected: !isNegativeBalance }}
                    style={[
                      styles.signPill,
                      {
                        backgroundColor: !isNegativeBalance ? positiveChip.bg : colors.bg,
                        borderColor: !isNegativeBalance ? positiveChip.border : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.signPillText,
                        { color: !isNegativeBalance ? positiveChip.text : colors.textSecondary },
                      ]}
                    >
                      + {t('onboarding.positive')}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      setIsNegativeBalance(true);
                      setKeepCurrentBalance(false);
                    }}
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityState={{ selected: isNegativeBalance }}
                    style={[
                      styles.signPill,
                      {
                        backgroundColor: isNegativeBalance ? negativeChip.bg : colors.bg,
                        borderColor: isNegativeBalance ? negativeChip.border : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.signPillText,
                        { color: isNegativeBalance ? negativeChip.text : colors.textSecondary },
                      ]}
                    >
                      − {t('onboarding.negative')}
                    </Text>
                  </Pressable>
                </View>

                <View style={[styles.bigAmountRow, { borderTopColor: colors.border }]}>
                  <Text
                    style={[
                      styles.currencyPrefix,
                      { color: isNegativeBalance ? negativeChip.text : colors.textSecondary },
                    ]}
                  >
                    {isNegativeBalance ? '−R$' : 'R$'}
                  </Text>
                  <TextInput
                    keyboardType="numeric"
                    accessibilityLabel={t('onboarding.a11y_opening_balance_input')}
                    value={formatAmountDigits(openingMagnitude, language)}
                    onChangeText={handleOpeningDigitsChange}
                    style={[
                      styles.bigAmountInput,
                      {
                        color:
                          openingMagnitude === 0
                            ? colors.textMuted
                            : isNegativeBalance
                              ? negativeChip.text
                              : colors.textPrimary,
                      },
                    ]}
                  />
                </View>
              </View>

              {!user && (
                <Pressable
                  onPress={handleSignInPress}
                  hitSlop={4}
                  accessibilityRole="button"
                  style={styles.signInBtn}
                >
                  <LogIn size={16} color={colors.brandText} />
                  <Text style={[styles.signInText, { color: colors.brandText }]}>
                    {t('onboarding.sign_in_prompt')}
                  </Text>
                </Pressable>
              )}
            </View>
          )}

          {step === 2 && (
            <View style={styles.stepSection}>
              <Text style={[styles.title, { color: colors.textPrimary }]}>
                {t('onboarding.step2_title')}
              </Text>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                {t('onboarding.step2_sub')}
              </Text>

              <View style={styles.chipsWrap}>
                {FIXED_PRESETS.map((preset) => {
                  const label = t(preset.labelKey);
                  const isIncome = preset.type === 'income';
                  const chipColors = isIncome ? positiveChip : negativeChip;
                  return (
                    <Pressable
                      key={preset.key}
                      onPress={() => addFixedRow(preset.type, label, preset.defaultDay)}
                      style={({ pressed }) => [
                        styles.presetChip,
                        {
                          backgroundColor: colors.bg,
                          borderColor: colors.border,
                          opacity: pressed ? 0.75 : 1,
                        },
                      ]}
                    >
                      <Plus size={13} color={chipColors.text} />
                      <Text style={[styles.presetChipText, { color: colors.textPrimary }]}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => addFixedRow('income', '', 5)}
                  style={[
                    styles.presetChip,
                    { backgroundColor: positiveChip.bg, borderColor: positiveChip.border },
                  ]}
                >
                  <Plus size={13} color={positiveChip.text} />
                  <Text style={[styles.presetChipText, { color: positiveChip.text }]}>
                    {t('onboarding.custom_income')}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => addFixedRow('expense', '', 10)}
                  style={[
                    styles.presetChip,
                    { backgroundColor: negativeChip.bg, borderColor: negativeChip.border },
                  ]}
                >
                  <Plus size={13} color={negativeChip.text} />
                  <Text style={[styles.presetChipText, { color: negativeChip.text }]}>
                    {t('onboarding.custom_expense')}
                  </Text>
                </Pressable>
              </View>

              <View style={styles.rowsList}>
                {recurringDrafts.map((row) => {
                  const isIncome = row.type === 'income';
                  const badgeColors = isIncome ? positiveChip : negativeChip;
                  const nextDate = resolveNextOccurrenceDate(row.dayOfMonth, today, {
                    hasOpeningBalanceAnchor: includeOpeningBalance,
                    forceToday: row.forceToday,
                  });
                  const clampedThisMonth = Math.min(
                    Math.max(1, row.dayOfMonth),
                    getDaysInMonth(today)
                  );
                  const isSameDayAsToday =
                    includeOpeningBalance && clampedThisMonth === today.getDate();

                  return (
                    <View
                      key={row.id}
                      style={[
                        styles.draftCard,
                        { backgroundColor: colors.surface },
                      ]}
                    >
                      <View style={styles.draftTopRow}>
                        <Pressable
                          onPress={() =>
                            updateFixedRow(row.id, {
                              type: isIncome ? 'expense' : 'income',
                            })
                          }
                          style={[
                            styles.typeBadge,
                            {
                              backgroundColor: badgeColors.bg,
                              borderColor: badgeColors.border,
                            },
                          ]}
                        >
                          <Text style={[styles.typeBadgeText, { color: badgeColors.text }]}>
                            {isIncome ? t('type.income') : t('type.expense')}
                          </Text>
                        </Pressable>

                        <TextInput
                          value={row.description}
                          onChangeText={(txt) => updateFixedRow(row.id, { description: txt })}
                          placeholder={t('form.description')}
                          accessibilityLabel={t('form.description')}
                          placeholderTextColor={colors.textMuted}
                          style={[
                            styles.draftDescInput,
                            { color: colors.textPrimary, borderBottomColor: colors.border },
                          ]}
                        />

                        <Pressable
                          onPress={() => removeFixedRow(row.id)}
                          hitSlop={10}
                          accessibilityRole="button"
                          accessibilityLabel={
                            row.description.trim()
                              ? interpolate(t('onboarding.a11y_remove_item'), {
                                  name: row.description.trim(),
                                })
                              : t('onboarding.a11y_remove_fixed')
                          }
                          style={styles.removeBtn}
                        >
                          <Trash2 size={16} color={colors.textSecondary} />
                        </Pressable>
                      </View>

                      <View style={styles.draftBottomRow}>
                        <View style={[styles.inlineField, { backgroundColor: colors.bg }]}>
                          <Text style={[styles.inlinePrefix, { color: colors.textSecondary }]}>
                            R$
                          </Text>
                          <TextInput
                            keyboardType="numeric"
                            accessibilityLabel={
                              row.description.trim()
                                ? `${language === 'pt' ? 'Valor' : 'Amount'}: ${row.description.trim()}`
                                : language === 'pt'
                                  ? 'Valor do item fixo'
                                  : 'Fixed item amount'
                            }
                            value={formatAmountDigits(row.amount, language)}
                            onChangeText={(txt) =>
                              updateFixedRow(row.id, { amount: parseCurrencyDigits(txt) })
                            }
                            style={[styles.inlineAmountInput, { color: colors.textPrimary }]}
                          />
                        </View>

                        <View style={[styles.dayField, { backgroundColor: colors.bg }]}>
                          <Text style={[styles.inlinePrefix, { color: colors.textSecondary }]}>
                            {t('onboarding.day_label')}
                          </Text>
                          <TextInput
                            keyboardType="numeric"
                            maxLength={2}
                            accessibilityLabel={
                              row.description.trim()
                                ? `${t('onboarding.day_label')}: ${row.description.trim()}`
                                : t('onboarding.day_label')
                            }
                            value={row.dayText ?? String(row.dayOfMonth)}
                            onChangeText={(txt) =>
                              updateFixedRow(
                                row.id,
                                sanitizeDayDraftText(txt, row.dayOfMonth)
                              )
                            }
                            onBlur={() =>
                              updateFixedRow(
                                row.id,
                                finalizeDayDraftText(
                                  row.dayText ?? String(row.dayOfMonth),
                                  row.dayOfMonth
                                )
                              )
                            }
                            style={[styles.dayInput, { color: colors.textPrimary }]}
                          />
                        </View>

                        <Text style={[styles.nextDateBadge, { color: colors.textSecondary }]}>
                          {t('onboarding.next_date_prefix')}{' '}
                          {format(nextDate, 'dd/MMM', { locale: dateLocale })}
                        </Text>
                      </View>

                      {isSameDayAsToday && (
                        <Pressable
                          onPress={() =>
                            updateFixedRow(row.id, { forceToday: !row.forceToday })
                          }
                          hitSlop={6}
                          accessibilityRole="button"
                          accessibilityState={{ selected: Boolean(row.forceToday) }}
                          style={[
                            styles.sameDayChip,
                            {
                              backgroundColor: row.forceToday ? colors.brandSoft : colors.bg,
                              borderColor: row.forceToday ? colors.brandText : colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.sameDayText,
                              { color: row.forceToday ? colors.brandText : colors.textSecondary },
                            ]}
                          >
                            {t('onboarding.hits_today_toggle')}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  );
                })}
              </View>
            </View>
          )}

          {step === 3 && (
            <View style={styles.stepSection}>
              <Text style={[styles.title, { color: colors.textPrimary }]}>
                {t('onboarding.step3_title')}
              </Text>
              <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
                {t('onboarding.step3_sub')}
              </Text>

              <View style={styles.chipsWrap}>
                {BUDGET_PRESETS.map((preset) => {
                  const label = t(preset.labelKey);
                  return (
                    <Pressable
                      key={preset.key}
                      onPress={() => addBudgetRow(label)}
                      style={({ pressed }) => [
                        styles.presetChip,
                        {
                          backgroundColor: colors.bg,
                          borderColor: colors.border,
                          opacity: pressed ? 0.75 : 1,
                        },
                      ]}
                    >
                      <Plus size={13} color={colors.brandText} />
                      <Text style={[styles.presetChipText, { color: colors.textPrimary }]}>
                        {label}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => addBudgetRow('')}
                  style={[
                    styles.presetChip,
                    { backgroundColor: colors.brandSoft, borderColor: colors.brandText },
                  ]}
                >
                  <Plus size={13} color={colors.brandText} />
                  <Text style={[styles.presetChipText, { color: colors.brandText }]}>
                    {t('onboarding.add_custom_category')}
                  </Text>
                </Pressable>
              </View>

              <View style={styles.rowsList}>
                {budgetDrafts.map((cat) => (
                  <View
                    key={cat.id}
                    style={[
                      styles.draftCard,
                      { backgroundColor: colors.surface },
                    ]}
                  >
                    <View style={styles.draftTopRow}>
                      <TextInput
                        value={cat.name}
                        onChangeText={(txt) => updateBudgetRow(cat.id, { name: txt })}
                        placeholder={t('form.description')}
                        accessibilityLabel={t('form.description')}
                        placeholderTextColor={colors.textMuted}
                        style={[
                          styles.draftDescInput,
                          { color: colors.textPrimary, borderBottomColor: colors.border },
                        ]}
                      />
                      <View style={[styles.inlineField, { backgroundColor: colors.bg }]}>
                        <Text style={[styles.inlinePrefix, { color: colors.textSecondary }]}>
                          R$
                        </Text>
                        <TextInput
                          keyboardType="numeric"
                          accessibilityLabel={
                            cat.name.trim()
                              ? `${language === 'pt' ? 'Valor mensal' : 'Monthly amount'}: ${cat.name.trim()}`
                              : language === 'pt'
                                ? 'Valor mensal da categoria'
                                : 'Category monthly amount'
                          }
                          value={formatAmountDigits(cat.monthlyAmount, language)}
                          onChangeText={(txt) =>
                            updateBudgetRow(cat.id, {
                              monthlyAmount: parseCurrencyDigits(txt),
                            })
                          }
                          style={[styles.inlineAmountInput, { color: colors.textPrimary }]}
                        />
                      </View>
                      <Pressable
                        onPress={() => removeBudgetRow(cat.id)}
                        hitSlop={10}
                        accessibilityRole="button"
                        accessibilityLabel={
                          cat.name.trim()
                            ? interpolate(t('onboarding.a11y_remove_item'), {
                                name: cat.name.trim(),
                              })
                            : t('onboarding.a11y_remove_category')
                        }
                        style={styles.removeBtn}
                      >
                        <Trash2 size={16} color={colors.textSecondary} />
                      </Pressable>
                    </View>
                  </View>
                ))}
              </View>

              <View style={styles.divisorRow}>
                <Text style={[styles.divisorLabel, { color: colors.textSecondary }]}>
                  {t('daily_calc.divided_by')}
                </Text>
                <View style={styles.divisorPills}>
                  {DIVISOR_OPTIONS.map((opt) => {
                    const active = divisor === opt;
                    return (
                      <Pressable
                        key={opt}
                        onPress={() => setDivisor(opt)}
                        style={[
                          styles.divisorPill,
                          {
                            backgroundColor: active ? colors.brand : colors.bg,
                            borderColor: active ? colors.brand : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.divisorPillText,
                            { color: active ? colors.brandOn : colors.textPrimary },
                          ]}
                        >
                          {opt} {t('daily_calc.days')}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View
                style={[
                  styles.previewCard,
                  { backgroundColor: colors.surface },
                ]}
              >
                <View style={[styles.previewHeaderRow, { borderBottomColor: colors.border }]}>
                  <Text style={[styles.previewTitle, { color: colors.textPrimary }]}>
                    {t('onboarding.preview_title')}
                  </Text>
                  <View
                    style={[
                      styles.statusBadge,
                      { backgroundColor: eomSemaphore.bg },
                    ]}
                  >
                    <Text style={[styles.statusBadgeText, { color: eomSemaphore.text }]}>
                      {isEomNegative ? t('onboarding.status_red') : t('onboarding.status_green')}
                    </Text>
                  </View>
                </View>

                <View style={styles.previewGrid}>
                  <View style={styles.previewMetric}>
                    <Text style={[styles.previewMetricLabel, { color: colors.textSecondary }]}>
                      {t('onboarding.preview_daily')}
                    </Text>
                    <Text style={[styles.previewMetricValue, { color: colors.textPrimary }]}>
                      {formatMoney(preview.dailyAllowance, language)}{' '}
                      <Text style={{ fontSize: 12, fontWeight: '500', color: colors.textSecondary }}>
                        {t('onboarding.per_day_suffix')}
                      </Text>
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.previewBalanceBox,
                      {
                        backgroundColor: todaySemaphore.bg,
                        borderLeftColor: todaySemaphore.accent,
                      },
                    ]}
                  >
                    <Text style={[styles.previewBalanceLabel, { color: todaySemaphore.text }]}>
                      {t('onboarding.preview_today')}
                    </Text>
                    <Text style={[styles.previewBalanceValue, { color: todaySemaphore.text }]}>
                      {formatMoney(preview.todayBalance, language)}
                    </Text>
                  </View>

                  <View
                    style={[
                      styles.previewBalanceBox,
                      {
                        backgroundColor: eomSemaphore.bg,
                        borderLeftColor: eomSemaphore.accent,
                      },
                    ]}
                  >
                    <Text style={[styles.previewBalanceLabel, { color: eomSemaphore.text }]}>
                      {t('onboarding.preview_eom')}
                    </Text>
                    <Text style={[styles.previewBalanceValue, { color: eomSemaphore.text }]}>
                      {formatMoney(preview.endOfMonthBalance, language)}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          )}
        </ScrollView>

        <View style={[styles.footer, { borderTopColor: colors.border }]}>
          {step > 1 ? (
            <Pressable
              onPress={() => setStep((prev) => (prev === 3 ? 2 : 1))}
              style={[styles.secondaryBtn, { borderColor: colors.border }]}
            >
              <ArrowLeft size={16} color={colors.textPrimary} />
              <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                {t('onboarding.back')}
              </Text>
            </Pressable>
          ) : (
            <View />
          )}

          {step < 3 ? (
            <Pressable
              onPress={() => setStep((prev) => (prev === 1 ? 2 : 3))}
              style={({ pressed }) => [
                styles.primaryBtn,
                { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {t('onboarding.next')}
              </Text>
              <ArrowRight size={16} color={colors.brandOn} />
            </Pressable>
          ) : (
            <Pressable
              onPress={handleFinish}
              disabled={isSaving}
              style={({ pressed }) => [
                styles.primaryBtn,
                { backgroundColor: colors.brand, opacity: pressed || isSaving ? 0.75 : 1 },
              ]}
            >
              <Check size={16} color={colors.brandOn} />
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {t('onboarding.finish')}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    </ResponsiveModal>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    flexShrink: 1,
    maxHeight: '100%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  progressCol: {
    gap: 6,
  },
  stepLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dot: {
    height: 6,
    borderRadius: 3,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  skipBtn: {
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  skipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  closeIconBtn: {
    padding: 4,
  },
  body: {
    flexShrink: 1,
  },
  bodyContent: {
    paddingHorizontal: 20,
    paddingVertical: 18,
  },
  stepSection: {
    gap: 14,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
  },
  keepExistingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keepExistingText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  amountCard: {
    borderRadius: 12,
    padding: 16,
    gap: 14,
  },
  signToggleRow: {
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  signPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  signPillText: {
    fontSize: 13,
    fontWeight: '700',
  },
  bigAmountRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 8,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  currencyPrefix: {
    fontSize: 22,
    fontWeight: '700',
  },
  bigAmountInput: {
    flex: 1,
    fontSize: 34,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    paddingVertical: 4,
  },
  signInBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 10,
  },
  signInText: {
    fontSize: 14,
    fontWeight: '700',
  },
  chipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
  },
  presetChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  rowsList: {
    gap: 10,
  },
  draftCard: {
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  draftTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  typeBadge: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  typeBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  draftDescInput: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  removeBtn: {
    padding: 4,
  },
  draftBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  inlineField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 5,
    minWidth: 115,
  },
  inlinePrefix: {
    fontSize: 12,
    fontWeight: '600',
  },
  inlineAmountInput: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    minWidth: 70,
    paddingVertical: 0,
  },
  dayField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 9,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  dayInput: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    minWidth: 26,
    textAlign: 'center',
    paddingVertical: 0,
  },
  nextDateBadge: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    marginLeft: 'auto',
  },
  sameDayChip: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  sameDayText: {
    fontSize: 12,
    fontWeight: '700',
  },
  divisorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  divisorLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  divisorPills: {
    flexDirection: 'row',
    gap: 6,
  },
  divisorPill: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  divisorPillText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  previewCard: {
    borderRadius: 12,
    padding: 14,
    gap: 12,
  },
  previewHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  previewTitle: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: '700',
  },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  previewGrid: {
    gap: 8,
  },
  previewMetric: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingVertical: 2,
  },
  previewMetricLabel: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  previewMetricValue: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  previewBalanceBox: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderLeftWidth: 3,
  },
  previewBalanceLabel: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: '700',
  },
  previewBalanceValue: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 12,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
});
