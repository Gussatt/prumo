import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';

const { createHash } = require('node:crypto') as {
  createHash(alg: string): { update(data: string, enc: string): { digest(fmt: string): string } };
};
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

type DbRow = Record<string, unknown>;

interface FakeDbOptions {
  failLastUsedUpdate?: boolean;
  throwOnAuthLookup?: string;
  throwPostgrestOnTags?: { code: string; message: string };
  failNextTxInsert?: { code: string; message: string };
  failFirstAuditInsert?: { code: string; message: string };
  dropNextTxUpdate?: boolean;
  simulateInsertLatencyMs?: number;
}

class FakeSupabase {
  tables: Record<string, DbRow[]> = {
    mcp_tokens: [],
    mcp_audit_log: [],
    transactions: [],
    tags: [],
    tag_keywords: [],
    credit_cards: [],
    budget_categories: [],
    user_config: [],
  };
  opts: FakeDbOptions = {};
  private seq = 1;

  nextUuid(): string {
    const hex = (this.seq++).toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${hex}`;
  }

  from(table: string) {
    const filters: ((r: DbRow) => boolean)[] = [];
    const orders: { col: string; asc: boolean }[] = [];
    let op: 'select' | 'insert' | 'update' = 'select';
    let payload: DbRow | DbRow[] | null = null;
    let wantCount = false;
    let wantSelect = false;
    let rangeSpec: [number, number] | null = null;
    let limitSpec: number | null = null;
    let mode: 'many' | 'maybeSingle' | 'single' = 'many';

    const matchIlike = (val: unknown, pat: string): boolean => {
      const s = String(val ?? '').toLowerCase();
      let reStr = '^';
      for (let i = 0; i < pat.length; i++) {
        const ch = pat[i];
        if (ch === '\\' && i + 1 < pat.length) {
          reStr += pat[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        } else if (ch === '%') {
          reStr += '.*';
        } else if (ch === '_') {
          reStr += '.';
        } else {
          reStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        }
      }
      reStr += '$';
      return new RegExp(reStr, 'is').test(s);
    };

    const exec = async () => {
      if (table === 'mcp_tokens' && op === 'select' && this.opts.throwOnAuthLookup) {
        throw new Error(this.opts.throwOnAuthLookup);
      }
      if (table === 'tags' && op === 'select' && this.opts.throwPostgrestOnTags) {
        throw this.opts.throwPostgrestOnTags;
      }
      if (table === 'mcp_tokens' && op === 'update' && this.opts.failLastUsedUpdate) {
        throw new Error('telemetry write exploded');
      }

      const store = this.tables[table] ?? (this.tables[table] = []);

      if (op === 'insert') {
        if (table === 'transactions' && this.opts.failNextTxInsert) {
          const err = this.opts.failNextTxInsert;
          this.opts.failNextTxInsert = undefined;
          return { data: null, error: err };
        }
        if (table === 'mcp_audit_log' && this.opts.failFirstAuditInsert) {
          const err = this.opts.failFirstAuditInsert;
          this.opts.failFirstAuditInsert = undefined;
          return { data: null, error: err };
        }
        if (table === 'transactions' && this.opts.simulateInsertLatencyMs) {
          await new Promise((r) => setTimeout(r, this.opts.simulateInsertLatencyMs));
        }

        const rowsToInsert = Array.isArray(payload) ? payload : [payload!];
        const inserted: DbRow[] = [];
        for (const rawRow of rowsToInsert) {
          const row = { ...rawRow };
          if (!row.id) row.id = this.nextUuid();
          if (table === 'mcp_audit_log' && !row.created_at) {
            row.created_at = new Date(Date.now() + this.seq).toISOString();
          }
          if (table === 'mcp_audit_log' && row.idempotency_key !== null && row.idempotency_key !== undefined) {
            const dup = store.some(
              (r) => r.user_id === row.user_id && r.idempotency_key === row.idempotency_key,
            );
            if (dup) {
              return {
                data: null,
                error: {
                  code: '23505',
                  message: 'duplicate key value violates unique constraint "idx_mcp_audit_log_idempotency"',
                },
              };
            }
          }
          if (table === 'transactions') {
            if (row.card_id && !this.tables.credit_cards.some((c) => c.id === row.card_id && c.user_id === row.user_id)) {
              return { data: null, error: { code: '42501', message: 'card_id does not belong to user' } };
            }
            if (row.tag_id && !this.tables.tags.some((t) => t.id === row.tag_id && t.user_id === row.user_id)) {
              return { data: null, error: { code: '42501', message: 'tag_id does not belong to user' } };
            }
          }
          inserted.push(row);
        }
        store.push(...inserted);
        if (mode === 'single') return { data: inserted[0], error: null };
        if (mode === 'maybeSingle') return { data: inserted[0] ?? null, error: null };
        return { data: wantSelect ? inserted : null, error: null };
      }

      if (op === 'update') {
        if (table === 'transactions' && this.opts.dropNextTxUpdate) {
          this.opts.dropNextTxUpdate = false;
          return { data: mode === 'many' ? [] : null, error: null };
        }
        const matched = store.filter((r) => filters.every((f) => f(r)));
        const updated: DbRow[] = [];
        for (const r of matched) {
          // Simulate 0004_sync_lww_and_ownership.sql BEFORE UPDATE trigger on transactions
          if (table === 'transactions' && payload && !Array.isArray(payload) && typeof payload.updated_at === 'string') {
            const oldMs = typeof r.updated_at === 'string' ? Date.parse(r.updated_at) : 0;
            const newMs = Date.parse(payload.updated_at);
            if (newMs < oldMs) continue;
            if (newMs === oldMs && r.deleted_at !== null && payload.deleted_at === null) continue;
          }
          Object.assign(r, payload);
          updated.push({ ...r });
        }
        if (mode === 'maybeSingle') return { data: updated[0] ?? null, error: null };
        if (mode === 'single') {
          return updated[0]
            ? { data: updated[0], error: null }
            : { data: null, error: { code: 'PGRST116', message: 'No rows' } };
        }
        return { data: wantSelect ? updated : null, error: null };
      }

      let rows = store.filter((r) => filters.every((f) => f(r))).map((r) => ({ ...r }));
      const totalCount = rows.length;
      for (const ord of [...orders].reverse()) {
        rows.sort((a, b) => {
          const av = String(a[ord.col] ?? '');
          const bv = String(b[ord.col] ?? '');
          if (av === bv) return 0;
          return ord.asc ? (av < bv ? -1 : 1) : (av > bv ? -1 : 1);
        });
      }
      if (rangeSpec) {
        rows = rows.slice(rangeSpec[0], rangeSpec[1] + 1);
      } else if (limitSpec !== null) {
        rows = rows.slice(0, limitSpec);
      }
      if (mode === 'maybeSingle') return { data: rows[0] ?? null, error: null, count: wantCount ? totalCount : undefined };
      if (mode === 'single') {
        return rows[0]
          ? { data: rows[0], error: null, count: wantCount ? totalCount : undefined }
          : { data: null, error: { code: 'PGRST116', message: 'No rows' } };
      }
      return { data: rows, error: null, count: wantCount ? totalCount : undefined };
    };

    const builder: Record<string, unknown> = {
      select(_cols?: string, opts?: { count?: string }) {
        wantSelect = true;
        if (opts?.count === 'exact') wantCount = true;
        return builder;
      },
      insert(val: DbRow | DbRow[]) {
        op = 'insert';
        payload = val;
        return builder;
      },
      update(val: DbRow) {
        op = 'update';
        payload = val;
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: unknown[]) {
        const set = new Set(vals);
        filters.push((r) => set.has(r[col]));
        return builder;
      },
      is(col: string, val: unknown) {
        filters.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val));
        return builder;
      },
      gte(col: string, val: string) {
        filters.push((r) => String(r[col] ?? '') >= val);
        return builder;
      },
      lte(col: string, val: string) {
        filters.push((r) => String(r[col] ?? '') <= val);
        return builder;
      },
      ilike(col: string, pat: string) {
        filters.push((r) => matchIlike(r[col], pat));
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        orders.push({ col, asc: opts?.ascending !== false });
        return builder;
      },
      range(from: number, to: number) {
        rangeSpec = [from, to];
        return builder;
      },
      limit(n: number) {
        limitSpec = n;
        return builder;
      },
      maybeSingle() {
        mode = 'maybeSingle';
        return builder;
      },
      single() {
        mode = 'single';
        return builder;
      },
      then(onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
        return exec().then(onFulfilled, onRejected);
      },
    };
    return builder;
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

type EdgeHandler = (req: Request) => Promise<Response>;

function loadEdgeHandler(envOverrides?: Record<string, string>): {
  handler: EdgeHandler;
  db: FakeSupabase;
  env: Record<string, string>;
} {
  const db = new FakeSupabase();
  let capturedHandler: EdgeHandler | null = null;
  const env: Record<string, string> = {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'srv-secret-key-do-not-leak',
    ...envOverrides,
  };

  const transpiled = ts.transpileModule(EDGE_SOURCE, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: 'index.ts',
  }).outputText;

  const mockRequire = (spec: string) => {
    if (spec === '@supabase/supabase-js') {
      return {
        createClient: () => db,
      };
    }
    throw new Error(`Unexpected import: ${spec}`);
  };

  const mockDeno = {
    env: {
      get: (k: string) => env[k],
    },
    serve: (handler: EdgeHandler) => {
      capturedHandler = handler;
    },
  };

  const modExports: Record<string, unknown> = {};
  const fn = new Function('require', 'exports', 'module', 'Deno', transpiled);
  fn(mockRequire, modExports, { exports: modExports }, mockDeno);

  const registered = capturedHandler as EdgeHandler | null;
  if (!registered) throw new Error('Deno.serve handler was not registered');
  return { handler: registered, db, env };
}

function seedFixture(db: FakeSupabase) {
  const userA = '11111111-1111-4111-8111-111111111111';
  const userB = '22222222-2222-4222-8222-222222222222';
  const tagFood = 'aaaa1111-1111-4111-8111-111111111111';
  const tagOther = 'bbbb2222-2222-4222-8222-222222222222';
  const cardNu = 'cccc1111-1111-4111-8111-111111111111';
  const cardOther = 'dddd2222-2222-4222-8222-222222222222';
  const fullToken = 'prm_111122223333444455556666777788889999aaaabbbb';
  const readToken = 'prm_read22223333444455556666777788889999aaaabbbb';
  const writeToken = 'prm_writ22223333444455556666777788889999aaaabbbb';
  const emptyScopeToken = 'prm_empt22223333444455556666777788889999aaaabbbb';
  const revokedToken = 'prm_revo22223333444455556666777788889999aaaabbbb';
  const expiredToken = 'prm_expi22223333444455556666777788889999aaaabbbb';
  const badExpToken = 'prm_bade22223333444455556666777788889999aaaabbbb';

  db.tables.tags.push(
    { id: tagFood, user_id: userA, name: 'Alimentação', color: '#ff0000', calc_saldos: true, calc_performance: true, calc_economizado: true, calc_custo_vida: true, calc_diario_medio: true, deleted_at: null },
    { id: tagOther, user_id: userB, name: 'Other', color: '#00ff00', calc_saldos: true, calc_performance: true, calc_economizado: true, calc_custo_vida: true, calc_diario_medio: true, deleted_at: null },
  );
  db.tables.tag_keywords.push({
    id: 'eeee1111-1111-4111-8111-111111111111',
    user_id: userA,
    tag_id: tagFood,
    keyword: 'padaria',
    deleted_at: null,
  });
  db.tables.credit_cards.push(
    { id: cardNu, user_id: userA, name: 'Nubank', closing_day: 5, due_day: 12, color: '#8a05be', deleted_at: null },
    { id: cardOther, user_id: userB, name: 'OtherCard', closing_day: 10, due_day: 20, color: '#000000', deleted_at: null },
  );
  db.tables.mcp_tokens.push(
    { id: 't-full', user_id: userA, label: 'Full', scopes: ['transactions:read', 'transactions:write'], default_type: 'daily', timezone: 'America/Sao_Paulo', token_hash: sha256(fullToken), expires_at: null, revoked_at: null },
    { id: 't-read', user_id: userA, label: 'Read', scopes: ['transactions:read'], default_type: 'daily', timezone: 'America/Sao_Paulo', token_hash: sha256(readToken), expires_at: null, revoked_at: null },
    { id: 't-write', user_id: userA, label: 'Write', scopes: ['transactions:write'], default_type: 'daily', timezone: 'America/Sao_Paulo', token_hash: sha256(writeToken), expires_at: null, revoked_at: null },
    { id: 't-empty', user_id: userA, label: 'Empty', scopes: [], default_type: 'daily', timezone: 'America/Sao_Paulo', token_hash: sha256(emptyScopeToken), expires_at: null, revoked_at: null },
    { id: 't-revoked', user_id: userA, label: 'Revoked', scopes: ['transactions:read'], default_type: 'daily', timezone: 'America/Sao_Paulo', token_hash: sha256(revokedToken), expires_at: null, revoked_at: '2026-01-01T00:00:00.000Z' },
    { id: 't-expired', user_id: userA, label: 'Expired', scopes: ['transactions:read'], default_type: 'daily', timezone: 'America/Sao_Paulo', token_hash: sha256(expiredToken), expires_at: '2020-01-01T00:00:00.000Z', revoked_at: null },
    { id: 't-badexp', user_id: userA, label: 'BadExp', scopes: ['transactions:read'], default_type: 'daily', timezone: 'America/Sao_Paulo', token_hash: sha256(badExpToken), expires_at: 'not-a-valid-date', revoked_at: null },
  );

  return {
    userA,
    userB,
    tagFood,
    tagOther,
    cardNu,
    cardOther,
    fullToken,
    readToken,
    writeToken,
    emptyScopeToken,
    revokedToken,
    expiredToken,
    badExpToken,
  };
}

async function rpcPost(
  handler: (req: Request) => Promise<Response>,
  token: string | null,
  body: unknown,
  extraHeaders?: Record<string, string>,
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...extraHeaders,
  };
  if (token !== null) headers.Authorization = token;
  const req = new Request('https://example.supabase.co/functions/v1/prumo-mcp', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return handler(req);
}

async function callTool(
  handler: (req: Request) => Promise<Response>,
  token: string,
  name: string,
  args: Record<string, unknown>,
  id: number | string = 1,
) {
  const res = await rpcPost(handler, `Bearer ${token}`, {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  const json = await res.json();
  return { res, json };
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

  it('prevents direct client INSERT/UPDATE policies and revokes DML privileges on mcp_tokens and mcp_audit_log', () => {
    expect(MIGRATION_SQL).toMatch(/CREATE POLICY "mcp_tokens_select_own"[\s\S]*?FOR SELECT TO authenticated/i);
    expect(MIGRATION_SQL).toMatch(/CREATE POLICY "mcp_tokens_delete_own"[\s\S]*?FOR DELETE TO authenticated/i);
    expect(MIGRATION_SQL).not.toMatch(/ON public\.mcp_tokens[\s\S]*?FOR (?:INSERT|UPDATE)/i);
    expect(MIGRATION_SQL).toContain('REVOKE ALL ON public.mcp_tokens FROM PUBLIC, anon;');
    expect(MIGRATION_SQL).toContain('REVOKE INSERT, UPDATE ON public.mcp_tokens FROM authenticated;');

    expect(MIGRATION_SQL).toMatch(/CREATE POLICY "mcp_audit_log_select_own"[\s\S]*?FOR SELECT TO authenticated/i);
    expect(MIGRATION_SQL).not.toMatch(/ON public\.mcp_audit_log[\s\S]*?FOR (?:INSERT|UPDATE|DELETE)/i);
    expect(MIGRATION_SQL).toContain('REVOKE ALL ON public.mcp_audit_log FROM PUBLIC, anon;');
    expect(MIGRATION_SQL).toContain('REVOKE INSERT, UPDATE, DELETE ON public.mcp_audit_log FROM authenticated;');
  });

  it('defines immutable owner/hash/created_at trigger and strict CHECK constraints on mcp_tokens & mcp_audit_log', () => {
    expect(MIGRATION_SQL).toContain('CREATE TRIGGER trg_mcp_tokens_owner_immutable');
    expect(MIGRATION_SQL).toContain('NEW.user_id IS DISTINCT FROM OLD.user_id');
    expect(MIGRATION_SQL).toContain('NEW.token_hash IS DISTINCT FROM OLD.token_hash');
    expect(MIGRATION_SQL).toContain('NEW.token_prefix IS DISTINCT FROM OLD.token_prefix');
    expect(MIGRATION_SQL).toContain('NEW.created_at IS DISTINCT FROM OLD.created_at');
    expect(MIGRATION_SQL).toContain("char_length(btrim(label)) BETWEEN 1 AND 80");
    expect(MIGRATION_SQL).toContain("token_prefix LIKE 'prm_%'");
    expect(MIGRATION_SQL).toContain("token_hash ~ '^[0-9a-f]{64}$'");
    expect(MIGRATION_SQL).toContain("array_position(scopes, NULL::TEXT) IS NULL");
    expect(MIGRATION_SQL).toContain("cardinality(scopes) BETWEEN 1 AND 2");
    expect(MIGRATION_SQL).toContain("CHECK (status IN ('processing', 'ok', 'replayed', 'undone', 'error'))");
  });

  it('defines partial unique idempotency index and active token hash index', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_audit_log_idempotency\s+ON public\.mcp_audit_log\(user_id, idempotency_key\)\s+WHERE idempotency_key IS NOT NULL;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_mcp_tokens_active_hash\s+ON public\.mcp_tokens\(token_hash\)\s+WHERE revoked_at IS NULL;/i,
    );
  });

  it('hardens create_mcp_token against NULL scopes, label control chars, invalid timezone, and 20-token race', () => {
    expect(MIGRATION_SQL).toMatch(
      /CREATE OR REPLACE FUNCTION public\.create_mcp_token\([\s\S]*?SET search_path = public, extensions/i,
    );
    expect(MIGRATION_SQL).toContain("regexp_replace(COALESCE(p_label, ''), '[[:cntrl:]]+', ' ', 'g')");
    expect(MIGRATION_SQL).toContain("array_position(p_scopes, NULL::TEXT) IS NOT NULL");
    expect(MIGRATION_SQL).toContain("NOT COALESCE(p_scopes <@ ARRAY['transactions:read', 'transactions:write']::TEXT[], FALSE)");
    expect(MIGRATION_SQL).toContain("SELECT ARRAY(SELECT DISTINCT s FROM unnest(p_scopes) AS s ORDER BY s)");
    expect(MIGRATION_SQL).toContain("clean_timezone !~ '^[A-Za-z0-9_+/:-]+$'");
    expect(MIGRATION_SQL).toContain("pg_advisory_xact_lock(hashtextextended('create_mcp_token:' || target_user_id::TEXT, 0))");
    expect(MIGRATION_SQL).toContain('gen_random_bytes(24)');
    expect(MIGRATION_SQL).toContain("digest(convert_to(raw_token, 'UTF8'), 'sha256')");
    expect(MIGRATION_SQL).toContain('active_count >= 20');
  });

  it('guards revoke_mcp_token against NULL token_id and revokes execute privileges from PUBLIC and anon', () => {
    expect(MIGRATION_SQL).toContain('IF p_token_id IS NULL THEN');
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

  it('updates delete_my_account() to delete mcp_audit_log, mcp_tokens, and all 10 existing public tables before auth.users', () => {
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

    let prev = -1;
    for (const table of expectedOrder) {
      const pos = fnBody.indexOf(`DELETE FROM ${table}`);
      expect(pos).toBeGreaterThan(prev);
      prev = pos;
      if (table !== 'auth.users') {
        expect(pos).toBeLessThan(authUsersPos);
      }
    }
  });
});

describe('prumo-mcp Edge Function TypeScript compilation & static contract', () => {
  it('configures @supabase/supabase-js in deno.json', () => {
    const parsed = JSON.parse(DENO_JSON) as { imports?: Record<string, string> };
    expect(parsed.imports?.['@supabase/supabase-js']).toBe('npm:@supabase/supabase-js@2');
  });

  it('parses and typechecks cleanly under strict TypeScript compiler API with zero unused locals', () => {
    const sourceFile = ts.createSourceFile(
      'index.ts',
      EDGE_SOURCE,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    const parseDiagnostics = (sourceFile as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics ?? [];
    expect(parseDiagnostics).toEqual([]);

    const shims = `
      declare const Deno: {
        env: { get(k: string): string | undefined };
        serve(handler: (req: Request) => Promise<Response> | Response): void;
      };
      declare module '@supabase/supabase-js' {
        export interface SupabaseClient { from(table: string): any; }
        export function createClient(url: string, key: string, opts?: any): SupabaseClient;
      }
    `;
    const files: Record<string, string> = { '/index.ts': EDGE_SOURCE, '/shims.d.ts': shims };
    const options: ts.CompilerOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      noUnusedLocals: true,
      noUnusedParameters: true,
    };
    const host = ts.createCompilerHost(options);
    const origGetSourceFile = host.getSourceFile.bind(host);
    host.getSourceFile = (fileName, languageVersion) =>
      files[fileName] !== undefined
        ? ts.createSourceFile(fileName, files[fileName], languageVersion, true, ts.ScriptKind.TS)
        : origGetSourceFile(fileName, languageVersion);
    const origFileExists = host.fileExists.bind(host);
    host.fileExists = (f) => files[f] !== undefined || origFileExists(f);
    const origReadFile = host.readFile.bind(host);
    host.readFile = (f) => (files[f] !== undefined ? files[f] : origReadFile(f));

    const program = ts.createProgram(['/shims.d.ts', '/index.ts'], options, host);
    const diags = ts
      .getPreEmitDiagnostics(program)
      .filter((d) => d.file?.fileName === '/index.ts')
      .map((d) => `TS${d.code}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
    expect(diags).toEqual([]);
  }, 15_000);

  it('uses constant-time timingSafeEqual and SHA-256 bearer auth', () => {
    const timingBody = extractFunctionBody(EDGE_SOURCE, 'timingSafeEqual');
    expect(timingBody).toContain('ab.length ^ bb.length');
    expect(timingBody).not.toMatch(/if\s*\(\s*ab\.length\s*!==\s*bb\.length\s*\)\s*return\s+false/);

    const authBody = extractFunctionBody(EDGE_SOURCE, 'authenticateBearerToken');
    expect(authBody).toContain("rawToken.startsWith('prm_')");
    expect(authBody).toContain('sha256Hex(rawToken)');
    expect(authBody).toContain('!timingSafeEqual(storedHash, tokenHash)');
    expect(authBody).toContain('tokenRow.revoked_at !== null');
    expect(authBody).toContain('!Number.isFinite(expiresMs)');
    expect(authBody).toContain('last_used_at');
  });

  it('declares all 15 tools, 3 resources, 2 prompts, and protocol version 2025-03-26', () => {
    expect(EDGE_SOURCE).toContain("const PROTOCOL_VERSION = '2025-03-26'");
    expect(EDGE_SOURCE).toContain("'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Session-Id'");
    for (const tool of [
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
      'get_safe_to_spend',
      'get_spending_breakdown',
      'update_transaction',
      'undo_transactions',
      'confirm_bill_paid',
    ]) {
      expect(EDGE_SOURCE).toContain(`name: '${tool}'`);
    }
    for (const uri of ['prumo://tags', 'prumo://credit-cards', 'prumo://summary/current-month']) {
      expect(EDGE_SOURCE).toContain(`uri: '${uri}'`);
    }
    for (const prompt of ['log-expense-from-text', 'audit-and-import-statement']) {
      expect(EDGE_SOURCE).toContain(`name: '${prompt}'`);
    }
  });
});

describe('prumo-mcp Edge Function runtime behavior & security tests', () => {
  it('returns CORS headers on OPTIONS, GET health, 405, 500 missing env, 401 auth errors, 400 parse errors, and 413 oversized payloads', async () => {
    const missingEnv = loadEdgeHandler({ SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' });
    const res500 = await rpcPost(missingEnv.handler, null, { jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(res500.status).toBe(500);
    expect(res500.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);

    const optRes = await handler(new Request('https://example.supabase.co/functions/v1/prumo-mcp', { method: 'OPTIONS' }));
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const getRes = await handler(new Request('https://example.supabase.co/functions/v1/prumo-mcp', { method: 'GET' }));
    expect(getRes.status).toBe(200);
    expect((await getRes.json()).protocolVersion).toBe('2025-03-26');

    const putRes = await handler(new Request('https://example.supabase.co/functions/v1/prumo-mcp', { method: 'PUT' }));
    expect(putRes.status).toBe(405);
    expect(putRes.headers.get('Access-Control-Allow-Origin')).toBe('*');

    for (const hdr of [
      null,
      'Basic abc',
      'Bearer not_prm_123456789012345',
      'Bearer prm_short',
      'Bearer prm_unknown1111222233334444555566667777',
      `Bearer ${f.revokedToken}`,
      `Bearer ${f.expiredToken}`,
      `Bearer ${f.badExpToken}`,
    ]) {
      const res401 = await rpcPost(handler, hdr, { jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(res401.status).toBe(401);
      expect(res401.headers.get('Access-Control-Allow-Origin')).toBe('*');
    }

    const res400 = await rpcPost(handler, `Bearer ${f.fullToken}`, '{not-json');
    expect(res400.status).toBe(400);
    expect(res400.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const res413Header = await rpcPost(handler, `Bearer ${f.fullToken}`, '{}', { 'Content-Length': '2000000' });
    expect(res413Header.status).toBe(413);
    expect(res413Header.headers.get('Access-Control-Allow-Origin')).toBe('*');

    const hugeBody = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', pad: 'x'.repeat(1_050_000) });
    const res413Actual = await rpcPost(handler, `Bearer ${f.fullToken}`, hugeBody);
    expect(res413Actual.status).toBe(413);
    expect(res413Actual.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('never fails auth when last_used_at update throws, and sanitizes secrets on auth/dispatch errors', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const { handler, db } = loadEdgeHandler();
      const f = seedFixture(db);

      db.opts.failLastUsedUpdate = true;
      const okRes = await rpcPost(handler, `Bearer ${f.fullToken}`, { jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(okRes.status).toBe(200);
      expect((await okRes.json()).result).toEqual({});
      db.opts.failLastUsedUpdate = false;

      // Auth DB crash leaks neither token nor service role key
      db.opts.throwOnAuthLookup = `db down ${f.fullToken} srv-secret-key-do-not-leak`;
      const errRes = await rpcPost(handler, `Bearer ${f.fullToken}`, { jsonrpc: '2.0', id: 1, method: 'ping' });
      expect(errRes.status).toBe(500);
      expect(errRes.headers.get('Access-Control-Allow-Origin')).toBe('*');
      db.opts.throwOnAuthLookup = undefined;

      // PostgREST string-coded error object never leaks to client and logs are redacted
      const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij';
      db.opts.throwPostgrestOnTags = {
        code: '42501',
        message: `permission denied for ${f.fullToken} prm_deadbeefcafebabe Bearer abc123 ${fakeJwt} srv-secret-key-do-not-leak`,
      };
      const { json } = await callTool(handler, f.fullToken, 'list_tags_and_cards', {});
      expect(json.error).toEqual({ code: -32603, message: 'Internal error' });

      const logged = errSpy.mock.calls.map((c) => c.join(' ')).join('\n');
      expect(logged).not.toContain(f.fullToken);
      expect(logged).not.toContain('prm_deadbeefcafebabe');
      expect(logged).not.toContain(fakeJwt);
      expect(logged).not.toContain('srv-secret-key-do-not-leak');
      expect(logged).toContain('[REDACTED]');
      expect(logged).toContain('[JWT_REDACTED]');
    } finally {
      errSpy.mockRestore();
    }
  });

  it('enforces read/write scopes across tools/list, tools, resources, prompts, and mixed batch arrays without crashing', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);

    const readToolsList = await (await rpcPost(handler, `Bearer ${f.readToken}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    expect(readToolsList.result.tools.map((t: { name: string }) => t.name).sort()).toEqual([
      'get_safe_to_spend',
      'get_spending_breakdown',
      'list_tags_and_cards',
      'list_transactions',
    ]);

    const writeToolsList = await (await rpcPost(handler, `Bearer ${f.writeToken}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    expect(writeToolsList.result.tools).toHaveLength(11);

    const emptyToolsList = await (await rpcPost(handler, `Bearer ${f.emptyScopeToken}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    expect(emptyToolsList.error.code).toBe(-32001);

    // Read-only cannot call write tool; write-only cannot call read tools/resources/prompts
    const denyWrite = await callTool(handler, f.readToken, 'add_transaction', { amount: 10, description: 'Café' });
    expect(denyWrite.json.error.code).toBe(-32001);

    const denyRead = await callTool(handler, f.writeToken, 'list_transactions', {});
    expect(denyRead.json.error.code).toBe(-32001);

    const denyRes = await (await rpcPost(handler, `Bearer ${f.writeToken}`, { jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: 'prumo://tags' } })).json();
    expect(denyRes.error.code).toBe(-32001);

    const denyPrompt = await (await rpcPost(handler, `Bearer ${f.writeToken}`, { jsonrpc: '2.0', id: 3, method: 'prompts/get', params: { name: 'log-expense-from-text', arguments: { text: 'cafe 10' } } })).json();
    expect(denyPrompt.error.code).toBe(-32001);

    // Malformed batch containing null, primitive, numeric method, unauthorized write, notification, and ping
    const batchRes = await rpcPost(handler, `Bearer ${f.readToken}`, [
      null,
      123,
      { jsonrpc: '2.0', id: 10, method: 42 },
      { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'add_transaction', arguments: { amount: 10, description: 'X' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 12, method: 'ping' },
    ]);
    expect(batchRes.status).toBe(200);
    const batchJson = await batchRes.json();
    expect(batchJson).toHaveLength(5);
    expect(batchJson[0].error.code).toBe(-32600);
    expect(batchJson[1].error.code).toBe(-32600);
    expect(batchJson[2].error.code).toBe(-32600);
    expect(batchJson[3].error.code).toBe(-32001);
    expect(batchJson[4].result).toEqual({});
  });

  it('prevents double-inserts under concurrent idempotency_key races (23505) and supports error-slot CAS reclaim and cross-tool conflict detection', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);
    db.opts.simulateInsertLatencyMs = 40;

    const [r1, r2] = await Promise.all([
      callTool(handler, f.fullToken, 'add_transaction', {
        amount: 25.5,
        description: 'Almoço',
        idempotency_key: 'race-key-1',
      }, 1),
      callTool(handler, f.fullToken, 'add_transaction', {
        amount: 25.5,
        description: 'Almoço',
        idempotency_key: 'race-key-1',
      }, 2),
    ]);
    db.opts.simulateInsertLatencyMs = 0;

    const c1 = r1.json.result.structuredContent;
    const c2 = r2.json.result.structuredContent;
    expect(db.tables.transactions).toHaveLength(1);
    expect([c1.replayed, c2.replayed].sort()).toEqual([false, true]);
    expect(c1.audit_log_id).toBe(c2.audit_log_id);
    expect(c1.transaction_ids).toEqual(c2.transaction_ids);

    // Cross-tool reuse of completed key fails
    const crossTool = await callTool(handler, f.fullToken, 'add_split_transaction', {
      total_amount: 100,
      description: 'Jantar',
      idempotency_key: 'race-key-1',
    });
    expect(crossTool.json.result.isError).toBe(true);
    expect(crossTool.json.result.structuredContent.error).toContain('add_transaction');

    // Failed insert releases slot to 'error', allowing subsequent retry to reclaim via CAS
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      db.opts.failNextTxInsert = { code: '57014', message: 'statement timeout' };
      const failed = await callTool(handler, f.fullToken, 'add_transaction', {
        amount: 12,
        description: 'Retryable',
        idempotency_key: 'retry-key',
      });
      expect(failed.json.result.isError).toBe(true);
      expect(db.tables.transactions).toHaveLength(1);

      const retried = await callTool(handler, f.fullToken, 'add_transaction', {
        amount: 12,
        description: 'Retryable',
        idempotency_key: 'retry-key',
      });
      expect(retried.json.result.isError).toBe(false);
      expect(db.tables.transactions).toHaveLength(2);
    } finally {
      errSpy.mockRestore();
    }
  });

  it('validates amounts, dates, uppercase UUIDs, ownership, non-credit card stripping, and LWW clock skew on update & undo', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);

    // Bad amounts and dates rejected; '0.500' parses as 0.5 (not 500)
    for (const badAmount of [Number.NaN, Number.POSITIVE_INFINITY, 0, -5, '1e5', 10_000_000_000]) {
      const r = await callTool(handler, f.fullToken, 'add_transaction', { amount: badAmount, description: 'Bad' });
      expect(r.json.result.isError).toBe(true);
    }
    const zeroFive = await callTool(handler, f.fullToken, 'add_transaction', { amount: '0.500', description: 'Bala' });
    expect(zeroFive.json.result.structuredContent.transaction.amount).toBe(0.5);

    for (const badDate of ['2026-02-30', '2026-02-28abc']) {
      const r = await callTool(handler, f.fullToken, 'add_transaction', { amount: 10, description: 'D', date: badDate });
      expect(r.json.result.isError).toBe(true);
    }

    // Foreign tag_id / card_id rejected
    const badTag = await callTool(handler, f.fullToken, 'add_transaction', { amount: 10, description: 'X', tag_id: f.tagOther });
    expect(badTag.json.result.isError).toBe(true);
    const badCard = await callTool(handler, f.fullToken, 'add_transaction', { amount: 10, description: 'X', card_id: f.cardOther });
    expect(badCard.json.result.isError).toBe(true);

    // Explicit non-credit type + card_id rejected; omitted type + uppercase card_id/tag_id promotes to credit
    const conflictType = await callTool(handler, f.fullToken, 'add_transaction', {
      amount: 50,
      description: 'Salário',
      type: 'income',
      card_id: f.cardNu,
    });
    expect(conflictType.json.result.isError).toBe(true);

    const upper = await callTool(handler, f.fullToken, 'add_transaction', {
      amount: 80,
      description: 'Pizza',
      tag_id: f.tagFood.toUpperCase(),
      card_id: f.cardNu.toUpperCase(),
    });
    const txId = upper.json.result.structuredContent.transaction.id as string;
    expect(upper.json.result.structuredContent.transaction.type).toBe('credit');
    expect(upper.json.result.structuredContent.transaction.tag_id).toBe(f.tagFood);
    expect(upper.json.result.structuredContent.transaction.card_id).toBe(f.cardNu);

    // tag_id: 123 must error instead of wiping tag_id
    const badTagType = await callTool(handler, f.fullToken, 'update_transaction', {
      transaction_id: txId,
      tag_id: 123,
    });
    expect(badTagType.json.result.isError).toBe(true);
    expect(db.tables.transactions.find((t) => t.id === txId)?.tag_id).toBe(f.tagFood);

    // Future clock-skewed updated_at handled monotonically; type change to expense strips card_id; user_id/id immutable
    const row = db.tables.transactions.find((t) => t.id === txId)!;
    const futureIso = new Date(Date.now() + 600_000).toISOString();
    row.updated_at = futureIso;

    const updated = await callTool(handler, f.fullToken, 'update_transaction', {
      transaction_id: txId,
      type: 'expense',
      user_id: f.userB,
      id: '99999999-9999-4999-8999-999999999999',
      tag_id: '',
    });
    expect(updated.json.result.isError).toBe(false);
    expect(row.type).toBe('expense');
    expect(row.card_id).toBeNull();
    expect(row.tag_id).toBeNull();
    expect(row.user_id).toBe(f.userA);
    expect(row.id).toBe(txId);
    expect(Date.parse(String(row.updated_at))).toBeGreaterThan(Date.parse(futureIso));

    // Concurrent delete during update reports error instead of false updated_count: 1
    db.opts.dropNextTxUpdate = true;
    const missedUpdate = await callTool(handler, f.fullToken, 'update_transaction', { transaction_id: txId, amount: 90 });
    expect(missedUpdate.json.result.isError).toBe(true);

    // Undo cannot touch userB's transaction, rejects 'processing' audit log, and handles future-skewed updated_at
    const otherTxId = '88888888-8888-4888-8888-888888888888';
    db.tables.transactions.push({ id: otherTxId, user_id: f.userB, amount: 50, type: 'daily', date: '2026-12-20T12:00:00.000Z', description: 'B', deleted_at: null, updated_at: '2026-12-20T12:00:00.000Z' });
    const procAuditId = '77777777-7777-4777-8777-777777777777';
    db.tables.mcp_audit_log.push({ id: procAuditId, user_id: f.userA, status: 'processing', transaction_ids: [txId] });

    const undoProc = await callTool(handler, f.fullToken, 'undo_transactions', { audit_log_id: procAuditId });
    expect(undoProc.json.result.isError).toBe(true);

    const undoMixed = await callTool(handler, f.fullToken, 'undo_transactions', { transaction_ids: [txId, otherTxId] });
    expect(undoMixed.json.result.structuredContent.undone_count).toBe(1);
    expect(undoMixed.json.result.structuredContent.transaction_ids).toEqual([txId]);
    expect(db.tables.transactions.find((t) => t.id === otherTxId)?.deleted_at).toBeNull();
    expect(db.tables.transactions.find((t) => t.id === txId)?.deleted_at).not.toBeNull();
  });

  it('enforces installment, split, batch, receipt, statement, list, and paginated summary bounds', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);

    // Installments: reject float & tiny split & bad amount_mode
    expect((await callTool(handler, f.fullToken, 'add_installment_purchase', { amount: 100, description: 'TV', installments: 3.7 })).json.result.isError).toBe(true);
    expect((await callTool(handler, f.fullToken, 'add_installment_purchase', { amount: 0.01, description: 'Tiny', installments: 3 })).json.result.isError).toBe(true);
    expect((await callTool(handler, f.fullToken, 'add_installment_purchase', { amount: 100, description: 'TV', installments: 3, amount_mode: 'bogus' })).json.result.isError).toBe(true);

    // Split: exact remainder sum & reject invalid mode / boolean custom_percent
    expect((await callTool(handler, f.fullToken, 'add_split_transaction', { total_amount: 10, description: 'X', mode: 'bad' })).json.result.isError).toBe(true);
    expect((await callTool(handler, f.fullToken, 'add_split_transaction', { total_amount: 10, description: 'X', mode: 'custom_percent', custom_percent: true })).json.result.isError).toBe(true);
    const splitOk = await callTool(handler, f.fullToken, 'add_split_transaction', {
      total_amount: 10.01,
      description: 'Pizza',
      mode: 'equal',
      people_count: 3,
      user_absorbs_remainder: true,
    });
    expect(splitOk.json.result.structuredContent.user_share).toBe(3.35);
    expect(splitOk.json.result.structuredContent.others_total).toBe(6.66);

    // Batch > 50 rejected
    const bigBatch = Array.from({ length: 51 }, (_, i) => ({ amount: 1, description: `Item ${i}` }));
    expect((await callTool(handler, f.fullToken, 'batch_add_transactions', { items: bigBatch })).json.result.isError).toBe(true);

    // Receipt expansion > 500 rows rejected
    const bigReceipt = JSON.stringify({
      items: Array.from({ length: 12 }, (_, i) => ({ amount: 100, description: `R${i}`, installments: 48 })),
    });
    expect((await callTool(handler, f.fullToken, 'import_receipt_text', { text: bigReceipt })).json.result.isError).toBe(true);

    // CSV statement with 'Lancamento' header + missing card_name error
    const csv = 'Lancamento;Descricao;Valor\n15/12/2026;Padaria Central;-22,50\n16/12/2026;Salario;5000,00';
    expect((await callTool(handler, f.fullToken, 'import_bank_statement', { content: csv, card_name: 'Missing' })).json.result.isError).toBe(true);
    const csvOk = await callTool(handler, f.fullToken, 'import_bank_statement', { content: csv });
    expect(csvOk.json.result.structuredContent.imported_count).toBe(2);

    // list_transactions excludes deleted rows, escapes %/_, enforces limit/start_date<=end_date
    db.tables.transactions.push(
      { id: db.nextUuid(), user_id: f.userA, amount: 10, type: 'daily', date: '2026-12-10T12:00:00.000Z', description: '100% Real', deleted_at: null, updated_at: '2026-12-10T12:00:00.000Z' },
      { id: db.nextUuid(), user_id: f.userA, amount: 10, type: 'daily', date: '2026-12-10T12:00:00.000Z', description: 'Deleted row', deleted_at: '2026-12-11T00:00:00.000Z', updated_at: '2026-12-11T00:00:00.000Z' },
    );
    expect((await callTool(handler, f.fullToken, 'list_transactions', { limit: 101 })).json.result.isError).toBe(true);
    expect((await callTool(handler, f.fullToken, 'list_transactions', { limit: 2.5 })).json.result.isError).toBe(true);
    expect((await callTool(handler, f.fullToken, 'list_transactions', { start_date: '2026-12-20', end_date: '2026-12-01' })).json.result.isError).toBe(true);

    const searchPct = await callTool(handler, f.fullToken, 'list_transactions', { search: '100%' });
    expect(searchPct.json.result.structuredContent.transactions).toHaveLength(1);
    expect(searchPct.json.result.structuredContent.transactions[0].description).toBe('100% Real');

    // Summary pagination past 1000 rows
    const todayPrefix = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date()).slice(0, 7);
    const bulkDb = loadEdgeHandler();
    const bf = seedFixture(bulkDb.db);
    for (let i = 0; i < 1050; i++) {
      bulkDb.db.tables.transactions.push({
        id: bulkDb.db.nextUuid(),
        user_id: bf.userA,
        amount: 1,
        type: 'daily',
        date: `${todayPrefix}-10T12:00:00.000Z`,
        description: `Tx ${i}`,
        tag_id: null,
        card_id: null,
        deleted_at: null,
        updated_at: `${todayPrefix}-10T12:00:00.000Z`,
      });
    }
    const summaryRes = await (await rpcPost(bulkDb.handler, `Bearer ${bf.readToken}`, {
      jsonrpc: '2.0',
      id: 99,
      method: 'resources/read',
      params: { uri: 'prumo://summary/current-month' },
    })).json();
    const summary = JSON.parse(summaryRes.result.contents[0].text);
    expect(summary.transaction_count).toBe(1050);
    expect(summary.totals_by_type.daily).toBe(1050);
    expect(summary.truncated).toBe(false);
  });

  it('matches app parity for Pix em DD/MM/YYYY notifications, OFX NAME — MEMO composition, and receipt/statement item caps', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);

    const pixRes = await callTool(handler, f.fullToken, 'import_receipt_text', {
      text: 'Você recebeu um Pix de R$ 850,00 de Ana Beatriz Costa em 15/12/2026',
      dry_run: true,
    });
    expect(pixRes.json.result.isError).toBe(false);
    expect(pixRes.json.result.structuredContent.items[0]).toMatchObject({
      amount: 850,
      description: 'Ana Beatriz Costa',
      date: '2026-12-15',
      type: 'income',
    });

    const ofx = [
      '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>',
      '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261215<TRNAMT>-45.90<NAME>Padaria Estrela<MEMO>Compra cartao debito</STMTTRN>',
      '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261216<TRNAMT>-20.00<NAME>Uber<MEMO>Uber</STMTTRN>',
      '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
    ].join('\n');
    const ofxRes = await callTool(handler, f.fullToken, 'import_bank_statement', {
      content: ofx,
      dry_run: true,
    });
    expect(ofxRes.json.result.isError).toBe(false);
    expect(ofxRes.json.result.structuredContent.preview[0].description).toBe('Padaria Estrela — Compra cartao debito');
    expect(ofxRes.json.result.structuredContent.preview[1].description).toBe('Uber');

    const receipt30 = Array.from({ length: 30 }, (_, i) => `Cafe${i} 10,00`).join('\n');
    const recCap = await callTool(handler, f.fullToken, 'import_receipt_text', { text: receipt30, dry_run: true });
    expect(recCap.json.result.structuredContent.parsed_count).toBe(25);

    const csv220 = [
      'Data;Descricao;Valor',
      ...Array.from({ length: 220 }, (_, i) => `15/12/2026;Item ${i};-${(i + 1).toFixed(2).replace('.', ',')}`),
    ].join('\n');
    const stmtCap = await callTool(handler, f.fullToken, 'import_bank_statement', { content: csv220, dry_run: true });
    expect(stmtCap.json.result.structuredContent.total_parsed).toBe(200);
  });

  it('executes compound quick_add_text, get_safe_to_spend, get_spending_breakdown, confirm_bill_paid, and short scopes', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);

    const tagTrans = 'aaaa3333-1111-4111-8111-111111111111';
    db.tables.tags.push({
      id: tagTrans,
      user_id: f.userA,
      name: 'Transporte',
      color: '#3B82F6',
      calc_saldos: true,
      calc_performance: true,
      calc_economizado: false,
      calc_custo_vida: true,
      calc_diario_medio: true,
      deleted_at: null,
    });
    db.tables.tag_keywords.push({
      id: 'kw-uber-1111-4111-8111-111111111111',
      user_id: f.userA,
      tag_id: tagTrans,
      keyword: 'uber',
      deleted_at: null,
    });
    db.tables.budget_categories.push({
      id: 'bcat-1111-1111-4111-8111-111111111111',
      user_id: f.userA,
      name: 'Diário',
      monthly_amount: 3000,
      deleted_at: null,
    });
    db.tables.user_config.push(
      { user_id: f.userA, key: 'daily_divisor', value: '30', deleted_at: null },
      { user_id: f.userA, key: 'tag_budgets_v1', value: JSON.stringify({ [f.tagFood]: 100 }), deleted_at: null },
    );
    db.tables.transactions.push(
      {
        id: 'inc-0001-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 5000,
        type: 'income',
        date: '2026-12-01T12:00:00.000Z',
        description: 'Salário',
        tag_id: null,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-01T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'bill-0001-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 120,
        type: 'expense',
        date: '2026-12-30T12:00:00.000Z',
        description: 'Claro Internet',
        tag_id: tagTrans,
        card_id: null,
        is_recurring: true,
        recurring_frequency: 'monthly',
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-01T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'food-0001-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 140,
        type: 'daily',
        date: '2026-12-29T12:00:00.000Z',
        description: 'Padaria Central',
        tag_id: f.tagFood,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-29T12:00:00.000Z',
        deleted_at: null,
      },
    );

    // 1. Compound quick_add_text dry_run then commit
    const quickDry = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'gastei 32 no uber e 18 na padaria',
      dry_run: true,
      idempotency_key: 'remote-compound-1',
    });
    expect(quickDry.json.result.isError).toBe(false);
    expect(quickDry.json.result.structuredContent).toMatchObject({
      ok: true,
      dry_run: true,
      mode: 'compound',
    });
    expect(quickDry.json.result.structuredContent.parsed_items).toHaveLength(2);
    expect(db.tables.transactions).toHaveLength(3);

    const quickCommit = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'gastei 32 no uber e 18 na padaria',
      dry_run: false,
      idempotency_key: 'remote-compound-1',
    });
    expect(quickCommit.json.result.isError).toBe(false);
    expect(quickCommit.json.result.structuredContent).toMatchObject({
      ok: true,
      dry_run: false,
      mode: 'compound',
      created_count: 2,
    });
    expect(db.tables.transactions).toHaveLength(5);

    // 2. get_safe_to_spend with simulation
    const safeRes = await callTool(handler, f.readToken, 'get_safe_to_spend', {
      today: '2026-12-29',
      simulate_spend_today: 20,
    });
    expect(safeRes.json.result.isError).toBe(false);
    expect(safeRes.json.result.structuredContent).toMatchObject({
      ok: true,
      today: '2026-12-29',
      month: '2026-12',
      daily_target: 100,
      upcoming_bills_remaining: 120,
    });
    expect(typeof safeRes.json.result.structuredContent.simulated_tomorrow_allowance).toBe('number');

    // 3. get_spending_breakdown with over_budget_tags
    const breakdownRes = await callTool(handler, f.readToken, 'get_spending_breakdown', {
      month: '2026-12',
      top_limit: 5,
    });
    expect(breakdownRes.json.result.isError).toBe(false);
    expect(breakdownRes.json.result.structuredContent).toMatchObject({
      ok: true,
      month: '2026-12',
    });
    expect(breakdownRes.json.result.structuredContent.over_budget_tags).toHaveLength(1);

    // 4. confirm_bill_paid dry_run -> commit -> replay -> undo last_batch
    const billDry = await callTool(handler, f.fullToken, 'confirm_bill_paid', {
      bill_query: 'Claro',
      date: '2026-12-29',
      dry_run: true,
      idempotency_key: 'remote-claro-1',
    });
    expect(billDry.json.result.isError).toBe(false);
    expect(billDry.json.result.structuredContent.matched_bill).toMatchObject({
      kind: 'recurring',
      title: 'Claro Internet',
      expected_amount: 120,
    });

    const billCommit = await callTool(handler, f.fullToken, 'confirm_bill_paid', {
      bill_query: 'Claro',
      date: '2026-12-29',
      dry_run: false,
      idempotency_key: 'remote-claro-1',
    });
    expect(billCommit.json.result.isError).toBe(false);
    expect(billCommit.json.result.structuredContent.replayed).toBe(false);
    expect(db.tables.transactions).toHaveLength(6);

    const billReplay = await callTool(handler, f.fullToken, 'confirm_bill_paid', {
      bill_query: 'Claro',
      date: '2026-12-29',
      dry_run: false,
      idempotency_key: 'remote-claro-1',
    });
    expect(billReplay.json.result.structuredContent.replayed).toBe(true);
    expect(db.tables.transactions).toHaveLength(6);

    const undoLast = await callTool(handler, f.fullToken, 'undo_transactions', {
      last_batch: true,
    });
    expect(undoLast.json.result.isError).toBe(false);
    expect(undoLast.json.result.structuredContent.undone_count).toBe(1);

    // 5. Short scopes ('read', 'write') work on remote token rows too
    const shortScopeToken = 'prm_shrt22223333444455556666777788889999aaaabbbb';
    db.tables.mcp_tokens.push({
      id: 'tok-short-1111-4111-8111-111111111111',
      user_id: f.userA,
      label: 'Short Scope Client',
      token_prefix: shortScopeToken.slice(0, 12),
      token_hash: sha256(shortScopeToken),
      scopes: ['read'],
      default_type: 'daily',
      timezone: 'America/Sao_Paulo',
      expires_at: new Date(Date.now() + 86400_000).toISOString(),
      revoked_at: null,
      last_used_at: null,
    });
    const shortTools = await (
      await rpcPost(handler, `Bearer ${shortScopeToken}`, { jsonrpc: '2.0', id: 77, method: 'tools/list' })
    ).json();
    expect(shortTools.result.tools).toHaveLength(4);
  });

  it('rejects non-boolean dry_run, prevents double-deduction, and handles adversarial Q&A/bill/quick_add edge cases on remote', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);
    const deletedTagId = 'dddd9999-1111-4111-8111-111111111111';

    db.tables.budget_categories.push({
      id: 'bcat-adv-1111-4111-8111-111111111111',
      user_id: f.userA,
      name: 'Diário',
      monthly_amount: 3000,
      deleted_at: null,
    });
    db.tables.user_config.push(
      { user_id: f.userA, key: 'daily_divisor', value: '30', deleted_at: null },
      { user_id: f.userA, key: 'tag_budgets_v1', value: JSON.stringify({ [f.tagFood]: 200 }), deleted_at: null },
    );
    db.tables.transactions.push(
      {
        id: 'inc-adv-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 5000,
        type: 'income',
        date: '2026-12-01T12:00:00.000Z',
        description: 'Salário',
        tag_id: null,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-01T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'rec-adv-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 120,
        type: 'expense',
        date: '2026-12-10T12:00:00.000Z',
        description: 'Claro Internet',
        tag_id: deletedTagId,
        card_id: null,
        is_recurring: true,
        recurring_frequency: 'monthly',
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-01T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'pay-adv-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 120,
        type: 'expense',
        date: '2026-12-10T12:00:00.000Z',
        description: 'Claro Internet',
        tag_id: null,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-10T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'short-adv-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 10,
        type: 'expense',
        date: '2026-12-12T12:00:00.000Z',
        description: 'a',
        tag_id: null,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-12T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'nu-chg-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 500,
        type: 'credit',
        date: '2026-12-01T12:00:00.000Z',
        description: 'Supermercado',
        tag_id: f.tagFood,
        card_id: f.cardNu,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-01T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'nu-pay-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 500,
        type: 'expense',
        date: '2026-12-12T12:00:00.000Z',
        description: 'Fatura Nubank',
        tag_id: null,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-12T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'ene-adv-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 200,
        type: 'expense',
        date: '2026-12-30T12:00:00.000Z',
        description: 'Energia Elétrica',
        tag_id: deletedTagId,
        card_id: null,
        is_recurring: true,
        recurring_frequency: 'monthly',
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-12-01T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'dec25-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 250,
        type: 'daily',
        date: '2025-12-15T12:00:00.000Z',
        description: 'Cafe Dezembro',
        tag_id: f.tagFood,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2025-12-15T12:00:00.000Z',
        deleted_at: null,
      },
      {
        id: 'jan26-1111-4111-8111-111111111111',
        user_id: f.userA,
        amount: 500,
        type: 'daily',
        date: '2026-01-10T12:00:00.000Z',
        description: 'Mercado Janeiro',
        tag_id: f.tagFood,
        card_id: null,
        is_recurring: false,
        recurring_frequency: null,
        recurring_indefinite: true,
        recurring_count: null,
        installment_group_id: null,
        installment_index: null,
        installment_total: null,
        updated_at: '2026-01-10T12:00:00.000Z',
        deleted_at: null,
      },
    );

    const txCountBefore = db.tables.transactions.length;
    for (const tool of ['quick_add_text', 'confirm_bill_paid', 'import_receipt_text', 'import_bank_statement']) {
      const args: Record<string, unknown> =
        tool === 'confirm_bill_paid'
          ? { bill_query: 'Energia', dry_run: 'true' }
          : tool === 'import_bank_statement'
            ? { content: 'date,description,amount\n2026-12-20,Cafe,-12.00', dry_run: 1 }
            : { text: 'cafe 12', dry_run: 'true' };
      const res = await callTool(handler, f.fullToken, tool, args);
      expect(res.json.result.isError).toBe(true);
      expect(res.json.result.structuredContent.error).toContain('boolean');
    }
    expect(db.tables.transactions).toHaveLength(txCountBefore);

    // Invalid quick_add_text cases including R$ + 0.004 trailing clause and R$ 10,004
    for (const badText of [
      'cafe 0.004',
      'cafe R$ 10,004',
      'gastei R$ 32 no uber e 0.004 no cafe',
      'uber 32, padaria 18 e cafe 0.004',
    ]) {
      const res = await callTool(handler, f.fullToken, 'quick_add_text', { text: badText });
      expect(res.json.result.isError).toBe(true);
    }

    // Single item with conjunction & 3-item compound sentence parity
    const singleConj = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'Pão e Queijo 25',
      dry_run: true,
    });
    expect(singleConj.json.result.structuredContent.parsed_items).toHaveLength(1);
    const threeItems = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'uber 32, padaria 18 e cafe 12',
      dry_run: true,
    });
    expect(threeItems.json.result.structuredContent.parsed_items).toHaveLength(3);

    // get_safe_to_spend exact match with local: 3420 / 3 = 1140, upcoming = 200
    const safeRemote = await callTool(handler, f.readToken, 'get_safe_to_spend', {
      today: '2026-12-29',
      daily_target: 10_000,
    });
    expect(safeRemote.json.result.isError).toBe(false);
    expect(safeRemote.json.result.structuredContent).toMatchObject({
      safe_to_spend_today: 1140,
      upcoming_bills_remaining: 200,
    });

    // get_spending_breakdown year boundary and zero prev month
    const janRemote = await callTool(handler, f.readToken, 'get_spending_breakdown', { month: '2026-01' });
    expect(janRemote.json.result.structuredContent).toMatchObject({
      total_spent: 500,
      previous_month_spent: 250,
      delta_percent: 100,
    });
    const badMonth = await callTool(handler, f.readToken, 'get_spending_breakdown', { month: '2026-13' });
    expect(badMonth.json.result.isError).toBe(true);

    // confirm_bill_paid: deleted tag is NOT leaked into dry_run or committed row
    const auditBefore = db.tables.mcp_audit_log.length;
    const eneDry = await callTool(handler, f.fullToken, 'confirm_bill_paid', {
      bill_query: 'energia eletrica',
      date: '2026-12-29',
      dry_run: true,
      idempotency_key: 'ene-dry-remote',
    });
    expect(eneDry.json.result.isError).toBe(false);
    expect(eneDry.json.result.structuredContent.matched_bill.tag_id).toBeNull();
    expect(eneDry.json.result.structuredContent.payment.tag_id).toBeNull();
    expect(db.tables.mcp_audit_log).toHaveLength(auditBefore);

    const eneCommit = await callTool(handler, f.fullToken, 'confirm_bill_paid', {
      bill_query: 'energia eletrica',
      date: '2026-12-29',
      dry_run: false,
      idempotency_key: 'ene-dry-remote',
    });
    expect(eneCommit.json.result.isError).toBe(false);
    expect(eneCommit.json.result.structuredContent.payment.tag_id).toBeNull();
    expect(eneCommit.json.result.structuredContent.replayed).toBe(false);
  });

  it('supports recurring, bill-split, split+installment, and dry_run parity in remote quick_add_text', async () => {
    const { handler, db } = loadEdgeHandler();
    const f = seedFixture(db);
    const txBefore = db.tables.transactions.length;
    const auditBefore = db.tables.mcp_audit_log.length;

    // 1. Dry-run recurring (indefinite) & split without side effects
    const recDry = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'aluguel 1500 mensal',
      dry_run: true,
    });
    expect(recDry.json.result.isError).toBe(false);
    expect(recDry.json.result.structuredContent).toMatchObject({
      ok: true,
      dry_run: true,
      mode: 'recurring',
      parsed: {
        amount: 1500,
        description: 'Aluguel',
        recurring: {
          frequency: 'monthly',
          indefinite: true,
          count: null,
        },
        split: null,
      },
    });

    const splitDry = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'jantar 200 dividir em 4',
      dry_run: true,
    });
    expect(splitDry.json.result.isError).toBe(false);
    expect(splitDry.json.result.structuredContent).toMatchObject({
      ok: true,
      dry_run: true,
      mode: 'split',
      parsed: {
        amount: 50,
        total_amount: 200,
        description: 'Jantar [div. 1/4 de R$ 200,00]',
        recurring: null,
        split: {
          mode: 'equal',
          people_count: 4,
          total_amount: 200,
          user_share: 50,
          others_total: 150,
          note: '[div. 1/4 de R$ 200,00]',
        },
      },
    });

    // dry_run must not insert rows or audit entries
    expect(db.tables.transactions).toHaveLength(txBefore);
    expect(db.tables.mcp_audit_log).toHaveLength(auditBefore);

    // 2. Commit indefinite recurring: "aluguel 1500 mensal"
    const recIndef = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'aluguel 1500 mensal',
    });
    expect(recIndef.json.result.isError).toBe(false);
    expect(recIndef.json.result.structuredContent.mode).toBe('recurring');
    expect(recIndef.json.result.structuredContent.created_count).toBe(1);
    const recIndefRow = db.tables.transactions.find(
      (r) => r.id === recIndef.json.result.structuredContent.transaction_ids[0],
    );
    expect(recIndefRow).toMatchObject({
      amount: 1500,
      description: 'Aluguel',
      is_recurring: true,
      recurring_frequency: 'monthly',
      recurring_indefinite: true,
      recurring_count: null,
    });

    // 3. Commit finite recurring: "academia 120 mensal 6x"
    const recFinite = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'academia 120 mensal 6x',
    });
    expect(recFinite.json.result.isError).toBe(false);
    expect(recFinite.json.result.structuredContent.mode).toBe('recurring');
    expect(recFinite.json.result.structuredContent.parsed_items[0].recurring).toEqual({
      frequency: 'monthly',
      indefinite: false,
      count: 6,
    });
    const recFiniteRow = db.tables.transactions.find(
      (r) => r.id === recFinite.json.result.structuredContent.transaction_ids[0],
    );
    expect(recFiniteRow).toMatchObject({
      amount: 120,
      description: 'Academia',
      is_recurring: true,
      recurring_frequency: 'monthly',
      recurring_indefinite: false,
      recurring_count: 6,
    });

    // 4. Commit split keyword: "jantar 200 dividir em 4"
    const splitKeyword = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'jantar 200 dividir em 4',
    });
    expect(splitKeyword.json.result.isError).toBe(false);
    expect(splitKeyword.json.result.structuredContent.mode).toBe('split');
    expect(splitKeyword.json.result.structuredContent.created_count).toBe(1);
    const splitKeywordRow = db.tables.transactions.find(
      (r) => r.id === splitKeyword.json.result.structuredContent.transaction_ids[0],
    );
    expect(splitKeywordRow).toMatchObject({
      amount: 50,
      description: 'Jantar [div. 1/4 de R$ 200,00]',
      is_recurring: false,
    });

    // 5. Commit split slash: "uber 40 /2"
    const splitSlash = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'uber 40 /2',
    });
    expect(splitSlash.json.result.isError).toBe(false);
    expect(splitSlash.json.result.structuredContent.mode).toBe('split');
    const splitSlashRow = db.tables.transactions.find(
      (r) => r.id === splitSlash.json.result.structuredContent.transaction_ids[0],
    );
    expect(splitSlashRow).toMatchObject({
      amount: 20,
      description: 'Uber [div. 1/2 de R$ 40,00]',
    });

    // 6. Commit split + installment: "passagem 600 dividir em 2 3x"
    const splitInst = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'passagem 600 dividir em 2 3x',
    });
    expect(splitInst.json.result.isError).toBe(false);
    expect(splitInst.json.result.structuredContent.mode).toBe('split_installment');
    expect(splitInst.json.result.structuredContent.created_count).toBe(3);
    expect(splitInst.json.result.structuredContent.parsed_items[0]).toMatchObject({
      amount: 300,
      total_amount: 600,
      installments: 3,
      type: 'credit',
      split: {
        mode: 'equal',
        people_count: 2,
        total_amount: 600,
        user_share: 300,
        others_total: 300,
        note: '[div. 1/2 de R$ 600,00]',
      },
    });
    const instIds: string[] = splitInst.json.result.structuredContent.transaction_ids;
    const instRows = instIds.map((id) => db.tables.transactions.find((r) => r.id === id));
    expect(instRows.map((r) => r?.amount)).toEqual([100, 100, 100]);
    expect(instRows.map((r) => r?.description)).toEqual([
      'Passagem [div. 1/2 de R$ 600,00] (1/3)',
      'Passagem [div. 1/2 de R$ 600,00] (2/3)',
      'Passagem [div. 1/2 de R$ 600,00] (3/3)',
    ]);
    expect(instRows.every((r) => r?.type === 'credit' && r?.installment_total === 3)).toBe(true);

    // 7. Weekly, yearly, and daily recurring cues
    for (const [text, expectedFreq] of [
      ['feira 90 semanal', 'weekly'],
      ['seguro 1200 anual', 'yearly'],
      ['cafe 15 diario', 'daily'],
    ] as const) {
      const res = await callTool(handler, f.fullToken, 'quick_add_text', { text, dry_run: true });
      expect(res.json.result.isError).toBe(false);
      expect(res.json.result.structuredContent.mode).toBe('recurring');
      expect(res.json.result.structuredContent.parsed.recurring).toEqual({
        frequency: expectedFreq,
        indefinite: true,
        count: null,
      });
    }

    // 8. Invalid split counts (dividir 1 / dividir 0 / dividir 51) must NOT corrupt amount
    for (const text of [
      'jantar 200 dividir 1',
      'jantar 200 dividir 0',
      'jantar 200 dividir 51',
    ]) {
      const res = await callTool(handler, f.fullToken, 'quick_add_text', { text, dry_run: true });
      expect(res.json.result.isError).toBe(false);
      expect(res.json.result.structuredContent.mode).toBe('single');
      expect(res.json.result.structuredContent.parsed).toMatchObject({
        amount: 200,
        description: 'Jantar',
        split: null,
      });
    }

    // 9. Compound sentence combining recurring + split
    const compound = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'aluguel 1500 mensal e jantar 200 dividir em 4',
    });
    expect(compound.json.result.isError).toBe(false);
    expect(compound.json.result.structuredContent.mode).toBe('compound');
    expect(compound.json.result.structuredContent.created_count).toBe(2);
    const compoundIds: string[] = compound.json.result.structuredContent.transaction_ids;
    const compoundRows = compoundIds.map((id) => db.tables.transactions.find((r) => r.id === id));
    expect(compoundRows[0]).toMatchObject({
      amount: 1500,
      description: 'Aluguel',
      is_recurring: true,
      recurring_frequency: 'monthly',
      recurring_indefinite: true,
    });
    expect(compoundRows[1]).toMatchObject({
      amount: 50,
      description: 'Jantar [div. 1/4 de R$ 200,00]',
      is_recurring: false,
    });

    // 10. dry_run: true with idempotency_key must NOT pollute idempotency table
    const dryIdemKey = 'quick-add-dry-idem-check-1';
    const txBeforeIdem = db.tables.transactions.length;
    const auditBeforeIdem = db.tables.mcp_audit_log.length;
    const dryWithIdem = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'padaria 25',
      dry_run: true,
      idempotency_key: dryIdemKey,
    });
    expect(dryWithIdem.json.result.isError).toBe(false);
    expect(dryWithIdem.json.result.structuredContent.dry_run).toBe(true);
    expect(db.tables.transactions).toHaveLength(txBeforeIdem);
    expect(db.tables.mcp_audit_log).toHaveLength(auditBeforeIdem);
    expect(db.tables.mcp_audit_log.some((r) => r.idempotency_key === dryIdemKey)).toBe(false);

    const commitSameIdem = await callTool(handler, f.fullToken, 'quick_add_text', {
      text: 'padaria 25',
      idempotency_key: dryIdemKey,
    });
    expect(commitSameIdem.json.result.isError).toBe(false);
    expect(commitSameIdem.json.result.structuredContent.dry_run).toBe(false);
    expect(commitSameIdem.json.result.structuredContent.replayed).toBe(false);
    expect(commitSameIdem.json.result.structuredContent.created_count).toBe(1);
    expect(db.tables.transactions).toHaveLength(txBeforeIdem + 1);
  });
});
