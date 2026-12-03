import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
} from 'react-native';
import {
  Calendar,
  Check,
  ChevronDown,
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
import { db, nowIso, useSQL, type CreditCard, type Tag, type Transaction } from '../../db/db';
import { useAppTheme, type AppColors } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { appAlert } from '../ui/AppAlertHost';
import { AppIcon, type AppIconName } from '../AppIcon';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';
import { CalendarPicker } from './CalendarPicker';
import { formatAmountDigits, formatCurrency } from '../../utils/format';
import { parseDateKey, toLocalNoonDate } from '../../utils/dateKey';
import {
  calculateInstallmentPreview,
  type InstallmentAmountMode,
} from '../../utils/installments';
import { useTransaction } from '../../hooks/useTransaction';

type MovementType = Transaction['type'];
type RepeatKind = 'none' | 'installment' | 'monthly' | 'weekly' | 'daily' | 'yearly';

interface MovementModalProps {
  visible: boolean;
  onClose: () => void;
  editId?: string;
  initialType?: MovementType;
  initialDateKey?: string;
}

const TYPE_META: Record<
  MovementType,
  { pt: string; en: string; ctaPt: string; ctaEn: string; icon: AppIconName }
> = {
  income: {
    pt: 'Entrada',
    en: 'Income',
    ctaPt: 'Adicionar entrada',
    ctaEn: 'Add income',
    icon: 'entradas',
  },
  expense: {
    pt: 'Saída',
    en: 'Expense',
    ctaPt: 'Adicionar saída',
    ctaEn: 'Add expense',
    icon: 'saidas',
  },
  daily: {
    pt: 'Diário',
    en: 'Daily',
    ctaPt: 'Adicionar diário',
    ctaEn: 'Add daily',
    icon: 'diario',
  },
  savings: {
    pt: 'Economia',
    en: 'Savings',
    ctaPt: 'Adicionar economia',
    ctaEn: 'Add savings',
    icon: 'economia',
  },
  credit: {
    pt: 'Gasto com cartão',
    en: 'Credit card',
    ctaPt: 'Adicionar cartão',
    ctaEn: 'Add card expense',
    icon: 'cartao',
  },
};

function getTypeColor(type: MovementType, colors: AppColors): string {
  switch (type) {
    case 'income':
      return colors.green;
    case 'expense':
      return colors.red;
    case 'daily':
      return colors.pink;
    case 'savings':
      return colors.lightGreen;
    case 'credit':
      return colors.purple;
  }
}

function getContrastOnHex(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const toLinear = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  const r = toLinear(parseInt(clean.slice(0, 2), 16) / 255);
  const g = toLinear(parseInt(clean.slice(2, 4), 16) / 255);
  const b = toLinear(parseInt(clean.slice(4, 6), 16) / 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const whiteContrast = 1.05 / (lum + 0.05);
  const darkContrast = (lum + 0.05) / 0.05;
  return whiteContrast >= darkContrast ? '#FFFFFF' : '#111111';
}

export const MovementModal: React.FC<MovementModalProps> = ({
  visible,
  onClose,
  editId,
  initialType = 'expense',
  initialDateKey,
}) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const isPt = language === 'pt';

  const tags = useSQL<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY name ASC');
  const cards = useSQL<CreditCard>(
    'SELECT * FROM credit_cards WHERE deleted_at IS NULL ORDER BY name ASC',
  );

  const { initialData, saveTransaction, deleteTransaction } = useTransaction(
    editId,
    initialType,
    initialDateKey ?? null,
  );

  const [amount, setAmount] = useState(0);
  const [type, setType] = useState<MovementType>(initialType);
  const [description, setDescription] = useState('');
  const [pickerDate, setPickerDate] = useState<Date>(() =>
    initialDateKey ? parseDateKey(initialDateKey) : toLocalNoonDate(new Date()),
  );
  const [tagId, setTagId] = useState('');
  const [cardId, setCardId] = useState('');

  const [repeatKind, setRepeatKind] = useState<RepeatKind>('none');
  const [repeatIndefinite, setRepeatIndefinite] = useState(true);
  const [repeatCount, setRepeatCount] = useState(2);
  const [installmentCount, setInstallmentCount] = useState(2);
  const [installmentMode, setInstallmentMode] = useState<InstallmentAmountMode>('total');

  const [openSection, setOpenSection] = useState<
    null | 'type' | 'card' | 'date' | 'repeat' | 'tags'
  >(null);
  const [tagSearch, setTagSearch] = useState('');
  const [newCardName, setNewCardName] = useState('');

  useEffect(() => {
    if (!visible) return;
    setOpenSection(null);
    setTagSearch('');
    setNewCardName('');

    if (editId && initialData) {
      setAmount(Number(initialData.amount) || 0);
      setType((initialData.type as MovementType) || 'expense');
      setDescription(initialData.description || '');
      const d = initialData.date ? toLocalNoonDate(initialData.date) : toLocalNoonDate(new Date());
      setPickerDate(d);
      setTagId(initialData.tagId || '');
      setCardId(initialData.cardId || '');
      if (initialData.isRecurring) {
        const freq = initialData.recurringFrequency;
        setRepeatKind(
          freq === 'yearly'
            ? 'yearly'
            : freq === 'weekly'
              ? 'weekly'
              : freq === 'daily'
                ? 'daily'
                : 'monthly',
        );
        setRepeatIndefinite(initialData.recurringIndefinite !== false);
        setRepeatCount(initialData.recurringCount || 2);
      } else {
        setRepeatKind('none');
      }
    } else if (!editId) {
      setAmount(0);
      setType(initialType);
      setDescription('');
      const d = initialDateKey ? parseDateKey(initialDateKey) : toLocalNoonDate(new Date());
      setPickerDate(d);
      setTagId('');
      setCardId('');
      setRepeatKind('none');
      setRepeatIndefinite(true);
      setRepeatCount(2);
      setInstallmentCount(2);
      setInstallmentMode('total');
    }
  }, [visible, editId, initialData, initialType, initialDateKey]);

  const installmentPreview = useMemo(
    () => calculateInstallmentPreview(amount, installmentCount, installmentMode),
    [amount, installmentCount, installmentMode],
  );

  const selectedTag = useMemo(() => tags.find((tg) => tg.id === tagId), [tags, tagId]);
  const selectedCard = useMemo(() => cards.find((c) => c.id === cardId), [cards, cardId]);

  const filteredTags = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter((tg) => tg.name.toLowerCase().includes(q));
  }, [tags, tagSearch]);

  const handleAmountChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '');
    setAmount(parseInt(digits || '0', 10) / 100);
  };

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

  const handleSubmit = async () => {
    if (!amount || amount <= 0) {
      appAlert(t('common.error'), t('tx.amount_required'));
      return;
    }

    const isInstallment = !editId && repeatKind === 'installment';
    const isRecurring =
      repeatKind === 'monthly' ||
      repeatKind === 'weekly' ||
      repeatKind === 'daily' ||
      repeatKind === 'yearly';

    try {
      await saveTransaction(
        {
          amount,
          type,
          description: description.trim(),
          date: pickerDate.toISOString(),
          tagId: tagId || '',
          cardId: type === 'credit' ? cardId || null : null,
          isRecurring,
          recurringFrequency: isRecurring ? repeatKind : undefined,
          recurringIndefinite: isRecurring ? repeatIndefinite : true,
          recurringCount: isRecurring && !repeatIndefinite ? repeatCount : undefined,
        },
        isInstallment ? { count: installmentCount, mode: installmentMode } : undefined,
      );
      onClose();
    } catch (err) {
      appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = () => {
    if (!editId) return;
    if (initialData?.installmentGroupId) {
      appAlert(t('common.confirm'), t('installment.delete_prompt'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('installment.delete_single'),
          onPress: async () => {
            try {
              await deleteTransaction('single');
              onClose();
            } catch (err) {
              appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
            }
          },
        },
        {
          text: t('installment.delete_all'),
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteTransaction('all');
              onClose();
            } catch (err) {
              appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
            }
          },
        },
      ]);
      return;
    }

    appAlert(t('common.confirm'), t('tx.delete_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteTransaction('single');
            onClose();
          } catch (err) {
            appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
          }
        },
      },
    ]);
  };

  const meta = TYPE_META[type];
  const typeColor = getTypeColor(type, colors);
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
    <ResponsiveModal visible={visible} onClose={onClose} maxWidth={416} sheetStyle={{ borderRadius: 16 }}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
          {editId ? (isPt ? 'Editar' : 'Edit') : isPt ? 'Adicionar' : 'Add'}
        </Text>
        <View style={styles.headerRight}>
          {editId && (
            <Pressable onPress={handleDelete} hitSlop={8} style={styles.iconBtn}>
              <Trash2 size={18} color={colors.red} />
            </Pressable>
          )}
          <Pressable onPress={onClose} hitSlop={8} style={styles.iconBtn}>
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        {/* Amount Input */}
        <View style={[styles.amountBox, { borderBottomColor: colors.border }]}>
          <Text style={[styles.currencyPrefix, { color: colors.textMuted }]}>R$</Text>
          <TextInput
            value={formatAmountDigits(amount, language)}
            onChangeText={handleAmountChange}
            keyboardType="numeric"
            maxLength={14}
            placeholder="0,00"
            placeholderTextColor={colors.textGhost}
            style={[
              styles.amountInput,
              { color: amount > 0 ? colors.textPrimary : colors.textMuted },
            ]}
          />
        </View>

        {/* Type Selector (`mudar para`) */}
        <Pressable
          onPress={() => toggleSection('type')}
          style={[styles.fieldRow, { borderColor: colors.border, backgroundColor: colors.surface }]}
        >
          <View style={styles.fieldLeft}>
            <AppIcon name={meta.icon} size={18} />
            <Text style={[styles.fieldText, { color: colors.textPrimary }]}>
              {isPt ? meta.pt : meta.en}
            </Text>
          </View>
          <ChevronDown size={16} color={colors.textSecondary} />
        </Pressable>

        {openSection === 'type' && (
          <View style={[styles.dropdownCard, { borderColor: colors.border, backgroundColor: colors.cardBg }]}>
            <Text style={[styles.dropdownHeader, { color: colors.textMuted }]}>
              {isPt ? 'mudar para' : 'change to'}
            </Text>
            {(Object.keys(TYPE_META) as MovementType[]).map((k) => {
              const m = TYPE_META[k];
              return (
                <Pressable
                  key={k}
                  onPress={() => {
                    setType(k);
                    setOpenSection(null);
                  }}
                  style={styles.dropdownItem}
                >
                  <View style={styles.fieldLeft}>
                    <AppIcon name={m.icon} size={16} />
                    <Text style={[styles.dropdownItemText, { color: colors.textPrimary }]}>
                      {isPt ? m.pt : m.en}
                    </Text>
                  </View>
                  {type === k && <Check size={15} color={colors.brand} />}
                </Pressable>
              );
            })}
          </View>
        )}

        {/* Description */}
        <TextInput
          value={description}
          onChangeText={setDescription}
          maxLength={80}
          placeholder={isPt ? 'Descrição (opcional)' : 'Description (optional)'}
          placeholderTextColor={colors.textMuted}
          style={[
            styles.descInput,
            { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
          ]}
        />

        {/* Credit Card Selector (only for `credit`) */}
        {type === 'credit' && (
          <>
            <Pressable
              onPress={() => toggleSection('card')}
              style={[styles.fieldRow, { borderColor: colors.border, backgroundColor: colors.surface }]}
            >
              <View style={styles.fieldLeft}>
                <CardIcon size={16} color={selectedCard?.color || colors.purple} />
                <Text style={[styles.fieldText, { color: colors.textPrimary }]}>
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
                  {!cardId && <Check size={15} color={colors.brand} />}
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
                    <View style={styles.fieldLeft}>
                      <View
                        style={[
                          styles.cardDot,
                          { backgroundColor: c.color || colors.purple },
                        ]}
                      />
                      <Text style={[styles.dropdownItemText, { color: colors.textPrimary }]}>
                        {c.name}
                      </Text>
                    </View>
                    {cardId === c.id && <Check size={15} color={colors.brand} />}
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
          style={[styles.fieldRow, { borderColor: colors.border, backgroundColor: colors.surface }]}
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
        <Pressable
          onPress={() => toggleSection('repeat')}
          style={[styles.fieldRow, { borderColor: colors.border, backgroundColor: colors.surface }]}
        >
          <View style={styles.fieldLeft}>
            {repeatKind === 'installment' ? (
              <Layers size={16} color={colors.brand} />
            ) : (
              <RotateCw size={16} color={colors.textSecondary} />
            )}
            <Text style={[styles.fieldText, { color: colors.textPrimary }]}>{repeatLabel}</Text>
          </View>
          <ChevronDown size={16} color={colors.textSecondary} />
        </Pressable>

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
                {repeatKind === opt.k && <Check size={15} color={colors.brand} />}
              </Pressable>
            ))}
          </View>
        )}

        {/* Sub-control for Installments (`parcelado`) */}
        {repeatKind === 'installment' && !editId && (
          <View style={[styles.subBox, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={styles.modePillsRow}>
              <Pressable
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
              <Text style={[styles.stepperLabel, { color: colors.textPrimary }]}>
                {installmentCount} {isPt ? 'de' : 'of'}{' '}
                {formatCurrency(installmentPreview.perInstallment, language)}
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
                <Text style={[styles.stepperLabel, { color: colors.textPrimary }]}>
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
          style={[styles.fieldRow, { borderColor: colors.border, backgroundColor: colors.surface }]}
        >
          <View style={styles.fieldLeft}>
            {selectedTag ? (
              <TagTrapezoid color={selectedTag.color || '#ADE695'} size={14} />
            ) : (
              <TagIcon size={16} color={colors.textSecondary} />
            )}
            <Text style={[styles.fieldText, { color: colors.textPrimary }]}>
              {selectedTag ? selectedTag.name : 'Tags'}
            </Text>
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
              {!tagId && <Check size={15} color={colors.brand} />}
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
                <View style={styles.fieldLeft}>
                  <TagTrapezoid color={tg.color || '#ADE695'} size={14} />
                  <Text style={[styles.dropdownItemText, { color: colors.textPrimary }]}>
                    {tg.name}
                  </Text>
                </View>
                {tagId === tg.id && <Check size={15} color={colors.brand} />}
              </Pressable>
            ))}
          </View>
        )}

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
      </ScrollView>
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
    borderBottomWidth: 1,
  },
  headerTitle: { fontSize: 16, fontWeight: '700' },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  iconBtn: { padding: 4 },
  body: { padding: 20, gap: 10 },
  amountBox: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'center',
    paddingVertical: 10,
    marginBottom: 4,
    borderBottomWidth: 1,
    gap: 6,
  },
  currencyPrefix: { fontSize: 18, fontWeight: '700' },
  amountInput: {
    fontSize: 32,
    fontWeight: '700',
    textAlign: 'center',
    minWidth: 120,
  },
  fieldRow: {
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fieldLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  fieldText: { fontSize: 14, fontWeight: '600' },
  descInput: {
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  dropdownCard: {
    borderWidth: 1,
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
    minHeight: 36,
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dropdownItemText: { fontSize: 14, fontWeight: '600' },
  dropdownSub: { fontSize: 11, marginTop: 1 },
  cardDot: { width: 10, height: 10, borderRadius: 5 },
  quickCardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderTopWidth: 1,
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
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
    gap: 10,
  },
  modePillsRow: { flexDirection: 'row', gap: 6 },
  modePill: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 8,
    alignItems: 'center',
  },
  modePillText: { fontSize: 12, fontWeight: '700' },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperLabel: { fontSize: 14, fontWeight: '700' },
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
});
