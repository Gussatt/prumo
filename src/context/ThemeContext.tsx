import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { Appearance } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

export type Theme = 'light' | 'dark';
export type ColorSchemeId = 'mango' | 'berry' | 'terracotta' | 'cobalt' | 'matcha';

const THEME_STORAGE_KEY = '@sheeting_theme';
const SCHEME_STORAGE_KEY = '@prumo_color_scheme';

const VALID_SCHEMES = new Set<ColorSchemeId>(['mango', 'berry', 'terracotta', 'cobalt', 'matcha']);

interface ThemeContextType {
  theme: Theme;
  colorScheme: ColorSchemeId;
  toggleTheme: () => void;
  setTheme: (theme: Theme) => void;
  setColorScheme: (scheme: ColorSchemeId) => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

export const ThemeProvider: React.FC<{
  children: React.ReactNode;
  initialTheme?: Theme;
  initialColorScheme?: ColorSchemeId;
}> = ({ children, initialTheme, initialColorScheme }) => {
  const systemTheme = Appearance.getColorScheme();
  const [theme, setThemeState] = useState<Theme>(
    initialTheme || (systemTheme === 'light' ? 'light' : 'dark')
  );
  const [colorScheme, setColorSchemeState] = useState<ColorSchemeId>(
    initialColorScheme || 'mango'
  );

  useEffect(() => {
    if (!initialTheme) {
      AsyncStorage.getItem(THEME_STORAGE_KEY)
        .then((saved) => {
          if (saved === 'light' || saved === 'dark') {
            setThemeState(saved);
          }
        })
        .catch(() => {});
    }
    if (!initialColorScheme) {
      AsyncStorage.getItem(SCHEME_STORAGE_KEY)
        .then((saved) => {
          if (saved && VALID_SCHEMES.has(saved as ColorSchemeId)) {
            setColorSchemeState(saved as ColorSchemeId);
          }
        })
        .catch(() => {});
    }
  }, [initialTheme, initialColorScheme]);

  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    AsyncStorage.setItem(THEME_STORAGE_KEY, next).catch(() => {});
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      AsyncStorage.setItem(THEME_STORAGE_KEY, next).catch(() => {});
      return next;
    });
  }, []);

  const setColorScheme = useCallback((next: ColorSchemeId) => {
    setColorSchemeState(next);
    AsyncStorage.setItem(SCHEME_STORAGE_KEY, next).catch(() => {});
  }, []);

  const value = useMemo(
    () => ({ theme, colorScheme, toggleTheme, setTheme, setColorScheme }),
    [theme, colorScheme, toggleTheme, setTheme, setColorScheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export const useTheme = () => {
  const context = useContext(ThemeContext);
  if (context === undefined) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
