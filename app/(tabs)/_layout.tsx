import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Tabs, usePathname, useRouter } from 'expo-router';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  View,
  Text,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  Platform,
  type PressableStateCallbackType,
  type ViewStyle,
} from 'react-native';
import Svg, { Rect } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { usePrivacy } from '../../src/context/PrivacyContext';
import { showToast } from '../../src/components/ui/ToastHost';
import { MovementModal } from '../../src/components/Forms/MovementModal';
import { getLastUsedTransactionType } from '../../src/components/Forms/useTransactionFormState';
import { ResponsiveModal, isAnyWebModalOpen } from '../../src/components/ui/ResponsiveModal';
import {
  CommandPaletteModal,
  emitOpenCommandPalette,
  emitToggleCommandPalette,
} from '../../src/components/ui/CommandPaletteModal';
import { ThemeSchemePicker } from '../../src/components/ui/ThemeSchemePicker';
import { AppIcon } from '../../src/components/AppIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { AnimatedChevron } from '../../src/components/ui/Motion';
import { emitJumpToToday } from '../../src/utils/jumpTodayBus';
import { MOTION } from '../../src/utils/motionConfig';
import type { Transaction } from '../../src/db/db';
import { useFinanceData } from '../../src/context/FinanceDataContext';
import {
  Plus,
  ChevronLeft,
  Palette,
  Search,
  Eye,
  EyeOff,
} from 'lucide-react-native';

const DESKTOP_BREAKPOINT = 900;
const SIDEBAR_EXPANDED_W = 180;
const SIDEBAR_COLLAPSED_W = 60;
const SIDEBAR_STORAGE_KEY = 'sheeting-sidebar-collapsed';
const USE_NATIVE_DRIVER = Platform.OS !== 'web';

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };
type WebSidebarStyle = ViewStyle & { transition?: string; willChange?: string };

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

function AnimatedTabIcon({
  name,
  size,
  color,
  focused,
  reduceMotion,
}: {
  name: 'ledger' | 'totais' | 'tags' | 'menu';
  size: number;
  color: string;
  focused: boolean;
  reduceMotion: boolean;
}) {
  const { colors } = useAppTheme();
  const focusAnim = useRef(new Animated.Value(focused ? 1 : 0)).current;
  const popAnim = useRef(new Animated.Value(1)).current;
  const prevFocusedRef = useRef(focused);

  useEffect(() => {
    if (reduceMotion) {
      focusAnim.setValue(focused ? 1 : 0);
      popAnim.setValue(1);
      prevFocusedRef.current = focused;
      return;
    }

    Animated.timing(focusAnim, {
      toValue: focused ? 1 : 0,
      duration: focused ? 220 : 150,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: USE_NATIVE_DRIVER,
    }).start();

    if (focused && !prevFocusedRef.current) {
      popAnim.setValue(0.86);
      Animated.spring(popAnim, {
        toValue: 1,
        speed: 22,
        bounciness: 11,
        useNativeDriver: USE_NATIVE_DRIVER,
      }).start();
    }
    prevFocusedRef.current = focused;
  }, [focused, reduceMotion, focusAnim, popAnim]);

  return (
    <View style={styles.tabIconWrap}>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.tabIconPillBg,
          {
            backgroundColor: colors.brandSoft,
            opacity: focusAnim,
            transform: [
              {
                scale: focusAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.78, 1],
                }),
              },
            ],
          },
        ]}
      />
      <Animated.View
        pointerEvents="none"
        style={[
          styles.topActiveBar,
          {
            backgroundColor: colors.brand,
            opacity: focusAnim,
            transform: [
              {
                scaleX: focusAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.35, 1],
                }),
              },
            ],
          },
        ]}
      />
      <Animated.View style={{ transform: [{ scale: popAnim }] }}>
        <AppIcon name={name} size={size} color={color} />
      </Animated.View>
    </View>
  );
}

/**
 * Desktop-only sidebar item for Horizonte 3-band preview.
 * Consumes useFinanceData() in this leaf so mobile and TabLayout do not re-render on balance updates.
 */
function SidebarHorizonteItem({ sidebarCollapsed }: { sidebarCollapsed: boolean }) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const router = useRouter();

  const { futureBalances9 } = useFinanceData();
  const nextThreeBalances = useMemo(() => futureBalances9.slice(0, 3), [futureBalances9]);

  return (
    <Pressable
      onPress={() => router.push('/horizonte')}
      style={({ pressed, hovered }: WebPressableState) => [
        styles.sidebarItem,
        sidebarCollapsed && styles.sidebarItemCollapsed,
        {
          backgroundColor: hovered ? colors.surface : 'transparent',
          opacity: pressed ? 0.78 : 1,
        },
      ]}
    >
      <View style={styles.sidebarIconSlot}>
        <HorizonteGridButton variant="bands" balances={nextThreeBalances} />
      </View>
      {!sidebarCollapsed && (
        <Text numberOfLines={1} style={[styles.sidebarLabel, { color: colors.textPrimary }]}>
          {t('horizonte.title')}
        </Text>
      )}
    </Pressable>
  );
}

function PrumoLogo({ accent = '#F59E0B', bubble = '#FBBF24' }: { accent?: string; bubble?: string }) {
  return (
    <Svg width={28} height={28} viewBox="0 0 32 32" fill="none">
      <Rect width={32} height={32} rx={8} fill="#221C18" />
      <Rect
        x={4}
        y={10.5}
        width={24}
        height={11}
        rx={5.5}
        fill="#3A2F26"
        stroke={accent}
        strokeWidth={1.5}
      />
      <Rect x={9.5} y={12.2} width={13} height={1.1} rx={0.55} fill="#FEF3C7" fillOpacity={0.28} />
      <Rect x={10.2} y={13.2} width={1} height={5.6} rx={0.5} fill="#FDE68A" fillOpacity={0.88} />
      <Rect x={20.8} y={13.2} width={1} height={5.6} rx={0.5} fill="#FDE68A" fillOpacity={0.88} />
      <Rect x={11.9} y={12.6} width={8.2} height={6.8} rx={3.4} fill={bubble} />
      <Rect x={13.2} y={13.8} width={3.5} height={1.8} rx={0.9} fill="#FFFBEB" fillOpacity={0.94} />
    </Svg>
  );
}

export default function TabLayout() {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const { width } = useWindowDimensions();
  const { hideBalances, togglePrivacy } = usePrivacy();
  const reduceMotion = usePrefersReducedMotion();

  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [movementModal, setMovementModal] = useState<{
    visible: boolean;
    editId?: string;
    initialType: Transaction['type'];
  }>({ visible: false, initialType: 'daily' });
  const [hasOpenedMovement, setHasOpenedMovement] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
      try {
        return globalThis.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
      } catch {
        return false;
      }
    }
    return false;
  });

  const isDesktop = width >= DESKTOP_BREAKPOINT;
  const isUltraNarrow = width < 360;
  const bottomPad = Math.max(insets.bottom, 8);

  const openQuickAdd = useCallback(() => {
    if (isDesktop) {
      setHasOpenedMovement(true);
      setMovementModal({
        visible: true,
        editId: undefined,
        initialType: getLastUsedTransactionType(),
      });
    } else {
      router.push('/add');
    }
  }, [isDesktop, router]);

  const openMovementEdit = useCallback((editId: string) => {
    setHasOpenedMovement(true);
    setMovementModal({
      visible: true,
      editId,
      initialType: getLastUsedTransactionType(),
    });
  }, []);

  const paletteHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (paletteHandoffTimerRef.current !== null) {
        clearTimeout(paletteHandoffTimerRef.current);
      }
    };
  }, []);

  const deferFromPaletteOnIos = useCallback((action: () => void) => {
    if (Platform.OS === 'ios') {
      if (paletteHandoffTimerRef.current !== null) {
        clearTimeout(paletteHandoffTimerRef.current);
      }
      paletteHandoffTimerRef.current = setTimeout(() => {
        paletteHandoffTimerRef.current = null;
        action();
      }, MOTION.modalExit + 80);
    } else {
      action();
    }
  }, []);

  const handleOpenFromPalette = useCallback(
    (tx: Transaction) => {
      if (isDesktop) {
        deferFromPaletteOnIos(() => openMovementEdit(tx.id));
      } else {
        router.push(`/add?id=${tx.id}`);
      }
    },
    [isDesktop, deferFromPaletteOnIos, openMovementEdit, router],
  );

  const handleNewFromPalette = useCallback(() => {
    if (isDesktop) {
      deferFromPaletteOnIos(openQuickAdd);
    } else {
      router.push('/add');
    }
  }, [isDesktop, deferFromPaletteOnIos, openQuickAdd, router]);

  const jumpToTodayGlobal = useCallback(() => {
    emitJumpToToday();
    if (pathname !== '/' && pathname !== '/index') {
      router.navigate('/');
    }
  }, [pathname, router]);

  const isMacWeb = useMemo(() => {
    if (Platform.OS !== 'web' || typeof navigator === 'undefined') return true;
    return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  }, []);

  const sidebarWidth = useRef(
    new Animated.Value(sidebarCollapsed ? SIDEBAR_COLLAPSED_W : SIDEBAR_EXPANDED_W),
  ).current;
  const sidebarAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') {
      try {
        globalThis.localStorage?.setItem(SIDEBAR_STORAGE_KEY, String(sidebarCollapsed));
      } catch {
        // ignore
      }
      return;
    }
    sidebarAnimRef.current?.stop();
    sidebarAnimRef.current = Animated.timing(sidebarWidth, {
      toValue: sidebarCollapsed ? SIDEBAR_COLLAPSED_W : SIDEBAR_EXPANDED_W,
      duration: 260,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    sidebarAnimRef.current.start();
  }, [sidebarCollapsed, sidebarWidth]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.key || e.isComposing) return;
      if (pathname.startsWith('/auth')) return;

      const keyLower = e.key.toLowerCase();

      if ((e.metaKey || e.ctrlKey) && !e.altKey && keyLower === 'k') {
        e.preventDefault();
        emitToggleCommandPalette();
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (
        tag === 'input' ||
        tag === 'textarea' ||
        tag === 'select' ||
        target?.isContentEditable
      ) {
        return;
      }

      if (isAnyWebModalOpen()) return;

      if (e.key === '/') {
        e.preventDefault();
        emitOpenCommandPalette();
      } else if (keyLower === 'n') {
        e.preventDefault();
        openQuickAdd();
      } else if (keyLower === 't') {
        e.preventDefault();
        jumpToTodayGlobal();
      } else if (keyLower === 'h') {
        e.preventDefault();
        const nextHidden = !hideBalances;
        togglePrivacy();
        showToast({
          message: nextHidden ? t('privacy.enabled_toast') : t('privacy.disabled_toast'),
        });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pathname, openQuickAdd, jumpToTodayGlobal, hideBalances, togglePrivacy, t]);

  const navItems = [
    {
      key: 'index',
      route: '/' as const,
      label: t('tabs.ledger'),
      isActive: pathname === '/' || pathname === '/index',
      renderIcon: (color: string) => <AppIcon name="ledger" size={18} color={color} />,
    },
    {
      key: 'performance',
      route: '/performance' as const,
      label: t('tabs.totals'),
      isActive: pathname === '/performance',
      renderIcon: (color: string) => <AppIcon name="totais" size={18} color={color} />,
    },
    {
      key: 'tags',
      route: '/tags' as const,
      label: t('tabs.tags'),
      isActive: pathname === '/tags',
      renderIcon: (color: string) => <AppIcon name="tags" size={18} color={color} />,
    },
    {
      key: 'menu',
      route: '/menu' as const,
      label: t('tabs.menu'),
      isActive: pathname === '/menu',
      renderIcon: (color: string) => <AppIcon name="menu" size={18} color={color} />,
    },
  ];

  const webSidebarStyle: WebSidebarStyle = {
    width: sidebarCollapsed ? SIDEBAR_COLLAPSED_W : SIDEBAR_EXPANDED_W,
    overflow: 'hidden',
    backgroundColor: colors.bg,
    borderRightColor: colors.border,
    transition: 'width 260ms ease',
    willChange: 'width',
  };

  const nativeSidebarStyle: Animated.WithAnimatedObject<ViewStyle> = {
    width: sidebarWidth,
    overflow: 'hidden',
    backgroundColor: colors.bg,
    borderRightColor: colors.border,
  };

  const sidebarContent = isDesktop ? (
    <>
          {/* Prumo Brand Mark & Wordmark */}
          <Pressable
            accessibilityLabel={language === 'pt' ? 'Ir para Saldos' : 'Go to Balances'}
            onPress={() => {
              if (pathname !== '/' && pathname !== '/index') {
                router.navigate('/');
              }
            }}
            style={[
              styles.logoBtn,
              sidebarCollapsed && { justifyContent: 'center', paddingHorizontal: 0 },
            ]}
          >
            <PrumoLogo accent={colors.brand} bubble={colors.brand} />
            {!sidebarCollapsed && (
              <Text style={[styles.brandWordmark, { color: colors.textPrimary }]}>Prumo</Text>
            )}
          </Pressable>

          {/* Search / Command Palette Trigger */}
          <Pressable
            onPress={emitOpenCommandPalette}
            accessibilityRole="button"
            accessibilityLabel={t('search.trigger')}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.sidebarSearchBtn,
              sidebarCollapsed && styles.sidebarItemCollapsed,
              {
                backgroundColor: hovered ? colors.surface : colors.cardBg,
                borderColor: colors.border,
                opacity: pressed ? 0.78 : 1,
              },
            ]}
          >
            <View style={styles.sidebarIconSlot}>
              <Search size={15} color={colors.textSecondary} />
            </View>
            {!sidebarCollapsed && (
              <>
                <Text
                  numberOfLines={1}
                  style={[styles.sidebarSearchLabel, { color: colors.textSecondary }]}
                >
                  {t('search.trigger')}
                </Text>
                <View style={[styles.shortcutBadge, { backgroundColor: colors.surface }]}>
                  <Text style={[styles.shortcutBadgeText, { color: colors.textMuted }]}>
                    {isMacWeb ? '⌘K' : 'Ctrl K'}
                  </Text>
                </View>
              </>
            )}
          </Pressable>

          {/* Primary Nav */}
          <View style={styles.sidebarSection}>
            {navItems.map((item) => (
              <Pressable
                key={item.key}
                onPress={() => {
                  if (!item.isActive) {
                    router.navigate(item.route);
                  }
                }}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.sidebarItem,
                  sidebarCollapsed && styles.sidebarItemCollapsed,
                  {
                    backgroundColor: item.isActive
                      ? colors.brandSoft
                      : hovered
                        ? colors.surface
                        : 'transparent',
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <View style={styles.sidebarIconSlot}>
                  {item.renderIcon(item.isActive ? colors.brandText : colors.textSecondary)}
                </View>
                {!sidebarCollapsed && (
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.sidebarLabel,
                      {
                        color: item.isActive ? colors.brandText : colors.textPrimary,
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                )}
              </Pressable>
            ))}
          </View>

          <View style={[styles.sidebarDivider, { backgroundColor: colors.border }]} />

          {/* Secondary Actions */}
          <View style={styles.sidebarSection}>
            <Pressable
              onPress={openQuickAdd}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.sidebarItem,
                sidebarCollapsed && styles.sidebarItemCollapsed,
                {
                  backgroundColor: hovered ? colors.surface : 'transparent',
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <View style={styles.sidebarIconSlot}>
                <View
                  style={[
                    styles.sidebarAddIcon,
                    { backgroundColor: colors.brand },
                  ]}
                >
                  <Plus size={14} color={colors.brandOn} strokeWidth={2.6} />
                </View>
              </View>
              {!sidebarCollapsed && (
                <Text numberOfLines={1} style={[styles.sidebarLabel, { color: colors.textPrimary }]}>
                  {t('form.add_title')}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                emitJumpToToday();
                if (pathname !== '/' && pathname !== '/index') {
                  router.navigate('/');
                }
              }}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.sidebarItem,
                sidebarCollapsed && styles.sidebarItemCollapsed,
                {
                  backgroundColor: hovered ? colors.surface : 'transparent',
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <View style={styles.sidebarIconSlot}>
                <TodayCalendarIcon size="sm" />
              </View>
              {!sidebarCollapsed && (
                <Text numberOfLines={1} style={[styles.sidebarLabel, { color: colors.textPrimary }]}>
                  {t('desktop.go_today')}
                </Text>
              )}
            </Pressable>

            <SidebarHorizonteItem sidebarCollapsed={sidebarCollapsed} />
          </View>

          <View style={{ flex: 1 }} />

          {/* Bottom Palette, Privacy & Collapse Controls */}
          <View style={[styles.sidebarFooterRow, sidebarCollapsed && styles.sidebarFooterCollapsed]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={
                hideBalances ? t('privacy.show_balances') : t('privacy.hide_balances')
              }
              onPress={() => {
                const nextHidden = !hideBalances;
                togglePrivacy();
                showToast({
                  message: nextHidden ? t('privacy.enabled_toast') : t('privacy.disabled_toast'),
                });
              }}
              style={({ hovered }: WebPressableState) => [
                styles.collapseBtn,
                {
                  borderRadius: 10,
                  backgroundColor: hideBalances
                    ? colors.brandSoft
                    : hovered
                      ? colors.surface
                      : 'transparent',
                },
              ]}
              hitSlop={8}
            >
              {hideBalances ? (
                <EyeOff size={16} color={colors.brandText} />
              ) : (
                <Eye size={16} color={colors.textSecondary} />
              )}
            </Pressable>

            <Pressable
              accessibilityLabel={language === 'pt' ? 'Paleta de cores' : 'Color palette'}
              onPress={() => setIsPaletteOpen(true)}
              style={({ hovered }: WebPressableState) => [
                styles.collapseBtn,
                { borderRadius: 10, backgroundColor: hovered ? colors.surface : 'transparent' },
              ]}
              hitSlop={8}
            >
              <Palette size={16} color={colors.textSecondary} />
            </Pressable>

            <Pressable
              accessibilityLabel={
                sidebarCollapsed
                  ? language === 'pt'
                    ? 'Abrir menu lateral'
                    : 'Expand sidebar'
                  : language === 'pt'
                    ? 'Fechar menu lateral'
                    : 'Collapse sidebar'
              }
              onPress={() => setSidebarCollapsed((prev) => !prev)}
              style={({ hovered }: WebPressableState) => [
                styles.collapseBtn,
                { borderRadius: 10, backgroundColor: hovered ? colors.surface : 'transparent' },
              ]}
              hitSlop={8}
            >
              <AnimatedChevron expanded={sidebarCollapsed} fromDeg={0} toDeg={180}>
                <ChevronLeft size={16} color={colors.textSecondary} />
              </AnimatedChevron>
            </Pressable>
          </View>
    </>
  ) : null;

  return (
    <View style={[styles.shell, { backgroundColor: colors.bg }]}>
      {isDesktop &&
        (Platform.OS === 'web' ? (
          <View style={[styles.sidebar, webSidebarStyle]}>{sidebarContent}</View>
        ) : (
          <Animated.View style={[styles.sidebar, nativeSidebarStyle]}>
            {sidebarContent}
          </Animated.View>
        ))}

      <View style={styles.mainArea}>
        <Tabs
          screenOptions={{
            headerShown: false,
            animation: reduceMotion ? 'none' : 'shift',
            transitionSpec: {
              animation: 'timing',
              config: {
                duration: 220,
                easing: Easing.out(Easing.cubic),
              },
            },
            tabBarStyle: isDesktop
              ? { display: 'none' }
              : {
                  backgroundColor: colors.bg,
                  borderTopColor: colors.border,
                  height: 60 + bottomPad,
                  paddingBottom: bottomPad,
                  paddingTop: 6,
                },
            tabBarActiveTintColor: colors.brandText,
            tabBarInactiveTintColor: colors.textMuted,
            tabBarLabelStyle: {
              fontSize: isUltraNarrow ? 10 : 11.5,
              fontWeight: '700',
              letterSpacing: isUltraNarrow ? -0.2 : 0,
            },
            tabBarLabel: ({ color, children }) => (
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
                style={[
                  styles.tabBarLabelText,
                  isUltraNarrow && styles.tabBarLabelTextNarrow,
                  { color },
                ]}
              >
                {children}
              </Text>
            ),
          }}
        >
          <Tabs.Screen
            name="index"
            options={{
              title: t('tabs.ledger'),
              tabBarIcon: ({ color, focused }) => (
                <AnimatedTabIcon
                  name="ledger"
                  size={22}
                  color={color as string}
                  focused={focused}
                  reduceMotion={reduceMotion}
                />
              ),
            }}
          />
          <Tabs.Screen
            name="performance"
            options={{
              title: t('tabs.totals'),
              tabBarIcon: ({ color, focused }) => (
                <AnimatedTabIcon
                  name="totais"
                  size={22}
                  color={color as string}
                  focused={focused}
                  reduceMotion={reduceMotion}
                />
              ),
            }}
          />

          <Tabs.Screen
            name="fab-placeholder"
            options={{
              title: '',
              tabBarButton: () => (
                <View style={styles.fabContainer}>
                  <Pressable
                    accessibilityLabel={t('form.add_title')}
                    accessibilityRole="button"
                    onPress={() => router.push('/add')}
                    style={({ pressed }) => [
                      styles.fab,
                      {
                        backgroundColor: isDark ? colors.brand : colors.primary,
                        transform: [{ scale: pressed ? 0.92 : 1 }],
                      },
                    ]}
                  >
                    <Plus size={26} color={isDark ? colors.brandOn : '#FFFFFF'} strokeWidth={2.5} />
                  </Pressable>
                </View>
              ),
            }}
          />

          <Tabs.Screen
            name="tags"
            options={{
              title: t('tabs.tags'),
              tabBarIcon: ({ color, focused }) => (
                <AnimatedTabIcon
                  name="tags"
                  size={23}
                  color={color as string}
                  focused={focused}
                  reduceMotion={reduceMotion}
                />
              ),
            }}
          />
          <Tabs.Screen
            name="menu"
            options={{
              title: t('tabs.menu'),
              tabBarIcon: ({ color, focused }) => (
                <AnimatedTabIcon
                  name="menu"
                  size={22}
                  color={color as string}
                  focused={focused}
                  reduceMotion={reduceMotion}
                />
              ),
            }}
          />
        </Tabs>
      </View>

      {isDesktop && (hasOpenedMovement || movementModal.visible) && (
        <MovementModal
          visible={movementModal.visible}
          onClose={() => setMovementModal((prev) => ({ ...prev, visible: false }))}
          editId={movementModal.editId}
          initialType={movementModal.initialType}
          onOpenEdit={openMovementEdit}
        />
      )}

      <ResponsiveModal
        visible={isPaletteOpen}
        onClose={() => setIsPaletteOpen(false)}
        maxWidth={360}
        sheetStyle={{ borderRadius: 16 }}
      >
        <ThemeSchemePicker onClose={() => setIsPaletteOpen(false)} />
      </ResponsiveModal>

      <CommandPaletteModal
        onOpenTransaction={handleOpenFromPalette}
        onNewTransaction={handleNewFromPalette}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    flex: 1,
    flexDirection: 'row',
  },
  sidebar: {
    borderRightWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    paddingBottom: 8,
    flexDirection: 'column',
  },
  logoBtn: {
    height: 40,
    paddingHorizontal: 14,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandWordmark: {
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  sidebarSection: {
    gap: 4,
  },
  sidebarSearchBtn: {
    height: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 8,
    marginBottom: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  sidebarSearchLabel: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
  },
  shortcutBadge: {
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  shortcutBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  sidebarItem: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 8,
    paddingHorizontal: 10,
    borderRadius: 10,
    position: 'relative',
  },
  sidebarIconSlot: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sidebarItemCollapsed: {
    justifyContent: 'center',
    marginHorizontal: 8,
    paddingHorizontal: 0,
  },
  sidebarLabel: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  sidebarDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
    marginHorizontal: 12,
  },
  sidebarAddIcon: {
    width: 24,
    height: 24,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sidebarFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
  },
  sidebarFooterCollapsed: {
    flexDirection: 'column',
    gap: 4,
    paddingHorizontal: 0,
  },
  collapseBtn: {
    height: 36,
    width: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mainArea: {
    flex: 1,
    minWidth: 0,
  },
  tabIconWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 52,
    height: 30,
    borderRadius: 12,
  },
  tabIconPillBg: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 12,
  },
  tabBarLabelText: {
    fontSize: 11.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  tabBarLabelTextNarrow: {
    fontSize: 10,
    letterSpacing: -0.2,
    marginHorizontal: -4,
  },
  topActiveBar: {
    position: 'absolute',
    top: -6,
    left: 10,
    width: 32,
    height: 3,
    borderRadius: 2,
  },
  fabContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fab: {
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
