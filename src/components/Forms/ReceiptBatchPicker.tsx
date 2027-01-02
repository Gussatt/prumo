import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Check, X } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { interpolate } from '../../utils/interpolate';
import type { ExtractedPurchaseItem } from '../../utils/telegramReceipt';

export interface ReceiptBatchPickerProps {
  items: ExtractedPurchaseItem[];
  selectedIndex: number;
  onSelect: (item: ExtractedPurchaseItem, index: number) => void;
  onClose: () => void;
}

/**
 * Quiet-chrome single-item switcher for multi-item AI receipt extractions.
 * Uses flat tonal surfaces with zero nested 1px borders.
 */
export const ReceiptBatchPicker: React.FC<ReceiptBatchPickerProps> = ({
  items,
  selectedIndex,
  onSelect,
  onClose,
}) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();

  if (items.length < 2) return null;

  return (
    <View style={[styles.container, { backgroundColor: colors.surface }]}>
      <View style={styles.header}>
        <Text
          accessibilityRole="header"
          style={[styles.title, { color: colors.textPrimary }]}
        >
          {interpolate(t('menu_ia.receipt_items_title'), { count: items.length })}
        </Text>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={({ pressed }) => [
            styles.dismissBtn,
            { opacity: pressed ? 0.65 : 1 },
          ]}
        >
          <X size={18} color={colors.textSecondary} />
        </Pressable>
      </View>

      <View style={styles.list}>
        {items.map((item, idx) => {
          const isSelected = idx === selectedIndex;
          const safeDescription =
            typeof item.description === 'string' && item.description.trim().length > 0
              ? item.description.trim()
              : '—';
          const safeAmount = Number.isFinite(item.amount) ? item.amount : 0;
          const installmentCount =
            typeof item.installments === 'number' && Number.isFinite(item.installments)
              ? Math.floor(item.installments)
              : 0;
          const hasInstallments = installmentCount >= 2;
          const formattedAmount = formatMoney(safeAmount, language);
          const rowA11yLabel = hasInstallments
            ? `${safeDescription}, ${installmentCount}x, ${formattedAmount}`
            : `${safeDescription}, ${formattedAmount}`;
          return (
            <Pressable
              key={`${safeDescription}-${safeAmount}-${idx}`}
              onPress={() => onSelect(item, idx)}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected }}
              accessibilityLabel={rowA11yLabel}
              style={({ pressed }) => [
                styles.row,
                {
                  backgroundColor: isSelected ? colors.brandSoft : 'transparent',
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <View style={styles.rowLeft}>
                <Text
                  numberOfLines={1}
                  style={[styles.rowDesc, { color: colors.textPrimary }]}
                >
                  {safeDescription}
                </Text>
                {hasInstallments ? (
                  <Text style={[styles.rowMeta, { color: colors.textSecondary }]}>
                    {installmentCount}x
                  </Text>
                ) : null}
              </View>
              <View style={styles.rowRight}>
                <Text
                  style={[
                    styles.rowAmount,
                    { color: isSelected ? colors.brandText : colors.textPrimary },
                  ]}
                >
                  {formattedAmount}
                </Text>
                {isSelected && <Check size={16} color={colors.brandText} />}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 4,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 44,
  },
  title: {
    fontSize: 13,
    fontWeight: '700',
    flex: 1,
  },
  dismissBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -6,
  },
  list: {
    gap: 4,
    paddingBottom: 4,
  },
  row: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  rowLeft: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  rowDesc: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
  },
  rowMeta: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  rowAmount: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
