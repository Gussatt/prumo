import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useAppTheme } from '../../styles/theme';
import { getContrastOnHex } from '../../utils/color';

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
  | 'quick_log';

export interface VividPaletteEntry {
  light: string;
  dark: string;
}

/**
 * Saturated tactile squircle fills calibrated so `getContrastOnHex(bg)` always
 * passes WCAG 2.1 AA (>= 4.5:1) in both light and dark modes.
 */
export const VIVID_FEATURE_PALETTE: Record<VividFeatureIconName, VividPaletteEntry> = {
  cloud: { light: '#0369A1', dark: '#38BDF8' },
  sync: { light: '#0F766E', dark: '#2DD4BF' },
  sign_out: { light: '#475569', dark: '#94A3B8' },
  trash: { light: '#BE123C', dark: '#FB7185' },
  onboarding: { light: '#D97706', dark: '#FBBF24' },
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
};

function renderFeatureSymbol(name: VividFeatureIconName, fg: string) {
  switch (name) {
    case 'cloud':
      return (
        <Path
          d="M8.5 18.2 H17.2 C19.3 18.2 21 16.6 21 14.5 C21 12.6 19.6 11 17.8 10.8 C17.3 8 14.9 6 12 6 C9.3 6 7 7.8 6.4 10.3 C4.5 10.8 3 12.4 3 14.4 C3 16.5 4.7 18.2 6.8 18.2 Z"
          fill={fg}
        />
      );
    case 'sync':
      return (
        <>
          <Path
            d="M6.2 11.4 A6.2 6.2 0 0 1 16.9 7.8"
            stroke={fg}
            strokeWidth={2.4}
            strokeLinecap="round"
            fill="none"
          />
          <Path d="M17.2 4.6 L17.6 8.4 L13.8 8.3 Z" fill={fg} />
          <Path
            d="M17.8 12.6 A6.2 6.2 0 0 1 7.1 16.2"
            stroke={fg}
            strokeWidth={2.4}
            strokeLinecap="round"
            fill="none"
          />
          <Path d="M6.8 19.4 L6.4 15.6 L10.2 15.7 Z" fill={fg} />
        </>
      );
    case 'sign_out':
      return (
        <>
          <Path
            d="M10.5 5.2 H6.5 C5.4 5.2 4.5 6.1 4.5 7.2 V16.8 C4.5 17.9 5.4 18.8 6.5 18.8 H10.5"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
            fill="none"
          />
          <Path
            d="M10 12 H19.2 M16.1 8.4 L19.8 12 L16.1 15.6"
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
            d="M6.5 8 H17.5 L16.7 18.2 C16.6 19.3 15.7 20 14.6 20 H9.4 C8.3 20 7.4 19.3 7.3 18.2 Z"
            fill={fg}
            fillOpacity={0.92}
          />
          <Rect x={4.5} y={5.4} width={15} height={2.1} rx={1} fill={fg} />
          <Rect x={9.2} y={3.4} width={5.6} height={2} rx={1} fill={fg} />
        </>
      );
    case 'onboarding':
      return (
        <>
          <Circle cx={12} cy={12} r={8.2} fill={fg} fillOpacity={0.22} stroke={fg} strokeWidth={1.9} />
          <Path d="M16.2 7.8 L13.8 13.8 L7.8 16.2 L10.2 10.2 Z" fill={fg} />
        </>
      );
    case 'daily_prediction':
      return (
        <>
          <Path
            d="M12.5 4.2 A7.8 7.8 0 0 1 12.5 19.8"
            stroke={fg}
            strokeWidth={2.2}
            strokeLinecap="round"
            fill="none"
          />
          <Circle cx={8.2} cy={5.8} r={1.25} fill={fg} />
          <Circle cx={5.6} cy={8.6} r={1.25} fill={fg} />
          <Circle cx={4.8} cy={12} r={1.25} fill={fg} />
          <Circle cx={5.6} cy={15.4} r={1.25} fill={fg} />
          <Circle cx={8.2} cy={18.2} r={1.25} fill={fg} />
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
          <Rect x={3.2} y={5.8} width={17.6} height={12.4} rx={2.5} fill={fg} />
          <Rect x={3.2} y={8.8} width={17.6} height={2.5} fill="#000000" fillOpacity={0.22} />
          <Rect x={5.8} y={13.4} width={4.2} height={2.6} rx={0.7} fill="#000000" fillOpacity={0.18} />
          <Rect x={14.8} y={13.9} width={3.6} height={1.6} rx={0.8} fill="#000000" fillOpacity={0.22} />
        </>
      );
    case 'ai_chat':
      return (
        <>
          <Path
            d="M4.2 6.8 C4.2 5.3 5.4 4.2 6.8 4.2 H17.2 C18.6 4.2 19.8 5.3 19.8 6.8 V13.8 C19.8 15.3 18.6 16.4 17.2 16.4 H11.2 L7.2 19.6 C6.7 20 6 19.6 6 19 V16.4 C5 16.2 4.2 15.1 4.2 13.8 Z"
            fill={fg}
          />
          <Circle cx={8.8} cy={10.3} r={1.25} fill="#000000" fillOpacity={0.22} />
          <Circle cx={12} cy={10.3} r={1.25} fill="#000000" fillOpacity={0.22} />
          <Circle cx={15.2} cy={10.3} r={1.25} fill="#000000" fillOpacity={0.22} />
        </>
      );
    case 'telegram':
      return (
        <Path
          d="M20.2 5.1 L3.6 11.6 C2.9 11.9 3 12.9 3.7 13.1 L8.2 14.5 L16.8 8.9 L10.2 15.5 L10.5 19 C10.6 19.5 11.2 19.7 11.6 19.3 L14.1 16.9 L17.6 19.4 C18.2 19.8 19 19.5 19.2 18.8 L21.4 6.2 C21.5 5.4 20.9 4.8 20.2 5.1 Z"
          fill={fg}
        />
      );
    case 'mcp':
      return (
        <>
          <Path d="M7 12 H17 M12 7 L17 12 L12 17" stroke={fg} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" fill="none" />
          <Circle cx={6.2} cy={12} r={2.6} fill={fg} />
          <Circle cx={12} cy={6.2} r={2.4} fill={fg} />
          <Circle cx={12} cy={17.8} r={2.4} fill={fg} />
          <Circle cx={17.8} cy={12} r={2.6} fill={fg} />
        </>
      );
    case 'annual_report':
      return (
        <>
          <Rect x={4} y={13} width={3.6} height={6.6} rx={1.1} fill={fg} fillOpacity={0.72} />
          <Rect x={10.2} y={8.8} width={3.6} height={10.8} rx={1.1} fill={fg} />
          <Rect x={16.4} y={4.8} width={3.6} height={14.8} rx={1.1} fill={fg} />
        </>
      );
    case 'recurring':
      return (
        <>
          <Path
            d="M5.2 9.5 H16.8 L14.5 7.2 M18.8 14.5 H7.2 L9.5 16.8"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <Path
            d="M5.2 9.5 V12.5 M18.8 14.5 V11.5"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
          />
        </>
      );
    case 'theme_dark':
      return (
        <Path
          d="M19.2 14.6 A7.2 7.2 0 1 1 9.4 4.8 A5.8 5.8 0 0 0 19.2 14.6 Z"
          fill={fg}
        />
      );
    case 'theme_light':
      return (
        <>
          <Circle cx={12} cy={12} r={4.2} fill={fg} />
          <Path
            d="M12 3.5 V5.6 M12 18.4 V20.5 M3.5 12 H5.6 M18.4 12 H20.5 M6 6 L7.5 7.5 M16.5 16.5 L18 18 M18 6 L16.5 7.5 M7.5 16.5 L6 18"
            stroke={fg}
            strokeWidth={2.1}
            strokeLinecap="round"
          />
        </>
      );
    case 'palette':
      return (
        <>
          <Path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M12 3.8 C7.3 3.8 3.6 7.4 3.6 12 C3.6 16.6 7.3 20.2 12 20.2 C13.6 20.2 14.6 19.2 14.6 17.8 C14.6 17.1 14.3 16.5 13.9 16 C13.6 15.6 13.6 15 14 14.6 C14.3 14.3 14.7 14.2 15.2 14.2 H16.8 C18.8 14.2 20.4 12.6 20.4 10.6 C20.4 6.8 16.6 3.8 12 3.8 Z M8 9.2 A1.4 1.4 0 1 0 8 12 A1.4 1.4 0 1 0 8 9.2 Z M11.6 6.8 A1.4 1.4 0 1 0 11.6 9.6 A1.4 1.4 0 1 0 11.6 6.8 Z M15.6 8.6 A1.4 1.4 0 1 0 15.6 11.4 A1.4 1.4 0 1 0 15.6 8.6 Z"
            fill={fg}
          />
        </>
      );
    case 'language':
      return (
        <>
          <Circle cx={12} cy={12} r={8} stroke={fg} strokeWidth={2} fill={fg} fillOpacity={0.14} />
          <Path d="M4.2 12 H19.8 M12 4 C9.6 6.8 8.6 9.4 8.6 12 C8.6 14.6 9.6 17.2 12 20 C14.4 17.2 15.4 14.6 15.4 12 C15.4 9.4 14.4 6.8 12 4 Z" stroke={fg} strokeWidth={1.7} fill="none" />
        </>
      );
    case 'whats_new':
      return (
        <>
          <Circle cx={12} cy={12} r={8.2} fill={fg} fillOpacity={0.22} stroke={fg} strokeWidth={1.9} />
          <Circle cx={12} cy={7.8} r={1.35} fill={fg} />
          <Rect x={10.8} y={10.6} width={2.4} height={6.2} rx={1.2} fill={fg} />
        </>
      );
    case 'export_json':
      return (
        <>
          <Rect x={4.5} y={4.8} width={15} height={4} rx={2} fill={fg} />
          <Rect x={4.5} y={10.1} width={15} height={3.8} rx={1.9} fill={fg} fillOpacity={0.82} />
          <Rect x={4.5} y={15.2} width={15} height={4} rx={2} fill={fg} fillOpacity={0.68} />
        </>
      );
    case 'import_json':
      return (
        <>
          <Path
            d="M12 4.5 V14.2 M8.2 10.6 L12 14.4 L15.8 10.6"
            stroke={fg}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
          <Path
            d="M5 15.2 V17.8 C5 18.7 5.8 19.4 6.7 19.4 H17.3 C18.2 19.4 19 18.7 19 17.8 V15.2"
            stroke={fg}
            strokeWidth={2.2}
            strokeLinecap="round"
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
            fillOpacity={0.28}
            stroke={fg}
            strokeWidth={1.8}
          />
          <Path
            d="M11.3 15.4 V9.5 M8.8 11.9 L11.3 9.4 L13.8 11.9"
            stroke={fg}
            strokeWidth={2.1}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'export_csv':
      return (
        <>
          <Rect x={4} y={4.5} width={16} height={15} rx={2.4} fill={fg} fillOpacity={0.2} stroke={fg} strokeWidth={1.8} />
          <Rect x={4} y={4.5} width={16} height={4.4} rx={1.6} fill={fg} />
          <Rect x={6.4} y={11.1} width={4.6} height={2.3} rx={0.7} fill={fg} />
          <Rect x={12.8} y={11.1} width={4.8} height={2.3} rx={0.7} fill={fg} fillOpacity={0.85} />
          <Rect x={6.4} y={14.9} width={4.6} height={2.3} rx={0.7} fill={fg} fillOpacity={0.85} />
          <Rect x={12.8} y={14.9} width={4.8} height={2.3} rx={0.7} fill={fg} />
        </>
      );
    case 'monthly_digest':
      return (
        <>
          <Path
            d="M6.2 3.8 H14.2 L18.4 8 V18.6 C18.4 19.6 17.6 20.4 16.6 20.4 H6.2 C5.2 20.4 4.4 19.6 4.4 18.6 V5.6 C4.4 4.6 5.2 3.8 6.2 3.8 Z"
            fill={fg}
          />
          <Rect x={7.4} y={10.2} width={8} height={2} rx={1} fill="#000000" fillOpacity={0.22} />
          <Rect x={7.4} y={13.9} width={8} height={2} rx={1} fill="#000000" fillOpacity={0.22} />
          <Rect x={7.4} y={17.2} width={4.8} height={1.6} rx={0.8} fill="#000000" fillOpacity={0.18} />
        </>
      );
    case 'duplicates':
      return (
        <>
          <Rect x={4} y={4} width={11.2} height={11.2} rx={2.4} fill={fg} fillOpacity={0.45} />
          <Rect x={8.8} y={8.8} width={11.2} height={11.2} rx={2.4} fill={fg} />
        </>
      );
    case 'safe_spend':
      return (
        <>
          <Path
            d="M12 3.5 L19 6.6 V11.7 C19 15.8 16 19.2 12 20.6 C8 19.2 5 15.8 5 11.7 V6.6 Z"
            fill={fg}
          />
          <Path
            d="M8.8 12.1 L11 14.3 L15.4 9.7"
            stroke="#000000"
            strokeOpacity={0.3}
            strokeWidth={2.3}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'breakdown':
      return (
        <>
          <Rect x={4.5} y={12} width={4} height={7.5} rx={1.2} fill={fg} fillOpacity={0.78} />
          <Rect x={10} y={5.5} width={4} height={14} rx={1.2} fill={fg} />
          <Rect x={15.5} y={9.2} width={4} height={10.3} rx={1.2} fill={fg} fillOpacity={0.88} />
        </>
      );
    case 'bill_check':
      return (
        <>
          <Rect x={4.2} y={4.8} width={15.6} height={14.8} rx={3} fill={fg} fillOpacity={0.25} stroke={fg} strokeWidth={1.9} />
          <Path
            d="M8.4 12.3 L10.9 14.8 L15.8 9.6"
            stroke={fg}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </>
      );
    case 'quick_log':
    default:
      return (
        <Path
          d="M13.4 3.5 L5.8 13.4 H11.4 L10.6 20.5 L18.2 10.6 H12.6 Z"
          fill={fg}
        />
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
 * Tactile multi-layer colored squircle icon (Copilot Money / iOS Settings energy)
 * for Menu rows, AI Chat starter cards, and feature highlights.
 */
export const VividFeatureIcon: React.FC<VividFeatureIconProps> = ({
  name,
  size = 32,
  style,
  forceTheme,
}) => {
  const { isDark } = useAppTheme();
  const useDark = forceTheme ? forceTheme === 'dark' : isDark;
  const entry = VIVID_FEATURE_PALETTE[name];
  const bg = useDark ? entry.dark : entry.light;
  const fg = getContrastOnHex(bg);
  const radius = Math.round(size * 0.3);
  const glyphSize = Math.round(size * 0.64);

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
        },
        style,
      ]}
    >
      {/* Subtle top gloss band for tactile rounded-button depth */}
      <View
        pointerEvents="none"
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: Math.round(size * 0.44),
          backgroundColor: '#FFFFFF',
          opacity: useDark ? 0.14 : 0.18,
        }}
      />
      <Svg width={glyphSize} height={glyphSize} viewBox="0 0 24 24" fill="none">
        {renderFeatureSymbol(name, fg)}
      </Svg>
    </View>
  );
};
