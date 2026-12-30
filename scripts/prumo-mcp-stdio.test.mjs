import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, 'prumo-mcp-stdio.mjs');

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
      expect(responses[1].result.tools).toHaveLength(12);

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
});
