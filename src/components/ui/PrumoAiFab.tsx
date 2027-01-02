import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import {
  getAiChatRuntimeSnapshot,
  subscribeAiChatRuntime,
} from '../../services/aiChatRuntime';
import { useAppTheme } from '../../styles/theme';
import { getPrumoFabPlacement } from '../../utils/prumoFab';
import { PrumoAiAvatar } from './PrumoAiAvatar';

const USE_NATIVE_DRIVER = Platform.OS !== 'web';
const DESKTOP_BREAKPOINT = 900;

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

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

/**
 * Global living Prumo AI button mounted in root layout so Prumo is 1 tap away
 * from every screen without obscuring tab bars, form submits, or recovery modals.
 */
export const PrumoAiFab: React.FC = () => {
  const pathname = usePathname();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { colors, isDark } = useAppTheme();
  const { t } = useLanguage();
  const { isPasswordRecovery } = useAuth();
  const reduceMotion = usePrefersReducedMotion();

  const placement = getPrumoFabPlacement(pathname, isPasswordRecovery);
  const isDesktop = width >= DESKTOP_BREAKPOINT;
  const runtimeSnapshot = useSyncExternalStore(
    subscribeAiChatRuntime,
    getAiChatRuntimeSnapshot,
    getAiChatRuntimeSnapshot,
  );
  const hasBgRun = runtimeSnapshot.activeRuns.length > 0;
  const fabA11yLabel = hasBgRun ? t('aiChat.bg_running_a11y') : t('aiChat.open_a11y');

  const haloAnim = useRef(new Animated.Value(0)).current;
  const pressScale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (placement === 'hidden' || reduceMotion) {
      haloAnim.setValue(0);
      return;
    }

    const pulse = Animated.loop(
      Animated.sequence([
        Animated.timing(haloAnim, {
          toValue: 1,
          duration: hasBgRun ? 1100 : 2400,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: USE_NATIVE_DRIVER,
        }),
        Animated.delay(hasBgRun ? 120 : 450),
      ]),
    );
    pulse.start();
    return () => pulse.stop();
  }, [placement, reduceMotion, haloAnim, hasBgRun]);

  if (placement === 'hidden') return null;

  const onPressIn = () => {
    Animated.spring(pressScale, {
      toValue: 0.9,
      speed: 28,
      bounciness: 6,
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start();
  };

  const onPressOut = () => {
    Animated.spring(pressScale, {
      toValue: 1,
      speed: 20,
      bounciness: 10,
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start();
  };

  const handleOpen = () => {
    router.push('/ai-chat');
  };

  const bottomPad = Math.max(insets.bottom, 8);
  const isHeaderTop = placement === 'header_top' && !isDesktop;
  const cleanPath = (pathname || '/').split('?')[0].replace(/\/+$/, '') || '/';
  const isHomeTabMobile =
    !isDesktop && placement === 'tab_bottom' && (cleanPath === '/' || cleanPath === '/index');

  const positionStyle = isDesktop
    ? { bottom: 24, right: 24 }
    : isHeaderTop
      ? { top: insets.top + 6, right: 14 }
      : isHomeTabMobile
        ? { bottom: 68 + bottomPad, left: 12 }
        : placement === 'tab_bottom'
          ? { bottom: 72 + bottomPad, right: 14 }
          : placement === 'screen_bottom_raised'
            ? { bottom: 84 + bottomPad, right: 16 }
            : { bottom: 22 + bottomPad, right: 16 };

  const orbSize = isHeaderTop ? 40 : isHomeTabMobile ? 44 : 50;
  const hitBoxSize = Math.max(orbSize, 44);
  const haloScale = haloAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, isDesktop ? 1.18 : 1.32],
  });
  const haloOpacity = haloAnim.interpolate({
    inputRange: [0, 0.25, 1],
    outputRange: [0.42, 0.26, 0],
  });

  if (isDesktop) {
    return (
      <View pointerEvents="box-none" style={[styles.anchor, positionStyle]}>
        <View style={styles.pillWrap}>
          {!reduceMotion && (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.desktopHalo,
                {
                  borderColor: colors.brand,
                  opacity: haloOpacity,
                  transform: [{ scale: haloScale }],
                },
              ]}
            />
          )}
          <Animated.View style={{ transform: [{ scale: pressScale }] }}>
            <Pressable
              onPress={handleOpen}
              onPressIn={onPressIn}
              onPressOut={onPressOut}
              accessibilityRole="button"
              accessibilityLabel={fabA11yLabel}
              style={(state) => {
                const { hovered } = state as WebPressableState;
                return [
                  styles.desktopPill,
                  {
                    backgroundColor: isDark ? '#241E19' : '#1E1916',
                    borderColor: hovered ? colors.brandText : colors.brand,
                    shadowColor: colors.brand,
                  },
                ];
              }}
            >
              <PrumoAiAvatar size={30} animated={!reduceMotion} />
              <Text style={styles.desktopLabel}>Prumo</Text>
              {hasBgRun ? (
                <View
                  style={{
                    position: 'absolute',
                    top: -3,
                    right: -3,
                    width: 11,
                    height: 11,
                    borderRadius: 6,
                    backgroundColor: colors.brand,
                    borderWidth: 2,
                    borderColor: isDark ? '#241E19' : '#1E1916',
                  }}
                />
              ) : null}
            </Pressable>
          </Animated.View>
        </View>
      </View>
    );
  }

  return (
    <View pointerEvents="box-none" style={[styles.anchor, positionStyle]}>
      <View
        style={{
          width: hitBoxSize,
          height: hitBoxSize,
          minWidth: 44,
          minHeight: 44,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {!reduceMotion && !isHeaderTop && (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.mobileHalo,
              {
                width: orbSize,
                height: orbSize,
                borderRadius: Math.round(orbSize * 0.36),
                backgroundColor: colors.brand,
                opacity: haloOpacity,
                transform: [{ scale: haloScale }],
              },
            ]}
          />
        )}
        <Animated.View style={{ transform: [{ scale: pressScale }] }}>
          <Pressable
            onPress={handleOpen}
            onPressIn={onPressIn}
            onPressOut={onPressOut}
            accessibilityRole="button"
            accessibilityLabel={fabA11yLabel}
            hitSlop={6}
            style={[
              styles.orbBtn,
              {
                width: hitBoxSize,
                height: hitBoxSize,
                minWidth: 44,
                minHeight: 44,
                borderRadius: Math.round(hitBoxSize * 0.34),
                shadowColor: isDark ? colors.brand : '#1E1916',
              },
            ]}
          >
            <PrumoAiAvatar size={orbSize} animated={!reduceMotion} />
            {hasBgRun ? (
              <View
                style={{
                  position: 'absolute',
                  top: 0,
                  right: 0,
                  width: 11,
                  height: 11,
                  borderRadius: 6,
                  backgroundColor: colors.brand,
                  borderWidth: 2,
                  borderColor: colors.bg,
                }}
              />
            ) : null}
          </Pressable>
        </Animated.View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    zIndex: 40,
  },
  pillWrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  desktopHalo: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 24,
    borderWidth: 2,
  },
  desktopPill: {
    height: 48,
    paddingLeft: 8,
    paddingRight: 16,
    borderRadius: 24,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.24,
    shadowRadius: 14,
    elevation: 8,
  },
  desktopLabel: {
    fontSize: 14.5,
    fontWeight: '700',
    color: '#FAF6F0',
    letterSpacing: -0.2,
  },
  mobileHalo: {
    position: 'absolute',
  },
  orbBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.26,
    shadowRadius: 10,
    elevation: 7,
  },
});
