import React from 'react';
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  type PressableStateCallbackType,
} from 'react-native';
import { Check, Moon, Sun, X } from 'lucide-react-native';
import { COLOR_SCHEME_LIST, useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';

interface ThemeSchemePickerProps {
  onClose?: () => void;
  compact?: boolean;
}

/**
 * Reusable Light/Dark + 5-palette color scheme selector for Prumo.
 */
export const ThemeSchemePicker: React.FC<ThemeSchemePickerProps> = ({
  onClose,
  compact = false,
}) => {
  const { colors, isDark, colorScheme, setColorScheme, toggleTheme } = useAppTheme();
  const { language } = useLanguage();
  const isPt = language === 'pt';

  return (
    <View style={[styles.container, compact && styles.containerCompact]}>
      {!compact && (
        <View style={styles.header}>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {isPt ? 'Aparência e cores' : 'Appearance & colors'}
          </Text>
          {onClose && (
            <Pressable onPress={onClose} hitSlop={8} style={styles.closeBtn}>
              <X size={20} color={colors.textPrimary} />
            </Pressable>
          )}
        </View>
      )}

      {/* Light / Dark Segmented Toggle */}
      {!compact && (
        <View
          style={[
            styles.modeTrack,
            { backgroundColor: colors.surface },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: isDark }}
            hitSlop={4}
            onPress={() => {
              if (!isDark) toggleTheme();
            }}
            style={[
              styles.modeBtn,
              isDark && { backgroundColor: colors.cardBg },
            ]}
          >
            <Moon size={14} color={isDark ? colors.brandText : colors.textSecondary} />
            <Text
              style={[
                styles.modeLabel,
                { color: isDark ? colors.textPrimary : colors.textSecondary },
              ]}
            >
              {isPt ? 'Escuro' : 'Dark'}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: !isDark }}
            hitSlop={4}
            onPress={() => {
              if (isDark) toggleTheme();
            }}
            style={[
              styles.modeBtn,
              !isDark && { backgroundColor: colors.cardBg },
            ]}
          >
            <Sun size={14} color={!isDark ? colors.brandText : colors.textSecondary} />
            <Text
              style={[
                styles.modeLabel,
                { color: !isDark ? colors.textPrimary : colors.textSecondary },
              ]}
            >
              {isPt ? 'Claro' : 'Light'}
            </Text>
          </Pressable>
        </View>
      )}

      {/* 5 Color Scheme Cards */}
      <View style={[styles.list, compact && styles.listCompact]}>
        {COLOR_SCHEME_LIST.map((scheme) => {
          const selected = scheme.id === colorScheme;
          const surfaceSet = isDark ? scheme.dark : scheme.light;
          const sageHex = isDark ? scheme.status.greenDark : scheme.status.green;

          return (
            <Pressable
              key={scheme.id}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
              accessibilityLabel={isPt ? scheme.ptName : scheme.enName}
              onPress={() => setColorScheme(scheme.id)}
              style={({
                hovered,
                pressed,
              }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.schemeRow,
                {
                  borderWidth: compact ? 0 : 1,
                  borderColor: !compact && selected ? colors.brand : 'transparent',
                  backgroundColor: selected
                    ? colors.brandSoft
                    : hovered || pressed
                      ? compact
                        ? colors.bg
                        : colors.surface
                      : compact
                        ? 'transparent'
                        : colors.cardBg,
                },
              ]}
            >
              <View style={styles.swatches}>
                <View
                  style={[
                    styles.swatchDot,
                    { backgroundColor: surfaceSet.bg, borderColor: colors.border, borderWidth: 1 },
                  ]}
                />
                <View
                  style={[
                    styles.swatchDot,
                    styles.swatchOverlap,
                    { backgroundColor: surfaceSet.brand },
                  ]}
                />
                <View
                  style={[
                    styles.swatchDot,
                    styles.swatchOverlap,
                    { backgroundColor: sageHex },
                  ]}
                />
              </View>

              <View style={styles.textCol}>
                <Text style={[styles.schemeName, { color: colors.textPrimary }]}>
                  {isPt ? scheme.ptName : scheme.enName}
                </Text>
                <Text style={[styles.schemeMood, { color: colors.textSecondary }]}>
                  {isPt ? scheme.ptMood : scheme.enMood}
                </Text>
              </View>

              {selected && (
                <View style={[styles.checkCircle, { backgroundColor: colors.brand }]}>
                  <Check size={13} color={colors.brandOn} strokeWidth={3} />
                </View>
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    padding: 18,
    gap: 14,
  },
  containerCompact: {
    paddingHorizontal: 16,
    paddingVertical: 14,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
  },
  closeBtn: {
    padding: 4,
  },
  modeTrack: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 12,
    gap: 4,
  },
  modeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 40,
    paddingVertical: 9,
    borderRadius: 9,
  },
  modeLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  list: {
    gap: 8,
  },
  listCompact: {
    gap: 4,
  },
  schemeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
  },
  swatches: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  swatchDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
  },
  swatchOverlap: {
    marginLeft: -5,
  },
  textCol: {
    flex: 1,
    gap: 1,
  },
  schemeName: {
    fontSize: 14,
    fontWeight: '700',
  },
  schemeMood: {
    fontSize: 12,
  },
  checkCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
