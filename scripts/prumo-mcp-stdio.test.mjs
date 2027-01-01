import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, 'prumo-mcp-stdio.mjs');
const EDGE_ENTRY_PATH = path.resolve(__dirname, '..', 'supabase', 'functions', 'prumo-mcp', 'index.ts');

function runStdioSession(args, lines, { parseJson = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH, ...args], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (!parseJson) {
        resolve({ code, stdout, stderr, responses: [] });
        return;
      }
      try {
        const responses = stdout
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
          .map((l) => JSON.parse(l));
        resolve({ code, stdout, stderr, responses });
      } catch (err) {
        reject(err);
      }
    });

    if (lines.length > 0) {
      child.stdin.write(`${lines.join('\n')}\n`);
    }
    child.stdin.end();
  });
}

describe('prumo-mcp-stdio CLI E2E', () => {
  it('handles full MCP stdio session, persists backup atomically, and emits zero stderr warnings', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prumo-mcp-e2e-'));
    const backupPath = path.join(tmpDir, 'backup.json');

    try {
      const initialBackup = {
        version: 1,
        exportedAt: '2026-12-29T10:00:00.000Z',
        transactions: [],
        budgetCategories: [],
        tags: [
          {
            id: 'tag-food',
            name: 'Alimentação',
            color: '#F59E0B',
            calcSaldos: true,
            calcPerformance: true,
            calcEconomizado: false,
            calcCustoVida: true,
            calcDiarioMedio: true,
          },
          {
            id: 'tag-trans',
            name: 'Transporte',
            color: '#3B82F6',
            calcSaldos: true,
            calcPerformance: true,
            calcEconomizado: false,
            calcCustoVida: true,
            calcDiarioMedio: true,
          },
        ],
        tagKeywords: [
          { id: 'kw-1', tagId: 'tag-food', keyword: 'padaria' },
          { id: 'kw-2', tagId: 'tag-trans', keyword: 'uber' },
        ],
        dailyStatus: [],
        config: [],
        creditCards: [
          {
            id: 'card-nu',
            name: 'Nubank',
            closingDay: 10,
            dueDay: 17,
            color: '#8A05BE',
          },
        ],
      };

      fs.writeFileSync(backupPath, JSON.stringify(initialBackup, null, 2), 'utf8');

      const csvStatement = [
        'date,description,amount',
        '2026-12-20,Padaria Central,-18.00',
        '2026-12-21,Uber Centro,-22.50',
      ].join('\n');

      const requests = [
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: { protocolVersion: '2025-03-26', clientInfo: { name: 'e2e', version: '1.0' } },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list' }),
        JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'prompts/list' }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: {
              amount: 42.5,
              type: 'daily',
              description: 'Padaria Bairro',
            },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'uber 19,90' },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: {
            name: 'import_bank_statement',
            arguments: { content: csvStatement },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 8,
          method: 'tools/call',
          params: {
            name: 'list_transactions',
            arguments: {},
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: {
            name: 'undo_transactions',
            arguments: { lastBatch: true },
          },
        }),
        '{malformed-json',
      ];

      const { code, stderr, responses } = await runStdioSession(
        ['--backup', backupPath, '--today', '2026-12-29'],
        requests,
      );

      expect(code).toBe(0);
      expect(stderr).toBe('');

      // 11 lines sent, 1 notification -> exactly 10 JSON-RPC responses
      expect(responses).toHaveLength(10);

      expect(responses[0].id).toBe(1);
      expect(responses[0].result.protocolVersion).toBe('2025-03-26');
      expect(responses[0].result.serverInfo.name).toBe('prumo-mcp');

      // Notification produced no response; response[1] corresponds to id: 2 (tools/list)
      expect(responses[1].id).toBe(2);
      expect(responses[1].result.tools).toHaveLength(15);

      expect(responses[2].id).toBe(3);
      expect(responses[2].result.resources).toHaveLength(3);

      expect(responses[3].id).toBe(4);
      expect(responses[3].result.prompts).toHaveLength(2);

      const addPayload = JSON.parse(responses[4].result.content[0].text);
      expect(addPayload.ok).toBe(true);
      expect(addPayload.transaction.tagId).toBe('tag-food');

      const quickPayload = JSON.parse(responses[5].result.content[0].text);
      expect(quickPayload.ok).toBe(true);
      expect(quickPayload.transactions[0].tagId).toBe('tag-trans');

      const importPayload = JSON.parse(responses[6].result.content[0].text);
      expect(importPayload.ok).toBe(true);
      expect(importPayload.importedCount).toBe(2);

      const listPayload = JSON.parse(responses[7].result.content[0].text);
      expect(listPayload.ok).toBe(true);
      expect(listPayload.totalMatched).toBe(4);

      const undoPayload = JSON.parse(responses[8].result.content[0].text);
      expect(undoPayload.ok).toBe(true);
      expect(undoPayload.deletedIds).toHaveLength(2);

      // Parse error response for malformed JSON
      expect(responses[9]).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });

      // Verify atomic persistence on disk & no leftover temp files
      const dirEntries = fs.readdirSync(tmpDir);
      expect(dirEntries).toEqual(['backup.json']);

      const persisted = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
      expect(persisted.version).toBe(1);
      expect(persisted.transactions).toHaveLength(4);
      const activeTxs = persisted.transactions.filter((t) => t.deletedAt == null);
      const deletedTxs = persisted.transactions.filter((t) => t.deletedAt != null);
      expect(activeTxs).toHaveLength(2);
      expect(deletedTxs).toHaveLength(2);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports --init and --scopes read over stdio with empty stderr', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prumo-mcp-ro-'));
    const backupPath = path.join(tmpDir, 'nested', 'fresh.json');

    try {
      const { code, stderr, responses } = await runStdioSession(
        ['--backup', backupPath, '--init', '--scopes', 'read'],
        [
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: {
              name: 'add_transaction',
              arguments: { amount: 10, type: 'daily', description: 'Blocked' },
            },
          }),
        ],
      );

      expect(code).toBe(0);
      expect(stderr).toBe('');
      expect(responses).toHaveLength(1);
      expect(responses[0].result.isError).toBe(true);
      const errBody = JSON.parse(responses[0].result.content[0].text);
      expect(errBody.code).toBe('forbidden_scope');
      expect(fs.existsSync(backupPath)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bridges remote HTTP mode cleanly, handles 202/204/401/500/non-JSON, waits on EOF, and never leaks tokens', async () => {
    const http = await import('node:http');
    const secretToken = 'prm_super_secret_token_xyz_123';
    const seenHeaders = [];

    const server = http.createServer(async (req, res) => {
      seenHeaders.push(req.headers.authorization ?? '');
      const chunks = [];
      for await (const chunk of req) {
        chunks.push(chunk);
      }
      const rawBody = Buffer.concat(chunks).toString('utf8');
      const payload = JSON.parse(rawBody);

      if (payload.method === 'notifications/initialized') {
        res.writeHead(202);
        res.end();
        return;
      }
      if (payload.method === 'notifications/progress') {
        res.writeHead(204);
        res.end();
        return;
      }
      if (payload.id === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: true } }));
        return;
      }
      if (payload.id === 2) {
        // Non-JSON-RPC 401 body echoing the secret token must be wrapped and redacted
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Unauthorized for ${secretToken}` }));
        return;
      }
      if (payload.id === 3) {
        res.writeHead(500, { 'Content-Type': 'text/html' });
        res.end('<html>Bad Gateway</html>');
        return;
      }
      if (payload.id === 4) {
        // Delayed response verifies stdin EOF waits for in-flight request
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', id: 4, result: { delayed: true } }));
        }, 80);
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const url = `http://127.0.0.1:${addr.port}/functions/v1/prumo-mcp`;

    try {
      const { code, stdout, stderr, responses } = await runStdioSession(
        ['--url', url, '--token', secretToken],
        [
          JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
          JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress' }),
          JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
          JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
          JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'resources/list' }),
          JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'ping' }),
        ],
      );

      expect(code).toBe(0);
      expect(stderr).toBe('');
      expect(stdout).not.toContain(secretToken);
      expect(seenHeaders.every((h) => h === `Bearer ${secretToken}`)).toBe(true);

      // 202 and 204 emit nothing -> 4 responses total
      expect(responses).toHaveLength(4);
      expect(responses[0]).toEqual({ jsonrpc: '2.0', id: 1, result: { ok: true } });
      expect(responses[1].id).toBe(2);
      expect(responses[1].jsonrpc).toBe('2.0');
      expect(responses[1].error.code).toBe(-32603);
      expect(responses[1].error.message).toContain('HTTP 401');
      expect(responses[1].error.message).toContain('[REDACTED]');
      expect(responses[2].id).toBe(3);
      expect(responses[2].error.code).toBe(-32603);
      expect(responses[2].error.message).toContain('non-JSON response (HTTP 500)');
      expect(responses[3]).toEqual({ jsonrpc: '2.0', id: 4, result: { delayed: true } });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('prints usage for --help with exit 0 and empty stderr', async () => {
    const helpRes = await runStdioSession(['--help'], [], { parseJson: false });
    expect(helpRes.code).toBe(0);
    expect(helpRes.stderr).toBe('');
    expect(helpRes.stdout).toContain('Usage:');
  });

  it('rejects plaintext non-localhost URLs without leaking tokens', async () => {
    const token = 'custom_tok_never_print_999';
    const insecureRes = await runStdioSession(
      ['--url', 'http://example.com/prumo-mcp', '--token', token],
      [],
    );
    expect(insecureRes.code).toBe(1);
    expect(insecureRes.stderr).toContain('localhost');
    expect(insecureRes.stderr).not.toContain(token);
  });

  it('rejects missing flag values cleanly', async () => {
    const missingFlag = await runStdioSession(['--backup', '--scopes', 'read'], []);
    expect(missingFlag.code).toBe(1);
    expect(missingFlag.stderr).toContain('Missing value for --backup');
  });

  it('preserves corrupt backup files unchanged on startup failure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prumo-mcp-corrupt-'));
    try {
      const corruptPath = path.join(tmpDir, 'corrupt.json');
      fs.writeFileSync(corruptPath, '{not-valid-backup', 'utf8');
      const corruptRes = await runStdioSession(['--backup', corruptPath], []);
      expect(corruptRes.code).toBe(1);
      expect(fs.readFileSync(corruptPath, 'utf8')).toBe('{not-valid-backup');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('leaves original backup intact and leaves no .tmp.* files on fs write failure', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prumo-mcp-ro-fail-'));
    const roDir = path.join(tmpDir, 'readonly');
    try {
      fs.mkdirSync(roDir, { recursive: true });
      const roBackup = path.join(roDir, 'backup.json');
      const validRaw = JSON.stringify({
        version: 1,
        exportedAt: '2026-12-29T10:00:00.000Z',
        transactions: [],
        budgetCategories: [],
        tags: [],
        tagKeywords: [],
        dailyStatus: [],
        config: [],
        creditCards: [],
      });
      fs.writeFileSync(roBackup, validRaw, 'utf8');
      fs.chmodSync(roDir, 0o555);
      try {
        const roRes = await runStdioSession(
          ['--backup', roBackup, '--today', '2026-12-29'],
          [
            JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: {
                name: 'add_transaction',
                arguments: { amount: 15, type: 'daily', description: 'Should Fail Write' },
              },
            }),
          ],
        );
        expect(roRes.code).toBe(1);
        expect(fs.readdirSync(roDir)).toEqual(['backup.json']);
        expect(fs.readFileSync(roBackup, 'utf8')).toBe(validRaw);
      } finally {
        fs.chmodSync(roDir, 0o755);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('exercises local stdio with canonical transactions:read,transactions:write scopes, compound quick_add_text, Q&A, and confirm_bill_paid', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prumo-mcp-unify-local-'));
    const backupPath = path.join(tmpDir, 'backup.json');

    try {
      const seed = {
        version: 1,
        exportedAt: '2026-12-29T10:00:00.000Z',
        tags: [
          { id: 'tag-food', name: 'Alimentação', color: '#FFB74D', calcSaldos: true, calcPerformance: true, calcEconomizado: false, calcCustoVida: true, calcDiarioMedio: true },
          { id: 'tag-trans', name: 'Transporte', color: '#3B82F6', calcSaldos: true, calcPerformance: true, calcEconomizado: false, calcCustoVida: true, calcDiarioMedio: true },
        ],
        tagKeywords: [
          { id: 'kw-1', tagId: 'tag-food', keyword: 'padaria' },
          { id: 'kw-2', tagId: 'tag-trans', keyword: 'uber' },
        ],
        creditCards: [{ id: 'card-nu', name: 'Nubank', closingDay: 10, dueDay: 17, color: '#8A05BE' }],
        budgetCategories: [{ id: 'cat-1', name: 'Diário', monthlyAmount: 3000 }],
        config: [
          { key: 'daily_divisor', value: '30' },
          { key: 'tag_budgets_v1', value: JSON.stringify({ 'tag-food': 100 }) },
        ],
        dailyStatus: [],
        transactions: [
          {
            id: 'tx-inc-1',
            amount: 5000,
            type: 'income',
            date: '2026-12-01T12:00:00.000Z',
            description: 'Salário',
            tagId: '',
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-claro-1',
            amount: 119.9,
            type: 'expense',
            date: '2026-12-30T12:00:00.000Z',
            description: 'Claro Internet',
            tagId: 'tag-trans',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: true,
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
        ],
      };
      fs.writeFileSync(backupPath, JSON.stringify(seed, null, 2), 'utf8');

      const requests = [
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'gastei 32 no uber e 18 na padaria', default_type: 'daily', dry_run: false },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'get_safe_to_spend',
            arguments: { today: '2026-12-29', simulate_spend_today: 25 },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'get_spending_breakdown',
            arguments: { month: '2026-12', top_limit: 5 },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'confirm_bill_paid',
            arguments: { bill_query: 'Claro', date: '2026-12-29', dry_run: true },
          },
        }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'confirm_bill_paid',
            arguments: { bill_query: 'Claro', date: '2026-12-29', dry_run: false, idempotency_key: 'stdio-claro-1' },
          },
        }),
      ];

      const { code, stderr, responses } = await runStdioSession(
        ['--backup', backupPath, '--today', '2026-12-29', '--scopes', 'transactions:read,transactions:write'],
        requests,
      );

      expect(code).toBe(0);
      expect(stderr).toBe('');
      expect(responses).toHaveLength(5);

      const quick = JSON.parse(responses[0].result.content[0].text);
      expect(quick).toMatchObject({ ok: true, mode: 'compound', created_count: 2 });

      const safe = JSON.parse(responses[1].result.content[0].text);
      expect(safe).toMatchObject({
        ok: true,
        today: '2026-12-29',
        spent_today: 50,
        daily_target: 100,
        upcoming_bills_remaining: 119.9,
      });
      expect(typeof safe.simulated_tomorrow_allowance).toBe('number');

      const breakdown = JSON.parse(responses[2].result.content[0].text);
      expect(breakdown).toMatchObject({ ok: true, month: '2026-12' });
      expect(breakdown.top_tags.length).toBeGreaterThanOrEqual(2);

      const billDry = JSON.parse(responses[3].result.content[0].text);
      expect(billDry).toMatchObject({
        ok: true,
        dry_run: true,
        matched_bill: { title: 'Claro Internet', expected_amount: 119.9 },
      });

      const billCommit = JSON.parse(responses[4].result.content[0].text);
      expect(billCommit).toMatchObject({
        ok: true,
        dry_run: false,
        matched_bill: { title: 'Claro Internet' },
      });
      expect(billCommit.transaction.id).toBeTruthy();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bridges live stdin/stdout to transpiled supabase/functions/prumo-mcp/index.ts over HTTP with 15 tools and empty stderr', async () => {
    const edgeSource = fs.readFileSync(EDGE_ENTRY_PATH, 'utf8');
    const transpiled = ts.transpileModule(edgeSource, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: 'index.ts',
    }).outputText;

    let seq = 1;
    const nextUuid = () => `00000000-0000-4000-8000-${(seq++).toString(16).padStart(12, '0')}`;
    const userId = '11111111-1111-4111-8111-111111111111';
    const tagFood = 'aaaa1111-1111-4111-8111-111111111111';
    const tagTrans = 'aaaa2222-1111-4111-8111-111111111111';
    const cardNu = 'cccc1111-1111-4111-8111-111111111111';
    const token = 'prm_livebridge11112222333344445555666677778888';
    const tokenHash = createHash('sha256').update(token, 'utf8').digest('hex');

    const tables = {
      mcp_tokens: [
        {
          id: 'tok-live-1111-4111-8111-111111111111',
          user_id: userId,
          label: 'Live Bridge Test',
          token_prefix: token.slice(0, 12),
          token_hash: tokenHash,
          scopes: ['transactions:read', 'transactions:write'],
          default_type: 'daily',
          timezone: 'America/Sao_Paulo',
          expires_at: new Date(Date.now() + 86_400_000).toISOString(),
          revoked_at: null,
          last_used_at: null,
        },
      ],
      mcp_audit_log: [],
      tags: [
        { id: tagFood, user_id: userId, name: 'Alimentação', color: '#F59E0B', calc_saldos: true, calc_performance: true, calc_economizado: false, calc_custo_vida: true, calc_diario_medio: true, deleted_at: null },
        { id: tagTrans, user_id: userId, name: 'Transporte', color: '#3B82F6', calc_saldos: true, calc_performance: true, calc_economizado: false, calc_custo_vida: true, calc_diario_medio: true, deleted_at: null },
      ],
      tag_keywords: [
        { id: 'kw-food-1111-4111-8111-111111111111', user_id: userId, tag_id: tagFood, keyword: 'padaria', deleted_at: null },
        { id: 'kw-trans-1111-4111-8111-111111111111', user_id: userId, tag_id: tagTrans, keyword: 'uber', deleted_at: null },
      ],
      credit_cards: [
        { id: cardNu, user_id: userId, name: 'Nubank', closing_day: 10, due_day: 17, color: '#8A05BE', deleted_at: null },
      ],
      budget_categories: [
        { id: 'bcat-1111-1111-4111-8111-111111111111', user_id: userId, name: 'Diário', monthly_amount: 3000, deleted_at: null },
      ],
      user_config: [
        { user_id: userId, key: 'daily_divisor', value: '30', deleted_at: null },
        { user_id: userId, key: 'tag_budgets_v1', value: JSON.stringify({ [tagFood]: 100 }), deleted_at: null },
      ],
      transactions: [
        {
          id: '22221111-1111-4111-8111-111111111111',
          user_id: userId,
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
          id: '33331111-1111-4111-8111-111111111111',
          user_id: userId,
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
      ],
    };

    const fakeSupabase = {
      from(table) {
        const store = tables[table];
        let op = 'select';
        let payload = null;
        let wantSelect = false;
        let wantCount = false;
        const filters = [];
        const orders = [];
        let rangeSpec = null;
        let limitSpec = null;
        let mode = 'many';

        const exec = async () => {
          if (op === 'insert') {
            const rowsToInsert = Array.isArray(payload) ? payload : [payload];
            const inserted = [];
            for (const rawRow of rowsToInsert) {
              const row = { ...rawRow };
              if (!row.id) row.id = nextUuid();
              if (table === 'mcp_audit_log' && !row.created_at) {
                row.created_at = new Date().toISOString();
              }
              if (table === 'mcp_audit_log' && row.idempotency_key != null) {
                const dup = store.some((r) => r.user_id === row.user_id && r.idempotency_key === row.idempotency_key);
                if (dup) {
                  return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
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
            const matched = store.filter((r) => filters.every((f) => f(r)));
            const updated = [];
            for (const r of matched) {
              Object.assign(r, payload);
              updated.push({ ...r });
            }
            if (mode === 'maybeSingle') return { data: updated[0] ?? null, error: null };
            if (mode === 'single') return { data: updated[0] ?? null, error: null };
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
          if (rangeSpec) rows = rows.slice(rangeSpec[0], rangeSpec[1] + 1);
          else if (limitSpec !== null) rows = rows.slice(0, limitSpec);
          if (mode === 'maybeSingle') return { data: rows[0] ?? null, error: null, count: wantCount ? totalCount : undefined };
          if (mode === 'single') return { data: rows[0] ?? null, error: null, count: wantCount ? totalCount : undefined };
          return { data: rows, error: null, count: wantCount ? totalCount : undefined };
        };

        const builder = {
          select(_cols, opts) {
            if (op === 'insert' || op === 'update') wantSelect = true;
            if (opts?.count === 'exact') wantCount = true;
            return builder;
          },
          insert(data) { op = 'insert'; payload = data; return builder; },
          update(data) { op = 'update'; payload = data; return builder; },
          eq(col, val) { filters.push((r) => r[col] === val); return builder; },
          in(col, vals) { filters.push((r) => vals.includes(r[col])); return builder; },
          is(col, val) { filters.push((r) => (r[col] ?? null) === val); return builder; },
          gte(col, val) { filters.push((r) => String(r[col] ?? '') >= String(val)); return builder; },
          lte(col, val) { filters.push((r) => String(r[col] ?? '') <= String(val)); return builder; },
          ilike(col, pattern) {
            const needle = String(pattern).replace(/%/g, '').toLowerCase();
            filters.push((r) => String(r[col] ?? '').toLowerCase().includes(needle));
            return builder;
          },
          order(col, opts) { orders.push({ col, asc: opts?.ascending !== false }); return builder; },
          range(from, to) { rangeSpec = [from, to]; return builder; },
          limit(n) { limitSpec = n; return builder; },
          maybeSingle() { mode = 'maybeSingle'; return exec(); },
          single() { mode = 'single'; return exec(); },
          then(onFulfilled, onRejected) { return exec().then(onFulfilled, onRejected); },
        };
        return builder;
      },
    };

    let edgeHandler = null;
    const env = {
      SUPABASE_URL: 'https://example.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'srv-secret-key-bridge-test',
    };
    const modExports = {};
    const fn = new Function('require', 'exports', 'module', 'Deno', transpiled);
    fn(
      (spec) => {
        if (spec === '@supabase/supabase-js') return { createClient: () => fakeSupabase };
        throw new Error(`Unexpected import: ${spec}`);
      },
      modExports,
      { exports: modExports },
      {
        env: { get: (k) => env[k] },
        serve: (handler) => { edgeHandler = handler; },
      },
    );
    if (!edgeHandler) throw new Error('Failed to capture Deno.serve handler');

    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const bodyBuffer = Buffer.concat(chunks);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === 'string') headers.set(k, v);
        else if (Array.isArray(v)) headers.set(k, v.join(', '));
      }
      const webReq = new Request(`http://127.0.0.1${req.url || '/'}`, {
        method: req.method || 'POST',
        headers,
        body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuffer,
      });
      const webRes = await edgeHandler(webReq);
      const resHeaders = {};
      webRes.headers.forEach((value, key) => {
        resHeaders[key] = value;
      });
      res.writeHead(webRes.status, resHeaders);
      const text = await webRes.text();
      res.end(text);
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const url = `http://127.0.0.1:${addr.port}`;

    try {
      const { code, stdout, stderr, responses } = await runStdioSession(
        ['--url', url, '--token', token],
        [
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-03-26', clientInfo: { name: 'bridge-e2e', version: '1.0' } },
          }),
          JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
          JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: {
              name: 'quick_add_text',
              arguments: { text: 'gastei 32 no uber em 29/12/2026 e 18 na padaria em 29/12/2026', dry_run: false, idempotency_key: 'bridge-quick-1' },
            },
          }),
          JSON.stringify({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: {
              name: 'get_safe_to_spend',
              arguments: { today: '2026-12-29', simulate_spend_today: 20 },
            },
          }),
          JSON.stringify({
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: {
              name: 'get_spending_breakdown',
              arguments: { month: '2026-12', top_limit: 5 },
            },
          }),
          JSON.stringify({
            jsonrpc: '2.0',
            id: 6,
            method: 'tools/call',
            params: {
              name: 'confirm_bill_paid',
              arguments: { bill_query: 'Claro', date: '2026-12-29', dry_run: false, idempotency_key: 'bridge-claro-1' },
            },
          }),
        ],
      );

      expect(code).toBe(0);
      expect(stderr).toBe('');
      expect(stdout).not.toContain(token);
      expect(stdout).not.toContain('srv-secret-key-bridge-test');
      expect(responses).toHaveLength(6);

      expect(responses[0].result.protocolVersion).toBe('2025-03-26');
      expect(responses[1].result.tools).toHaveLength(15);

      const quickRes = responses[2].result.structuredContent;
      expect(quickRes).toMatchObject({ ok: true, mode: 'compound', created_count: 2 });

      const safeRes = responses[3].result.structuredContent;
      expect(safeRes).toMatchObject({
        ok: true,
        today: '2026-12-29',
        month: '2026-12',
        daily_target: 100,
        upcoming_bills_remaining: 120,
      });

      const breakdownRes = responses[4].result.structuredContent;
      expect(breakdownRes).toMatchObject({ ok: true, month: '2026-12' });
      expect(breakdownRes.top_tags.length).toBeGreaterThanOrEqual(2);

      const billRes = responses[5].result.structuredContent;
      expect(billRes).toMatchObject({
        ok: true,
        dry_run: false,
        matched_bill: { kind: 'recurring', title: 'Claro Internet', expected_amount: 120 },
      });
      expect(billRes.audit_log_id).toBeTruthy();
      expect(tables.transactions).toHaveLength(5);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
