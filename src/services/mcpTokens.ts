import { supabase } from '../lib/supabase';
import { softDeleteActiveTransactions } from '../hooks/useTransaction';
import {
  isMcpSchemaMissingError,
  normalizeMcpScopes,
  validateMcpExpiryDays,
  validateMcpTokenLabel,
  type McpScope,
} from '../utils/mcpConfig';

export type McpTransactionType = 'income' | 'expense' | 'daily' | 'savings' | 'credit';

export interface McpTokenInfo {
  id: string;
  label: string;
  tokenPrefix: string;
  scopes: McpScope[];
  defaultType: McpTransactionType;
  timezone: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface McpAuditLogItem {
  id: string;
  tokenId: string | null;
  toolName: string;
  status: 'ok' | 'error' | 'undone' | 'processing';
  transactionIds: string[];
  txCount: number;
  errorMessage: string | null;
  createdAt: string;
}

export interface McpStatusResult {
  configured: boolean;
  schemaMissing: boolean;
  tokens: McpTokenInfo[];
  auditLogs: McpAuditLogItem[];
  error: string | null;
}

export interface CreateMcpTokenParams {
  label: string;
  scopes: McpScope[];
  expiresInDays: number | null;
  defaultType?: McpTransactionType;
  timezone?: string;
}

export interface CreatedMcpToken {
  id: string;
  rawToken: string;
  tokenPrefix: string;
  label: string;
  scopes: McpScope[];
  defaultType: McpTransactionType;
  timezone: string;
  expiresAt: string | null;
  createdAt: string;
}

const VALID_TX_TYPES = new Set<McpTransactionType>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

const TIMEZONE_RE = /^[A-Za-z0-9_+/:-]+$/;

function normalizeTxType(raw: unknown, fallback: McpTransactionType = 'daily'): McpTransactionType {
  if (typeof raw === 'string' && VALID_TX_TYPES.has(raw as McpTransactionType)) {
    return raw as McpTransactionType;
  }
  return fallback;
}

function normalizeTimezone(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length >= 1 && trimmed.length <= 80 && TIMEZONE_RE.test(trimmed)) {
      return trimmed;
    }
  }
  return 'America/Sao_Paulo';
}

function asNullableString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed : null;
}

function dedupeStringIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function normalizeAuditStatus(raw: unknown): McpAuditLogItem['status'] {
  if (typeof raw !== 'string') return 'ok';
  const lower = raw.trim().toLowerCase();
  if (lower === 'undone') return 'undone';
  if (lower === 'processing') return 'processing';
  if (lower === 'error' || lower === 'failed') return 'error';
  return 'ok';
}

export async function fetchMcpStatus(userId: string): Promise<McpStatusResult> {
  if (!supabase) {
    return {
      configured: false,
      schemaMissing: false,
      tokens: [],
      auditLogs: [],
      error: null,
    };
  }

  const safeUserId = typeof userId === 'string' ? userId.trim() : '';
  if (!safeUserId) {
    return {
      configured: true,
      schemaMissing: false,
      tokens: [],
      auditLogs: [],
      error: null,
    };
  }

  const [tokensRes, auditRes] = await Promise.all([
    supabase
      .from('mcp_tokens')
      .select(
        'id, label, token_prefix, scopes, default_type, timezone, last_used_at, expires_at, revoked_at, created_at',
      )
      .eq('user_id', safeUserId)
      .order('created_at', { ascending: false }),
    supabase
      .from('mcp_audit_log')
      .select('id, token_id, tool_name, status, transaction_ids, error_message, created_at')
      .eq('user_id', safeUserId)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  if (isMcpSchemaMissingError(tokensRes.error) || isMcpSchemaMissingError(auditRes.error)) {
    return {
      configured: true,
      schemaMissing: true,
      tokens: [],
      auditLogs: [],
      error: null,
    };
  }

  if (tokensRes.error) {
    return {
      configured: true,
      schemaMissing: false,
      tokens: [],
      auditLogs: [],
      error: tokensRes.error.message,
    };
  }

  const rawTokens = Array.isArray(tokensRes.data) ? tokensRes.data : [];
  const tokens: McpTokenInfo[] = rawTokens.map((row) => ({
    id: asNullableString(row.id) ?? '',
    label: typeof row.label === 'string' ? row.label : '',
    tokenPrefix: typeof row.token_prefix === 'string' ? row.token_prefix : '',
    scopes: normalizeMcpScopes(row.scopes),
    defaultType: normalizeTxType(row.default_type, 'daily'),
    timezone: normalizeTimezone(row.timezone),
    lastUsedAt: asNullableString(row.last_used_at),
    expiresAt: asNullableString(row.expires_at),
    revokedAt: asNullableString(row.revoked_at),
    createdAt: asNullableString(row.created_at) ?? '',
  })).filter((tok) => Boolean(tok.id));

  const rawAudit = Array.isArray(auditRes.data) ? auditRes.data : [];
  const auditLogs: McpAuditLogItem[] = rawAudit.map((row) => {
    const txIds = dedupeStringIds(row.transaction_ids);
    return {
      id: asNullableString(row.id) ?? '',
      tokenId: asNullableString(row.token_id),
      toolName: asNullableString(row.tool_name) ?? 'mcp',
      status: normalizeAuditStatus(row.status),
      transactionIds: txIds,
      txCount: txIds.length,
      errorMessage: asNullableString(row.error_message),
      createdAt: asNullableString(row.created_at) ?? '',
    };
  }).filter((item) => Boolean(item.id));

  return {
    configured: true,
    schemaMissing: false,
    tokens,
    auditLogs,
    error: auditRes.error ? auditRes.error.message : null,
  };
}

export async function createMcpToken(params: CreateMcpTokenParams): Promise<CreatedMcpToken> {
  if (!supabase) {
    throw new Error('Supabase is not configured');
  }

  const labelCheck = validateMcpTokenLabel(params.label);
  if (!labelCheck.ok) {
    throw new Error(
      labelCheck.error === 'empty'
        ? 'Token label cannot be empty'
        : 'Token label exceeds 80 characters',
    );
  }

  const scopes = normalizeMcpScopes(params.scopes);
  if (scopes.length === 0) {
    throw new Error('Select at least one MCP scope');
  }

  const expiryDays = validateMcpExpiryDays(params.expiresInDays);
  if (expiryDays === 'invalid') {
    throw new Error('Expiry days must be null or an integer between 1 and 365');
  }

  const defaultType = normalizeTxType(params.defaultType, 'daily');
  const timezone = normalizeTimezone(params.timezone);

  const { data, error } = await supabase.rpc('create_mcp_token', {
    p_label: labelCheck.label,
    p_scopes: scopes,
    p_expires_in_days: expiryDays,
    p_default_type: defaultType,
    p_timezone: timezone,
  });

  if (error) {
    throw new Error(error.message);
  }

  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
  const rawToken =
    row && typeof row.raw_token === 'string' && row.raw_token.trim()
      ? row.raw_token.trim()
      : row && typeof row.token === 'string' && row.token.trim()
        ? row.token.trim()
        : '';
  const id = row ? asNullableString(row.id ?? row.token_id) : null;

  if (!row || !rawToken || !id) {
    throw new Error('Failed to create MCP token');
  }

  return {
    id,
    rawToken,
    tokenPrefix: asNullableString(row.token_prefix) ?? rawToken.slice(0, 12),
    label: asNullableString(row.label) ?? labelCheck.label,
    scopes: normalizeMcpScopes(row.scopes ?? scopes),
    defaultType: normalizeTxType(row.default_type, defaultType),
    timezone: normalizeTimezone(row.timezone ?? timezone),
    expiresAt: asNullableString(row.expires_at),
    createdAt: asNullableString(row.created_at) ?? new Date().toISOString(),
  };
}

export async function revokeMcpToken(tokenId: string): Promise<boolean> {
  if (!supabase) {
    throw new Error('Supabase is not configured');
  }
  const safeTokenId = typeof tokenId === 'string' ? tokenId.trim() : '';
  if (!safeTokenId) {
    throw new Error('Invalid MCP token ID');
  }
  const { data, error } = await supabase.rpc('revoke_mcp_token', {
    p_token_id: safeTokenId,
  });
  if (error) {
    throw new Error(error.message);
  }
  if (typeof data === 'boolean') return data;
  if (data === null || data === undefined) return false;
  const row = Array.isArray(data) ? data[0] : data;
  if (typeof row === 'boolean') return row;
  if (row && typeof row === 'object' && 'revoked' in row) {
    return Boolean((row as { revoked: unknown }).revoked);
  }
  return false;
}

export async function undoMcpAuditTransactions(transactionIds: string[]): Promise<string[]> {
  const uniqueIds = dedupeStringIds(transactionIds);
  if (uniqueIds.length === 0) return [];
  return softDeleteActiveTransactions(uniqueIds);
}
