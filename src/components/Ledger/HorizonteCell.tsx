import React, { useRef } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Check } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { getBalanceSemaphore } from '../../utils/balanceStatus';
import { formatCompactBalance } from '../../utils/format';
import { AnimatedPop } from '../ui/Motion';

interface HorizonteCellProps {
  day: number;
  balance: number;
  isTodayCell?: boolean;
  isChecked?: boolean;
  compact?: boolean;
  onToggle?: () => void;
  onPressBalance?: () => void;
}

export const HorizonteCell = React.memo<HorizonteCellProps>(
  ({ day, balance, isTodayCell, isChecked, compact, onToggle, onPressBalance }) => {
    const { colors, isDark, colorScheme } = useAppTheme();
    const { language } = useLanguage();
    const initialCheckedRef = useRef(isChecked);
    const shouldPop = Boolean(isChecked) && !initialCheckedRef.current;
    const semaphore = getBalanceSemaphore(balance, isDark, colorScheme);

    return (
      <View
        style={[
          styles.container,
          {
            height: compact ? 32 : 38,
            borderBottomColor: isTodayCell ? colors.textPrimary : colors.cellBorder,
          },
        ]}
      >
        <Pressable
          onPress={onToggle}
          style={[
            styles.dayCol,
            {
              width: 40,
              backgroundColor: isTodayCell ? colors.brand : colors.bg,
              borderRightColor: colors.cellBorder,
            },
          ]}
        >
          <Text
            style={[
              styles.dayText,
              { color: isTodayCell ? colors.brandOn : colors.textPrimary },
            ]}
          >
            {day}
          </Text>
          {isChecked && (
            <AnimatedPop
              style={styles.badgeContainer}
              triggerKey={isChecked}
              animateOnMount={shouldPop}
            >
              <View style={[styles.checkDot, { backgroundColor: colors.green }]}>
                <Check size={8} color="#FFFFFF" strokeWidth={3} />
              </View>
            </AnimatedPop>
          )}
        </Pressable>

        <Pressable
          onPress={onPressBalance}
          disabled={!onPressBalance}
          style={[
            styles.balanceCol,
            {
              backgroundColor: semaphore.bg,
              borderLeftWidth: 3,
              borderLeftColor: semaphore.accent,
            },
          ]}
        >
          <Text
            style={[styles.balanceText, { color: semaphore.text }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {formatCompactBalance(balance, language)}
          </Text>
        </Pressable>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    width: '100%',
  },
  dayCol: {
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
    position: 'relative',
  },
  dayText: {
    fontSize: 12,
    fontWeight: '700',
  },
  badgeContainer: {
    position: 'absolute',
    top: 2,
    right: 2,
  },
  checkDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  balanceCol: {
    flex: 1,
    alignItems: 'flex-end',
    justifyContent: 'center',
    paddingHorizontal: 8,
  },
  balanceText: {
    fontSize: 12,
    fontWeight: '700',
  },
});
