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
  ChevronLeft,
  ChevronRight,
  CreditCard as CardIcon,
  Layers,
  Minus,
  Plus,
  RotateCw,
  Tag as TagIcon,
  Trash2,
  X,
} from 'lucide-react-native';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  format,
  isSameDay,
  isToday,
  startOfMonth,
  subMonths,
} from 'date-fns';
import * as Crypto from 'expo-crypto';
import { db, nowIso, useSQL, type CreditCard, type Tag, type Transaction } from '../../db/db';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { appAlert } from '../ui/AppAlertHost';
import { AppIcon, type AppIconName } from '../AppIcon';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';
import { formatAmountDigits, formatCurrency, getDateLocale } from '../../utils/format';
import { parseDateKey, toLocalNoonDate } from '../../utils/dateKey';
import {
  calculateInstallmentPreview,
  type InstallmentAmountMode,
} from '../../utils/installments';
import { useTransaction } from '../../hooks/useTransaction';

type MovementType = Transaction['type'];
type RepeatKind = 'none' | 'installment' | 'monthly' | 'weekly' | 'daily';

interface MovementModalProps {
  visible: boolean;
  onClose: () => void;
  editId?: string;
  initialType?: MovementType;
  initialDateKey?: string;
}

const TYPE_META: Record<
  MovementType,
  { pt: string; en: string; ctaPt: string; ctaEn: string; icon: AppIconName; color: string }
> = {
  income: {
    pt: 'entrada',
    en: 'income',
    ctaPt: 'adicionar entrada',
    ctaEn: 'add income',
    icon: 'entradas',
    color: '#529952',
  },
  expense: {
    pt: 'saída',
    en: 'expense',
    ctaPt: 'adicionar saída',
    ctaEn: 'add expense',
    icon: 'saidas',
    color: '#E62D2D',
  },
  daily: {
    pt: 'diário',
    en: 'daily',
    ctaPt: 'adicionar diário',
    ctaEn: 'add daily',
    icon: 'diario',
    color: '#EC4899',
  },
  savings: {
    pt: 'economia',
    en: 'savings',
    ctaPt: 'adicionar economia',
    ctaEn: 'add savings',
    icon: 'economia',
    color: '#84CC16',
  },
  credit: {
    pt: 'gasto com cartão',
    en: 'credit card',
    ctaPt: 'adicionar cartão',
    ctaEn: 'add card expense',
    icon: 'cartao',
    color: '#7C3AED',
  },
};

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
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => new Date());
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
      setCalendarMonth(d);
      setTagId(initialData.tagId || '');
      setCardId(initialData.cardId || '');
      if (initialData.isRecurring) {
        const freq = initialData.recurringFrequency;
        setRepeatKind(
          freq === 'weekly' ? 'weekly' : freq === 'daily' ? 'daily' : 'monthly',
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
      setCalendarMonth(d);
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

  const daysInMonth = useMemo(() => {
    const start = startOfMonth(calendarMonth);
    const end = endOfMonth(calendarMonth);
    return eachDayOfInterval({ start, end });
  }, [calendarMonth]);

  const paddingDays = useMemo(
    () => Array(startOfMonth(calendarMonth).getDay()).fill(null),
    [calendarMonth],
  );

  const handleAmountChange = (raw: string) => {
    const digits = raw.replace(/\D/g, '');
    setAmount(parseInt(digits || '0', 10) / 100);
  };

  const handleQuickAddCard = async () => {
    const clean = newCardName.trim();
    if (!clean) return;
    const newId = Crypto.randomUUID();
    const now = nowIso();
    await db.exec(
      'INSERT INTO credit_cards (id, name, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
      [newId, clean, '#7C3AED', now],
    );
    setCardId(newId);
    setNewCardName('');
    setOpenSection(null);
  };

  const handleSubmit = async () => {
    if (!amount || amount <= 0) {
      appAlert(t('common.error'), t('tx.amount_required'));
      return;
    }

    const isInstallment = !editId && repeatKind === 'installment';
    const isRecurring =
      repeatKind === 'monthly' || repeatKind === 'weekly' || repeatKind === 'daily';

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
  };

  const handleDelete = () => {
    if (!editId) return;
    if (initialData?.installmentGroupId) {
      appAlert(t('common.confirm'), t('installment.delete_prompt'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('installment.delete_single'),
          onPress: async () => {
            await deleteTransaction('single');
            onClose();
          },
        },
        {
          text: t('installment.delete_all'),
          style: 'destructive',
          onPress: async () => {
            await deleteTransaction('all');
            onClose();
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
          await deleteTransaction('single');
          onClose();
        },
      },
    ]);
  };

  const meta = TYPE_META[type];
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
      default:
        return isPt ? 'não repete' : 'does not repeat';
    }
  })();

  return (
    <ResponsiveModal visible={visible} onClose={onClose} maxWidth={416} sheetStyle={{ borderRadius: 16 }}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
          {editId ? (isPt ? 'editar' : 'edit') : isPt ? 'adicionar' : 'add'}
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
          placeholder={isPt ? 'descrição (opcional)' : 'description (optional)'}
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
                      style={[styles.quickCardBtn, { backgroundColor: colors.purple }]}
                    >
                      <Plus size={14} color="#FFFFFF" />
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
          <View style={[styles.dropdownCard, { borderColor: colors.border, backgroundColor: colors.cardBg }]}>
            <View style={styles.calNav}>
              <Pressable onPress={() => setCalendarMonth((m) => subMonths(m, 1))} hitSlop={8}>
                <ChevronLeft size={18} color={colors.textPrimary} />
              </Pressable>
              <Text style={[styles.calMonthLabel, { color: colors.textPrimary }]}>
                {format(calendarMonth, 'MMMM/yyyy', { locale: getDateLocale(language) }).toLowerCase()}
              </Text>
              <Pressable onPress={() => setCalendarMonth((m) => addMonths(m, 1))} hitSlop={8}>
                <ChevronRight size={18} color={colors.textPrimary} />
              </Pressable>
            </View>
            <View style={styles.calWeekRow}>
              {(isPt ? ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'] : ['S', 'M', 'T', 'W', 'T', 'F', 'S']).map(
                (w, idx) => (
                  <Text key={idx} style={[styles.calWeekText, { color: colors.textMuted }]}>
                    {w}
                  </Text>
                ),
              )}
            </View>
            <View style={styles.calGrid}>
              {paddingDays.map((_, idx) => (
                <View key={`pad-${idx}`} style={styles.calDayCell} />
              ))}
              {daysInMonth.map((d) => {
                const selected = isSameDay(d, pickerDate);
                const todayCell = isToday(d);
                return (
                  <Pressable
                    key={d.toISOString()}
                    onPress={() => {
                      setPickerDate(toLocalNoonDate(d));
                      setOpenSection(null);
                    }}
                    style={[
                      styles.calDayCell,
                      selected && { backgroundColor: colors.textPrimary, borderRadius: 16 },
                      !selected && todayCell && { backgroundColor: colors.brand, borderRadius: 16 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.calDayText,
                        {
                          color: selected
                            ? colors.bg
                            : todayCell
                              ? '#FFFFFF'
                              : colors.textPrimary,
                          fontWeight: selected || todayCell ? '700' : '500',
                        },
                      ]}
                    >
                      {d.getDate()}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>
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
        {(repeatKind === 'monthly' || repeatKind === 'weekly' || repeatKind === 'daily') && (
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
                  {isPt ? 'a perder de vista' : 'indefinite'}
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
              {selectedTag ? selectedTag.name : 'tags'}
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
            { backgroundColor: meta.color, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={styles.submitBtnText}>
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
  calNav: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  calMonthLabel: { fontSize: 14, fontWeight: '700' },
  calWeekRow: { flexDirection: 'row', marginTop: 4 },
  calWeekText: { width: '14.28%', textAlign: 'center', fontSize: 11, fontWeight: '700' },
  calGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 4 },
  calDayCell: {
    width: '14.28%',
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calDayText: { fontSize: 13 },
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
  submitBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});
