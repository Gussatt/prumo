import React, { useRef } from 'react';
import { View, Text, StyleSheet, Pressable } from 'react-native';
import Svg, { Path, Polyline } from 'react-native-svg';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { getBalanceColor } from '../../utils/balanceStatus';
import { formatCompactBalance } from '../../utils/format';
import { AnimatedPop } from '../ui/Motion';

interface HorizonteCellProps {
  day: number;
  balance: number;
  isChecked?: boolean;
  onToggle?: () => void;
}

export const HorizonteCell = React.memo<HorizonteCellProps>(
  ({ day, balance, isChecked, onToggle }) => {
    const { colors } = useAppTheme();
    const { language } = useLanguage();
    const initialCheckedRef = useRef(isChecked);
    const shouldPop = Boolean(isChecked) && !initialCheckedRef.current;

    return (
      <View style={[styles.container, { borderBottomColor: colors.border }]}>
        <Pressable
          onPress={onToggle}
          style={[
            styles.dayCol,
            { backgroundColor: colors.bg, borderRightColor: colors.border },
          ]}
        >
          <Text style={[styles.dayText, { color: colors.textPrimary }]}>{day}</Text>
          {isChecked && (
            <AnimatedPop style={styles.badgeContainer} triggerKey={isChecked} animateOnMount={shouldPop}>
              <Svg width={16} height={16} viewBox="0 0 16 16">
                <Path d="M0,0 L16,0 L16,16 Z" fill={colors.balanceHealthy} />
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
        <View
          style={[styles.balanceCol, { backgroundColor: getBalanceColor(balance, colors) }]}
        >
          <Text
            style={[styles.balanceText, { color: colors.balanceText }]}
            numberOfLines={1}
            adjustsFontSizeToFit
          >
            {formatCompactBalance(balance, language)}
          </Text>
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    height: 38,
    borderBottomWidth: 1,
    width: '100%',
  },
  dayCol: {
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRightWidth: 1,
    position: 'relative',
  },
  dayText: {
    fontSize: 13,
    fontWeight: '600',
  },
  badgeContainer: {
    position: 'absolute',
    top: 0,
    right: 0,
  },
  balanceCol: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  balanceText: {
    fontSize: 13,
    fontWeight: '600',
    color: '#1A1A1A',
  },
});
