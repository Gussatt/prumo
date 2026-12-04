import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Compass,
  CreditCard,
  Pencil,
  PiggyBank,
  PlusCircle,
  Settings,
  ShoppingBag,
  SlidersHorizontal,
  TableProperties,
  Tag,
  Tags,
  Target,
  Trash2,
  User,
} from 'lucide-react-native';
import { useAppTheme } from '../styles/theme';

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
}

type ThemeColors = ReturnType<typeof useAppTheme>['colors'];
type GlyphIconProps = { size?: number; color?: string; strokeWidth?: number };

interface MovementBadgeSpec {
  Icon: React.ComponentType<GlyphIconProps>;
  pickColor: (c: ThemeColors, useDark: boolean) => string;
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(128, 128, 128, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const MOVEMENT_BADGES: Partial<Record<AppIconName, MovementBadgeSpec>> = {
  entradas: {
    Icon: ArrowDownLeft,
    pickColor: (c, dark) => (dark ? c.greenDark : c.green),
  },
  saidas: {
    Icon: ArrowUpRight,
    pickColor: (c, dark) => (dark ? c.redDark : c.red),
  },
  diario: {
    Icon: ShoppingBag,
    pickColor: (c, dark) => (dark ? c.pinkDark : c.pink),
  },
  economia: {
    Icon: PiggyBank,
    pickColor: (c, dark) => (dark ? c.lightGreenDark : c.lightGreen),
  },
  cartao: {
    Icon: CreditCard,
    pickColor: (c, dark) => (dark ? c.purpleDark : c.purple),
  },
};

const UTILITY_ICONS: Record<string, React.ComponentType<GlyphIconProps>> = {
  ledger: TableProperties,
  totais: BarChart3,
  tags: Tags,
  previsao_diario: Target,
  diario_totais: Activity,
  checkin: CheckCircle2,
  adicao: PlusCircle,
  filtro: SlidersHorizontal,
  navegacao: Compass,
  generic_tag: Tag,
  add_tags: Tag,
  edit: Pencil,
  trash: Trash2,
  user: User,
  config: Settings,
};

/**
 * Original Prumo icon component built on Lucide glyphs and soft-tinted squircle movement badges.
 */
export const AppIcon: React.FC<AppIconProps> = ({
  name,
  size = 24,
  width,
  height,
  color,
  style,
  forceTheme,
}) => {
  const { colors, isDark } = useAppTheme();
  const useDark = forceTheme ? forceTheme === 'dark' : isDark;
  const resolvedSize = width || height || size;

  const badge = MOVEMENT_BADGES[name];
  if (badge) {
    const { Icon, pickColor } = badge;
    const baseHex = pickColor(colors, useDark);
    const fg = color ?? baseHex;
    const bg = hexToRgba(baseHex, useDark ? 0.16 : 0.13);
    const glyphSize = Math.max(10, Math.round(resolvedSize * 0.62));
    return (
      <View
        style={[
          {
            width: resolvedSize,
            height: resolvedSize,
            borderRadius: Math.max(4, Math.round(resolvedSize * 0.28)),
            backgroundColor: bg,
            alignItems: 'center',
            justifyContent: 'center',
          },
          style,
        ]}
      >
        <Icon size={glyphSize} color={fg} strokeWidth={2.2} />
      </View>
    );
  }

  const UtilityIcon = UTILITY_ICONS[name] ?? Tag;
  const fg = color ?? colors.textPrimary;

  return (
    <View style={[{ alignItems: 'center', justifyContent: 'center' }, style]}>
      <UtilityIcon size={resolvedSize} color={fg} strokeWidth={2} />
    </View>
  );
};
