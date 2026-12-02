import { useTheme } from '../context/ThemeContext';

export const colors = {
  light: {
    bg: '#FFFFFF',
    surface: '#EDEDEE',
    cardBg: '#FFFFFF',
    textPrimary: '#1D1F23',
    textSecondary: '#393E46',
    textMuted: '#6C7179',
    textGhost: '#A0A4AB',
    iconPlaceholder: '#EDEDEE',
    border: 'rgba(0, 0, 0, 0.15)',
    cellBorder: 'rgba(29, 31, 35, 0.10)',
    weekendBg: '#EDEDEE',
    primary: '#1D1F23',
    brand: '#FF5917',
  },
  dark: {
    bg: '#1D1F23',
    surface: '#2B2E34',
    cardBg: '#1D1F23',
    textPrimary: '#EDEDEE',
    textSecondary: '#B6B8BC',
    textMuted: '#91949A',
    textGhost: '#484D57',
    iconPlaceholder: '#2B2E34',
    border: 'rgba(255, 255, 255, 0.15)',
    cellBorder: 'rgba(255, 255, 255, 0.10)',
    weekendBg: '#2B2E34',
    primary: '#EDEDEE',
    brand: '#FF5917',
  },
  status: {
    // 5-tier balance semaphore light palette
    balanceCritical: '#F26D70', // < -500
    balanceNegative: '#F8BEBF', // -500 .. < 0
    balanceWarning: '#FCE9B5',  // 0 .. <= 1000
    balanceGood: '#95FDB8',     // > 1000 .. <= 2000
    balanceHealthy: '#96D87D',  // > 2000
    balanceText: '#1D1F23',

    // Movement & semantic accents
    green: '#529952',      // entradas
    lightGreen: '#84CC16', // economias
    yellow: '#FCE9B5',
    red: '#E62D2D',        // saídas
    pink: '#EC4899',       // diários
    purple: '#7C3AED',     // cartão
  },
};

export const useAppTheme = () => {
  const { theme } = useTheme();
  return {
    colors: { ...colors[theme], ...colors.status },
    isDark: theme === 'dark',
  };
};
