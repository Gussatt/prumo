import type { CreditCard, Tag, Transaction } from '../db/db';
import type { KeywordEntry } from './autoTag';
import { calculateInstallmentPreview } from './installments';
import { interpolate } from './interpolate';
import { parseQuickTextPurchase, resolveTagAndCard } from './telegramReceipt';

export interface QuickAddPreview {
  amount: number;
  description: string;
  dateYmd: string;
  type: Transaction['type'];
  tagId: string | null;
  tagName: string | null;
  tagColor: string | null;
  cardId: string | null;
  cardName: string | null;
  cardColor: string | null;
  installments: number | null;
  perInstallmentAmount: number | null;
}

export interface ParseCommandPaletteQuickAddParams {
  query: string;
  todayYmd: string;
  tags: Pick<Tag, 'id' | 'name' | 'color'>[];
  tagKeywords: KeywordEntry[];
  creditCards: Pick<CreditCard, 'id' | 'name' | 'color'>[];
}

export function parseCommandPaletteQuickAdd(
  params: ParseCommandPaletteQuickAddParams,
): QuickAddPreview | null {
  const todayYmd = params.todayYmd.trim();
  if (!todayYmd) return null;

  const parsed = parseQuickTextPurchase(params.query, {
    todayYmd,
    defaultType: 'daily',
  });
  if (!parsed) return null;

  const resolved = resolveTagAndCard(parsed, {
    tags: params.tags,
    tagKeywords: params.tagKeywords,
    creditCards: params.creditCards,
  });

  const matchedTag = resolved.tagId
    ? params.tags.find((tag) => tag.id === resolved.tagId) ?? null
    : null;
  const matchedCard = resolved.cardId
    ? params.creditCards.find((card) => card.id === resolved.cardId) ?? null
    : null;

  const installments =
    parsed.installments !== null && parsed.installments !== undefined && parsed.installments >= 2
      ? parsed.installments
      : null;

  const perInstallmentAmount = installments
    ? calculateInstallmentPreview(parsed.amount, installments, 'total').perInstallment
    : null;

  return {
    amount: parsed.amount,
    description: parsed.description,
    dateYmd: parsed.date,
    type: resolved.resolvedType,
    tagId: resolved.tagId,
    tagName: resolved.tagName,
    tagColor: matchedTag?.color ?? null,
    cardId: resolved.cardId,
    cardName: resolved.cardName,
    cardColor: matchedCard?.color ?? null,
    installments,
    perInstallmentAmount,
  };
}

export interface FormatQuickAddToastParams {
  templateSingle: string;
  templateInstallments: string;
  description: string;
  formattedAmount: string;
  installments: number | null;
  tagName: string | null;
}

export function formatQuickAddToastMessage(params: FormatQuickAddToastParams): string {
  const hasInstallments = params.installments !== null && params.installments >= 2;
  const base = hasInstallments
    ? interpolate(params.templateInstallments, {
        count: params.installments!,
        description: params.description,
        amount: params.formattedAmount,
      })
    : interpolate(params.templateSingle, {
        description: params.description,
        amount: params.formattedAmount,
      });

  const cleanTag = params.tagName?.trim();
  return cleanTag ? `${base} · ${cleanTag}` : base;
}
