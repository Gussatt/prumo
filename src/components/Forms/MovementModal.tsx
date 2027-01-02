import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  ActivityIndicator,
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  Platform,
} from 'react-native';
import {
  Bookmark,
  Calendar,
  Check,
  ChevronDown,
  ClipboardPaste,
  Copy,
  CreditCard as CardIcon,
  Layers,
  Minus,
  Plus,
  RotateCw,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react-native';
import { format } from 'date-fns';
import * as Crypto from 'expo-crypto';
import { db, nowIso, setConfigValue, useConfigValue } from '../../db/db';
import { useAppTheme, type AppColors } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { appAlert } from '../ui/AppAlertHost';
import { showToast } from '../ui/ToastHost';
import { AppIcon, type AppIconName } from '../AppIcon';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';
import { CalendarPicker } from './CalendarPicker';
import { QuickTemplatesManagePanel, QuickTemplatesStrip } from './QuickTemplatesStrip';
import { BillSplitSection, getSplitErrorMessage, useBillSplit } from './BillSplitSection';
import { ReceiptImageUploadButton } from './ReceiptImageUploadButton';
import { ReceiptBatchPicker } from './ReceiptBatchPicker';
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
import { parsePastedReceiptText } from '../../utils/receiptTextParser';
import { type ReceiptVisionSuccess } from '../../services/receiptVision';
import {
  resolveTagAndCard,
  type ExtractedPurchaseItem,
} from '../../utils/telegramReceipt';
import { useTransaction } from '../../hooks/useTransaction';
import {
  useTransactionFormState,
  type RepeatKind,
  type TransactionType,
} from './useTransactionFormState';

type MovementType = TransactionType;

interface MovementModalProps {
  visible: boolean;
  onClose: () => void;
  editId?: string;
  initialType?: MovementType;
  initialDateKey?: string;
  onOpenEdit?: (id: string) => void;
}

const TYPE_ORDER: MovementType[] = ['income', 'expense', 'daily', 'savings', 'credit'];

const TYPE_META: Record<
  MovementType,
  {
    pt: string;
    en: string;
    shortPt: string;
    shortEn: string;
    ctaPt: string;
    ctaEn: string;
    icon: AppIconName;
  }
> = {
  income: {
    pt: 'Entrada',
    en: 'Income',
    shortPt: 'Entrada',
    shortEn: 'Income',
    ctaPt: 'Adicionar entrada',
    ctaEn: 'Add income',
    icon: 'entradas',
  },
  expense: {
    pt: 'Saída',
    en: 'Expense',
    shortPt: 'Saída',
    shortEn: 'Expense',
    ctaPt: 'Adicionar saída',
    ctaEn: 'Add expense',
    icon: 'saidas',
  },
  daily: {
    pt: 'Diário',
    en: 'Daily',
    shortPt: 'Diário',
    shortEn: 'Daily',
    ctaPt: 'Adicionar diário',
    ctaEn: 'Add daily',
    icon: 'diario',
  },
  savings: {
    pt: 'Economia',
    en: 'Savings',
    shortPt: 'Economia',
    shortEn: 'Savings',
    ctaPt: 'Adicionar economia',
    ctaEn: 'Add savings',
    icon: 'economia',
  },
  credit: {
    pt: 'Gasto com cartão',
    en: 'Credit card',
    shortPt: 'Cartão',
    shortEn: 'Card',
    ctaPt: 'Adicionar cartão',
    ctaEn: 'Add card expense',
    icon: 'cartao',
  },
};

function getTypeColor(type: MovementType, colors: AppColors, isDark: boolean): string {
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

export const MovementModal: React.FC<MovementModalProps> = ({
  visible,
  onClose,
  editId,
  initialType = 'expense',
  initialDateKey,
  onOpenEdit,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const isPt = language === 'pt';

  const { transactions, tags, tagKeywords, creditCards: cards } = useFinanceData();

  const {
    initialData,
    loading,
    saveTransaction,
    deleteTransaction,
    restoreTransactions,
    duplicateTransaction,
  } = useTransaction(editId, initialType, initialDateKey ?? null);
  const isEditLoading = Boolean(editId && loading);

  const {
    amount,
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
    repeatKind,
    setRepeatKind,
    recurringIndefinite: repeatIndefinite,
    setRecurringIndefinite: setRepeatIndefinite,
    recurringCount: repeatCount,
    setRecurringCount: setRepeatCount,
    setIsInstallment,
    installmentCount,
    setInstallmentCount,
    installmentMode,
    setInstallmentMode,
    installmentPreview,
    applyPreset,
    submitForm,
  } = useTransactionFormState({
    active: visible,
    editId,
    initialData,
    defaultType: initialType,
    defaultDateKey: initialDateKey,
    installmentEligibility: 'all_types',
    trimDescription: true,
    tags,
    tagKeywords,
    cards,
    t,
  });

  const [openSection, setOpenSection] = useState<
    null | 'card' | 'date' | 'repeat' | 'tags'
  >(null);
  const [tagSearch, setTagSearch] = useState('');
  const [newCardName, setNewCardName] = useState('');
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [visionItems, setVisionItems] = useState<ExtractedPurchaseItem[]>([]);
  const [selectedVisionIdx, setSelectedVisionIdx] = useState(0);
  const [descFocused, setDescFocused] = useState(false);
  const [manageTemplatesOpen, setManageTemplatesOpen] = useState(false);
  const [focusedTemplateId, setFocusedTemplateId] = useState<string | null>(null);
  const busyRef = useRef(false);
  const pinBusyRef = useRef(false);

  const split = useBillSplit({
    totalAmount: amount,
    type,
    isInstallmentActive: !editId && repeatKind === 'installment',
    installmentCount,
    installmentMode,
  });

  const parsedReceipt = useMemo(() => {
    if (!pasteOpen || !pasteText.trim()) return null;
    return parsePastedReceiptText(pasteText, {
      todayYmd: toDateKey(pickerDate),
      defaultType: type,
      tags,
      tagKeywords,
      creditCards: cards,
    });
  }, [pasteOpen, pasteText, pickerDate, type, tags, tagKeywords, cards]);

  const handleApplyPastedReceipt = () => {
    if (!parsedReceipt) return;
    applyPreset({
      key: 'pasted-receipt',
      description: parsedReceipt.description,
      amount: parsedReceipt.amount,
      type: parsedReceipt.type,
      tagId: parsedReceipt.tagId ?? '',
      cardId: parsedReceipt.cardId ?? null,
      count: 1,
      lastDate: parsedReceipt.dateYmd,
    });
    setPickerDate(toLocalNoonDate(parsedReceipt.dateYmd));
    const rawPastedInstallments =
      typeof parsedReceipt.installments === 'number' && Number.isFinite(parsedReceipt.installments)
        ? Math.floor(parsedReceipt.installments)
        : 0;
    if (rawPastedInstallments >= 2) {
      setRepeatKind('installment');
      setInstallmentCount(Math.min(60, rawPastedInstallments));
    } else {
      setIsInstallment(false);
      setInstallmentCount(2);
    }
    setVisionItems([]);
    setSelectedVisionIdx(0);
    setPasteText('');
    setPasteOpen(false);
  };

  const applyVisionItem = useCallback(
    (item: ExtractedPurchaseItem, index: number) => {
      const resolved = resolveTagAndCard(item, {
        tags,
        tagKeywords,
        creditCards: cards,
      });
      const safeDescription =
        typeof item.description === 'string' ? item.description : '';
      const safeAmount =
        typeof item.amount === 'number' && Number.isFinite(item.amount) && item.amount >= 0
          ? item.amount
          : 0;
      applyPreset({
        key: `vision-receipt-${index}`,
        description: safeDescription,
        amount: safeAmount,
        type: resolved.resolvedType,
        tagId: resolved.tagId ?? '',
        cardId: resolved.cardId ?? null,
        count: 1,
        lastDate: item.date,
      });
      if (resolved.resolvedType !== 'credit') {
        setOpenSection((prev) => (prev === 'card' ? null : prev));
      }
      const nextDate = toLocalNoonDate(item.date);
      if (!Number.isNaN(nextDate.getTime())) {
        setPickerDate(nextDate);
      }
      const rawInstallments =
        typeof item.installments === 'number' && Number.isFinite(item.installments)
          ? Math.floor(item.installments)
          : 0;
      if (rawInstallments >= 2) {
        setRepeatKind('installment');
        setInstallmentCount(Math.min(60, rawInstallments));
      } else {
        setIsInstallment(false);
        setInstallmentCount(2);
      }
      setSelectedVisionIdx(index);
    },
    [
      applyPreset,
      cards,
      setInstallmentCount,
      setIsInstallment,
      setPickerDate,
      setRepeatKind,
      tagKeywords,
      tags,
    ],
  );

  const handleApplyVisionReceipt = useCallback(
    (result: ReceiptVisionSuccess) => {
      const first = result.items[0];
      if (!first) return;
      applyVisionItem(first, 0);
      setVisionItems(result.items.length >= 2 ? result.items : []);
      setPasteText('');
      setPasteOpen(false);
    },
    [applyVisionItem],
  );

  useEffect(() => {
    if (visible) {
      busyRef.current = false;
    }
  }, [visible]);

  const modalSessionKey = visible
    ? `open:${editId ?? 'new'}:${initialType}:${initialDateKey ?? ''}`
    : 'closed';
  const [prevModalSessionKey, setPrevModalSessionKey] = useState(modalSessionKey);
  if (modalSessionKey !== prevModalSessionKey) {
    setPrevModalSessionKey(modalSessionKey);
    if (visible) {
      setOpenSection(null);
      setTagSearch('');
      setNewCardName('');
      setManageTemplatesOpen(false);
      setFocusedTemplateId(null);
      setVisionItems([]);
      setSelectedVisionIdx(0);
      setDescFocused(false);
      split.reset();
    }
  }

  const validTagIds = useMemo(() => new Set(tags.map((tg) => tg.id)), [tags]);
  const validCardIds = useMemo(() => new Set(cards.map((c) => c.id)), [cards]);

  const rawTemplatesConfig = useConfigValue(QUICK_TEMPLATES_CONFIG_KEY, '');
  const pinnedTemplates = useMemo(
    () => parseQuickTemplatesConfig(rawTemplatesConfig),
    [rawTemplatesConfig],
  );
  const pinnedTemplatesRef = useRef<QuickTemplate[]>(pinnedTemplates);
  useEffect(() => {
    pinnedTemplatesRef.current = pinnedTemplates;
  }, [pinnedTemplates]);

  const isDraftPinnable =
    !editId && isValidQuickTemplateAmount(amount) && description.trim().length > 0;

  const handleOpenManageTemplates = useCallback((focusId?: string) => {
    setFocusedTemplateId(focusId ?? null);
    setManageTemplatesOpen(true);
  }, []);

  const handleCloseManageTemplates = useCallback(() => {
    setManageTemplatesOpen(false);
    setFocusedTemplateId(null);
  }, []);

  const handleModalClose = useCallback(() => {
    if (manageTemplatesOpen) {
      setManageTemplatesOpen(false);
      setFocusedTemplateId(null);
      return;
    }
    onClose();
  }, [manageTemplatesOpen, onClose]);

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
    if (pinBusyRef.current || editId || !description.trim()) return;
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
    editId,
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
      editId
        ? []
        : computeRecentPresets({
            transactions,
            validTagIds,
            validCardIds,
            limit: 5,
          }),
    [editId, transactions, validTagIds, validCardIds],
  );

  const filteredTags = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((tg) => tg.name.toLowerCase().includes(q));
  }, [tags, tagSearch]);

  const handleQuickAddCard = async () => {
    const clean = newCardName.trim();
    if (!clean) return;
    try {
      const newId = Crypto.randomUUID();
      const now = nowIso();
      await db.exec(
        'INSERT INTO credit_cards (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
        [newId, clean, colors.purple, now],
      );
      setCardId(newId);
      setNewCardName('');
      setOpenSection(null);
    } catch (err) {
      appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
    }
  };

  const handleSubmit = () => {
    if (isEditLoading || busyRef.current) return;
    if (split.isActive) {
      if (!Number.isFinite(amount) || amount <= 0) {
        appAlert(t('common.error'), t('tx.amount_required'));
        return;
      }
      if (!split.result.valid || split.result.userShare <= 0) {
        split.markSubmitAttempted();
        const msg = !split.result.valid
          ? getSplitErrorMessage(split.result.errorCode, t)
          : t('bill_split.err_zero_share');
        appAlert(t('common.error'), msg);
        return;
      }
    }
    submitForm(async (payload, installments, editScope) => {
      if (busyRef.current) return;
      busyRef.current = true;
      try {
        const finalPayload = split.applyToPayload(payload, description, initialData);
        await saveTransaction(finalPayload, installments, editScope);
        onClose();
      } catch (err) {
        appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
      } finally {
        busyRef.current = false;
      }
    });
  };

  const runDelete = async (scope: 'single' | 'all') => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const deletedIds = await deleteTransaction(scope);
      onClose();
      if (deletedIds.length > 0) {
        showToast({
          message: t('toast.deleted'),
          actionLabel: t('toast.undo'),
          onAction: () => {
            void restoreTransactions(deletedIds);
          },
        });
      }
    } catch (err) {
      appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
    }
  };

  const handleDelete = () => {
    if (!editId || isEditLoading || busyRef.current) return;
    if (initialData?.installmentGroupId) {
      appAlert(t('common.confirm'), t('installment.delete_prompt'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('installment.delete_single'),
          onPress: () => {
            void runDelete('single');
          },
        },
        {
          text: t('installment.delete_all'),
          style: 'destructive',
          onPress: () => {
            void runDelete('all');
          },
        },
      ]);
      return;
    }

    void runDelete('single');
  };

  const handleDuplicate = async () => {
    if (!editId || !initialData || isEditLoading || busyRef.current) return;
    busyRef.current = true;
    try {
      const newId = await duplicateTransaction(initialData);
      onClose();
      showToast(
        onOpenEdit
          ? {
              message: t('toast.duplicated'),
              actionLabel: t('toast.edit'),
              onAction: () => onOpenEdit(newId),
            }
          : {
              message: t('toast.duplicated'),
            },
      );
    } catch (err) {
      appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
    } finally {
      busyRef.current = false;
    }
  };

  const meta = TYPE_META[type];
  const typeColor = getTypeColor(type, colors, isDark);
  const toggleSection = (sec: typeof openSection) =>
    setOpenSection((prev) => (prev === sec ? null : sec));

  const repeatLabel = (() => {
    switch (repeatKind) {
      case 'installment':
        return isPt
          ? `parcelado (${installmentCount}x)`
          : `installments (${installmentCount}x)`;
      case 'monthly':
        return isPt ? 'mensalmente' : 'monthly';
      case 'weekly':
        return isPt ? 'semanalmente' : 'weekly';
      case 'daily':
        return isPt ? 'diariamente' : 'daily';
      case 'yearly':
        return isPt ? 'anualmente' : 'yearly';
      default:
        return isPt ? 'Não repete' : 'Does not repeat';
    }
  })();

  return (
    <ResponsiveModal
      visible={visible}
      onClose={handleModalClose}
      maxWidth={460}
      sheetStyle={{ borderRadius: 16 }}
    >
      {manageTemplatesOpen && !editId ? (
        <QuickTemplatesManagePanel
          focusedTemplateId={focusedTemplateId}
          onClose={handleCloseManageTemplates}
          onPrefillTemplate={handlePrefillTemplate}
        />
      ) : (
        <>
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
              {editId ? (isPt ? 'Editar' : 'Edit') : isPt ? 'Adicionar' : 'Add'}
            </Text>
            <View style={styles.headerRight}>
              {editId && initialData && !isEditLoading && (
                <Pressable
                  onPress={() => {
                    void handleDuplicate();
                  }}
                  hitSlop={8}
                  style={styles.iconBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t('form.duplicate')}
                >
                  <Copy size={18} color={colors.textSecondary} />
                </Pressable>
              )}
              {editId && !isEditLoading && (
                <Pressable
                  onPress={handleDelete}
                  hitSlop={8}
                  style={styles.iconBtn}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.delete')}
                >
                  <Trash2 size={18} color={isDark ? colors.redDark : colors.red} />
                </Pressable>
              )}
              <Pressable
                onPress={onClose}
                hitSlop={8}
                style={styles.iconBtn}
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
              >
                <X size={20} color={colors.textPrimary} />
              </Pressable>
            </View>
          </View>

          {isEditLoading ? (
            <View style={styles.loadingWrap}>
              <ActivityIndicator size="large" color={colors.textPrimary} />
            </View>
          ) : (
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {/* Amount Input */}
            <View style={[styles.amountBox, { borderBottomColor: colors.border }]}>
              <Text style={[styles.currencyPrefix, { color: colors.textMuted }]}>R$</Text>
              <TextInput
                autoFocus={!editId}
                accessibilityLabel={t('forms_mod_amount_input_a11y')}
                value={formatAmountDigits(amount, language)}
                onChangeText={handleAmountChange}
                keyboardType="numeric"
                returnKeyType="done"
                onSubmitEditing={() => {
                  if (amount > 0) handleSubmit();
                }}
                maxLength={14}
                placeholder="0,00"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.amountInput,
                  { color: amount > 0 ? colors.textPrimary : colors.textMuted },
                  Platform.OS === 'web'
                    ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                    : null,
                ]}
              />
            </View>

            {/* 1-Tap 5-Pill Type Bar */}
            <View style={styles.typeBar}>
              {TYPE_ORDER.map((k) => {
                const m = TYPE_META[k];
                const active = type === k;
                const pillColor = getTypeColor(k, colors, isDark);
                const pillInk = getContrastOnHex(pillColor);
                return (
                  <Pressable
                    key={k}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setType(k);
                      if (openSection === 'card' && k !== 'credit') {
                        setOpenSection(null);
                      }
                    }}
                    style={({ pressed }) => [
                      styles.typePill,
                      {
                        backgroundColor: active ? pillColor : colors.surface,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <AppIcon name={m.icon} size={15} variant={active ? 'ring' : 'badge'} />
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.typePillText,
                        { color: active ? pillInk : colors.textPrimary },
                      ]}
                    >
                      {isPt ? m.shortPt : m.shortEn}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Pinned Quick Templates (Add mode) */}
            {!editId && (
              <QuickTemplatesStrip
                dateYmd={toDateKey(pickerDate)}
                active={visible}
                parentBusyRef={busyRef}
                onQuickLogged={onClose}
                onPrefillTemplate={handlePrefillTemplate}
                onOpenManage={handleOpenManageTemplates}
              />
            )}

        {/* Recent Presets (Add mode, empty form) */}
        {!editId && recentPresets.length > 0 && amount === 0 && !description && (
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
                  style={({ pressed }) => [
                    styles.presetChip,
                    {
                      backgroundColor: colors.surface,
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <AppIcon name={TYPE_META[preset.type].icon} size={14} />
                  <Text
                    numberOfLines={1}
                    style={[styles.presetDesc, { color: colors.textPrimary }]}
                  >
                    {preset.description}
                  </Text>
                  <Text style={[styles.presetAmount, { color: colors.textSecondary }]}>
                    {formatMoney(preset.amount, language)}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>
          </View>
        )}

        {/* Description */}
        <TextInput
          value={description}
          onChangeText={setDescription}
          maxLength={80}
          returnKeyType="done"
          onFocus={() => setDescFocused(true)}
          onBlur={() => setDescFocused(false)}
          onSubmitEditing={() => {
            if (amount > 0) handleSubmit();
          }}
          placeholder={isPt ? 'Descrição (opcional)' : 'Description (optional)'}
          placeholderTextColor={colors.textMuted}
          style={[
            styles.descInput,
            {
              color: colors.textPrimary,
              backgroundColor: colors.surface,
              borderColor: descFocused ? colors.brandText : 'transparent',
            },
            Platform.OS === 'web'
              ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
              : null,
          ]}
        />

        {/* Compact Receipt / SMS Paste Helper & Vision Upload (Add mode only) */}
        {!editId && (
          <View style={styles.pasteWrap}>
            <View style={styles.pasteActionsRow}>
              <Pressable
                onPress={() => setPasteOpen((prev) => !prev)}
                accessibilityRole="button"
                hitSlop={8}
                style={({ pressed }) => [
                  styles.pasteToggle,
                  { borderColor: colors.border, backgroundColor: colors.surface, opacity: pressed ? 0.8 : 1 },
                ]}
              >
                <ClipboardPaste size={15} color={colors.brandText} />
                <Text style={[styles.pasteToggleText, { color: colors.textSecondary }]}>
                  {t('form.paste_receipt_toggle')}
                </Text>
              </Pressable>
              <ReceiptImageUploadButton
                compact
                defaultType={type}
                tags={tags}
                creditCards={cards}
                onExtracted={handleApplyVisionReceipt}
              />
            </View>
            {visionItems.length >= 2 && (
              <ReceiptBatchPicker
                items={visionItems}
                selectedIndex={selectedVisionIdx}
                onSelect={applyVisionItem}
                onClose={() => {
                  setVisionItems([]);
                  setSelectedVisionIdx(0);
                }}
              />
            )}
            {pasteOpen && (
              <View style={[styles.pasteBox, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                <TextInput
                  value={pasteText}
                  onChangeText={setPasteText}
                  multiline
                  numberOfLines={2}
                  placeholder={t('telegram.paste_placeholder')}
                  placeholderTextColor={colors.textMuted}
                  style={[styles.pasteBoxInput, { color: colors.textPrimary }]}
                />
                {parsedReceipt && (
                  <Pressable
                    onPress={handleApplyPastedReceipt}
                    style={({ pressed }) => [
                      styles.pasteApplyBtn,
                      { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                    ]}
                  >
                    <Text style={[styles.pasteApplyText, { color: colors.brandOn }]}>
                      {`${t('form.paste_receipt_apply')} · ${parsedReceipt.description} (${formatMoney(parsedReceipt.amount, language)})`}
                    </Text>
                  </Pressable>
                )}
              </View>
            )}
          </View>
        )}

        {/* Credit Card Selector (only for `credit`) */}
        {type === 'credit' && (
          <>
            <Pressable
              onPress={() => toggleSection('card')}
              style={[styles.fieldRow, { backgroundColor: colors.surface }]}
            >
              <View style={[styles.fieldLeft, styles.fieldLeftFlex]}>
                <CardIcon
                  size={16}
                  color={selectedCard?.color || (isDark ? colors.purpleDark : colors.purple)}
                />
                <Text numberOfLines={1} style={[styles.fieldText, styles.flexShrinkText, { color: colors.textPrimary }]}>
                  {selectedCard
                    ? selectedCard.name
                    : isPt
                      ? 'escolha um cartão'
                      : 'choose a card'}
                </Text>
              </View>
              <ChevronDown size={16} color={colors.textSecondary} />
            </Pressable>

            {openSection === 'card' && (
              <View style={[styles.dropdownCard, { borderColor: colors.border, backgroundColor: colors.cardBg }]}>
                <Pressable
                  onPress={() => {
                    setCardId('');
                    setOpenSection(null);
                  }}
                  style={styles.dropdownItem}
                >
                  <Text style={[styles.dropdownItemText, { color: colors.textSecondary }]}>
                    {isPt ? 'sem cartão' : 'no card'}
                  </Text>
                  {!cardId && <Check size={15} color={colors.brandText} />}
                </Pressable>

                {cards.map((c) => (
                  <Pressable
                    key={c.id}
                    onPress={() => {
                      setCardId(c.id);
                      setOpenSection(null);
                    }}
                    style={styles.dropdownItem}
                  >
                    <View style={[styles.fieldLeft, styles.fieldLeftFlex]}>
                      <View
                        style={[
                          styles.cardDot,
                          {
                            backgroundColor:
                              c.color || (isDark ? colors.purpleDark : colors.purple),
                          },
                        ]}
                      />
                      <Text numberOfLines={1} style={[styles.dropdownItemText, styles.flexShrinkText, { color: colors.textPrimary }]}>
                        {c.name}
                      </Text>
                    </View>
                    {cardId === c.id && <Check size={15} color={colors.brandText} />}
                  </Pressable>
                ))}

                <View style={[styles.quickCardRow, { borderTopColor: colors.border }]}>
                  <TextInput
                    value={newCardName}
                    onChangeText={setNewCardName}
                    placeholder={isPt ? '+ novo cartão...' : '+ new card...'}
                    placeholderTextColor={colors.textMuted}
                    style={[styles.quickCardInput, { color: colors.textPrimary }]}
                  />
                  {newCardName.trim().length > 0 && (
                    <Pressable
                      onPress={handleQuickAddCard}
                      hitSlop={9}
                      accessibilityRole="button"
                      accessibilityLabel={isPt ? 'Adicionar cartão' : 'Add card'}
                      style={[styles.quickCardBtn, { backgroundColor: colors.brand }]}
                    >
                      <Plus size={14} color={colors.brandOn} />
                    </Pressable>
                  )}
                </View>
              </View>
            )}
          </>
        )}

        {/* Date Selector + Inline Calendar */}
        <Pressable
          onPress={() => toggleSection('date')}
          style={[styles.fieldRow, { backgroundColor: colors.surface }]}
        >
          <View style={styles.fieldLeft}>
            <Calendar size={16} color={colors.textSecondary} />
            <Text style={[styles.fieldText, { color: colors.textPrimary }]}>
              {format(pickerDate, 'dd/MM/yy')}
            </Text>
          </View>
          <ChevronDown size={16} color={colors.textSecondary} />
        </Pressable>

        {openSection === 'date' && (
          <CalendarPicker
            selectedDate={pickerDate}
            onSelectDate={(d) => {
              setPickerDate(toLocalNoonDate(d));
              setOpenSection(null);
            }}
          />
        )}

        {/* Repeat / Installment Selector */}
        {editId && initialData?.installmentGroupId ? (
          <View
            style={[
              styles.fieldRow,
              { backgroundColor: colors.surface, opacity: 0.9 },
            ]}
          >
            <View style={[styles.fieldLeft, styles.fieldLeftFlex]}>
              <Layers size={16} color={colors.brandText} />
              <Text numberOfLines={1} style={[styles.fieldText, styles.flexShrinkText, { color: colors.textPrimary }]}>
                {interpolate(t('installment.badge_of'), {
                  index: initialData.installmentIndex ?? 1,
                  total: initialData.installmentTotal ?? 1,
                })}
              </Text>
            </View>
          </View>
        ) : (
          <Pressable
            onPress={() => toggleSection('repeat')}
            style={[styles.fieldRow, { backgroundColor: colors.surface }]}
          >
            <View style={[styles.fieldLeft, styles.fieldLeftFlex]}>
              {repeatKind === 'installment' ? (
                <Layers size={16} color={colors.brandText} />
              ) : (
                <RotateCw size={16} color={colors.textSecondary} />
              )}
              <Text numberOfLines={1} style={[styles.fieldText, styles.flexShrinkText, { color: colors.textPrimary }]}>{repeatLabel}</Text>
            </View>
            <ChevronDown size={16} color={colors.textSecondary} />
          </Pressable>
        )}

        {openSection === 'repeat' && (
          <View style={[styles.dropdownCard, { borderColor: colors.border, backgroundColor: colors.cardBg }]}>
            <Text style={[styles.dropdownHeader, { color: colors.textMuted }]}>
              {isPt ? 'repetir' : 'repeat'}
            </Text>
            {(
              [
                { k: 'none', pt: 'não repete', en: 'does not repeat', subPt: '', subEn: '' },
                ...(!editId
                  ? [
                      {
                        k: 'installment',
                        pt: 'parcelado',
                        en: 'installments',
                        subPt: 'divide o valor pelo número de parcelas',
                        subEn: 'splits value across monthly installments',
                      },
                    ]
                  : []),
                {
                  k: 'monthly',
                  pt: 'mensalmente',
                  en: 'monthly',
                  subPt: 'repete o mesmo valor mensalmente',
                  subEn: 'repeats monthly',
                },
                {
                  k: 'weekly',
                  pt: 'semanalmente',
                  en: 'weekly',
                  subPt: 'repete o mesmo valor semanalmente',
                  subEn: 'repeats weekly',
                },
                {
                  k: 'daily',
                  pt: 'diariamente',
                  en: 'daily',
                  subPt: 'repete o mesmo valor diariamente',
                  subEn: 'repeats daily',
                },
                {
                  k: 'yearly',
                  pt: 'anualmente',
                  en: 'yearly',
                  subPt: 'repete o mesmo valor anualmente',
                  subEn: 'repeats yearly',
                },
              ] as { k: RepeatKind; pt: string; en: string; subPt: string; subEn: string }[]
            ).map((opt) => (
              <Pressable
                key={opt.k}
                onPress={() => {
                  setRepeatKind(opt.k);
                  setOpenSection(null);
                }}
                style={styles.dropdownItem}
              >
                <View style={{ flex: 1 }}>
                  <Text style={[styles.dropdownItemText, { color: colors.textPrimary }]}>
                    {isPt ? opt.pt : opt.en}
                  </Text>
                  {(isPt ? opt.subPt : opt.subEn) ? (
                    <Text style={[styles.dropdownSub, { color: colors.textMuted }]}>
                      {isPt ? opt.subPt : opt.subEn}
                    </Text>
                  ) : null}
                </View>
                {repeatKind === opt.k && <Check size={15} color={colors.brandText} />}
              </Pressable>
            ))}
          </View>
        )}

        {/* Sub-control for Installments (`parcelado`) */}
        {repeatKind === 'installment' && !editId && (
          <View style={[styles.subBox, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={styles.modePillsRow}>
              <Pressable
                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                onPress={() => setInstallmentMode('total')}
                style={[
                  styles.modePill,
                  installmentMode === 'total' && { backgroundColor: colors.cardBg },
                ]}
              >
                <Text style={[styles.modePillText, { color: colors.textPrimary }]}>
                  {isPt ? 'valor total' : 'total value'}
                </Text>
              </Pressable>
              <Pressable
                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                onPress={() => setInstallmentMode('per_installment')}
                style={[
                  styles.modePill,
                  installmentMode === 'per_installment' && { backgroundColor: colors.cardBg },
                ]}
              >
                <Text style={[styles.modePillText, { color: colors.textPrimary }]}>
                  {isPt ? 'valor da parcela' : 'per installment'}
                </Text>
              </Pressable>
            </View>

            <View style={styles.stepperRow}>
              <Pressable
                onPress={() => setInstallmentCount((c) => Math.max(2, c - 1))}
                style={[styles.stepBtn, { borderColor: colors.border }]}
              >
                <Minus size={14} color={colors.textPrimary} />
              </Pressable>
              <Text numberOfLines={1} style={[styles.stepperLabel, { color: colors.textPrimary }]}>
                {installmentCount} {isPt ? 'de' : 'of'}{' '}
                {formatMoney(installmentPreview.perInstallment, language)}
              </Text>
              <Pressable
                onPress={() => setInstallmentCount((c) => Math.min(60, c + 1))}
                style={[styles.stepBtn, { borderColor: colors.border }]}
              >
                <Plus size={14} color={colors.textPrimary} />
              </Pressable>
            </View>
          </View>
        )}

        {/* Sub-control for Recurrence (`até quando`) */}
        {(repeatKind === 'monthly' ||
          repeatKind === 'weekly' ||
          repeatKind === 'daily' ||
          repeatKind === 'yearly') && (
          <View style={[styles.subBox, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={styles.modePillsRow}>
              <Pressable
                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                onPress={() => setRepeatIndefinite(true)}
                style={[
                  styles.modePill,
                  repeatIndefinite && { backgroundColor: colors.cardBg },
                ]}
              >
                <Text style={[styles.modePillText, { color: colors.textPrimary }]}>
                  {isPt ? 'Sem data final' : 'Ongoing'}
                </Text>
              </Pressable>
              <Pressable
                hitSlop={{ top: 4, bottom: 4, left: 2, right: 2 }}
                onPress={() => setRepeatIndefinite(false)}
                style={[
                  styles.modePill,
                  !repeatIndefinite && { backgroundColor: colors.cardBg },
                ]}
              >
                <Text style={[styles.modePillText, { color: colors.textPrimary }]}>
                  {isPt ? 'número de vezes' : 'number of times'}
                </Text>
              </Pressable>
            </View>

            {!repeatIndefinite && (
              <View style={styles.stepperRow}>
                <Pressable
                  onPress={() => setRepeatCount((c) => Math.max(2, c - 1))}
                  style={[styles.stepBtn, { borderColor: colors.border }]}
                >
                  <Minus size={14} color={colors.textPrimary} />
                </Pressable>
                <Text numberOfLines={1} style={[styles.stepperLabel, { color: colors.textPrimary }]}>
                  {repeatCount}x
                </Text>
                <Pressable
                  onPress={() => setRepeatCount((c) => Math.min(120, c + 1))}
                  style={[styles.stepBtn, { borderColor: colors.border }]}
                >
                  <Plus size={14} color={colors.textPrimary} />
                </Pressable>
              </View>
            )}
          </View>
        )}

        {/* Tags Selector */}
        <Pressable
          onPress={() => toggleSection('tags')}
          style={[styles.fieldRow, { backgroundColor: colors.surface }]}
        >
          <View style={[styles.fieldLeft, styles.fieldLeftFlex]}>
            {selectedTag ? (
              <TagTrapezoid color={selectedTag.color || '#ADE695'} size={14} />
            ) : (
              <TagIcon size={16} color={colors.textSecondary} />
            )}
            <Text style={[styles.fieldText, { color: colors.textPrimary }]} numberOfLines={1}>
              {selectedTag ? selectedTag.name : 'Tags'}
            </Text>
            {!tagId && autoMatchedTag && (
              <View
                style={[
                  styles.autoTagBadge,
                  { backgroundColor: colors.cardBg },
                ]}
              >
                <TagTrapezoid color={autoMatchedTag.color || '#ADE695'} size={10} />
                <Text
                  numberOfLines={1}
                  style={[styles.autoTagBadgeText, { color: colors.textSecondary }]}
                >
                  {`${t('form.auto_tag_preview')}: ${autoMatchedTag.name}`}
                </Text>
              </View>
            )}
          </View>
          <ChevronDown size={16} color={colors.textSecondary} />
        </Pressable>

        {openSection === 'tags' && (
          <View style={[styles.dropdownCard, { borderColor: colors.border, backgroundColor: colors.cardBg }]}>
            <TextInput
              value={tagSearch}
              onChangeText={setTagSearch}
              placeholder={isPt ? 'filtrar tags' : 'filter tags'}
              placeholderTextColor={colors.textMuted}
              style={[
                styles.tagFilterInput,
                { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
              ]}
            />
            <Pressable
              onPress={() => {
                setTagId('');
                setOpenSection(null);
              }}
              style={styles.dropdownItem}
            >
              <Text style={[styles.dropdownItemText, { color: colors.textSecondary }]}>
                {isPt ? 'sem tag' : 'no tag'}
              </Text>
              {!tagId && <Check size={15} color={colors.brandText} />}
            </Pressable>
            {filteredTags.map((tg) => (
              <Pressable
                key={tg.id}
                onPress={() => {
                  setTagId(tg.id);
                  setOpenSection(null);
                }}
                style={styles.dropdownItem}
              >
                <View style={[styles.fieldLeft, styles.fieldLeftFlex]}>
                  <TagTrapezoid color={tg.color || '#ADE695'} size={14} />
                  <Text numberOfLines={1} style={[styles.dropdownItemText, styles.flexShrinkText, { color: colors.textPrimary }]}>
                    {tg.name}
                  </Text>
                </View>
                {tagId === tg.id && <Check size={15} color={colors.brandText} />}
              </Pressable>
            ))}
          </View>
        )}

        <BillSplitSection totalAmount={amount} split={split} variant="card" />

        <Pressable
          onPress={handleSubmit}
          style={({ pressed }) => [
            styles.submitBtn,
            { backgroundColor: typeColor, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={[styles.submitBtnText, { color: getContrastOnHex(typeColor) }]}>
            {editId
              ? isPt
                ? 'salvar alterações'
                : 'save changes'
              : isPt
                ? meta.ctaPt
                : meta.ctaEn}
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
            <Bookmark size={15} color={colors.textSecondary} />
            <Text style={[styles.pinBtnText, { color: colors.textSecondary }]}>
              {t('quick_tpl.pin_btn')}
            </Text>
          </Pressable>
        )}
      </ScrollView>
      )}
        </>
      )}
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: { fontSize: 16, fontWeight: '700' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconBtn: {
    minWidth: 28,
    minHeight: 28,
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingWrap: {
    paddingVertical: 64,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: { padding: 20, gap: 10 },
  amountBox: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    paddingVertical: 10,
    marginBottom: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  currencyPrefix: { fontSize: 18, fontWeight: '700' },
  amountInput: {
    fontSize: 32,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
    minWidth: 120,
    flexShrink: 1,
  },
  typeBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    columnGap: 5,
    rowGap: 8,
    paddingVertical: 2,
    width: '100%',
  },
  typePill: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 8,
  },
  typePillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  presetsSection: {
    gap: 6,
  },
  presetsLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  presetsContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  presetChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    maxWidth: 210,
  },
  presetDesc: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  presetAmount: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  autoTagBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    flexShrink: 1,
  },
  autoTagBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    flexShrink: 1,
  },
  fieldRow: {
    height: 44,
    borderRadius: 10,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  fieldLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fieldLeftFlex: { flex: 1, minWidth: 0 },
  flexShrinkText: { flexShrink: 1 },
  fieldText: { fontSize: 14, fontWeight: '600' },
  descInput: {
    height: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  dropdownCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 8,
    gap: 2,
  },
  dropdownHeader: {
    fontSize: 11,
    fontWeight: '700',
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  dropdownItem: {
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  dropdownItemText: { fontSize: 14, fontWeight: '600' },
  dropdownSub: { fontSize: 11, marginTop: 1 },
  cardDot: { width: 10, height: 10, borderRadius: 5 },
  quickCardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 4,
    paddingTop: 6,
    paddingHorizontal: 6,
    gap: 6,
  },
  quickCardInput: { flex: 1, height: 34, fontSize: 13 },
  quickCardBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
  },
  subBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 10,
    gap: 10,
  },
  modePillsRow: { flexDirection: 'row', gap: 6 },
  modePill: {
    flex: 1,
    minHeight: 36,
    paddingVertical: 6,
    paddingHorizontal: 4,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modePillText: { fontSize: 12, fontWeight: '700', textAlign: 'center' },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    gap: 8,
  },
  stepBtn: {
    width: 44,
    height: 44,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperLabel: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
    textAlign: 'center',
  },
  tagFilterInput: {
    height: 36,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    fontSize: 13,
    marginBottom: 4,
  },
  submitBtn: {
    marginTop: 6,
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnText: { fontSize: 15, fontWeight: '700' },
  pinBtn: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  pinBtnText: { fontSize: 13, fontWeight: '600' },
  pasteWrap: { gap: 8 },
  pasteActionsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-start',
    gap: 8,
  },
  pasteToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
    minHeight: 44,
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pasteToggleText: { fontSize: 13, fontWeight: '600' },
  pasteBox: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 8,
    gap: 8,
  },
  pasteBoxInput: {
    fontSize: 12.5,
    minHeight: 48,
    textAlignVertical: 'top',
  },
  pasteApplyBtn: {
    minHeight: 44,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pasteApplyText: { fontSize: 12, fontWeight: '700', textAlign: 'center' },
});
