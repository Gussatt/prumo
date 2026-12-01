import { useTheme } from '../context/ThemeContext';

export const colors = {
  light: {
    bg: '#FFFFFF',
    surface: '#F6F7F9',
    textPrimary: '#1A1A1A',
    textSecondary: '#6B7280',
    border: '#E5E7EB',
    primary: '#1A1A1A',
    brand: '#F25C05',
  },
  dark: {
    bg: '#121214',
    surface: '#1C1C20',
    textPrimary: '#F9FAFB',
    textSecondary: '#9CA3AF',
    border: '#2A2A30',
    primary: '#FFFFFF',
    brand: '#FF6D1A',
  },
  status: {
    // Official App do Breno 5-tier balance heatmap palette (extracted from horizonte_alt.svg)
    balanceCritical: '#F26D70', // < -500
    balanceNegative: '#F8BEBF', // -500 .. < 0
    balanceWarning: '#FCE9B5',  // 0 .. < 1000
    balanceGood: '#95FDB8',     // 1000 .. < 2000
    balanceHealthy: '#96D87D',  // >= 2000
    balanceText: '#1A1A1A',

    // Movement & semantic accents
    green: '#43A047',
    lightGreen: '#7CB342',
    yellow: '#FCE9B5',
    red: '#D84315',
    pink: '#E91E63',
    purple: '#673AB7',
  },
};

export const useAppTheme = () => {
  const { theme } = useTheme();
  return {
    colors: { ...colors[theme], ...colors.status },
    isDark: theme === 'dark',
  };
};
