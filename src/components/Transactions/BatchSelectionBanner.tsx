import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Info } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { interpolate } from '../../utils/interpolate';
import type { BatchSelectionSummary } from '../../utils/batchTransactions';

export interface BatchSelectionBannerProps {
  summary: BatchSelectionSummary;
  selectableCount: number;
  allVisibleSelected: boolean;
  onSelectAllOrClear: () => void;
  onClearSelection: () => void;
}

export const BatchSelectionBanner: React.FC<BatchSelectionBannerProps> = ({
  summary,
  selectableCount,
  allVisibleSelected,
  onSelectAllOrClear,
  onClearSelection,
}) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();

  const selectionCountLabel =
    summary.count === 0
      ? t('batch_tx.select_prompt')
      : summary.count === 1
        ? t('batch_tx.selected_one')
        : interpolate(t('batch_tx.selected_many'), { count: String(summary.count) });

  const inlineHintText =
    summary.hasRecurring && summary.hasPartialInstallments
      ? t('batch_tx.hint_both')
      : summary.hasRecurring
        ? t('batch_tx.hint_recurring')
        : summary.hasPartialInstallments
          ? t('batch_tx.hint_partial_installments')
          : null;

  return (
    <View style={styles.wrap}>
      <View style={[styles.banner, { backgroundColor: colors.surface }]}>
        <View style={styles.top}>
          <View style={styles.summaryTextWrap}>
            <Text
              style={[styles.countText, styles.tabularNums, { color: colors.textPrimary }]}
              numberOfLines={1}
            >
              {selectionCountLabel}
              {summary.count > 0 ? ` · ${formatMoney(summary.totalAmount, language)}` : ''}
            </Text>
          </View>
          <View style={styles.quickBtns}>
            {selectableCount > 0 && (
              <Pressable
                onPress={onSelectAllOrClear}
                hitSlop={6}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.chipBtn,
                  {
                    backgroundColor: allVisibleSelected ? colors.cardBg : colors.brandSoft,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: allVisibleSelected ? colors.textPrimary : colors.brandText },
                  ]}
                >
                  {allVisibleSelected
                    ? t('batch_tx.clear_selection')
                    : t('batch_tx.select_all')}
                </Text>
              </Pressable>
            )}
            {!allVisibleSelected && summary.count > 0 && (
              <Pressable
                onPress={onClearSelection}
                hitSlop={6}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.chipBtn,
                  {
                    backgroundColor: colors.cardBg,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: colors.textSecondary }]}>
                  {t('batch_tx.clear_selection')}
                </Text>
              </Pressable>
            )}
          </View>
        </View>

        {inlineHintText && (
          <View style={[styles.inlineHintRow, { backgroundColor: colors.brandSoft }]}>
            <Info size={14} color={colors.brandText} />
            <Text style={[styles.inlineHintText, { color: colors.brandText }]}>
              {inlineHintText}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  tabularNums: {
    fontVariant: ['tabular-nums'],
  },
  wrap: {
    paddingHorizontal: 16,
    marginBottom: 8,
    maxWidth: 760,
    width: '100%',
    alignSelf: 'center',
  },
  banner: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 16,
    width: '100%',
    gap: 8,
  },
  top: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    columnGap: 10,
    rowGap: 8,
    width: '100%',
  },
  summaryTextWrap: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 160,
  },
  countText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  quickBtns: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  chipBtn: {
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    justifyContent: 'center',
  },
  chipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  inlineHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  inlineHintText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
});
