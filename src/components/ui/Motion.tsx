import React, { useEffect, useRef } from 'react';
import {
  Animated,
  DimensionValue,
  Easing,
  Platform,
  Pressable,
  PressableProps,
  StyleProp,
  View,
  ViewStyle,
} from 'react-native';
import { clampProgress, MOTION, SPRING } from '../../utils/motionConfig';

export const USE_NATIVE_DRIVER = Platform.OS !== 'web';
const IS_WEB = Platform.OS === 'web';

type WebViewStyle = ViewStyle & {
  transition?: string;
  animation?: string;
};

interface WebAnimatableElement {
  animate?: (keyframes: Keyframe[], options?: KeyframeAnimationOptions) => Animation;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

interface ScalePressableProps extends Omit<PressableProps, 'style'> {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  scaleTo?: number;
}

/**
 * Pressable wrapper with subtle scale feedback on press.
 * Uses GPU-composited CSS transitions on web and native driver spring on mobile.
 */
export function ScalePressable({
  children,
  style,
  contentStyle,
  scaleTo = 0.97,
  disabled,
  onPressIn,
  onPressOut,
  ...rest
}: ScalePressableProps) {
  const scale = useRef(new Animated.Value(1)).current;
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  if (IS_WEB) {
    return (
      <Pressable
        disabled={disabled}
        onPressIn={onPressIn}
        onPressOut={onPressOut}
        style={({ pressed }) => [
          style,
          contentStyle,
          {
            transform: [{ scale: !disabled && pressed ? scaleTo : 1 }],
            transition: 'transform 130ms cubic-bezier(0.22, 1, 0.36, 1)',
          } as WebViewStyle,
        ]}
        {...rest}
      >
        {children}
      </Pressable>
    );
  }

  const animateTo = (toValue: number) => {
    animRef.current?.stop();
    animRef.current = Animated.spring(scale, {
      toValue,
      ...SPRING.snappy,
      useNativeDriver: true,
    });
    animRef.current.start();
  };

  return (
    <Pressable
      disabled={disabled}
      onPressIn={(e) => {
        if (!disabled) animateTo(scaleTo);
        onPressIn?.(e);
      }}
      onPressOut={(e) => {
        animateTo(1);
        onPressOut?.(e);
      }}
      style={style}
      {...rest}
    >
      <Animated.View style={[contentStyle, { transform: [{ scale }] }]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}

interface FadeSlideInProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  offsetX?: number;
  offsetY?: number;
  duration?: number;
  delay?: number;
  triggerKey?: string | number;
  animateOnMount?: boolean;
  variant?: 'fade' | 'scroll';
}

/**
 * Fades and slides content into place on mount (when animateOnMount is true)
 * or whenever triggerKey changes after mount.
 */
export function FadeSlideIn({
  children,
  style,
  offsetX = 0,
  offsetY = 8,
  duration,
  delay = 0,
  triggerKey,
  animateOnMount,
  variant = 'fade',
}: FadeSlideInProps) {
  const resolvedDuration = duration ?? (variant === 'scroll' ? MOTION.smooth : MOTION.normal);
  const resolvedOffsetX =
    variant === 'scroll'
      ? offsetX > 0
        ? 96
        : offsetX < 0
          ? -96
          : 0
      : offsetX;
  const startOpacity = variant === 'scroll' ? 0.45 : 0;

  const shouldAnimateOnMount = animateOnMount ?? triggerKey === undefined;
  const prevTriggerRef = useRef(triggerKey);
  const hasMountedRef = useRef(false);

  const webRef = useRef<View>(null);
  const webAnimRef = useRef<Animation | null>(null);
  const opacity = useRef(new Animated.Value(shouldAnimateOnMount ? startOpacity : 1)).current;
  const translateX = useRef(new Animated.Value(shouldAnimateOnMount ? resolvedOffsetX : 0)).current;
  const translateY = useRef(new Animated.Value(shouldAnimateOnMount ? offsetY : 0)).current;
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    const isFirstMount = !hasMountedRef.current;
    hasMountedRef.current = true;
    const triggerChanged = prevTriggerRef.current !== triggerKey;
    prevTriggerRef.current = triggerKey;

    if (!triggerChanged && !(isFirstMount && shouldAnimateOnMount)) return;

    if (IS_WEB) {
      if (prefersReducedMotion()) return;
      const el = webRef.current as unknown as WebAnimatableElement | null;
      if (!el || typeof el.animate !== 'function') return;

      webAnimRef.current?.cancel();

      let keyframes: Keyframe[];
      if (variant === 'scroll') {
        if (offsetX > 0) {
          keyframes = [
            { opacity: startOpacity, transform: 'translate3d(24%, 0, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ];
        } else if (offsetX < 0) {
          keyframes = [
            { opacity: startOpacity, transform: 'translate3d(-24%, 0, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ];
        } else {
          keyframes = [{ opacity: startOpacity }, { opacity: 1 }];
        }
      } else if (offsetX !== 0 || offsetY !== 0) {
        keyframes = [
          { opacity: 0, transform: `translate3d(${offsetX}px, ${offsetY}px, 0)` },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ];
      } else {
        keyframes = [{ opacity: 0 }, { opacity: 1 }];
      }

      webAnimRef.current = el.animate(keyframes, {
        duration: resolvedDuration,
        delay,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'both',
      });
      return;
    }

    animRef.current?.stop();
    opacity.setValue(startOpacity);
    translateX.setValue(resolvedOffsetX);
    translateY.setValue(offsetY);

    animRef.current = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: resolvedDuration,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(translateX, {
        toValue: 0,
        duration: resolvedDuration,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(translateY, {
        toValue: 0,
        duration: resolvedDuration,
        delay,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]);
    animRef.current.start();
  }, [
    triggerKey,
    shouldAnimateOnMount,
    variant,
    offsetX,
    resolvedOffsetX,
    offsetY,
    resolvedDuration,
    startOpacity,
    delay,
    opacity,
    translateX,
    translateY,
  ]);

  useEffect(() => {
    return () => {
      webAnimRef.current?.cancel();
      animRef.current?.stop();
    };
  }, []);

  if (IS_WEB) {
    return (
      <View ref={webRef} style={style}>
        {children}
      </View>
    );
  }

  return (
    <Animated.View
      style={[
        style,
        {
          opacity,
          transform: [{ translateX }, { translateY }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

interface AnimatedProgressBarProps {
  percent: number;
  color: string;
  height?: DimensionValue;
  borderRadius?: number;
  duration?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Smoothly animates a progress bar fill width to clamped percent.
 */
export function AnimatedProgressBar({
  percent,
  color,
  height = '100%',
  borderRadius = 999,
  duration = MOTION.smooth,
  style,
}: AnimatedProgressBarProps) {
  const clamped = clampProgress(percent);
  const progress = useRef(new Animated.Value(clamped)).current;
  const hasMounted = useRef(false);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (IS_WEB) return;
    if (!hasMounted.current) {
      hasMounted.current = true;
      progress.setValue(0);
    }
    animRef.current?.stop();
    animRef.current = Animated.timing(progress, {
      toValue: clamped,
      duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    animRef.current.start();
  }, [clamped, duration, progress]);

  if (IS_WEB) {
    return (
      <View
        style={[
          {
            height,
            width: `${clamped}%` as `${number}%`,
            backgroundColor: color,
            borderRadius,
            transition: `width ${duration}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          } as WebViewStyle,
          style,
        ]}
      />
    );
  }

  const widthInterpolated = progress.interpolate({
    inputRange: [0, 100],
    outputRange: ['0%', '100%'],
  });

  return (
    <Animated.View
      style={[
        {
          height,
          width: widthInterpolated,
          backgroundColor: color,
          borderRadius,
        },
        style,
      ]}
    />
  );
}

interface AnimatedChevronProps {
  children: React.ReactNode;
  expanded: boolean;
  fromDeg?: number;
  toDeg?: number;
  duration?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Smoothly rotates a chevron or toggle icon between collapsed and expanded states.
 */
export function AnimatedChevron({
  children,
  expanded,
  fromDeg = 0,
  toDeg = 180,
  duration = MOTION.fast,
  style,
}: AnimatedChevronProps) {
  const rotation = useRef(new Animated.Value(expanded ? 1 : 0)).current;
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (IS_WEB) return;
    animRef.current?.stop();
    animRef.current = Animated.timing(rotation, {
      toValue: expanded ? 1 : 0,
      duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animRef.current.start();
  }, [expanded, duration, rotation]);

  if (IS_WEB) {
    return (
      <View
        style={[
          style,
          {
            transform: [{ rotate: `${expanded ? toDeg : fromDeg}deg` }],
            transition: `transform ${duration}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          } as WebViewStyle,
        ]}
      >
        {children}
      </View>
    );
  }

  const rotate = rotation.interpolate({
    inputRange: [0, 1],
    outputRange: [`${fromDeg}deg`, `${toDeg}deg`],
  });

  return (
    <Animated.View style={[style, { transform: [{ rotate }] }]}>
      {children}
    </Animated.View>
  );
}

interface AnimatedPopProps {
  children: React.ReactNode;
  active?: boolean;
  triggerKey?: string | number | boolean;
  animateOnMount?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * Subtle bouncy pop animation when active becomes true or triggerKey changes.
 */
export function AnimatedPop({
  children,
  active = true,
  triggerKey,
  animateOnMount = false,
  style,
}: AnimatedPopProps) {
  const prevTriggerRef = useRef(triggerKey);
  const prevActiveRef = useRef(active);
  const webRef = useRef<View>(null);
  const webAnimRef = useRef<Animation | null>(null);

  const scale = useRef(new Animated.Value(animateOnMount ? 0.76 : 1)).current;
  const isFirstRender = useRef(true);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    const triggerChanged = prevTriggerRef.current !== triggerKey;
    const becameActive = !prevActiveRef.current && active;
    prevTriggerRef.current = triggerKey;
    prevActiveRef.current = active;

    if (IS_WEB) {
      if ((triggerChanged || becameActive || (isFirstRender.current && animateOnMount)) && active) {
        isFirstRender.current = false;
        if (!prefersReducedMotion()) {
          const el = webRef.current as unknown as WebAnimatableElement | null;
          if (el && typeof el.animate === 'function') {
            webAnimRef.current?.cancel();
            webAnimRef.current = el.animate(
              [
                { transform: 'scale(0.75)', opacity: 0.4 },
                { transform: 'scale(1.08)', opacity: 1, offset: 0.7 },
                { transform: 'scale(1)', opacity: 1 },
              ],
              {
                duration: 220,
                easing: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
                fill: 'both',
              },
            );
          }
        }
      } else {
        isFirstRender.current = false;
      }
      return;
    }

    if (isFirstRender.current) {
      isFirstRender.current = false;
      if (!animateOnMount) return;
    }
    if (!active) return;

    animRef.current?.stop();
    scale.setValue(0.76);
    animRef.current = Animated.spring(scale, {
      toValue: 1,
      ...SPRING.bouncy,
      useNativeDriver: true,
    });
    animRef.current.start();
  }, [active, triggerKey, animateOnMount, scale]);

  if (IS_WEB) {
    return (
      <View ref={webRef} style={style}>
        {children}
      </View>
    );
  }

  return (
    <Animated.View style={[style, { transform: [{ scale }] }]}>
      {children}
    </Animated.View>
  );
}

interface SpinningViewProps {
  children: React.ReactNode;
  spinning: boolean;
  duration?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Continuously spins children 360deg while spinning is true.
 */
export function SpinningView({
  children,
  spinning,
  duration = 850,
  style,
}: SpinningViewProps) {
  const spin = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (IS_WEB) return;
    if (!spinning) {
      spin.stopAnimation();
      spin.setValue(0);
      return;
    }

    const loop = Animated.loop(
      Animated.timing(spin, {
        toValue: 1,
        duration,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [spinning, duration, spin]);

  if (IS_WEB) {
    return (
      <View
        style={[
          style,
          {
            animation: spinning ? `sheeting-spin ${duration}ms linear infinite` : 'none',
          } as WebViewStyle,
        ]}
      >
        {children}
      </View>
    );
  }

  const rotate = spin.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  return (
    <Animated.View style={[style, { transform: [{ rotate }] }]}>
      {children}
    </Animated.View>
  );
}
