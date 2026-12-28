import React from 'react';
import { View, StyleSheet } from 'react-native';
import { useAppTheme } from '../../styles/theme';
import { getContrastOnHex, hexToRgba } from '../../utils/color';

interface TagTrapezoidProps {
  color: string;
  size?: number;
}

/**
 * Prumo rounded color swatch pill with a crisp centered indicator dot.
 */
export const TagTrapezoid: React.FC<TagTrapezoidProps> = ({ color, size = 16 }) => {
  const { isDark } = useAppTheme();
  const radius = Math.max(5, Math.round(size * 0.36));
  const dotSize = Math.max(4, Math.round(size * 0.34));
  const contrastInk = getContrastOnHex(color);
  const dotColor = hexToRgba(contrastInk, contrastInk === '#1C1612' ? 0.42 : 0.72);

  return (
    <View
      style={[
        styles.pill,
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: color,
          borderColor: isDark ? 'rgba(255, 255, 255, 0.22)' : 'rgba(15, 23, 42, 0.14)',
        },
      ]}
    >
      <View
        style={{
          width: dotSize,
          height: dotSize,
          borderRadius: dotSize / 2,
          backgroundColor: dotColor,
        }}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  pill: {
    flexShrink: 0,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
