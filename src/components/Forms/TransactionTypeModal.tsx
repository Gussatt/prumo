import React from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  type PressableStateCallbackType,
} from 'react-native';
import { X, ChevronRight } from 'lucide-react-native';
import { useRouter } from 'expo-router';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { AppIcon, AppIconName } from '../AppIcon';
import { ResponsiveModal } from '../ui/ResponsiveModal';

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSelectType?: (type: 'income' | 'expense' | 'daily' | 'savings' | 'credit') => void;
}

const ADD_OPTIONS: {
  type: 'income' | 'expense' | 'daily' | 'savings' | 'credit';
  ptLabel: string;
  enLabel: string;
  ptDesc?: string;
  enDesc?: string;
  iconName: AppIconName;
}[] = [
  {
    type: 'income',
    ptLabel: 'Entrada',
    enLabel: 'Income',
    ptDesc: 'Salário, comissão, vales',
    enDesc: 'Salary, bonus, allowances',
    iconName: 'entradas',
  },
  {
    type: 'expense',
    ptLabel: 'Saída',
    enLabel: 'Expense',
    ptDesc: 'Gastos fixos, boletos, aluguel',
    enDesc: 'Fixed bills, rent, utilities',
    iconName: 'saidas',
  },
  {
    type: 'daily',
    ptLabel: 'Diário',
    enLabel: 'Daily',
    ptDesc: 'Gastos variáveis, compras',
    enDesc: 'Day-to-day variable spending',
    iconName: 'diario',
  },
  {
    type: 'savings',
    ptLabel: 'Economia',
    enLabel: 'Savings',
    ptDesc: 'Reservas, investimentos',
    enDesc: 'Reserves, investments',
    iconName: 'economia',
  },
  {
    type: 'credit',
    ptLabel: 'Gastos com cartão',
    enLabel: 'Credit card',
    ptDesc: 'Compras no crédito, parcelas',
    enDesc: 'Credit purchases, installments',
    iconName: 'cartao',
  },
];

export const TransactionTypeModal: React.FC<Props> = ({ isOpen, onClose, onSelectType }) => {
  const router = useRouter();
  const { colors } = useAppTheme();
  const { language } = useLanguage();
  const isPt = language === 'pt';

  return (
    <ResponsiveModal visible={isOpen} onClose={onClose} maxWidth={340}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {isPt ? 'Adicionar' : 'Add'}
        </Text>
        <Pressable
          onPress={onClose}
          style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.6 : 1 }]}
          hitSlop={8}
        >
          <X size={20} color={colors.textPrimary} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.listContent}>
        {ADD_OPTIONS.map((opt, idx) => (
          <Pressable
            key={opt.type}
            onPress={() => {
              onClose();
              if (onSelectType) {
                onSelectType(opt.type);
              } else {
                router.push(`/add?type=${opt.type}`);
              }
            }}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.option,
              {
                borderBottomColor: colors.border,
                borderBottomWidth: idx < ADD_OPTIONS.length - 1 ? 1 : 0,
                backgroundColor: hovered || pressed ? colors.surface : 'transparent',
              },
            ]}
          >
            <View style={[styles.iconCircle, { backgroundColor: colors.surface }]}>
              <AppIcon name={opt.iconName} size={20} />
            </View>
            <View style={styles.textCol}>
              <Text style={[styles.label, { color: colors.textPrimary }]}>
                {isPt ? opt.ptLabel : opt.enLabel}
              </Text>
              {(isPt ? opt.ptDesc : opt.enDesc) ? (
                <Text style={[styles.description, { color: colors.textSecondary }]}>
                  {isPt ? opt.ptDesc : opt.enDesc}
                </Text>
              ) : null}
            </View>
            <ChevronRight size={16} color={colors.textMuted} />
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
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
  },
  closeBtn: {
    padding: 4,
  },
  listContent: {
    paddingBottom: 8,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingVertical: 13,
  },
  iconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textCol: {
    flexDirection: 'column',
    gap: 1,
    flex: 1,
  },
  label: {
    fontSize: 15,
    fontWeight: '700',
  },
  description: {
    fontSize: 12,
  },
});
