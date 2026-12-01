import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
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
          } as any,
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
  const [animCycle, setAnimCycle] = useState(shouldAnimateOnMount ? 1 : 0);

  const opacity = useRef(new Animated.Value(shouldAnimateOnMount ? startOpacity : 1)).current;
  const translateX = useRef(new Animated.Value(shouldAnimateOnMount ? resolvedOffsetX : 0)).current;
  const translateY = useRef(new Animated.Value(shouldAnimateOnMount ? offsetY : 0)).current;
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    const triggerChanged = prevTriggerRef.current !== triggerKey;
    prevTriggerRef.current = triggerKey;

    if (IS_WEB) {
      if (triggerChanged) {
        setAnimCycle((c) => c + 1);
      }
      return;
    }

    if (!triggerChanged && !shouldAnimateOnMount) return;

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
    resolvedOffsetX,
    offsetY,
    resolvedDuration,
    startOpacity,
    delay,
    opacity,
    translateX,
    translateY,
  ]);

  if (IS_WEB) {
    if (animCycle === 0) {
      return <View style={style}>{children}</View>;
    }

    const animationName =
      variant === 'scroll'
        ? offsetX > 0
          ? 'sheeting-scroll-next'
          : offsetX < 0
            ? 'sheeting-scroll-prev'
            : 'sheeting-fade-in'
        : offsetX > 0
          ? 'sheeting-slide-right'
          : offsetX < 0
            ? 'sheeting-slide-left'
            : offsetY > 0
              ? 'sheeting-slide-up'
              : 'sheeting-fade-in';

    return (
      <View
        key={animCycle}
        style={[
          style,
          {
            animationName,
            animationDuration: `${resolvedDuration}ms`,
            animationDelay: `${delay}ms`,
            animationTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
            animationFillMode: 'both',
          } as any,
        ]}
      >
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
  height?: number;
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
  height = '100%' as unknown as number,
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
            width: `${clamped}%` as any,
            backgroundColor: color,
            borderRadius,
            transition: `width ${duration}ms cubic-bezier(0.22, 1, 0.36, 1)`,
          } as any,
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
          } as any,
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
  const [popCycle, setPopCycle] = useState(animateOnMount && active ? 1 : 0);

  const scale = useRef(new Animated.Value(animateOnMount ? 0.76 : 1)).current;
  const isFirstRender = useRef(true);
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    const triggerChanged = prevTriggerRef.current !== triggerKey;
    const becameActive = !prevActiveRef.current && active;
    prevTriggerRef.current = triggerKey;
    prevActiveRef.current = active;

    if (IS_WEB) {
      if ((triggerChanged || becameActive) && active) {
        setPopCycle((c) => c + 1);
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
    if (popCycle === 0) {
      return <View style={style}>{children}</View>;
    }
    return (
      <View
        key={popCycle}
        style={[
          style,
          {
            animationName: 'sheeting-pop',
            animationDuration: '220ms',
            animationTimingFunction: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
            animationFillMode: 'both',
          } as any,
        ]}
      >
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
          } as any,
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
