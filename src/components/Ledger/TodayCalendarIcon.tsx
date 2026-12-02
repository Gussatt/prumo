import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';

interface TodayCalendarIconProps {
  day?: number;
  size?: 'sm' | 'md';
}

/**
 * Orange-topped calendar icon showing today's day number.
 * `size="sm"` fits cleanly in a 24x24 desktop sidebar icon slot; `size="md"` fits mobile headers.
 */
export const TodayCalendarIcon = React.memo<TodayCalendarIconProps>(({ day, size = 'md' }) => {
  const { colors, isDark } = useAppTheme();
  const displayDay = day ?? new Date().getDate();
  const isSm = size === 'sm';

  return (
    <View style={isSm ? styles.wrapperSm : styles.wrapper}>
      <View style={isSm ? styles.pinsRowSm : styles.pinsRow}>
        <View style={[isSm ? styles.pinSm : styles.pin, { backgroundColor: colors.textPrimary }]} />
        <View style={[isSm ? styles.pinSm : styles.pin, { backgroundColor: colors.textPrimary }]} />
      </View>
      <View
        style={[
          isSm ? styles.cardSm : styles.card,
          { backgroundColor: isDark ? colors.surface : '#EDEDEE' },
        ]}
      >
        <View style={[isSm ? styles.topStripSm : styles.topStrip, { backgroundColor: colors.brand }]} />
        <View style={styles.body}>
          <Text style={[isSm ? styles.dayTextSm : styles.dayText, { color: colors.textPrimary }]}>
            {displayDay}
          </Text>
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
  wrapperSm: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'flex-end',
    paddingBottom: 2,
  },
  pinsRow: {
    position: 'absolute',
    top: 1,
    width: 18,
    flexDirection: 'row',
    justifyContent: 'space-between',
    zIndex: 2,
  },
  pinsRowSm: {
    position: 'absolute',
    top: 1,
    width: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    zIndex: 2,
  },
  pin: {
    width: 3,
    height: 6,
    borderRadius: 1.5,
  },
  pinSm: {
    width: 2,
    height: 4,
    borderRadius: 1,
  },
  card: {
    width: 28,
    height: 28,
    borderRadius: 5,
    overflow: 'hidden',
  },
  cardSm: {
    width: 20,
    height: 19,
    borderRadius: 4,
    overflow: 'hidden',
  },
  topStrip: {
    height: 7,
    width: '100%',
  },
  topStripSm: {
    height: 5,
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
  dayTextSm: {
    fontSize: 10.5,
    lineHeight: 12,
    fontWeight: '800',
  },
});
