import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';

interface TodayCalendarIconProps {
  day?: number;
  size?: 'sm' | 'md';
}

/**
 * Playful App-do-Breno-inspired Today calendar badge with a vibrant brand top bar
 * and crisp tabular day numeral.
 */
export const TodayCalendarIcon = React.memo<TodayCalendarIconProps>(({ day, size = 'md' }) => {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const displayDay = day ?? new Date().getDate();
  const isSm = size === 'sm';

  return (
    <View
      accessibilityLabel={`${t('desktop.go_today')} ${displayDay}`}
      style={[
        isSm ? styles.badgeSm : styles.badgeMd,
        {
          backgroundColor: colors.cardBg,
          borderColor: colors.border,
        },
      ]}
    >
      <View
        style={[
          isSm ? styles.topBarSm : styles.topBarMd,
          { backgroundColor: colors.brand },
        ]}
      />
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
  );
});

const styles = StyleSheet.create({
  badgeSm: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
    overflow: 'hidden',
  },
  badgeMd: {
    width: 28,
    height: 28,
    borderRadius: 7,
    borderWidth: 1,
    overflow: 'hidden',
  },
  topBarSm: {
    height: 6,
    width: '100%',
  },
  topBarMd: {
    height: 7.5,
    width: '100%',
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
