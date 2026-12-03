import { format } from 'date-fns';

const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const LEADING_DATE_KEY_REGEX = /^(\d{4}-\d{2}-\d{2})/;

/**
 * Format a Date into a local YYYY-MM-DD key without UTC timezone shift.
 * Returns '' for invalid dates.
 */
export function toDateKey(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return '';
  }
  return format(date, 'yyyy-MM-dd');
}

/**
 * Parse a YYYY-MM-DD string into a local Date at noon (12:00:00) to avoid DST edge cases.
 * Returns Invalid Date (`new Date(NaN)`) on invalid format or impossible calendar dates.
 */
export function parseDateKey(dateKey: string): Date {
  if (typeof dateKey !== 'string' || !DATE_KEY_REGEX.test(dateKey)) {
    return new Date(NaN);
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  const parsed = new Date(y, m - 1, d, 12, 0, 0, 0);
  if (
    parsed.getFullYear() !== y ||
    parsed.getMonth() !== m - 1 ||
    parsed.getDate() !== d
  ) {
    return new Date(NaN);
  }
  return parsed;
}

/**
 * Normalize a Date or ISO/YYYY-MM-DD string into a local Date at noon.
 * Strings starting with YYYY-MM-DD (including '...T00:00:00.000Z') parse the leading
 * calendar date directly into local noon without UTC offset shifting.
 */
export function toLocalNoonDate(value: Date | string): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      return new Date(NaN);
    }
    return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12, 0, 0, 0);
  }
  if (typeof value !== 'string') {
    return new Date(NaN);
  }
  const match = LEADING_DATE_KEY_REGEX.exec(value.trim());
  if (match) {
    return parseDateKey(match[1]);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return new Date(NaN);
  }
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 12, 0, 0, 0);
}

/**
 * Extract a local YYYY-MM-DD key from a Date or ISO/YYYY-MM-DD string.
 * Returns '' for invalid dates.
 */
export function getDateKey(value: Date | string): string {
  return toDateKey(toLocalNoonDate(value));
}

/**
 * Canonical local YYYY-MM-DD serializer without UTC timezone shifting.
 */
export function toLocalDateString(value: Date | string): string {
  return getDateKey(value);
}

/**
 * Canonical ISO-like timestamp anchored at noon for the local calendar date
 * (`YYYY-MM-DDT12:00:00.000Z`), preserving the local YYYY-MM-DD prefix across timezones.
 * Returns '' for invalid dates.
 */
export function toLocalNoonIso(value: Date | string): string {
  const key = getDateKey(value);
  return key ? `${key}T12:00:00.000Z` : '';
}
