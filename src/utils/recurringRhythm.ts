import { parseDateKey, toDateKey } from './dateKey';
import type { RecurringFrequency } from './recurringHub';

export interface RecurringRhythmRuleInput {
  baseDateKey?: string | null;
  nextDueDateKey?: string | null;
  recurringFrequency?: RecurringFrequency | string | null;
  deletedAt?: string | null;
}

export interface RecurringRhythmDetectedInput {
  typicalDayOfMonth?: number | null;
  nextExpectedDateYmd?: string | null;
  deletedAt?: string | null;
}

export interface RecurringRhythmDay {
  day: number;
  activeCount: number;
  detectedCount: number;
  totalCount: number;
}

export interface RecurringMonthRhythmResult {
  year: number;
  month: number;
  daysInMonth: number;
  todayDay: number;
  days: RecurringRhythmDay[];
  activeDaysCount: number;
  peakDays: number[];
}

export interface BuildRecurringMonthRhythmInput {
  rules?: readonly RecurringRhythmRuleInput[] | null;
  detectedBills?: readonly RecurringRhythmDetectedInput[] | null;
  referenceDateKey?: string | null;
}

function getDaysInMonth(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

function clampDay(rawDay: number, daysInMonth: number): number | null {
  if (!Number.isFinite(rawDay)) return null;
  const truncated = Math.trunc(rawDay);
  if (truncated < 1) return null;
  return truncated > daysInMonth ? daysInMonth : truncated;
}

function resolveReferenceDate(referenceDateKey?: string | null): Date {
  if (typeof referenceDateKey === 'string' && referenceDateKey.length > 0) {
    const parsed = parseDateKey(referenceDateKey);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  const todayKey = toDateKey(new Date());
  const parsedToday = parseDateKey(todayKey);
  return Number.isNaN(parsedToday.getTime()) ? new Date() : parsedToday;
}

function resolveValidDate(primary?: string | null, secondary?: string | null): Date | null {
  if (typeof primary === 'string' && primary.length > 0) {
    const parsed = parseDateKey(primary);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  if (typeof secondary === 'string' && secondary.length > 0) {
    const parsed = parseDateKey(secondary);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return null;
}

/**
 * Build a timezone-safe month-day rhythm distribution combining active recurring
 * rules and smart-detected bills for the month of `referenceDateKey`.
 * Day-31 (or > daysInMonth) entries clamp safely to `daysInMonth`.
 */
export function buildRecurringMonthRhythm(
  input: BuildRecurringMonthRhythmInput = {},
): RecurringMonthRhythmResult {
  const refDate = resolveReferenceDate(input.referenceDateKey);
  const year = refDate.getFullYear();
  const month = refDate.getMonth() + 1;
  const daysInMonth = getDaysInMonth(year, month);
  const todayDay = clampDay(refDate.getDate(), daysInMonth) ?? 1;

  const days: RecurringRhythmDay[] = Array.from({ length: daysInMonth }, (_, idx) => ({
    day: idx + 1,
    activeCount: 0,
    detectedCount: 0,
    totalCount: 0,
  }));

  const safeRules = Array.isArray(input.rules) ? input.rules : [];
  for (const rule of safeRules) {
    if (!rule || rule.deletedAt) continue;
    const freq = rule.recurringFrequency ?? 'monthly';

    if (freq === 'daily') {
      for (let i = 0; i < daysInMonth; i++) {
        days[i].activeCount += 1;
      }
      continue;
    }

    const anchor = resolveValidDate(rule.baseDateKey, rule.nextDueDateKey);
    if (!anchor) continue;

    if (freq === 'weekly') {
      const targetDow = anchor.getDay();
      for (let d = 1; d <= daysInMonth; d++) {
        const localNoon = new Date(year, month - 1, d, 12, 0, 0, 0);
        if (year >= 0 && year < 100) {
          localNoon.setFullYear(year, month - 1, d);
        }
        if (localNoon.getDay() === targetDow) {
          days[d - 1].activeCount += 1;
        }
      }
      continue;
    }

    if (freq === 'yearly') {
      if (anchor.getMonth() + 1 !== month) continue;
      const clamped = clampDay(anchor.getDate(), daysInMonth);
      if (clamped !== null) {
        days[clamped - 1].activeCount += 1;
      }
      continue;
    }

    const clamped = clampDay(anchor.getDate(), daysInMonth);
    if (clamped !== null) {
      days[clamped - 1].activeCount += 1;
    }
  }

  const safeDetected = Array.isArray(input.detectedBills) ? input.detectedBills : [];
  for (const bill of safeDetected) {
    if (!bill || bill.deletedAt) continue;
    let dayNum: number | null = null;
    if (typeof bill.typicalDayOfMonth === 'number') {
      dayNum = clampDay(bill.typicalDayOfMonth, daysInMonth);
    }
    if (dayNum === null && typeof bill.nextExpectedDateYmd === 'string') {
      const parsed = parseDateKey(bill.nextExpectedDateYmd);
      if (!Number.isNaN(parsed.getTime())) {
        dayNum = clampDay(parsed.getDate(), daysInMonth);
      }
    }
    if (dayNum !== null) {
      days[dayNum - 1].detectedCount += 1;
    }
  }

  let activeDaysCount = 0;
  let maxTotal = 0;
  for (const entry of days) {
    entry.totalCount = entry.activeCount + entry.detectedCount;
    if (entry.totalCount > 0) {
      activeDaysCount += 1;
      if (entry.totalCount > maxTotal) {
        maxTotal = entry.totalCount;
      }
    }
  }

  const peakDays =
    maxTotal > 0 ? days.filter((entry) => entry.totalCount === maxTotal).map((entry) => entry.day) : [];

  return {
    year,
    month,
    daysInMonth,
    todayDay,
    days,
    activeDaysCount,
    peakDays,
  };
}
