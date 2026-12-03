import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale/pt-BR';
import { enUS } from 'date-fns/locale/en-US';
import type { Language } from '../context/translations';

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
  const locale = language === 'en' ? 'en-US' : 'pt-BR';
  const formatted = Math.abs(num).toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const sign = num < 0 ? '-' : '';
  return `${sign}R$ ${formatted}`;
}

export function formatAmountDigits(value: number, language: Language = 'pt'): string {
  const num = normalizeDisplayNumber(value);
  const locale = language === 'en' ? 'en-US' : 'pt-BR';
  return num.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatCompactBalance(value: number, language: Language = 'pt'): string {
  const num = normalizeDisplayNumber(value);
  const locale = language === 'en' ? 'en-US' : 'pt-BR';
  if (Math.abs(num) >= 1000) {
    const k = num / 1000;
    return `${k.toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: 1 })}K`;
  }
  return num.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function formatMonthShort(date: Date, language: Language = 'pt'): string {
  const raw = format(date, 'MMM/yy', { locale: getDateLocale(language) }).replace('.', '');
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function formatMonthLong(date: Date, language: Language = 'pt'): string {
  const raw = format(date, 'MMMM', { locale: getDateLocale(language) });
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}
