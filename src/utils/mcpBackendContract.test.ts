import { describe, expect, it } from 'vitest';

const fs = require('node:fs') as { readFileSync(filePath: string, encoding: string): string };
const path = require('node:path') as { join(...parts: string[]): string };

const REPO_ROOT = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const MIGRATION_SQL = fs.readFileSync(
  path.join(REPO_ROOT, 'supabase/migrations/0007_mcp_tokens.sql'),
  'utf8',
);
const DENO_JSON = fs.readFileSync(
  path.join(REPO_ROOT, 'supabase/functions/prumo-mcp/deno.json'),
  'utf8',
);
const EDGE_SOURCE = fs.readFileSync(
  path.join(REPO_ROOT, 'supabase/functions/prumo-mcp/index.ts'),
  'utf8',
);

function extractFunctionBody(source: string, fnName: string): string {
  const asyncIdx = source.indexOf(`async function ${fnName}(`);
  const syncIdx = source.indexOf(`function ${fnName}(`);
  const startIdx = asyncIdx >= 0 ? asyncIdx : syncIdx;
  expect(startIdx).toBeGreaterThan(-1);

  const paramsOpen = source.indexOf('(', startIdx);
  let parenDepth = 0;
  let paramsClose = -1;
  for (let i = paramsOpen; i < source.length; i++) {
    if (source[i] === '(') parenDepth++;
    else if (source[i] === ')') {
      parenDepth--;
      if (parenDepth === 0) {
        paramsClose = i;
        break;
      }
    }
  }
  expect(paramsClose).toBeGreaterThan(-1);

  let angleDepth = 0;
  let braceDepth = 0;
  let openBrace = -1;
  for (let i = paramsClose + 1; i < source.length; i++) {
    const ch = source[i];
    if (ch === '<') angleDepth++;
    else if (ch === '>' && angleDepth > 0) angleDepth--;
    else if (ch === '{') {
      if (angleDepth === 0 && braceDepth === 0) {
        openBrace = i;
        break;
      }
      braceDepth++;
    } else if (ch === '}' && braceDepth > 0) {
      braceDepth--;
    }
  }
  expect(openBrace).toBeGreaterThan(-1);

  let depth = 0;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  throw new Error(`Could not find closing brace for ${fnName}`);
}

describe('MCP SQL migration security & schema invariants (0007_mcp_tokens.sql)', () => {
  it('enables and forces RLS on both mcp_tokens and mcp_audit_log', () => {
    for (const table of ['mcp_tokens', 'mcp_audit_log']) {
      expect(MIGRATION_SQL).toMatch(
        new RegExp(`ALTER\\s+TABLE\\s+public\\.${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY;`, 'i'),
      );
      expect(MIGRATION_SQL).toMatch(
        new RegExp(`ALTER\\s+TABLE\\s+public\\.${table}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY;`, 'i'),
      );
    }
  });

  it('prevents direct client INSERT/UPDATE policies on mcp_tokens and mcp_audit_log', () => {
    expect(MIGRATION_SQL).toMatch(/CREATE POLICY "mcp_tokens_select_own"[\s\S]*?FOR SELECT TO authenticated/i);
    expect(MIGRATION_SQL).toMatch(/CREATE POLICY "mcp_tokens_delete_own"[\s\S]*?FOR DELETE TO authenticated/i);
    expect(MIGRATION_SQL).not.toMatch(/ON public\.mcp_tokens[\s\S]*?FOR (?:INSERT|UPDATE)/i);

    expect(MIGRATION_SQL).toMatch(/CREATE POLICY "mcp_audit_log_select_own"[\s\S]*?FOR SELECT TO authenticated/i);
    expect(MIGRATION_SQL).not.toMatch(/ON public\.mcp_audit_log[\s\S]*?FOR (?:INSERT|UPDATE|DELETE)/i);
  });

  it('defines immutable owner/hash trigger on mcp_tokens', () => {
    expect(MIGRATION_SQL).toContain('CREATE TRIGGER trg_mcp_tokens_owner_immutable');
    expect(MIGRATION_SQL).toContain('NEW.user_id IS DISTINCT FROM OLD.user_id');
    expect(MIGRATION_SQL).toContain('NEW.token_hash IS DISTINCT FROM OLD.token_hash');
    expect(MIGRATION_SQL).toContain('NEW.token_prefix IS DISTINCT FROM OLD.token_prefix');
  });

  it('defines partial unique idempotency index and active token hash index', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_audit_log_idempotency\s+ON public\.mcp_audit_log\(user_id, idempotency_key\)\s+WHERE idempotency_key IS NOT NULL;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_mcp_tokens_active_hash\s+ON public\.mcp_tokens\(token_hash\)\s+WHERE revoked_at IS NULL;/i,
    );
  });

  it('hashes tokens with SHA-256 + gen_random_bytes under SET search_path = public, extensions and limits active tokens', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE OR REPLACE FUNCTION public\.create_mcp_token\([\s\S]*?SET search_path = public, extensions/i,
    );
    expect(MIGRATION_SQL).toContain("gen_random_bytes(24)");
    expect(MIGRATION_SQL).toContain("digest(convert_to(raw_token, 'UTF8'), 'sha256')");
    expect(MIGRATION_SQL).toContain('active_count >= 20');
  });

  it('revokes execute privileges from PUBLIC and anon on all MCP RPCs and delete_my_account()', () => {
    expect(MIGRATION_SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.create_mcp_token\(TEXT, TEXT\[\], INTEGER, TEXT, TEXT\) FROM PUBLIC, anon;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.create_mcp_token\(TEXT, TEXT\[\], INTEGER, TEXT, TEXT\) TO authenticated;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.revoke_mcp_token\(UUID\) FROM PUBLIC, anon;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.revoke_mcp_token\(UUID\) TO authenticated;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /REVOKE ALL ON FUNCTION public\.delete_my_account\(\) FROM PUBLIC, anon;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.delete_my_account\(\) TO authenticated;/i,
    );
  });

  it('updates delete_my_account() to delete mcp_audit_log, mcp_tokens, and all 11 tables from 0006 before auth.users', () => {
    const fnStart = MIGRATION_SQL.indexOf('CREATE OR REPLACE FUNCTION public.delete_my_account()');
    expect(fnStart).toBeGreaterThan(-1);
    const fnBody = MIGRATION_SQL.slice(fnStart);

    const expectedOrder = [
      'public.mcp_audit_log',
      'public.mcp_tokens',
      'public.telegram_imports',
      'public.telegram_pairing_codes',
      'public.telegram_links',
      'public.tag_keywords',
      'public.transactions',
      'public.credit_cards',
      'public.budget_categories',
      'public.tags',
      'public.daily_status',
      'public.user_config',
      'auth.users',
    ];

    const authUsersPos = fnBody.indexOf('DELETE FROM auth.users');
    expect(authUsersPos).toBeGreaterThan(-1);

    for (const table of expectedOrder) {
      const pos = fnBody.indexOf(`DELETE FROM ${table}`);
      expect(pos).toBeGreaterThan(-1);
      if (table !== 'auth.users') {
        expect(pos).toBeLessThan(authUsersPos);
      }
    }
  });
});

describe('prumo-mcp Edge Function contract & security invariants', () => {
  it('configures @supabase/supabase-js in deno.json', () => {
    const parsed = JSON.parse(DENO_JSON) as { imports?: Record<string, string> };
    expect(parsed.imports?.['@supabase/supabase-js']).toBe('npm:@supabase/supabase-js@2');
  });

  it('handles OPTIONS CORS preflight, GET health, and POST JSON-RPC 2.0 fail-closed on missing env', () => {
    expect(EDGE_SOURCE).toContain("'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id'");
    expect(EDGE_SOURCE).toContain("if (req.method === 'OPTIONS')");
    expect(EDGE_SOURCE).toContain("if (req.method === 'GET')");
    expect(EDGE_SOURCE).toMatch(/if\s*\(\s*!supabaseUrl\s*\|\|\s*!serviceRoleKey\s*\)\s*\{[\s\S]*?status:\s*500/);
  });

  it('authenticates Bearer prm_ tokens using SHA-256 + constant-time timingSafeEqual and checks revocation/expiry', () => {
    const timingBody = extractFunctionBody(EDGE_SOURCE, 'timingSafeEqual');
    expect(timingBody).toContain('ab.length ^ bb.length');
    expect(timingBody).not.toMatch(/if\s*\(\s*ab\.length\s*!==\s*bb\.length\s*\)\s*return\s+false/);

    const authBody = extractFunctionBody(EDGE_SOURCE, 'authenticateBearerToken');
    expect(authBody).toContain("rawToken.startsWith('prm_')");
    expect(authBody).toContain('sha256Hex(rawToken)');
    expect(authBody).toContain('!timingSafeEqual(storedHash, tokenHash)');
    expect(authBody).toContain('tokenRow.revoked_at !== null');
    expect(authBody).toContain('tokenRow.expires_at');
    expect(authBody).toContain('last_used_at');
    expect(EDGE_SOURCE).toContain("crypto.subtle.digest('SHA-256'");
  });

  it('enforces transactions:read and transactions:write scopes with JSON-RPC error -32001', () => {
    expect(EDGE_SOURCE).toContain("throw { code: -32001, message: 'Missing required scope: transactions:read' }");
    expect(EDGE_SOURCE).toContain("throw { code: -32001, message: 'Missing required scope: transactions:write' }");
    expect(EDGE_SOURCE).toContain("jsonRpcError(id, -32001, 'Missing required scope: transactions:read')");
  });

  it('implements all required MCP JSON-RPC methods and protocol version 2025-03-26', () => {
    expect(EDGE_SOURCE).toContain("const PROTOCOL_VERSION = '2025-03-26'");
    for (const method of [
      'initialize',
      'notifications/initialized',
      'ping',
      'tools/list',
      'tools/call',
      'resources/list',
      'resources/read',
      'prompts/list',
      'prompts/get',
    ]) {
      expect(EDGE_SOURCE).toContain(`'${method}'`);
    }
  });

  it('implements all 12 tools, 3 resources, and 2 prompts', () => {
    const tools = [
      'add_transaction',
      'add_recurring_transaction',
      'add_installment_purchase',
      'add_split_transaction',
      'quick_add_text',
      'import_receipt_text',
      'batch_add_transactions',
      'import_bank_statement',
      'list_tags_and_cards',
      'list_transactions',
      'update_transaction',
      'undo_transactions',
    ];
    for (const tool of tools) {
      expect(EDGE_SOURCE).toContain(`name: '${tool}'`);
    }

    for (const uri of ['prumo://tags', 'prumo://credit-cards', 'prumo://summary/current-month']) {
      expect(EDGE_SOURCE).toContain(`uri: '${uri}'`);
    }

    for (const prompt of ['log-expense-from-text', 'audit-and-import-statement']) {
      expect(EDGE_SOURCE).toContain(`name: '${prompt}'`);
    }
  });

  it('enforces idempotency replay, fresh LWW updated_at, nullable tag_id/card_id, soft deletes, bounds, and log sanitization', () => {
    expect(EDGE_SOURCE).toContain('checkIdempotencyReplay');
    expect(EDGE_SOURCE).toContain('replayed: true');
    expect(EDGE_SOURCE).toContain('updated_at: nowIso');
    expect(EDGE_SOURCE).toContain('deleted_at: nowIso, updated_at: nowIso');
    expect(EDGE_SOURCE).toContain('coerceNullableUuid');
    expect(EDGE_SOURCE).toContain("resolvedType === 'credit' ? coerceNullableUuid(");
    expect(EDGE_SOURCE).toContain('sanitizeForLogs');
    expect(EDGE_SOURCE).toContain('const MAX_BATCH_ITEMS = 50');
    expect(EDGE_SOURCE).toContain('const MIN_INSTALLMENTS = 2');
    expect(EDGE_SOURCE).toContain('const MAX_INSTALLMENTS = 48');
    expect(EDGE_SOURCE).toContain('const MAX_STATEMENT_ITEMS = 200');
    expect(EDGE_SOURCE).toContain('const MAX_RECEIPT_ITEMS = 25');
    expect(EDGE_SOURCE).toContain('const MAX_QUERY_LIMIT = 100');
  });
});
