import React, { useState, useEffect, useRef } from 'react';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { TransactionTypeModal } from '../../src/components/Forms/TransactionTypeModal';
import { AppIcon } from '../../src/components/AppIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { AnimatedChevron, ScalePressable } from '../../src/components/ui/Motion';
import { MOTION } from '../../src/utils/motionConfig';
import {
  Plus,
  Menu as MenuIcon,
  ChevronLeft,
} from 'lucide-react-native';

const DESKTOP_BREAKPOINT = 900;
const BRAND_ORANGE = '#F25C05';

export default function TabLayout() {
  const { colors, isDark } = useAppTheme();
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const pathname = usePathname();
  const { width } = useWindowDimensions();

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  const sidebarWidth = useRef(new Animated.Value(196)).current;
  const sidebarAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    sidebarAnimRef.current?.stop();
    sidebarAnimRef.current = Animated.timing(sidebarWidth, {
      toValue: sidebarCollapsed ? 68 : 196,
      duration: MOTION.normal,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: false,
    });
    sidebarAnimRef.current.start();
  }, [sidebarCollapsed, sidebarWidth]);

  const isDesktop = width >= DESKTOP_BREAKPOINT;
  const bottomPad = Math.max(insets.bottom, 8);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;

      if (e.key.toLowerCase() === 'n' && !isModalOpen) {
        e.preventDefault();
        setIsModalOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isModalOpen]);

  const navItems = [
    {
      key: 'index',
      route: '/' as const,
      label: t('tabs.ledger').toLowerCase(),
      isActive: pathname === '/' || pathname === '/index',
      renderIcon: (color: string) => <AppIcon name="ledger" size={20} color={color} />,
    },
    {
      key: 'performance',
      route: '/performance' as const,
      label: t('tabs.totals').toLowerCase(),
      isActive: pathname === '/performance',
      renderIcon: (color: string) => (
        <AppIcon name="totais" size={20} color={color} forceTheme="light" />
      ),
    },
    {
      key: 'tags',
      route: '/tags' as const,
      label: t('tabs.tags').toLowerCase(),
      isActive: pathname === '/tags',
      renderIcon: (color: string) => (
        <AppIcon name="tags" size={20} color={color} forceTheme="light" />
      ),
    },
    {
      key: 'menu',
      route: '/menu' as const,
      label: t('tabs.menu').toLowerCase(),
      isActive: pathname === '/menu',
      renderIcon: (color: string) => <MenuIcon size={20} color={color} />,
    },
  ];

  const SidebarContainer: React.ComponentType<any> =
    Platform.OS === 'web' ? View : Animated.View;

  const sidebarAnimatedStyle =
    Platform.OS === 'web'
      ? ({
          width: sidebarCollapsed ? 68 : 196,
          overflow: 'hidden',
          backgroundColor: colors.bg,
          borderRightColor: colors.border,
          transition: 'width 200ms cubic-bezier(0.22, 1, 0.36, 1)',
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
        <SidebarContainer
          style={[
            styles.sidebar,
            sidebarAnimatedStyle,
          ]}
        >
          {/* Brand Logo */}
          <View style={styles.brandRow}>
            <View style={[styles.brandBadge, { backgroundColor: BRAND_ORANGE }]}>
              <Text style={styles.brandMark}>S</Text>
            </View>
            {!sidebarCollapsed && (
              <Text numberOfLines={1} style={[styles.brandName, { color: colors.textPrimary }]}>
                sheeting
              </Text>
            )}
          </View>

          {/* Primary Nav */}
          <View style={styles.sidebarSection}>
            {navItems.map((item) => (
              <Pressable
                key={item.key}
                onPress={() => router.replace(item.route)}
                style={({ pressed }) => [
                  styles.sidebarItem,
                  { opacity: pressed ? 0.7 : 1 },
                ]}
              >
                {item.isActive && <View style={styles.activeBar} />}
                {item.renderIcon(item.isActive ? BRAND_ORANGE : colors.textSecondary)}
                {!sidebarCollapsed && (
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.sidebarLabel,
                      {
                        color: item.isActive ? BRAND_ORANGE : colors.textPrimary,
                        fontWeight: item.isActive ? '700' : '500',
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

          {/* Add Button */}
          <ScalePressable
            onPress={() => setIsModalOpen(true)}
            scaleTo={0.96}
            contentStyle={styles.sidebarItem}
          >
            <View
              style={[
                styles.sidebarAddIcon,
                { backgroundColor: isDark ? '#fff' : '#1a1a1a' },
              ]}
            >
              <Plus size={14} color={isDark ? '#000' : '#fff'} />
            </View>
            {!sidebarCollapsed && (
              <View style={styles.addRowLabelWrap}>
                <Text
                  numberOfLines={1}
                  style={[styles.sidebarLabel, { color: colors.textPrimary, fontWeight: '600' }]}
                >
                  {t('form.add_title').toLowerCase()}
                </Text>
                <View style={[styles.kbdBadge, { borderColor: colors.border, backgroundColor: colors.surface }]}>
                  <Text style={[styles.kbdText, { color: colors.textSecondary }]}>N</Text>
                </View>
              </View>
            )}
          </ScalePressable>

          <View style={[styles.sidebarDivider, { backgroundColor: colors.border }]} />

          {/* Quick Shortcuts: Jump to Today + Horizonte */}
          <View style={styles.sidebarSection}>
            <Pressable
              onPress={() => router.replace(`/?jumpToday=${Date.now()}`)}
              style={({ pressed }) => [styles.sidebarItem, { opacity: pressed ? 0.7 : 1 }]}
            >
              <TodayCalendarIcon />
              {!sidebarCollapsed && (
                <Text numberOfLines={1} style={[styles.sidebarLabel, { color: colors.textPrimary }]}>
                  {t('desktop.go_today')}
                </Text>
              )}
            </Pressable>

            <Pressable
              onPress={() => router.push('/horizonte')}
              style={({ pressed }) => [styles.sidebarItem, { opacity: pressed ? 0.7 : 1 }]}
            >
              <HorizonteGridButton balances={[200, 200, 200, 200, 50, 200, 200, -10, 200]} />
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
            onPress={() => setSidebarCollapsed((prev) => !prev)}
            style={styles.collapseBtn}
            hitSlop={8}
          >
            <AnimatedChevron expanded={sidebarCollapsed} fromDeg={0} toDeg={180}>
              <ChevronLeft size={18} color={colors.textSecondary} />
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
            tabBarLabelStyle: { fontSize: 12, fontWeight: '600' },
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
                        backgroundColor: isDark ? '#fff' : '#1A1A1A',
                        transform: [{ scale: pressed ? 0.92 : 1 }],
                      },
                    ]}
                  >
                    <AnimatedChevron expanded={isModalOpen} fromDeg={0} toDeg={45} duration={MOTION.fast}>
                      <Plus size={30} color={isDark ? '#000' : '#fff'} />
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
      />
    </View>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, flexDirection: 'row' },
  mainArea: { flex: 1 },
  sidebar: {
    borderRightWidth: 1,
    paddingVertical: 18,
    paddingHorizontal: 12,
    flexDirection: 'column',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 8,
    marginBottom: 24,
  },
  brandBadge: {
    width: 28,
    height: 28,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  brandMark: { color: '#fff', fontWeight: '900', fontSize: 16 },
  brandName: { fontSize: 17, fontWeight: '800', letterSpacing: -0.3 },
  sidebarSection: { gap: 4 },
  sidebarItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 10,
    borderRadius: 8,
    position: 'relative',
  },
  activeBar: {
    position: 'absolute',
    left: -12,
    top: 6,
    bottom: 6,
    width: 3,
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
    backgroundColor: BRAND_ORANGE,
  },
  sidebarLabel: { fontSize: 14 },
  addRowLabelWrap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  kbdBadge: {
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 5,
    borderWidth: 1,
  },
  kbdText: { fontSize: 11, fontWeight: '700' },
  sidebarDivider: { height: 1, marginVertical: 14, marginHorizontal: 6 },
  sidebarAddIcon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  collapseBtn: {
    alignSelf: 'flex-end',
    padding: 8,
  },
  tabIconWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    width: 64,
    position: 'relative',
  },
  topActiveBar: {
    position: 'absolute',
    top: -10,
    width: 56,
    height: 3,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
  },
  fabContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fab: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.22,
    shadowRadius: 4,
    elevation: 6,
  },
});
