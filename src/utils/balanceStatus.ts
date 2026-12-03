import type { ColorSchemeId } from '../context/ThemeContext';

export type BalanceTier = 'critical' | 'negative' | 'warning' | 'good' | 'healthy';

export const BALANCE_THRESHOLDS = {
  criticalBelow: -500,
  negativeBelow: 0,
  warningBelow: 1000,
  goodBelow: 2000,
} as const;

export interface BalanceSemaphore {
  tier: BalanceTier;
  bg: string;
  text: string;
  accent: string;
}

type SemaphoreTable = Record<BalanceTier, { bg: string; text: string; accent: string }>;

const LIGHT_SEMAPHORES: Record<ColorSchemeId, SemaphoreTable> = {
  mango: {
    critical: { bg: '#F8D7DA', text: '#8B2635', accent: '#D6455D' },
    negative: { bg: '#FBE4D2', text: '#9A431B', accent: '#D96B27' },
    warning:  { bg: '#FAF0CA', text: '#825F14', accent: '#D99B26' },
    good:     { bg: '#EAF2DF', text: '#425E28', accent: '#7D9E58' },
    healthy:  { bg: '#DFF0E3', text: '#2B5B3E', accent: '#4E8C65' },
  },
  berry: {
    critical: { bg: '#F8D6DC', text: '#8E243B', accent: '#D94862' },
    negative: { bg: '#FBE4D8', text: '#994624', accent: '#D97736' },
    warning:  { bg: '#FAF0CE', text: '#825E18', accent: '#D49B2A' },
    good:     { bg: '#EAF2E2', text: '#415D31', accent: '#7B9B63' },
    healthy:  { bg: '#DFEFE6', text: '#2B5B42', accent: '#4D8B6B' },
  },
  terracotta: {
    critical: { bg: '#F7D7D5', text: '#882C2C', accent: '#C94A4A' },
    negative: { bg: '#FAE2D4', text: '#944A21', accent: '#CC7832' },
    warning:  { bg: '#F9EECA', text: '#7F5D18', accent: '#CC9629' },
    good:     { bg: '#ECEFD9', text: '#485928', accent: '#879859' },
    healthy:  { bg: '#DFEDE2', text: '#2E583E', accent: '#528265' },
  },
  cobalt: {
    critical: { bg: '#F8D8DE', text: '#8B2639', accent: '#D6455D' },
    negative: { bg: '#FBE5D4', text: '#96471E', accent: '#D97724' },
    warning:  { bg: '#FAF0CC', text: '#7E5E14', accent: '#D49B24' },
    good:     { bg: '#E8F2E2', text: '#3A5E34', accent: '#6B9962' },
    healthy:  { bg: '#DCEFE7', text: '#255941', accent: '#3F8A68' },
  },
  matcha: {
    critical: { bg: '#F7D7DB', text: '#872B36', accent: '#C94B5A' },
    negative: { bg: '#FAE4D4', text: '#934A22', accent: '#CE7930' },
    warning:  { bg: '#FAF0CC', text: '#7E5F19', accent: '#D19929' },
    good:     { bg: '#E9F1DE', text: '#41592A', accent: '#7E9958' },
    healthy:  { bg: '#DCECE0', text: '#2B5638', accent: '#4B825B' },
  },
};

const DARK_SEMAPHORES: Record<ColorSchemeId, SemaphoreTable> = {
  mango: {
    critical: { bg: '#331D20', text: '#F2A9B2', accent: '#E06C7D' },
    negative: { bg: '#332419', text: '#F2BE94', accent: '#E38D4D' },
    warning:  { bg: '#332B19', text: '#F2D994', accent: '#E0B248' },
    good:     { bg: '#273020', text: '#C1D9A3', accent: '#8EAD6B' },
    healthy:  { bg: '#1D3025', text: '#A3D9B5', accent: '#68A67D' },
  },
  berry: {
    critical: { bg: '#341C23', text: '#F4AAB8', accent: '#E36F85' },
    negative: { bg: '#34231C', text: '#F2BEA0', accent: '#E08F5C' },
    warning:  { bg: '#332A1C', text: '#F0D79A', accent: '#DBAE52' },
    good:     { bg: '#253022', text: '#BFD9AE', accent: '#8BAE76' },
    healthy:  { bg: '#1C3027', text: '#A4D9BE', accent: '#6AA889' },
  },
  terracotta: {
    critical: { bg: '#341E1D', text: '#EFA9A9', accent: '#D97373' },
    negative: { bg: '#34241B', text: '#EEBD96', accent: '#DB8D4F' },
    warning:  { bg: '#332B1A', text: '#EDD696', accent: '#D6AA4D' },
    good:     { bg: '#29301F', text: '#C5D6A0', accent: '#96AA6B' },
    healthy:  { bg: '#1F2F25', text: '#A7D6B8', accent: '#6CA180' },
  },
  cobalt: {
    critical: { bg: '#331D22', text: '#F2AAB8', accent: '#E06C82' },
    negative: { bg: '#33241A', text: '#F0BE96', accent: '#DE8F4E' },
    warning:  { bg: '#332B1A', text: '#F0D896', accent: '#DBAE48' },
    good:     { bg: '#223023', text: '#B8D9B2', accent: '#80AD78' },
    healthy:  { bg: '#193028', text: '#9FD9C1', accent: '#5EA688' },
  },
  matcha: {
    critical: { bg: '#321E21', text: '#EEABB3', accent: '#D9717E' },
    negative: { bg: '#33251B', text: '#EFBF99', accent: '#DC9053' },
    warning:  { bg: '#322B1B', text: '#EED898', accent: '#D8AC4E' },
    good:     { bg: '#263020', text: '#C2D9A6', accent: '#90AE6C' },
    healthy:  { bg: '#1C2E22', text: '#A4D6B2', accent: '#69A179' },
  },
};

/**
 * 5-tier Prumo soft organic balance health scale across all 5 color schemes.
 */
export function getBalanceTier(balance: number): BalanceTier {
  if (!Number.isFinite(balance)) return 'critical';
  if (balance < BALANCE_THRESHOLDS.criticalBelow) return 'critical';
  if (balance < BALANCE_THRESHOLDS.negativeBelow) return 'negative';
  if (balance < BALANCE_THRESHOLDS.warningBelow) return 'warning';
  if (balance < BALANCE_THRESHOLDS.goodBelow) return 'good';
  return 'healthy';
}

export function getBalanceSemaphore(
  balance: number,
  isDark = false,
  scheme: ColorSchemeId = 'mango',
): BalanceSemaphore {
  const tier = getBalanceTier(balance);
  const table = isDark
    ? DARK_SEMAPHORES[scheme] ?? DARK_SEMAPHORES.mango
    : LIGHT_SEMAPHORES[scheme] ?? LIGHT_SEMAPHORES.mango;
  return { tier, ...table[tier] };
}

export interface BalancePalette {
  balanceCritical?: string;
  balanceNegative?: string;
  balanceWarning?: string;
  balanceGood?: string;
  balanceHealthy?: string;
  red: string;
  yellow: string;
  green: string;
}

export function getBalanceColor(
  balance: number,
  palette: BalancePalette,
  isDark = false,
  scheme: ColorSchemeId = 'mango',
): string {
  if (isDark) {
    return getBalanceSemaphore(balance, true, scheme).bg;
  }
  const tier = getBalanceTier(balance);
  switch (tier) {
    case 'critical':
      return palette.balanceCritical ?? palette.red;
    case 'negative':
      return palette.balanceNegative ?? palette.red;
    case 'warning':
      return palette.balanceWarning ?? palette.yellow;
    case 'good':
      return palette.balanceGood ?? palette.green;
    case 'healthy':
      return palette.balanceHealthy ?? palette.green;
  }
}
