import type { AppColors } from '../styles/theme';
import { compositeHex, getContrastOnHex, hexToRgba } from './color';

export interface AgentCardToneState {
  isUndone: boolean;
  hasPendingConfirmations: boolean;
  hasError: boolean;
}

export interface AgentCardTone {
  accentOk: string;
  accentWarn: string;
  confirmText: string;
  dotColor: string;
  confirmBg: string;
  cardSurface: string;
  confirmSurface: string;
  cancelSurface: string;
  secondaryBtnSurface: string;
  headerPressedBg: string;
}

export type AgentCardColors = Pick<
  AppColors,
  'cardBg' | 'surface' | 'textPrimary' | 'textMuted' | 'green' | 'greenDark' | 'red' | 'redDark'
>;

/**
 * Pure color and surface resolver for AgentActionsCard.
 * Ensures borderless tonal layering across all light/dark palettes and
 * WCAG AA (>= 4.5:1) ink contrast on destructive confirmation buttons.
 */
export function resolveAgentCardTone(
  colors: AgentCardColors,
  isDark: boolean,
  state: AgentCardToneState,
): AgentCardTone {
  const accentOk = isDark ? colors.greenDark : colors.green;
  const accentWarn = isDark ? colors.redDark : colors.red;
  const confirmBg = accentWarn;
  const confirmText = getContrastOnHex(confirmBg);

  // Light palettes set cardBg === bg (#FFFFFF), so use surface for a visible borderless card.
  const cardSurface = isDark ? colors.cardBg : colors.surface;
  const confirmSurface = compositeHex(accentWarn, cardSurface, isDark ? 0.14 : 0.08);
  const cancelSurface = isDark
    ? compositeHex(colors.textPrimary, confirmSurface, 0.1)
    : colors.cardBg;
  const secondaryBtnSurface = isDark ? colors.surface : colors.cardBg;
  const headerPressedBg = hexToRgba(colors.textPrimary, isDark ? 0.06 : 0.04);

  const dotColor = state.isUndone
    ? colors.textMuted
    : state.hasPendingConfirmations || state.hasError
      ? accentWarn
      : accentOk;

  return {
    accentOk,
    accentWarn,
    confirmText,
    dotColor,
    confirmBg,
    cardSurface,
    confirmSurface,
    cancelSurface,
    secondaryBtnSurface,
    headerPressedBg,
  };
}
