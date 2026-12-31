import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import { Minus, Plus, Square, X } from 'lucide-react-native';
import type { Tag } from '../../db/db';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { TypeIcon } from '../Ledger/TypeIcon';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import type { BatchTxType } from '../../utils/batchTransactions';
import type { BatchModalKind } from './BatchActionBar';

const BATCH_TYPES: BatchTxType[] = ['income', 'expense', 'daily', 'savings', 'credit'];
const SHIFT_PRESETS = [-30, -7, -1, 1, 7, 30] as const;

export interface BatchActionModalsProps {
  activeModal: BatchModalKind | null;
  tags: Tag[];
  actionsDisabled: boolean;
  typeLabel: (type: string) => string;
  onClose: () => void;
  onApplyTag: (tagId: string | null) => void;
  onApplyType: (nextType: BatchTxType) => void;
  onApplyDateShift: (deltaDays: number) => void;
}

export const BatchActionModals: React.FC<BatchActionModalsProps> = ({
  activeModal,
  tags,
  actionsDisabled,
  typeLabel,
  onClose,
  onApplyTag,
  onApplyType,
  onApplyDateShift,
}) => {
  const { colors, isDark } = useAppTheme();
  const { t } = useLanguage();
  const dangerColor = isDark ? colors.redDark : colors.red;

  const [shiftDaysInput, setShiftDaysInput] = useState('1');
  const [prevActiveModal, setPrevActiveModal] = useState<BatchModalKind | null>(activeModal);
  if (activeModal !== prevActiveModal) {
    setPrevActiveModal(activeModal);
    if (activeModal === 'date') {
      setShiftDaysInput('1');
    }
  }

  const parsedShiftDelta = useMemo(() => {
    const trimmed = shiftDaysInput.trim();
    if (!/^[+-]?\d+$/.test(trimmed)) return null;
    const num = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(num) || num === 0 || num < -365 || num > 365) return null;
    return num;
  }, [shiftDaysInput]);

  const handleConfirmDateShift = () => {
    if (parsedShiftDelta === null || actionsDisabled) return;
    onApplyDateShift(parsedShiftDelta);
  };

  return (
    <>
      {/* BATCH TAG MODAL */}
      <ResponsiveModal
        visible={activeModal === 'tag'}
        onClose={onClose}
        maxWidth={440}
        maxHeight="70%"
      >
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('batch_tx.modal_tag_title')}
          </Text>
          <Pressable
            onPress={onClose}
            style={styles.closeBtn}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>
        <ScrollView style={styles.modalScroll}>
          <Pressable
            onPress={() => onApplyTag(null)}
            accessibilityRole="button"
            style={({
              pressed,
              hovered,
            }: PressableStateCallbackType & { hovered?: boolean }) => [
              styles.modalOption,
              {
                borderBottomColor: colors.border,
                borderBottomWidth: StyleSheet.hairlineWidth,
                backgroundColor: hovered || pressed ? colors.surface : 'transparent',
              },
            ]}
          >
            <Square size={18} color={colors.textSecondary} />
            <Text style={[styles.modalOptionText, { color: colors.textSecondary }]}>
              {t('form.no_tag')}
            </Text>
          </Pressable>
          {tags.map((tag, idx) => (
            <Pressable
              key={tag.id}
              onPress={() => onApplyTag(tag.id)}
              accessibilityRole="button"
              style={({
                pressed,
                hovered,
              }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.modalOption,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth: idx < tags.length - 1 ? StyleSheet.hairlineWidth : 0,
                  backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <TagTrapezoid color={tag.color || colors.textSecondary} size={16} />
              <Text style={[styles.modalOptionText, { color: colors.textPrimary }]}>
                {tag.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      </ResponsiveModal>

      {/* BATCH TYPE MODAL */}
      <ResponsiveModal
        visible={activeModal === 'type'}
        onClose={onClose}
        maxWidth={420}
      >
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('batch_tx.modal_type_title')}
          </Text>
          <Pressable
            onPress={onClose}
            style={styles.closeBtn}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>
        <View style={styles.modalListBody}>
          {BATCH_TYPES.map((opt, idx) => (
            <Pressable
              key={opt}
              onPress={() => onApplyType(opt)}
              accessibilityRole="button"
              style={({
                pressed,
                hovered,
              }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.modalOption,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth:
                    idx < BATCH_TYPES.length - 1 ? StyleSheet.hairlineWidth : 0,
                  backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <TypeIcon type={opt} size={20} />
              <Text style={[styles.modalOptionText, { color: colors.textPrimary }]}>
                {typeLabel(opt)}
              </Text>
            </Pressable>
          ))}
        </View>
      </ResponsiveModal>

      {/* BATCH DATE SHIFT MODAL */}
      <ResponsiveModal
        visible={activeModal === 'date'}
        onClose={onClose}
        maxWidth={420}
      >
        <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('batch_tx.modal_date_title')}
          </Text>
          <Pressable
            onPress={onClose}
            style={styles.closeBtn}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>
        <View style={styles.dateShiftBody}>
          <Text style={[styles.dateShiftSubtitle, { color: colors.textSecondary }]}>
            {t('batch_tx.date_shift_subtitle')}
          </Text>

          <View style={styles.presetRow}>
            {SHIFT_PRESETS.map((preset) => {
              const isSelectedPreset = parsedShiftDelta === preset;
              const label = preset > 0 ? `+${preset}d` : `${preset}d`;
              return (
                <Pressable
                  key={preset}
                  onPress={() => setShiftDaysInput(String(preset))}
                  hitSlop={4}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelectedPreset }}
                  style={({ pressed }) => [
                    styles.presetChip,
                    {
                      backgroundColor: isSelectedPreset ? colors.brand : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.presetChipText,
                      styles.tabularNums,
                      { color: isSelectedPreset ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.dateShiftLabel, { color: colors.textSecondary }]}>
            {t('batch_tx.date_shift_days_label')}
          </Text>
          <View style={styles.stepperRow}>
            <Pressable
              onPress={() => {
                const current = parsedShiftDelta ?? 0;
                const next = Math.max(-365, current === 1 ? -1 : current - 1);
                setShiftDaysInput(String(next));
              }}
              style={[styles.stepperBtn, { backgroundColor: colors.surface }]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t('batch_tx.date_shift_dec')}
            >
              <Minus size={18} color={colors.textPrimary} />
            </Pressable>

            <TextInput
              value={shiftDaysInput}
              onChangeText={setShiftDaysInput}
              keyboardType="numbers-and-punctuation"
              returnKeyType="done"
              onSubmitEditing={handleConfirmDateShift}
              accessibilityLabel={t('batch_tx.date_shift_days_label')}
              placeholder="1"
              placeholderTextColor={colors.textMuted}
              style={[
                styles.shiftInput,
                styles.tabularNums,
                {
                  color: colors.textPrimary,
                  backgroundColor: colors.surface,
                  ...(shiftDaysInput.trim() !== '' && parsedShiftDelta === null
                    ? { borderWidth: StyleSheet.hairlineWidth, borderColor: dangerColor }
                    : undefined),
                },
              ]}
            />

            <Pressable
              onPress={() => {
                const current = parsedShiftDelta ?? 0;
                const next = Math.min(365, current === -1 ? 1 : current + 1);
                setShiftDaysInput(String(next));
              }}
              style={[styles.stepperBtn, { backgroundColor: colors.surface }]}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t('batch_tx.date_shift_inc')}
            >
              <Plus size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          {shiftDaysInput.trim() !== '' && parsedShiftDelta === null && (
            <Text
              accessibilityLiveRegion="polite"
              style={[styles.validationText, { color: dangerColor }]}
            >
              {t('batch_tx.date_shift_invalid')}
            </Text>
          )}

          <Pressable
            disabled={parsedShiftDelta === null || actionsDisabled}
            onPress={handleConfirmDateShift}
            accessibilityRole="button"
            accessibilityState={{ disabled: parsedShiftDelta === null || actionsDisabled }}
            style={({ pressed }) => [
              styles.applyShiftBtn,
              {
                backgroundColor:
                  parsedShiftDelta !== null && !actionsDisabled ? colors.brand : colors.surface,
                opacity: pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text
              style={[
                styles.applyShiftText,
                {
                  color:
                    parsedShiftDelta !== null && !actionsDisabled
                      ? colors.brandOn
                      : colors.textMuted,
                },
              ]}
            >
              {t('batch_tx.date_shift_apply')}
            </Text>
          </Pressable>
        </View>
      </ResponsiveModal>
    </>
  );
};

const styles = StyleSheet.create({
  tabularNums: {
    fontVariant: ['tabular-nums'],
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -10,
  },
  modalScroll: {
    maxHeight: 380,
  },
  modalListBody: {
    paddingBottom: 12,
  },
  modalOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 48,
    paddingHorizontal: 22,
    paddingVertical: 14,
  },
  modalOptionText: {
    fontSize: 15,
    fontWeight: '500',
    flex: 1,
  },
  dateShiftBody: {
    paddingHorizontal: 22,
    paddingTop: 16,
    paddingBottom: 22,
    gap: 12,
  },
  dateShiftSubtitle: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  presetChip: {
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 8,
    justifyContent: 'center',
  },
  presetChipText: {
    fontSize: 13,
    fontWeight: '700',
  },
  dateShiftLabel: {
    fontSize: 12.5,
    fontWeight: '600',
    marginTop: 2,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stepperBtn: {
    width: 44,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  shiftInput: {
    flex: 1,
    height: 44,
    borderRadius: 8,
    paddingHorizontal: 14,
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  validationText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  applyShiftBtn: {
    marginTop: 4,
    height: 46,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyShiftText: {
    fontSize: 15,
    fontWeight: '700',
  },
});
