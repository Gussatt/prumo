import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';

interface TodayCalendarIconProps {
  day?: number;
  size?: 'sm' | 'md';
}

/**
 * Tactile App-do-Breno-inspired Today tear-off calendar badge with twin top
 * binding pegs, vibrant brand header bar, subtle top sheen, and tabular day numeral.
 */
export const TodayCalendarIcon = React.memo<TodayCalendarIconProps>(({ day, size = 'md' }) => {
  const { colors, isDark } = useAppTheme();
  const { t } = useLanguage();
  const displayDay = day ?? new Date().getDate();
  const isSm = size === 'sm';
  const pegColor = isDark ? '#F5EFE6' : colors.primary;

  return (
    <View
      accessibilityLabel={`${t('desktop.go_today')} ${displayDay}`}
      style={isSm ? styles.outerSm : styles.outerMd}
    >
      {/* Twin top binding pegs */}
      <View style={isSm ? styles.pegsRowSm : styles.pegsRowMd}>
        <View
          style={[
            isSm ? styles.pegSm : styles.pegMd,
            { backgroundColor: pegColor },
          ]}
        />
        <View
          style={[
            isSm ? styles.pegSm : styles.pegMd,
            { backgroundColor: pegColor },
          ]}
        />
      </View>

      {/* Elevated calendar card body */}
      <View
        style={[
          isSm ? styles.badgeSm : styles.badgeMd,
          {
            backgroundColor: colors.cardBg,
            borderColor: isDark ? 'rgba(255,255,255,0.16)' : 'rgba(31,26,23,0.14)',
          },
        ]}
      >
        <View
          style={[
            isSm ? styles.topBarSm : styles.topBarMd,
            { backgroundColor: colors.brand },
          ]}
        >
          <View
            style={[
              styles.topSheen,
              { opacity: isDark ? 0.2 : 0.26 },
            ]}
          />
        </View>
        <View style={styles.body}>
          <Text
            style={[
              isSm ? styles.dayTextSm : styles.dayTextMd,
              { color: colors.textPrimary },
            ]}
          >
            {displayDay}
          </Text>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  outerSm: {
    width: 24,
    height: 26,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  outerMd: {
    width: 28,
    height: 30,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  pegsRowSm: {
    position: 'absolute',
    top: 0,
    left: 5,
    right: 5,
    flexDirection: 'row',
    justifyContent: 'space-between',
    zIndex: 2,
  },
  pegsRowMd: {
    position: 'absolute',
    top: 0,
    left: 6,
    right: 6,
    flexDirection: 'row',
    justifyContent: 'space-between',
    zIndex: 2,
  },
  pegSm: {
    width: 3,
    height: 5,
    borderRadius: 1.5,
  },
  pegMd: {
    width: 3.5,
    height: 6,
    borderRadius: 1.75,
  },
  badgeSm: {
    width: 24,
    height: 23,
    borderRadius: 6,
    borderWidth: 1,
    overflow: 'hidden',
  },
  badgeMd: {
    width: 28,
    height: 27,
    borderRadius: 7,
    borderWidth: 1,
    overflow: 'hidden',
  },
  topBarSm: {
    height: 6,
    width: '100%',
    overflow: 'hidden',
  },
  topBarMd: {
    height: 7.5,
    width: '100%',
    overflow: 'hidden',
  },
  topSheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 2.5,
    backgroundColor: '#FFFFFF',
  },
  body: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayTextSm: {
    fontSize: 10.5,
    lineHeight: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  dayTextMd: {
    fontSize: 12.5,
    lineHeight: 13.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
