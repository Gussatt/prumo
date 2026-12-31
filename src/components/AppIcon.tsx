import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useAppTheme } from '../styles/theme';
import { getContrastOnHex } from '../utils/color';

export type AppIconName =
  | 'add_tags'
  | 'adicao'
  | 'cartao'
  | 'checkin'
  | 'config'
  | 'diario_totais'
  | 'diario'
  | 'economia'
  | 'edit'
  | 'entradas'
  | 'filtro'
  | 'generic_tag'
  | 'ledger'
  | 'menu'
  | 'navegacao'
  | 'previsao_diario'
  | 'saidas'
  | 'tags'
  | 'totais'
  | 'trash'
  | 'user';

export interface AppIconProps {
  name: AppIconName;
  size?: number;
  width?: number;
  height?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
  forceTheme?: 'light' | 'dark';
  /** Render movement badge in calm neutral placeholder tone (e.g. R$ 0,00 rows). */
  muted?: boolean;
  /** 'ring' adds a high-contrast outer ring so badges stay crisp on colored active pills. */
  variant?: 'badge' | 'ring' | 'plain';
}

type ThemeColors = ReturnType<typeof useAppTheme>['colors'];

const MOVEMENT_COLOR_PICKERS: Partial<
  Record<AppIconName, (c: ThemeColors, dark: boolean) => string>
> = {
  entradas: (c, dark) => (dark ? c.greenDark : c.green),
  saidas: (c, dark) => (dark ? c.redDark : c.red),
  diario: (c, dark) => (dark ? c.pinkDark : c.pink),
  economia: (c, dark) => (dark ? c.lightGreenDark : c.lightGreen),
  cartao: (c, dark) => (dark ? c.purpleDark : c.purple),
};

/**
 * Pure geometric vector glyphs centered on a 28×28 viewBox (zero <SvgText>,
 * guaranteeing identical optical centering on Web, iOS, and Android).
 */
function renderMovementGlyph(name: AppIconName, fg: string) {
  switch (name) {
    case 'entradas':
      // Bold diagonal down-left arrow (↙)
      return (
        <Path
          d="M19.1 8.9 L9.6 18.4 M9.4 11.4 L9.4 18.6 L16.6 18.6"
          stroke={fg}
          strokeWidth={3.1}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      );
    case 'saidas':
      // Bold diagonal up-right arrow (↗)
      return (
        <Path
          d="M8.9 19.1 L18.4 9.6 M11.4 9.4 L18.6 9.4 L18.6 16.6"
          stroke={fg}
          strokeWidth={3.1}
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      );
    case 'diario':
      // Heavy geometric filled "D" with crisp counter cutout
      return (
        <Path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M9.4 7.5 H14.4 C18.6 7.5 20.9 10.2 20.9 14 C20.9 17.8 18.6 20.5 14.4 20.5 H9.4 Z M12.8 10.4 V17.6 H14.2 C16.3 17.6 17.4 16.2 17.4 14 C17.4 11.8 16.3 10.4 14.2 10.4 Z"
          fill={fg}
        />
      );
    case 'economia':
      // Heavy geometric filled "E"
      return (
        <Path
          d="M9.8 7.5 H19.2 V10.3 H13.1 V12.6 H18.2 V15.3 H13.1 V17.7 H19.4 V20.5 H9.8 Z"
          fill={fg}
        />
      );
    case 'cartao':
      // Heavy geometric filled "C"
      return (
        <Path
          d="M19.3 10.6 C18.2 8.7 16.4 7.5 14.1 7.5 C10.4 7.5 8.1 10.2 8.1 14 C8.1 17.8 10.4 20.5 14.1 20.5 C16.4 20.5 18.2 19.3 19.3 17.4 L16.6 15.9 C16 16.9 15.2 17.5 14.1 17.5 C12.4 17.5 11.5 16 11.5 14 C11.5 12 12.4 10.5 14.1 10.5 C15.2 10.5 16 11.1 16.6 12.1 Z"
          fill={fg}
        />
      );
    default:
      return null;
  }
}

/**
 * Iconic App-do-Breno-inspired predicted daily ":D" badge:
 * solid right arc + 5 dotted left beads + crisp geometric "D".
 */
function renderPredictedDaily(size: number, ink: string) {
  return (
    <Svg width={size} height={size} viewBox="0 0 28 28" fill="none">
      {/* Right solid arc */}
      <Path
        d="M14.5 2.8 A11.2 11.2 0 0 1 14.5 25.2"
        stroke={ink}
        strokeWidth={2.5}
        strokeLinecap="round"
        fill="none"
      />
      {/* Left dotted arc beads */}
      <Circle cx={9.1} cy={4.6} r={1.55} fill={ink} />
      <Circle cx={5.2} cy={8.6} r={1.55} fill={ink} />
      <Circle cx={3.8} cy={14} r={1.55} fill={ink} />
      <Circle cx={5.2} cy={19.4} r={1.55} fill={ink} />
      <Circle cx={9.1} cy={23.4} r={1.55} fill={ink} />
      {/* Bold centered geometric "D" */}
      <Path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M10.8 8.3 H14.8 C18.3 8.3 20.3 10.6 20.3 14 C20.3 17.4 18.3 19.7 14.8 19.7 H10.8 Z M13.4 10.6 V17.4 H14.6 C16.4 17.4 17.5 16.1 17.5 14 C17.5 11.9 16.4 10.6 14.6 10.6 Z"
        fill={ink}
      />
    </Svg>
  );
}

/**
 * Tactile filled/duotone vector utility & navigation icons matching the visual
 * weight of Prumo's movement badges.
 */
function renderUtilityGlyph(
  name: AppIconName,
  size: number,
  fg: string,
  colors: ThemeColors,
  useDark: boolean,
  explicitColor?: string,
) {
  switch (name) {
    case 'ledger':
      // Bold solid top header + structured ledger bars with duotone tint
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect x={2.5} y={3} width={19} height={18} rx={3.5} fill={fg} fillOpacity={0.14} />
          <Rect x={2.5} y={3} width={19} height={5} rx={2.2} fill={fg} />
          <Rect x={2.5} y={9.8} width={6.2} height={3} rx={1.1} fill={fg} fillOpacity={0.55} />
          <Rect x={10.2} y={9.8} width={11.3} height={3} rx={1.1} fill={fg} />
          <Rect x={2.5} y={14.3} width={6.2} height={3} rx={1.1} fill={fg} fillOpacity={0.55} />
          <Rect x={10.2} y={14.3} width={11.3} height={3} rx={1.1} fill={fg} fillOpacity={0.85} />
          <Rect x={2.5} y={18.6} width={19} height={2.4} rx={1.2} fill={fg} fillOpacity={0.42} />
        </Svg>
      );

    case 'totais':
      // Signature 4-operator calculator glyph (−, ×, +, =) with subtle tiles
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect x={2.5} y={2.5} width={8.5} height={8.5} rx={2.4} fill={fg} fillOpacity={0.14} />
          <Rect x={13} y={2.5} width={8.5} height={8.5} rx={2.4} fill={fg} fillOpacity={0.14} />
          <Rect x={2.5} y={13} width={8.5} height={8.5} rx={2.4} fill={fg} fillOpacity={0.14} />
          <Rect x={13} y={13} width={8.5} height={8.5} rx={2.4} fill={fg} fillOpacity={0.14} />
          {/* Minus (−) */}
          <Path d="M4.5 6.75 H9" stroke={fg} strokeWidth={2.3} strokeLinecap="round" />
          {/* Multiply (×) */}
          <Path
            d="M15.1 4.65 L19.4 8.95 M19.4 4.65 L15.1 8.95"
            stroke={fg}
            strokeWidth={2.2}
            strokeLinecap="round"
          />
          {/* Plus (+) */}
          <Path
            d="M6.75 15 V19.5 M4.5 17.25 H9"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
          />
          {/* Equals (=) */}
          <Path
            d="M15 15.8 H19.5 M15 18.7 H19.5"
            stroke={fg}
            strokeWidth={2.2}
            strokeLinecap="round"
          />
        </Svg>
      );

    case 'tags':
      // Double-layered pointed price-tag chevron
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          {/* Back stacked tag */}
          <Path
            d="M7.5 4 H16.2 C16.9 4 17.5 4.3 18 4.8 L22.2 9.4 C22.6 9.8 22.6 10.5 22.1 10.9 L18.2 14.8 L15.8 12.4 L18.8 9.9 L15.6 6.4 H7.5 Z"
            fill={fg}
            fillOpacity={0.34}
          />
          {/* Front solid pointed tag */}
          <Path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M2.5 9.2 C2.5 8 3.4 7 4.6 7 H13.4 C14.1 7 14.7 7.3 15.2 7.8 L19.7 12.5 C20.4 13.3 20.4 14.5 19.7 15.2 L15.2 19.8 C14.7 20.3 14.1 20.6 13.4 20.6 H4.6 C3.4 20.6 2.5 19.6 2.5 18.4 Z M13.8 12.1 A1.7 1.7 0 1 0 13.8 15.5 A1.7 1.7 0 1 0 13.8 12.1 Z"
            fill={fg}
          />
        </Svg>
      );

    case 'menu':
      // Bold tactile 3-bar rounded pill menu
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect x={3} y={4.8} width={18} height={3.2} rx={1.6} fill={fg} />
          <Rect x={3} y={10.4} width={14} height={3.2} rx={1.6} fill={fg} fillOpacity={0.78} />
          <Rect x={3} y={16} width={18} height={3.2} rx={1.6} fill={fg} />
        </Svg>
      );

    case 'filtro': {
      // Vivid 2×2 four-tile jewel mosaic in movement colors (or monochrome when color is forced)
      const c1 = explicitColor ?? (useDark ? colors.greenDark : colors.green);
      const c2 = explicitColor ?? (useDark ? colors.redDark : colors.red);
      const c3 = explicitColor ?? (useDark ? colors.pinkDark : colors.pink);
      const c4 = explicitColor ?? (useDark ? colors.purpleDark : colors.purple);
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Rect x={2.8} y={2.8} width={8.4} height={8.4} rx={2.8} fill={c1} />
          <Rect x={12.8} y={2.8} width={8.4} height={8.4} rx={2.8} fill={c2} />
          <Rect
            x={2.8}
            y={12.8}
            width={8.4}
            height={8.4}
            rx={2.8}
            fill={c3}
            fillOpacity={explicitColor ? 0.72 : 1}
          />
          <Rect
            x={12.8}
            y={12.8}
            width={8.4}
            height={8.4}
            rx={2.8}
            fill={c4}
            fillOpacity={explicitColor ? 0.55 : 1}
          />
          <Rect x={4.3} y={4.1} width={5.4} height={1.8} rx={0.9} fill="#FFFFFF" fillOpacity={0.28} />
          <Rect x={14.3} y={4.1} width={5.4} height={1.8} rx={0.9} fill="#FFFFFF" fillOpacity={0.28} />
          <Rect x={4.3} y={14.1} width={5.4} height={1.8} rx={0.9} fill="#FFFFFF" fillOpacity={0.28} />
          <Rect x={14.3} y={14.1} width={5.4} height={1.8} rx={0.9} fill="#FFFFFF" fillOpacity={0.28} />
        </Svg>
      );
    }

    case 'checkin':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={12} cy={12} r={9.5} fill={fg} fillOpacity={0.18} />
          <Circle cx={12} cy={12} r={9.5} stroke={fg} strokeWidth={2} />
          <Path
            d="M8.2 12.2 L10.9 14.9 L16 9.5"
            stroke={fg}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      );

    case 'adicao':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={12} cy={12} r={10} fill={fg} />
          <Path
            d="M12 7.2 V16.8 M7.2 12 H16.8"
            stroke={getContrastOnHex(fg)}
            strokeWidth={2.5}
            strokeLinecap="round"
          />
        </Svg>
      );

    case 'add_tags':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M3.5 6.5 C3.5 5.4 4.4 4.5 5.5 4.5 H14 C14.6 4.5 15.2 4.8 15.6 5.2 L20.2 10 C20.9 10.7 20.9 11.8 20.2 12.5 L15.6 17.3 C15.2 17.7 14.6 18 14 18 H10.8"
            fill={fg}
            fillOpacity={0.22}
            stroke={fg}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <Circle cx={15} cy={11.2} r={1.4} fill={fg} />
          <Path
            d="M6.2 14.2 V20.2 M3.2 17.2 H9.2"
            stroke={fg}
            strokeWidth={2.3}
            strokeLinecap="round"
          />
        </Svg>
      );

    case 'generic_tag':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M2.5 7.5 C2.5 6.1 3.6 5 5 5 H14.2 C14.9 5 15.6 5.3 16.1 5.8 L21.2 10.9 C21.8 11.5 21.8 12.5 21.2 13.1 L16.1 18.2 C15.6 18.7 14.9 19 14.2 19 H5 C3.6 19 2.5 17.9 2.5 16.5 Z M14.8 10.3 A1.7 1.7 0 1 0 14.8 13.7 A1.7 1.7 0 1 0 14.8 10.3 Z"
            fill={fg}
          />
        </Svg>
      );

    case 'navegacao':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={12} cy={12} r={9.5} fill={fg} fillOpacity={0.18} stroke={fg} strokeWidth={2} />
          <Path d="M16.2 7.8 L13.8 13.8 L7.8 16.2 L10.2 10.2 Z" fill={fg} />
        </Svg>
      );

    case 'config':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M10.4 2.5 H13.6 L14.2 5.1 C14.9 5.3 15.5 5.7 16.1 6.1 L18.6 5.1 L20.2 7.9 L18.2 9.6 C18.3 10.3 18.3 11.1 18.2 11.8 L20.2 13.5 L18.6 16.3 L16.1 15.3 C15.5 15.8 14.9 16.1 14.2 16.3 L13.6 18.9 H10.4 L9.8 16.3 C9.1 16.1 8.5 15.8 7.9 15.3 L5.4 16.3 L3.8 13.5 L5.8 11.8 C5.7 11.1 5.7 10.3 5.8 9.6 L3.8 7.9 L5.4 5.1 L7.9 6.1 C8.5 5.7 9.1 5.3 9.8 5.1 Z M12 8.2 A2.5 2.5 0 1 0 12 13.2 A2.5 2.5 0 1 0 12 8.2 Z"
            fill={fg}
            fillOpacity={0.85}
            transform="translate(0, 1.2)"
          />
        </Svg>
      );

    case 'edit':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M4 16.8 L15.4 5.4 L18.6 8.6 L7.2 20 H4 Z"
            fill={fg}
            fillOpacity={0.22}
            stroke={fg}
            strokeWidth={2}
            strokeLinejoin="round"
          />
          <Path
            d="M14.2 6.6 L16.6 4.2 C17.3 3.5 18.4 3.5 19.1 4.2 L19.8 4.9 C20.5 5.6 20.5 6.7 19.8 7.4 L17.4 9.8 Z"
            fill={fg}
          />
        </Svg>
      );

    case 'trash':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Path
            d="M6.2 7.5 H17.8 L16.9 19 C16.8 20.1 15.9 21 14.8 21 H9.2 C8.1 21 7.2 20.1 7.1 19 Z"
            fill={fg}
            fillOpacity={0.22}
            stroke={fg}
            strokeWidth={2}
            strokeLinejoin="round"
          />
          <Path
            d="M4 6 H20 M9.2 6 V4.5 C9.2 3.7 9.9 3 10.7 3 H13.3 C14.1 3 14.8 3.7 14.8 4.5 V6 M10.2 11 V17 M13.8 11 V17"
            stroke={fg}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </Svg>
      );

    case 'user':
    default:
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
          <Circle cx={12} cy={8.2} r={4.1} fill={fg} />
          <Path
            d="M4.5 19.5 C4.5 15.6 7.9 13.2 12 13.2 C16.1 13.2 19.5 15.6 19.5 19.5 C19.5 20.3 18.8 21 18 21 H6 C5.2 21 4.5 20.3 4.5 19.5 Z"
            fill={fg}
            fillOpacity={0.82}
          />
        </Svg>
      );
  }
}

/**
 * Vivid multi-layer filled vector icon system for Prumo:
 * - Signature solid circular movement badges (↙, ↗, D, E, C) with tactile sheen
 * - Dotted ":D" predicted daily emblem
 * - Expressive filled/duotone navigation icons (+−×= Totals, stacked Tags, Ledger, 4-tile Filter, Menu)
 */
export const AppIcon: React.FC<AppIconProps> = ({
  name,
  size = 24,
  width,
  height,
  color,
  style,
  forceTheme,
  muted = false,
  variant = 'badge',
}) => {
  const { colors, isDark } = useAppTheme();
  const useDark = forceTheme ? forceTheme === 'dark' : isDark;
  const resolvedSize = width || height || size;

  const picker = MOVEMENT_COLOR_PICKERS[name];
  if (picker) {
    const baseHex = muted ? colors.iconPlaceholder : picker(colors, useDark);
    const fg =
      variant === 'plain' && color
        ? color
        : muted
          ? colors.textMuted
          : getContrastOnHex(baseHex);

    if (variant === 'plain') {
      return (
        <View style={[{ width: resolvedSize, height: resolvedSize, alignItems: 'center', justifyContent: 'center' }, style]}>
          <Svg width={resolvedSize} height={resolvedSize} viewBox="0 0 28 28" fill="none">
            {renderMovementGlyph(name, fg)}
          </Svg>
        </View>
      );
    }

    const showRing = variant === 'ring' && !muted;
    return (
      <View
        style={[
          {
            width: resolvedSize,
            height: resolvedSize,
            alignItems: 'center',
            justifyContent: 'center',
          },
          style,
        ]}
      >
        <Svg width={resolvedSize} height={resolvedSize} viewBox="0 0 28 28" fill="none">
          <Circle cx={14} cy={14} r={showRing ? 12.6 : 13.4} fill={baseHex} />
          {/* Subtle top specular crescent for tactile depth (no gradient ID collisions) */}
          {!muted && (
            <Path
              d="M4.2 12.2 A10.6 10.6 0 0 1 23.8 12.2 C21.1 7.6 17.8 5.8 14 5.8 C10.2 5.8 6.9 7.6 4.2 12.2 Z"
              fill="#FFFFFF"
              fillOpacity={useDark ? 0.14 : 0.22}
            />
          )}
          {/* Crisp rim ring */}
          <Circle
            cx={14}
            cy={14}
            r={showRing ? 12.4 : 12.8}
            stroke={fg}
            strokeOpacity={showRing ? 0.92 : 0.12}
            strokeWidth={showRing ? 1.8 : 0.9}
            fill="none"
          />
          {renderMovementGlyph(name, fg)}
        </Svg>
      </View>
    );
  }

  if (name === 'previsao_diario' || name === 'diario_totais') {
    const ink = color ?? (useDark ? colors.pinkDark : colors.pink);
    return (
      <View
        style={[
          {
            width: resolvedSize,
            height: resolvedSize,
            alignItems: 'center',
            justifyContent: 'center',
          },
          style,
        ]}
      >
        {renderPredictedDaily(resolvedSize, ink)}
      </View>
    );
  }

  const fg = color ?? colors.textPrimary;
  return (
    <View
      style={[
        {
          width: resolvedSize,
          height: resolvedSize,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
    >
      {renderUtilityGlyph(name, resolvedSize, fg, colors, useDark, color)}
    </View>
  );
};
