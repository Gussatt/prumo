export type McpScope = 'transactions:read' | 'transactions:write';

export const ALL_MCP_SCOPES: readonly McpScope[] = [
  'transactions:read',
  'transactions:write',
] as const;

export type McpClientId = 'claude_desktop' | 'cursor' | 'antigravity';
export type McpTransportMode = 'remote_http' | 'local_stdio';

export const DEFAULT_MCP_ENDPOINT_URL =
  'https://<YOUR_PROJECT>.supabase.co/functions/v1/prumo-mcp';
export const DEFAULT_MCP_TOKEN_PLACEHOLDER = '<YOUR_PRUMO_MCP_TOKEN>';
export const DEFAULT_MCP_BACKUP_PATH = '/path/to/prumo-backup.json';
export const DEFAULT_MCP_STDIO_SCRIPT_PATH = '/path/to/prumo/scripts/prumo-mcp-stdio.mjs';

const VALID_SCOPES = new Set<string>(ALL_MCP_SCOPES);

const MCP_SCHEMA_IDENTIFIERS = [
  'mcp_tokens',
  'mcp_audit_log',
  'create_mcp_token',
  'revoke_mcp_token',
];

const SCHEMA_MISSING_PHRASES = [
  'does not exist',
  'could not find',
  'not found',
  'schema cache',
  'undefined_table',
  'undefined_function',
];

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1';
}

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      out += raw[i];
    }
  }
  return out;
}

function replaceControlCharsWithSpace(raw: string): string {
  let out = '';
  let inControl = false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      if (!inControl) {
        out += ' ';
        inControl = true;
      }
    } else {
      out += raw[i];
      inControl = false;
    }
  }
  return out;
}

function parseSafeHttpUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || hasControlChar(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return null;
    }
    if (parsed.protocol === 'https:') {
      return parsed.hostname ? parsed : null;
    }
    if (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildMcpEndpointUrl(supabaseUrl?: string | null): string {
  if (typeof supabaseUrl !== 'string') return DEFAULT_MCP_ENDPOINT_URL;
  const trimmed = supabaseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_MCP_ENDPOINT_URL;

  const parsed = parseSafeHttpUrl(trimmed);
  if (!parsed) return DEFAULT_MCP_ENDPOINT_URL;

  const basePath = parsed.pathname.replace(/\/+$/, '');
  const base = `${parsed.origin}${basePath}`;
  if (base.endsWith('/functions/v1/prumo-mcp')) {
    return base;
  }
  return `${base}/functions/v1/prumo-mcp`;
}

export function maskMcpToken(rawTokenOrPrefix: string): string {
  if (typeof rawTokenOrPrefix !== 'string') return '••••';
  const cleaned = rawTokenOrPrefix.trim().replace(/•+$/, '');
  if (!cleaned) return '••••';
  const prefixLength = Math.min(12, cleaned.length);
  return `${cleaned.slice(0, prefixLength)}••••`;
}

export function normalizeMcpScopes(scopes: unknown): McpScope[] {
  if (!Array.isArray(scopes)) return [];
  const seen = new Set<McpScope>();
  const result: McpScope[] = [];
  for (const item of scopes) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (VALID_SCOPES.has(trimmed)) {
      const scope = trimmed as McpScope;
      if (!seen.has(scope)) {
        seen.add(scope);
        result.push(scope);
      }
    }
  }
  return result;
}

export function validateMcpTokenLabel(
  raw: string,
): { ok: true; label: string } | { ok: false; error: 'empty' | 'too_long' } {
  const label = typeof raw === 'string' ? replaceControlCharsWithSpace(raw).trim() : '';
  if (label.length === 0) {
    return { ok: false, error: 'empty' };
  }
  if (label.length > 80) {
    return { ok: false, error: 'too_long' };
  }
  return { ok: true, label };
}

export function validateMcpExpiryDays(
  raw: number | null | undefined,
): number | null | 'invalid' {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return 'invalid';
  if (raw < 1 || raw > 365) return 'invalid';
  return raw;
}

export function isMcpSchemaMissingError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'string') {
    const msg = err.toLowerCase();
    return (
      MCP_SCHEMA_IDENTIFIERS.some((id) => msg.includes(id)) &&
      SCHEMA_MISSING_PHRASES.some((phrase) => msg.includes(phrase))
    );
  }
  if (typeof err !== 'object') return false;
  const obj = err as { code?: unknown; message?: unknown };
  const code = typeof obj.code === 'string' ? obj.code.trim() : '';
  if (code === '42P01' || code === '42883' || code === 'PGRST205' || code === 'PGRST202') {
    return true;
  }
  const msg = typeof obj.message === 'string' ? obj.message.toLowerCase() : '';
  if (!msg) return false;
  return (
    MCP_SCHEMA_IDENTIFIERS.some((id) => msg.includes(id)) &&
    SCHEMA_MISSING_PHRASES.some((phrase) => msg.includes(phrase))
  );
}

export interface BuildClientConfigParams {
  client: McpClientId;
  mode: McpTransportMode;
  endpointUrl?: string | null;
  tokenPlaceholder?: string | null;
  backupPath?: string | null;
}

function resolveEndpointForSnippet(endpointUrl?: string | null): string {
  if (typeof endpointUrl !== 'string') return DEFAULT_MCP_ENDPOINT_URL;
  const trimmed = endpointUrl.trim().replace(/\/+$/, '');
  if (!trimmed) return DEFAULT_MCP_ENDPOINT_URL;
  if (trimmed === DEFAULT_MCP_ENDPOINT_URL) return DEFAULT_MCP_ENDPOINT_URL;
  const parsed = parseSafeHttpUrl(trimmed);
  if (!parsed) return DEFAULT_MCP_ENDPOINT_URL;
  const basePath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${basePath}`;
}

export function buildClientConfigSnippet({
  client,
  mode,
  endpointUrl,
  tokenPlaceholder,
  backupPath,
}: BuildClientConfigParams): string {
  const resolvedUrl = resolveEndpointForSnippet(endpointUrl);
  const rawToken =
    typeof tokenPlaceholder === 'string' ? tokenPlaceholder.trim() : '';
  const hasControlChars = rawToken ? hasControlChar(rawToken) : false;
  const resolvedToken =
    rawToken && !hasControlChars && !rawToken.includes('•')
      ? rawToken
      : DEFAULT_MCP_TOKEN_PLACEHOLDER;
  const cleanedBackupPath =
    typeof backupPath === 'string' ? stripControlChars(backupPath).trim() : '';
  const resolvedBackupPath = cleanedBackupPath || DEFAULT_MCP_BACKUP_PATH;

  if (mode === 'local_stdio') {
    const config = {
      mcpServers: {
        prumo: {
          command: 'node',
          args: [DEFAULT_MCP_STDIO_SCRIPT_PATH, '--backup', resolvedBackupPath],
        },
      },
    };
    return JSON.stringify(config, null, 2);
  }

  if (client === 'claude_desktop') {
    const config = {
      mcpServers: {
        prumo: {
          command: 'node',
          args: [
            DEFAULT_MCP_STDIO_SCRIPT_PATH,
            '--url',
            resolvedUrl,
            '--token',
            resolvedToken,
          ],
        },
      },
    };
    return JSON.stringify(config, null, 2);
  }

  if (client === 'antigravity') {
    const config = {
      mcpServers: {
        prumo: {
          serverUrl: resolvedUrl,
          headers: {
            Authorization: `Bearer ${resolvedToken}`,
          },
        },
      },
    };
    return JSON.stringify(config, null, 2);
  }

  // Cursor supports Streamable HTTP url + Authorization header
  const config = {
    mcpServers: {
      prumo: {
        url: resolvedUrl,
        headers: {
          Authorization: `Bearer ${resolvedToken}`,
        },
      },
    },
  };
  return JSON.stringify(config, null, 2);
}
