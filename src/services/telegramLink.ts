import { supabase } from '../lib/supabase';
import {
  buildTelegramDeepLink,
  extractTelegramImportPreview,
  isTelegramSchemaMissingError,
  type TelegramImportPreviewItem,
  type TelegramTransactionType,
} from '../utils/telegramReceipt';

export interface TelegramLinkInfo {
  userId: string;
  telegramChatId: number;
  telegramUsername: string | null;
  telegramFirstName: string | null;
  defaultType: TelegramTransactionType;
  timezone: string;
  linkedAt: string;
}

export interface TelegramImportItem {
  id: string;
  sourceKind: 'photo' | 'document' | 'text';
  rawCaption: string | null;
  aiProvider: string | null;
  transactionIds: string[];
  status: 'processing' | 'imported' | 'undone' | 'failed';
  errorMessage: string | null;
  createdAt: string;
  extractedItems: TelegramImportPreviewItem[];
}

export interface TelegramStatusResult {
  configured: boolean;
  schemaMissing: boolean;
  link: TelegramLinkInfo | null;
  imports: TelegramImportItem[];
  error: string | null;
}

export interface PairingCodeResult {
  code: string;
  expiresAt: string;
  command: string;
  deepLink: string | null;
}

export function getTelegramBotUsername(): string | null {
  const raw = process.env.EXPO_PUBLIC_TELEGRAM_BOT_USERNAME?.trim() || '';
  const cleaned = raw.replace(/^@/, '');
  return cleaned ? cleaned : null;
}

export async function fetchTelegramStatus(userId: string): Promise<TelegramStatusResult> {
  if (!supabase) {
    return { configured: false, schemaMissing: false, link: null, imports: [], error: null };
  }

  const [linkRes, importsRes] = await Promise.all([
    supabase
      .from('telegram_links')
      .select(
        'user_id, telegram_chat_id, telegram_username, telegram_first_name, default_type, timezone, linked_at',
      )
      .eq('user_id', userId)
      .maybeSingle(),
    supabase
      .from('telegram_imports')
      .select(
        'id, source_kind, raw_caption, ai_provider, extracted_json, transaction_ids, status, error_message, created_at',
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(15),
  ]);

  if (isTelegramSchemaMissingError(linkRes.error) || isTelegramSchemaMissingError(importsRes.error)) {
    return { configured: true, schemaMissing: true, link: null, imports: [], error: null };
  }

  if (linkRes.error) {
    return {
      configured: true,
      schemaMissing: false,
      link: null,
      imports: [],
      error: linkRes.error.message,
    };
  }

  const linkRow = linkRes.data;
  const link: TelegramLinkInfo | null = linkRow
    ? {
        userId: String(linkRow.user_id),
        telegramChatId: Number(linkRow.telegram_chat_id),
        telegramUsername: (linkRow.telegram_username as string | null) ?? null,
        telegramFirstName: (linkRow.telegram_first_name as string | null) ?? null,
        defaultType: (linkRow.default_type as TelegramTransactionType) || 'daily',
        timezone: (linkRow.timezone as string) || 'America/Sao_Paulo',
        linkedAt: String(linkRow.linked_at),
      }
    : null;

  const imports: TelegramImportItem[] = (importsRes.data || []).map((row) => ({
    id: String(row.id),
    sourceKind: (row.source_kind as 'photo' | 'document' | 'text') || 'photo',
    rawCaption: (row.raw_caption as string | null) ?? null,
    aiProvider: (row.ai_provider as string | null) ?? null,
    transactionIds: Array.isArray(row.transaction_ids)
      ? (row.transaction_ids as string[])
      : [],
    status: (row.status as 'processing' | 'imported' | 'undone' | 'failed') || 'imported',
    errorMessage: (row.error_message as string | null) ?? null,
    createdAt: String(row.created_at),
    extractedItems: extractTelegramImportPreview(row.extracted_json),
  }));

  return {
    configured: true,
    schemaMissing: false,
    link,
    imports,
    error: importsRes.error ? importsRes.error.message : null,
  };
}

export async function generateTelegramPairingCode(): Promise<PairingCodeResult> {
  if (!supabase) {
    throw new Error('Supabase is not configured');
  }

  const { data, error } = await supabase.rpc('create_telegram_pairing_code');
  if (error) {
    throw new Error(error.message);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row.code !== 'string') {
    throw new Error('Failed to generate pairing code');
  }

  const code = row.code.toUpperCase();
  const expiresAt = String(row.expires_at);
  return {
    code,
    expiresAt,
    command: `/start ${code}`,
    deepLink: buildTelegramDeepLink(code, getTelegramBotUsername()),
  };
}

export async function updateTelegramDefaultType(
  userId: string,
  defaultType: TelegramTransactionType,
): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured');
  const { error } = await supabase
    .from('telegram_links')
    .update({ default_type: defaultType, updated_at: new Date().toISOString() })
    .eq('user_id', userId);
  if (error) throw new Error(error.message);
}

export async function disconnectTelegram(userId: string): Promise<void> {
  if (!supabase) throw new Error('Supabase is not configured');
  const { error } = await supabase.from('telegram_links').delete().eq('user_id', userId);
  if (error) throw new Error(error.message);
}
