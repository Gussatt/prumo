import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { getBalanceSemaphore } from '../../utils/balanceStatus';

interface Props {
  balances: number[];
  /**
   * 'bands' (alias 'pills'): 1x3 stacked 20x6px horizontal bands inside a 24x24px box
   *   forming a 20x20px rounded-square (rx=4) silhouette with 1px slits — exact desktop sidebar icon.
   * 'grid': 3x3 semaphore grid with rounded outer corners — mobile top bar icon.
   */
  variant?: 'grid' | 'bands' | 'pills';
}

export const HorizonteGridButton = React.memo(({ balances, variant = 'grid' }: Props) => {
  const { colors, isDark } = useAppTheme();

  if (variant === 'bands' || variant === 'pills') {
    return (
      <View style={[styles.bandsContainer, { backgroundColor: colors.bg }]}>
        {[0, 1, 2].map((i) => {
          const val = balances[i];
          const toneBg =
            val !== undefined && Number.isFinite(val)
              ? getBalanceSemaphore(val, isDark).bg
              : colors.surface;
          return (
            <View
              key={i}
              style={[
                styles.band,
                i === 0 && styles.bandTop,
                i === 2 && styles.bandBottom,
                { backgroundColor: toneBg },
              ]}
            />
          );
        })}
      </View>
    );
  }

  return (
    <View style={[styles.gridContainer, { backgroundColor: colors.bg }]}>
      {[0, 1, 2].map((row) => (
        <View key={row} style={styles.gridRow}>
          {[0, 1, 2].map((col) => {
            const idx = row * 3 + col;
            const val = balances[idx];
            const toneBg =
              val !== undefined && Number.isFinite(val)
                ? getBalanceSemaphore(val, isDark).bg
                : colors.surface;
            return (
              <View
                key={col}
                style={[
                  styles.gridCell,
                  row === 0 && col === 0 && styles.cornerTL,
                  row === 0 && col === 2 && styles.cornerTR,
                  row === 2 && col === 0 && styles.cornerBL,
                  row === 2 && col === 2 && styles.cornerBR,
                  { backgroundColor: toneBg },
                ]}
              />
            );
          })}
        </View>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  bandsContainer: {
    width: 24,
    height: 24,
    padding: 2,
    flexDirection: 'column',
    gap: 1,
    overflow: 'hidden',
  },
  band: {
    width: 20,
    height: 6,
  },
  bandTop: {
    borderTopLeftRadius: 4,
    borderTopRightRadius: 4,
  },
  bandBottom: {
    borderBottomLeftRadius: 4,
    borderBottomRightRadius: 4,
  },
  gridContainer: {
    width: 26,
    height: 26,
    padding: 1,
    flexDirection: 'column',
    gap: 1,
    overflow: 'hidden',
  },
  gridRow: {
    flex: 1,
    flexDirection: 'row',
    gap: 1,
  },
  gridCell: {
    flex: 1,
  },
  cornerTL: { borderTopLeftRadius: 5 },
  cornerTR: { borderTopRightRadius: 5 },
  cornerBL: { borderBottomLeftRadius: 5 },
  cornerBR: { borderBottomRightRadius: 5 },
});
