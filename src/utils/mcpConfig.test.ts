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
    expect(buildMcpEndpointUrl('http://localhost:54321/')).toBe(
      'http://localhost:54321/functions/v1/prumo-mcp',
    );
    expect(buildMcpEndpointUrl('http://[::1]:54321/')).toBe(
      'http://[::1]:54321/functions/v1/prumo-mcp',
    );
  });

  it('does not double-append when full MCP endpoint is provided and strips query/hash', () => {
    expect(
      buildMcpEndpointUrl('https://proj.supabase.co/functions/v1/prumo-mcp/?debug=1#frag'),
    ).toBe('https://proj.supabase.co/functions/v1/prumo-mcp');
  });

  it('rejects non-http(s), non-localhost http, credentialed, and malformed URLs cleanly', () => {
    expect(buildMcpEndpointUrl('ftp://proj.supabase.co')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('http://proj.supabase.co')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('http://example.com/functions/v1/prumo-mcp')).toBe(
      DEFAULT_MCP_ENDPOINT_URL,
    );
    expect(buildMcpEndpointUrl('https://user:pass@proj.supabase.co')).toBe(
      DEFAULT_MCP_ENDPOINT_URL,
    );
    expect(buildMcpEndpointUrl('javascript:alert(1)')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('not a url')).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(buildMcpEndpointUrl('https://proj.supabase.co with spaces')).toBe(
      DEFAULT_MCP_ENDPOINT_URL,
    );
  });
});

describe('maskMcpToken', () => {
  it('shows up to 12 leading characters and masks the tail', () => {
    const raw = 'prm_0123456789abcdef0123456789abcdef0123456789ab';
    const masked = maskMcpToken(raw);
    expect(masked).toBe('prm_01234567••••');
    expect(masked).not.toContain('89abcdef0123456789abcdef0123456789ab');
    expect(masked.length).toBe(16);

    const legacy = 'prumo_mcp_abc123456789secretTail999';
    const legacyMasked = maskMcpToken(legacy);
    expect(legacyMasked).toBe('prumo_mcp_ab••••');
    expect(legacyMasked).not.toContain('secretTail999');
    expect(legacyMasked.length).toBe(16);
  });

  it('handles stored 10-12 char prefixes without duplicating dots', () => {
    expect(maskMcpToken('prumo_mcp_')).toBe('prumo_mcp_••••');
    expect(maskMcpToken('prm_01234567')).toBe('prm_01234567••••');
    expect(maskMcpToken('prumo_123456••••')).toBe('prumo_123456••••');
  });

  it('handles blank and bullet-only inputs safely', () => {
    expect(maskMcpToken('')).toBe('••••');
    expect(maskMcpToken('   ')).toBe('••••');
    expect(maskMcpToken('••••')).toBe('••••');
  });
});

describe('normalizeMcpScopes', () => {
  it('deduplicates, trims, and filters invalid and prototype scopes', () => {
    expect(ALL_MCP_SCOPES).toEqual(['transactions:read', 'transactions:write']);
    expect(
      normalizeMcpScopes([
        'transactions:read',
        ' transactions:write ',
        'transactions:read',
        'admin:all',
        '__proto__',
        'constructor',
        'toString',
        'hasOwnProperty',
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
  it('accepts trimmed labels between 1 and 80 characters and replaces control chars', () => {
    expect(validateMcpTokenLabel('  Claude Desktop  ')).toEqual({
      ok: true,
      label: 'Claude Desktop',
    });
    expect(validateMcpTokenLabel('Claude\nDesktop')).toEqual({
      ok: true,
      label: 'Claude Desktop',
    });
    expect(validateMcpTokenLabel('x')).toEqual({ ok: true, label: 'x' });
    const eighty = 'a'.repeat(80);
    expect(validateMcpTokenLabel(eighty)).toEqual({ ok: true, label: eighty });
  });

  it('rejects empty, control-only, and over-limit labels', () => {
    expect(validateMcpTokenLabel('')).toEqual({ ok: false, error: 'empty' });
    expect(validateMcpTokenLabel('   \n\t  ')).toEqual({ ok: false, error: 'empty' });
    expect(validateMcpTokenLabel('\x00\x07\x1f')).toEqual({ ok: false, error: 'empty' });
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

  it('rejects out-of-range, huge, infinite, and non-integer values', () => {
    expect(validateMcpExpiryDays(0)).toBe('invalid');
    expect(validateMcpExpiryDays(-7)).toBe('invalid');
    expect(validateMcpExpiryDays(366)).toBe('invalid');
    expect(validateMcpExpiryDays(1e9)).toBe('invalid');
    expect(validateMcpExpiryDays(Number.MAX_SAFE_INTEGER)).toBe('invalid');
    expect(validateMcpExpiryDays(30.5)).toBe('invalid');
    expect(validateMcpExpiryDays(Number.NaN)).toBe('invalid');
    expect(validateMcpExpiryDays(Number.POSITIVE_INFINITY)).toBe('invalid');
    expect(validateMcpExpiryDays(Number.NEGATIVE_INFINITY)).toBe('invalid');
  });
});

describe('isMcpSchemaMissingError', () => {
  it('detects Postgres/PostgREST schema-missing error codes', () => {
    expect(isMcpSchemaMissingError({ code: '42P01', message: 'relation missing' })).toBe(true);
    expect(isMcpSchemaMissingError({ code: '42883', message: 'function missing' })).toBe(true);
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
          tokenPlaceholder: 'prm_demo_token_placeholder',
          backupPath: '/Users/gustavo/Documents/prumo-backup.json',
        });
        const parsed = JSON.parse(snippet) as {
          mcpServers: {
            prumo: {
              command?: string;
              args?: string[];
              url?: string;
              serverUrl?: string;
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
            'prm_demo_token_placeholder',
          ]);
        } else if (client === 'antigravity') {
          expect(parsed.mcpServers.prumo.serverUrl).toBe(
            'https://demo.supabase.co/functions/v1/prumo-mcp',
          );
          expect(parsed.mcpServers.prumo.url).toBeUndefined();
          expect(parsed.mcpServers.prumo.headers).toEqual({
            Authorization: 'Bearer prm_demo_token_placeholder',
          });
        } else {
          expect(parsed.mcpServers.prumo.url).toBe(
            'https://demo.supabase.co/functions/v1/prumo-mcp',
          );
          expect(parsed.mcpServers.prumo.serverUrl).toBeUndefined();
          expect(parsed.mcpServers.prumo.headers).toEqual({
            Authorization: 'Bearer prm_demo_token_placeholder',
          });
        }
      }
    }
  });

  it('falls back to safe defaults for blank, masked, control-char, or insecure inputs', () => {
    const remoteCursor = JSON.parse(
      buildClientConfigSnippet({
        client: 'cursor',
        mode: 'remote_http',
        endpointUrl: 'http://remote.example.com/functions/v1/prumo-mcp',
        tokenPlaceholder: 'prm_01234567••••',
      }),
    ) as { mcpServers: { prumo: { url: string; headers: { Authorization: string } } } };

    expect(remoteCursor.mcpServers.prumo.url).toBe(DEFAULT_MCP_ENDPOINT_URL);
    expect(remoteCursor.mcpServers.prumo.headers.Authorization).toBe(
      `Bearer ${DEFAULT_MCP_TOKEN_PLACEHOLDER}`,
    );

    const injectedToken = JSON.parse(
      buildClientConfigSnippet({
        client: 'antigravity',
        mode: 'remote_http',
        endpointUrl: 'https://demo.supabase.co/functions/v1/prumo-mcp',
        tokenPlaceholder: 'prm_bad\r\nX-Injected: 1',
      }),
    ) as { mcpServers: { prumo: { serverUrl: string; headers: { Authorization: string } } } };

    expect(injectedToken.mcpServers.prumo.serverUrl).toBe(
      'https://demo.supabase.co/functions/v1/prumo-mcp',
    );
    expect(injectedToken.mcpServers.prumo.headers.Authorization).toBe(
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

  it('safely JSON-escapes quotes and backslashes in custom paths and tokens', () => {
    const trickyPath = 'C:\\Users\\Alice\\my "prumo" backup.json';
    const localSnippet = buildClientConfigSnippet({
      client: 'claude_desktop',
      mode: 'local_stdio',
      backupPath: trickyPath,
    });
    const parsedLocal = JSON.parse(localSnippet) as { mcpServers: { prumo: { args: string[] } } };
    expect(parsedLocal.mcpServers.prumo.args).toEqual([
      DEFAULT_MCP_STDIO_SCRIPT_PATH,
      '--backup',
      trickyPath,
    ]);

    const trickyToken = 'token-"quoted"\\tail';
    const remoteSnippet = buildClientConfigSnippet({
      client: 'cursor',
      mode: 'remote_http',
      endpointUrl: 'https://demo.supabase.co/functions/v1/prumo-mcp',
      tokenPlaceholder: trickyToken,
    });
    const parsedRemote = JSON.parse(remoteSnippet) as {
      mcpServers: { prumo: { headers: { Authorization: string } } };
    };
    expect(parsedRemote.mcpServers.prumo.headers.Authorization).toBe(`Bearer ${trickyToken}`);
  });
});
