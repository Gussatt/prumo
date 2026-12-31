import React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';
import { useAppTheme } from '../../styles/theme';
import { getContrastOnHex, hexToRgba } from '../../utils/color';

interface TagTrapezoidProps {
  color: string;
  size?: number;
}

/**
 * Tactile pointed price-tag chevron inspired by App do Breno with subtle top
 * highlight and contrast punch-hole dot.
 */
export const TagTrapezoid: React.FC<TagTrapezoidProps> = ({ color, size = 18 }) => {
  const { isDark } = useAppTheme();
  const width = Math.round(size * 1.32);
  const contrastInk = getContrastOnHex(color);
  const dotColor = hexToRgba(contrastInk, contrastInk === '#1C1612' ? 0.56 : 0.78);
  const outlineColor = isDark ? 'rgba(255, 255, 255, 0.2)' : 'rgba(15, 23, 42, 0.14)';

  return (
    <View style={{ width, height: size, flexShrink: 0, justifyContent: 'center' }}>
      <Svg width={width} height={size} viewBox="0 0 24 18" fill="none">
        {/* Pointed tag body */}
        <Path
          d="M3 2 H14.2 C15 2 15.8 2.4 16.3 3 L21.8 8.3 C22.3 8.7 22.3 9.3 21.8 9.7 L16.3 15 C15.8 15.6 15 16 14.2 16 H3 C1.9 16 1 15.1 1 14 V4 C1 2.9 1.9 2 3 2 Z"
          fill={color}
          stroke={outlineColor}
          strokeWidth={1}
        />
        {/* Subtle top glossy highlight strip */}
        <Path
          d="M3.2 3.2 H13.8 C14.3 3.2 14.8 3.4 15.1 3.8 L19.1 7.6 H2.2 V4.2 C2.2 3.6 2.6 3.2 3.2 3.2 Z"
          fill="#FFFFFF"
          fillOpacity={isDark ? 0.16 : 0.24}
        />
        {/* Crisp punch-hole dot */}
        <Circle cx={15.2} cy={9} r={1.6} fill={dotColor} />
      </Svg>
    </View>
  );
};
