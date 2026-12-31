import React, { useRef } from 'react';
import { View, Text, Pressable, StyleSheet } from 'react-native';
import Svg, { Path, Polygon } from 'react-native-svg';
import type { Transaction } from '../../db/db';
import { isWeekend, isToday } from 'date-fns';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { TypeIcon, type TransactionType } from './TypeIcon';
import { getBalanceSemaphore } from '../../utils/balanceStatus';
import { getContrastOnHex } from '../../utils/color';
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
      <View style={styles.cellLeft}>
        <TypeIcon
          type={type}
          size={23}
          muted={total === 0}
          isVirtual={isVirtual}
        />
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
          {isCheckedIn && (() => {
            const ribbonFill = isTodayRow
              ? colors.brandOn
              : isDark
                ? colors.greenDark
                : colors.green;
            const ribbonInk = getContrastOnHex(ribbonFill);
            return (
              <View pointerEvents="none" style={styles.checkRibbonWrap}>
                <AnimatedPop
                  triggerKey={isCheckedIn}
                  animateOnMount={shouldPopCheckIn}
                >
                  <Svg width={18} height={18} viewBox="0 0 18 18" fill="none">
                    <Polygon points="0,0 18,0 18,18" fill={ribbonFill} />
                    <Path
                      d="M9.6 5.4 L11.5 7.3 L15.2 3.5"
                      stroke={ribbonInk}
                      strokeWidth={1.8}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </Svg>
                </AnimatedPop>
              </View>
            );
          })()}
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
    position: 'relative',
    overflow: 'hidden',
  },
  checkRibbonWrap: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 18,
    height: 18,
    zIndex: 2,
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
