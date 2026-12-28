import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Crypto from 'expo-crypto';
import { Plus, Trash2, X } from 'lucide-react-native';
import { setConfigValue, useConfigValue } from '../../db/db';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { AnimatedProgressBar } from '../ui/Motion';
import { appAlert } from '../ui/AppAlertHost';
import { formatCurrency } from '../../utils/format';
import { toDateKey } from '../../utils/dateKey';
import { parseFlexibleAmount } from '../../utils/telegramReceipt';
import {
  SAVINGS_GOALS_CONFIG_KEY,
  computeSavingsGoalsProgress,
  parseSavingsGoals,
  serializeSavingsGoals,
  type SavingsGoal,
} from '../../utils/savingsGoals';

function parseHexLuminance(hex: string): number | null {
  const clean = hex.trim().replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  const channels = [0, 2, 4].map((offset) => {
    const c = parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function hasWcagContrast(fgHex: string, bgHex: string): boolean {
  const fgLum = parseHexLuminance(fgHex);
  const bgLum = parseHexLuminance(bgHex);
  if (fgLum === null || bgLum === null) return false;
  const lighter = Math.max(fgLum, bgLum);
  const darker = Math.min(fgLum, bgLum);
  return (lighter + 0.05) / (darker + 0.05) >= 4.5;
}

export const SavingsGoalsSection: React.FC = () => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { transactions, tags } = useFinanceData();
  const rawGoals = useConfigValue(SAVINGS_GOALS_CONFIG_KEY, '');

  const goals = useMemo(() => parseSavingsGoals(rawGoals), [rawGoals]);
  const todayYmd = toDateKey(new Date());

  const progressList = useMemo(
    () => computeSavingsGoalsProgress({ goals, transactions, todayYmd }),
    [goals, transactions, todayYmd],
  );

  const [modalOpen, setModalOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [initialInput, setInitialInput] = useState('');
  const [selectedTagId, setSelectedTagId] = useState<string>('');

  const accentColor = isDark ? colors.lightGreenDark : colors.lightGreen;
  const dangerColor = isDark ? colors.redDark : colors.red;

  const openCreate = () => {
    setEditingGoal(null);
    setNameInput('');
    setTargetInput('');
    setInitialInput('');
    setSelectedTagId('');
    setModalOpen(true);
  };

  const openEdit = (goal: SavingsGoal) => {
    setEditingGoal(goal);
    setNameInput(goal.name);
    setTargetInput(String(goal.targetAmount).replace('.', ','));
    setInitialInput(goal.initialSaved ? String(goal.initialSaved).replace('.', ',') : '');
    setSelectedTagId(goal.tagId ?? '');
    setModalOpen(true);
  };

  const handleSave = async () => {
    const cleanName = nameInput.trim();
    const targetAmount = parseFlexibleAmount(targetInput);
    const initialSaved = initialInput.trim() ? (parseFlexibleAmount(initialInput) ?? 0) : 0;

    if (!cleanName || !targetAmount || targetAmount <= 0) {
      appAlert(t('goals.modal_title_new'), t('goals.validation_error'));
      return;
    }

    const nextGoal: SavingsGoal = editingGoal
      ? {
          ...editingGoal,
          name: cleanName.slice(0, 60),
          targetAmount,
          initialSaved,
          tagId: selectedTagId || null,
        }
      : {
          id: Crypto.randomUUID(),
          name: cleanName.slice(0, 60),
          targetAmount,
          initialSaved,
          tagId: selectedTagId || null,
          createdAt: new Date().toISOString(),
        };

    const nextList = editingGoal
      ? goals.map((g) => (g.id === editingGoal.id ? nextGoal : g))
      : [...goals, nextGoal];

    await setConfigValue(SAVINGS_GOALS_CONFIG_KEY, serializeSavingsGoals(nextList));
    setModalOpen(false);
  };

  const handleDelete = (goal: SavingsGoal) => {
    appAlert(t('goals.delete_title'), t('goals.delete_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          const nextList = goals.filter((g) => g.id !== goal.id);
          await setConfigValue(SAVINGS_GOALS_CONFIG_KEY, serializeSavingsGoals(nextList));
          setModalOpen(false);
        },
      },
    ]);
  };

  const formatProjectedMonth = (ym: string): string => {
    const [y, m] = ym.split('-');
    return y && m ? `${m}/${y}` : ym;
  };

  return (
    <View style={styles.sectionWrapper}>
      <View style={styles.sectionHeaderRow}>
        <Text style={[styles.sectionHeader, { color: colors.textSecondary }]}>
          {t('goals.section_title')}
        </Text>
        <Pressable
          onPress={openCreate}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('goals.add_cta')}
          style={({ pressed }) => [
            styles.addBtn,
            { backgroundColor: colors.brandSoft, opacity: pressed ? 0.78 : 1 },
          ]}
        >
          <Plus size={14} color={colors.brandText} />
          <Text style={[styles.addBtnText, { color: colors.brandText }]}>{t('goals.add_cta')}</Text>
        </Pressable>
      </View>

      {progressList.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.cardBg }]}>
          <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
            {t('goals.empty_title')}
          </Text>
          <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
            {t('goals.empty_body')}
          </Text>
        </View>
      ) : (
        <View style={styles.goalsList}>
          {progressList.map((item, idx) => {
            const linkedTag = item.goal.tagId
              ? tags.find((tg) => tg.id === item.goal.tagId)
              : undefined;
            const barColor =
              item.goal.color || (idx % 2 === 0 ? colors.brand : isDark ? colors.pinkDark : colors.pink);
            const fallbackTextColor =
              idx % 2 === 0 ? colors.brandText : isDark ? colors.pinkDark : colors.pink;
            const percentTextColor = item.completed
              ? accentColor
              : item.goal.color
                ? hasWcagContrast(item.goal.color, colors.bg)
                  ? item.goal.color
                  : colors.brandText
                : fallbackTextColor;
            return (
              <Pressable
                key={item.goal.id}
                onPress={() => openEdit(item.goal)}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.goalCard,
                  {
                    backgroundColor: 'transparent',
                    borderBottomColor: colors.cellBorder,
                    borderBottomWidth: idx < progressList.length - 1 ? StyleSheet.hairlineWidth : 0,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <View style={styles.goalTopRow}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={[styles.goalName, { color: colors.textPrimary }]}>
                      {item.goal.name}
                    </Text>
                    <Text style={[styles.goalAmounts, { color: colors.textSecondary }]}>
                      {formatCurrency(item.savedAmount, language)} /{' '}
                      {formatCurrency(item.goal.targetAmount, language)}
                      {linkedTag ? ` • ${linkedTag.name}` : ''}
                    </Text>
                  </View>
                  <Text
                    style={[
                      styles.percentPillText,
                      { color: percentTextColor, fontSize: 15 },
                    ]}
                  >
                    {item.progressPercent}%
                  </Text>
                </View>

                <View style={[styles.track, { backgroundColor: colors.surface }]}>
                  <AnimatedProgressBar
                    percent={item.progressPercent}
                    color={barColor}
                    style={styles.fill}
                  />
                </View>

                <View style={styles.goalMetaRow}>
                  <Text style={[styles.goalMetaText, { color: colors.textMuted }]}>
                    {item.completed
                      ? t('goals.completed_label')
                      : item.projectedCompletionMonth
                        ? `${t('goals.pace_label')}: ${formatCurrency(item.monthlyPace, language)}/mês • ${t('goals.eta_label')} ${formatProjectedMonth(item.projectedCompletionMonth)}`
                        : t('goals.no_pace_label')}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      <ResponsiveModal visible={modalOpen} onClose={() => setModalOpen(false)} maxWidth={440}>
        <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
              {editingGoal ? t('goals.modal_title_edit') : t('goals.modal_title_new')}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {editingGoal && (
                <Pressable
                  onPress={() => handleDelete(editingGoal)}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityLabel={t('common.delete')}
                >
                  <Trash2 size={18} color={dangerColor} />
                </Pressable>
              )}
              <Pressable onPress={() => setModalOpen(false)} hitSlop={8}>
                <X size={20} color={colors.textPrimary} />
              </Pressable>
            </View>
          </View>

          <Text style={[styles.label, { color: colors.textSecondary }]}>{t('goals.field_name')}</Text>
          <TextInput
            value={nameInput}
            onChangeText={setNameInput}
            maxLength={60}
            placeholder={t('goals.field_name_placeholder')}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('goals.field_target')}
          </Text>
          <TextInput
            value={targetInput}
            onChangeText={setTargetInput}
            keyboardType="decimal-pad"
            placeholder="15000,00"
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('goals.field_initial')}
          </Text>
          <TextInput
            value={initialInput}
            onChangeText={setInitialInput}
            keyboardType="decimal-pad"
            placeholder="0,00"
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          {tags.length > 0 && (
            <>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {t('goals.field_tag_optional')}
              </Text>
              <View style={styles.tagChipsRow}>
                <Pressable
                  onPress={() => setSelectedTagId('')}
                  style={[
                    styles.tagChip,
                    {
                      backgroundColor: !selectedTagId ? colors.brand : colors.surface,
                      borderColor: !selectedTagId ? colors.brand : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.tagChipText,
                      { color: !selectedTagId ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {t('goals.all_savings')}
                  </Text>
                </Pressable>
                {tags.map((tg) => {
                  const active = selectedTagId === tg.id;
                  return (
                    <Pressable
                      key={tg.id}
                      onPress={() => setSelectedTagId(tg.id)}
                      style={[
                        styles.tagChip,
                        {
                          backgroundColor: active ? colors.brand : colors.surface,
                          borderColor: active ? colors.brand : colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.tagChipText,
                          { color: active ? colors.brandOn : colors.textPrimary },
                        ]}
                      >
                        {tg.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}

          <Pressable
            onPress={() => void handleSave()}
            style={({ pressed }) => [
              styles.saveBtn,
              { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Text style={[styles.saveBtnText, { color: colors.brandOn }]}>{t('common.save')}</Text>
          </Pressable>
        </ScrollView>
      </ResponsiveModal>
    </View>
  );
};

const styles = StyleSheet.create({
  sectionWrapper: { marginTop: 22 },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
  },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '700',
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  addBtnText: { fontSize: 12, fontWeight: '700' },
  emptyCard: {
    padding: 16,
    borderRadius: 16,
    gap: 2,
  },
  emptyTitle: { fontSize: 14, fontWeight: '700' },
  emptyBody: { fontSize: 12.5, lineHeight: 18 },
  goalsList: { gap: 0 },
  goalCard: {
    paddingVertical: 14,
    paddingHorizontal: 4,
    gap: 8,
  },
  goalTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  goalName: { fontSize: 15, fontWeight: '700' },
  goalAmounts: { fontSize: 12.5, marginTop: 2, fontVariant: ['tabular-nums'] },
  percentPillText: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  track: {
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  fill: { height: '100%', borderRadius: 999 },
  goalMetaRow: { flexDirection: 'row', alignItems: 'center' },
  goalMetaText: { fontSize: 12, fontVariant: ['tabular-nums'] },
  modalBody: { padding: 20, gap: 10 },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  modalTitle: { fontSize: 17, fontWeight: '700' },
  label: { fontSize: 12, fontWeight: '700', marginTop: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  tagChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  tagChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  tagChipText: { fontSize: 12, fontWeight: '600' },
  saveBtn: {
    marginTop: 12,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
  },
  saveBtnText: { fontSize: 15, fontWeight: '700' },
});
