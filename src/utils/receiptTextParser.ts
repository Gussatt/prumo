import type { KeywordEntry } from './autoTag';
import {
  parseAiReceiptResponse,
  parseFlexibleAmount,
  parseQuickTextPurchase,
  resolveTagAndCard,
  type ExtractedPurchaseItem,
  type TelegramTransactionType,
} from './telegramReceipt';

export interface ParsedReceiptCandidate {
  amount: number;
  description: string;
  dateYmd: string;
  type: TelegramTransactionType;
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  installments: number | null;
}

export interface ReceiptParseContext {
  todayYmd: string;
  defaultType: TelegramTransactionType;
  tags: { id: string; name: string }[];
  tagKeywords: KeywordEntry[];
  creditCards: { id: string; name: string }[];
}

function extractBrazilianDateYmd(text: string): string | null {
  const match = text.match(/\b(\d{2})\/(\d{2})\/(\d{4})\b/);
  if (!match) return null;
  const [, dd, mm, yyyy] = match;
  const y = Number(yyyy);
  const m = Number(mm);
  const d = Number(dd);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${yyyy}-${mm}-${dd}`;
}

function cleanMerchantName(raw: string): string {
  return raw
    .replace(/\b(?:em|no dia|dia)\s+\d{2}\/\d{2}\/\d{4}\b.*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '')
    .trim()
    .slice(0, 100);
}

function parseBankNotificationText(
  text: string,
  ctx: ReceiptParseContext,
): ExtractedPurchaseItem | null {
  const compact = text.replace(/\s+/g, ' ').trim();
  const amountMatch = compact.match(
    /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
  );
  if (!amountMatch) return null;

  const amount = parseFlexibleAmount(amountMatch[1]);
  if (amount === null) return null;

  const lower = compact
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

  let type: TelegramTransactionType = ctx.defaultType;
  if (
    lower.includes('recebeu') ||
    lower.includes('pix recebido') ||
    lower.includes('deposito recebido') ||
    lower.includes('transferencia recebida') ||
    lower.includes('reembolso')
  ) {
    type = 'income';
  } else if (
    lower.includes('cartao') ||
    lower.includes('credito') ||
    lower.includes('fatura') ||
    lower.includes('compra aprovada')
  ) {
    type = 'credit';
  } else if (lower.includes('boleto') || lower.includes('conta paga')) {
    type = 'expense';
  } else if (lower.includes('caixinha') || lower.includes('poupanca') || lower.includes('cdb')) {
    type = 'savings';
  }

  let installments: number | null = null;
  const instMatch = lower.match(/\b(\d{1,2})x\b/);
  if (instMatch) {
    const parsed = Number.parseInt(instMatch[1], 10);
    if (Number.isFinite(parsed) && parsed >= 2 && parsed <= 48) {
      installments = parsed;
      if (type !== 'income') type = 'credit';
    }
  }

  // Detect matched card name inside notification text
  let suggestedCardName: string | null = null;
  for (const card of ctx.creditCards) {
    const cardNorm = card.name
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .trim();
    if (cardNorm && lower.includes(cardNorm)) {
      suggestedCardName = card.name;
      if (type !== 'income') type = 'credit';
      break;
    }
  }

  // Extract merchant / counterparty ("em PADARIA ESTRELA", "para João Silva", "de Maria Souza")
  let description = '';
  const merchantMatch =
    compact.match(/\b(?:em|no estabelecimento|na loja)\s+(?!\d{2}\/\d{2}\/\d{4}\b)([^\n.,;]+)/i) ??
    compact.match(/\b(?:para|de)\s+(?!R\$)([A-Za-zÀ-ÿ0-9][^\n.,;]+)/i);

  if (merchantMatch) {
    description = cleanMerchantName(merchantMatch[1]);
  }
  if (!description) {
    description = lower.includes('pix') ? 'Pix' : 'Compra';
  }

  // Title-case ALL CAPS merchant strings for cleaner readability
  if (description === description.toUpperCase() && /[A-ZÀ-Ý]/.test(description)) {
    description = description
      .toLowerCase()
      .replace(/(^|\s)\S/g, (ch) => ch.toUpperCase());
  }

  const date = extractBrazilianDateYmd(compact) ?? ctx.todayYmd;

  return {
    amount,
    description,
    date,
    type,
    suggestedTagName: null,
    suggestedCardName,
    installments,
    confidence: 'high',
  };
}

export function parsePastedReceiptText(
  rawText: string,
  ctx: ReceiptParseContext,
): ParsedReceiptCandidate | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const fallback = { todayYmd: ctx.todayYmd, defaultType: ctx.defaultType };
  let item: ExtractedPurchaseItem | null = null;

  // 1. JSON payload from AI output
  if (trimmed.includes('{') && trimmed.includes('"items"')) {
    const aiParsed = parseAiReceiptResponse(trimmed, fallback);
    if (aiParsed.items.length > 0) {
      item = aiParsed.items[0];
    }
  }

  // 2. Bank / Pix / Card notification text (prefer when text has R$ + natural phrasing)
  if (!item && /R\$/i.test(trimmed) && trimmed.split(/\s+/).length >= 4) {
    item = parseBankNotificationText(trimmed, ctx);
  }

  // 3. Quick shorthand ("café 18,50", "uber 32,90 cartao", "tenis 300 3x")
  if (!item) {
    item = parseQuickTextPurchase(trimmed, fallback);
  }

  // 4. Fallback notification parser
  if (!item) {
    item = parseBankNotificationText(trimmed, ctx);
  }

  if (!item) return null;

  const resolved = resolveTagAndCard(item, {
    tags: ctx.tags,
    tagKeywords: ctx.tagKeywords,
    creditCards: ctx.creditCards,
  });

  return {
    amount: item.amount,
    description: item.description,
    dateYmd: item.date,
    type: resolved.resolvedType,
    tagId: resolved.tagId,
    tagName: resolved.tagName,
    cardId: resolved.cardId,
    cardName: resolved.cardName,
    installments: item.installments ?? null,
  };
}
