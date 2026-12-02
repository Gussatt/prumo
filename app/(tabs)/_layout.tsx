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
} from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { addDays, endOfDay, startOfDay } from 'date-fns';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { TransactionTypeModal } from '../../src/components/Forms/TransactionTypeModal';
import { MovementModal } from '../../src/components/Forms/MovementModal';
import { AppIcon } from '../../src/components/AppIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { AnimatedChevron } from '../../src/components/ui/Motion';
import { MOTION } from '../../src/utils/motionConfig';
import { emitJumpToToday } from '../../src/utils/jumpTodayBus';
import { useSQL, useConfigValue, type BudgetCategory, type Transaction } from '../../src/db/db';
import { useFilteredTransactions } from '../../src/hooks/useFilteredTransactions';
import { calculateDailyBudget } from '../../src/utils/budgetCalc';
import {
  calculateOpeningBalance,
  expandRecurringTransactions,
  transactionDelta,
} from '../../src/utils/recurrence';
import { getDateKey, toDateKey } from '../../src/utils/dateKey';
import {
  Plus,
  Menu as MenuIcon,
  ChevronLeft,
} from 'lucide-react-native';

const DESKTOP_BREAKPOINT = 900;
const BRAND_ORANGE = '#FF5917';
const SIDEBAR_STORAGE_KEY = 'sheeting-sidebar-collapsed';

function PrumoWalletLogo() {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none">
      <Rect x={2} y={5} width={20} height={15} rx={4} fill={BRAND_ORANGE} />
      <Path
        d="M2 9.5C6.5 7.5 10.5 11.5 15 9.5C17.8 8.3 20 8.5 22 9.5V7C22 5.89543 21.1046 5 20 5H4C2.89543 5 2 5.89543 2 7V9.5Z"
        fill="#FFFFFF"
        fillOpacity={0.28}
      />
      <Rect x={15.5} y={11} width={4.5} height={3.5} rx={1.75} fill="#FFFFFF" />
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

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [movementTypeToAdd, setMovementTypeToAdd] = useState<Transaction['type'] | null>(null);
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
  const bottomPad = Math.max(insets.bottom, 8);

  const sidebarWidth = useRef(new Animated.Value(sidebarCollapsed ? 48 : 144)).current;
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
      toValue: sidebarCollapsed ? 48 : 144,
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

  // Lightweight 3-day balance summary for the desktop sidebar Horizonte 3-band icon
  const allTransactions = useSQL<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL');
  const filteredTxs = useFilteredTransactions(allTransactions, 'calcSaldos');
  const categories = useSQL<BudgetCategory>('SELECT * FROM budget_categories WHERE deleted_at IS NULL');
  const divisorStr = useConfigValue('daily_divisor', '30');

  const nextThreeBalances = useMemo(() => {
    if (!isDesktop) return [];
    const todayStart = startOfDay(new Date());
    const windowEnd = endOfDay(addDays(todayStart, 2));
    let running = calculateOpeningBalance(filteredTxs, todayStart);
    const { daily } = calculateDailyBudget(categories, Math.max(1, Number(divisorStr) || 30));
    const expanded = expandRecurringTransactions(filteredTxs, todayStart, windowEnd);

    const byDay = new Map<string, Transaction[]>();
    for (const tx of expanded) {
      const k = getDateKey(tx.date);
      const bucket = byDay.get(k);
      if (bucket) bucket.push(tx);
      else byDay.set(k, [tx]);
    }

    const balances: number[] = [];
    for (let offset = 0; offset < 3; offset++) {
      const d = addDays(todayStart, offset);
      const dKey = toDateKey(d);
      const dayTxs = byDay.get(dKey) ?? [];
      let hasRealDaily = false;
      for (const tx of dayTxs) {
        running += transactionDelta(tx);
        if (tx.type === 'daily') hasRealDaily = true;
      }
      if (offset > 0 && !hasRealDaily && daily > 0) {
        running -= daily;
      }
      balances.push(Number(running.toFixed(2)));
    }
    return balances;
  }, [isDesktop, filteredTxs, categories, divisorStr]);

  const navItems = [
    {
      key: 'index',
      route: '/' as const,
      label: t('tabs.ledger').toLowerCase(),
      isActive: pathname === '/' || pathname === '/index',
      renderIcon: (color: string) => <AppIcon name="ledger" size={18} color={color} />,
    },
    {
      key: 'performance',
      route: '/performance' as const,
      label: t('tabs.totals').toLowerCase(),
      isActive: pathname === '/performance',
      renderIcon: (color: string) => (
        <AppIcon name="totais" size={18} color={color} forceTheme="light" />
      ),
    },
    {
      key: 'tags',
      route: '/tags' as const,
      label: t('tabs.tags').toLowerCase(),
      isActive: pathname === '/tags',
      renderIcon: (color: string) => (
        <AppIcon name="tags" size={18} color={color} forceTheme="light" />
      ),
    },
    {
      key: 'menu',
      route: '/menu' as const,
      label: t('tabs.menu').toLowerCase(),
      isActive: pathname === '/menu',
      renderIcon: (color: string) => <MenuIcon size={17} color={color} />,
    },
  ];

  const SidebarContainer: React.ComponentType<any> =
    Platform.OS === 'web' ? View : Animated.View;

  const sidebarAnimatedStyle =
    Platform.OS === 'web'
      ? ({
          width: sidebarCollapsed ? 48 : 144,
          overflow: 'hidden',
          backgroundColor: colors.bg,
          borderRightColor: colors.border,
          transition: 'width 260ms ease',
          willChange: 'width',
        } as any)
      : {
          width: sidebarWidth,
          overflow: 'hidden' as const,
          backgroundColor: colors.bg,
          borderRightColor: colors.border,
        };

  return (
    <View style={[styles.shell, { backgroundColor: colors.bg }]}>
      {isDesktop && (
        <SidebarContainer style={[styles.sidebar, sidebarAnimatedStyle]}>
          {/* Top Wallet/Wave Logo */}
          <Pressable
            accessibilityLabel="Ir para home"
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
            <PrumoWalletLogo />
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
                style={({ pressed, hovered }: any) => [
                  styles.sidebarItem,
                  sidebarCollapsed && styles.sidebarItemCollapsed,
                  {
                    backgroundColor: hovered ? colors.surface : 'transparent',
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                {item.isActive && <View style={styles.activeBar} />}
                <View style={styles.sidebarIconSlot}>
                  {item.renderIcon(item.isActive ? BRAND_ORANGE : colors.textPrimary)}
                </View>
                {!sidebarCollapsed && (
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.sidebarLabel,
                      {
                        color: item.isActive ? BRAND_ORANGE : colors.textPrimary,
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
              style={({ pressed, hovered }: any) => [
                styles.sidebarItem,
                sidebarCollapsed && styles.sidebarItemCollapsed,
                {
                  backgroundColor: hovered ? colors.surface : 'transparent',
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <View style={styles.sidebarIconSlot}>
                <View
                  style={[
                    styles.sidebarAddIcon,
                    { backgroundColor: colors.textPrimary },
                  ]}
                >
                  <Plus size={13} color={colors.bg} strokeWidth={2.6} />
                </View>
              </View>
              {!sidebarCollapsed && (
                <Text numberOfLines={1} style={[styles.sidebarLabel, { color: colors.textPrimary }]}>
                  {t('form.add_title').toLowerCase()}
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
              style={({ pressed, hovered }: any) => [
                styles.sidebarItem,
                sidebarCollapsed && styles.sidebarItemCollapsed,
                {
                  backgroundColor: hovered ? colors.surface : 'transparent',
                  opacity: pressed ? 0.75 : 1,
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

            <Pressable
              onPress={() => router.push('/horizonte')}
              style={({ pressed, hovered }: any) => [
                styles.sidebarItem,
                sidebarCollapsed && styles.sidebarItemCollapsed,
                {
                  backgroundColor: hovered ? colors.surface : 'transparent',
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <View style={styles.sidebarIconSlot}>
                <HorizonteGridButton
                  variant="bands"
                  balances={nextThreeBalances}
                />
              </View>
              {!sidebarCollapsed && (
                <Text numberOfLines={1} style={[styles.sidebarLabel, { color: colors.textPrimary }]}>
                  {t('horizonte.title').toLowerCase()}
                </Text>
              )}
            </Pressable>
          </View>

          <View style={{ flex: 1 }} />

          {/* Collapse Toggle */}
          <Pressable
            accessibilityLabel={sidebarCollapsed ? 'Abrir menu lateral' : 'Fechar menu lateral'}
            onPress={() => setSidebarCollapsed((prev) => !prev)}
            style={[
              styles.collapseBtn,
              sidebarCollapsed && { alignSelf: 'center', marginRight: 0 },
            ]}
            hitSlop={8}
          >
            <AnimatedChevron expanded={sidebarCollapsed} fromDeg={0} toDeg={180}>
              <ChevronLeft size={16} color={colors.textSecondary} />
            </AnimatedChevron>
          </Pressable>
        </SidebarContainer>
      )}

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
            tabBarActiveTintColor: colors.brand,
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
                  <AppIcon name="totais" size={24} color={color as string} forceTheme="light" />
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
                        backgroundColor: colors.textPrimary,
                        transform: [{ scale: pressed ? 0.92 : 1 }],
                      },
                    ]}
                  >
                    <AnimatedChevron expanded={isModalOpen} fromDeg={0} toDeg={45} duration={MOTION.fast}>
                      <Plus size={30} color={colors.bg} />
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
                  <AppIcon name="tags" size={24} color={color as string} forceTheme="light" />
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
                setHasOpenedMovement(true);
                setMovementTypeToAdd(selectedType);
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
    height: 36,
    paddingHorizontal: 12,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
  },
  sidebarSection: {
    gap: 4,
  },
  sidebarItem: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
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
    paddingHorizontal: 0,
  },
  activeBar: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 2,
    backgroundColor: BRAND_ORANGE,
  },
  sidebarLabel: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
  },
  sidebarDivider: {
    height: 1,
    marginVertical: 6,
  },
  sidebarAddIcon: {
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  collapseBtn: {
    height: 40,
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-end',
    marginRight: 4,
  },
  mainArea: {
    flex: 1,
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
