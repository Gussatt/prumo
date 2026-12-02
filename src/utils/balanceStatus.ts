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
}

const LIGHT_SEMAPHORE: Record<BalanceTier, { bg: string; text: string }> = {
  critical: { bg: '#F26D70', text: '#5C1212' },
  negative: { bg: '#F8BEBF', text: '#8A1B1B' },
  warning: { bg: '#FCE9B5', text: '#66561D' },
  good: { bg: '#95FDB8', text: '#315C31' },
  healthy: { bg: '#96D87D', text: '#213D21' },
};

const DARK_SEMAPHORE: Record<BalanceTier, { bg: string; text: string }> = {
  critical: { bg: '#8B1E20', text: '#EDEDEE' },
  negative: { bg: '#A34C4E', text: '#EDEDEE' },
  warning: { bg: '#A07A00', text: '#EDEDEE' },
  good: { bg: '#1E9B68', text: '#EDEDEE' },
  healthy: { bg: '#3A7A2F', text: '#EDEDEE' },
};

/**
 * 5-tier Prumo balance health scale:
 * - critical: bal < -500       (Light #F26D70 / Dark #8B1E20)
 * - negative: -500 <= bal < 0  (Light #F8BEBF / Dark #A34C4E)
 * - warning:  0 <= bal < 1000  (Light #FCE9B5 / Dark #A07A00)
 * - good:     1000 <= bal < 2000 (Light #95FDB8 / Dark #1E9B68)
 * - healthy:  bal >= 2000      (Light #96D87D / Dark #3A7A2F)
 */
export function getBalanceTier(balance: number): BalanceTier {
  if (balance < BALANCE_THRESHOLDS.criticalBelow) return 'critical';
  if (balance < BALANCE_THRESHOLDS.negativeBelow) return 'negative';
  if (balance < BALANCE_THRESHOLDS.warningBelow) return 'warning';
  if (balance < BALANCE_THRESHOLDS.goodBelow) return 'good';
  return 'healthy';
}

export function getBalanceSemaphore(balance: number, isDark = false): BalanceSemaphore {
  const tier = getBalanceTier(balance);
  const pair = isDark ? DARK_SEMAPHORE[tier] : LIGHT_SEMAPHORE[tier];
  return { tier, ...pair };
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

export function getBalanceColor(balance: number, palette: BalancePalette, isDark = false): string {
  if (isDark) {
    return getBalanceSemaphore(balance, true).bg;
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
