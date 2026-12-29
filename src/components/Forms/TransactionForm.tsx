import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  LayoutAnimation,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import {
  Bookmark,
  ChevronDown,
  Copy,
  X,
  Pencil,
  RotateCw,
  Square,
  Plus,
  Minus,
  Calendar,
  Check,
  CreditCard as CardIcon,
  Layers,
  Users,
} from 'lucide-react-native';
import * as Crypto from 'expo-crypto';
import { setConfigValue, useConfigValue, type Transaction, type Tag } from '../../db/db';
import { format } from 'date-fns';
import { useAppTheme, type AppColors } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { AppIcon, AppIconName } from '../AppIcon';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';
import { appAlert } from '../ui/AppAlertHost';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { showToast } from '../ui/ToastHost';
import { CalendarPicker } from './CalendarPicker';
import { QuickTemplatesStrip } from './QuickTemplatesStrip';
import { getContrastOnHex } from '../../utils/color';
import { formatAmountDigits } from '../../utils/format';
import { toDateKey, toLocalNoonDate } from '../../utils/dateKey';
import { interpolate } from '../../utils/interpolate';
import { computeRecentPresets } from '../../utils/recentPresets';
import {
  MAX_QUICK_TEMPLATES,
  QUICK_TEMPLATES_CONFIG_KEY,
  addOrUpdateQuickTemplate,
  isValidQuickTemplateAmount,
  parseQuickTemplatesConfig,
  serializeQuickTemplatesConfig,
  type QuickTemplate,
} from '../../utils/quickTemplates';
import {
  calculateInstallmentPreview,
  formatInstallmentDescription,
  stripInstallmentSuffix,
  type InstallmentEditScope,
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
} from '../../utils/billSplit';
import type { InstallmentSubmission } from '../../hooks/useTransaction';
import {
  parseAmountDigits,
  useTransactionFormState,
  type RecurringFrequency,
  type TransactionType,
} from './useTransactionFormState';

interface Props {
  initialData?: Partial<Transaction>;
  tags: Tag[];
  onSubmit: (
    data: Partial<Transaction>,
    installments?: InstallmentSubmission,
    editScope?: InstallmentEditScope
  ) => void;
  onDelete?: () => void;
  onDuplicate?: () => void;
  onQuickLogged?: () => void;
  parentBusyRef?: React.MutableRefObject<boolean>;
}

const TYPE_OPTIONS: {
  type: TransactionType;
  labelKey: string;
  shortPt: string;
  shortEn: string;
  iconName: AppIconName;
}[] = [
  { type: 'income', labelKey: 'type.income', shortPt: 'Entrada', shortEn: 'Income', iconName: 'entradas' },
  { type: 'expense', labelKey: 'type.expense', shortPt: 'Saída', shortEn: 'Expense', iconName: 'saidas' },
  { type: 'daily', labelKey: 'type.daily', shortPt: 'Diário', shortEn: 'Daily', iconName: 'diario' },
  { type: 'savings', labelKey: 'type.savings', shortPt: 'Economia', shortEn: 'Savings', iconName: 'economia' },
  { type: 'credit', labelKey: 'type.credit', shortPt: 'Cartão', shortEn: 'Card', iconName: 'cartao' },
];

const TYPE_ICON_MAP: Record<TransactionType, AppIconName> = {
  income: 'entradas',
  expense: 'saidas',
  daily: 'diario',
  savings: 'economia',
  credit: 'cartao',
};

function getTypeColor(type: TransactionType, colors: AppColors, isDark: boolean): string {
  switch (type) {
    case 'income':
      return isDark ? colors.greenDark : colors.green;
    case 'expense':
      return isDark ? colors.redDark : colors.red;
    case 'daily':
      return isDark ? colors.pinkDark : colors.pink;
    case 'savings':
      return isDark ? colors.lightGreenDark : colors.lightGreen;
    case 'credit':
      return isDark ? colors.purpleDark : colors.purple;
  }
}

function getSplitErrorMessage(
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

const ModalHeader = ({ title, onClose }: { title: string; onClose: () => void }) => {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  return (
    <View style={styles.modalHeader}>
      <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>{title}</Text>
      <Pressable
        onPress={onClose}
        style={styles.modalCloseBtn}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={t('common.close')}
      >
        <X size={24} color={colors.textPrimary} />
      </Pressable>
    </View>
  );
};

export const TransactionForm: React.FC<Props> = ({
  initialData,
  tags,
  onSubmit,
  onDelete,
  onDuplicate,
  onQuickLogged,
  parentBusyRef,
}) => {
  const { colors, isDark } = useAppTheme();
  const splitErrorColor = isDark ? colors.redDark : colors.red;
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const isPt = language === 'pt';

  const { transactions, tagKeywords, creditCards: cards } = useFinanceData();

  const {
    amount,
    setAmount,
    isAmountValid,
    handleAmountChange,
    type,
    setType,
    description,
    setDescription,
    pickerDate,
    setPickerDate,
    tagId,
    setTagId,
    selectedTag,
    autoMatchedTag,
    cardId,
    setCardId,
    selectedCard,
    isRecurring,
    setIsRecurring,
    recurringFrequency,
    setRecurringFrequency,
    recurringIndefinite,
    setRecurringIndefinite,
    recurringCount,
    setRecurringCount,
    canUseInstallments,
    isInstallment,
    setIsInstallment,
    installmentCount,
    setInstallmentCount,
    installmentMode,
    setInstallmentMode,
    installmentPreview,
    applyPreset,
    submitForm,
  } = useTransactionFormState({
    initialData,
    installmentEligibility: 'expense_or_credit',
    trimDescription: false,
    tags,
    tagKeywords,
    cards,
    t,
  });

  const [activeModal, setActiveModal] = useState<
    'card' | 'date' | 'repeat' | 'tags' | 'until' | null
  >(null);

  const [splitEnabled, setSplitEnabled] = useState(false);
  const [splitMode, setSplitMode] = useState<BillSplitMode>('equal');
  const [splitPeople, setSplitPeople] = useState(2);
  const [userAbsorbsRemainder, setUserAbsorbsRemainder] = useState(true);
  const [splitCustomAmount, setSplitCustomAmount] = useState(0);
  const [splitPercentText, setSplitPercentText] = useState('50');

  const canUseBillSplit = type === 'expense' || type === 'daily' || type === 'credit';
  const isSplitActive = canUseBillSplit && splitEnabled;

  const splitResult = useMemo(
    () =>
      calculateBillSplit({
        total: amount,
        mode: splitMode,
        peopleCount: splitPeople,
        userAbsorbsRemainder,
        customAmount: splitCustomAmount,
        customPercent: splitPercentText,
      }),
    [amount, splitMode, splitPeople, userAbsorbsRemainder, splitCustomAmount, splitPercentText]
  );

  const splitInstallmentPreview = useMemo(() => {
    if (
      !isSplitActive ||
      !splitResult.valid ||
      splitResult.userShare <= 0 ||
      !(canUseInstallments && isInstallment)
    ) {
      return null;
    }
    return calculateInstallmentPreview(splitResult.userShare, installmentCount, installmentMode);
  }, [
    isSplitActive,
    splitResult.valid,
    splitResult.userShare,
    canUseInstallments,
    isInstallment,
    installmentMode,
    installmentCount,
  ]);

  const parsedSplitPercent = useMemo(
    () => parseSplitPercent(splitPercentText),
    [splitPercentText]
  );

  const splitPillLabel = useMemo(() => {
    if (!isSplitActive) return t('bill_split.off');
    if (splitMode === 'equal') return `1/${splitResult.peopleCount}`;
    if (splitMode === 'custom_percent') {
      return parsedSplitPercent !== null && parsedSplitPercent > 0 && parsedSplitPercent <= 100
        ? formatSplitPercent(parsedSplitPercent, language)
        : '%';
    }
    return t('bill_split.custom_badge');
  }, [isSplitActive, splitMode, splitResult.peopleCount, parsedSplitPercent, language, t]);

  const isSplitReady = !isSplitActive || (splitResult.valid && splitResult.userShare > 0);
  const canSubmit = isAmountValid && isSplitReady;

  const validTagIds = useMemo(() => new Set(tags.map((tg) => tg.id)), [tags]);
  const validCardIds = useMemo(() => new Set(cards.map((c) => c.id)), [cards]);

  const rawTemplatesConfig = useConfigValue(QUICK_TEMPLATES_CONFIG_KEY, '');
  const pinnedTemplates = useMemo(
    () => parseQuickTemplatesConfig(rawTemplatesConfig),
    [rawTemplatesConfig],
  );
  const pinnedTemplatesRef = useRef<QuickTemplate[]>(pinnedTemplates);
  const pinBusyRef = useRef(false);
  useEffect(() => {
    pinnedTemplatesRef.current = pinnedTemplates;
  }, [pinnedTemplates]);

  const isDraftPinnable =
    !initialData?.id && isValidQuickTemplateAmount(amount) && description.trim().length > 0;

  const handlePrefillTemplate = useCallback(
    (tpl: QuickTemplate) => {
      applyPreset({
        key: tpl.id,
        description: tpl.description,
        amount: tpl.amount,
        type: tpl.type,
        tagId: tpl.tagId && validTagIds.has(tpl.tagId) ? tpl.tagId : '',
        cardId: tpl.type === 'credit' && tpl.cardId && validCardIds.has(tpl.cardId) ? tpl.cardId : null,
        count: 1,
        lastDate: toDateKey(pickerDate),
      });
    },
    [applyPreset, validTagIds, validCardIds, pickerDate],
  );

  const handlePinTemplate = useCallback(async () => {
    if (pinBusyRef.current || initialData?.id || !description.trim()) return;
    if (!isValidQuickTemplateAmount(amount)) {
      appAlert(t('common.error'), t('tx.save_error'));
      return;
    }
    const resolvedTagId =
      tagId && validTagIds.has(tagId)
        ? tagId
        : autoMatchedTag?.id && validTagIds.has(autoMatchedTag.id)
          ? autoMatchedTag.id
          : null;
    const resolvedCardId =
      type === 'credit' && cardId && validCardIds.has(cardId) ? cardId : null;

    const prevTemplates = pinnedTemplatesRef.current;
    const result = addOrUpdateQuickTemplate(prevTemplates, {
      id: Crypto.randomUUID(),
      description: description.trim().slice(0, 80),
      amount: Math.round(amount * 100) / 100,
      type,
      tagId: resolvedTagId,
      cardId: resolvedCardId,
      createdAt: new Date().toISOString(),
    });

    if (result.status === 'invalid') {
      appAlert(t('common.error'), t('tx.save_error'));
      return;
    }
    if (result.status === 'duplicate') {
      showToast({ message: t('quick_tpl.toast_duplicate') });
      return;
    }
    if (result.status === 'limit_reached') {
      showToast({
        message: interpolate(t('quick_tpl.toast_limit'), { max: MAX_QUICK_TEMPLATES }),
      });
      return;
    }

    pinBusyRef.current = true;
    pinnedTemplatesRef.current = result.list;
    try {
      await setConfigValue(
        QUICK_TEMPLATES_CONFIG_KEY,
        serializeQuickTemplatesConfig(result.list),
      );
      showToast({ message: t('quick_tpl.toast_pinned') });
    } catch (err) {
      pinnedTemplatesRef.current = prevTemplates;
      appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
    } finally {
      pinBusyRef.current = false;
    }
  }, [
    initialData?.id,
    amount,
    description,
    tagId,
    validTagIds,
    autoMatchedTag,
    type,
    cardId,
    validCardIds,
    t,
  ]);

  const recentPresets = useMemo(
    () =>
      initialData?.id
        ? []
        : computeRecentPresets({
            transactions,
            validTagIds,
            validCardIds,
            limit: 5,
          }),
    [initialData?.id, transactions, validTagIds, validCardIds],
  );

  const handleSubmit = useCallback(() => {
    if (isSplitActive) {
      if (!Number.isFinite(amount) || amount <= 0) {
        appAlert(t('common.error'), t('tx.amount_required'));
        return;
      }
      if (!splitResult.valid || splitResult.userShare <= 0) {
        const msg = !splitResult.valid
          ? getSplitErrorMessage(splitResult.errorCode, t)
          : t('bill_split.err_zero_share');
        appAlert(t('common.error'), msg);
        return;
      }
    }

    submitForm((payload, installments, editScope) => {
      let finalPayload = payload;
      if (isSplitActive) {
        const note = formatSplitNote({
          mode: splitMode,
          totalAmount: splitResult.totalAmount,
          language,
          peopleCount: splitResult.peopleCount,
          percent: parsedSplitPercent ?? 0,
        });
        const baseDesc = payload.description ?? description;
        const nextDesc =
          initialData?.installmentGroupId &&
          initialData.installmentIndex &&
          initialData.installmentTotal
            ? formatInstallmentDescription(
                applySplitNote(stripInstallmentSuffix(baseDesc), note),
                initialData.installmentIndex,
                initialData.installmentTotal
              )
            : applySplitNote(baseDesc, note);
        finalPayload = {
          ...payload,
          amount: splitResult.userShare,
          description: nextDesc,
        };
      }

      if (editScope) {
        onSubmit(finalPayload, installments, editScope);
      } else {
        onSubmit(finalPayload, installments);
      }
    });
  }, [
    isSplitActive,
    amount,
    splitResult,
    splitMode,
    language,
    parsedSplitPercent,
    description,
    initialData,
    submitForm,
    onSubmit,
    t,
  ]);

  const selectedType = useMemo(
    () => TYPE_OPTIONS.find((opt) => opt.type === type) || TYPE_OPTIONS[1],
    [type]
  );

  const repeatLabel = useMemo(() => {
    if (!isRecurring) return t('form.no_repeat');
    switch (recurringFrequency) {
      case 'weekly':
        return t('form.repeat_every_week');
      case 'daily':
        return t('form.repeat_every_day');
      case 'yearly':
        return t('form.repeat_every_year');
      case 'monthly':
      default:
        return t('form.repeat_every_month');
    }
  }, [isRecurring, recurringFrequency, t]);

  const untilLabel = useMemo(() => {
    if (recurringIndefinite !== false) return t('form.indefinite');
    return `${t('form.repetitions')}: ${recurringCount || 2}`;
  }, [recurringIndefinite, recurringCount, t]);

  const handleDateSelect = useCallback(
    (date: Date) => {
      setPickerDate(toLocalNoonDate(date));
      setActiveModal(null);
    },
    [setPickerDate]
  );

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.amountHeader}>
          <View style={styles.amountRow}>
            <Text style={[styles.currency, { color: colors.textPrimary }]}>R$</Text>
            <TextInput
              autoFocus={!initialData?.id}
              keyboardType="numeric"
              returnKeyType="done"
              onSubmitEditing={() => {
                if (amount > 0) handleSubmit();
              }}
              value={formatAmountDigits(amount, language)}
              onChangeText={handleAmountChange}
              style={[
                styles.amountInput,
                { color: amount === 0 ? colors.textSecondary : colors.textPrimary },
                Platform.OS === 'web'
                  ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                  : null,
              ]}
            />
          </View>
          {amount > 0 && (
            <Pressable
              onPress={() => setAmount(0)}
              style={styles.clearBtn}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={isPt ? 'Limpar valor' : 'Clear amount'}
            >
              <X size={28} color={colors.textSecondary} />
            </Pressable>
          )}
        </View>

        {/* 1-Tap Horizontal 5-Pill Type Bar */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.typeBarContent}
          style={styles.typeBar}
        >
          {TYPE_OPTIONS.map((opt) => {
            const active = type === opt.type;
            const pillColor = getTypeColor(opt.type, colors, isDark);
            return (
              <Pressable
                key={opt.type}
                accessibilityRole="button"
                accessibilityLabel={isPt ? opt.shortPt : opt.shortEn}
                accessibilityState={{ selected: active }}
                onPress={() => setType(opt.type)}
                style={({ pressed }) => [
                  styles.typePill,
                  {
                    backgroundColor: active ? pillColor : colors.surface,
                    borderColor: active ? pillColor : colors.border,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <AppIcon
                  name={opt.iconName}
                  size={16}
                  color={active ? getContrastOnHex(pillColor) : undefined}
                />
                <Text
                  numberOfLines={1}
                  style={[
                    styles.typePillText,
                    { color: active ? getContrastOnHex(pillColor) : colors.textPrimary },
                  ]}
                >
                  {isPt ? opt.shortPt : opt.shortEn}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Pinned Quick Templates (Add mode) */}
        {!initialData?.id && (
          <QuickTemplatesStrip
            dateYmd={toDateKey(pickerDate)}
            onQuickLogged={onQuickLogged}
            onPrefillTemplate={handlePrefillTemplate}
            parentBusyRef={parentBusyRef}
          />
        )}

        {/* Recent Presets (Add mode, empty form) */}
        {!initialData?.id && recentPresets.length > 0 && amount === 0 && !description && (
          <View style={styles.presetsSection}>
            <Text style={[styles.presetsLabel, { color: colors.textMuted }]}>
              {t('form.recent_presets')}
            </Text>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.presetsContent}
            >
              {recentPresets.map((preset) => (
                <Pressable
                  key={preset.key}
                  onPress={() => applyPreset(preset)}
                  accessibilityRole="button"
                  accessibilityLabel={`${preset.description} ${formatMoney(preset.amount, language)}`}
                  style={({ pressed }) => [
                    styles.recentPresetChip,
                    {
                      backgroundColor: colors.surface,
                      borderColor: colors.border,
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <AppIcon name={TYPE_ICON_MAP[preset.type]} size={14} />
                  <Text
                    numberOfLines={1}
                    style={[styles.recentPresetDesc, { color: colors.textPrimary }]}
                  >
                    {preset.description}
                  </Text>
                  <Text style={[styles.recentPresetAmount, { color: colors.textSecondary }]}>
                    {formatMoney(preset.amount, language)}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}

        <View style={styles.formList}>
          <View style={[styles.row, { borderBottomColor: colors.border }]}>
            <Pencil size={24} color={colors.textSecondary} />
            <TextInput
              placeholder={t('form.description')}
              placeholderTextColor={colors.textSecondary}
              accessibilityLabel={t('form.description')}
              returnKeyType="done"
              onSubmitEditing={() => {
                if (amount > 0) handleSubmit();
              }}
              value={description}
              onChangeText={setDescription}
              style={[
                styles.input,
                { color: colors.textPrimary },
                Platform.OS === 'web'
                  ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                  : null,
              ]}
            />
          </View>

          {type === 'credit' && (
            <Pressable
              onPress={() => setActiveModal('card')}
              accessibilityRole="button"
              accessibilityLabel={
                selectedCard
                  ? selectedCard.name
                  : language === 'pt'
                    ? 'Escolha um cartão'
                    : 'Choose a card'
              }
              style={[styles.row, { borderBottomColor: colors.border }]}
            >
              <CardIcon
                size={24}
                color={selectedCard?.color || (isDark ? colors.purpleDark : colors.purple)}
              />
              <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                {selectedCard
                  ? selectedCard.name
                  : language === 'pt'
                    ? 'Escolha um cartão'
                    : 'Choose a card'}
              </Text>
              <ChevronDown size={20} color={colors.textSecondary} />
            </Pressable>
          )}

          <Pressable
            onPress={() => setActiveModal('date')}
            accessibilityRole="button"
            accessibilityLabel={`${t('form.date')}: ${format(pickerDate, 'dd/MM/yyyy')}`}
            style={[styles.row, { borderBottomColor: colors.border }]}
          >
            <Calendar size={24} color={colors.textSecondary} />
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>{t('form.date')}</Text>
            <Text style={[styles.rowValue, { color: colors.textSecondary }]}>
              {format(pickerDate, 'dd/MM/yyyy')}
            </Text>
            <ChevronDown size={20} color={colors.textSecondary} />
          </Pressable>

          {canUseInstallments && (() => {
            const installmentAccent = isDark ? colors.purpleDark : colors.purple;
            return (
              <View style={[styles.installmentBlock, { borderBottomColor: colors.border }]}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('installment.toggle')}
                  accessibilityState={{ expanded: isInstallment }}
                  onPress={() => {
                    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                    const next = !isInstallment;
                    setIsInstallment(next);
                    if (next) {
                      setIsRecurring(false);
                    }
                  }}
                  style={styles.installmentHeader}
                >
                  <Layers
                    size={24}
                    color={isInstallment ? installmentAccent : colors.textSecondary}
                  />
                  <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                    {t('installment.toggle')}
                  </Text>
                  <View
                    style={[
                      styles.pillToggle,
                      {
                        backgroundColor: isInstallment ? installmentAccent : colors.surface,
                        borderColor: isInstallment ? installmentAccent : colors.border,
                      },
                    ]}
                  >
                    <Text
                      style={{
                        fontSize: 12,
                        fontWeight: '700',
                        color: isInstallment
                          ? getContrastOnHex(installmentAccent)
                          : colors.textSecondary,
                      }}
                    >
                      {isInstallment ? `${installmentCount}x` : t('installment.off')}
                    </Text>
                  </View>
                </Pressable>

                {isInstallment && (
                  <View style={styles.installmentBody}>
                    <View style={styles.presetRow}>
                      {[2, 3, 6, 10, 12].map((preset) => {
                        const active = installmentCount === preset;
                        return (
                          <Pressable
                            key={preset}
                            accessibilityRole="button"
                            accessibilityLabel={`${preset}x`}
                            accessibilityState={{ selected: active }}
                            onPress={() => setInstallmentCount(preset)}
                            style={[
                              styles.presetChip,
                              {
                                backgroundColor: active ? colors.brand : colors.surface,
                                borderColor: colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={{
                                fontSize: 13,
                                fontWeight: '700',
                                color: active ? colors.brandOn : colors.textPrimary,
                              }}
                            >
                              {preset}x
                            </Text>
                          </Pressable>
                        );
                      })}
                      <View style={[styles.miniStepper, { borderColor: colors.border }]}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            isPt ? 'Diminuir parcelas' : 'Decrease installments'
                          }
                          hitSlop={6}
                          onPress={() => setInstallmentCount((c) => Math.max(2, c - 1))}
                        >
                          <Minus size={16} color={colors.textPrimary} />
                        </Pressable>
                        <Text style={[styles.miniStepperText, { color: colors.textPrimary }]}>
                          {installmentCount}
                        </Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={
                            isPt ? 'Aumentar parcelas' : 'Increase installments'
                          }
                          hitSlop={6}
                          onPress={() => setInstallmentCount((c) => Math.min(60, c + 1))}
                        >
                          <Plus size={16} color={colors.textPrimary} />
                        </Pressable>
                      </View>
                    </View>

                    <View style={styles.modeRow}>
                      {(['total', 'per_installment'] as const).map((mode) => {
                        const active = installmentMode === mode;
                        const modeLabel =
                          mode === 'total'
                            ? t('installment.mode_total')
                            : t('installment.mode_per');
                        return (
                          <Pressable
                            key={mode}
                            accessibilityRole="button"
                            accessibilityLabel={modeLabel}
                            accessibilityState={{ selected: active }}
                            onPress={() => setInstallmentMode(mode)}
                            style={[
                              styles.modeChip,
                              {
                                backgroundColor: active ? colors.brand : colors.surface,
                                borderColor: colors.border,
                              },
                            ]}
                          >
                            <Text
                              style={{
                                fontSize: 13,
                                fontWeight: '600',
                                color: active ? colors.brandOn : colors.textSecondary,
                              }}
                            >
                              {modeLabel}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </View>

                    <Text style={[styles.installmentPreview, { color: colors.textSecondary }]}>
                      {`${installmentPreview.count}x ${formatMoney(
                        installmentPreview.perInstallment,
                        language
                      )} · ${t('installment.total')}: ${formatMoney(
                        installmentPreview.totalAmount,
                        language
                      )}`}
                    </Text>
                  </View>
                )}
              </View>
            );
          })()}

          {canUseBillSplit && (
            <View style={[styles.installmentBlock, { borderBottomColor: colors.border }]}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: isSplitActive }}
                onPress={() => {
                  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                  setSplitEnabled((prev) => !prev);
                }}
                style={[styles.installmentHeader, styles.splitHeader]}
              >
                <Users
                  size={24}
                  color={isSplitActive ? colors.brandText : colors.textSecondary}
                />
                <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                  {t('bill_split.toggle')}
                </Text>
                <View
                  style={[
                    styles.pillToggle,
                    {
                      backgroundColor: isSplitActive ? colors.brand : colors.surface,
                      borderColor: isSplitActive ? colors.brand : colors.border,
                      borderWidth: 1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '700',
                      color: isSplitActive ? colors.brandOn : colors.textPrimary,
                      fontVariant: ['tabular-nums'],
                    }}
                  >
                    {splitPillLabel}
                  </Text>
                </View>
              </Pressable>

              {isSplitActive && (
                <View style={styles.splitBody}>
                  <View style={styles.splitModeRow}>
                    {(
                      [
                        { mode: 'equal', label: t('bill_split.mode_equal') },
                        { mode: 'custom_amount', label: t('bill_split.mode_amount') },
                        { mode: 'custom_percent', label: t('bill_split.mode_percent') },
                      ] as const
                    ).map((opt) => {
                      const active = splitMode === opt.mode;
                      return (
                        <Pressable
                          key={opt.mode}
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          onPress={() => {
                            LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                            setSplitMode(opt.mode);
                          }}
                          style={[
                            styles.splitModeChip,
                            {
                              backgroundColor: active ? colors.brand : colors.surface,
                              borderColor: active ? colors.brand : colors.border,
                            },
                          ]}
                        >
                          <Text
                            numberOfLines={1}
                            style={{
                              fontSize: 13,
                              fontWeight: '700',
                              color: active ? colors.brandOn : colors.textPrimary,
                            }}
                          >
                            {opt.label}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  {splitMode === 'equal' && (
                    <View style={styles.splitSectionGap}>
                      <Text style={[styles.splitInputLabel, { color: colors.textSecondary }]}>
                        {t('bill_split.people_label')}
                      </Text>
                      <View style={styles.presetRow}>
                        {[2, 3, 4, 5, 6].map((preset) => {
                          const active = splitPeople === preset;
                          return (
                            <Pressable
                              key={preset}
                              accessibilityRole="button"
                              accessibilityLabel={`${preset} ${t('bill_split.people_label').toLowerCase()}`}
                              accessibilityState={{ selected: active }}
                              onPress={() => setSplitPeople(preset)}
                              style={[
                                styles.splitPresetChip,
                                {
                                  backgroundColor: active ? colors.brand : colors.surface,
                                  borderColor: active ? colors.brand : colors.border,
                                  borderWidth: 1,
                                },
                              ]}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  fontWeight: '700',
                                  color: active ? colors.brandOn : colors.textPrimary,
                                  fontVariant: ['tabular-nums'],
                                }}
                              >
                                {preset}
                              </Text>
                            </Pressable>
                          );
                        })}
                        <View
                          style={[
                            styles.splitStepper,
                            { borderColor: colors.border, backgroundColor: colors.surface },
                          ]}
                        >
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={isPt ? 'Diminuir pessoas' : 'Decrease people'}
                            accessibilityState={{ disabled: splitPeople <= MIN_SPLIT_PEOPLE }}
                            disabled={splitPeople <= MIN_SPLIT_PEOPLE}
                            hitSlop={4}
                            onPress={() =>
                              setSplitPeople((c) => Math.max(MIN_SPLIT_PEOPLE, c - 1))
                            }
                            style={[
                              styles.splitStepperBtn,
                              { opacity: splitPeople <= MIN_SPLIT_PEOPLE ? 0.35 : 1 },
                            ]}
                          >
                            <Minus size={16} color={colors.textPrimary} />
                          </Pressable>
                          <Text
                            style={[
                              styles.miniStepperText,
                              { color: colors.textPrimary, fontVariant: ['tabular-nums'] },
                            ]}
                          >
                            {splitPeople}
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={isPt ? 'Aumentar pessoas' : 'Increase people'}
                            accessibilityState={{ disabled: splitPeople >= MAX_SPLIT_PEOPLE }}
                            disabled={splitPeople >= MAX_SPLIT_PEOPLE}
                            hitSlop={4}
                            onPress={() =>
                              setSplitPeople((c) => Math.min(MAX_SPLIT_PEOPLE, c + 1))
                            }
                            style={[
                              styles.splitStepperBtn,
                              { opacity: splitPeople >= MAX_SPLIT_PEOPLE ? 0.35 : 1 },
                            ]}
                          >
                            <Plus size={16} color={colors.textPrimary} />
                          </Pressable>
                        </View>
                      </View>

                      {splitResult.remainderCents > 0 && (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityState={{ selected: userAbsorbsRemainder }}
                          onPress={() => setUserAbsorbsRemainder((prev) => !prev)}
                          style={[
                            styles.splitRemainderBtn,
                            { backgroundColor: colors.surface, borderColor: colors.border },
                          ]}
                        >
                          <Text
                            style={[
                              styles.splitHintText,
                              { color: colors.textSecondary, fontVariant: ['tabular-nums'] },
                            ]}
                          >
                            {interpolate(
                              t(
                                userAbsorbsRemainder
                                  ? 'bill_split.remainder_absorbs_you'
                                  : 'bill_split.remainder_absorbs_other'
                              ),
                              {
                                remainder: formatMoney(
                                  splitResult.remainderCents / 100,
                                  language
                                ),
                              }
                            )}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  )}

                  {splitMode === 'custom_amount' && (
                    <View style={styles.splitSectionGap}>
                      <Text style={[styles.splitInputLabel, { color: colors.textSecondary }]}>
                        {t('bill_split.your_share_input_label')}
                      </Text>
                      <View
                        style={[
                          styles.splitInputBox,
                          { backgroundColor: colors.surface, borderColor: colors.border },
                        ]}
                      >
                        <Text style={[styles.splitInputAffix, { color: colors.textSecondary }]}>
                          R$
                        </Text>
                        <TextInput
                          accessibilityLabel={t('bill_split.your_share_input_label')}
                          keyboardType="numeric"
                          returnKeyType="done"
                          value={formatAmountDigits(splitCustomAmount, language)}
                          onChangeText={(raw) => setSplitCustomAmount(parseAmountDigits(raw))}
                          style={[
                            styles.splitTextInput,
                            { color: colors.textPrimary, fontVariant: ['tabular-nums'] },
                            Platform.OS === 'web'
                              ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                              : null,
                          ]}
                        />
                      </View>
                    </View>
                  )}

                  {splitMode === 'custom_percent' && (
                    <View style={styles.splitSectionGap}>
                      <Text style={[styles.splitInputLabel, { color: colors.textSecondary }]}>
                        {t('bill_split.your_percent_input_label')}
                      </Text>
                      <View style={styles.presetRow}>
                        {(['25', '50', '75'] as const).map((pct) => {
                          const active =
                            parsedSplitPercent !== null &&
                            Math.abs(parsedSplitPercent - Number(pct)) < 0.001;
                          return (
                            <Pressable
                              key={pct}
                              accessibilityRole="button"
                              accessibilityLabel={`${pct}%`}
                              accessibilityState={{ selected: active }}
                              onPress={() => setSplitPercentText(pct)}
                              style={[
                                styles.splitPresetChip,
                                {
                                  backgroundColor: active ? colors.brand : colors.surface,
                                  borderColor: active ? colors.brand : colors.border,
                                  borderWidth: 1,
                                },
                              ]}
                            >
                              <Text
                                style={{
                                  fontSize: 13,
                                  fontWeight: '700',
                                  color: active ? colors.brandOn : colors.textPrimary,
                                  fontVariant: ['tabular-nums'],
                                }}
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
                            { backgroundColor: colors.surface, borderColor: colors.border },
                          ]}
                        >
                          <TextInput
                            accessibilityLabel={t('bill_split.your_percent_input_label')}
                            keyboardType="decimal-pad"
                            returnKeyType="done"
                            placeholder="50"
                            placeholderTextColor={colors.textSecondary}
                            value={splitPercentText}
                            onChangeText={setSplitPercentText}
                            style={[
                              styles.splitTextInput,
                              { color: colors.textPrimary, fontVariant: ['tabular-nums'] },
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
                    style={[
                      styles.splitPreviewCard,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    {!Number.isFinite(amount) || amount <= 0 ? (
                      <Text style={[styles.splitHintText, { color: colors.textSecondary }]}>
                        {t('bill_split.enter_total_hint')}
                      </Text>
                    ) : !splitResult.valid || splitResult.userShare <= 0 ? (
                      <Text
                        accessibilityRole="alert"
                        style={[styles.splitErrorText, { color: splitErrorColor }]}
                      >
                        {!splitResult.valid
                          ? getSplitErrorMessage(splitResult.errorCode, t)
                          : t('bill_split.err_zero_share')}
                      </Text>
                    ) : (
                      <>
                        <View style={styles.splitPreviewRow}>
                          <Text
                            style={[styles.splitPreviewLabel, { color: colors.textSecondary }]}
                          >
                            {t('bill_split.your_share_label')}
                          </Text>
                          <Text
                            style={[
                              styles.splitPreviewValueStrong,
                              { color: colors.textPrimary, fontVariant: ['tabular-nums'] },
                            ]}
                          >
                            {formatMoney(splitResult.userShare, language)}
                          </Text>
                        </View>
                        <View style={styles.splitPreviewRow}>
                          <Text
                            style={[styles.splitPreviewLabel, { color: colors.textSecondary }]}
                          >
                            {t('bill_split.others_share_label')}
                          </Text>
                          <Text
                            style={[
                              styles.splitPreviewValue,
                              { color: colors.textPrimary, fontVariant: ['tabular-nums'] },
                            ]}
                          >
                            {formatMoney(splitResult.othersTotal, language)}
                          </Text>
                        </View>
                        {splitMode === 'equal' && splitResult.peopleCount > 2 && (() => {
                          const othersCount = splitResult.peopleCount - 1;
                          const isExact =
                            Math.round(splitResult.othersTotal * 100) % othersCount === 0;
                          return (
                            <Text
                              style={[
                                styles.splitHintText,
                                { color: colors.textSecondary, fontVariant: ['tabular-nums'] },
                              ]}
                            >
                              {interpolate(t('bill_split.per_other_hint'), {
                                count: String(othersCount),
                                amount: `${isExact ? '' : '~'}${formatMoney(
                                  splitResult.perOtherShare,
                                  language
                                )}`,
                              })}
                            </Text>
                          );
                        })()}
                        {splitInstallmentPreview && (
                          <Text
                            style={[
                              styles.splitHintText,
                              { color: colors.textSecondary, fontVariant: ['tabular-nums'] },
                            ]}
                          >
                            {interpolate(t('bill_split.installment_preview'), {
                              count: String(splitInstallmentPreview.count),
                              per: formatMoney(splitInstallmentPreview.perInstallment, language),
                              total: formatMoney(splitInstallmentPreview.totalAmount, language),
                            })}
                          </Text>
                        )}
                      </>
                    )}
                  </View>
                </View>
              )}
            </View>
          )}

          {initialData?.id && initialData?.installmentGroupId ? (
            <View style={[styles.row, { borderBottomColor: colors.border }]}>
              <Layers size={24} color={isDark ? colors.purpleDark : colors.purple} />
              <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                {interpolate(t('installment.badge_of'), {
                  index: String(initialData.installmentIndex ?? 1),
                  total: String(initialData.installmentTotal ?? 1),
                })}
              </Text>
            </View>
          ) : (
            !(canUseInstallments && isInstallment) && (
              <Pressable
                onPress={() => setActiveModal('repeat')}
                accessibilityRole="button"
                accessibilityLabel={`${t('form.repeat')}: ${repeatLabel}`}
                style={[styles.row, { borderBottomColor: colors.border }]}
              >
                <RotateCw size={24} color={colors.textSecondary} />
                <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>{repeatLabel}</Text>
                <ChevronDown size={20} color={colors.textSecondary} />
              </Pressable>
            )
          )}

          {isRecurring && (
            <View style={[styles.recurrenceRow, { borderBottomColor: colors.border }]}>
              <Pressable
                onPress={() => setActiveModal('until')}
                accessibilityRole="button"
                accessibilityLabel={`${t('form.until_title')}: ${untilLabel}`}
                style={styles.recurrenceLeft}
              >
                <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>{untilLabel}</Text>
                <ChevronDown size={20} color={colors.textSecondary} />
              </Pressable>
              {recurringIndefinite === false && (
                <View style={[styles.counter, { borderLeftColor: colors.border }]}>
                  <Pressable
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={isPt ? 'Diminuir repetições' : 'Decrease repetitions'}
                    onPress={() => setRecurringCount((c) => Math.max(2, c - 1))}
                  >
                    <Minus size={20} color={colors.textSecondary} />
                  </Pressable>
                  <Text style={[styles.counterText, { color: colors.textPrimary }]}>
                    {recurringCount || 2}
                  </Text>
                  <Pressable
                    hitSlop={8}
                    accessibilityRole="button"
                    accessibilityLabel={isPt ? 'Aumentar repetições' : 'Increase repetitions'}
                    onPress={() => setRecurringCount((c) => (c || 2) + 1)}
                  >
                    <Plus size={20} color={colors.textPrimary} />
                  </Pressable>
                </View>
              )}
            </View>
          )}

          <Pressable
            onPress={() => setActiveModal('tags')}
            accessibilityRole="button"
            accessibilityLabel={`${t('form.tags')}: ${selectedTag ? selectedTag.name : t('form.no_tag')}`}
            style={[styles.row, { borderBottomColor: colors.border }]}
          >
            {selectedTag ? (
              <TagTrapezoid color={selectedTag.color || colors.textSecondary} size={18} />
            ) : (
              <Square size={24} color={colors.textSecondary} />
            )}
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                {selectedTag ? selectedTag.name : t('form.tags')}
              </Text>
              {!selectedTag && autoMatchedTag ? (
                <View style={styles.autoTagPreviewRow}>
                  <View
                    style={[
                      styles.autoTagBadge,
                      { backgroundColor: colors.surface, borderColor: colors.border },
                    ]}
                  >
                    <TagTrapezoid
                      color={autoMatchedTag.color || (isDark ? colors.greenDark : colors.green)}
                      size={11}
                    />
                    <Text
                      numberOfLines={1}
                      style={[styles.autoTagBadgeText, { color: colors.textSecondary }]}
                    >
                      {`${t('form.auto_tag_preview')}: ${autoMatchedTag.name}`}
                    </Text>
                  </View>
                </View>
              ) : !selectedTag ? (
                <Text style={[styles.hintText, { color: colors.textSecondary }]}>
                  {t('form.auto_tag_hint')}
                </Text>
              ) : null}
            </View>
            <ChevronDown size={20} color={colors.textSecondary} />
          </Pressable>
        </View>

        <View style={styles.footer}>
          <Pressable
            onPress={handleSubmit}
            accessibilityRole="button"
            accessibilityLabel={
              initialData?.id
                ? t('form.save')
                : `${t('form.add_prefix')} ${t(selectedType.labelKey).toLowerCase()}`
            }
            style={({ pressed }) => [
              styles.submitBtn,
              {
                backgroundColor: canSubmit ? colors.brand : colors.surface,
                borderWidth: canSubmit ? 0 : 1,
                borderColor: colors.border,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.submitText,
                { color: canSubmit ? colors.brandOn : colors.textPrimary },
              ]}
            >
              {initialData?.id
                ? t('form.save')
                : `${t('form.add_prefix')} ${t(selectedType.labelKey).toLowerCase()}`}
            </Text>
          </Pressable>
          {isDraftPinnable && (
            <Pressable
              onPress={() => {
                void handlePinTemplate();
              }}
              accessibilityRole="button"
              accessibilityLabel={t('quick_tpl.pin_btn_a11y')}
              style={({ pressed }) => [
                styles.pinBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.surface,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Bookmark size={16} color={colors.textSecondary} />
              <Text style={[styles.pinText, { color: colors.textSecondary }]}>
                {t('quick_tpl.pin_btn')}
              </Text>
            </Pressable>
          )}
          {onDuplicate && (
            <Pressable
              onPress={onDuplicate}
              accessibilityRole="button"
              accessibilityLabel={t('form.duplicate')}
              style={({ pressed }) => [
                styles.duplicateBtn,
                {
                  borderColor: colors.border,
                  backgroundColor: colors.surface,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Copy size={18} color={colors.textPrimary} />
              <Text style={[styles.duplicateText, { color: colors.textPrimary }]}>
                {t('form.duplicate')}
              </Text>
            </Pressable>
          )}
          {onDelete && (
            <Pressable
              onPress={onDelete}
              accessibilityRole="button"
              accessibilityLabel={t('form.delete')}
              style={({ pressed }) => [styles.deleteBtn, { opacity: pressed ? 0.7 : 1 }]}
            >
              <Text style={[styles.deleteText, { color: isDark ? colors.redDark : colors.red }]}>
                {t('form.delete')}
              </Text>
            </Pressable>
          )}
        </View>
      </ScrollView>

      {/* CARD MODAL */}
      <ResponsiveModal
        visible={activeModal === 'card'}
        onClose={() => setActiveModal(null)}
        maxWidth={440}
        maxHeight="70%"
      >
        <View style={styles.modalBody}>
          <ModalHeader
            title={language === 'pt' ? 'Cartão de crédito' : 'Credit card'}
            onClose={() => setActiveModal(null)}
          />
          <ScrollView>
            <Pressable
              style={styles.modalOption}
              onPress={() => {
                setCardId('');
                setActiveModal(null);
              }}
            >
              <CardIcon size={20} color={colors.textSecondary} />
              <Text style={[styles.modalOptionText, { color: colors.textSecondary, flex: 1 }]}>
                {language === 'pt' ? 'Sem cartão' : 'No card'}
              </Text>
              {!cardId && <Check size={20} color={colors.brandText} />}
            </Pressable>
            {cards.map((c) => (
              <Pressable
                key={c.id}
                style={styles.modalOption}
                onPress={() => {
                  setCardId(c.id);
                  setActiveModal(null);
                }}
              >
                <View
                  style={[
                    styles.cardDot,
                    { backgroundColor: c.color || (isDark ? colors.purpleDark : colors.purple) },
                  ]}
                />
                <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
                  {c.name}
                </Text>
                {cardId === c.id && <Check size={20} color={colors.brandText} />}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </ResponsiveModal>

      {/* DATE MODAL */}
      <ResponsiveModal
        visible={activeModal === 'date'}
        onClose={() => setActiveModal(null)}
        maxWidth={420}
      >
        <View style={styles.modalBody}>
          <ModalHeader title={t('form.date')} onClose={() => setActiveModal(null)} />
          {activeModal === 'date' && (
            <CalendarPicker selectedDate={pickerDate} onSelectDate={handleDateSelect} />
          )}
        </View>
      </ResponsiveModal>

      {/* REPEAT MODAL */}
      <ResponsiveModal
        visible={activeModal === 'repeat'}
        onClose={() => setActiveModal(null)}
        maxWidth={440}
      >
        <View style={styles.modalBody}>
          <ModalHeader title={t('form.repeat')} onClose={() => setActiveModal(null)} />
          {[
            { freq: 'monthly', label: t('form.repeat_monthly') },
            { freq: 'weekly', label: t('form.repeat_weekly') },
            { freq: 'daily', label: t('form.repeat_daily') },
            { freq: 'yearly', label: t('form.repeat_yearly') },
            { freq: 'none', label: t('form.repeat_none') },
          ].map((opt) => {
            const isSelected =
              opt.freq === 'none'
                ? !isRecurring
                : isRecurring && recurringFrequency === opt.freq;
            return (
              <Pressable
                key={opt.freq}
                style={styles.modalOption}
                onPress={() => {
                  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                  if (opt.freq === 'none') {
                    setIsRecurring(false);
                  } else {
                    setIsRecurring(true);
                    setRecurringFrequency(opt.freq as RecurringFrequency);
                  }
                  setActiveModal(null);
                }}
              >
                <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
                  {opt.label}
                </Text>
                {isSelected && <Check size={20} color={colors.brandText} />}
              </Pressable>
            );
          })}
        </View>
      </ResponsiveModal>

      {/* UNTIL (DURATION) MODAL */}
      <ResponsiveModal
        visible={activeModal === 'until'}
        onClose={() => setActiveModal(null)}
        maxWidth={440}
      >
        <View style={styles.modalBody}>
          <ModalHeader title={t('form.until_title')} onClose={() => setActiveModal(null)} />
          <Pressable
            style={styles.modalOption}
            onPress={() => {
              LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
              setRecurringIndefinite(true);
              setActiveModal(null);
            }}
          >
            <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
              {t('form.indefinite')}
            </Text>
            {recurringIndefinite !== false && <Check size={20} color={colors.brandText} />}
          </Pressable>
          <Pressable
            style={styles.modalOption}
            onPress={() => {
              LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
              setRecurringIndefinite(false);
              setRecurringCount((c) => Math.max(2, c || 2));
              setActiveModal(null);
            }}
          >
            <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
              {t('form.fixed_count')}
            </Text>
            {recurringIndefinite === false && <Check size={20} color={colors.brandText} />}
          </Pressable>
        </View>
      </ResponsiveModal>

      {/* TAGS MODAL */}
      <ResponsiveModal
        visible={activeModal === 'tags'}
        onClose={() => setActiveModal(null)}
        maxWidth={440}
        maxHeight="70%"
      >
        <View style={styles.modalBody}>
          <ModalHeader title={t('form.tags')} onClose={() => setActiveModal(null)} />
          <ScrollView>
            <Pressable
              style={styles.modalOption}
              onPress={() => {
                setTagId('');
                setActiveModal(null);
              }}
            >
              <Square size={20} color={colors.textSecondary} />
              <Text style={[styles.modalOptionText, { color: colors.textSecondary, flex: 1 }]}>
                {t('form.no_tag')}
              </Text>
              {!tagId && <Check size={20} color={colors.brandText} />}
            </Pressable>
            {tags.map((tag) => (
              <Pressable
                key={tag.id}
                style={styles.modalOption}
                onPress={() => {
                  setTagId(tag.id);
                  setActiveModal(null);
                }}
              >
                <TagTrapezoid color={tag.color || colors.textSecondary} size={18} />
                <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
                  {tag.name}
                </Text>
                {tagId === tag.id && <Check size={20} color={colors.brandText} />}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </ResponsiveModal>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { padding: 20, maxWidth: 680, width: '100%', alignSelf: 'center', minWidth: 0 },
  amountHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 28,
  },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flex: 1, minWidth: 0 },
  currency: { fontSize: 24, fontWeight: '800' },
  amountInput: { fontSize: 44, fontWeight: '800', padding: 0, flex: 1, minWidth: 0, fontVariant: ['tabular-nums'] },
  clearBtn: { padding: 4 },
  typeBar: { flexGrow: 0, width: '100%', maxWidth: '100%', marginBottom: 12 },
  typeBarContent: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2 },
  typePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
  },
  typePillText: { fontSize: 14, fontWeight: '700' },
  presetsSection: { gap: 8, marginBottom: 14, width: '100%', minWidth: 0 },
  presetsLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  presetsContent: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  recentPresetChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    maxWidth: 240,
  },
  recentPresetDesc: { fontSize: 13, fontWeight: '600', flexShrink: 1 },
  recentPresetAmount: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  autoTagPreviewRow: { flexDirection: 'row', marginTop: 4 },
  autoTagBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    alignSelf: 'flex-start',
  },
  autoTagBadgeText: { fontSize: 12, fontWeight: '600' },
  formList: { gap: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 18,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowLabel: { fontSize: 17, fontWeight: '600', flex: 1 },
  rowValue: { fontSize: 16, fontWeight: '600' },
  hintText: { fontSize: 12, marginTop: 2 },
  input: { fontSize: 17, fontWeight: '500', flex: 1 },
  recurrenceRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  recurrenceLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 18,
    paddingLeft: 40,
    flex: 1,
    gap: 8,
  },
  counter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 18,
    paddingHorizontal: 18,
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  counterText: { fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] },
  footer: { paddingVertical: 32 },
  submitBtn: { width: '100%', padding: 17, borderRadius: 999, alignItems: 'center' },
  submitText: { fontSize: 17, fontWeight: '800' },
  duplicateBtn: {
    width: '100%',
    padding: 15,
    marginTop: 12,
    borderRadius: 999,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  duplicateText: { fontSize: 16, fontWeight: '600' },
  pinBtn: {
    width: '100%',
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 11,
    marginTop: 10,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  pinText: { fontSize: 14, fontWeight: '600' },
  deleteBtn: { width: '100%', padding: 16, marginTop: 12, alignItems: 'center' },
  deleteText: { fontSize: 16, fontWeight: '600' },
  modalBody: { padding: 22, paddingBottom: 28 },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  modalTitle: { fontSize: 20, fontWeight: '700' },
  modalCloseBtn: { padding: 4 },
  modalOption: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 14 },
  modalOptionText: { fontSize: 17 },
  cardDot: { width: 12, height: 12, borderRadius: 6 },
  installmentBlock: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 14 },
  installmentHeader: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 4 },
  pillToggle: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 999 },
  installmentBody: { marginTop: 14, gap: 12, paddingLeft: 40 },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  presetChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999 },
  miniStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: 1,
  },
  miniStepperText: { fontSize: 14, fontWeight: '700', minWidth: 20, textAlign: 'center' },
  modeRow: { flexDirection: 'row', gap: 8 },
  modeChip: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
  installmentPreview: { fontSize: 13, fontWeight: '600' },
  splitHeader: { minHeight: 44 },
  splitBody: { marginTop: 12, gap: 12 },
  splitModeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  splitModeChip: {
    flexGrow: 1,
    minHeight: 40,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitPresetChip: {
    minHeight: 38,
    minWidth: 40,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitStepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: 4,
    minHeight: 38,
    borderRadius: 10,
    borderWidth: 1,
  },
  splitStepperBtn: {
    minWidth: 36,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  splitSectionGap: { gap: 8 },
  splitRemainderBtn: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 40,
    justifyContent: 'center',
  },
  splitInputLabel: { fontSize: 12, fontWeight: '500' },
  splitInputBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 44,
  },
  splitPercentBox: { minWidth: 96, flex: 1 },
  splitInputAffix: { fontSize: 14, fontWeight: '600' },
  splitTextInput: { flex: 1, fontSize: 16, fontWeight: '600', padding: 0, minWidth: 36 },
  splitPreviewCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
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
  splitPreviewValueStrong: { fontSize: 15, fontWeight: '600', flexShrink: 0 },
  splitPreviewValue: { fontSize: 14, fontWeight: '600', flexShrink: 0 },
  splitHintText: { fontSize: 12, fontWeight: '500' },
  splitErrorText: { fontSize: 13, fontWeight: '600' },
});
