import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';

interface TodayCalendarIconProps {
  day?: number;
}

/**
 * Official App do Breno orange-topped calendar icon showing today's day number.
 */
export const TodayCalendarIcon = React.memo<TodayCalendarIconProps>(({ day }) => {
  const { colors, isDark } = useAppTheme();
  const displayDay = day ?? new Date().getDate();

  return (
    <View style={styles.wrapper}>
      <View style={styles.pinsRow}>
        <View style={[styles.pin, { backgroundColor: colors.textPrimary }]} />
        <View style={[styles.pin, { backgroundColor: colors.textPrimary }]} />
      </View>
      <View style={[styles.card, { backgroundColor: isDark ? colors.surface : '#E5E7EB' }]}>
        <View style={[styles.topStrip, { backgroundColor: colors.brand }]} />
        <View style={styles.body}>
          <Text style={[styles.dayText, { color: colors.textPrimary }]}>{displayDay}</Text>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrapper: {
    width: 30,
    height: 32,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  pinsRow: {
    position: 'absolute',
    top: 1,
    width: 18,
    flexDirection: 'row',
    justifyContent: 'space-between',
    zIndex: 2,
  },
  pin: {
    width: 3,
    height: 6,
    borderRadius: 1.5,
  },
  card: {
    width: 28,
    height: 28,
    borderRadius: 5,
    overflow: 'hidden',
  },
  topStrip: {
    height: 7,
    width: '100%',
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayText: {
    fontSize: 13,
    fontWeight: '800',
    marginTop: -1,
  },
});
