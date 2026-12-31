import { supabase } from '../lib/supabase';
import { toDateKey } from '../utils/dateKey';
import {
  parseAiReceiptResponse,
  type ExtractedPurchaseItem,
  type TelegramTransactionType,
} from '../utils/telegramReceipt';

export const MAX_RECEIPT_IMAGE_BYTES = 6 * 1024 * 1024; // 6 MB
export const ALLOWED_RECEIPT_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;
export type AllowedReceiptMimeType = (typeof ALLOWED_RECEIPT_MIME_TYPES)[number];

export const RECEIPT_VISION_TIMEOUT_MS = 30_000;

const ALLOWED_MIME_SET = new Set<string>(ALLOWED_RECEIPT_MIME_TYPES);
const DATA_URL_RE = /^data:([^;,]+);base64,([\s\S]+)$/i;
const BASE64_BODY_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export type ReceiptVisionErrorCode =
  | 'auth_required'
  | 'invalid_endpoint'
  | 'invalid_type'
  | 'invalid_image'
  | 'too_large'
  | 'offline'
  | 'timeout'
  | 'not_configured'
  | 'provider_error'
  | 'empty_result';

export interface ReceiptVisionRequest {
  imageBase64: string;
  mimeType?: string;
  caption?: string;
  defaultType?: TelegramTransactionType;
  todayYmd?: string;
  tags?: { name: string }[];
  creditCards?: { name: string }[];
}

export interface ReceiptVisionSuccess {
  ok: true;
  provider: string;
  model: string;
  items: ExtractedPurchaseItem[];
  notes?: string;
}

export interface ReceiptVisionFailure {
  ok: false;
  errorCode: ReceiptVisionErrorCode;
  message: string;
}

export type ReceiptVisionResult = ReceiptVisionSuccess | ReceiptVisionFailure;

export interface ReceiptVisionDeps {
  fetchImpl?: typeof fetch;
  accessToken?: string | null;
  supabaseUrl?: string | null;
  supabaseAnonKey?: string | null;
  timeoutMs?: number;
}

export function estimateBase64Bytes(cleanBase64: string): number {
  const padding = cleanBase64.endsWith('==') ? 2 : cleanBase64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((cleanBase64.length * 3) / 4) - padding);
}

export function isValidSupabaseEdgeUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:') return true;
    if (
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function normalizeReceiptImagePayload(
  rawImage: string,
  fallbackMime?: string,
):
  | { ok: true; base64: string; mimeType: AllowedReceiptMimeType; byteLength: number }
  | { ok: false; errorCode: ReceiptVisionErrorCode; message: string } {
  const trimmed = rawImage.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorCode: 'invalid_image',
      message: 'No image data provided.',
    };
  }

  let mime = (fallbackMime || '').trim().toLowerCase();
  let base64Part = trimmed;

  const dataUrlMatch = DATA_URL_RE.exec(trimmed);
  if (dataUrlMatch) {
    mime = dataUrlMatch[1].trim().toLowerCase();
    base64Part = dataUrlMatch[2];
  }

  if (mime === 'image/jpg') {
    mime = 'image/jpeg';
  }

  if (!ALLOWED_MIME_SET.has(mime)) {
    return {
      ok: false,
      errorCode: 'invalid_type',
      message: 'Unsupported image format. Use JPEG, PNG, or WebP.',
    };
  }

  const cleanBase64 = base64Part.replace(/\s+/g, '');
  if (!cleanBase64 || cleanBase64.length % 4 !== 0 || !BASE64_BODY_RE.test(cleanBase64)) {
    return {
      ok: false,
      errorCode: 'invalid_image',
      message: 'Invalid image encoding.',
    };
  }

  const byteLength = estimateBase64Bytes(cleanBase64);
  if (byteLength === 0) {
    return {
      ok: false,
      errorCode: 'invalid_image',
      message: 'Image file is empty.',
    };
  }
  if (byteLength > MAX_RECEIPT_IMAGE_BYTES) {
    return {
      ok: false,
      errorCode: 'too_large',
      message: 'Image exceeds the 6 MB limit.',
    };
  }

  return {
    ok: true,
    base64: cleanBase64,
    mimeType: mime as AllowedReceiptMimeType,
    byteLength,
  };
}

function redactErrorText(raw: string, secrets: readonly string[]): string {
  let out = raw;
  for (const s of secrets) {
    if (s) out = out.split(s).join('[REDACTED]');
  }
  return out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
}

export async function extractReceiptFromImage(
  input: ReceiptVisionRequest,
  deps: ReceiptVisionDeps = {},
): Promise<ReceiptVisionResult> {
  const normalized = normalizeReceiptImagePayload(input.imageBase64, input.mimeType);
  if (!normalized.ok) {
    return normalized;
  }

  const todayYmd = input.todayYmd || toDateKey(new Date());
  const defaultType: TelegramTransactionType = input.defaultType ?? 'daily';

  const supabaseUrl = (
    deps.supabaseUrl ??
    process.env.EXPO_PUBLIC_SUPABASE_URL ??
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const supabaseAnonKey = (
    deps.supabaseAnonKey ??
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??
    ''
  ).trim();

  let accessToken = deps.accessToken !== undefined ? (deps.accessToken || '').trim() : '';
  if (deps.accessToken === undefined && supabase) {
    try {
      const sessionRes = await supabase.auth.getSession();
      accessToken = sessionRes.data.session?.access_token?.trim() || '';
    } catch {
      accessToken = '';
    }
  }

  if (!supabaseUrl || !accessToken) {
    return {
      ok: false,
      errorCode: 'auth_required',
      message: 'Sign in with your cloud account to analyze receipt images.',
    };
  }

  if (!isValidSupabaseEdgeUrl(supabaseUrl)) {
    return {
      ok: false,
      errorCode: 'invalid_endpoint',
      message: 'Invalid cloud endpoint configuration.',
    };
  }

  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.timeoutMs ?? RECEIPT_VISION_TIMEOUT_MS;
  const secrets = [accessToken, supabaseAnonKey].filter(Boolean);

  const controller = new AbortController();
  let didTimeout = false;
  const timer = setTimeout(() => {
    didTimeout = true;
    controller.abort();
  }, timeoutMs);

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    };
    if (supabaseAnonKey) {
      headers.apikey = supabaseAnonKey;
    }

    const res = await fetchImpl(`${supabaseUrl}/functions/v1/prumo-receipt-vision`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        imageBase64: normalized.base64,
        mimeType: normalized.mimeType,
        caption: input.caption?.trim() || undefined,
        defaultType,
        todayYmd,
        tags: (input.tags ?? []).slice(0, 50).map((tag) => tag.name),
        creditCards: (input.creditCards ?? []).slice(0, 30).map((card) => card.name),
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      if (res.status === 401) {
        return {
          ok: false,
          errorCode: 'auth_required',
          message: 'Your session expired. Sign in again to analyze receipts.',
        };
      }
      if (res.status === 413) {
        return {
          ok: false,
          errorCode: 'too_large',
          message: 'Image exceeds the 6 MB limit.',
        };
      }
      if (res.status === 415) {
        return {
          ok: false,
          errorCode: 'invalid_type',
          message: 'Unsupported image format. Use JPEG, PNG, or WebP.',
        };
      }
      if (res.status === 503) {
        return {
          ok: false,
          errorCode: 'not_configured',
          message: 'Receipt vision is not configured on the cloud server yet.',
        };
      }
      return {
        ok: false,
        errorCode: 'provider_error',
        message: `Receipt analysis failed (HTTP ${res.status}).`,
      };
    }

    const json = (await res.json()) as {
      provider?: unknown;
      model?: unknown;
      items?: unknown;
      notes?: unknown;
    };

    const parsed = parseAiReceiptResponse(
      JSON.stringify({ items: json?.items ?? [], notes: json?.notes }),
      { todayYmd, defaultType },
    );

    if (parsed.items.length === 0) {
      return {
        ok: false,
        errorCode: 'empty_result',
        message: parsed.notes || 'No readable transactions were found in this image.',
      };
    }

    return {
      ok: true,
      provider: typeof json?.provider === 'string' && json.provider ? json.provider : 'google',
      model: typeof json?.model === 'string' && json.model ? json.model : 'gemini-3.5-flash-lite',
      items: parsed.items,
      notes: parsed.notes,
    };
  } catch (err) {
    if (didTimeout) {
      return {
        ok: false,
        errorCode: 'timeout',
        message: 'Receipt analysis timed out. Please try again.',
      };
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: 'offline',
      message: redactErrorText(
        rawMsg ? `Unable to reach the cloud service (${rawMsg}).` : 'You appear to be offline.',
        secrets,
      ),
    };
  } finally {
    clearTimeout(timer);
  }
}
