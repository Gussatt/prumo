import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useAppTheme } from '../../styles/theme';

const USE_NATIVE_DRIVER = Platform.OS !== 'web';

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
    return false;
  });

  useEffect(() => {
    if (Platform.OS === 'web') {
      if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
      mq.addEventListener?.('change', onChange);
      return () => mq.removeEventListener?.('change', onChange);
    }

    let cancelled = false;
    AccessibilityInfo.isReduceMotionEnabled()
      .then((val) => {
        if (!cancelled) setReduced(Boolean(val));
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (val) => {
      setReduced(Boolean(val));
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, []);

  return reduced;
}

export interface PrumoAiAvatarProps {
  size?: number;
  animated?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Signature living emblem for Prumo AI:
 * Warm obsidian orb framed in the active brand ring, housing Prumo's spirit-level
 * glass vial with an oscillating luminous bubble and a twinkling 4-point AI star.
 */
export const PrumoAiAvatar: React.FC<PrumoAiAvatarProps> = ({
  size = 36,
  animated = false,
  style,
}) => {
  const { colors, isDark } = useAppTheme();
  const reduceMotion = usePrefersReducedMotion();
  const bubbleShift = useRef(new Animated.Value(0)).current;
  const sparkScale = useRef(new Animated.Value(1)).current;

  const shouldAnimate = animated && !reduceMotion;

  useEffect(() => {
    if (!shouldAnimate) {
      bubbleShift.setValue(0);
      sparkScale.setValue(1);
      return;
    }

    const drift = Animated.loop(
      Animated.sequence([
        Animated.timing(bubbleShift, {
          toValue: 1,
          duration: 1900,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
        Animated.timing(bubbleShift, {
          toValue: -1,
          duration: 2100,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
        Animated.timing(bubbleShift, {
          toValue: 0,
          duration: 1400,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
      ]),
    );

    const twinkle = Animated.loop(
      Animated.sequence([
        Animated.timing(sparkScale, {
          toValue: 1.15,
          duration: 1200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
        Animated.timing(sparkScale, {
          toValue: 0.86,
          duration: 1200,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
      ]),
    );

    drift.start();
    twinkle.start();
    return () => {
      drift.stop();
      twinkle.stop();
    };
  }, [shouldAnimate, bubbleShift, sparkScale]);

  const orbBg = isDark ? '#251F1A' : '#1E1916';
  const vialBg = isDark ? '#3B3028' : '#352B23';
  const accent = colors.brand;
  const bubbleMaxShift = Math.max(1.2, size * 0.055);
  const bubbleSizeW = size * 0.24;
  const bubbleSizeH = size * 0.175;
  const sparkSize = Math.max(10, Math.round(size * 0.34));

  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.34),
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          backgroundColor: orbBg,
          flexShrink: 0,
        },
        style,
      ]}
    >
      {/* Base orb + curved highlight + spirit-level glass vial */}
      <Svg
        width={size}
        height={size}
        viewBox="0 0 48 48"
        fill="none"
        style={{ position: 'absolute', top: 0, left: 0 }}
      >
        <Rect width={48} height={48} rx={16} fill={orbBg} />
        {/* Soft curved top-left gloss rim (no gradient IDs) */}
        <Path
          d="M0 0 H48 V15 C34 8 15 9 0 21 Z"
          fill="#FFFFFF"
          fillOpacity={0.09}
        />
        {/* Brand outer ring */}
        <Rect
          x={1.5}
          y={1.5}
          width={45}
          height={45}
          rx={14.5}
          stroke={accent}
          strokeWidth={2.4}
          strokeOpacity={0.92}
        />
        {/* Spirit-level glass tube */}
        <Rect
          x={7}
          y={17}
          width={34}
          height={15}
          rx={7.5}
          fill={vialBg}
          stroke={accent}
          strokeWidth={1.6}
          strokeOpacity={0.75}
        />
        {/* Subtle tube reflection line */}
        <Rect
          x={12}
          y={19.4}
          width={24}
          height={1.4}
          rx={0.7}
          fill="#FEF3C7"
          fillOpacity={0.28}
        />
        {/* Precision calibration ticks */}
        <Rect x={16.5} y={19.2} width={1.3} height={10.6} rx={0.65} fill="#FDE68A" fillOpacity={0.78} />
        <Rect x={30.2} y={19.2} width={1.3} height={10.6} rx={0.65} fill="#FDE68A" fillOpacity={0.78} />
        {/* Subtle bottom warmth glow */}
        <Circle cx={24} cy={43} r={11} fill={accent} fillOpacity={0.14} />
      </Svg>

      {/* Oscillating luminous bubble */}
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: size * 0.51 - bubbleSizeH / 2,
          left: size * 0.5 - bubbleSizeW / 2,
          width: bubbleSizeW,
          height: bubbleSizeH,
          borderRadius: bubbleSizeH / 2,
          backgroundColor: accent,
          transform: [
            {
              translateX: bubbleShift.interpolate({
                inputRange: [-1, 1],
                outputRange: [-bubbleMaxShift, bubbleMaxShift],
              }),
            },
          ],
          alignItems: 'center',
          justifyContent: 'flex-start',
        }}
      >
        <View
          style={{
            marginTop: Math.max(1.2, bubbleSizeH * 0.18),
            marginRight: bubbleSizeW * 0.2,
            width: bubbleSizeW * 0.42,
            height: bubbleSizeH * 0.28,
            borderRadius: bubbleSizeH * 0.14,
            backgroundColor: '#FFFBEB',
            opacity: 0.92,
          }}
        />
      </Animated.View>

      {/* Twinkling 4-point AI star */}
      <Animated.View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: Math.round(size * 0.05),
          right: Math.round(size * 0.06),
          width: sparkSize,
          height: sparkSize,
          transform: [{ scale: sparkScale }],
        }}
      >
        <Svg width={sparkSize} height={sparkSize} viewBox="0 0 16 16" fill="none">
          <Path
            d="M8 1.2 C8.5 5.2 10.8 7.5 14.8 8 C10.8 8.5 8.5 10.8 8 14.8 C7.5 10.8 5.2 8.5 1.2 8 C5.2 7.5 7.5 5.2 8 1.2 Z"
            fill="#FFFBEB"
          />
        </Svg>
      </Animated.View>
    </View>
  );
};
