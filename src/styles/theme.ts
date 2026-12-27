import { useMemo } from 'react';
import { useTheme, type ColorSchemeId, type Theme } from '../context/ThemeContext';

export interface SurfaceTokens {
  bg: string;
  surface: string;
  cardBg: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textGhost: string;
  iconPlaceholder: string;
  border: string;
  cellBorder: string;
  weekendBg: string;
  primary: string;
  brand: string;
  brandText: string;
  brandOn: string;
  brandSoft: string;
}

export interface StatusTokens {
  balanceCritical: string;
  balanceNegative: string;
  balanceWarning: string;
  balanceGood: string;
  balanceHealthy: string;
  balanceText: string;
  green: string;
  greenDark: string;
  lightGreen: string;
  lightGreenDark: string;
  yellow: string;
  red: string;
  redDark: string;
  pink: string;
  pinkDark: string;
  /** Vibrant fill/bar/accent token; for accessible amber text or icons on light surfaces, use `brandText`. */
  amber: string;
  purple: string;
  purpleDark: string;
}

export interface ColorSchemeDefinition {
  id: ColorSchemeId;
  ptName: string;
  enName: string;
  ptMood: string;
  enMood: string;
  light: SurfaceTokens;
  dark: SurfaceTokens;
  status: StatusTokens;
}

export const COLOR_SCHEMES: Record<ColorSchemeId, ColorSchemeDefinition> = {
  mango: {
    id: 'mango',
    ptName: 'Manga & Café',
    enName: 'Mango & Espresso',
    ptMood: 'Quente e solar',
    enMood: 'Warm & sunny',
    light: {
      bg: '#FFFDF8',
      surface: '#F5EFE6',
      cardBg: '#FFFFFF',
      textPrimary: '#1F1A17',
      textSecondary: '#5C524A',
      textMuted: '#6E645C',
      textGhost: '#B5AAA0',
      iconPlaceholder: '#EBE3D8',
      border: 'rgba(31, 26, 23, 0.07)',
      cellBorder: 'rgba(31, 26, 23, 0.06)',
      weekendBg: '#F8F2E9',
      primary: '#1F1A17',
      brand: '#F59E0B',
      brandText: '#92400E',
      brandOn: '#1C1612',
      brandSoft: 'rgba(245, 158, 11, 0.14)',
    },
    dark: {
      bg: '#171412',
      surface: '#26211D',
      cardBg: '#211C19',
      textPrimary: '#FAF6F0',
      textSecondary: '#D1C7BD',
      textMuted: '#AFA69D',
      textGhost: '#5E534A',
      iconPlaceholder: '#2A2420',
      border: 'rgba(250, 246, 240, 0.07)',
      cellBorder: 'rgba(250, 246, 240, 0.06)',
      weekendBg: '#1F1A17',
      primary: '#FAF6F0',
      brand: '#FBBF24',
      brandText: '#FBBF24',
      brandOn: '#1C1612',
      brandSoft: 'rgba(251, 191, 36, 0.16)',
    },
    status: {
      balanceCritical: '#FECDD3',
      balanceNegative: '#FED7AA',
      balanceWarning: '#FEF08A',
      balanceGood: '#FEF3C7',
      balanceHealthy: '#FDE68A',
      balanceText: '#1F1A17',
      green: '#A25904',
      greenDark: '#FBBF24',
      lightGreen: '#BB460A',
      lightGreenDark: '#FB923C',
      yellow: '#FEF08A',
      red: '#D70C2F',
      redDark: '#FB7185',
      pink: '#CF1571',
      pinkDark: '#F472B6',
      amber: '#F59E0B', // Vibrant fill/bar accent only; use brandText for amber text
      purple: '#7A45F5',
      purpleDark: '#A78BFA',
    },
  },
  berry: {
    id: 'berry',
    ptName: 'Framboesa & Ameixa',
    enName: 'Berry & Plum',
    ptMood: 'Vibrante e doce',
    enMood: 'Lively & rich',
    light: {
      bg: '#FDFBFE',
      surface: '#F4EEF6',
      cardBg: '#FFFFFF',
      textPrimary: '#211826',
      textSecondary: '#5B4E63',
      textMuted: '#675C6E',
      textGhost: '#B8ACC2',
      iconPlaceholder: '#EAE2EE',
      border: 'rgba(33, 24, 38, 0.10)',
      cellBorder: 'rgba(33, 24, 38, 0.08)',
      weekendBg: '#F7F1F9',
      primary: '#211826',
      brand: '#E11D48',
      brandText: '#BE123C',
      brandOn: '#FFFFFF',
      brandSoft: 'rgba(225, 29, 72, 0.12)',
    },
    dark: {
      bg: '#16121A',
      surface: '#261E2E',
      cardBg: '#1E1724',
      textPrimary: '#F8F4FA',
      textSecondary: '#D1C4D9',
      textMuted: '#A699AF',
      textGhost: '#5D4F68',
      iconPlaceholder: '#261E2E',
      border: 'rgba(248, 244, 250, 0.13)',
      cellBorder: 'rgba(248, 244, 250, 0.08)',
      weekendBg: '#221B29',
      primary: '#F8F4FA',
      brand: '#FB7185',
      brandText: '#FDA4AF',
      brandOn: '#1E0F14',
      brandSoft: 'rgba(251, 113, 133, 0.16)',
    },
    status: {
      balanceCritical: '#F8D6DC',
      balanceNegative: '#FBE4D8',
      balanceWarning: '#FAF0CE',
      balanceGood: '#EAF2E2',
      balanceHealthy: '#DFEFE6',
      balanceText: '#211826',
      green: '#41765B',
      greenDark: '#75B594',
      lightGreen: '#5B734A',
      lightGreenDark: '#9FB988',
      yellow: '#FAF0CE',
      red: '#CC2A47',
      redDark: '#F2798F',
      pink: '#A85620',
      pinkDark: '#F09D64',
      amber: '#F59E0B',
      purple: '#9333EA',
      purpleDark: '#C084FC',
    },
  },
  terracotta: {
    id: 'terracotta',
    ptName: 'Terracota & Areia',
    enName: 'Terracotta & Sand',
    ptMood: 'Terroso e acolhedor',
    enMood: 'Earthy & cozy',
    light: {
      bg: '#FCF9F4',
      surface: '#F2EAE0',
      cardBg: '#FFFFFF',
      textPrimary: '#241D1A',
      textSecondary: '#61534B',
      textMuted: '#685D57',
      textGhost: '#BCB0A8',
      iconPlaceholder: '#E9DFD4',
      border: 'rgba(36, 29, 26, 0.10)',
      cellBorder: 'rgba(36, 29, 26, 0.08)',
      weekendBg: '#F5EFE6',
      primary: '#241D1A',
      brand: '#BC553B',
      brandText: '#9B3D26',
      brandOn: '#FFFFFF',
      brandSoft: 'rgba(200, 90, 63, 0.13)',
    },
    dark: {
      bg: '#1A1614',
      surface: '#2C2521',
      cardBg: '#221C19',
      textPrimary: '#FAF5EF',
      textSecondary: '#D4C7BC',
      textMuted: '#ADA198',
      textGhost: '#62554C',
      iconPlaceholder: '#2C2521',
      border: 'rgba(250, 245, 239, 0.13)',
      cellBorder: 'rgba(250, 245, 239, 0.08)',
      weekendBg: '#26201C',
      primary: '#FAF5EF',
      brand: '#E07A5F',
      brandText: '#EC9A83',
      brandOn: '#1F130F',
      brandSoft: 'rgba(224, 122, 95, 0.17)',
    },
    status: {
      balanceCritical: '#F7D7D5',
      balanceNegative: '#FAE2D4',
      balanceWarning: '#F9EECA',
      balanceGood: '#ECEFD9',
      balanceHealthy: '#DFEDE2',
      balanceText: '#241D1A',
      green: '#487259',
      greenDark: '#7CB090',
      lightGreen: '#626E41',
      lightGreenDark: '#AAB87E',
      yellow: '#F9EECA',
      red: '#BE3939',
      redDark: '#E67A7A',
      pink: '#995A26',
      pinkDark: '#E69B5C',
      amber: '#D9822B',
      purple: '#7F55B2',
      purpleDark: '#B08EDB',
    },
  },
  cobalt: {
    id: 'cobalt',
    ptName: 'Cobalto & Limão',
    enName: 'Cobalt & Citrus',
    ptMood: 'Pop e direto',
    enMood: 'Crisp & playful',
    light: {
      bg: '#FAFBFF',
      surface: '#EEF2FA',
      cardBg: '#FFFFFF',
      textPrimary: '#151926',
      textSecondary: '#4B556B',
      textMuted: '#5B6274',
      textGhost: '#AAB2C4',
      iconPlaceholder: '#E3E8F4',
      border: 'rgba(21, 25, 38, 0.10)',
      cellBorder: 'rgba(21, 25, 38, 0.08)',
      weekendBg: '#F3F6FC',
      primary: '#151926',
      brand: '#2563EB',
      brandText: '#1D4ED8',
      brandOn: '#FFFFFF',
      brandSoft: 'rgba(37, 99, 235, 0.12)',
    },
    dark: {
      bg: '#13151B',
      surface: '#222633',
      cardBg: '#1A1D26',
      textPrimary: '#F5F7FC',
      textSecondary: '#C5CCE0',
      textMuted: '#9DA5B8',
      textGhost: '#4F576E',
      iconPlaceholder: '#222633',
      border: 'rgba(245, 247, 252, 0.13)',
      cellBorder: 'rgba(245, 247, 252, 0.08)',
      weekendBg: '#1E212C',
      primary: '#F5F7FC',
      brand: '#60A5FA',
      brandText: '#93C5FD',
      brandOn: '#0F172A',
      brandSoft: 'rgba(96, 165, 250, 0.16)',
    },
    status: {
      balanceCritical: '#F8D8DE',
      balanceNegative: '#FBE5D4',
      balanceWarning: '#FAF0CC',
      balanceGood: '#E8F2E2',
      balanceHealthy: '#DCEFE7',
      balanceText: '#151926',
      green: '#37795B',
      greenDark: '#6AB593',
      lightGreen: '#53764C',
      lightGreenDark: '#92BD89',
      yellow: '#FAF0CC',
      red: '#CD2D48',
      redDark: '#F07184',
      pink: '#A55A1B',
      pinkDark: '#F09D54',
      amber: '#EAB308',
      purple: '#7C3AED',
      purpleDark: '#A78BFA',
    },
  },
  matcha: {
    id: 'matcha',
    ptName: 'Matcha & Aveia',
    enName: 'Matcha & Oat',
    ptMood: 'Suave e orgânico',
    enMood: 'Soft & organic',
    light: {
      bg: '#FAFBF7',
      surface: '#EFF2E9',
      cardBg: '#FFFFFF',
      textPrimary: '#1B211A',
      textSecondary: '#515B4F',
      textMuted: '#5E655C',
      textGhost: '#AEB7AB',
      iconPlaceholder: '#E4E9DD',
      border: 'rgba(27, 33, 26, 0.10)',
      cellBorder: 'rgba(27, 33, 26, 0.08)',
      weekendBg: '#F3F6EE',
      primary: '#1B211A',
      brand: '#547F57',
      brandText: '#3F6542',
      brandOn: '#FFFFFF',
      brandSoft: 'rgba(86, 130, 89, 0.13)',
    },
    dark: {
      bg: '#151815',
      surface: '#232922',
      cardBg: '#1C201C',
      textPrimary: '#F4F7F2',
      textSecondary: '#C6D0C4',
      textMuted: '#A4ADA2',
      textGhost: '#525C50',
      iconPlaceholder: '#232922',
      border: 'rgba(244, 247, 242, 0.13)',
      cellBorder: 'rgba(244, 247, 242, 0.08)',
      weekendBg: '#1F241E',
      primary: '#F4F7F2',
      brand: '#8FB98D',
      brandText: '#A8CCA6',
      brandOn: '#131A13',
      brandSoft: 'rgba(143, 185, 141, 0.17)',
    },
    status: {
      balanceCritical: '#F7D7DB',
      balanceNegative: '#FAE4D4',
      balanceWarning: '#FAF0CC',
      balanceGood: '#E9F1DE',
      balanceHealthy: '#DCECE0',
      balanceText: '#1B211A',
      green: '#457753',
      greenDark: '#75AD85',
      lightGreen: '#5F7342',
      lightGreenDark: '#A3BC7E',
      yellow: '#FAF0CC',
      red: '#C33B4B',
      redDark: '#E67A87',
      pink: '#9E5D25',
      pinkDark: '#E89D5A',
      amber: '#D99B26',
      purple: '#7F57BF',
      purpleDark: '#A98BE0',
    },
  },
};

export const COLOR_SCHEME_LIST: ColorSchemeDefinition[] = [
  COLOR_SCHEMES.mango,
  COLOR_SCHEMES.berry,
  COLOR_SCHEMES.terracotta,
  COLOR_SCHEMES.cobalt,
  COLOR_SCHEMES.matcha,
];

// Default backwards-compatible export
export const colors = COLOR_SCHEMES.mango;

export type AppColors = SurfaceTokens & StatusTokens;

const MERGED_COLORS_CACHE: Record<ColorSchemeId, Record<Theme, AppColors>> = {
  mango: {
    light: { ...COLOR_SCHEMES.mango.light, ...COLOR_SCHEMES.mango.status },
    dark: { ...COLOR_SCHEMES.mango.dark, ...COLOR_SCHEMES.mango.status },
  },
  berry: {
    light: { ...COLOR_SCHEMES.berry.light, ...COLOR_SCHEMES.berry.status },
    dark: { ...COLOR_SCHEMES.berry.dark, ...COLOR_SCHEMES.berry.status },
  },
  terracotta: {
    light: { ...COLOR_SCHEMES.terracotta.light, ...COLOR_SCHEMES.terracotta.status },
    dark: { ...COLOR_SCHEMES.terracotta.dark, ...COLOR_SCHEMES.terracotta.status },
  },
  cobalt: {
    light: { ...COLOR_SCHEMES.cobalt.light, ...COLOR_SCHEMES.cobalt.status },
    dark: { ...COLOR_SCHEMES.cobalt.dark, ...COLOR_SCHEMES.cobalt.status },
  },
  matcha: {
    light: { ...COLOR_SCHEMES.matcha.light, ...COLOR_SCHEMES.matcha.status },
    dark: { ...COLOR_SCHEMES.matcha.dark, ...COLOR_SCHEMES.matcha.status },
  },
};

export const useAppTheme = () => {
  const { theme, colorScheme, setColorScheme, toggleTheme } = useTheme();
  const scheme = COLOR_SCHEMES[colorScheme] ?? COLOR_SCHEMES.mango;
  const mergedColors = MERGED_COLORS_CACHE[scheme.id][theme];

  return useMemo(
    () => ({
      colors: mergedColors,
      isDark: theme === 'dark',
      theme,
      colorScheme: scheme.id,
      setColorScheme,
      toggleTheme,
    }),
    [mergedColors, theme, scheme.id, setColorScheme, toggleTheme]
  );
};
