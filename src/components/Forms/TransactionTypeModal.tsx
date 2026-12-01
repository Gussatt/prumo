import React from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView } from 'react-native';
import { X, ChevronRight } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { AppIcon, AppIconName } from '../AppIcon';
import { ResponsiveModal } from '../ui/ResponsiveModal';

interface Props {
  isOpen: boolean;
  onClose: () => void;
}

const ADD_OPTIONS: {
  type: string;
  labelKey: string;
  descKey: string;
  iconName: AppIconName;
}[] = [
  { type: 'income', labelKey: 'type.income', descKey: 'type.income.desc', iconName: 'entradas' },
  { type: 'expense', labelKey: 'type.expense', descKey: 'type.expense.desc', iconName: 'saidas' },
  { type: 'daily', labelKey: 'type.daily', descKey: 'type.daily.desc', iconName: 'diario' },
  { type: 'savings', labelKey: 'type.savings', descKey: 'type.savings.desc', iconName: 'economia' },
  { type: 'credit', labelKey: 'type.credit', descKey: 'type.credit.desc', iconName: 'cartao' },
];

export const TransactionTypeModal: React.FC<Props> = ({ isOpen, onClose }) => {
  const router = useRouter();
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  return (
    <ResponsiveModal visible={isOpen} onClose={onClose} maxWidth={460}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.textPrimary }]}>{t('form.add_title')}</Text>
        <Pressable
          onPress={onClose}
          style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.6 : 1 }]}
          hitSlop={8}
        >
          <X size={22} color={colors.textPrimary} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.listContent}>
        {ADD_OPTIONS.map((opt, idx) => (
          <Pressable
            key={opt.type}
            onPress={() => {
              onClose();
              router.push(`/add?type=${opt.type}`);
            }}
            style={({ pressed, hovered }: any) => [
              styles.option,
              {
                borderBottomColor: colors.border,
                borderBottomWidth: idx < ADD_OPTIONS.length - 1 ? 1 : 0,
                backgroundColor: hovered || pressed ? colors.surface : 'transparent',
              },
            ]}
          >
            <View style={[styles.iconCircle, { backgroundColor: colors.surface }]}>
              <AppIcon name={opt.iconName} size={24} />
            </View>
            <View style={styles.textCol}>
              <Text style={[styles.label, { color: colors.textPrimary }]}>
                {t(opt.labelKey)}
              </Text>
              <Text style={[styles.description, { color: colors.textSecondary }]}>
                {t(opt.descKey)}
              </Text>
            </View>
            <ChevronRight size={18} color={colors.textSecondary} />
          </Pressable>
        ))}
      </ScrollView>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 22,
    paddingVertical: 18,
    borderBottomWidth: 1,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
  },
  closeBtn: {
    padding: 4,
  },
  listContent: {
    paddingBottom: 16,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingHorizontal: 22,
    paddingVertical: 16,
  },
  iconCircle: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: {
    flexDirection: 'column',
    gap: 2,
    flex: 1,
  },
  label: {
    fontSize: 16,
    fontWeight: '700',
  },
  description: {
    fontSize: 13,
  },
});
