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
  status: 'ok' | 'error' | 'undone';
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

function normalizeTxType(raw: unknown, fallback: McpTransactionType = 'daily'): McpTransactionType {
  if (typeof raw === 'string' && VALID_TX_TYPES.has(raw as McpTransactionType)) {
    return raw as McpTransactionType;
  }
  return fallback;
}

function normalizeAuditStatus(raw: unknown): McpAuditLogItem['status'] {
  if (typeof raw !== 'string') return 'ok';
  const lower = raw.trim().toLowerCase();
  if (lower === 'undone') return 'undone';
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

  const [tokensRes, auditRes] = await Promise.all([
    supabase
      .from('mcp_tokens')
      .select(
        'id, label, token_prefix, scopes, default_type, timezone, last_used_at, expires_at, revoked_at, created_at',
      )
      .eq('user_id', userId)
      .order('created_at', { ascending: false }),
    supabase
      .from('mcp_audit_log')
      .select('id, token_id, tool_name, status, transaction_ids, error_message, created_at')
      .eq('user_id', userId)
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

  const tokens: McpTokenInfo[] = (tokensRes.data || []).map((row) => ({
    id: String(row.id),
    label: String(row.label || ''),
    tokenPrefix: String(row.token_prefix || ''),
    scopes: normalizeMcpScopes(row.scopes),
    defaultType: normalizeTxType(row.default_type, 'daily'),
    timezone: typeof row.timezone === 'string' && row.timezone ? row.timezone : 'America/Sao_Paulo',
    lastUsedAt: row.last_used_at ? String(row.last_used_at) : null,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    revokedAt: row.revoked_at ? String(row.revoked_at) : null,
    createdAt: String(row.created_at),
  }));

  const auditLogs: McpAuditLogItem[] = (auditRes.data || []).map((row) => {
    const txIds = Array.isArray(row.transaction_ids)
      ? row.transaction_ids.map((id) => String(id)).filter(Boolean)
      : [];
    return {
      id: String(row.id),
      tokenId: row.token_id ? String(row.token_id) : null,
      toolName: String(row.tool_name || 'mcp'),
      status: normalizeAuditStatus(row.status),
      transactionIds: txIds,
      txCount: txIds.length,
      errorMessage: row.error_message ? String(row.error_message) : null,
      createdAt: String(row.created_at),
    };
  });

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
  const timezone =
    typeof params.timezone === 'string' && params.timezone.trim()
      ? params.timezone.trim()
      : 'America/Sao_Paulo';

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
    row && typeof row.raw_token === 'string'
      ? row.raw_token
      : row && typeof row.token === 'string'
        ? row.token
        : '';

  if (!row || !rawToken) {
    throw new Error('Failed to create MCP token');
  }

  return {
    id: String(row.id ?? row.token_id ?? ''),
    rawToken,
    tokenPrefix: String(row.token_prefix ?? rawToken.slice(0, 12)),
    label: String(row.label ?? labelCheck.label),
    scopes: normalizeMcpScopes(row.scopes ?? scopes),
    defaultType: normalizeTxType(row.default_type, defaultType),
    timezone:
      typeof row.timezone === 'string' && row.timezone.trim() ? row.timezone : timezone,
    expiresAt: row.expires_at ? String(row.expires_at) : null,
    createdAt: row.created_at ? String(row.created_at) : new Date().toISOString(),
  };
}

export async function revokeMcpToken(tokenId: string): Promise<boolean> {
  if (!supabase) {
    throw new Error('Supabase is not configured');
  }
  const { data, error } = await supabase.rpc('revoke_mcp_token', {
    p_token_id: tokenId,
  });
  if (error) {
    throw new Error(error.message);
  }
  if (typeof data === 'boolean') return data;
  const row = Array.isArray(data) ? data[0] : data;
  if (row && typeof row === 'object' && 'revoked' in row) {
    return Boolean((row as { revoked: unknown }).revoked);
  }
  return true;
}

export async function undoMcpAuditTransactions(transactionIds: string[]): Promise<string[]> {
  return softDeleteActiveTransactions(transactionIds);
}
