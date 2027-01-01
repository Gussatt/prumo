import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useAppTheme } from '../../styles/theme';
import { getContrastOnHex } from '../../utils/color';
import { PrumoAiAvatar } from './PrumoAiAvatar';

export type VividFeatureIconName =
  | 'cloud'
  | 'sync'
  | 'sign_out'
  | 'trash'
  | 'onboarding'
  | 'daily_prediction'
  | 'credit_cards'
  | 'ai_chat'
  | 'telegram'
  | 'mcp'
  | 'annual_report'
  | 'recurring'
  | 'theme_dark'
  | 'theme_light'
  | 'palette'
  | 'language'
  | 'whats_new'
  | 'export_json'
  | 'import_json'
  | 'import_statement'
  | 'export_csv'
  | 'monthly_digest'
  | 'duplicates'
  | 'safe_spend'
  | 'breakdown'
  | 'bill_check'
  | 'quick_log'
  | 'pluggy';

export interface VividPaletteEntry {
  light: string;
  dark: string;
}

/**
 * Refined, Apple-Wallet / Copilot-Money calibrated squircle fills.
 * Every entry is verified by vividIcons.test.ts to achieve >= 4.5:1 WCAG AA
 * contrast with `getContrastOnHex(bg)` in both light and dark modes.
 */
export const VIVID_FEATURE_PALETTE: Record<VividFeatureIconName, VividPaletteEntry> = {
  cloud: { light: '#0369A1', dark: '#38BDF8' },
  sync: { light: '#0F766E', dark: '#2DD4BF' },
  sign_out: { light: '#475569', dark: '#94A3B8' },
  trash: { light: '#BE123C', dark: '#FB7185' },
  onboarding: { light: '#B45309', dark: '#FBBF24' },
  daily_prediction: { light: '#BE185D', dark: '#F472B6' },
  credit_cards: { light: '#6D28D9', dark: '#A78BFA' },
  ai_chat: { light: '#B45309', dark: '#F59E0B' },
  telegram: { light: '#0369A1', dark: '#38BDF8' },
  mcp: { light: '#4338CA', dark: '#818CF8' },
  annual_report: { light: '#15803D', dark: '#4ADE80' },
  recurring: { light: '#C2410C', dark: '#FB923C' },
  theme_dark: { light: '#312E81', dark: '#A5B4FC' },
  theme_light: { light: '#B45309', dark: '#FCD34D' },
  palette: { light: '#A21CAF', dark: '#E879F9' },
  language: { light: '#1D4ED8', dark: '#60A5FA' },
  whats_new: { light: '#0E7490', dark: '#22D3EE' },
  export_json: { light: '#047857', dark: '#34D399' },
  import_json: { light: '#0F766E', dark: '#5EEAD4' },
  import_statement: { light: '#1D4ED8', dark: '#60A5FA' },
  export_csv: { light: '#15803D', dark: '#4ADE80' },
  monthly_digest: { light: '#7E22CE', dark: '#C084FC' },
  duplicates: { light: '#B45309', dark: '#FBBF24' },
  safe_spend: { light: '#047857', dark: '#34D399' },
  breakdown: { light: '#6D28D9', dark: '#A78BFA' },
  bill_check: { light: '#0369A1', dark: '#38BDF8' },
  quick_log: { light: '#BE185D', dark: '#F472B6' },
  pluggy: { light: '#0F766E', dark: '#2DD4BF' },
};

/**
 * Refined 2-layer vector glyphs (`fg` solid primary + `fg` translucent depth),
 * replacing harsh flat boxes and muddy black-opacity overlays.
 */
function renderFeatureSymbol(name: VividFeatureIconName, fg: string) {
  switch (name) {
    case 'cloud':
      return (
        <>
          <Path
            d="M11.6 15.2 H18.2 C20 15.2 21.4 13.8 21.4 12 C21.4 10.3 20.1 9 18.5 8.8 C18.1 6.7 16.3 5.2 14.1 5.2 C11.8 5.2 9.9 6.8 9.6 9.1 C8.1 9.5 7 10.8 7 12.4 C7 14 8.3 15.2 9.9 15.2 Z"
            fill={fg}
            fillOpacity={0.38}
          />
          <Path
            d="M6.6 18.6 H15.6 C17.6 18.6 19.2 17 19.2 15 C19.2 13.2 17.9 11.7 16.1 11.5 C15.6 9 13.4 7.2 10.8 7.2 C8.3 7.2 6.2 8.9 5.7 11.2 C4 11.6 2.8 13.1 2.8 14.9 C2.8 17 4.5 18.6 6.6 18.6 Z"
            fill={fg}
          />
        </>
      );
    case 'sync':
      return (
        <>
          <Circle cx={12} cy={12} r={2.3} fill={fg} fillOpacity={0.38} />
          <Path
            d="M6 11.2 A6.3 6.3 0 0 1 17 7.6"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
            fill="none"
          />
          <Path d="M17.3 4.3 L17.9 8.5 L13.7 8.4 Z" fill={fg} />
          <Path
            d="M18 12.8 A6.3 6.3 0 0 1 7 16.4"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
            fill="none"
          />
          <Path d="M6.7 19.7 L6.1 15.5 L10.3 15.6 Z" fill={fg} />
        </>
      );
    case 'sign_out':
      return (
        <>
          <Rect x={4.2} y={4.8} width={8} height={14.4} rx={2.4} fill={fg} fillOpacity={0.36} />
          <Path
            d="M10.2 12 H19.4 M16.1 8.4 L19.8 12 L16.1 15.6"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'trash':
      return (
        <>
          <Path
            d="M6.4 8.2 H17.6 L16.7 18.2 C16.6 19.3 15.7 20 14.6 20 H9.4 C8.3 20 7.4 19.3 7.3 18.2 Z"
            fill={fg}
            fillOpacity={0.38}
          />
          <Path
            d="M10 11.4 V16.8 M14 11.4 V16.8"
            stroke={fg}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <Rect x={4.4} y={5.3} width={15.2} height={2.3} rx={1.15} fill={fg} />
          <Rect x={9.1} y={3.2} width={5.8} height={2.1} rx={1.05} fill={fg} />
        </>
      );
    case 'onboarding':
      return (
        <>
          <Circle cx={12} cy={12} r={8.6} fill={fg} fillOpacity={0.3} />
          <Circle cx={12} cy={12} r={8.2} stroke={fg} strokeWidth={1.6} strokeOpacity={0.85} fill="none" />
          <Path d="M16.5 7.5 L13.8 13.8 L7.5 16.5 L10.2 10.2 Z" fill={fg} />
          <Circle cx={12} cy={12} r={1.4} fill={fg} fillOpacity={0.3} />
        </>
      );
    case 'daily_prediction':
      return (
        <>
          <Path
            d="M12.4 4.2 A7.8 7.8 0 0 1 12.4 19.8"
            stroke={fg}
            strokeWidth={2.2}
            strokeLinecap="round"
            fill="none"
          />
          <Circle cx={8.2} cy={5.9} r={1.25} fill={fg} />
          <Circle cx={5.6} cy={8.7} r={1.25} fill={fg} />
          <Circle cx={4.8} cy={12} r={1.25} fill={fg} />
          <Circle cx={5.6} cy={15.3} r={1.25} fill={fg} />
          <Circle cx={8.2} cy={18.1} r={1.25} fill={fg} />
          <Path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M9.6 8 H12.8 C15.4 8 16.8 9.6 16.8 12 C16.8 14.4 15.4 16 12.8 16 H9.6 Z M11.6 9.8 V14.2 H12.6 C13.9 14.2 14.7 13.3 14.7 12 C14.7 10.7 13.9 9.8 12.6 9.8 Z"
            fill={fg}
          />
        </>
      );
    case 'credit_cards':
      return (
        <>
          {/* Back angled sleeve */}
          <Rect x={5.4} y={4.2} width={15} height={10.2} rx={2.4} fill={fg} fillOpacity={0.36} />
          {/* Front solid card */}
          <Rect x={3} y={7.6} width={16.8} height={11.8} rx={2.6} fill={fg} />
          {/* Clean contactless arcs + chip via subtle negative-feel cutout */}
          <Rect x={5.5} y={13.4} width={4} height={3} rx={0.8} fill="#FFFFFF" fillOpacity={0.35} />
          <Path
            d="M14.4 11.4 A2.6 2.6 0 0 1 14.4 15.4 M16.4 10.2 A4.2 4.2 0 0 1 16.4 16.6"
            stroke="#000000"
            strokeOpacity={0.22}
            strokeWidth={1.3}
            strokeLinecap="round"
            fill="none"
          />
        </>
      );
    case 'telegram':
      return (
        <>
          {/* Folded under-wing depth */}
          <Path
            d="M20.2 5.1 L10.2 15.5 L10.5 19 C10.6 19.5 11.2 19.7 11.6 19.3 L14.1 16.9 L17.6 19.4 C18.2 19.8 19 19.5 19.2 18.8 L21.4 6.2 C21.5 5.4 20.9 4.8 20.2 5.1 Z"
            fill={fg}
            fillOpacity={0.55}
          />
          {/* Bright lit main paper plane wing */}
          <Path
            d="M20.2 5.1 L3.6 11.6 C2.9 11.9 3 12.9 3.7 13.1 L8.2 14.5 L17.8 7.8 L10.2 15.5 L17.6 19.4 C18.2 19.8 19 19.5 19.2 18.8 L21.4 6.2 C21.5 5.4 20.9 4.8 20.2 5.1 Z"
            fill={fg}
          />
        </>
      );
    case 'mcp':
      return (
        <>
          <Path
            d="M6.4 12 H17.6 M12 6.4 L17.6 12 L12 17.6 M6.4 12 L12 6.4 M6.4 12 L12 17.6"
            stroke={fg}
            strokeWidth={1.7}
            strokeOpacity={0.55}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <Circle cx={12} cy={12} r={2.8} fill={fg} />
          <Circle cx={6.2} cy={12} r={2.2} fill={fg} fillOpacity={0.85} />
          <Circle cx={17.8} cy={12} r={2.2} fill={fg} fillOpacity={0.85} />
          <Circle cx={12} cy={6.2} r={2.1} fill={fg} fillOpacity={0.85} />
          <Circle cx={12} cy={17.8} r={2.1} fill={fg} fillOpacity={0.85} />
        </>
      );
    case 'annual_report':
      return (
        <>
          <Rect x={4} y={13.5} width={3.6} height={6.1} rx={1.3} fill={fg} fillOpacity={0.55} />
          <Rect x={10.2} y={9.8} width={3.6} height={9.8} rx={1.3} fill={fg} fillOpacity={0.82} />
          <Rect x={16.4} y={6.2} width={3.6} height={13.4} rx={1.3} fill={fg} />
          <Path
            d="M4.8 10.6 L11.5 6.8 L18.2 3.8 M15.2 3.6 L18.6 3.7 L17.2 6.9"
            stroke={fg}
            strokeWidth={1.9}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'recurring':
      return (
        <>
          <Rect x={3.8} y={6.2} width={16.4} height={13.6} rx={3.2} fill={fg} fillOpacity={0.34} />
          <Rect x={7.5} y={3.8} width={2.2} height={4.2} rx={1.1} fill={fg} />
          <Rect x={14.3} y={3.8} width={2.2} height={4.2} rx={1.1} fill={fg} />
          <Path
            d="M8 12.2 A4.2 4.2 0 0 1 15.6 10.4 M16 13.8 A4.2 4.2 0 0 1 8.4 15.6"
            stroke={fg}
            strokeWidth={2}
            strokeLinecap="round"
            fill="none"
          />
          <Circle cx={15.6} cy={10.4} r={1.2} fill={fg} />
        </>
      );
    case 'theme_dark':
      return (
        <>
          <Path
            d="M18.6 14.5 A6.9 6.9 0 1 1 9.5 5.4 A5.5 5.5 0 0 0 18.6 14.5 Z"
            fill={fg}
          />
          <Path
            d="M17 4.2 L17.6 5.9 L19.3 6.5 L17.6 7.1 L17 8.8 L16.4 7.1 L14.7 6.5 L16.4 5.9 Z"
            fill={fg}
            fillOpacity={0.92}
          />
          <Circle cx={19.6} cy={10.6} r={1.1} fill={fg} fillOpacity={0.7} />
        </>
      );
    case 'theme_light':
      return (
        <>
          <Circle cx={12} cy={12} r={6.2} fill={fg} fillOpacity={0.32} />
          <Circle cx={12} cy={12} r={4.2} fill={fg} />
          <Path
            d="M12 3.2 V5.1 M12 18.9 V20.8 M3.2 12 H5.1 M18.9 12 H20.8 M5.8 5.8 L7.1 7.1 M16.9 16.9 L18.2 18.2 M18.2 5.8 L16.9 7.1 M7.1 16.9 L5.8 18.2"
            stroke={fg}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </>
      );
    case 'palette':
      return (
        <>
          {/* Layered overlapping swatch cards fan */}
          <Rect x={4.5} y={6.5} width={8.5} height={12.5} rx={2.4} fill={fg} fillOpacity={0.38} transform="rotate(-14 8 15)" />
          <Rect x={7.8} y={5.5} width={8.5} height={12.5} rx={2.4} fill={fg} fillOpacity={0.68} />
          <Rect x={11.1} y={6.5} width={8.5} height={12.5} rx={2.4} fill={fg} transform="rotate(14 15 15)" />
          <Circle cx={15.2} cy={16} r={1.3} fill="#000000" fillOpacity={0.22} />
        </>
      );
    case 'language':
      return (
        <>
          <Circle cx={12} cy={12} r={8.2} fill={fg} fillOpacity={0.3} />
          <Circle cx={12} cy={12} r={8} stroke={fg} strokeWidth={1.8} fill="none" />
          <Path
            d="M4.2 12 H19.8 M12 4 C9.6 6.8 8.6 9.4 8.6 12 C8.6 14.6 9.6 17.2 12 20 C14.4 17.2 15.4 14.6 15.4 12 C15.4 9.4 14.4 6.8 12 4 Z"
            stroke={fg}
            strokeWidth={1.65}
            fill="none"
          />
        </>
      );
    case 'whats_new':
      return (
        <>
          <Path
            d="M11 3.4 C11.7 7.6 14.4 10.3 18.6 11 C14.4 11.7 11.7 14.4 11 18.6 C10.3 14.4 7.6 11.7 3.4 11 C7.6 10.3 10.3 7.6 11 3.4 Z"
            fill={fg}
          />
          <Path
            d="M18.2 13.8 C18.5 15.6 19.6 16.7 21.4 17 C19.6 17.3 18.5 18.4 18.2 20.2 C17.9 18.4 16.8 17.3 15 17 C16.8 16.7 17.9 15.6 18.2 13.8 Z"
            fill={fg}
            fillOpacity={0.68}
          />
        </>
      );
    case 'export_json':
      return (
        <>
          <Rect x={4.5} y={4.8} width={15} height={4.2} rx={2.1} fill={fg} />
          <Rect x={4.5} y={10.1} width={15} height={3.9} rx={1.95} fill={fg} fillOpacity={0.68} />
          <Rect x={4.5} y={15.2} width={15} height={4} rx={2} fill={fg} fillOpacity={0.44} />
        </>
      );
    case 'import_json':
      return (
        <>
          <Rect x={4.2} y={14.6} width={15.6} height={5} rx={2.2} fill={fg} fillOpacity={0.42} />
          <Path
            d="M12 4.2 V14.2 M8.2 10.5 L12 14.3 L15.8 10.5"
            stroke={fg}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'import_statement':
      return (
        <>
          <Path
            d="M6.2 4 H13.8 L18.2 8.4 V18.2 C18.2 19.2 17.4 20 16.4 20 H6.2 C5.2 20 4.4 19.2 4.4 18.2 V5.8 C4.4 4.8 5.2 4 6.2 4 Z"
            fill={fg}
            fillOpacity={0.34}
          />
          <Path d="M13.8 4 L18.2 8.4 H15.2 C14.4 8.4 13.8 7.8 13.8 7 Z" fill={fg} />
          <Path
            d="M11.3 16.2 V10.2 M8.6 12.6 L11.3 9.9 L14 12.6"
            stroke={fg}
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'export_csv':
      return (
        <>
          <Rect x={4} y={4.5} width={16} height={15} rx={2.8} fill={fg} fillOpacity={0.34} />
          <Rect x={4} y={4.5} width={16} height={4.6} rx={2.2} fill={fg} />
          <Rect x={6.5} y={11.1} width={4.5} height={2.5} rx={0.9} fill={fg} />
          <Rect x={13} y={11.1} width={4.5} height={2.5} rx={0.9} fill={fg} fillOpacity={0.78} />
          <Rect x={6.5} y={15} width={4.5} height={2.5} rx={0.9} fill={fg} fillOpacity={0.78} />
          <Rect x={13} y={15} width={4.5} height={2.5} rx={0.9} fill={fg} />
        </>
      );
    case 'monthly_digest':
      return (
        <>
          <Path
            d="M6.2 3.8 H14.2 L18.4 8 V18.6 C18.4 19.6 17.6 20.4 16.6 20.4 H6.2 C5.2 20.4 4.4 19.6 4.4 18.6 V5.6 C4.4 4.6 5.2 3.8 6.2 3.8 Z"
            fill={fg}
            fillOpacity={0.38}
          />
          <Path d="M14.2 3.8 L18.4 8 H15.4 C14.7 8 14.2 7.5 14.2 6.8 Z" fill={fg} />
          <Rect x={7.2} y={10.5} width={8.2} height={2.1} rx={1.05} fill={fg} />
          <Rect x={7.2} y={14.3} width={6} height={2.1} rx={1.05} fill={fg} />
        </>
      );
    case 'duplicates':
      return (
        <>
          <Rect x={4} y={4} width={11.2} height={11.2} rx={3} fill={fg} fillOpacity={0.42} />
          <Rect x={8.8} y={8.8} width={11.2} height={11.2} rx={3} fill={fg} />
        </>
      );
    case 'safe_spend':
      return (
        <>
          <Path
            d="M12 3.4 L19.2 6.6 V11.7 C19.2 15.9 16.1 19.4 12 20.8 C7.9 19.4 4.8 15.9 4.8 11.7 V6.6 Z"
            fill={fg}
            fillOpacity={0.38}
          />
          <Path
            d="M8.6 12.1 L10.9 14.4 L15.6 9.6"
            stroke={fg}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'breakdown':
      return (
        <>
          <Rect x={4.5} y={12} width={4} height={7.5} rx={1.5} fill={fg} fillOpacity={0.55} />
          <Rect x={10} y={5.5} width={4} height={14} rx={1.5} fill={fg} />
          <Rect x={15.5} y={9.2} width={4} height={10.3} rx={1.5} fill={fg} fillOpacity={0.78} />
        </>
      );
    case 'bill_check':
      return (
        <>
          <Rect x={4.2} y={4.8} width={15.6} height={14.8} rx={3.4} fill={fg} fillOpacity={0.36} />
          <Path
            d="M8.2 12.3 L10.8 14.9 L16 9.5"
            stroke={fg}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'pluggy':
      return (
        <>
          <Rect x={4.5} y={5.2} width={15} height={13.6} rx={3.6} fill={fg} fillOpacity={0.3} />
          <Path
            d="M8.5 12 H15.5 M13.2 9.2 L16.2 12 L13.2 14.8"
            stroke={fg}
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <Circle cx={8.2} cy={12} r={2.2} fill={fg} />
        </>
      );
    case 'quick_log':
    default:
      return (
        <>
          <Circle cx={12} cy={12} r={8} fill={fg} fillOpacity={0.22} />
          <Path
            d="M13.4 3.5 L5.8 13.4 H11.4 L10.6 20.5 L18.2 10.6 H12.6 Z"
            fill={fg}
          />
        </>
      );
  }
}

export interface VividFeatureIconProps {
  name: VividFeatureIconName;
  size?: number;
  style?: StyleProp<ViewStyle>;
  forceTheme?: 'light' | 'dark';
}

/**
 * Refined tactile squircle feature icon (Apple-Wallet / Copilot-Money craft)
 * with curved subtle highlight arc, crisp translucent rim, and 2-layer vector artwork.
 * `ai_chat` delegates directly to Prumo's signature spirit-level emblem.
 */
export const VividFeatureIcon: React.FC<VividFeatureIconProps> = ({
  name,
  size = 36,
  style,
  forceTheme,
}) => {
  const { isDark } = useAppTheme();

  if (name === 'ai_chat') {
    return <PrumoAiAvatar size={size} style={style} />;
  }

  const useDark = forceTheme ? forceTheme === 'dark' : isDark;
  const entry = VIVID_FEATURE_PALETTE[name];
  const bg = useDark ? entry.dark : entry.light;
  const fg = getContrastOnHex(bg);
  const radius = Math.round(size * 0.31);
  const glyphSize = Math.round(size * 0.62);

  return (
    <View
      style={[
        {
          width: size,
          height: size,
          borderRadius: radius,
          backgroundColor: bg,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
          flexShrink: 0,
          borderWidth: 1,
          borderColor: useDark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.28)',
          shadowColor: bg,
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: useDark ? 0.28 : 0.2,
          shadowRadius: 5,
          elevation: 2,
        },
        style,
      ]}
    >
      {/* Curved soft top highlight arc (replaces harsh flat mid-line bar) */}
      <Svg
        pointerEvents="none"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        style={{ position: 'absolute', top: 0, left: 0 }}
      >
        <Path
          d="M0 0 H24 V8 C16 4 8 4 0 10.5 Z"
          fill="#FFFFFF"
          fillOpacity={useDark ? 0.14 : 0.18}
        />
      </Svg>
      <Svg width={glyphSize} height={glyphSize} viewBox="0 0 24 24" fill="none">
        {renderFeatureSymbol(name, fg)}
      </Svg>
    </View>
  );
};
