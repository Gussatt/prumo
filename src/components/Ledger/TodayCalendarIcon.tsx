import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';

interface TodayCalendarIconProps {
  day?: number;
  size?: 'sm' | 'md';
}

/**
 * Prumo teal-accented Today badge displaying the current day of the month.
 */
export const TodayCalendarIcon = React.memo<TodayCalendarIconProps>(({ day, size = 'md' }) => {
  const { colors } = useAppTheme();
  const displayDay = day ?? new Date().getDate();
  const isSm = size === 'sm';

  return (
    <View
      style={[
        isSm ? styles.badgeSm : styles.badgeMd,
        {
          borderColor: colors.brandText,
          backgroundColor: colors.brandSoft,
        },
      ]}
    >
      <View
        style={[
          isSm ? styles.dotPillSm : styles.dotPillMd,
          { backgroundColor: colors.brandText },
        ]}
      />
      <Text
        style={[
          isSm ? styles.dayTextSm : styles.dayTextMd,
          { color: colors.brandText },
        ]}
      >
        {displayDay}
      </Text>
    </View>
  );
});

const styles = StyleSheet.create({
  badgeSm: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
  },
  badgeMd: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  dotPillSm: {
    width: 8,
    height: 2.5,
    borderRadius: 1.25,
  },
  dotPillMd: {
    width: 10,
    height: 3,
    borderRadius: 1.5,
  },
  dayTextSm: {
    fontSize: 10.5,
    lineHeight: 11.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  dayTextMd: {
    fontSize: 12.5,
    lineHeight: 13.5,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
});
