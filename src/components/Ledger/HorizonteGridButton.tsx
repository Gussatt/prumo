import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { getBalanceSemaphore } from '../../utils/balanceStatus';

interface Props {
  balances: number[];
  /**
   * 'bands' / 'pills': Compact 3x3 mosaic forecast icon for desktop sidebar 24x24 slot.
   * 'grid': Lively 3x3 colorful pastel mosaic badge for mobile top bar.
   */
  variant?: 'grid' | 'bands' | 'pills';
}

const MOSAIC_FALLBACK_LIGHT = [
  '#FBBF24', '#FB923C', '#F472B6',
  '#FDE68A', '#F43F5E', '#A78BFA',
  '#FDBA74', '#EC4899', '#F59E0B',
];

const MOSAIC_FALLBACK_DARK = [
  '#FBBF24', '#FB923C', '#F472B6',
  '#FDE68A', '#FB7185', '#A78BFA',
  '#FDBA74', '#EC4899', '#F59E0B',
];

export const HorizonteGridButton = React.memo(({ balances, variant = 'grid' }: Props) => {
  const { isDark, colorScheme } = useAppTheme();
  const isSm = variant === 'bands' || variant === 'pills';
  const fallbacks = isDark ? MOSAIC_FALLBACK_DARK : MOSAIC_FALLBACK_LIGHT;

  const tiles = Array.from({ length: 9 }, (_, idx) => {
    const val = balances[idx];
    if (val !== undefined && Number.isFinite(val)) {
      return getBalanceSemaphore(val, isDark, colorScheme).accent;
    }
    return fallbacks[idx];
  });

  return (
    <View style={isSm ? styles.gridSm : styles.gridMd}>
      {tiles.map((bg, i) => (
        <View
          key={i}
          style={[
            isSm ? styles.tileSm : styles.tileMd,
            { backgroundColor: bg },
          ]}
        />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  gridSm: {
    width: 22,
    height: 22,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 2,
    alignContent: 'center',
    justifyContent: 'center',
  },
  tileSm: {
    width: 6,
    height: 6,
    borderRadius: 1.8,
  },
  gridMd: {
    width: 26,
    height: 26,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 2.5,
    alignContent: 'center',
    justifyContent: 'center',
  },
  tileMd: {
    width: 7,
    height: 7,
    borderRadius: 2,
  },
});
