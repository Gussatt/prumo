import React, { useRef } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import { Check } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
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
    const { maskDisplay } = usePrivacy();
    const initialCheckedRef = useRef(isChecked);
    const shouldPop = Boolean(isChecked) && !initialCheckedRef.current;
    const semaphore = getBalanceSemaphore(balance, isDark, colorScheme);
    const displayBalance = maskDisplay(formatCompactBalance(balance, language));
    const checkInA11yLabel =
      language === 'pt'
        ? `Dia ${day}, ${isChecked ? 'marcado' : 'não marcado'}`
        : `Day ${day}, ${isChecked ? 'checked in' : 'not checked in'}`;
    const balanceA11yLabel =
      language === 'pt'
        ? `Dia ${day}, saldo ${displayBalance}`
        : `Day ${day}, balance ${displayBalance}`;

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
          accessibilityRole="button"
          accessibilityLabel={checkInA11yLabel}
          accessibilityState={{ checked: Boolean(isChecked) }}
          style={[
            styles.dayCol,
            {
              width: 38,
              backgroundColor: isTodayCell ? colors.brand : colors.bg,
            },
          ]}
        >
          <View style={styles.dayRow}>
            <Text
              style={[
                styles.dayText,
                { color: isTodayCell ? colors.brandOn : colors.textPrimary },
              ]}
            >
              {day}
            </Text>
            {isChecked && (
              <AnimatedPop triggerKey={isChecked} animateOnMount={shouldPop}>
                <Check
                  size={9}
                  color={isTodayCell ? colors.brandOn : colors.brandText}
                  strokeWidth={2.8}
                />
              </AnimatedPop>
            )}
          </View>
        </Pressable>

        <Pressable
          onPress={onPressBalance}
          disabled={!onPressBalance}
          accessibilityRole="button"
          accessibilityLabel={balanceA11yLabel}
          style={[
            styles.balanceCol,
            {
              backgroundColor: semaphore.bg,
            },
          ]}
        >
          <Text
            style={[styles.balanceText, { color: semaphore.text }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {displayBalance}
          </Text>
        </Pressable>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
    width: '100%',
  },
  dayCol: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
  },
  dayText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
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
    fontVariant: ['tabular-nums'],
  },
});
