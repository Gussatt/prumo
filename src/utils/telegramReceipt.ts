import { findMatchingTagId, type KeywordEntry } from './autoTag';

export type TelegramTransactionType = 'income' | 'expense' | 'daily' | 'savings' | 'credit';

export interface ExtractedPurchaseItem {
  amount: number;
  description: string;
  date: string; // YYYY-MM-DD
  type: TelegramTransactionType;
  suggestedTagName?: string | null;
  suggestedCardName?: string | null;
  installments?: number | null;
  confidence: 'high' | 'medium' | 'low';
}

export interface ReceiptExtractionResult {
  items: ExtractedPurchaseItem[];
  notes?: string;
}

export interface ResolvedPurchaseSummary {
  amount: number;
  description: string;
  dateYmd: string;
  type: TelegramTransactionType;
  tagName: string | null;
  cardName: string | null;
  installments: number | null;
}

export interface InstallmentPayloadRow {
  amount: number;
  description: string;
  dateYmd: string;
  installmentGroupId: string;
  installmentIndex: number;
  installmentTotal: number;
}

export type TelegramCallbackAction =
  | { kind: 'switch_type'; txId: string; nextType: TelegramTransactionType }
  | { kind: 'undo_import'; importId: string };

const VALID_TYPES = new Set<TelegramTransactionType>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAIRING_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

const MAX_TRANSACTION_AMOUNT = 9_999_999_999.99;
const MAX_ITEMS_PER_MESSAGE = 25;

export function parseFlexibleAmount(raw: unknown): number | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0 || raw > MAX_TRANSACTION_AMOUNT) return null;
    const rounded = Math.round(raw * 100) / 100;
    return rounded > 0 ? rounded : null;
  }
  if (typeof raw !== 'string') return null;

  const cleaned = raw
    .replace(/R\$/gi, '')
    .replace(/\s+/g, '')
    .replace(/[^\d.,-]/g, '');
  if (!cleaned) return null;

  let normalized = cleaned;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');

  if (lastComma > -1 && lastDot > -1) {
    if (lastComma > lastDot) {
      // Brazilian format: 1.234,56
      normalized = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // US format: 1,234.56
      normalized = cleaned.replace(/,/g, '');
    }
  } else if (lastComma > -1) {
    const decimals = cleaned.length - lastComma - 1;
    const intPart = cleaned.slice(0, lastComma);
    normalized =
      decimals === 3 && /^-?[1-9]\d{0,2}(?:,\d{3})+$/.test(cleaned) && intPart !== '0' && intPart !== '-0'
        ? cleaned.replace(/,/g, '')
        : cleaned.replace(',', '.');
  } else if (lastDot > -1) {
    // Handle Brazilian thousands separator like "1.250" vs decimal "25.50" or "0.004"
    if (/^-?[1-9]\d{0,2}(?:\.\d{3})+$/.test(cleaned)) {
      normalized = cleaned.replace(/\./g, '');
    }
  }

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > MAX_TRANSACTION_AMOUNT) return null;
  const rounded = Math.round(parsed * 100) / 100;
  return rounded > 0 ? rounded : null;
}

function normalizeDateYmd(raw: unknown, fallbackYmd: string): string {
  if (typeof raw !== 'string') return fallbackYmd;
  const trimmed = raw.trim().slice(0, 10);
  if (!YMD_RE.test(trimmed)) return fallbackYmd;
  const [y, m, d] = trimmed.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return fallbackYmd;
  }
  return trimmed;
}

function normalizeType(
  raw: unknown,
  fallbackType: TelegramTransactionType,
): TelegramTransactionType {
  if (typeof raw !== 'string') return fallbackType;
  const lower = normalizeText(raw);
  if (VALID_TYPES.has(lower as TelegramTransactionType)) {
    return lower as TelegramTransactionType;
  }
  if (lower.includes('cartao') || lower.includes('credit')) return 'credit';
  if (lower.includes('entrada') || lower.includes('receita') || lower.includes('income')) {
    return 'income';
  }
  if (lower.includes('econom') || lower.includes('invest') || lower.includes('saving')) {
    return 'savings';
  }
  if (lower.includes('saida') || lower.includes('fixa') || lower.includes('bill')) {
    return 'expense';
  }
  if (lower.includes('diario') || lower.includes('daily')) return 'daily';
  return fallbackType;
}

function normalizeConfidence(raw: unknown): 'high' | 'medium' | 'low' {
  if (raw === 'high' || raw === 'medium' || raw === 'low') return raw;
  return 'medium';
}

function normalizeInstallments(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === 'number' ? Math.trunc(raw) : Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n < 2) return null;
  return Math.min(48, n);
}

export function buildReceiptExtractionPrompt(ctx: {
  todayYmd: string;
  defaultType: TelegramTransactionType;
  tags: { name: string }[];
  creditCards: { name: string }[];
  caption?: string;
}): string {
  const tagList =
    ctx.tags.length > 0 ? ctx.tags.map((t) => t.name).join(', ') : '(nenhuma tag cadastrada)';
  const cardList =
    ctx.creditCards.length > 0
      ? ctx.creditCards.map((c) => c.name).join(', ')
      : '(nenhum cartão cadastrado)';
  const captionBlock = ctx.caption?.trim()
    ? `\nLegenda/instrução do usuário (priorize esta informação): "${ctx.caption.trim()}"`
    : '';

  return [
    'Você é o extrator financeiro do app Prumo.',
    'Analise o print de tela, comprovante Pix, notificação de cartão, cupom fiscal, ou texto enviado pelo usuário e extraia TODAS as compras/transações visíveis.',
    `Data de referência de hoje: ${ctx.todayYmd}.`,
    `Tipo padrão quando ambíguo: "${ctx.defaultType}".`,
    `Tags existentes do usuário: ${tagList}.`,
    `Cartões de crédito existentes do usuário: ${cardList}.`,
    captionBlock,
    '',
    'Regras de classificação de "type":',
    '- "daily": compras do dia a dia (café, restaurante, mercado, iFood, Uber, farmácia, padaria, Pix de consumo).',
    '- "credit": compra explicitamente no cartão de crédito ou notificação de fatura/cartão.',
    '- "expense": conta fixa ou recorrente (aluguel, luz, água, internet, plano de saúde, boleto mensal).',
    '- "income": dinheiro recebido (Pix recebido, salário, reembolso, depósito).',
    '- "savings": transferência para poupança, caixinha, reserva ou investimentos.',
    '',
    'Responda APENAS com um JSON válido neste formato exato (sem markdown extra):',
    '{',
    '  "items": [',
    '    {',
    '      "amount": 25.50,',
    '      "description": "Nome curto do estabelecimento ou item (máx 80 chars)",',
    '      "date": "YYYY-MM-DD",',
    '      "type": "daily | credit | expense | income | savings",',
    '      "suggestedTagName": "Nome exato de uma tag do usuário ou null",',
    '      "suggestedCardName": "Nome exato de um cartão do usuário ou null",',
    '      "installments": null,',
    '      "confidence": "high | medium | low"',
    '    }',
    '  ],',
    '  "notes": "Observação curta opcional"',
    '}',
    'Se não houver nenhuma compra ou valor legível, retorne {"items": [], "notes": "motivo"}.',
  ]
    .filter((line) => line !== undefined)
    .join('\n');
}

function extractJsonObject(rawText: string): Record<string, unknown> | null {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    const parsed: unknown = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Try slicing between outermost braces
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const sliced: unknown = JSON.parse(candidate.slice(start, end + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) {
          return sliced as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function parseAiReceiptResponse(
  rawText: string,
  fallback: { todayYmd: string; defaultType: TelegramTransactionType },
): ReceiptExtractionResult {
  const parsed = extractJsonObject(rawText);
  if (!parsed) return { items: [] };

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  const items: ExtractedPurchaseItem[] = [];

  for (const entry of rawItems) {
    if (items.length >= MAX_ITEMS_PER_MESSAGE) break;
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const amount = parseFlexibleAmount(obj.amount);
    if (amount === null) continue;

    const rawDesc = typeof obj.description === 'string' ? obj.description.trim() : '';
    const description = (rawDesc || 'Compra via Telegram').slice(0, 120);
    const date = normalizeDateYmd(obj.date, fallback.todayYmd);
    const type = normalizeType(obj.type, fallback.defaultType);
    const suggestedTagName =
      typeof obj.suggestedTagName === 'string' && obj.suggestedTagName.trim()
        ? obj.suggestedTagName.trim()
        : null;
    const suggestedCardName =
      typeof obj.suggestedCardName === 'string' && obj.suggestedCardName.trim()
        ? obj.suggestedCardName.trim()
        : null;
    const installments = normalizeInstallments(obj.installments);
    const confidence = normalizeConfidence(obj.confidence);

    items.push({
      amount,
      description,
      date,
      type,
      suggestedTagName,
      suggestedCardName,
      installments,
      confidence,
    });
  }

  const notes = typeof parsed.notes === 'string' && parsed.notes.trim() ? parsed.notes.trim() : undefined;
  return { items, notes };
}

function capitalizeFirst(text: string): string {
  if (!text) return text;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function parseQuickTextPurchase(
  text: string,
  fallback: { todayYmd: string; defaultType: TelegramTransactionType },
): ExtractedPurchaseItem | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('/')) return null;

  let working = trimmed;
  let installments: number | null = null;
  let explicitType: TelegramTransactionType | null = null;

  // Extract installments like "3x" or "12x"
  const instMatch = working.match(/(?:^|\s)(\d{1,2})x(?:\s|$)/i);
  if (instMatch) {
    const parsedInst = normalizeInstallments(instMatch[1]);
    if (parsedInst) {
      installments = parsedInst;
      working = working.replace(instMatch[0], ' ');
    }
  }

  // Extract type hint keywords
  const typePatterns: { re: RegExp; type: TelegramTransactionType }[] = [
    { re: /(?:^|\s)(?:cart[aã]o|cr[eé]dito|credit)(?:\s|$)/i, type: 'credit' },
    { re: /(?:^|\s)(?:entrada|receita|sal[aá]rio|income)(?:\s|$)/i, type: 'income' },
    { re: /(?:^|\s)(?:sa[ií]da|fixa|conta|expense)(?:\s|$)/i, type: 'expense' },
    { re: /(?:^|\s)(?:economia|investimento|poupan[cç]a|savings)(?:\s|$)/i, type: 'savings' },
    { re: /(?:^|\s)(?:di[aá]rio|daily)(?:\s|$)/i, type: 'daily' },
  ];

  for (const { re, type } of typePatterns) {
    const match = working.match(re);
    if (match) {
      explicitType = type;
      working = working.replace(match[0], ' ');
      break;
    }
  }

  // Prefer explicit "R$ ..." amount; otherwise pick the last monetary token (so "99 pop 24,50" -> 24.50)
  const explicitCurrencyMatch = working.match(
    /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/i,
  );
  let matchedRaw: string;
  let matchedValue: string;

  if (explicitCurrencyMatch) {
    matchedRaw = explicitCurrencyMatch[0];
    matchedValue = explicitCurrencyMatch[1];
  } else {
    const allMatches = Array.from(
      working.matchAll(/(?:^|\s)(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?=\s|$)/g),
    );
    if (allMatches.length === 0) return null;
    const last = allMatches[allMatches.length - 1];
    matchedRaw = last[0];
    matchedValue = last[1];
  }

  const amount = parseFlexibleAmount(matchedValue);
  if (amount === null) return null;

  const descRaw = working
    .replace(matchedRaw, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[-–—:,\s]+|[-–—:,\s]+$/g, '')
    .trim();

  if (!descRaw) return null;

  const resolvedType: TelegramTransactionType =
    explicitType ?? (installments && installments >= 2 ? 'credit' : fallback.defaultType);

  return {
    amount,
    description: capitalizeFirst(descRaw).slice(0, 120),
    date: fallback.todayYmd,
    type: resolvedType,
    suggestedTagName: null,
    suggestedCardName: null,
    installments,
    confidence: 'high',
  };
}

export function resolveTagAndCard(
  item: ExtractedPurchaseItem,
  ctx: {
    tags: { id: string; name: string }[];
    tagKeywords: KeywordEntry[];
    creditCards: { id: string; name: string }[];
  },
): {
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  resolvedType: TelegramTransactionType;
} {
  let tagId: string | null = findMatchingTagId(item.description, ctx.tagKeywords);
  let tagName: string | null = null;

  if (tagId) {
    const found = ctx.tags.find((t) => t.id === tagId);
    if (found) {
      tagName = found.name;
    } else {
      tagId = null;
    }
  }

  if (!tagId && item.suggestedTagName) {
    const needle = normalizeText(item.suggestedTagName);
    if (needle) {
      const exact = ctx.tags.find((t) => normalizeText(t.name) === needle);
      const partial =
        exact ??
        ctx.tags.find(
          (t) => normalizeText(t.name).includes(needle) || needle.includes(normalizeText(t.name)),
        );
      if (partial) {
        tagId = partial.id;
        tagName = partial.name;
      }
    }
  }

  let cardId: string | null = null;
  let cardName: string | null = null;
  let resolvedType: TelegramTransactionType = item.type;

  const matchCard = (needleRaw: string): { id: string; name: string } | undefined => {
    const needle = normalizeText(needleRaw);
    if (!needle) return undefined;
    return (
      ctx.creditCards.find((c) => normalizeText(c.name) === needle) ??
      ctx.creditCards.find(
        (c) => normalizeText(c.name).includes(needle) || needle.includes(normalizeText(c.name)),
      )
    );
  };

  if (item.suggestedCardName) {
    const card = matchCard(item.suggestedCardName);
    if (card) {
      cardId = card.id;
      cardName = card.name;
      resolvedType = 'credit';
    }
  } else if (item.type === 'credit') {
    const descNorm = normalizeText(item.description);
    const card = ctx.creditCards.find((c) => descNorm.includes(normalizeText(c.name)));
    if (card) {
      cardId = card.id;
      cardName = card.name;
    }
  }

  if (resolvedType !== 'credit') {
    cardId = null;
    cardName = null;
  }

  return { tagId, tagName, cardId, cardName, resolvedType };
}

export function parsePairingCommand(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const cmdMatch = trimmed.match(/^\/(?:start|link)(?:@\w+)?\s+([A-Za-z0-9]{8})$/i);
  if (cmdMatch) {
    const code = cmdMatch[1].toUpperCase();
    return PAIRING_CODE_RE.test(code) ? code : null;
  }

  if (/^[A-Za-z0-9]{8}$/.test(trimmed)) {
    const code = trimmed.toUpperCase();
    return PAIRING_CODE_RE.test(code) ? code : null;
  }

  return null;
}

export function buildInstallmentPayloads(params: {
  totalAmount: number;
  installments: number;
  startDateYmd: string;
  description: string;
  groupId: string;
}): InstallmentPayloadRow[] {
  const count = Math.max(2, Math.min(48, Math.trunc(params.installments)));
  const totalCents = Math.round(params.totalAmount * 100);
  const baseCents = Math.floor(totalCents / count);
  const remainder = totalCents - baseCents * count;

  const [year, month, day] = params.startDateYmd.split('-').map(Number);
  const rows: InstallmentPayloadRow[] = [];

  for (let i = 0; i < count; i++) {
    const cents = baseCents + (i < remainder ? 1 : 0);
    const targetMonthZero = month - 1 + i;
    const targetYear = year + Math.floor(targetMonthZero / 12);
    const normalizedMonthZero = ((targetMonthZero % 12) + 12) % 12;
    const lastDayOfMonth = new Date(Date.UTC(targetYear, normalizedMonthZero + 1, 0)).getUTCDate();
    const clampedDay = Math.min(day, lastDayOfMonth);

    const mm = String(normalizedMonthZero + 1).padStart(2, '0');
    const dd = String(clampedDay).padStart(2, '0');

    rows.push({
      amount: cents / 100,
      description: `${params.description} (${i + 1}/${count})`,
      dateYmd: `${targetYear}-${mm}-${dd}`,
      installmentGroupId: params.groupId,
      installmentIndex: i + 1,
      installmentTotal: count,
    });
  }

  return rows;
}

const TYPE_LABEL_PT: Record<TelegramTransactionType, string> = {
  daily: '☕ Diário',
  credit: '💳 Cartão',
  expense: '🧾 Saída',
  income: '💰 Entrada',
  savings: '🌱 Economia',
};

function formatBrl(amount: number): string {
  const fixed = amount.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const withDots = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `R$ ${withDots},${decPart}`;
}

function formatBrDate(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  if (!y || !m || !d) return ymd;
  return `${d}/${m}/${y}`;
}

export function buildTelegramConfirmationMessage(items: ResolvedPurchaseSummary[]): string {
  if (items.length === 0) {
    return 'Não encontrei nenhuma compra legível. Tente enviar outro print ou digite algo como "café 18,50".';
  }

  const header =
    items.length === 1
      ? '✅ Lançado no Prumo!'
      : `✅ ${items.length} lançamentos salvos no Prumo!`;

  const lines = items.map((item) => {
    const metaParts = [formatBrDate(item.dateYmd), TYPE_LABEL_PT[item.type]];
    if (item.tagName) metaParts.push(`🏷️ ${item.tagName}`);
    if (item.cardName) metaParts.push(`💳 ${item.cardName}`);
    if (item.installments && item.installments >= 2) {
      metaParts.push(`${item.installments}x`);
    }
    return `• ${item.description} — ${formatBrl(item.amount)}\n  ${metaParts.join(' • ')}`;
  });

  return `${header}\n\n${lines.join('\n\n')}`;
}

export function buildTelegramInlineKeyboard(params: {
  singleTxId?: string | null;
  currentType?: TelegramTransactionType;
  importId: string;
}): { inline_keyboard: { text: string; callback_data: string }[][] } {
  const rows: { text: string; callback_data: string }[][] = [];

  if (params.singleTxId) {
    const quickTypes: TelegramTransactionType[] = ['daily', 'credit', 'expense'];
    const switchRow = quickTypes
      .filter((t) => t !== params.currentType)
      .map((t) => ({
        text: TYPE_LABEL_PT[t],
        callback_data: `t:${params.singleTxId}:${t}`,
      }));
    if (switchRow.length > 0) {
      rows.push(switchRow);
    }
  }

  rows.push([{ text: '🗑️ Desfazer', callback_data: `u:${params.importId}` }]);

  return { inline_keyboard: rows };
}

export function parseTelegramCallbackData(data: string): TelegramCallbackAction | null {
  if (!data || typeof data !== 'string') return null;

  if (data.startsWith('u:')) {
    const importId = data.slice(2);
    if (!UUID_RE.test(importId)) return null;
    return { kind: 'undo_import', importId };
  }

  if (data.startsWith('t:')) {
    const parts = data.split(':');
    if (parts.length !== 3) return null;
    const [, txId, rawType] = parts;
    if (!UUID_RE.test(txId)) return null;
    if (!VALID_TYPES.has(rawType as TelegramTransactionType)) return null;
    return {
      kind: 'switch_type',
      txId,
      nextType: rawType as TelegramTransactionType,
    };
  }

  return null;
}

export interface TelegramImportPreviewItem {
  amount: number;
  description: string;
  date: string;
  type: TelegramTransactionType;
}

export function buildTelegramDeepLink(code: string, botUsername?: string | null): string | null {
  const bot = (botUsername || '').replace(/^@/, '').trim();
  if (!bot || !code) return null;
  return `https://t.me/${encodeURIComponent(bot)}?start=${encodeURIComponent(code)}`;
}

export function isTelegramSchemaMissingError(
  err: { code?: string; message?: string } | null,
): boolean {
  if (!err) return false;
  const code = err.code || '';
  const msg = (err.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    msg.includes('could not find the table') ||
    msg.includes('does not exist')
  );
}

export function extractTelegramImportPreview(
  extractedJson: unknown,
): TelegramImportPreviewItem[] {
  if (!extractedJson || typeof extractedJson !== 'object') return [];
  const rawItems = (extractedJson as Record<string, unknown>).items;
  if (!Array.isArray(rawItems)) return [];

  const result: TelegramImportPreviewItem[] = [];
  for (const entry of rawItems) {
    if (result.length >= MAX_ITEMS_PER_MESSAGE) break;
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const amount = typeof obj.amount === 'number' && Number.isFinite(obj.amount) ? obj.amount : 0;
    const description =
      typeof obj.description === 'string' && obj.description.trim()
        ? obj.description.trim()
        : 'Telegram';
    const date = typeof obj.date === 'string' ? obj.date : '';
    const type: TelegramTransactionType =
      obj.type === 'income' ||
      obj.type === 'expense' ||
      obj.type === 'daily' ||
      obj.type === 'savings' ||
      obj.type === 'credit'
        ? obj.type
        : 'daily';
    if (amount > 0) {
      result.push({ amount, description, date, type });
    }
  }
  return result;
}
