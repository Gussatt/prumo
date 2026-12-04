import React, { useMemo, useState } from 'react';
import {
  Pressable,
  StyleProp,
  StyleSheet,
  Text,
  View,
  ViewStyle,
} from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';

export interface CalendarPickerProps {
  selectedDate: Date;
  onSelectDate: (date: Date) => void;
  minDate?: Date;
  maxDate?: Date;
  style?: StyleProp<ViewStyle>;
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * Reusable, accessible, theme-aware month calendar grid.
 */
export const CalendarPicker: React.FC<CalendarPickerProps> = ({
  selectedDate,
  onSelectDate,
  minDate,
  maxDate,
  style,
}) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const locale = language === 'pt' ? 'pt-BR' : 'en-US';

  const selectedTime = selectedDate.getTime();
  const [prevSelectedTime, setPrevSelectedTime] = useState(selectedTime);
  const [displayYear, setDisplayYear] = useState(selectedDate.getFullYear());
  const [displayMonth, setDisplayMonth] = useState(selectedDate.getMonth());

  if (!Object.is(selectedTime, prevSelectedTime)) {
    setPrevSelectedTime(selectedTime);
    setDisplayYear(selectedDate.getFullYear());
    setDisplayMonth(selectedDate.getMonth());
  }

  const today = useMemo(() => new Date(), []);
  const minDayTs = minDate ? startOfDay(minDate) : null;
  const maxDayTs = maxDate ? startOfDay(maxDate) : null;

  const weekdayLabels = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' });
    // 2024-01-07 is a Sunday
    return Array.from({ length: 7 }, (_, i) => {
      const label = fmt.format(new Date(2024, 0, 7 + i)).replace(/\.$/, '');
      return label.charAt(0).toUpperCase() + label.slice(1, 3);
    });
  }, [locale]);

  const monthTitle = useMemo(() => {
    const raw = new Intl.DateTimeFormat(locale, {
      month: 'long',
      year: 'numeric',
    }).format(new Date(displayYear, displayMonth, 1));
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }, [locale, displayYear, displayMonth]);

  const fullDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'full' }),
    [locale],
  );

  const canGoPrev = useMemo(() => {
    if (minDayTs === null) return true;
    const prevMonthLastDay = new Date(displayYear, displayMonth, 0).getTime();
    return prevMonthLastDay >= minDayTs;
  }, [displayYear, displayMonth, minDayTs]);

  const canGoNext = useMemo(() => {
    if (maxDayTs === null) return true;
    const nextMonthFirstDay = new Date(displayYear, displayMonth + 1, 1).getTime();
    return nextMonthFirstDay <= maxDayTs;
  }, [displayYear, displayMonth, maxDayTs]);

  const handlePrevMonth = () => {
    if (!canGoPrev) return;
    if (displayMonth === 0) {
      setDisplayMonth(11);
      setDisplayYear((y) => y - 1);
    } else {
      setDisplayMonth((m) => m - 1);
    }
  };

  const handleNextMonth = () => {
    if (!canGoNext) return;
    if (displayMonth === 11) {
      setDisplayMonth(0);
      setDisplayYear((y) => y + 1);
    } else {
      setDisplayMonth((m) => m + 1);
    }
  };

  const firstWeekday = new Date(displayYear, displayMonth, 1).getDay();
  const daysInMonth = new Date(displayYear, displayMonth + 1, 0).getDate();

  const cells: Array<{ key: string; day: number | null }> = [];
  for (let i = 0; i < firstWeekday; i++) {
    cells.push({ key: `empty-${i}`, day: null });
  }
  for (let day = 1; day <= daysInMonth; day++) {
    cells.push({ key: `day-${displayYear}-${displayMonth}-${day}`, day });
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: colors.cardBg,
          borderColor: colors.border,
        },
        style,
      ]}
    >
      <View style={styles.header}>
        <Pressable
          onPress={handlePrevMonth}
          disabled={!canGoPrev}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('calendar.prev_month')}
          accessibilityState={{ disabled: !canGoPrev }}
          style={({ pressed }) => [
            styles.navBtn,
            {
              backgroundColor: colors.surface,
              opacity: !canGoPrev ? 0.35 : pressed ? 0.75 : 1,
            },
          ]}
        >
          <ChevronLeft size={18} color={colors.textPrimary} />
        </Pressable>

        <Text
          style={[styles.monthTitle, { color: colors.textPrimary }]}
          accessibilityRole="header"
        >
          {monthTitle}
        </Text>

        <Pressable
          onPress={handleNextMonth}
          disabled={!canGoNext}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('calendar.next_month')}
          accessibilityState={{ disabled: !canGoNext }}
          style={({ pressed }) => [
            styles.navBtn,
            {
              backgroundColor: colors.surface,
              opacity: !canGoNext ? 0.35 : pressed ? 0.75 : 1,
            },
          ]}
        >
          <ChevronRight size={18} color={colors.textPrimary} />
        </Pressable>
      </View>

      <View style={styles.weekdayRow}>
        {weekdayLabels.map((label, idx) => (
          <View key={idx} style={styles.weekdayCell}>
            <Text style={[styles.weekdayText, { color: colors.textMuted }]}>
              {label}
            </Text>
          </View>
        ))}
      </View>

      <View style={styles.grid}>
        {cells.map((cell) => {
          if (cell.day === null) {
            return <View key={cell.key} style={styles.dayCellWrapper} />;
          }

          const cellDate = new Date(displayYear, displayMonth, cell.day);
          const cellTs = cellDate.getTime();
          const isSelected = isSameDay(cellDate, selectedDate);
          const isToday = isSameDay(cellDate, today);
          const isDisabled =
            (minDayTs !== null && cellTs < minDayTs) ||
            (maxDayTs !== null && cellTs > maxDayTs);

          return (
            <View key={cell.key} style={styles.dayCellWrapper}>
              <Pressable
                onPress={() => onSelectDate(cellDate)}
                disabled={isDisabled}
                accessibilityRole="button"
                accessibilityLabel={fullDateFormatter.format(cellDate)}
                accessibilityState={{
                  selected: isSelected,
                  disabled: isDisabled,
                }}
                style={({ pressed }) => [
                  styles.dayCell,
                  isSelected && { backgroundColor: colors.brand },
                  !isSelected &&
                    isToday && {
                      backgroundColor: colors.brandSoft,
                      borderWidth: 1,
                      borderColor: colors.brand,
                    },
                  isDisabled && { opacity: 0.35 },
                  !isSelected && !isDisabled && pressed && { backgroundColor: colors.surface },
                ]}
              >
                <Text
                  style={[
                    styles.dayText,
                    { color: colors.textPrimary },
                    !isSelected && isToday && { color: colors.brandText, fontWeight: '700' },
                    isSelected && { color: colors.brandOn, fontWeight: '700' },
                  ]}
                >
                  {cell.day}
                </Text>
              </Pressable>
            </View>
          );
        })}
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  navBtn: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  weekdayRow: {
    flexDirection: 'row',
    marginBottom: 6,
  },
  weekdayCell: {
    width: '14.2857%',
    alignItems: 'center',
    paddingVertical: 4,
  },
  weekdayText: {
    fontSize: 11,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  dayCellWrapper: {
    width: '14.2857%',
    aspectRatio: 1,
    padding: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayCell: {
    width: '100%',
    height: '100%',
    maxWidth: 38,
    maxHeight: 38,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dayText: {
    fontSize: 14,
    fontWeight: '500',
  },
});
