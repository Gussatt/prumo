import { describe, expect, it } from 'vitest';
import {
  ALL_MCP_SCOPES,
  DEFAULT_MCP_BACKUP_PATH,
  DEFAULT_MCP_ENDPOINT_URL,
  DEFAULT_MCP_STDIO_SCRIPT_PATH,
  DEFAULT_MCP_TOKEN_PLACEHOLDER,
  buildClientConfigSnippet,
  buildMcpEndpointUrl,
  isMcpSchemaMissingError,
  maskMcpToken,
  normalizeMcpScopes,
  validateMcpExpiryDays,
  validateMcpTokenLabel,
  type McpClientId,
  type McpTransportMode,
} from './mcpConfig';

describe('buildMcpEndpointUrl', () => {
  it('returns placeholder endpoint when supabaseUrl is missing or blank', () => {
    expect(buildMcpEndpointUrl(undefined)).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl(null)).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('   ')).toBe(DEFAULT_MCP_ENDPOINT_URL);
  });

  it('strips trailing slashes and appends /functions/v1/prumo-mcp', () => {
    expect(buildMcpEndpointUrl('https://proj.supabase.co')).toBe(
      'https://proj.supabase.co/functions/v1/prumo-mcp',
    );
    expect(buildMcpEndpointUrl('  https://proj.supabase.co///  ')).toBe(
      'https://proj.supabase.co/functions/v1/prumo-mcp',
    );
    expect(buildMcpEndpointUrl('http://127.0.0.1:54321/')).toBe(
      'http://127.0.0.1:54321/functions/v1/prumo-mcp',
    );
  });

  it('does not double-append when full MCP endpoint is provided', () => {
    expect(
      buildMcpEndpointUrl('https://proj.supabase.co/functions/v1/prumo-mcp/'),
    ).toBe('https://proj.supabase.co/functions/v1/prumo-mcp');
  });

  it('rejects non-http(s) and malformed URLs cleanly', () => {
    expect(buildMcpEndpointUrl('ftp://proj.supabase.co')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('javascript:alert(1)')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('not a url')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('https://proj.supabase.co with spaces')).toBe(
      DEFAULT_MCP_ENDPOINT_URL,
    );
  });
});

describe('maskMcpToken', () => {
  it('shows up to 12 leading characters and masks the tail', () => {
    const raw = 'prumo_mcp_abc123456789secretTail999';
    const masked = maskMcpToken(raw);
    expect(masked).toBe('prumo_mcp_ab••••');
    expect(masked).not.toContain('secretTail999');
    expect(masked.length).toBe(16);
  });

  it('handles stored 10-12 char prefixes without duplicating dots', () => {
    expect(maskMcpToken('prumo_mcp_')).toBe('prumo_mcp_••••');
    expect(maskMcpToken('prumo_123456••••')).toBe('prumo_123456••••');
  });

  it('handles blank inputs safely', () => {
    expect(maskMcpToken('')).toBe('••••');
    expect(maskMcpToken('   ')).toBe('••••');
  });
});

describe('normalizeMcpScopes', () => {
  it('deduplicates, trims, and filters invalid scopes', () => {
    expect(ALL_MCP_SCOPES).toEqual(['transactions:read', 'transactions:write']);
    expect(
      normalizeMcpScopes([
        'transactions:read',
        ' transactions:write ',
        'transactions:read',
        'admin:all',
        123,
        null,
      ]),
    ).toEqual(['transactions:read', 'transactions:write']);
  });

  it('returns empty array safely for non-array inputs', () => {
    expect(normalizeMcpScopes(null)).toEqual([]);
    expect(normalizeMcpScopes(undefined)).toEqual([]);
    expect(normalizeMcpScopes('transactions:read')).toEqual([]);
    expect(normalizeMcpScopes({})).toEqual([]);
  });
});

describe('validateMcpTokenLabel', () => {
  it('accepts trimmed labels between 1 and 80 characters', () => {
    expect(validateMcpTokenLabel('  Claude Desktop  ')).toEqual({
      ok: true,
      label: 'Claude Desktop',
    });
    expect(validateMcpTokenLabel('x')).toEqual({ ok: true, label: 'x' });
    const eighty = 'a'.repeat(80);
    expect(validateMcpTokenLabel(eighty)).toEqual({ ok: true, label: eighty });
  });

  it('rejects empty and over-limit labels', () => {
    expect(validateMcpTokenLabel('')).toEqual({ ok: false, error: 'empty' });
    expect(validateMcpTokenLabel('   \n\t  ')).toEqual({ ok: false, error: 'empty' });
    expect(validateMcpTokenLabel('a'.repeat(81))).toEqual({ ok: false, error: 'too_long' });
  });
});

describe('validateMcpExpiryDays', () => {
  it('accepts null/undefined as never-expiring and integers 1..365', () => {
    expect(validateMcpExpiryDays(null)).toBeNull();
    expect(validateMcpExpiryDays(undefined)).toBeNull();
    expect(validateMcpExpiryDays(1)).toBe(1);
    expect(validateMcpExpiryDays(30)).toBe(30);
    expect(validateMcpExpiryDays(90)).toBe(90);
    expect(validateMcpExpiryDays(365)).toBe(365);
  });

  it('rejects out-of-range and non-integer values', () => {
    expect(validateMcpExpiryDays(0)).toBe('invalid');
    expect(validateMcpExpiryDays(-7)).toBe('invalid');
    expect(validateMcpExpiryDays(366)).toBe('invalid');
    expect(validateMcpExpiryDays(30.5)).toBe('invalid');
    expect(validateMcpExpiryDays(Number.NaN)).toBe('invalid');
  });
});

describe('isMcpSchemaMissingError', () => {
  it('detects Postgres/PostgREST schema-missing error codes', () => {
    expect(isMcpSchemaMissingError({ code: '42P01', message: 'relation missing' })).toBe(true);
    expect(isMcpSchemaMissingError({ code: 'PGRST205', message: 'table missing' })).toBe(true);
    expect(isMcpSchemaMissingError({ code: 'PGRST202', message: 'rpc missing' })).toBe(true);
  });

  it('detects missing-table and missing-function messages for MCP symbols', () => {
    expect(
      isMcpSchemaMissingError({
        message: 'relation "public.mcp_tokens" does not exist',
      }),
    ).toBe(true);
    expect(
      isMcpSchemaMissingError({
        message: 'Could not find the table public.mcp_audit_log in the schema cache',
      }),
    ).toBe(true);
    expect(
      isMcpSchemaMissingError({
        message: 'Could not find the function public.create_mcp_token in the schema cache',
      }),
    ).toBe(true);
    expect(
      isMcpSchemaMissingError('function public.revoke_mcp_token(uuid) does not exist'),
    ).toBe(true);
  });

  it('returns false for unrelated errors or nullish values', () => {
    expect(isMcpSchemaMissingError(null)).toBe(false);
    expect(isMcpSchemaMissingError(undefined)).toBe(false);
    expect(isMcpSchemaMissingError({ code: '23505', message: 'duplicate key' })).toBe(false);
    expect(
      isMcpSchemaMissingError({ code: '42501', message: 'permission denied for table mcp_tokens' }),
    ).toBe(false);
    expect(isMcpSchemaMissingError({ message: 'network timeout' })).toBe(false);
  });
});

describe('buildClientConfigSnippet', () => {
  const clients: McpClientId[] = ['claude_desktop', 'cursor', 'antigravity'];
  const modes: McpTransportMode[] = ['remote_http', 'local_stdio'];

  it('generates valid JSON for all 3 clients across both modes', () => {
    for (const client of clients) {
      for (const mode of modes) {
        const snippet = buildClientConfigSnippet({
          client,
          mode,
          endpointUrl: 'https://demo.supabase.co/functions/v1/prumo-mcp',
          tokenPlaceholder: 'prumo_mcp_demo_token',
          backupPath: '/Users/gustavo/Documents/prumo-backup.json',
        });
        const parsed = JSON.parse(snippet) as {
          mcpServers: {
            prumo: {
              command?: string;
              args?: string[];
              url?: string;
              headers?: Record<string, string>;
            };
          };
        };
        expect(parsed.mcpServers).toBeDefined();
        expect(parsed.mcpServers.prumo).toBeDefined();

        if (mode === 'local_stdio') {
          expect(parsed.mcpServers.prumo.command).toBe('node');
          expect(parsed.mcpServers.prumo.args).toEqual([
            DEFAULT_MCP_STDIO_SCRIPT_PATH,
            '--backup',
            '/Users/gustavo/Documents/prumo-backup.json',
          ]);
        } else if (client === 'claude_desktop') {
          expect(parsed.mcpServers.prumo.command).toBe('node');
          expect(parsed.mcpServers.prumo.args).toEqual([
            DEFAULT_MCP_STDIO_SCRIPT_PATH,
            '--url',
            'https://demo.supabase.co/functions/v1/prumo-mcp',
            '--token',
            'prumo_mcp_demo_token',
          ]);
        } else {
          expect(parsed.mcpServers.prumo.url).toBe(
            'https://demo.supabase.co/functions/v1/prumo-mcp',
          );
          expect(parsed.mcpServers.prumo.headers).toEqual({
            Authorization: 'Bearer prumo_mcp_demo_token',
          });
        }
      }
    }
  });

  it('falls back to safe defaults when optional arguments are blank', () => {
    const remoteCursor = JSON.parse(
      buildClientConfigSnippet({
        client: 'cursor',
        mode: 'remote_http',
        endpointUrl: 'not-valid',
        tokenPlaceholder: '',
      }),
    ) as { mcpServers: { prumo: { url: string; headers: { Authorization: string } } } };

    expect(remoteCursor.mcpServers.prumo.url).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(remoteCursor.mcpServers.prumo.headers.Authorization).toBe(
      `Bearer ${DEFAULT_MCP_TOKEN_PLACEHOLDER}`,
    );

    const localAntigravity = JSON.parse(
      buildClientConfigSnippet({
        client: 'antigravity',
        mode: 'local_stdio',
        backupPath: '   ',
      }),
    ) as { mcpServers: { prumo: { args: string[] } } };

    expect(localAntigravity.mcpServers.prumo.args).toEqual([
      DEFAULT_MCP_STDIO_SCRIPT_PATH,
      '--backup',
      DEFAULT_MCP_BACKUP_PATH,
    ]);
  });
});
