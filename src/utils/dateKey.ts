import { format } from 'date-fns';

/**
 * Format a Date into a local YYYY-MM-DD key without UTC timezone shift.
 */
export function toDateKey(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

/**
 * Parse a YYYY-MM-DD string into a local Date at noon (12:00:00) to avoid DST edge cases.
 */
export function parseDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
}

/**
 * Normalize a Date or ISO/YYYY-MM-DD string into a local Date at noon.
 */
export function toLocalNoonDate(value: Date | string): Date {
  if (value instanceof Date) {
    return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12, 0, 0, 0);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return parseDateKey(value);
  }
  const parsed = new Date(value);
  return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate(), 12, 0, 0, 0);
}

/**
 * Extract a local YYYY-MM-DD key from a Date or ISO/YYYY-MM-DD string.
 */
export function getDateKey(value: Date | string): string {
  return toDateKey(toLocalNoonDate(value));
}
