import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, ScrollView, useWindowDimensions } from 'react-native';
import { HorizonteCell } from './HorizonteCell';
import type { MonthProjection } from '../../utils/projection';
import { useAppTheme } from '../../styles/theme';
import { buildDateKey } from '../../hooks/useDailyStatus';

interface Props {
  projections: MonthProjection[];
  checkedDates?: Set<string>;
  onToggleDay?: (dateKey: string) => void;
  onSelectDate?: (date: Date) => void;
  scrollToDateKey?: string | null;
  scrollRequestId?: number;
  highlightedDateKey?: string | null;
}

const MAX_DAYS = 31;

export const HorizonteGrid: React.FC<Props> = ({
  projections,
  checkedDates,
  onToggleDay,
  onSelectDate,
  scrollToDateKey,
  scrollRequestId = 0,
  highlightedDateKey,
}) => {
  const { colors } = useAppTheme();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const colWidth = isDesktop ? 136 : 126;
  const rowHeight = isDesktop ? 32 : 38;
  const headerHeight = isDesktop ? 34 : 42;
  const now = new Date();

  const horizontalScrollRef = useRef<ScrollView>(null);
  const verticalScrollRef = useRef<ScrollView>(null);

  useEffect(() => {
    if (!scrollToDateKey) return;

    let targetMonthIdx = -1;
    let targetDayIdx = -1;

    for (let m = 0; m < projections.length; m++) {
      const month = projections[m];
      for (let d = 0; d < month.days.length; d++) {
        const dayData = month.days[d];
        const key = dayData.dateKey || buildDateKey(month.year, month.month, dayData.day);
        if (key === scrollToDateKey) {
          targetMonthIdx = m;
          targetDayIdx = d;
          break;
        }
      }
      if (targetMonthIdx !== -1) break;
    }

    if (targetMonthIdx === -1 || targetDayIdx === -1) return;

    const targetX = Math.max(0, targetMonthIdx * colWidth - Math.max(0, (width - colWidth) / 2));
    const targetY = Math.max(0, targetDayIdx * rowHeight - rowHeight * 2);

    const rafId = requestAnimationFrame(() => {
      horizontalScrollRef.current?.scrollTo({ x: targetX, animated: true });
      verticalScrollRef.current?.scrollTo({ y: targetY, animated: true });
    });

    return () => cancelAnimationFrame(rafId);
  }, [scrollToDateKey, scrollRequestId, projections, colWidth, rowHeight, width]);

  return (
    <ScrollView
      ref={horizontalScrollRef}
      horizontal
      style={styles.horizontalScroll}
      showsHorizontalScrollIndicator={isDesktop}
    >
      <View>
        {/* Sticky Month Headers Row */}
        <View style={styles.headerRow}>
          {projections.map((month, idx) => {
            const isCurrentMonth = idx === 0;
            return (
              <View
                key={`${month.year}-${month.month}`}
                accessibilityRole="header"
                style={[
                  styles.headerCell,
                  {
                    width: colWidth,
                    height: headerHeight,
                    backgroundColor: isCurrentMonth ? colors.textPrimary : colors.surface,
                    borderBottomColor: colors.border,
                    borderRightColor: colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.headerText,
                    {
                      color: isCurrentMonth ? colors.bg : colors.textPrimary,
                    },
                  ]}
                >
                  {month.monthName}
                </Text>
              </View>
            );
          })}
        </View>

        {/* Single Synchronized Vertical ScrollView so days 1..31 stay aligned across all months */}
        <ScrollView
          ref={verticalScrollRef}
          style={styles.verticalScroll}
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.columnsRow}>
            {projections.map((month) => (
              <View
                key={`${month.year}-${month.month}`}
                style={[
                  styles.monthCol,
                  {
                    width: colWidth,
                    backgroundColor: colors.bg,
                    borderRightColor: colors.border,
                  },
                ]}
              >
                {Array.from({ length: MAX_DAYS }, (_, i) => {
                  const dayNum = i + 1;
                  const dayData = month.days[i];
                  if (dayData && dayData.day === dayNum) {
                    const dateKey =
                      dayData.dateKey || buildDateKey(month.year, month.month, dayData.day);
                    const isTodayCell =
                      month.year === now.getFullYear() &&
                      month.month === now.getMonth() &&
                      dayData.day === now.getDate();
                    const isHighlighted = Boolean(
                      highlightedDateKey && dateKey === highlightedDateKey,
                    );

                    return (
                      <View key={dateKey} style={styles.cellSlot}>
                        <HorizonteCell
                          day={dayData.day}
                          balance={dayData.balance}
                          isTodayCell={isTodayCell}
                          compact={isDesktop}
                          isChecked={checkedDates?.has(dateKey)}
                          onToggle={onToggleDay ? () => onToggleDay(dateKey) : undefined}
                          onPressBalance={
                            onSelectDate
                              ? () => onSelectDate(new Date(month.year, month.month, dayData.day, 12))
                              : undefined
                          }
                        />
                        {isHighlighted && (
                          <View
                            pointerEvents="none"
                            style={[
                              styles.highlightRing,
                              { borderColor: colors.textPrimary },
                            ]}
                          />
                        )}
                      </View>
                    );
                  }
                  return (
                    <View
                      key={`empty-${month.year}-${month.month}-${dayNum}`}
                      style={[
                        styles.emptyCell,
                        {
                          height: rowHeight,
                          borderBottomColor: colors.cellBorder,
                          backgroundColor: colors.surface,
                        },
                      ]}
                    />
                  );
                })}
              </View>
            ))}
          </View>
        </ScrollView>
      </View>
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  horizontalScroll: {
    flex: 1,
  },
  headerRow: {
    flexDirection: 'row',
  },
  headerCell: {
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 1,
    borderRightWidth: 1,
  },
  headerText: {
    fontWeight: '700',
    fontSize: 13,
  },
  verticalScroll: {
    flex: 1,
  },
  columnsRow: {
    flexDirection: 'row',
  },
  monthCol: {
    borderRightWidth: 1,
  },
  cellSlot: {
    position: 'relative',
    width: '100%',
  },
  highlightRing: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderWidth: 2,
    borderRadius: 3,
    zIndex: 2,
  },
  emptyCell: {
    borderBottomWidth: 1,
    opacity: 0.35,
  },
});
