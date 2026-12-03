import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { getBalanceSemaphore } from '../../utils/balanceStatus';

interface Props {
  balances: number[];
  /**
   * 'bands' / 'pills': Prumo ascending 3-bar forecast icon for the desktop sidebar 24x24 slot.
   * 'grid': Prumo 4-bar ascending forecast badge for the mobile top bar.
   */
  variant?: 'grid' | 'bands' | 'pills';
}

const BAR_HEIGHTS_SM = [9, 13, 17];
const BAR_HEIGHTS_MD = [8, 12, 15, 18];

export const HorizonteGridButton = React.memo(({ balances, variant = 'grid' }: Props) => {
  const { colors, isDark, colorScheme } = useAppTheme();

  if (variant === 'bands' || variant === 'pills') {
    return (
      <View
        style={[
          styles.sidebarBox,
          { backgroundColor: colors.surface, borderColor: colors.border },
        ]}
      >
        {BAR_HEIGHTS_SM.map((h, i) => {
          const val = balances[i];
          const tone =
            val !== undefined && Number.isFinite(val)
              ? getBalanceSemaphore(val, isDark, colorScheme).accent
              : colors.textMuted;
          return (
            <View
              key={i}
              style={[
                styles.barSm,
                { height: h, backgroundColor: tone },
              ]}
            />
          );
        })}
      </View>
    );
  }

  return (
    <View
      style={[
        styles.mobileBox,
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
    >
      {BAR_HEIGHTS_MD.map((h, i) => {
        const val = balances[i];
        const tone =
          val !== undefined && Number.isFinite(val)
            ? getBalanceSemaphore(val, isDark, colorScheme).accent
            : colors.textMuted;
        return (
          <View
            key={i}
            style={[
              styles.barMd,
              { height: h, backgroundColor: tone },
            ]}
          />
        );
      })}
    </View>
  );
});

const styles = StyleSheet.create({
  sidebarBox: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
    paddingHorizontal: 3.5,
    paddingBottom: 3,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
  },
  barSm: {
    width: 4,
    borderRadius: 2,
  },
  mobileBox: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 4,
    paddingBottom: 4,
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
  },
  barMd: {
    width: 3.5,
    borderRadius: 2,
  },
});
