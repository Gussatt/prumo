import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, 'prumo-mcp-stdio.mjs');

function runStdioSession(args, lines) {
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
      const responses = stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      resolve({ code, stdout, stderr, responses });
    });

    child.stdin.write(`${lines.join('\n')}\n`);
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
});
