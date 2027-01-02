import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  BookOpen,
  Briefcase,
  Bus,
  Car,
  Coffee,
  Droplet,
  Dumbbell,
  Film,
  Fuel,
  Gamepad2,
  Gift,
  GraduationCap,
  HeartPulse,
  Home,
  PawPrint,
  Pill,
  Plane,
  Music,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Utensils,
  Wifi,
  Zap,
  type LucideIcon,
} from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { getContrastOnHex } from '../../utils/color';
import type { TagIconId } from '../../utils/tagIcons';
import { TagTrapezoid } from './TagTrapezoid';

export const DEFAULT_TAG_BADGE_COLOR = '#ADE695';

const HEX_COLOR_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * Validate a hex color before passing it to `getContrastOnHex` so empty or invalid
 * strings never fall back to low-contrast `#FFFFFF` ink on the default pastel fill.
 */
function normalizeHexColor(color: string | null | undefined): string {
  if (typeof color !== 'string') return DEFAULT_TAG_BADGE_COLOR;
  const trimmed = color.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : DEFAULT_TAG_BADGE_COLOR;
}

export const TAG_ICON_COMPONENTS: Record<TagIconId, LucideIcon> = {
  coffee: Coffee,
  utensils: Utensils,
  'shopping-cart': ShoppingCart,
  'shopping-bag': ShoppingBag,
  car: Car,
  fuel: Fuel,
  bus: Bus,
  plane: Plane,
  home: Home,
  zap: Zap,
  droplet: Droplet,
  wifi: Wifi,
  smartphone: Smartphone,
  'heart-pulse': HeartPulse,
  dumbbell: Dumbbell,
  pill: Pill,
  'graduation-cap': GraduationCap,
  'book-open': BookOpen,
  film: Film,
  music: Music,
  'gamepad-2': Gamepad2,
  'paw-print': PawPrint,
  gift: Gift,
  briefcase: Briefcase,
};

interface TagIconBadgeProps {
  color?: string | null;
  iconId?: TagIconId | string | null;
  size?: number;
  fallbackSize?: number;
}

/**
 * Renders a crisp squircle category icon badge over a WCAG-contrast-checked tag fill,
 * or falls back cleanly to `TagTrapezoid` when no icon is assigned.
 */
export const TagIconBadge: React.FC<TagIconBadgeProps> = ({
  color,
  iconId,
  size = 26,
  fallbackSize,
}) => {
  const { isDark } = useAppTheme();
  const safeColor = normalizeHexColor(color);
  const resolvedFallbackSize = fallbackSize ?? (size <= 22 ? 16 : 18);

  const IconComponent =
    typeof iconId === 'string' && Object.prototype.hasOwnProperty.call(TAG_ICON_COMPONENTS, iconId)
      ? TAG_ICON_COMPONENTS[iconId as TagIconId]
      : null;

  if (!IconComponent) {
    return <TagTrapezoid color={safeColor} size={resolvedFallbackSize} />;
  }

  const inkColor = getContrastOnHex(safeColor);
  const borderRadius = Math.round((size / 26) * 8);
  const glyphSize = Math.round(size * 0.58);
  const borderColor = isDark ? 'rgba(255, 255, 255, 0.16)' : 'rgba(15, 23, 42, 0.12)';

  return (
    <View
      style={[
        styles.badge,
        {
          width: size,
          height: size,
          borderRadius,
          backgroundColor: safeColor,
          borderColor,
        },
      ]}
    >
      <IconComponent size={glyphSize} color={inkColor} strokeWidth={2.2} />
    </View>
  );
};

const styles = StyleSheet.create({
  badge: {
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    borderWidth: StyleSheet.hairlineWidth,
  },
});
