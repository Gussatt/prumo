import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { getBalanceSemaphore } from '../../utils/balanceStatus';

interface Props {
  balances: number[];
  /**
   * 'bands' / 'pills': Compact 3x3 mosaic forecast icon for desktop sidebar 24x24 slot.
   * 'grid': Luminous 3x3 jewel mosaic badge for mobile top bar.
   */
  variant?: 'grid' | 'bands' | 'pills';
}

const MOSAIC_FALLBACK_LIGHT = [
  '#FBBF24', '#FB923C', '#F472B6',
  '#4ADE80', '#F43F5E', '#A78BFA',
  '#22C55E', '#EC4899', '#F59E0B',
];

const MOSAIC_FALLBACK_DARK = [
  '#FBBF24', '#FB923C', '#F472B6',
  '#4ADE80', '#FB7185', '#A78BFA',
  '#34D399', '#EC4899', '#F59E0B',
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
    <View
      style={[
        isSm ? styles.frameSm : styles.frameMd,
        {
          backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : 'rgba(31,26,23,0.05)',
          borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(31,26,23,0.1)',
        },
      ]}
    >
      <View style={isSm ? styles.gridSm : styles.gridMd}>
        {tiles.map((bg, i) => (
          <View
            key={i}
            style={[
              isSm ? styles.tileSm : styles.tileMd,
              { backgroundColor: bg },
            ]}
          >
            <View
              style={[
                styles.tileSheen,
                { opacity: isDark ? 0.18 : 0.28 },
              ]}
            />
          </View>
        ))}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  frameSm: {
    width: 24,
    height: 24,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  frameMd: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gridSm: {
    width: 18,
    height: 18,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 1.5,
    alignContent: 'center',
    justifyContent: 'center',
  },
  tileSm: {
    width: 5,
    height: 5,
    borderRadius: 1.5,
    overflow: 'hidden',
  },
  gridMd: {
    width: 24,
    height: 24,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 2,
    alignContent: 'center',
    justifyContent: 'center',
  },
  tileMd: {
    width: 6.5,
    height: 6.5,
    borderRadius: 2.2,
    overflow: 'hidden',
  },
  tileSheen: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 2,
    backgroundColor: '#FFFFFF',
  },
});
