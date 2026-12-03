import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
} from 'react-native';
import { useRouter } from 'expo-router';
import { ArrowLeft, CreditCard as CardIcon, Edit2, Plus, Trash2, X } from 'lucide-react-native';
import * as Crypto from 'expo-crypto';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { db, nowIso, useSQL, type CreditCard } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { ResponsiveModal } from '../src/components/ui/ResponsiveModal';
import { appAlert } from '../src/components/ui/AppAlertHost';

const CARD_COLORS = ['#F59E0B', '#9333EA', '#E11D48', '#16A34A', '#EA580C', '#57534E'];

export default function CreditCardsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const { colors, isDark } = useAppTheme();
  const { language } = useLanguage();
  const isPt = language === 'pt';

  const cards = useSQL<CreditCard>(
    'SELECT * FROM credit_cards WHERE deleted_at IS NULL ORDER BY name ASC',
  );

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<CreditCard | null>(null);
  const [name, setName] = useState('');
  const [closingDay, setClosingDay] = useState('');
  const [dueDay, setDueDay] = useState('');
  const [color, setColor] = useState(CARD_COLORS[0]);

  const openCreate = () => {
    setEditingCard(null);
    setName('');
    setClosingDay('');
    setDueDay('');
    setColor(CARD_COLORS[0]);
    setIsModalOpen(true);
  };

  const openEdit = (card: CreditCard) => {
    setEditingCard(card);
    setName(card.name);
    setClosingDay(card.closingDay ? String(card.closingDay) : '');
    setDueDay(card.dueDay ? String(card.dueDay) : '');
    setColor(card.color || CARD_COLORS[0]);
    setIsModalOpen(true);
  };

  const clampDay = (raw: string): number | null => {
    const n = parseInt(raw.replace(/\D/g, ''), 10);
    if (!Number.isFinite(n) || n < 1) return null;
    return Math.min(31, n);
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    if (!cleanName) {
      appAlert(
        isPt ? 'Erro' : 'Error',
        isPt ? 'Informe o nome do cartão.' : 'Please enter a card name.',
      );
      return;
    }
    const cDay = clampDay(closingDay);
    const dDay = clampDay(dueDay);
    const now = nowIso();

    if (editingCard) {
      await db.exec(
        'UPDATE credit_cards SET name = ?, closing_day = ?, due_day = ?, color = ?, updated_at = ?, deleted_at = NULL WHERE id = ?',
        [cleanName, cDay, dDay, color, now, editingCard.id],
      );
    } else {
      await db.exec(
        'INSERT INTO credit_cards (id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
        [Crypto.randomUUID(), cleanName, cDay, dDay, color, now],
      );
    }
    setIsModalOpen(false);
  };

  const handleDelete = (card: CreditCard) => {
    appAlert(
      isPt ? 'Confirmação' : 'Confirm',
      isPt ? `Deseja excluir o cartão "${card.name}"?` : `Delete card "${card.name}"?`,
      [
        { text: isPt ? 'Cancelar' : 'Cancel', style: 'cancel' },
        {
          text: isPt ? 'Excluir' : 'Delete',
          style: 'destructive',
          onPress: async () => {
            const now = nowIso();
            await db.withTransactionAsync(async () => {
              await db.exec(
                'UPDATE transactions SET card_id = NULL, updated_at = ? WHERE card_id = ?',
                [now, card.id],
              );
              await db.exec(
                'UPDATE credit_cards SET deleted_at = ?, updated_at = ? WHERE id = ?',
                [now, now, card.id],
              );
            });
          },
        },
      ],
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/menu'))}
            style={styles.iconBtn}
            hitSlop={10}
          >
            <ArrowLeft size={22} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {isPt ? 'Cartões de crédito' : 'Credit cards'}
          </Text>
        </View>
        <Pressable onPress={openCreate} style={styles.iconBtn} hitSlop={10}>
          <Plus size={24} color={colors.textPrimary} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          isDesktop && { maxWidth: 640, width: '100%', alignSelf: 'center' },
        ]}
      >
        {cards.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <CardIcon size={30} color={colors.brandText} />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {isPt ? 'Nenhum cartão cadastrado' : 'No credit cards yet'}
            </Text>
            <Text style={[styles.emptySub, { color: colors.textSecondary }]}>
              {isPt
                ? 'Adicione seus cartões para organizar seus gastos no crédito.'
                : 'Add your cards to organize credit card expenses.'}
            </Text>
            <Pressable
              onPress={openCreate}
              style={[styles.primaryBtn, { backgroundColor: colors.brand }]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {isPt ? 'Adicionar cartão' : 'Add card'}
              </Text>
            </Pressable>
          </View>
        ) : (
          <View
            style={[
              styles.listCard,
              { backgroundColor: colors.cardBg, borderColor: colors.border },
            ]}
          >
            {cards.map((card, idx) => (
              <View
                key={card.id}
                style={[
                  styles.cardRow,
                  {
                    borderBottomColor: colors.border,
                    borderBottomWidth: idx < cards.length - 1 ? 1 : 0,
                  },
                ]}
              >
                <View style={styles.cardLeft}>
                  <View
                    style={[
                      styles.cardSwatch,
                      { backgroundColor: card.color || colors.purple },
                    ]}
                  >
                    <CardIcon size={16} color="#FFFFFF" />
                  </View>
                  <View>
                    <Text style={[styles.cardName, { color: colors.textPrimary }]}>
                      {card.name}
                    </Text>
                    {(card.closingDay || card.dueDay) && (
                      <Text style={[styles.cardMeta, { color: colors.textSecondary }]}>
                        {card.closingDay
                          ? `${isPt ? 'fecha dia' : 'closes'} ${card.closingDay}`
                          : ''}
                        {card.closingDay && card.dueDay ? ' · ' : ''}
                        {card.dueDay ? `${isPt ? 'vence dia' : 'due'} ${card.dueDay}` : ''}
                      </Text>
                    )}
                  </View>
                </View>

                <View style={styles.rowActions}>
                  <Pressable onPress={() => openEdit(card)} style={styles.actionBtn} hitSlop={8}>
                    <Edit2 size={16} color={colors.textSecondary} />
                  </Pressable>
                  <Pressable onPress={() => handleDelete(card)} style={styles.actionBtn} hitSlop={8}>
                    <Trash2 size={16} color={colors.red} />
                  </Pressable>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      <ResponsiveModal visible={isModalOpen} onClose={() => setIsModalOpen(false)} maxWidth={416}>
        <View style={styles.modalBody}>
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
              {editingCard
                ? isPt
                  ? 'editar cartão'
                  : 'edit card'
                : isPt
                  ? 'novo cartão'
                  : 'new card'}
            </Text>
            <Pressable onPress={() => setIsModalOpen(false)} hitSlop={8}>
              <X size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {isPt ? 'nome' : 'name'}
          </Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={isPt ? 'ex: Nubank, Itaú...' : 'e.g. Chase, Amex...'}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          <View style={styles.daysRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {isPt ? 'dia de fechamento' : 'closing day'}
              </Text>
              <TextInput
                value={closingDay}
                onChangeText={setClosingDay}
                keyboardType="numeric"
                maxLength={2}
                placeholder="1–31"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
                ]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {isPt ? 'dia de vencimento' : 'due day'}
              </Text>
              <TextInput
                value={dueDay}
                onChangeText={setDueDay}
                keyboardType="numeric"
                maxLength={2}
                placeholder="1–31"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
                ]}
              />
            </View>
          </View>

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {isPt ? 'cor' : 'color'}
          </Text>
          <View style={styles.colorRow}>
            {CARD_COLORS.map((c) => (
              <Pressable
                key={c}
                onPress={() => setColor(c)}
                style={[
                  styles.colorDot,
                  {
                    backgroundColor: c,
                    borderWidth: color === c ? 2.5 : 0,
                    borderColor: colors.textPrimary,
                  },
                ]}
              />
            ))}
          </View>

          <Pressable
            onPress={handleSave}
            style={[styles.submitBtn, { backgroundColor: colors.brand }]}
          >
            <Text style={[styles.submitBtnText, { color: colors.brandOn }]}>
              {editingCard ? (isPt ? 'Salvar' : 'Save') : isPt ? 'Criar cartão' : 'Create card'}
            </Text>
          </Pressable>
        </View>
      </ResponsiveModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconBtn: { padding: 4 },
  title: { fontSize: 18, fontWeight: '700' },
  content: { padding: 20, paddingBottom: 80 },
  emptyCard: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 32,
    alignItems: 'center',
    gap: 10,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', marginTop: 4 },
  emptySub: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  primaryBtn: {
    marginTop: 10,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14 },
  listCard: {
    borderWidth: 1,
    borderRadius: 14,
    overflow: 'hidden',
  },
  cardRow: {
    minHeight: 58,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  cardLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardSwatch: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardName: { fontSize: 15, fontWeight: '700' },
  cardMeta: { fontSize: 12, marginTop: 2 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actionBtn: { padding: 6 },
  modalBody: { padding: 22, gap: 12 },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  modalTitle: { fontSize: 18, fontWeight: '700' },
  label: { fontSize: 13, fontWeight: '600' },
  input: {
    height: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 15,
  },
  daysRow: { flexDirection: 'row', gap: 12 },
  colorRow: { flexDirection: 'row', gap: 10, paddingVertical: 4 },
  colorDot: { width: 28, height: 28, borderRadius: 14 },
  submitBtn: {
    marginTop: 8,
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnText: { color: '#FFFFFF', fontSize: 15, fontWeight: '700' },
});
