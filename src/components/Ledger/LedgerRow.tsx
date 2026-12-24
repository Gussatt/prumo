import React, { useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import { Check, Plus } from 'lucide-react-native';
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
  const { colors } = useAppTheme();
  const { language } = useLanguage();
  const { formatMoney } = usePrivacy();

  return (
    <Pressable
      onPress={() => onClick(type, date, total, isVirtual)}
      onLongPress={() => onLongPress(type, date)}
      style={({ pressed }) => [
        styles.cellContainer,
        { opacity: pressed ? 0.5 : total === 0 ? 0.44 : isVirtual ? 0.78 : 1 },
      ]}
    >
      <View style={styles.cellLeft}>
        <TypeIcon type={type} size={24} />
      </View>
      <Text
        style={{
          color:
            type === 'income' && total > 0
              ? colors.green
              : isVirtual
                ? colors.pink
                : colors.textPrimary,
          fontSize: 16,
          fontStyle: isVirtual ? 'italic' : 'normal',
        }}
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
    const showDateQuickAdd =
      compactMode && filter === 'all' && visibleTypes.length > 0 && Boolean(onQuickAddDay);

    return (
      <View
        style={[
          styles.rowContainer,
          isSingleFilter && styles.singleFilterRow,
          {
            backgroundColor: isWeekendRow ? colors.surface : 'transparent',
            borderBottomColor: colors.border,
          },
        ]}
      >
        {/* Date Column (tap day number to toggle check-in; sibling + button for quick add) */}
        <View
          style={[
            styles.dateCol,
            {
              backgroundColor: isTodayRow ? colors.brand : 'transparent',
              borderRightColor: colors.border,
            },
          ]}
        >
          <Pressable
            onPress={() => onToggleCheckIn?.(dateKey)}
            style={[
              styles.dateCheckPressable,
              {
                justifyContent: isSingleHeightRow && !showDateQuickAdd ? 'center' : 'flex-start',
                paddingTop: isSingleHeightRow && !showDateQuickAdd ? 0 : showDateQuickAdd ? 5 : 10,
              },
            ]}
          >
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
                style={styles.checkRibbon}
                triggerKey={isCheckedIn}
                animateOnMount={shouldPopCheckIn}
              >
                <View style={[styles.checkDot, { backgroundColor: colors.green }]}>
                  <Check size={9} color="#FFFFFF" strokeWidth={3} />
                </View>
              </AnimatedPop>
            )}
          </Pressable>

          {showDateQuickAdd && (
            <Pressable
              onPress={() => onQuickAddDay?.(date)}
              hitSlop={6}
              accessibilityRole="button"
              accessibilityLabel={t('ledger.quick_add_day')}
              style={({ pressed }) => [
                styles.dateQuickAddBtn,
                {
                  borderColor: isTodayRow ? 'rgba(255,255,255,0.35)' : colors.border,
                  backgroundColor: isTodayRow ? 'rgba(255,255,255,0.16)' : colors.surface,
                  opacity: pressed ? 0.55 : 0.88,
                },
              ]}
            >
              <Plus
                size={11}
                color={isTodayRow ? colors.brandOn : colors.textSecondary}
                strokeWidth={2.5}
              />
            </Pressable>
          )}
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
                { opacity: pressed ? 0.55 : 1 },
              ]}
            >
              <View
                style={[
                  styles.emptyQuickAddBadge,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                ]}
              >
                <Plus size={14} color={colors.textMuted} strokeWidth={2.25} />
              </View>
            </Pressable>
          ) : (
            visibleTypes.map((type, idx) => (
              <View
                key={type}
                style={[
                  styles.dataCellWrapper,
                  {
                    borderBottomWidth: idx < visibleTypes.length - 1 ? 1 : 0,
                    borderBottomColor: colors.border,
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
        <View
          style={[
            styles.balanceCol,
            {
              backgroundColor: semaphore.bg,
              borderLeftWidth: 3,
              borderLeftColor: semaphore.accent,
              justifyContent: isSingleHeightRow ? 'center' : 'flex-start',
              paddingTop: isSingleHeightRow ? 0 : 10,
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
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  cellContainer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 14,
    flex: 1,
  },
  cellLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  rowContainer: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    minHeight: 48,
  },
  singleFilterRow: {
    height: 49,
  },
  dateCol: {
    width: '12%',
    position: 'relative',
    borderRightWidth: 1,
    alignItems: 'center',
  },
  dateCheckPressable: {
    flex: 1,
    width: '100%',
    alignItems: 'center',
    position: 'relative',
  },
  dateText: {
    fontSize: 19,
    fontWeight: '600',
    textAlign: 'center',
    width: '100%',
  },
  dateQuickAddBtn: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 5,
  },
  checkRibbon: {
    position: 'absolute',
    top: 3,
    right: 3,
  },
  checkDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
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
    justifyContent: 'flex-start',
  },
  emptyQuickAddBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceCol: {
    width: '40%',
    alignItems: 'flex-end',
    paddingHorizontal: 14,
  },
  balanceText: {
    color: '#1A1A1A',
    fontWeight: '600',
    fontSize: 16,
    textAlign: 'right',
    width: '100%',
  },
});
