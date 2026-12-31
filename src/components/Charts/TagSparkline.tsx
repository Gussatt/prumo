import React, { useId, useMemo } from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle, Defs, Line, LinearGradient, Path, Stop } from 'react-native-svg';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import {
  buildSparklineGeometry,
  formatSparklineA11yLabel,
  resolveSparklineStrokeColor,
  type TagSparklineSeries,
} from '../../utils/spendingCharts';

export interface TagSparklineProps {
  series: TagSparklineSeries;
  tagName?: string;
  color?: string | null;
  width?: number;
  height?: number;
  /**
   * When true (default), attaches a localized accessibility label directly to the sparkline.
   * Set to false when an outer Pressable already announces the combined tag + sparkline summary.
   */
  accessible?: boolean;
}

const TagSparklineInner: React.FC<TagSparklineProps> = ({
  series,
  tagName = '',
  color,
  width = 64,
  height = 24,
  accessible = true,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language } = useLanguage();
  const { hideBalances } = usePrivacy();
  const rawId = useId();

  const gradientId = useMemo(
    () => `tagSparkFill_${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`,
    [rawId],
  );

  const strokeColor = useMemo(
    () => resolveSparklineStrokeColor(color, isDark, colors.brandText),
    [color, isDark, colors.brandText],
  );

  const geometry = useMemo(
    () => buildSparklineGeometry(series.values, width, height),
    [series.values, width, height],
  );

  const a11yLabel = useMemo(
    () =>
      accessible
        ? formatSparklineA11yLabel({ tagName, series, language, hideBalances })
        : undefined,
    [accessible, tagName, series, language, hideBalances],
  );

  const lastPoint = geometry.points[geometry.points.length - 1];
  const lineStartX = geometry.points[0]?.x ?? 3;
  const lineEndX = lastPoint?.x ?? Math.max(3, width - 4);

  return (
    <View
      style={{ width, height, flexShrink: 0 }}
      accessible={accessible}
      accessibilityRole={accessible ? 'image' : undefined}
      accessibilityLabel={a11yLabel}
      {...(Platform.OS !== 'web'
        ? {
            accessibilityElementsHidden: !accessible,
            importantForAccessibility: accessible ? 'yes' : 'no-hide-descendants',
          }
        : {})}
    >
      <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
        {/* Subtle bottom reference baseline */}
        <Line
          x1={lineStartX}
          y1={geometry.baselineY}
          x2={lineEndX}
          y2={geometry.baselineY}
          stroke={colors.cellBorder}
          strokeWidth={1}
        />

        {geometry.hasActivity ? (
          <>
            <Defs>
              <LinearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <Stop
                  offset="0"
                  stopColor={strokeColor}
                  stopOpacity={isDark ? '0.28' : '0.22'}
                />
                <Stop offset="1" stopColor={strokeColor} stopOpacity="0.02" />
              </LinearGradient>
            </Defs>

            {geometry.areaPath.length > 0 && (
              <Path d={geometry.areaPath} fill={`url(#${gradientId})`} />
            )}

            <Path
              d={geometry.linePath}
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.75}
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {lastPoint && (
              <Circle cx={lastPoint.x} cy={lastPoint.y} r={2.5} fill={strokeColor} />
            )}
          </>
        ) : (
          <>
            <Line
              x1={lineStartX}
              y1={geometry.baselineY}
              x2={lineEndX}
              y2={geometry.baselineY}
              stroke={colors.textGhost}
              strokeWidth={1.25}
              strokeDasharray="3,3"
            />
            {lastPoint && (
              <Circle
                cx={lastPoint.x}
                cy={geometry.baselineY}
                r={1.75}
                fill={colors.textGhost}
              />
            )}
          </>
        )}
      </Svg>
    </View>
  );
};

export const TagSparkline = React.memo(TagSparklineInner);
