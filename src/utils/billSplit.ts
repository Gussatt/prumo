import type { Language } from '../context/translations';
import { formatCurrency } from './format';

export type BillSplitMode = 'equal' | 'custom_amount' | 'custom_percent';

export type BillSplitErrorCode =
  | 'invalid_total'
  | 'invalid_people_count'
  | 'invalid_custom_amount'
  | 'custom_amount_exceeds_total'
  | 'invalid_percent'
  | null;

export interface BillSplitInput {
  total: number;
  mode: BillSplitMode;
  peopleCount?: number;
  userAbsorbsRemainder?: boolean;
  customAmount?: number;
  customPercent?: number | string;
}

export interface BillSplitResult {
  valid: boolean;
  errorCode: BillSplitErrorCode;
  mode: BillSplitMode;
  totalAmount: number;
  userShare: number;
  othersTotal: number;
  perOtherShare: number;
  peopleCount: number;
  remainderCents: number;
  shares: number[];
}

export const MIN_SPLIT_PEOPLE = 2;
export const MAX_SPLIT_PEOPLE = 50;

export function parseSplitPercent(raw: number | string | undefined | null): number | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? raw : null;
  }
  const trimmed = raw.trim().replace(/\s*%$/, '').trim();
  if (!trimmed) return null;
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(trimmed)) {
    return null;
  }
  const normalized = trimmed.replace(',', '.');
  const num = Number(normalized);
  return Number.isFinite(num) ? num : null;
}

export function calculateBillSplit(input: BillSplitInput): BillSplitResult {
  const { mode } = input;
  const rawTotalCents =
    typeof input.total === 'number' && Number.isFinite(input.total)
      ? Math.round(input.total * 100)
      : Number.NaN;
  const isTotalValid = Number.isSafeInteger(rawTotalCents) && rawTotalCents > 0;
  const totalCents = isTotalValid ? rawTotalCents : 0;
  const totalAmount = totalCents / 100;
  const userAbsorbsRemainder = input.userAbsorbsRemainder ?? true;

  const rawPeople = input.peopleCount ?? MIN_SPLIT_PEOPLE;
  const isPeopleValid =
    Number.isFinite(rawPeople) &&
    Number.isInteger(rawPeople) &&
    rawPeople >= MIN_SPLIT_PEOPLE &&
    rawPeople <= MAX_SPLIT_PEOPLE;
  const clampedPeople = Number.isFinite(rawPeople)
    ? Math.min(MAX_SPLIT_PEOPLE, Math.max(MIN_SPLIT_PEOPLE, Math.trunc(rawPeople)))
    : MIN_SPLIT_PEOPLE;

  if (!isTotalValid) {
    return {
      valid: false,
      errorCode: 'invalid_total',
      mode,
      totalAmount: 0,
      userShare: 0,
      othersTotal: 0,
      perOtherShare: 0,
      peopleCount: mode === 'equal' ? clampedPeople : MIN_SPLIT_PEOPLE,
      remainderCents: 0,
      shares: [],
    };
  }

  if (mode === 'equal') {
    const baseCents = Math.floor(totalCents / clampedPeople);
    const remainderCents = totalCents - baseCents * clampedPeople;
    const sharesCents = Array.from(
      { length: clampedPeople },
      (_, i) => baseCents + (i < remainderCents ? 1 : 0)
    );
    const userShareCents = userAbsorbsRemainder ? sharesCents[0] : baseCents;
    const othersTotalCents = totalCents - userShareCents;
    const perOtherShare = Math.round(othersTotalCents / (clampedPeople - 1)) / 100;

    return {
      valid: isPeopleValid,
      errorCode: isPeopleValid ? null : 'invalid_people_count',
      mode,
      totalAmount,
      userShare: userShareCents / 100,
      othersTotal: othersTotalCents / 100,
      perOtherShare,
      peopleCount: clampedPeople,
      remainderCents,
      shares: sharesCents.map((c) => c / 100),
    };
  }

  if (mode === 'custom_amount') {
    const rawCustom = input.customAmount ?? 0;
    const customAmountCents =
      typeof rawCustom === 'number' && Number.isFinite(rawCustom)
        ? Math.round(rawCustom * 100)
        : Number.NaN;

    if (!Number.isSafeInteger(customAmountCents) || customAmountCents <= 0) {
      return {
        valid: false,
        errorCode: 'invalid_custom_amount',
        mode,
        totalAmount,
        userShare: 0,
        othersTotal: totalAmount,
        perOtherShare: totalAmount,
        peopleCount: MIN_SPLIT_PEOPLE,
        remainderCents: 0,
        shares: [],
      };
    }

    if (customAmountCents > totalCents) {
      return {
        valid: false,
        errorCode: 'custom_amount_exceeds_total',
        mode,
        totalAmount,
        userShare: customAmountCents / 100,
        othersTotal: 0,
        perOtherShare: 0,
        peopleCount: MIN_SPLIT_PEOPLE,
        remainderCents: 0,
        shares: [],
      };
    }

    const userShareCents = customAmountCents;
    const othersTotalCents = totalCents - userShareCents;

    return {
      valid: true,
      errorCode: null,
      mode,
      totalAmount,
      userShare: userShareCents / 100,
      othersTotal: othersTotalCents / 100,
      perOtherShare: othersTotalCents / 100,
      peopleCount: MIN_SPLIT_PEOPLE,
      remainderCents: 0,
      shares: [userShareCents / 100, othersTotalCents / 100],
    };
  }

  // custom_percent
  const parsedPercent = parseSplitPercent(input.customPercent);
  if (parsedPercent === null || !Number.isFinite(parsedPercent) || parsedPercent <= 0 || parsedPercent > 100) {
    return {
      valid: false,
      errorCode: 'invalid_percent',
      mode,
      totalAmount,
      userShare: 0,
      othersTotal: totalAmount,
      perOtherShare: totalAmount,
      peopleCount: MIN_SPLIT_PEOPLE,
      remainderCents: 0,
      shares: [],
    };
  }

  const scaledPercent = totalCents * parsedPercent;
  const rawUserShareCents =
    Number.isFinite(scaledPercent) && scaledPercent <= Number.MAX_SAFE_INTEGER
      ? Math.round(scaledPercent / 100)
      : Math.round((totalCents / 100) * parsedPercent);
  const userShareCents = Math.min(totalCents, Math.max(0, rawUserShareCents));
  const othersTotalCents = totalCents - userShareCents;

  return {
    valid: true,
    errorCode: null,
    mode,
    totalAmount,
    userShare: userShareCents / 100,
    othersTotal: othersTotalCents / 100,
    perOtherShare: othersTotalCents / 100,
    peopleCount: MIN_SPLIT_PEOPLE,
    remainderCents: 0,
    shares: [userShareCents / 100, othersTotalCents / 100],
  };
}

export interface FormatSplitNoteParams {
  mode: BillSplitMode;
  totalAmount: number;
  language?: Language;
  peopleCount?: number;
  percent?: number | string;
}

export function formatSplitPercent(
  percent: number | string | undefined,
  language: Language = 'pt'
): string {
  const parsed = parseSplitPercent(percent);
  const safe = parsed !== null && Number.isFinite(parsed) ? parsed : 0;
  const rounded = Number(safe.toFixed(2));
  const raw = String(rounded);
  return language === 'pt' ? `${raw.replace('.', ',')}%` : `${raw}%`;
}

export function formatSplitNote(params: FormatSplitNoteParams): string {
  const language: Language = params.language === 'en' ? 'en' : 'pt';
  const totalFormatted = formatCurrency(params.totalAmount, language);
  const prefix = language === 'pt' ? 'div.' : 'split';

  if (params.mode === 'equal') {
    const people = Number.isFinite(params.peopleCount)
      ? Math.min(MAX_SPLIT_PEOPLE, Math.max(MIN_SPLIT_PEOPLE, Math.trunc(params.peopleCount!)))
      : MIN_SPLIT_PEOPLE;
    return language === 'pt'
      ? `[${prefix} 1/${people} de ${totalFormatted}]`
      : `[${prefix} 1/${people} of ${totalFormatted}]`;
  }

  if (params.mode === 'custom_percent') {
    const pct = formatSplitPercent(params.percent, language);
    return language === 'pt'
      ? `[${prefix} ${pct} de ${totalFormatted}]`
      : `[${prefix} ${pct} of ${totalFormatted}]`;
  }

  return `[${prefix} ${totalFormatted}]`;
}

const SPLIT_NOTE_REGEX =
  /\s*\[(?:div\.|split)\s+(?:(?:\d+\/\d+|\d+(?:[.,]\d+)?%)\s+(?:de|of)\s+[^\]\n]+|[^\]\n]*R\$\s*\d[^\]\n]*)\]\s*/gi;

export function stripSplitNote(description: string): string {
  return (description || '').replace(SPLIT_NOTE_REGEX, ' ').trim();
}

export function applySplitNote(description: string, note: string): string {
  const cleanDesc = stripSplitNote(description);
  const cleanNote = (note || '').trim();
  if (!cleanNote) return cleanDesc;
  return cleanDesc ? `${cleanDesc} ${cleanNote}` : cleanNote;
}
