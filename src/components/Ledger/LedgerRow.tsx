import React, { useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Check } from 'lucide-react-native';
import type { Transaction } from '../../db/db';
import { isWeekend, isToday } from 'date-fns';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { TypeIcon, type TransactionType } from './TypeIcon';
import { getBalanceSemaphore } from '../../utils/balanceStatus';
import { getVisibleRowTypes } from '../../utils/ledgerWindow';
import { AnimatedPop } from '../ui/Motion';

export { type TransactionType } from './TypeIcon';

interface CellProps {
  type: TransactionType;
  total: number;
  isVirtual: boolean;
  date: Date;
  onClick: (type: TransactionType, date: Date, total: number, isVirtual: boolean) => void;
  onLongPress: (type: TransactionType, date: Date) => void;
}

const LedgerCell = React.memo<CellProps>(({ type, total, isVirtual, date, onClick, onLongPress }) => {
  const { colors, isDark } = useAppTheme();
  const { language } = useLanguage();
  const { formatMoney } = usePrivacy();

  return (
    <Pressable
      onPress={() => onClick(type, date, total, isVirtual)}
      onLongPress={() => onLongPress(type, date)}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.cellContainer,
        { opacity: pressed ? 0.55 : 1 },
      ]}
    >
      <View
        style={[
          styles.cellLeft,
          { opacity: total === 0 ? 0.45 : isVirtual ? 0.78 : 1 },
        ]}
      >
        <TypeIcon type={type} size={23} />
      </View>
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[
          styles.amountText,
          {
            color:
              total === 0
                ? colors.textMuted
                : type === 'income' && total > 0
                  ? isDark
                    ? colors.greenDark
                    : colors.green
                  : isVirtual
                    ? isDark
                      ? colors.pinkDark
                      : colors.pink
                    : colors.textPrimary,
            fontStyle: isVirtual ? 'italic' : 'normal',
          },
        ]}
      >
        {formatMoney(total, language)}
      </Text>
    </Pressable>
  );
});

interface LedgerRowProps {
  date: Date;
  dateKey: string;
  transactions: Transaction[];
  balance: number;
  isCheckedIn: boolean;
  filter: string;
  compactMode: boolean;
  onCellClick: (type: TransactionType, date: Date, total: number, isVirtual: boolean) => void;
  onCellLongPress: (type: TransactionType, date: Date) => void;
  onQuickAddDay?: (date: Date) => void;
  onToggleCheckIn?: (dateKey: string) => void;
}

export const LedgerRow = React.memo<LedgerRowProps>(
  ({
    date,
    dateKey,
    transactions,
    balance,
    isCheckedIn,
    filter,
    compactMode,
    onCellClick,
    onCellLongPress,
    onQuickAddDay,
    onToggleCheckIn,
  }) => {
    const { colors, isDark, colorScheme } = useAppTheme();
    const { language, t } = useLanguage();
    const { formatMoney } = usePrivacy();
    const initialCheckedRef = useRef(isCheckedIn);
    const shouldPopCheckIn = Boolean(isCheckedIn) && !initialCheckedRef.current;
    const semaphore = getBalanceSemaphore(balance, isDark, colorScheme);

    const totals: Record<TransactionType, number> = {
      income: 0,
      expense: 0,
      daily: 0,
      savings: 0,
      credit: 0,
    };
    const virtualFlags: Record<TransactionType, boolean> = {
      income: false,
      expense: false,
      daily: false,
      savings: false,
      credit: false,
    };
    for (const tx of transactions) {
      totals[tx.type] += Number(tx.amount);
      if (tx.id.startsWith('virtual-')) {
        virtualFlags[tx.type] = true;
      }
    }

    const visibleTypes = getVisibleRowTypes({
      filter,
      compactMode,
      totals,
      hasVirtualDaily: virtualFlags.daily,
    });

    const isWeekendRow = isWeekend(date);
    const isTodayRow = isToday(date);
    const isSingleFilter = filter !== 'all';
    const isSingleHeightRow = isSingleFilter || visibleTypes.length <= 1;

    return (
      <View
        style={[
          styles.rowContainer,
          isSingleFilter && styles.singleFilterRow,
          {
            backgroundColor: isWeekendRow ? colors.weekendBg : 'transparent',
            borderBottomColor: colors.cellBorder,
          },
        ]}
      >
        {/* Date Column (tap day number to toggle check-in) */}
        <View
          style={[
            styles.dateCol,
            {
              backgroundColor: isTodayRow ? colors.brand : 'transparent',
            },
          ]}
        >
          <Pressable
            onPress={() => onToggleCheckIn?.(dateKey)}
            onLongPress={() => onQuickAddDay?.(date)}
            accessibilityRole="button"
            style={[
              styles.dateCheckPressable,
              {
                justifyContent: isSingleHeightRow ? 'center' : 'flex-start',
                paddingTop: isSingleHeightRow ? 0 : 12,
              },
            ]}
          >
            <View style={styles.dateNumRow}>
              <Text
                style={[
                  styles.dateText,
                  {
                    color: isTodayRow ? colors.brandOn : colors.textPrimary,
                  },
                ]}
              >
                {date.getDate()}
              </Text>
              {isCheckedIn && (
                <AnimatedPop
                  triggerKey={isCheckedIn}
                  animateOnMount={shouldPopCheckIn}
                >
                  <Check
                    size={11}
                    color={isTodayRow ? colors.brandOn : colors.brandText}
                    strokeWidth={2.8}
                  />
                </AnimatedPop>
              )}
            </View>
          </Pressable>
        </View>

        {/* Data Column */}
        <View style={styles.dataCol}>
          {visibleTypes.length === 0 ? (
            <Pressable
              onPress={() => onQuickAddDay?.(date)}
              accessibilityRole="button"
              accessibilityLabel={t('ledger.quick_add_day')}
              style={({ pressed }) => [
                styles.emptyQuickAddCell,
                { opacity: pressed ? 0.5 : 1 },
              ]}
            >
              <Text style={[styles.emptyDash, { color: colors.textGhost }]}>—</Text>
            </Pressable>
          ) : (
            visibleTypes.map((type, idx) => (
              <View
                key={type}
                style={[
                  styles.dataCellWrapper,
                  {
                    borderBottomWidth: idx < visibleTypes.length - 1 ? StyleSheet.hairlineWidth : 0,
                    borderBottomColor: colors.cellBorder,
                  },
                ]}
              >
                <LedgerCell
                  type={type}
                  total={totals[type]}
                  isVirtual={virtualFlags[type]}
                  date={date}
                  onClick={onCellClick}
                  onLongPress={onCellLongPress}
                />
              </View>
            ))
          )}
        </View>

        {/* Balance Column */}
        <Pressable
          onPress={() => onQuickAddDay?.(date)}
          accessibilityRole="button"
          style={[
            styles.balanceCol,
            {
              backgroundColor: semaphore.bg,
              justifyContent: isSingleHeightRow ? 'center' : 'flex-start',
              paddingTop: isSingleHeightRow ? 0 : 12,
            },
          ]}
        >
          <Text
            style={[styles.balanceText, { color: semaphore.text }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {formatMoney(balance, language)}
          </Text>
        </Pressable>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  cellContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 11,
    paddingHorizontal: 14,
    flex: 1,
  },
  cellLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  amountText: {
    flexShrink: 1,
    fontSize: 15.5,
    fontWeight: '600',
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  rowContainer: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 48,
  },
  singleFilterRow: {
    height: 49,
  },
  dateCol: {
    width: '13%',
    minWidth: 44,
    alignItems: 'center',
  },
  dateCheckPressable: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
  },
  dateNumRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  dateText: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  dataCol: {
    flex: 1,
    flexDirection: 'column',
  },
  dataCellWrapper: {
    flex: 1,
  },
  emptyQuickAddCell: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  emptyDash: {
    fontSize: 15,
    fontWeight: '500',
  },
  balanceCol: {
    width: '40%',
    alignItems: 'flex-end',
    paddingHorizontal: 14,
  },
  balanceText: {
    fontWeight: '700',
    fontSize: 15.5,
    textAlign: 'right',
    width: '100%',
    fontVariant: ['tabular-nums'],
  },
});
