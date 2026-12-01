import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { HorizonteCell } from './HorizonteCell';
import type { MonthProjection } from '../../utils/projection';
import { useAppTheme } from '../../styles/theme';
import { buildDateKey } from '../../hooks/useDailyStatus';

interface Props {
  projections: MonthProjection[];
  checkedDates?: Set<string>;
  onToggleDay?: (dateKey: string) => void;
}

const MAX_DAYS = 31;
const COL_WIDTH = 126;

export const HorizonteGrid: React.FC<Props> = ({ projections, checkedDates, onToggleDay }) => {
  const { colors, isDark } = useAppTheme();

  return (
    <ScrollView horizontal style={styles.horizontalScroll} showsHorizontalScrollIndicator={false}>
      <View>
        {/* Sticky Month Headers Row */}
        <View style={styles.headerRow}>
          {projections.map((month, idx) => {
            const isCurrentMonth = idx === 0;
            return (
              <View
                key={`${month.year}-${month.month}`}
                style={[
                  styles.headerCell,
                  {
                    backgroundColor: isCurrentMonth
                      ? isDark
                        ? '#fff'
                        : '#1a1a1a'
                      : colors.surface,
                    borderBottomColor: colors.border,
                    borderRightColor: colors.border,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.headerText,
                    {
                      color: isCurrentMonth
                        ? isDark
                          ? '#000'
                          : '#fff'
                        : colors.textPrimary,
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
                  { backgroundColor: colors.bg, borderRightColor: colors.border },
                ]}
              >
                {Array.from({ length: MAX_DAYS }, (_, i) => {
                  const dayNum = i + 1;
                  const dayData = month.days[i];
                  if (dayData && dayData.day === dayNum) {
                    const dateKey = buildDateKey(month.year, month.month, dayData.day);
                    return (
                      <HorizonteCell
                        key={dateKey}
                        day={dayData.day}
                        balance={dayData.balance}
                        isChecked={checkedDates?.has(dateKey)}
                        onToggle={onToggleDay ? () => onToggleDay(dateKey) : undefined}
                      />
                    );
                  }
                  return (
                    <View
                      key={`empty-${month.year}-${month.month}-${dayNum}`}
                      style={[styles.emptyCell, { borderBottomColor: colors.border }]}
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
    width: COL_WIDTH,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderBottomWidth: 1,
    borderRightWidth: 1,
  },
  headerText: {
    fontWeight: 'bold',
    fontSize: 14,
  },
  verticalScroll: {
    flex: 1,
  },
  columnsRow: {
    flexDirection: 'row',
  },
  monthCol: {
    width: COL_WIDTH,
    borderRightWidth: 1,
  },
  emptyCell: {
    height: 38,
    borderBottomWidth: 1,
    opacity: 0.12,
  },
});
