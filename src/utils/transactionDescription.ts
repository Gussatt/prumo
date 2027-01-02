export interface PluggyPaymentParty {
  name?: string | null;
  documentNumber?: {
    type?: string | null;
    value?: string | null;
  } | null;
  accountNumber?: string | null;
  branchNumber?: string | null;
  routingNumber?: string | null;
  routingNumberISPB?: string | null;
}

export interface PluggyPaymentData {
  payer?: PluggyPaymentParty | null;
  receiver?: PluggyPaymentParty | null;
  paymentMethod?: string | null;
  reason?: string | null;
  referenceNumber?: string | null;
}

export interface PluggyMerchantData {
  name?: string | null;
  businessName?: string | null;
  cnae?: string | null;
  category?: string | null;
}

export interface CleanTransactionDescriptionOptions {
  paymentData?: PluggyPaymentData | null;
  merchant?: PluggyMerchantData | null;
  direction?: 'inflow' | 'outflow';
  categoryHint?: string | null;
}

interface AliasRule {
  pattern: RegExp;
  label: string;
}

const CANONICAL_ALIAS_RULES: readonly AliasRule[] = [
  { pattern: /\beletropaulo\b/, label: 'Enel (Eletropaulo)' },
  {
    pattern: /\benel\s+(?:distribuicao|sp|rj|ce|go|brasil)\b|\benel\b/,
    label: 'Enel',
  },
  {
    pattern:
      /\bcompanhia\s+de\s+saneamento\s+basico\s+do\s+estado\s+de\s+sao\s+paulo\b|\bsabesp\b/,
    label: 'Sabesp',
  },
  { pattern: /\btelefonica\s+brasil\b/, label: 'Vivo' },
  { pattern: /\blight\s+(?:servicos|s\s*a)\b/, label: 'Light' },
  {
    pattern: /\bcompanhia\s+de\s+gas\s+de\s+sao\s+paulo\b|\bcomgas\b/,
    label: 'Comgás',
  },
  { pattern: /\buber\s*\*?\s*one(?:\s+membership)?\b/, label: 'Uber One' },
  {
    pattern: /\buber\s+do\s+brasil\b|\buber\s+uber\s*\*?\s*trip\b|\buber\s*\*?\s*trip\b/,
    label: 'Uber',
  },
  {
    pattern: /\bifood\s*(?:\.\s*com|com)?(?:\s+agencia\b.*)?\b|\bifood\s+agencia\b/,
    label: 'iFood',
  },
  {
    pattern: /\bcompanhia\s+brasileira\s+de\s+distribuicao\b/,
    label: 'Pão de Açúcar / Extra',
  },
  { pattern: /\bamazon\s*prime\s*br\b|\bamazon\s+prime\b/, label: 'Amazon Prime' },
  { pattern: /\bmeli\s*mais\b|\bmeli\s*\+/, label: 'Meli+' },
  { pattern: /\bwellhub\b/, label: 'Wellhub' },
];

const LOWERCASE_WORDS = new Set(['de', 'da', 'do', 'das', 'dos', 'e']);
const UPPERCASE_TOKENS = new Set([
  'II',
  'III',
  'IV',
  'SP',
  'RJ',
  'MG',
  'SC',
  'PR',
  'RS',
  'BA',
  'DF',
  'GO',
  'PE',
  'CE',
  'IOF',
  'RDB',
  'CDB',
  'LCI',
  'LCA',
  'PIX',
  'TED',
  'DOC',
  'ATM',
]);

const GENERIC_BARE_DESCRIPTIONS = new Set([
  'transferencia enviada pelo pix',
  'transferencia recebida pelo pix',
  'transferencia recebida',
  'transferencia enviada',
  'pix enviado',
  'pix recebido',
  'pix devolvido',
  'pix',
  'pagamento',
  'pagamento de boleto',
  'pagamento efetuado',
  'reembolso recebido pelo pix',
  'estorno',
  'estorno compra no debito',
  'compra no debito',
  'transacao',
]);

const REFUND_PIPE_RE = /^reembolso\s+recebido\s+pelo\s+pix\s*\|\s*(.+)$/i;
const PIX_DEVOLVIDO_RE = /^pix\s+devolvido\s*[-:|]?\s*(.*)$/i;
const ESTORNO_PREFIX_RE = /^estorno\s*(?:[-:|•·]\s*|\s+)(.*)$/i;

const PIPE_BOILERPLATE_RE =
  /^(?:transfer[eê]ncia\s+(?:enviada|recebida)\s+pelo\s+pix|transfer[eê]ncia\s+(?:enviada|recebida)|reembolso\s+recebido\s+pelo\s+pix|compra\s+no\s+d[eé]bito|compra\s+d[eé]bito|pagamento\s+de\s+boleto(?:\s+efetuado)?|pagamento\s+efetuado|pix\s+(?:enviado|recebido|devolvido|transf(?:er[eê]ncia)?))\s*\|\s*(.+)$/i;

const FLAT_PREFIX_PATTERNS: readonly RegExp[] = [
  /^(?:pagseguro|paypal|pag|mp|pg)\s*\*\s*/i,
  /^pix\s+(?:enviado|recebido|devolvido|transf(?:er[eê]ncia)?|qr\s*code)\s*[-:]?\s+/i,
  /^ted\s+(?:enviad[ao]|recebid[ao])\s*[-:]?\s+/i,
  /^doc\s+(?:enviad[ao]|recebid[ao])\s*[-:]?\s+/i,
  /^d[eé]b(?:ito)?\.?\s*aut(?:om[aá]tico)?\.?\s*[-:]?\s+/i,
  /^pag(?:to|amento)?\.?\s*(?:de\s+)?(?:boleto|conta|eletr[oô]nico|t[ií]tulo)\.?\s*[-:]?\s+/i,
  /^compra\s+(?:no\s+)?d[eé]bito\s*[-:]?\s+/i,
  /^conv[eê]nio\.?\s*[-:]?\s+/i,
];

const MEI_CNPJ_PREFIX_RE = /^(?:\d{2}\.?\d{3}\.?\d{3}|\d{2}\s+\d{3}\s+\d{3})\s+/;
const LEGAL_SUFFIX_RE =
  /(?:\s+-\s+|\s+)(?:ltda\.?|s\.?\s*a\.?|s\/a|eireli|me|epp)\.?\s*$/i;

function normalizeForMatch(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9+*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function collapseSpaces(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function isAllCaps(raw: string): boolean {
  const letters = raw.replace(/[^A-Za-zÀ-ÖØ-öø-ÿ]/g, '');
  if (letters.length < 3) return false;
  return letters === letters.toUpperCase();
}

function stripLegalSuffixes(raw: string): string {
  let out = raw.trim();
  for (let i = 0; i < 3; i += 1) {
    const next = out.replace(LEGAL_SUFFIX_RE, '').trim();
    if (next === out || next.length < 3) break;
    out = next;
  }
  return out;
}

function smartTitleCase(raw: string): string {
  const words = raw.split(/\s+/).filter(Boolean);
  return words
    .map((word, index) => {
      const bareUpper = word.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (UPPERCASE_TOKENS.has(bareUpper)) {
        return word.toUpperCase();
      }
      const lower = word.toLowerCase();
      if (index > 0 && LOWERCASE_WORDS.has(lower)) {
        return lower;
      }
      // Preserve common contractions or tokens with punctuation like S.A. / *One
      return lower.replace(/[a-zà-öø-ÿ]/i, (ch) => ch.toUpperCase());
    })
    .join(' ');
}

function applyCanonicalAlias(candidate: string): string | null {
  const norm = normalizeForMatch(candidate);
  if (!norm) return null;
  for (const rule of CANONICAL_ALIAS_RULES) {
    if (rule.pattern.test(norm)) {
      return rule.label;
    }
  }
  return null;
}

function polishExtractedParty(rawParty: string): string {
  let out = collapseSpaces(rawParty);
  if (!out) return '';

  // Strip leading MEI CNPJ numeric prefixes (e.g. "50 556 330 JOAO PAULO...")
  out = out.replace(MEI_CNPJ_PREFIX_RE, '').trim();
  // Strip trailing punctuation / trailing hyphen artifacts
  out = out.replace(/[\s\-.,;:]+$/, '').trim();
  if (!out) return '';

  const alias = applyCanonicalAlias(out);
  if (alias) return alias;

  // Preserve compound merchant strings like "MP*MELIMAIS" if alias matched above;
  // otherwise strip legal suffixes for extracted bank entities.
  out = stripLegalSuffixes(out).replace(/[\s\-.,;:]+$/, '').trim();
  if (!out) return '';

  const aliasAfterLegal = applyCanonicalAlias(out);
  if (aliasAfterLegal) return aliasAfterLegal;

  if (isAllCaps(out)) {
    return smartTitleCase(out);
  }
  return out;
}

function getStructuredCandidate(
  opts: CleanTransactionDescriptionOptions | undefined,
  direction: 'inflow' | 'outflow' | undefined,
): string | null {
  if (!opts) return null;
  const merchantName = collapseSpaces(opts.merchant?.name || opts.merchant?.businessName || '');
  const receiverName = collapseSpaces(opts.paymentData?.receiver?.name || '');
  const payerName = collapseSpaces(opts.paymentData?.payer?.name || '');

  if (direction === 'inflow') {
    if (payerName) return payerName;
    if (merchantName) return merchantName;
    return null;
  }
  if (direction === 'outflow') {
    if (merchantName) return merchantName;
    if (receiverName) return receiverName;
    return null;
  }
  return merchantName || receiverName || payerName || null;
}

function shouldPreferStructuredName(
  rawExtracted: string,
  rawFull: string,
  structured: string,
): boolean {
  const normStructured = normalizeForMatch(structured);
  if (!normStructured || normStructured.length < 3) return false;

  const normFull = normalizeForMatch(rawFull);
  const normExtracted = normalizeForMatch(rawExtracted);

  if (!normExtracted || GENERIC_BARE_DESCRIPTIONS.has(normFull) || GENERIC_BARE_DESCRIPTIONS.has(normExtracted)) {
    return true;
  }

  // If the structured party name is a longer completion of a bank-truncated raw string
  // (e.g., "companhia brasileira de d" vs "companhia brasileira de distribuicao").
  if (
    normExtracted.length >= 6 &&
    normStructured.length > normExtracted.length &&
    normStructured.startsWith(normExtracted)
  ) {
    return true;
  }

  return false;
}

function isBareGenericOutflow(norm: string): boolean {
  return (
    norm === 'transferencia enviada pelo pix' ||
    norm === 'transferencia enviada' ||
    norm === 'pix enviado'
  );
}

function isBareGenericInflow(norm: string): boolean {
  return (
    norm === 'transferencia recebida pelo pix' ||
    norm === 'transferencia recebida' ||
    norm === 'pix recebido'
  );
}

/**
 * Clean noisy Brazilian bank / Pix transaction descriptors into human-readable
 * beneficiary or merchant names while leaving normal user-written descriptions untouched.
 */
export function cleanTransactionDescription(
  raw: string | null | undefined,
  opts?: CleanTransactionDescriptionOptions,
): string {
  const original = collapseSpaces(typeof raw === 'string' ? raw : '');
  if (!original) return '';

  let refundPrefix = '';
  let body = original;
  let extractedFromBoilerplate = false;

  const refundPipeMatch = REFUND_PIPE_RE.exec(body);
  if (refundPipeMatch) {
    refundPrefix = 'Reembolso · ';
    body = refundPipeMatch[1].trim();
    extractedFromBoilerplate = true;
  } else {
    const pixDevMatch = PIX_DEVOLVIDO_RE.exec(body);
    if (pixDevMatch) {
      refundPrefix = 'Reembolso · ';
      body = pixDevMatch[1].trim();
      extractedFromBoilerplate = true;
    } else {
      const estornoMatch = ESTORNO_PREFIX_RE.exec(body);
      if (estornoMatch) {
        const rest = estornoMatch[1].trim();
        const restNorm = normalizeForMatch(rest);
        if (rest && !GENERIC_BARE_DESCRIPTIONS.has(restNorm)) {
          refundPrefix = 'Estorno · ';
          body = rest;
          extractedFromBoilerplate = true;
        }
      }
    }
  }

  if (!extractedFromBoilerplate) {
    const pipeMatch = PIPE_BOILERPLATE_RE.exec(body);
    if (pipeMatch) {
      body = pipeMatch[1].trim();
      extractedFromBoilerplate = true;
    }
  }

  if (!extractedFromBoilerplate) {
    let working = body;
    for (let i = 0; i < 3; i += 1) {
      let changed = false;
      for (const pat of FLAT_PREFIX_PATTERNS) {
        const next = working.replace(pat, '').trim();
        if (next !== working && next.length > 0) {
          working = next;
          changed = true;
          extractedFromBoilerplate = true;
        }
      }
      if (!changed) break;
    }
    body = working;
  }

  const structuredCandidate = getStructuredCandidate(opts, opts?.direction);
  if (
    structuredCandidate &&
    shouldPreferStructuredName(body, original, structuredCandidate)
  ) {
    body = structuredCandidate;
    extractedFromBoilerplate = true;
  }

  const normOriginal = normalizeForMatch(original);
  const normBody = normalizeForMatch(body);

  if (!extractedFromBoilerplate) {
    if (isBareGenericOutflow(normOriginal)) return 'Pix enviado';
    if (isBareGenericInflow(normOriginal)) return 'Pix recebido';
    if (normOriginal === 'reembolso recebido pelo pix') return 'Reembolso Pix';

    // Check explicit canonical brand/utility aliases on standalone strings
    // without touching normal user prose like "Academia Bairro" or "Google One".
    if (/\b(?:eletropaulo|sabesp|telefonica\s+brasil|amazon\s*prime\s*br|meli\s*mais|uber\s*\*?\s*one|uber\s+uber\s*\*?\s*trip|uber\s*\*?\s*trip)\b/i.test(normOriginal)) {
      const alias = applyCanonicalAlias(original);
      if (alias) return alias;
    }

    // Preserve user-written mixed-case or clean descriptions verbatim.
    return original;
  }

  if (!body || GENERIC_BARE_DESCRIPTIONS.has(normBody)) {
    if (refundPrefix) return `${refundPrefix.replace(/\s*·\s*$/, '')} Pix`;
    if (isBareGenericInflow(normOriginal)) return 'Pix recebido';
    if (isBareGenericOutflow(normOriginal)) return 'Pix enviado';
    return original;
  }

  const polished = polishExtractedParty(body);
  if (!polished) {
    if (refundPrefix) return `${refundPrefix.replace(/\s*·\s*$/, '')} Pix`;
    return original;
  }

  return `${refundPrefix}${polished}`;
}

/**
 * Return `true` when `raw` contains bank/Pix boilerplate or canonical aliases that
 * `cleanTransactionDescription()` simplifies to a cleaner beneficiary name.
 */
export function hasRawBankBoilerplate(raw: string | null | undefined): boolean {
  if (typeof raw !== 'string') return false;
  const trimmed = collapseSpaces(raw);
  if (!trimmed) return false;
  return cleanTransactionDescription(trimmed) !== trimmed;
}

const CARD_ISSUER_BILL_PAYMENT_REGEX =
  /\b(?:mercado\s+pago\s+instituicao\s+de\s+pag\w*|nu\s+pagamentos|banco\s+santander(?:\s+brasil)?|itau\s+unibanco|banco\s+itau|banco\s+bradesco|banco\s+inter|banco\s+c6|c6\s+bank|banco\s+btg|btg\s+pactual|banco\s+pan|banco\s+original|banco\s+safra|banco\s+xp|xp\s+investimentos|banco\s+do\s+brasil\s+s\s*a|caixa\s+economica\s+federal|banco\s+digio|banco\s+sicoob|banco\s+sicredi|neon\s+pagamentos|will\s+(?:bank|finance)|recargapay\s+instituicao\s+de\s+pag\w*|picpay\s+instituicao\s+de\s+pag\w*|pagseguro\s+internet\s+instituicao\s+de\s+pag\w*)\b/;

/**
 * Detect Brazilian card-issuer corporate names (e.g. from Pix/Boleto invoice payments
 * where the bank omits "fatura"/"cartão"). Callers should restrict this strictly to
 * bank-side outflows so credit card purchases or ordinary merchants are never flagged.
 */
export function isCardIssuerBillPaymentText(description: string | null | undefined): boolean {
  if (typeof description !== 'string' || !description.trim()) return false;
  const norm = normalizeForMatch(description);
  if (!norm) return false;
  return CARD_ISSUER_BILL_PAYMENT_REGEX.test(norm);
}

