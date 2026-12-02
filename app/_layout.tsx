import { useEffect } from 'react';
import { Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ThemeProvider, useTheme } from '../src/context/ThemeContext';
import { LanguageProvider, useLanguage } from '../src/context/LanguageContext';
import { AuthProvider } from '../src/context/AuthContext';
import { Platform, UIManager } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { colors as themePalette } from '../src/styles/theme';
import { AppAlertHost } from '../src/components/ui/AppAlertHost';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

function WebGlobalPolish({ isDark }: { isDark: boolean }) {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const styleId = 'sheeting-web-polish';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    const track = isDark ? themePalette.dark.bg : themePalette.light.bg;
    const thumb = isDark ? '#32323A' : '#D1D5DB';
    const thumbHover = isDark ? '#4B4B57' : '#9CA3AF';

    styleEl.textContent = `
      @import url('https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400..700;1,9..40,400..700&display=swap');
      html, body, #root {
        background-color: ${track};
        color-scheme: ${isDark ? 'dark' : 'light'};
        font-family: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        transition: background-color 220ms ease, color 180ms ease, border-color 220ms ease;
      }
      body *, input, textarea, button {
        font-family: "DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      }
      @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after {
          animation-duration: 0.01ms !important;
          transition-duration: 0.01ms !important;
        }
      }
      @keyframes sheeting-fade-in {
        from { opacity: 0; }
        to { opacity: 1; }
      }
      @keyframes sheeting-slide-right {
        from { opacity: 0; transform: translate3d(16px, 0, 0); }
        to { opacity: 1; transform: translate3d(0, 0, 0); }
      }
      @keyframes sheeting-slide-left {
        from { opacity: 0; transform: translate3d(-16px, 0, 0); }
        to { opacity: 1; transform: translate3d(0, 0, 0); }
      }
      @keyframes sheeting-slide-up {
        from { opacity: 0; transform: translate3d(0, 8px, 0); }
        to { opacity: 1; transform: translate3d(0, 0, 0); }
      }
      @keyframes sheeting-scroll-next {
        0% { opacity: 0.45; transform: translate3d(24%, 0, 0); }
        100% { opacity: 1; transform: translate3d(0, 0, 0); }
      }
      @keyframes sheeting-scroll-prev {
        0% { opacity: 0.45; transform: translate3d(-24%, 0, 0); }
        100% { opacity: 1; transform: translate3d(0, 0, 0); }
      }
      @keyframes sheeting-pop {
        0% { transform: scale(0.75); opacity: 0.4; }
        70% { transform: scale(1.08); opacity: 1; }
        100% { transform: scale(1); opacity: 1; }
      }
      @keyframes sheeting-spin {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
      }
      input:focus, textarea:focus, [tabindex]:focus {
        outline: none !important;
      }
      *::-webkit-scrollbar {
        width: 7px;
        height: 7px;
      }
      *::-webkit-scrollbar-track {
        background: transparent;
      }
      *::-webkit-scrollbar-thumb {
        background-color: ${thumb};
        border-radius: 999px;
      }
      *::-webkit-scrollbar-thumb:hover {
        background-color: ${thumbHover};
      }
      *::-webkit-scrollbar-button {
        display: none;
        width: 0;
        height: 0;
      }
    `;
  }, [isDark]);

  return null;
}

function WebDocumentTitle() {
  const pathname = usePathname();
  const { t } = useLanguage();

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    let section = t('tabs.ledger').toLowerCase();
    if (pathname === '/performance') section = t('tabs.totals').toLowerCase();
    else if (pathname === '/tags') section = t('tabs.tags').toLowerCase();
    else if (pathname === '/menu') section = t('tabs.menu').toLowerCase();
    else if (pathname === '/horizonte') section = t('horizonte.title').toLowerCase();
    else if (pathname === '/diario-medio') section = t('diario_medio.title').toLowerCase();
    else if (pathname === '/daily-calculation') section = t('daily_calc.title').toLowerCase();
    else if (pathname === '/credit-cards') section = 'cartões';
    document.title = `${section} · prumo`;
  }, [pathname, t]);

  return null;
}

function RootNavigator() {
  const { theme } = useTheme();
  const isDark = theme === 'dark';
  return (
    <>
      <WebGlobalPolish isDark={isDark} />
      <WebDocumentTitle />
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          title: 'prumo',
          headerShown: false,
          gestureEnabled: true,
          fullScreenGestureEnabled: true,
          animationDuration: 240,
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="auth/login" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="auth/signup" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="transactions" options={{ animation: 'slide_from_left' }} />
        <Stack.Screen name="add" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="add-budget-category" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="horizonte" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="diario-medio" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="daily-calculation" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="credit-cards" options={{ animation: 'slide_from_right' }} />
      </Stack>
      <AppAlertHost />
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <LanguageProvider>
        <ThemeProvider>
          <AuthProvider>
            <RootNavigator />
          </AuthProvider>
        </ThemeProvider>
      </LanguageProvider>
    </SafeAreaProvider>
  );
}
