import React from 'react';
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
}

const MAX_DAYS = 31;

export const HorizonteGrid: React.FC<Props> = ({
  projections,
  checkedDates,
  onToggleDay,
  onSelectDate,
}) => {
  const { colors } = useAppTheme();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const colWidth = isDesktop ? 136 : 126;
  const rowHeight = isDesktop ? 32 : 38;
  const headerHeight = isDesktop ? 34 : 42;
  const now = new Date();

  return (
    <ScrollView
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
        <ScrollView style={styles.verticalScroll} showsVerticalScrollIndicator={false}>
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
                    const dateKey = buildDateKey(month.year, month.month, dayData.day);
                    const isTodayCell =
                      month.year === now.getFullYear() &&
                      month.month === now.getMonth() &&
                      dayData.day === now.getDate();

                    return (
                      <HorizonteCell
                        key={dateKey}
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
  emptyCell: {
    borderBottomWidth: 1,
    opacity: 0.35,
  },
});
