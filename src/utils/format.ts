import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { enUS } from 'date-fns/locale/en-US';
import type { Language } from '../context/translations';

export const MASKED_CURRENCY = 'R$ •••••';

const NUMBER_FMT_2: Record<Language, Intl.NumberFormat> = {
  pt: new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  en: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
};

const NUMBER_FMT_1: Record<Language, Intl.NumberFormat> = {
  pt: new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 1 }),
  en: new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 1 }),
};

export function getDateLocale(language: Language) {
  return language === 'en' ? enUS : ptBR;
}

function normalizeDisplayNumber(value: number): number {
  const raw = Number(value);
  const finite = Number.isFinite(raw) ? raw : 0;
  return Math.abs(finite) < 0.005 ? 0 : finite;
}

export function formatCurrency(value: number, language: Language = 'pt'): string {
  const num = normalizeDisplayNumber(value);
  const formatted = NUMBER_FMT_2[language === 'en' ? 'en' : 'pt'].format(Math.abs(num));
  const sign = num < 0 ? '-' : '';
  return `${sign}R$ ${formatted}`;
}

export function maskMoneyText(formatted: string, hidden: boolean): string {
  return hidden ? MASKED_CURRENCY : formatted;
}

export function formatAmountDigits(value: number, language: Language = 'pt'): string {
  const num = normalizeDisplayNumber(value);
  return NUMBER_FMT_2[language === 'en' ? 'en' : 'pt'].format(num);
}

export function formatCompactBalance(value: number, language: Language = 'pt'): string {
  const num = normalizeDisplayNumber(value);
  const langKey: Language = language === 'en' ? 'en' : 'pt';
  if (Math.abs(num) >= 1000) {
    const k = num / 1000;
    return `${NUMBER_FMT_1[langKey].format(k)}K`;
  }
  return NUMBER_FMT_2[langKey].format(num);
}

export function formatMonthShort(date: Date, language: Language = 'pt'): string {
  const raw = format(date, 'MMM/yy', { locale: getDateLocale(language) }).replace('.', '');
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function formatMonthLong(date: Date, language: Language = 'pt'): string {
  const raw = format(date, 'MMMM', { locale: getDateLocale(language) });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}
