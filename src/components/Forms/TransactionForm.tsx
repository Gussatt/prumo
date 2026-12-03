import React, { useState, useEffect, useMemo, useCallback } from 'react';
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
import { appAlert } from '../ui/AppAlertHost';
import {
  ChevronDown,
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
} from 'lucide-react-native';
import { useSQL, type Transaction, type Tag, type CreditCard } from '../../db/db';
import { format } from 'date-fns';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { AppIcon, AppIconName } from '../AppIcon';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { CalendarPicker } from './CalendarPicker';
import { formatAmountDigits, formatCurrency } from '../../utils/format';
import { toLocalNoonDate } from '../../utils/dateKey';
import {
  calculateInstallmentPreview,
  type InstallmentAmountMode,
} from '../../utils/installments';
import type { InstallmentSubmission } from '../../hooks/useTransaction';

type TransactionType = 'income' | 'expense' | 'daily' | 'savings' | 'credit';

interface Props {
  initialData?: Partial<Transaction>;
  tags: Tag[];
  onSubmit: (data: Partial<Transaction>, installments?: InstallmentSubmission) => void;
  onDelete?: () => void;
}

const TYPE_OPTIONS: { type: TransactionType; labelKey: string; iconName: AppIconName }[] = [
  { type: 'income', labelKey: 'type.income', iconName: 'entradas' },
  { type: 'expense', labelKey: 'type.expense', iconName: 'saidas' },
  { type: 'daily', labelKey: 'type.daily', iconName: 'diario' },
  { type: 'savings', labelKey: 'type.savings', iconName: 'economia' },
  { type: 'credit', labelKey: 'type.credit', iconName: 'cartao' },
];

const ModalHeader = ({ title, onClose }: { title: string; onClose: () => void }) => {
  const { colors } = useAppTheme();
  return (
    <View style={styles.modalHeader}>
      <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>{title}</Text>
      <Pressable onPress={onClose} style={styles.modalCloseBtn} hitSlop={8}>
        <X size={24} color={colors.textPrimary} />
      </Pressable>
    </View>
  );
};

export const TransactionForm: React.FC<Props> = ({ initialData, tags, onSubmit, onDelete }) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();

  const cards = useSQL<CreditCard>(
    'SELECT * FROM credit_cards WHERE deleted_at IS NULL ORDER BY name ASC'
  );

  const [formData, setFormData] = useState<Partial<Transaction>>({
    type: 'expense',
    amount: 0,
    description: '',
    date: new Date().toISOString(),
    isRecurring: false,
    recurringFrequency: 'monthly',
    recurringIndefinite: true,
    recurringCount: 2,
    tagId: '',
    ...initialData,
  });
  const [cardId, setCardId] = useState<string>(initialData?.cardId || '');

  const [activeModal, setActiveModal] = useState<
    'type' | 'card' | 'date' | 'repeat' | 'tags' | 'until' | null
  >(null);
  const [pickerDate, setPickerDate] = useState(() =>
    initialData?.date ? toLocalNoonDate(initialData.date) : toLocalNoonDate(new Date())
  );
  const [isInstallment, setIsInstallment] = useState(false);
  const [installmentCount, setInstallmentCount] = useState(2);
  const [installmentMode, setInstallmentMode] = useState<InstallmentAmountMode>('total');

  const canUseInstallments =
    !initialData?.id && (formData.type === 'credit' || formData.type === 'expense');

  const installmentPreview = useMemo(
    () => calculateInstallmentPreview(formData.amount || 0, installmentCount, installmentMode),
    [formData.amount, installmentCount, installmentMode]
  );

  useEffect(() => {
    if (initialData?.id) {
      setFormData((prev) => ({ ...prev, ...initialData }));
      setCardId(initialData.cardId || '');
      if (initialData.date) {
        setPickerDate(toLocalNoonDate(initialData.date));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialData?.id]);

  const handleSubmit = useCallback(() => {
    if (!formData.amount || formData.amount <= 0) {
      appAlert(t('common.error'), t('tx.amount_required'));
      return;
    }
    const installments =
      canUseInstallments && isInstallment
        ? { count: installmentCount, mode: installmentMode }
        : undefined;
    onSubmit(
      {
        ...formData,
        cardId: formData.type === 'credit' ? cardId || null : null,
        date: pickerDate.toISOString(),
      },
      installments
    );
  }, [
    formData,
    cardId,
    pickerDate,
    onSubmit,
    t,
    canUseInstallments,
    isInstallment,
    installmentCount,
    installmentMode,
  ]);

  const handleAmountChange = useCallback((text: string) => {
    const cleanValue = text.replace(/\D/g, '');
    const numericValue = parseInt(cleanValue || '0', 10) / 100;
    setFormData((prev) => ({ ...prev, amount: numericValue }));
  }, []);

  const selectedType = useMemo(
    () => TYPE_OPTIONS.find((opt) => opt.type === formData.type) || TYPE_OPTIONS[1],
    [formData.type]
  );

  const repeatLabel = useMemo(() => {
    if (!formData.isRecurring) return t('form.no_repeat');
    switch (formData.recurringFrequency) {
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
  }, [formData.isRecurring, formData.recurringFrequency, t]);

  const untilLabel = useMemo(() => {
    if (formData.recurringIndefinite !== false) return t('form.indefinite');
    return `${t('form.repetitions')}: ${formData.recurringCount || 2}`;
  }, [formData.recurringIndefinite, formData.recurringCount, t]);

  const selectedTag = useMemo(
    () => (formData.tagId ? tags.find((tag) => tag.id === formData.tagId) : undefined),
    [formData.tagId, tags]
  );

  const selectedCard = useMemo(
    () => (cardId ? cards.find((c) => c.id === cardId) : undefined),
    [cardId, cards]
  );

  const handleDateSelect = useCallback((date: Date) => {
    setPickerDate(toLocalNoonDate(date));
    setActiveModal(null);
  }, []);

  const isAmountValid = (formData.amount || 0) > 0;

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
        <View style={styles.amountHeader}>
          <View style={styles.amountRow}>
            <Text style={[styles.currency, { color: colors.textPrimary }]}>R$</Text>
            <TextInput
              autoFocus={!initialData?.id}
              keyboardType="numeric"
              value={formatAmountDigits(formData.amount || 0, language)}
              onChangeText={handleAmountChange}
              style={[
                styles.amountInput,
                { color: (formData.amount || 0) === 0 ? colors.textSecondary : colors.textPrimary },
              ]}
            />
          </View>
          {(formData.amount || 0) > 0 && (
            <Pressable
              onPress={() => setFormData((prev) => ({ ...prev, amount: 0 }))}
              style={styles.clearBtn}
              hitSlop={8}
            >
              <X size={28} color={colors.textSecondary} />
            </Pressable>
          )}
        </View>

        <View style={styles.formList}>
          <Pressable
            onPress={() => setActiveModal('type')}
            style={[styles.row, { borderBottomColor: colors.border }]}
          >
            <View style={[styles.iconCircle, { backgroundColor: colors.surface }]}>
              <AppIcon name={selectedType.iconName} size={24} />
            </View>
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
              {t(selectedType.labelKey)}
            </Text>
            <ChevronDown size={20} color={colors.textSecondary} />
          </Pressable>

          <View style={[styles.row, { borderBottomColor: colors.border }]}>
            <Pencil size={24} color={colors.textSecondary} />
            <TextInput
              placeholder={t('form.description')}
              placeholderTextColor={colors.textSecondary}
              value={formData.description}
              onChangeText={(text) => setFormData((prev) => ({ ...prev, description: text }))}
              style={[styles.input, { color: colors.textPrimary }]}
            />
          </View>

          {formData.type === 'credit' && (
            <Pressable
              onPress={() => setActiveModal('card')}
              style={[styles.row, { borderBottomColor: colors.border }]}
            >
              <CardIcon size={24} color={selectedCard?.color || colors.purple} />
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
            style={[styles.row, { borderBottomColor: colors.border }]}
          >
            <Calendar size={24} color={colors.textSecondary} />
            <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>{t('form.date')}</Text>
            <Text style={[styles.rowValue, { color: colors.textSecondary }]}>
              {format(pickerDate, 'dd/MM/yyyy')}
            </Text>
            <ChevronDown size={20} color={colors.textSecondary} />
          </Pressable>

          {canUseInstallments && (
            <View style={[styles.installmentBlock, { borderBottomColor: colors.border }]}>
              <Pressable
                onPress={() => {
                  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                  const next = !isInstallment;
                  setIsInstallment(next);
                  if (next) {
                    setFormData((prev) => ({ ...prev, isRecurring: false }));
                  }
                }}
                style={styles.installmentHeader}
              >
                <Layers size={24} color={isInstallment ? colors.purple : colors.textSecondary} />
                <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                  {t('installment.toggle')}
                </Text>
                <View
                  style={[
                    styles.pillToggle,
                    {
                      backgroundColor: isInstallment ? colors.purple : colors.surface,
                      borderColor: isInstallment ? colors.purple : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: '700',
                      color: isInstallment ? '#FFFFFF' : colors.textSecondary,
                    }}
                  >
                    {isInstallment ? `${installmentCount}x` : t('installment.off')}
                  </Text>
                </View>
              </Pressable>

              {isInstallment && (
                <View style={styles.installmentBody}>
                  <View style={styles.presetRow}>
                    {[2, 3, 6, 10, 12].map((preset) => (
                      <Pressable
                        key={preset}
                        onPress={() => setInstallmentCount(preset)}
                        style={[
                          styles.presetChip,
                          {
                            backgroundColor:
                              installmentCount === preset ? colors.brand : colors.surface,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={{
                            fontSize: 13,
                            fontWeight: '700',
                            color:
                              installmentCount === preset
                                ? colors.brandOn
                                : colors.textPrimary,
                          }}
                        >
                          {preset}x
                        </Text>
                      </Pressable>
                    ))}
                    <View style={[styles.miniStepper, { borderColor: colors.border }]}>
                      <Pressable
                        hitSlop={6}
                        onPress={() => setInstallmentCount((c) => Math.max(2, c - 1))}
                      >
                        <Minus size={16} color={colors.textPrimary} />
                      </Pressable>
                      <Text style={[styles.miniStepperText, { color: colors.textPrimary }]}>
                        {installmentCount}
                      </Text>
                      <Pressable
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
                      return (
                        <Pressable
                          key={mode}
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
                            {mode === 'total'
                              ? t('installment.mode_total')
                              : t('installment.mode_per')}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  <Text style={[styles.installmentPreview, { color: colors.textSecondary }]}>
                    {`${installmentPreview.count}x ${formatCurrency(
                      installmentPreview.perInstallment,
                      language
                    )} · ${t('installment.total')}: ${formatCurrency(
                      installmentPreview.totalAmount,
                      language
                    )}`}
                  </Text>
                </View>
              )}
            </View>
          )}

          {!isInstallment && (
            <Pressable
              onPress={() => setActiveModal('repeat')}
              style={[styles.row, { borderBottomColor: colors.border }]}
            >
              <RotateCw size={24} color={colors.textSecondary} />
              <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>{repeatLabel}</Text>
              <ChevronDown size={20} color={colors.textSecondary} />
            </Pressable>
          )}

          {formData.isRecurring && (
            <View style={[styles.recurrenceRow, { borderBottomColor: colors.border }]}>
              <Pressable onPress={() => setActiveModal('until')} style={styles.recurrenceLeft}>
                <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>{untilLabel}</Text>
                <ChevronDown size={20} color={colors.textSecondary} />
              </Pressable>
              {formData.recurringIndefinite === false && (
                <View style={[styles.counter, { borderLeftColor: colors.border }]}>
                  <Pressable
                    hitSlop={8}
                    onPress={() =>
                      setFormData((prev) => ({
                        ...prev,
                        recurringCount: Math.max(2, (prev.recurringCount || 2) - 1),
                      }))
                    }
                  >
                    <Minus size={20} color={colors.textSecondary} />
                  </Pressable>
                  <Text style={[styles.counterText, { color: colors.textPrimary }]}>
                    {formData.recurringCount || 2}
                  </Text>
                  <Pressable
                    hitSlop={8}
                    onPress={() =>
                      setFormData((prev) => ({
                        ...prev,
                        recurringCount: (prev.recurringCount || 2) + 1,
                      }))
                    }
                  >
                    <Plus size={20} color={colors.textPrimary} />
                  </Pressable>
                </View>
              )}
            </View>
          )}

          <Pressable
            onPress={() => setActiveModal('tags')}
            style={[styles.row, { borderBottomColor: colors.border }]}
          >
            {selectedTag ? (
              <TagTrapezoid color={selectedTag.color || '#E0E0E0'} size={18} />
            ) : (
              <Square size={24} color={colors.textSecondary} />
            )}
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowLabel, { color: colors.textPrimary }]}>
                {selectedTag ? selectedTag.name : t('form.tags')}
              </Text>
              {!selectedTag && (
                <Text style={[styles.hintText, { color: colors.textSecondary }]}>
                  {t('form.auto_tag_hint')}
                </Text>
              )}
            </View>
            <ChevronDown size={20} color={colors.textSecondary} />
          </Pressable>
        </View>

        <View style={styles.footer}>
          <Pressable
            onPress={handleSubmit}
            style={({ pressed }) => [
              styles.submitBtn,
              {
                backgroundColor: isAmountValid ? colors.brand : colors.surface,
                borderWidth: isAmountValid ? 0 : 1,
                borderColor: colors.border,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.submitText,
                { color: isAmountValid ? colors.brandOn : colors.textPrimary },
              ]}
            >
              {initialData?.id
                ? t('form.save')
                : `${t('form.add_prefix')} ${t(selectedType.labelKey).toLowerCase()}`}
            </Text>
          </Pressable>
          {onDelete && (
            <Pressable onPress={onDelete} style={styles.deleteBtn}>
              <Text style={styles.deleteText}>{t('form.delete')}</Text>
            </Pressable>
          )}
        </View>
      </ScrollView>

      {/* TYPE MODAL */}
      <ResponsiveModal
        visible={activeModal === 'type'}
        onClose={() => setActiveModal(null)}
        maxWidth={440}
      >
        <View style={styles.modalBody}>
          <ModalHeader title={t('form.change_to')} onClose={() => setActiveModal(null)} />
          {TYPE_OPTIONS.map((opt) => (
            <Pressable
              key={opt.type}
              style={styles.modalOption}
              onPress={() => {
                setFormData((prev) => ({ ...prev, type: opt.type }));
                setActiveModal(null);
              }}
            >
              <AppIcon name={opt.iconName} size={24} />
              <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
                {t(opt.labelKey)}
              </Text>
              {formData.type === opt.type && <Check size={20} color={colors.brandText} />}
            </Pressable>
          ))}
        </View>
      </ResponsiveModal>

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
                <View style={[styles.cardDot, { backgroundColor: c.color || colors.purple }]} />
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
          <CalendarPicker selectedDate={pickerDate} onSelectDate={handleDateSelect} />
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
                ? !formData.isRecurring
                : formData.isRecurring && formData.recurringFrequency === opt.freq;
            return (
              <Pressable
                key={opt.freq}
                style={styles.modalOption}
                onPress={() => {
                  LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                  if (opt.freq === 'none') {
                    setFormData((prev) => ({ ...prev, isRecurring: false }));
                  } else {
                    setFormData((prev) => ({
                      ...prev,
                      isRecurring: true,
                      recurringFrequency: opt.freq as Transaction['recurringFrequency'],
                    }));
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
              setFormData((prev) => ({ ...prev, recurringIndefinite: true }));
              setActiveModal(null);
            }}
          >
            <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
              {t('form.indefinite')}
            </Text>
            {formData.recurringIndefinite !== false && <Check size={20} color={colors.brandText} />}
          </Pressable>
          <Pressable
            style={styles.modalOption}
            onPress={() => {
              LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
              setFormData((prev) => ({
                ...prev,
                recurringIndefinite: false,
                recurringCount: Math.max(2, prev.recurringCount || 2),
              }));
              setActiveModal(null);
            }}
          >
            <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
              {t('form.fixed_count')}
            </Text>
            {formData.recurringIndefinite === false && <Check size={20} color={colors.brandText} />}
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
                setFormData((prev) => ({ ...prev, tagId: '' }));
                setActiveModal(null);
              }}
            >
              <Square size={20} color={colors.textSecondary} />
              <Text style={[styles.modalOptionText, { color: colors.textSecondary, flex: 1 }]}>
                {t('form.no_tag')}
              </Text>
              {!formData.tagId && <Check size={20} color={colors.brandText} />}
            </Pressable>
            {tags.map((tag) => (
              <Pressable
                key={tag.id}
                style={styles.modalOption}
                onPress={() => {
                  setFormData((prev) => ({ ...prev, tagId: tag.id }));
                  setActiveModal(null);
                }}
              >
                <TagTrapezoid color={tag.color || '#E0E0E0'} size={18} />
                <Text style={[styles.modalOptionText, { color: colors.textPrimary, flex: 1 }]}>
                  {tag.name}
                </Text>
                {formData.tagId === tag.id && <Check size={20} color={colors.brandText} />}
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
  scrollContent: { padding: 20, maxWidth: 680, width: '100%', alignSelf: 'center' },
  amountHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 28,
  },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flex: 1 },
  currency: { fontSize: 24, fontWeight: 'bold' },
  amountInput: { fontSize: 44, fontWeight: 'bold', padding: 0, flex: 1 },
  clearBtn: { padding: 4 },
  formList: { gap: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 18,
    borderBottomWidth: 1,
  },
  iconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowLabel: { fontSize: 18, fontWeight: '500', flex: 1 },
  rowValue: { fontSize: 17, fontWeight: '500' },
  hintText: { fontSize: 12, marginTop: 2 },
  input: { fontSize: 18, fontWeight: '500', flex: 1 },
  recurrenceRow: { flexDirection: 'row', borderBottomWidth: 1 },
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
    borderLeftWidth: 1,
  },
  counterText: { fontSize: 18, fontWeight: 'bold' },
  footer: { paddingVertical: 36 },
  submitBtn: { width: '100%', padding: 18, borderRadius: 40, alignItems: 'center' },
  submitText: { fontSize: 18, fontWeight: 'bold' },
  deleteBtn: { width: '100%', padding: 16, marginTop: 12, alignItems: 'center' },
  deleteText: { color: '#E74C3C', fontSize: 17, fontWeight: '500' },
  modalBody: { padding: 22, paddingBottom: 28 },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 20,
  },
  modalTitle: { fontSize: 20, fontWeight: 'bold' },
  modalCloseBtn: { padding: 4 },
  modalOption: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 14 },
  modalOptionText: { fontSize: 17 },
  cardDot: { width: 12, height: 12, borderRadius: 6 },
  installmentBlock: { borderBottomWidth: 1, paddingVertical: 14 },
  installmentHeader: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 4 },
  pillToggle: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: 16, borderWidth: 1 },
  installmentBody: { marginTop: 14, gap: 12, paddingLeft: 40 },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  presetChip: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, borderWidth: 1 },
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
});
