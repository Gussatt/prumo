import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  type PressableStateCallbackType,
} from 'react-native';
import { Check, X } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { AppIcon, AppIconName } from '../AppIcon';
import { ResponsiveModal } from '../ui/ResponsiveModal';

export type FilterType = 'all' | 'income' | 'expense' | 'daily' | 'savings' | 'credit';

const FILTER_OPTIONS: { id: FilterType; labelKey: string; icon: AppIconName }[] = [
  { id: 'all', labelKey: 'filter.all', icon: 'filtro' },
  { id: 'income', labelKey: 'filter.income', icon: 'entradas' },
  { id: 'expense', labelKey: 'filter.expense', icon: 'saidas' },
  { id: 'daily', labelKey: 'filter.daily', icon: 'diario' },
  { id: 'savings', labelKey: 'filter.savings', icon: 'economia' },
  { id: 'credit', labelKey: 'filter.credit', icon: 'cartao' },
];

interface FilterSheetProps {
  isOpen: boolean;
  selected?: FilterType;
  onSelect: (t: FilterType) => void;
  onClose: () => void;
}

export const FilterSheet: React.FC<FilterSheetProps> = ({ isOpen, selected, onSelect, onClose }) => {
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  return (
    <ResponsiveModal visible={isOpen} onClose={onClose} maxWidth={420}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.textPrimary }]}>{t('filter.title')}</Text>
        <Pressable
          onPress={onClose}
          hitSlop={12}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        >
          <X size={20} color={colors.textPrimary} />
        </Pressable>
      </View>
      <View style={styles.body}>
        {FILTER_OPTIONS.map((opt, idx) => {
          const isSelected = selected === opt.id;
          return (
            <Pressable
              key={opt.id}
              onPress={() => onSelect(opt.id)}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              style={({
                pressed,
                hovered,
              }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.option,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth: idx < FILTER_OPTIONS.length - 1 ? StyleSheet.hairlineWidth : 0,
                  backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <View style={styles.optionLeft}>
                <AppIcon name={opt.icon} size={22} color={colors.textPrimary} />
                <Text
                  style={[
                    styles.optionText,
                    { color: colors.textPrimary, fontWeight: isSelected ? '700' : '500' },
                  ]}
                >
                  {t(opt.labelKey)}
                </Text>
              </View>
              {isSelected && <Check size={18} color={colors.brandText} />}
            </Pressable>
          );
        })}
      </View>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
  },
  body: {
    paddingBottom: 16,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 22,
    paddingVertical: 14,
  },
  optionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  optionText: {
    fontSize: 15,
  },
});
