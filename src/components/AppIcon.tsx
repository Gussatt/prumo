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
    const isLightFill =
      baseHex.toUpperCase() === '#FBBF24' ||
      baseHex.toUpperCase() === '#F59E0B' ||
      baseHex.toUpperCase() === '#FDE68A';
    const fg = color ?? (isLightFill ? '#1C1612' : '#FFFFFF');
    const bg = baseHex;
    const glyphSize = Math.max(10, Math.round(resolvedSize * 0.56));
    return (
      <View
        style={[
          {
            width: resolvedSize,
            height: resolvedSize,
            borderRadius: Math.round(resolvedSize / 2),
            backgroundColor: bg,
            alignItems: 'center',
            justifyContent: 'center',
          },
          style,
        ]}
      >
        <Icon size={glyphSize} color={fg} strokeWidth={2.4} />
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
