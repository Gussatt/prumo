import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Tabs, usePathname, useRouter } from 'expo-router';
import {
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
import { TransactionTypeModal } from '../../src/components/Forms/TransactionTypeModal';
import { MovementModal } from '../../src/components/Forms/MovementModal';
import { ResponsiveModal } from '../../src/components/ui/ResponsiveModal';
import { ThemeSchemePicker } from '../../src/components/ui/ThemeSchemePicker';
import { AppIcon } from '../../src/components/AppIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { AnimatedChevron } from '../../src/components/ui/Motion';
import { MOTION } from '../../src/utils/motionConfig';
import { emitJumpToToday } from '../../src/utils/jumpTodayBus';
import {
  useSQL,
  useConfigValue,
  type BudgetCategory,
  type CreditCard,
  type Transaction,
} from '../../src/db/db';
import { useFilteredTransactions } from '../../src/hooks/useFilteredTransactions';
import { calculateDailyBudget } from '../../src/utils/budgetCalc';
import { computeFutureBalances } from '../../src/utils/ledgerEngine';
import {
  Plus,
  Menu as MenuIcon,
  ChevronLeft,
  Palette,
} from 'lucide-react-native';

const DESKTOP_BREAKPOINT = 900;
const SIDEBAR_EXPANDED_W = 180;
const SIDEBAR_COLLAPSED_W = 60;
const SIDEBAR_STORAGE_KEY = 'sheeting-sidebar-collapsed';

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };
type WebSidebarStyle = ViewStyle & { transition?: string; willChange?: string };

/**
 * Desktop-only sidebar item for Horizonte 3-band preview.
 * Isolates SQL subscriptions so mobile and TabLayout do not re-render on DB writes.
 */
function SidebarHorizonteItem({ sidebarCollapsed }: { sidebarCollapsed: boolean }) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const router = useRouter();

  const allTransactions = useSQL<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL');
  const filteredTxs = useFilteredTransactions(allTransactions, 'calcSaldos');
  const categories = useSQL<BudgetCategory>('SELECT * FROM budget_categories WHERE deleted_at IS NULL');
  const creditCards = useSQL<CreditCard>('SELECT * FROM credit_cards WHERE deleted_at IS NULL');
  const divisorStr = useConfigValue('daily_divisor', '30');

  const nextThreeBalances = useMemo(() => {
    const { daily } = calculateDailyBudget(categories, Math.max(1, Number(divisorStr) || 30));
    return computeFutureBalances({
      transactions: filteredTxs,
      creditCards,
      dailyAllowance: daily,
      count: 3,
    });
  }, [filteredTxs, categories, creditCards, divisorStr]);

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
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const { width } = useWindowDimensions();

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [movementTypeToAdd, setMovementTypeToAdd] = useState<Transaction['type'] | null>(null);
  const [hasOpenedMovement, setHasOpenedMovement] = useState(false);
  const modalHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
    };
  }, []);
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
  const bottomPad = Math.max(insets.bottom, 8);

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
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;

      if (e.key.toLowerCase() === 'n' && !isModalOpen && !movementTypeToAdd) {
        e.preventDefault();
        setIsModalOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen, movementTypeToAdd]);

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
      renderIcon: (color: string) => <MenuIcon size={18} color={color} />,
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
              onPress={() => setIsModalOpen(true)}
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

          {/* Bottom Palette & Collapse Controls */}
          <View style={[styles.sidebarFooterRow, sidebarCollapsed && styles.sidebarFooterCollapsed]}>
            <Pressable
              accessibilityLabel={language === 'pt' ? 'Paleta de cores' : 'Color palette'}
              onPress={() => setIsPaletteOpen(true)}
              style={({ hovered }: WebPressableState) => [
                styles.collapseBtn,
                { borderRadius: 10, backgroundColor: hovered ? colors.surface : 'transparent' },
              ]}
              hitSlop={8}
            >
              <Palette size={16} color={colors.brandText} />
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
            tabBarInactiveTintColor: colors.textPrimary,
            tabBarLabelStyle: { fontSize: 12, fontWeight: '700' },
          }}
        >
          <Tabs.Screen
            name="index"
            options={{
              title: t('tabs.ledger'),
              tabBarIcon: ({ color, focused }) => (
                <View style={styles.tabIconWrap}>
                  {focused && <View style={[styles.topActiveBar, { backgroundColor: colors.brand }]} />}
                  <AppIcon name="ledger" size={24} color={color as string} />
                </View>
              ),
            }}
          />
          <Tabs.Screen
            name="performance"
            options={{
              title: t('tabs.totals'),
              tabBarIcon: ({ color, focused }) => (
                <View style={styles.tabIconWrap}>
                  {focused && <View style={[styles.topActiveBar, { backgroundColor: colors.brand }]} />}
                  <AppIcon name="totais" size={24} color={color as string} />
                </View>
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
                    onPress={() => setIsModalOpen(true)}
                    style={({ pressed }) => [
                      styles.fab,
                      {
                        backgroundColor: colors.brand,
                        transform: [{ scale: pressed ? 0.92 : 1 }],
                      },
                    ]}
                  >
                    <AnimatedChevron expanded={isModalOpen} fromDeg={0} toDeg={45} duration={MOTION.fast}>
                      <Plus size={28} color={colors.brandOn} />
                    </AnimatedChevron>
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
                <View style={styles.tabIconWrap}>
                  {focused && <View style={[styles.topActiveBar, { backgroundColor: colors.brand }]} />}
                  <AppIcon name="tags" size={24} color={color as string} />
                </View>
              ),
            }}
          />
          <Tabs.Screen
            name="menu"
            options={{
              title: t('tabs.menu'),
              tabBarIcon: ({ color, focused }) => (
                <View style={styles.tabIconWrap}>
                  {focused && <View style={[styles.topActiveBar, { backgroundColor: colors.brand }]} />}
                  <MenuIcon size={24} color={color as string} />
                </View>
              ),
            }}
          />
        </Tabs>
      </View>

      <TransactionTypeModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSelectType={
          isDesktop
            ? (selectedType) => {
                const openMovement = () => {
                  setHasOpenedMovement(true);
                  setMovementTypeToAdd(selectedType);
                };
                if (Platform.OS === 'ios') {
                  if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
                  modalHandoffTimerRef.current = setTimeout(openMovement, MOTION.modalExit + 80);
                } else {
                  openMovement();
                }
              }
            : undefined
        }
      />

      {isDesktop && (hasOpenedMovement || Boolean(movementTypeToAdd)) && (
        <MovementModal
          visible={Boolean(movementTypeToAdd)}
          onClose={() => setMovementTypeToAdd(null)}
          initialType={movementTypeToAdd ?? 'expense'}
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
    </View>
  );
}

const styles = StyleSheet.create({
  shell: {
    flex: 1,
    flexDirection: 'row',
  },
  sidebar: {
    borderRightWidth: 1,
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
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  sidebarSection: {
    gap: 4,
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
    height: 1,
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
    width: 48,
    height: 32,
  },
  topActiveBar: {
    position: 'absolute',
    top: -6,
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
