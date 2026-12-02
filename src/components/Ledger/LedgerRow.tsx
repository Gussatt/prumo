import React, { useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import Svg, { Path, Polyline } from 'react-native-svg';
import type { Transaction } from '../../db/db';
import { isWeekend, isToday } from 'date-fns';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { TypeIcon, type TransactionType } from './TypeIcon';
import { getBalanceSemaphore } from '../../utils/balanceStatus';
import { formatCurrency } from '../../utils/format';
import { AnimatedPop } from '../ui/Motion';

export { type TransactionType } from './TypeIcon';

const ALL_TYPES: TransactionType[] = ['income', 'expense', 'daily', 'savings', 'credit'];

interface CellProps {
  type: TransactionType;
  total: number;
  isVirtual: boolean;
  date: Date;
  onClick: (type: TransactionType, date: Date) => void;
  onLongPress: (type: TransactionType, date: Date) => void;
}

const LedgerCell = React.memo<CellProps>(({ type, total, isVirtual, date, onClick, onLongPress }) => {
  const { colors } = useAppTheme();
  const { language } = useLanguage();

  return (
    <Pressable
      onPress={() => onClick(type, date)}
      onLongPress={() => onLongPress(type, date)}
      style={({ pressed }) => [
        styles.cellContainer,
        { opacity: pressed ? 0.5 : total === 0 ? 0.44 : isVirtual ? 0.78 : 1 },
      ]}
    >
      <View style={styles.cellLeft}>
        <TypeIcon type={type} />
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
        {formatCurrency(total, language)}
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
  onCellClick: (type: TransactionType, date: Date) => void;
  onCellLongPress: (type: TransactionType, date: Date) => void;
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
    onCellClick,
    onCellLongPress,
    onToggleCheckIn,
  }) => {
    const { colors, isDark } = useAppTheme();
    const { language } = useLanguage();
    const initialCheckedRef = useRef(isCheckedIn);
    const shouldPopCheckIn = Boolean(isCheckedIn) && !initialCheckedRef.current;
    const semaphore = getBalanceSemaphore(balance, isDark);

    const activeTypes = filter === 'all' ? ALL_TYPES : [filter as TransactionType];
    const isWeekendRow = isWeekend(date);
    const isTodayRow = isToday(date);
    const isSingleFilter = filter !== 'all';

    return (
      <View
        style={[
          styles.rowContainer,
          {
            backgroundColor: isWeekendRow ? colors.surface : 'transparent',
            borderBottomColor: colors.border,
          },
        ]}
      >
        {/* Date Column (tap to toggle check-in) */}
        <Pressable
          onPress={() => onToggleCheckIn?.(dateKey)}
          style={[
            styles.dateCol,
            {
              backgroundColor: isTodayRow ? colors.primary : 'transparent',
              borderRightColor: colors.border,
              justifyContent: isSingleFilter ? 'center' : 'flex-start',
              paddingTop: isSingleFilter ? 0 : 10,
            },
          ]}
        >
          <Text
            style={[
              styles.dateText,
              {
                color: isTodayRow ? colors.bg : colors.textPrimary,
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
              <Svg width={20} height={20} viewBox="0 0 20 20">
                <Path d="M0,0 L20,0 L20,20 Z" fill={colors.balanceHealthy} />
                <Polyline
                  points="9,6 12,9.5 17,3.5"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth={2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </AnimatedPop>
          )}
        </Pressable>

        {/* Data Column */}
        <View style={styles.dataCol}>
          {activeTypes.map((type, idx) => {
            let total = 0;
            let isVirtual = false;
            for (const tx of transactions) {
              if (tx.type === type) {
                total += Number(tx.amount);
                if (tx.id.startsWith('virtual-')) isVirtual = true;
              }
            }
            return (
              <View
                key={type}
                style={[
                  styles.dataCellWrapper,
                  {
                    borderBottomWidth: idx < activeTypes.length - 1 ? 1 : 0,
                    borderBottomColor: colors.border,
                  },
                ]}
              >
                <LedgerCell
                  type={type}
                  total={total}
                  isVirtual={isVirtual}
                  date={date}
                  onClick={onCellClick}
                  onLongPress={onCellLongPress}
                />
              </View>
            );
          })}
        </View>

        {/* Balance Column */}
        <View
          style={[
            styles.balanceCol,
            {
              backgroundColor: semaphore.bg,
              justifyContent: isSingleFilter ? 'center' : 'flex-start',
              paddingTop: isSingleFilter ? 0 : 10,
            },
          ]}
        >
          <Text
            style={[styles.balanceText, { color: semaphore.text }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {formatCurrency(balance, language)}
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
  dateCol: {
    width: '12%',
    position: 'relative',
    borderRightWidth: 1,
    alignItems: 'center',
  },
  dateText: {
    fontSize: 19,
    fontWeight: '600',
    textAlign: 'center',
    width: '100%',
  },
  checkRibbon: {
    position: 'absolute',
    top: 0,
    right: 0,
  },
  dataCol: {
    flex: 1,
    flexDirection: 'column',
  },
  dataCellWrapper: {
    flex: 1,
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
