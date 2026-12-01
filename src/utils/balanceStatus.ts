export type BalanceTier = 'critical' | 'negative' | 'warning' | 'good' | 'healthy';

export const BALANCE_THRESHOLDS = {
  criticalBelow: -500,
  negativeBelow: 0,
  warningBelow: 1000,
  goodBelow: 2000,
} as const;

/**
 * Official 5-tier App do Breno balance health scale:
 * - critical: bal < -500       (#F26D70 coral red)
 * - negative: -500 <= bal < 0  (#F8BEBF soft rose)
 * - warning:  0 <= bal < 1000  (#FCE9B5 warm yellow)
 * - good:     1000 <= bal < 2000 (#95FDB8 mint green)
 * - healthy:  bal >= 2000      (#96D87D soft green)
 */
export function getBalanceTier(balance: number): BalanceTier {
  if (balance < BALANCE_THRESHOLDS.criticalBelow) return 'critical';
  if (balance < BALANCE_THRESHOLDS.negativeBelow) return 'negative';
  if (balance < BALANCE_THRESHOLDS.warningBelow) return 'warning';
  if (balance < BALANCE_THRESHOLDS.goodBelow) return 'good';
  return 'healthy';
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

export function getBalanceColor(balance: number, palette: BalancePalette): string {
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
