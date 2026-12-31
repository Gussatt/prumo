import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Calendar, Layers, Tag as TagIcon, Trash2 } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';

export type BatchModalKind = 'tag' | 'type' | 'date';

export interface BatchActionBarProps {
  disabled: boolean;
  bottomInset: number;
  onOpenModal: (kind: BatchModalKind) => void;
  onRequestDelete: () => void;
}

export const BatchActionBar: React.FC<BatchActionBarProps> = ({
  disabled,
  bottomInset,
  onOpenModal,
  onRequestDelete,
}) => {
  const { colors, isDark } = useAppTheme();
  const { t } = useLanguage();
  const dangerColor = isDark ? colors.redDark : colors.red;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.floatingBarWrap,
        { paddingBottom: Math.max(bottomInset, 14) },
      ]}
    >
      <View
        style={[
          styles.floatingBar,
          {
            backgroundColor: colors.cardBg,
            borderColor: colors.border,
          },
          Platform.OS === 'web' ? styles.floatingBarWeb : styles.floatingBarNative,
        ]}
      >
        <Pressable
          disabled={disabled}
          onPress={() => onOpenModal('tag')}
          style={({ pressed }) => [
            styles.floatingActionBtn,
            { opacity: disabled ? 0.42 : pressed ? 0.72 : 1 },
          ]}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          accessibilityLabel={t('batch_tx.action_tag')}
        >
          <TagIcon size={18} color={colors.textPrimary} />
          <Text
            numberOfLines={1}
            style={[styles.floatingActionLabel, { color: colors.textPrimary }]}
          >
            {t('batch_tx.action_tag')}
          </Text>
        </Pressable>

        <View style={[styles.floatingDivider, { backgroundColor: colors.border }]} />

        <Pressable
          disabled={disabled}
          onPress={() => onOpenModal('type')}
          style={({ pressed }) => [
            styles.floatingActionBtn,
            { opacity: disabled ? 0.42 : pressed ? 0.72 : 1 },
          ]}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          accessibilityLabel={t('batch_tx.action_type')}
        >
          <Layers size={18} color={colors.textPrimary} />
          <Text
            numberOfLines={1}
            style={[styles.floatingActionLabel, { color: colors.textPrimary }]}
          >
            {t('batch_tx.action_type')}
          </Text>
        </Pressable>

        <View style={[styles.floatingDivider, { backgroundColor: colors.border }]} />

        <Pressable
          disabled={disabled}
          onPress={() => onOpenModal('date')}
          style={({ pressed }) => [
            styles.floatingActionBtn,
            { opacity: disabled ? 0.42 : pressed ? 0.72 : 1 },
          ]}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          accessibilityLabel={t('batch_tx.action_date')}
        >
          <Calendar size={18} color={colors.textPrimary} />
          <Text
            numberOfLines={1}
            style={[styles.floatingActionLabel, { color: colors.textPrimary }]}
          >
            {t('batch_tx.action_date')}
          </Text>
        </Pressable>

        <View style={[styles.floatingDivider, { backgroundColor: colors.border }]} />

        <Pressable
          disabled={disabled}
          onPress={onRequestDelete}
          style={({ pressed }) => [
            styles.floatingActionBtn,
            { opacity: disabled ? 0.42 : pressed ? 0.72 : 1 },
          ]}
          accessibilityRole="button"
          accessibilityState={{ disabled }}
          accessibilityLabel={t('batch_tx.action_delete')}
        >
          <Trash2 size={18} color={dangerColor} />
          <Text
            numberOfLines={1}
            style={[styles.floatingActionLabel, { color: dangerColor }]}
          >
            {t('batch_tx.action_delete')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  floatingBarWrap: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 0,
    alignItems: 'center',
    zIndex: 50,
  },
  floatingBar: {
    width: '100%',
    maxWidth: 520,
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingVertical: 8,
    paddingHorizontal: 6,
  },
  floatingBarWeb: {
    boxShadow: '0 4px 16px rgba(0, 0, 0, 0.08)',
  },
  floatingBarNative: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 10,
    elevation: 4,
  },
  floatingActionBtn: {
    flex: 1,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    gap: 4,
  },
  floatingActionLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  floatingDivider: {
    width: StyleSheet.hairlineWidth,
    height: 28,
  },
});
