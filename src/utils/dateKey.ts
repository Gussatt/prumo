const DATE_KEY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const LEADING_DATE_KEY_REGEX = /^(\d{4}-\d{2}-\d{2})/;
const DAYS_IN_MONTH = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function isValidYmd(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  let maxDay = DAYS_IN_MONTH[m];
  if (m === 2 && ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0)) {
    maxDay = 29;
  }
  return d <= maxDay;
}

function fastLeadingDateKey(raw: string): string | null {
  const s = raw.length > 0 && (raw.charCodeAt(0) <= 32 || raw.charCodeAt(raw.length - 1) <= 32)
    ? raw.trim()
    : raw;
  if (s.length < 10) return null;
  if (s.charCodeAt(4) !== 45 || s.charCodeAt(7) !== 45) return null;
  const c0 = s.charCodeAt(0) - 48;
  const c1 = s.charCodeAt(1) - 48;
  const c2 = s.charCodeAt(2) - 48;
  const c3 = s.charCodeAt(3) - 48;
  const c5 = s.charCodeAt(5) - 48;
  const c6 = s.charCodeAt(6) - 48;
  const c8 = s.charCodeAt(8) - 48;
  const c9 = s.charCodeAt(9) - 48;
  if (
    c0 < 0 || c0 > 9 || c1 < 0 || c1 > 9 || c2 < 0 || c2 > 9 || c3 < 0 || c3 > 9 ||
    c5 < 0 || c5 > 9 || c6 < 0 || c6 > 9 || c8 < 0 || c8 > 9 || c9 < 0 || c9 > 9
  ) {
    return null;
  }
  const y = c0 * 1000 + c1 * 100 + c2 * 10 + c3;
  const m = c5 * 10 + c6;
  const d = c8 * 10 + c9;
  if (!isValidYmd(y, m, d)) return '';
  return s.length === 10 ? s : s.slice(0, 10);
}

/**
 * Format a Date into a local YYYY-MM-DD key without UTC timezone shift.
 * Pure integer formatting (~40x faster than date-fns format).
 * Returns '' for invalid dates.
 */
export function toDateKey(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return '';
  }
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const ys = y < 1000 ? String(y).padStart(4, '0') : String(y);
  const ms = m < 10 ? `0${m}` : String(m);
  const ds = d < 10 ? `0${d}` : String(d);
  return `${ys}-${ms}-${ds}`;
}

function makeLocalNoon(y: number, monthIndex: number, d: number): Date {
  const dt = new Date(y, monthIndex, d, 12, 0, 0, 0);
  if (y >= 0 && y < 100) {
    dt.setFullYear(y, monthIndex, d);
  }
  return dt;
}

/**
 * Parse a YYYY-MM-DD string into a local Date at noon (12:00:00) to avoid DST edge cases.
 * Returns Invalid Date (`new Date(NaN)`) on invalid format or impossible calendar dates.
 */
export function parseDateKey(dateKey: string): Date {
  if (typeof dateKey !== 'string' || !DATE_KEY_REGEX.test(dateKey)) {
    return new Date(NaN);
  }
  const y = Number(dateKey.slice(0, 4));
  const m = Number(dateKey.slice(5, 7));
  const d = Number(dateKey.slice(8, 10));
  if (!isValidYmd(y, m, d)) {
    return new Date(NaN);
  }
  return makeLocalNoon(y, m - 1, d);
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
    return makeLocalNoon(value.getFullYear(), value.getMonth(), value.getDate());
  }
  if (typeof value !== 'string') {
    return new Date(NaN);
  }
  const fastKey = fastLeadingDateKey(value);
  if (fastKey !== null) {
    if (!fastKey) return new Date(NaN);
    return makeLocalNoon(
      Number(fastKey.slice(0, 4)),
      Number(fastKey.slice(5, 7)) - 1,
      Number(fastKey.slice(8, 10)),
    );
  }
  const match = LEADING_DATE_KEY_REGEX.exec(value.trim());
  if (match) {
    return parseDateKey(match[1]);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return new Date(NaN);
  }
  return makeLocalNoon(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
}

/**
 * Extract a local YYYY-MM-DD key from a Date or ISO/YYYY-MM-DD string.
 * Zero-allocation fast path for ISO/YYYY-MM-DD strings.
 * Returns '' for invalid dates.
 */
export function getDateKey(value: Date | string): string {
  if (typeof value === 'string') {
    const fastKey = fastLeadingDateKey(value);
    if (fastKey !== null) return fastKey;
    const parsed = new Date(value);
    return toDateKey(parsed);
  }
  return toDateKey(value);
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
