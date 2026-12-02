import React, { useRef } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import Svg, { Path, Polyline } from 'react-native-svg';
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
    const { colors, isDark } = useAppTheme();
    const { language } = useLanguage();
    const initialCheckedRef = useRef(isChecked);
    const shouldPop = Boolean(isChecked) && !initialCheckedRef.current;
    const semaphore = getBalanceSemaphore(balance, isDark);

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
              width: compact ? 40 : 40,
              backgroundColor: isTodayCell ? colors.textPrimary : colors.bg,
              borderRightColor: colors.cellBorder,
            },
          ]}
        >
          <Text
            style={[
              styles.dayText,
              { color: isTodayCell ? colors.bg : colors.textPrimary },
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
              <Svg width={16} height={16} viewBox="0 0 16 16">
                <Path d="M0,0 L16,0 L16,16 Z" fill={colors.green} />
                <Polyline
                  points="6.5,4.5 9,7.5 13.5,2.5"
                  fill="none"
                  stroke="#fff"
                  strokeWidth={1.7}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </Svg>
            </AnimatedPop>
          )}
        </Pressable>

        <Pressable
          onPress={onPressBalance}
          disabled={!onPressBalance}
          style={[styles.balanceCol, { backgroundColor: semaphore.bg }]}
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
    top: 0,
    right: 0,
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
