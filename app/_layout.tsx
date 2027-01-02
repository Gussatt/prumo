import { useEffect } from 'react';
import { Stack, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { ThemeProvider, useTheme, type ColorSchemeId } from '../src/context/ThemeContext';
import { LanguageProvider, useLanguage } from '../src/context/LanguageContext';
import { AuthProvider } from '../src/context/AuthContext';
import { FinanceDataProvider } from '../src/context/FinanceDataContext';
import { PrivacyProvider } from '../src/context/PrivacyContext';
import { Platform, UIManager } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { COLOR_SCHEMES } from '../src/styles/theme';
import { AppAlertHost } from '../src/components/ui/AppAlertHost';
import { ToastHost } from '../src/components/ui/ToastHost';
import { ResetPasswordModal } from '../src/components/Auth/ResetPasswordModal';
import { PrumoAiFab } from '../src/components/ui/PrumoAiFab';
import { ErrorBoundary } from '../src/components/ui/ErrorBoundary';
import { usePluggyAutoSync } from '../src/hooks/usePluggyAutoSync';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

function WebGlobalPolish({ isDark, colorScheme }: { isDark: boolean; colorScheme: ColorSchemeId }) {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const staticStyleId = 'sheeting-web-static';
    if (document.getElementById(staticStyleId)) return;

    const staticEl = document.createElement('style');
    staticEl.id = staticStyleId;
    staticEl.textContent = `
      @import url('https://fonts.googleapis.com/css2?family=Outfit:wght@400..800&display=swap');
      html, body, #root {
        font-family: "Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-variant-numeric: tabular-nums;
        -webkit-font-smoothing: antialiased;
        -moz-osx-font-smoothing: grayscale;
        text-rendering: optimizeLegibility;
        transition: background-color 220ms ease, color 180ms ease, border-color 220ms ease;
      }
      body *, input, textarea, button {
        font-family: "Outfit", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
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
      *:focus:not(:focus-visible) {
        outline: none;
      }
      *::-webkit-scrollbar {
        width: 7px;
        height: 7px;
      }
      *::-webkit-scrollbar-track {
        background: transparent;
      }
      *::-webkit-scrollbar-button {
        display: none;
        width: 0;
        height: 0;
      }
    `;
    document.head.appendChild(staticEl);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const styleId = 'sheeting-web-polish';
    let styleEl = document.getElementById(styleId) as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = styleId;
      document.head.appendChild(styleEl);
    }
    const scheme = COLOR_SCHEMES[colorScheme] ?? COLOR_SCHEMES.mango;
    const tokens = isDark ? scheme.dark : scheme.light;
    const track = tokens.bg;
    const thumb = tokens.textGhost;
    const thumbHover = tokens.textMuted;

    styleEl.textContent = `
      html, body, #root {
        background-color: ${track};
        color-scheme: ${isDark ? 'dark' : 'light'};
      }
      :focus-visible {
        outline: 2px solid ${tokens.brand};
        outline-offset: 2px;
      }
      *::-webkit-scrollbar-thumb {
        background-color: ${thumb};
        border-radius: 999px;
      }
      *::-webkit-scrollbar-thumb:hover {
        background-color: ${thumbHover};
      }
    `;
  }, [isDark, colorScheme]);

  return null;
}

function WebDocumentTitle() {
  const pathname = usePathname();
  const { t } = useLanguage();

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    let section = t('tabs.ledger');
    if (pathname === '/performance') section = t('tabs.totals');
    else if (pathname === '/tags') section = t('tabs.tags');
    else if (pathname === '/menu') section = t('tabs.menu');
    else if (pathname === '/horizonte') section = t('horizonte.title');
    else if (pathname === '/diario-medio') section = t('diario_medio.title');
    else if (pathname === '/daily-calculation') section = t('daily_calc.title');
    else if (pathname === '/credit-cards') section = t('routes.cards');
    else if (pathname === '/telegram') section = t('telegram.title');
    else if (pathname === '/mcp') section = t('mcp.title');
    else if (pathname === '/pluggy') section = t('pluggy.title');
    else if (pathname === '/pluggy-portfolio') section = t('pluggy_port.title');
    else if (pathname === '/ai-chat') section = t('aiChat.title');
    else if (pathname === '/annual-report') section = t('annual.title');
    else if (pathname === '/recurring') section = t('bills_cal.title');
    else if (pathname === '/transactions') section = t('routes.transactions');
    else if (pathname === '/add') section = t('tx.new');
    else if (pathname === '/add-budget-category') section = t('routes.add_budget_category');
    else if (pathname === '/auth/signup') section = t('auth.signup_title');
    else if (pathname === '/auth/login' || pathname.startsWith('/auth/')) section = t('auth.login_title');
    document.title = `${section} · Prumo`;
  }, [pathname, t]);

  return null;
}

function RootNavigator() {
  const { theme, colorScheme } = useTheme();
  const isDark = theme === 'dark';
  return (
    <>
      <WebGlobalPolish isDark={isDark} colorScheme={colorScheme} />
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
        <Stack.Screen name="auth/callback" options={{ animation: 'fade' }} />
        <Stack.Screen name="transactions" options={{ animation: 'slide_from_left' }} />
        <Stack.Screen name="add" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="add-budget-category" options={{ animation: 'slide_from_bottom' }} />
        <Stack.Screen name="horizonte" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="diario-medio" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="daily-calculation" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="credit-cards" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="telegram" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="mcp" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="pluggy" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="pluggy-portfolio" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="ai-chat" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="annual-report" options={{ animation: 'slide_from_right' }} />
        <Stack.Screen name="recurring" options={{ animation: 'slide_from_right' }} />
      </Stack>
      <PrumoAiFab />
      <ResetPasswordModal />
      <AppAlertHost />
      <ToastHost />
    </>
  );
}

function PluggyAutoSyncRunner() {
  usePluggyAutoSync();
  return null;
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <LanguageProvider>
        <ThemeProvider>
          <PrivacyProvider>
            <AuthProvider>
              <FinanceDataProvider>
                <PluggyAutoSyncRunner />
                <ErrorBoundary>
                  <RootNavigator />
                </ErrorBoundary>
              </FinanceDataProvider>
            </AuthProvider>
          </PrivacyProvider>
        </ThemeProvider>
      </LanguageProvider>
    </SafeAreaProvider>
  );
}
