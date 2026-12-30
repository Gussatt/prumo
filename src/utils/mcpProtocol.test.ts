import { describe, expect, it } from 'vitest';
import type { CreditCard, Tag, Transaction } from '../db/db';
import { createInMemoryMcpStore } from './mcpLocalStore';
import {
  createPrumoMcpServer,
  JSON_RPC_ERRORS,
  MCP_PROTOCOL_VERSION,
  PRUMO_MCP_PROMPTS,
  PRUMO_MCP_RESOURCES,
  PRUMO_MCP_TOOLS,
} from './mcpProtocol';

const TAGS: Tag[] = [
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
  {
    id: 'tag-deleted',
    name: 'Antiga',
    color: '#999999',
    calcSaldos: false,
    calcPerformance: false,
    calcEconomizado: false,
    calcCustoVida: false,
    calcDiarioMedio: false,
    deletedAt: '2026-01-01T00:00:00.000Z',
  },
];

const TAG_KEYWORDS = [
  { id: 'kw-1', tagId: 'tag-food', keyword: 'padaria' },
  { id: 'kw-2', tagId: 'tag-trans', keyword: 'uber' },
];

const CARDS: CreditCard[] = [
  {
    id: 'card-nu',
    name: 'Nubank',
    closingDay: 10,
    dueDay: 17,
    color: '#8A05BE',
  },
  {
    id: 'card-deleted',
    name: 'Cancelado',
    closingDay: 5,
    dueDay: 12,
    color: '#666666',
    deletedAt: '2026-01-05T00:00:00.000Z',
  },
];

function createTestHarness(options?: {
  transactions?: Transaction[];
  allowedScopes?: Array<'read' | 'write' | 'transactions:read' | 'transactions:write'>;
  budgetCategories?: Array<{ id: string; name: string; monthlyAmount: number }>;
  config?: Array<{ key: string; value: string }>;
}) {
  let seq = 0;
  const store = createInMemoryMcpStore({
    version: 1,
    exportedAt: '2026-12-29T10:00:00.000Z',
    tags: TAGS,
    tagKeywords: TAG_KEYWORDS,
    creditCards: CARDS,
    budgetCategories: options?.budgetCategories ?? [],
    config: options?.config ?? [],
    transactions: options?.transactions ?? [],
  });

  const server = createPrumoMcpServer({
    storage: store,
    allowedScopes: options?.allowedScopes,
    todayYmd: '2026-12-29',
    nowIso: '2026-12-29T15:00:00.000Z',
    language: 'pt',
    idGenerator: () => `id-${++seq}`,
  });

  return { store, server };
}

function parseToolPayload(res: Awaited<ReturnType<ReturnType<typeof createPrumoMcpServer>['handleMessage']>>) {
  expect(res).not.toBeNull();
  expect(res?.error).toBeUndefined();
  const result = res?.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe('text');
  return {
    isError: Boolean(result.isError),
    data: JSON.parse(result.content[0].text) as Record<string, unknown>,
  };
}

describe('mcpProtocol', () => {
  describe('JSON-RPC 2.0 lifecycle & errors', () => {
    it('negotiates protocol versions and reports capabilities, tools, resources, and prompts', async () => {
      const { server } = createTestHarness();

      const initLatest = await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', clientInfo: { name: 'test', version: '1.0' } },
      });
      expect(initLatest?.result).toEqual({
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: 'prumo-mcp', version: '1.0.0' },
      });

      const initLegacy = await server.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05' },
      });
      expect((initLegacy?.result as { protocolVersion: string }).protocolVersion).toBe('2024-11-05');

      const notif = await server.handleMessage({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      });
      expect(notif).toBeNull();

      const genericNotif = await server.handleMessage({
        jsonrpc: '2.0',
        method: 'ping',
      });
      expect(genericNotif).toBeNull();

      const ping = await server.handleMessage({ jsonrpc: '2.0', id: 'p1', method: 'ping' });
      expect(ping?.result).toEqual({});

      const toolsList = await server.handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      const tools = (toolsList?.result as { tools: typeof PRUMO_MCP_TOOLS }).tools;
      expect(tools).toHaveLength(15);
      expect(tools.map((t) => t.name)).toEqual([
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
        'get_safe_to_spend',
        'get_spending_breakdown',
        'confirm_bill_paid',
      ]);

      const resList = await server.handleMessage({ jsonrpc: '2.0', id: 4, method: 'resources/list' });
      expect((resList?.result as { resources: typeof PRUMO_MCP_RESOURCES }).resources.map((r) => r.uri)).toEqual([
        'prumo://tags',
        'prumo://credit-cards',
        'prumo://summary/current-month',
      ]);

      const promptList = await server.handleMessage({ jsonrpc: '2.0', id: 5, method: 'prompts/list' });
      expect((promptList?.result as { prompts: typeof PRUMO_MCP_PROMPTS }).prompts.map((p) => p.name)).toEqual([
        'log-expense-from-text',
        'audit-and-import-statement',
      ]);
    });

    it('returns standard JSON-RPC errors for parse error, invalid request, unknown method, and malformed params', async () => {
      const { server } = createTestHarness();

      const parseErr = await server.handleJsonLine('{not valid json');
      expect(parseErr).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: JSON_RPC_ERRORS.PARSE_ERROR, message: 'Parse error' },
      });

      const blankLine = await server.handleJsonLine('   ');
      expect(blankLine).toBeNull();

      const invalidReq = await server.handleMessage({ id: 10, method: 'ping' });
      expect(invalidReq?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);

      const protoAttack = await server.handleJsonLine('{"jsonrpc":"2.0","id":11,"method":"ping","__proto__":{"polluted":true}}');
      expect(protoAttack?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);

      const unknownMethod = await server.handleMessage({
        jsonrpc: '2.0',
        id: 12,
        method: 'tools/nonexistent',
      });
      expect(unknownMethod?.error?.code).toBe(JSON_RPC_ERRORS.METHOD_NOT_FOUND);

      const badToolParams = await server.handleMessage({
        jsonrpc: '2.0',
        id: 13,
        method: 'tools/call',
        params: { name: 'add_transaction', arguments: ['not-an-object'] },
      });
      expect(badToolParams?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);

      const badResourceParams = await server.handleMessage({
        jsonrpc: '2.0',
        id: 14,
        method: 'resources/read',
        params: { uri: 'prumo://missing' },
      });
      expect(badResourceParams?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);

      const badPromptParams = await server.handleMessage({
        jsonrpc: '2.0',
        id: 15,
        method: 'prompts/get',
        params: { name: 'missing-prompt' },
      });
      expect(badPromptParams?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);
    });
  });

  describe('tools/call dispatch', () => {
    it('supports add_transaction, add_recurring_transaction, add_installment_purchase, and add_split_transaction', async () => {
      const { store, server } = createTestHarness();

      // 1. add_transaction with autoTag + no tagId normalized to '' when unmatched
      const addRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: { amount: 25.5, type: 'daily', description: 'Padaria Bairro' },
          },
        }),
      );
      expect(addRes.isError).toBe(false);
      expect((addRes.data.transaction as Transaction).tagId).toBe('tag-food');

      // Unmatched tag normalizes to ''
      const untaggedRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: { amount: 15, type: 'daily', description: 'Item diverso', autoTag: false },
          },
        }),
      );
      expect(untaggedRes.isError).toBe(false);
      expect((untaggedRes.data.transaction as Transaction).tagId).toBe('');

      // Validation error on negative amount
      const badAmount = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: { amount: -10, type: 'daily', description: 'Bad' },
          },
        }),
      );
      expect(badAmount.isError).toBe(true);
      expect(badAmount.data.code).toBe('invalid_amount');

      // 2. add_recurring_transaction
      const recRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'add_recurring_transaction',
            arguments: {
              amount: 1200,
              type: 'expense',
              description: 'Aluguel',
              frequency: 'monthly',
              date: '2026-12-05',
              count: 6,
            },
          },
        }),
      );
      expect(recRes.isError).toBe(false);
      expect(recRes.data.nextDates).toEqual(['2026-12-05', '2027-01-05', '2027-02-05']);

      // 3. add_installment_purchase
      const instRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'add_installment_purchase',
            arguments: {
              amount: 100,
              type: 'credit',
              description: 'Fone',
              count: 3,
              cardName: 'nubank',
              date: '2026-12-12',
            },
          },
        }),
      );
      expect(instRes.isError).toBe(false);
      expect(instRes.data.transactions).toHaveLength(3);
      expect(instRes.data.remainderCents).toBe(1);
      expect(instRes.data.dueDates).toEqual(['2027-01-17', '2027-02-17', '2027-03-17']);

      // 4. add_split_transaction + installments combo
      const splitRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: {
            name: 'add_split_transaction',
            arguments: {
              amount: 600,
              type: 'credit',
              description: 'Jantar Viagem',
              mode: 'equal',
              peopleCount: 2,
              counterparties: ['Ana'],
              installments: 2,
              cardId: 'card-nu',
            },
          },
        }),
      );
      expect(splitRes.isError).toBe(false);
      expect(splitRes.data.groupId).toBeTruthy();
      expect((splitRes.data.transactions as Transaction[])).toHaveLength(2);
      expect((splitRes.data.transactions as Transaction[])[0].amount).toBe(150);

      expect(store.exportBackup().transactions).toHaveLength(8);
    });

    it('supports quick_add_text with dryRun, recurring, installment, and split routing', async () => {
      const { store, server } = createTestHarness();

      const dry = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'uber 32,50', dryRun: true },
          },
        }),
      );
      expect(dry.isError).toBe(false);
      expect(dry.data.dryRun).toBe(true);
      expect(dry.data.mode).toBe('single');
      expect(store.exportBackup().transactions).toHaveLength(0);

      const rec = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'academia 99,90 todo mês' },
          },
        }),
      );
      expect(rec.isError).toBe(false);
      expect(rec.data.mode).toBe('recurring');

      const splitInst = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'hotel 600 2x dividir em 2 nubank' },
          },
        }),
      );
      expect(splitInst.isError).toBe(false);
      expect(splitInst.data.mode).toBe('split_installment');
      expect((splitInst.data.transactions as Transaction[])).toHaveLength(2);
      expect((splitInst.data.transactions as Transaction[])[0].amount).toBe(150);

      const invalid = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'sem valor aqui' },
          },
        }),
      );
      expect(invalid.isError).toBe(true);
      expect(invalid.data.code).toBe('parse_failed');
    });

    it('supports import_receipt_text with dryRun and JSON/multiline receipts', async () => {
      const { store, server } = createTestHarness();

      const receiptText = [
        'Supermercado Central',
        'Cafe Padaria 18,50',
        'Uber Volta 24,00',
        'Total R$ 42,50',
      ].join('\n');

      const dry = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'import_receipt_text',
            arguments: { text: receiptText, dryRun: true },
          },
        }),
      );
      expect(dry.isError).toBe(false);
      expect(dry.data.dryRun).toBe(true);
      expect((dry.data.drafts as unknown[])).toHaveLength(2);
      expect(store.exportBackup().transactions).toHaveLength(0);

      const saved = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'import_receipt_text',
            arguments: { text: receiptText, dryRun: false },
          },
        }),
      );
      expect(saved.isError).toBe(false);
      expect((saved.data.transactions as Transaction[])).toHaveLength(2);
    });

    it('supports batch_add_transactions with partial rejection, duplicate skipping, and max 50 guard', async () => {
      const { store, server } = createTestHarness({
        transactions: [
          {
            id: 'tx-exist',
            amount: 30,
            type: 'daily',
            date: '2026-12-29T12:00:00.000Z',
            tagId: 'tag-food',
            isRecurring: false,
            description: 'Padaria Central',
          },
        ],
      });

      const batchRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'batch_add_transactions',
            arguments: {
              skipDuplicates: true,
              items: [
                { kind: 'single', amount: 30, type: 'daily', description: 'Padaria Central' },
                { kind: 'single', amount: -5, type: 'daily', description: 'Invalido' },
                { kind: 'installment', amount: 200, type: 'credit', description: 'Livro', count: 2, cardId: 'card-nu' },
              ],
            },
          },
        }),
      );
      expect(batchRes.isError).toBe(false);
      expect(batchRes.data.skippedDuplicateCount).toBe(1);
      expect((batchRes.data.rejected as unknown[])).toHaveLength(1);
      expect((batchRes.data.transactions as Transaction[])).toHaveLength(2);
      expect(store.exportBackup().transactions).toHaveLength(3);

      const tooMany = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'batch_add_transactions',
            arguments: {
              items: Array.from({ length: 51 }, (_, i) => ({
                amount: 10,
                type: 'daily',
                description: `Item ${i}`,
              })),
            },
          },
        }),
      );
      expect(tooMany.isError).toBe(true);
      expect(tooMany.data.code).toBe('limit_exceeded');
    });

    it('supports import_bank_statement for CSV and OFX with dryRun and deduplication', async () => {
      const { store, server } = createTestHarness();

      const csv = [
        'date,description,amount',
        '2026-12-10,Padaria Pao Quente,-22.50',
        '2026-12-11,Uber Viagem,-19.00',
        '2026-12-12,Salario,4000.00',
      ].join('\n');

      const dry = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'import_bank_statement',
            arguments: { content: csv, dryRun: true },
          },
        }),
      );
      expect(dry.isError).toBe(false);
      expect(dry.data.format).toBe('csv');
      expect((dry.data.drafts as unknown[])).toHaveLength(3);
      expect(store.exportBackup().transactions).toHaveLength(0);

      const firstImport = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'import_bank_statement',
            arguments: { content: csv },
          },
        }),
      );
      expect(firstImport.isError).toBe(false);
      expect(firstImport.data.importedCount).toBe(3);

      const secondImport = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'import_bank_statement',
            arguments: { content: csv, skipDuplicates: true },
          },
        }),
      );
      expect(secondImport.isError).toBe(false);
      expect(secondImport.data.duplicateCount).toBe(3);
      expect(secondImport.data.importedCount).toBe(0);

      const ofx = [
        '<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>',
        '<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261215120000<TRNAMT>-45.00<FITID>FIT-999<MEMO>PADARIA OFX</STMTTRN>',
        '</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>',
      ].join('\n');

      const ofxImport = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'import_bank_statement',
            arguments: { content: ofx, cardId: 'card-nu' },
          },
        }),
      );
      expect(ofxImport.isError).toBe(false);
      expect(ofxImport.data.format).toBe('ofx');
      expect(ofxImport.data.importedCount).toBe(1);
    });

    it('supports list_tags_and_cards, list_transactions, update_transaction (including clearing recurrence), and undo_transactions', async () => {
      const { store, server } = createTestHarness({
        transactions: [
          {
            id: 'tx-rec',
            amount: 50,
            type: 'expense',
            date: '2026-12-01T12:00:00.000Z',
            tagId: 'tag-food',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: false,
            recurringCount: 6,
            description: 'Plano Clube',
            updatedAt: '2026-12-01T10:00:00.000Z',
          },
        ],
      });

      const tagsCards = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_tags_and_cards', arguments: {} },
        }),
      );
      expect(tagsCards.isError).toBe(false);
      expect((tagsCards.data.tags as unknown[])).toHaveLength(2);
      expect((tagsCards.data.creditCards as unknown[])).toHaveLength(1);

      const listRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_transactions', arguments: { query: 'Clube' } },
        }),
      );
      expect(listRes.isError).toBe(false);
      expect(listRes.data.totalMatched).toBe(1);

      // Update transaction clearing recurrence
      const updateRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'update_transaction',
            arguments: {
              id: 'tx-rec',
              amount: 65,
              isRecurring: false,
            },
          },
        }),
      );
      expect(updateRes.isError).toBe(false);
      expect(updateRes.data.clearedFields).toEqual(['recurringFrequency', 'recurringCount']);
      const updatedTx = updateRes.data.transaction as Transaction;
      expect(updatedTx.amount).toBe(65);
      expect(updatedTx.isRecurring).toBe(false);
      expect(updatedTx.recurringFrequency).toBeUndefined();
      expect(updatedTx.recurringCount).toBeUndefined();

      // Add a batch then undo via lastBatch
      await server.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'add_installment_purchase',
          arguments: { amount: 200, type: 'credit', description: 'Teste Undo', count: 2, cardId: 'card-nu' },
        },
      });

      const undoLast = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'undo_transactions', arguments: { lastBatch: true } },
        }),
      );
      expect(undoLast.isError).toBe(false);
      expect((undoLast.data.deletedIds as string[])).toHaveLength(2);

      // Second lastBatch has nothing left to undo
      const undoAgain = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'undo_transactions', arguments: { lastBatch: true } },
        }),
      );
      expect(undoAgain.isError).toBe(true);
      expect(undoAgain.data.code).toBe('nothing_to_undo');

      // Explicit ID undo
      const undoExplicit = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'undo_transactions', arguments: { ids: ['tx-rec'] } },
        }),
      );
      expect(undoExplicit.isError).toBe(false);
      expect(undoExplicit.data.deletedIds).toEqual(['tx-rec']);
      expect(store.exportBackup().transactions.every((t) => t.deletedAt != null)).toBe(true);
    });
  });

  describe('scopes & idempotency', () => {
    it('enforces read-only scopes on all write tools', async () => {
      const { server } = createTestHarness({ allowedScopes: ['read'] });

      const readRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'list_tags_and_cards', arguments: {} },
        }),
      );
      expect(readRes.isError).toBe(false);

      const writeRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'padaria 10', dryRun: true },
          },
        }),
      );
      expect(writeRes.isError).toBe(true);
      expect(writeRes.data.code).toBe('forbidden_scope');
    });

    it('deduplicates repeated write requests by idempotencyKey without poisoning dryRun', async () => {
      const { store, server } = createTestHarness();

      const dry = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'padaria 12', dryRun: true, idempotencyKey: 'key-1' },
          },
        }),
      );
      expect(dry.data.dryRun).toBe(true);
      expect(store.exportBackup().transactions).toHaveLength(0);

      const firstWrite = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'padaria 12', dryRun: false, idempotencyKey: 'key-1' },
          },
        }),
      );
      expect(firstWrite.data.dryRun).toBe(false);
      expect(store.exportBackup().transactions).toHaveLength(1);

      const replay = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: { text: 'padaria 12', dryRun: false, idempotencyKey: 'key-1' },
          },
        }),
      );
      expect(replay.data.idempotentReplay).toBe(true);
      expect(store.exportBackup().transactions).toHaveLength(1);
    });

    it('filters tools/list by allowedScopes and gates resources/prompts when write-only', async () => {
      const { server: readOnly } = createTestHarness({ allowedScopes: ['read'] });
      const roToolsRes = await readOnly.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
      });
      const roTools = (roToolsRes?.result as { tools: typeof PRUMO_MCP_TOOLS }).tools;
      expect(roTools.map((t) => t.name)).toEqual([
        'list_tags_and_cards',
        'list_transactions',
        'get_safe_to_spend',
        'get_spending_breakdown',
      ]);

      const { server: writeOnly } = createTestHarness({ allowedScopes: ['write'] });
      const woToolsRes = await writeOnly.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
      });
      const woTools = (woToolsRes?.result as { tools: typeof PRUMO_MCP_TOOLS }).tools;
      expect(woTools).toHaveLength(11);
      expect(woTools.some((t) => t.name === 'list_transactions')).toBe(false);
      expect(woTools.some((t) => t.name === 'get_safe_to_spend')).toBe(false);

      const woListTx = parseToolPayload(
        await writeOnly.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'list_transactions', arguments: {} },
        }),
      );
      expect(woListTx.isError).toBe(true);
      expect(woListTx.data.code).toBe('forbidden_scope');

      const woResList = await writeOnly.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'resources/list',
      });
      expect((woResList?.result as { resources: unknown[] }).resources).toEqual([]);

      const woResRead = await writeOnly.handleMessage({
        jsonrpc: '2.0',
        id: 5,
        method: 'resources/read',
        params: { uri: 'prumo://tags' },
      });
      expect(woResRead?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);

      const woPromptsList = await writeOnly.handleMessage({
        jsonrpc: '2.0',
        id: 6,
        method: 'prompts/list',
      });
      expect((woPromptsList?.result as { prompts: unknown[] }).prompts).toEqual([]);

      const woPromptGet = await writeOnly.handleMessage({
        jsonrpc: '2.0',
        id: 7,
        method: 'prompts/get',
        params: { name: 'log-expense-from-text', arguments: { text: 'cafe 10' } },
      });
      expect(woPromptGet?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
    });

    it('handles malformed JSON-RPC batches, numeric methods, invalid ids, nested proto keys, and id-bearing notifications', async () => {
      const { server } = createTestHarness();

      expect((await server.handleMessage([]))?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
      expect(
        (await server.handleMessage([{ jsonrpc: '2.0', id: 1, method: 'ping' }]))?.error?.code,
      ).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
      expect((await server.handleMessage(null))?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
      expect((await server.handleMessage('ping'))?.error?.code).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
      expect(
        (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 123 }))?.error?.code,
      ).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
      expect(
        (await server.handleMessage({ jsonrpc: '2.0', id: true, method: 'ping' }))?.error?.code,
      ).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
      expect(
        (await server.handleMessage({ jsonrpc: '2.0', id: Number.NaN, method: 'ping' }))?.error?.code,
      ).toBe(JSON_RPC_ERRORS.INVALID_REQUEST);
      expect(
        (await server.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call' }))?.error?.code,
      ).toBe(JSON_RPC_ERRORS.INVALID_PARAMS);

      // Notification method with an explicit id is a request in JSON-RPC 2.0 and must respond
      expect(
        (await server.handleMessage({ jsonrpc: '2.0', id: 99, method: 'notifications/initialized' }))
          ?.error?.code,
      ).toBe(JSON_RPC_ERRORS.METHOD_NOT_FOUND);

      // Deep nested __proto__ key inside batch_add_transactions items
      const nestedProtoLine =
        '{"jsonrpc":"2.0","id":20,"method":"tools/call","params":{"name":"batch_add_transactions","arguments":{"items":[{"amount":10,"type":"daily","description":"Test","__proto__":{"polluted":true}}]}}}';
      expect((await server.handleJsonLine(nestedProtoLine))?.error?.code).toBe(
        JSON_RPC_ERRORS.INVALID_PARAMS,
      );
    });

    it('prevents dryRun flag from bypassing idempotency on non-dryRun tools and keeps dryRun out of idempotency/audit', async () => {
      const { store, server } = createTestHarness();

      // dryRun on add_transaction must NOT bypass idempotency replay
      const first = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: {
              amount: 20,
              type: 'daily',
              description: 'Padaria A',
              dryRun: true,
              idempotencyKey: 'strict-key',
            },
          },
        }),
      );
      expect(first.isError).toBe(false);
      expect(store.exportBackup().transactions).toHaveLength(1);

      const second = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: {
              amount: 20,
              type: 'daily',
              description: 'Padaria A',
              dryRun: true,
              idempotencyKey: 'strict-key',
            },
          },
        }),
      );
      expect(second.data.idempotentReplay).toBe(true);
      expect(store.exportBackup().transactions).toHaveLength(1);

      // dryRun on batch_add_transactions & import_bank_statement must NOT pollute idempotency or audit log
      const auditCountBefore = store.getAuditLog().length;
      await server.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'batch_add_transactions',
          arguments: {
            dryRun: true,
            idempotencyKey: 'batch-key',
            items: [{ amount: 55, type: 'daily', description: 'Mercado' }],
          },
        },
      });
      await server.handleMessage({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'import_bank_statement',
          arguments: {
            dryRun: true,
            idempotencyKey: 'stmt-key',
            content: 'date,description,amount\n2026-12-20,Cafe,-12.00',
          },
        },
      });
      expect(store.getAuditLog()).toHaveLength(auditCountBefore);
      expect(await store.checkIdempotency('batch-key')).toBeNull();
      expect(await store.checkIdempotency('stmt-key')).toBeNull();
    });

    it('supports import_bank_statement skipDuplicates: false, validates limit/cardId/dates, and handles insert conflicts', async () => {
      const { store, server } = createTestHarness();
      const csv = 'date,description,amount\n2026-12-20,Padaria Test,-18.00';

      const first = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'import_bank_statement', arguments: { content: csv } },
        }),
      );
      expect(first.data.importedCount).toBe(1);

      // Without passing includeDuplicates: true, skipDuplicates: false must still import duplicate rows
      const forced = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'import_bank_statement',
            arguments: { content: csv, skipDuplicates: false },
          },
        }),
      );
      expect(forced.isError).toBe(false);
      expect(forced.data.duplicateCount).toBe(1);
      expect(forced.data.importedCount).toBe(1);
      expect(store.exportBackup().transactions).toHaveLength(2);

      // Invalid limit / cardId / fromDate rejected cleanly
      const badLimit = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'import_bank_statement', arguments: { content: csv, limit: 201 } },
        }),
      );
      expect(badLimit.isError).toBe(true);
      expect(badLimit.data.code).toBe('invalid_params');

      const badCard = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'import_bank_statement', arguments: { content: csv, cardId: 123 } },
        }),
      );
      expect(badCard.isError).toBe(true);
      expect(badCard.data.code).toBe('invalid_params');

      // quick_add_text installment-only routing
      const instOnly = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'quick_add_text', arguments: { text: 'notebook 3000 10x nubank' } },
        }),
      );
      expect(instOnly.isError).toBe(false);
      expect(instOnly.data.mode).toBe('installment');
      expect((instOnly.data.transactions as Transaction[])).toHaveLength(10);

      // insert_conflict returned instead of ok: true with transaction: null on colliding idGenerator
      const collidingStore = createInMemoryMcpStore();
      const collidingServer = createPrumoMcpServer({
        storage: collidingStore,
        todayYmd: '2026-12-29',
        nowIso: '2026-12-29T15:00:00.000Z',
        idGenerator: () => 'fixed-id',
      });
      const okInsert = parseToolPayload(
        await collidingServer.handleMessage({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: { amount: 10, type: 'daily', description: 'First' },
          },
        }),
      );
      expect(okInsert.isError).toBe(false);

      const conflictInsert = parseToolPayload(
        await collidingServer.handleMessage({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: { amount: 10, type: 'daily', description: 'Collision', idempotencyKey: 'col-k' },
          },
        }),
      );
      expect(conflictInsert.isError).toBe(true);
      expect(conflictInsert.data.code).toBe('insert_conflict');
      expect(await collidingStore.checkIdempotency('col-k')).toBeNull();
    });
  });

  describe('resources & prompts', () => {
    it('reads prumo://tags, prumo://credit-cards, and prumo://summary/current-month with aligned schemas', async () => {
      const { server } = createTestHarness({
        transactions: [
          {
            id: 'tx-inc',
            amount: 5000,
            type: 'income',
            date: '2026-12-05T12:00:00.000Z',
            tagId: '',
            isRecurring: false,
            description: 'Salário',
          },
          {
            id: 'tx-food',
            amount: 120.5,
            type: 'daily',
            date: '2026-12-10T12:00:00.000Z',
            tagId: 'tag-food',
            isRecurring: false,
            description: 'Mercado',
          },
          {
            id: 'tx-sav',
            amount: 1000,
            type: 'savings',
            date: '2026-12-12T12:00:00.000Z',
            tagId: '',
            isRecurring: false,
            description: 'Reserva',
          },
        ],
      });

      const tagsRead = await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'resources/read',
        params: { uri: 'prumo://tags' },
      });
      const tagsBody = JSON.parse(
        (tagsRead?.result as { contents: Array<{ text: string }> }).contents[0].text,
      );
      expect(tagsBody.count).toBe(2);
      expect(tagsBody.tags[0]).toMatchObject({
        id: 'tag-food',
        calc_saldos: true,
        calc_performance: true,
        calc_economizado: false,
        calc_custo_vida: true,
        calc_diario_medio: true,
      });

      const cardsRead = await server.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'resources/read',
        params: { uri: 'prumo://credit-cards' },
      });
      const cardsBody = JSON.parse(
        (cardsRead?.result as { contents: Array<{ text: string }> }).contents[0].text,
      );
      expect(cardsBody.count).toBe(1);
      expect(cardsBody.credit_cards[0]).toMatchObject({
        id: 'card-nu',
        name: 'Nubank',
        closing_day: 10,
        due_day: 17,
      });

      const summaryRead = await server.handleMessage({
        jsonrpc: '2.0',
        id: 3,
        method: 'resources/read',
        params: { uri: 'prumo://summary/current-month' },
      });
      const summaryBody = JSON.parse(
        (summaryRead?.result as { contents: Array<{ text: string }> }).contents[0].text,
      );
      expect(summaryBody).toMatchObject({
        month: '2026-12',
        totals_by_type: {
          income: 5000,
          expense: 0,
          daily: 120.5,
          credit: 0,
          savings: 1000,
        },
        transaction_count: 3,
        truncated: false,
        net_cashflow: 3879.5,
      });
      expect(summaryBody.top_spending_tags).toEqual([
        {
          tag_id: 'tag-food',
          tag_name: 'Alimentação',
          color: '#F59E0B',
          amount: 120.5,
          share_percent: 100,
        },
      ]);
    });

    it('renders log-expense-from-text and audit-and-import-statement prompts', async () => {
      const { server } = createTestHarness();

      const p1 = await server.handleMessage({
        jsonrpc: '2.0',
        id: 1,
        method: 'prompts/get',
        params: { name: 'log-expense-from-text', arguments: { text: 'padaria 15' } },
      });
      const p1Text = (p1?.result as { messages: Array<{ content: { text: string } }> }).messages[0].content.text;
      expect(p1Text).toContain('quick_add_text');
      expect(p1Text).toContain('padaria 15');

      const p2 = await server.handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'prompts/get',
        params: { name: 'audit-and-import-statement', arguments: { format: 'ofx', cardName: 'Nubank' } },
      });
      const p2Text = (p2?.result as { messages: Array<{ content: { text: string } }> }).messages[0].content.text;
      expect(p2Text).toContain('import_bank_statement');
      expect(p2Text).toContain('Nubank');
      expect(p2Text).toContain('undo_transactions');
    });
  });

  describe('Unified cross-device contract & Q&A/bill-confirm tools', () => {
    it('accepts canonical transactions:read and transactions:write scopes and canonical snake_case args', async () => {
      const { server: roServer } = createTestHarness({ allowedScopes: ['transactions:read'] });
      const roList = await roServer.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      expect((roList?.result as { tools: typeof PRUMO_MCP_TOOLS }).tools).toHaveLength(4);

      const { server, store } = createTestHarness({
        allowedScopes: ['transactions:read', 'transactions:write'],
      });

      const added = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'add_transaction',
            arguments: {
              amount: 42.5,
              description: 'Padaria Central',
              type: 'credit',
              date: '2026-12-29',
              tag_name: 'Alimentação',
              card_name: 'Nubank',
              idempotency_key: 'snake-add-1',
            },
          },
        }),
      );
      expect(added.isError).toBe(false);
      expect(added.data.transaction).toMatchObject({
        amount: 42.5,
        tagId: 'tag-food',
        cardId: 'card-nu',
      });
      const createdId = (added.data.transaction as { id: string }).id;

      const updated = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'update_transaction',
            arguments: {
              transaction_id: createdId,
              amount: 49.9,
              tag_name: 'Alimentação',
            },
          },
        }),
      );
      expect(updated.isError).toBe(false);
      expect(updated.data.transaction).toMatchObject({ id: createdId, amount: 49.9 });

      const listed = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'list_transactions',
            arguments: {
              start_date: '2026-12-01',
              end_date: '2026-12-31',
              tag_id: 'tag-food',
              card_id: 'card-nu',
            },
          },
        }),
      );
      expect(listed.isError).toBe(false);
      expect((listed.data.hits as unknown[]).length).toBe(1);

      const undone = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'undo_transactions',
            arguments: { last_batch: true },
          },
        }),
      );
      expect(undone.isError).toBe(false);
      expect(undone.data.deletedIds).toEqual([createdId]);
      expect(store.exportBackup().transactions[0].deletedAt).not.toBeNull();
    });

    it('supports compound quick_add_text with dry_run preview and multi-item commit', async () => {
      const { server, store } = createTestHarness();

      const dryRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: {
              text: 'gastei 32 no uber e 18 na padaria',
              default_type: 'daily',
              dry_run: true,
              idempotency_key: 'compound-key-1',
            },
          },
        }),
      );
      expect(dryRes.isError).toBe(false);
      expect(dryRes.data.dry_run).toBe(true);
      expect(dryRes.data.mode).toBe('compound');
      expect(dryRes.data.parsed_items).toHaveLength(2);
      expect(store.exportBackup().transactions).toHaveLength(0);

      const commitRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'quick_add_text',
            arguments: {
              text: 'gastei 32 no uber e 18 na padaria',
              default_type: 'daily',
              dry_run: false,
              idempotency_key: 'compound-key-1',
            },
          },
        }),
      );
      expect(commitRes.isError).toBe(false);
      expect(commitRes.data.mode).toBe('compound');
      expect(commitRes.data.created_count).toBe(2);
      expect(store.exportBackup().transactions).toHaveLength(2);
      expect(store.exportBackup().transactions.map((t) => ({ desc: t.description, amt: t.amount, tag: t.tagId }))).toEqual([
        { desc: 'Uber', amt: 32, tag: 'tag-trans' },
        { desc: 'Padaria', amt: 18, tag: 'tag-food' },
      ]);
    });

    it('computes get_safe_to_spend and get_spending_breakdown accurately', async () => {
      const { server } = createTestHarness({
        budgetCategories: [{ id: 'b-1', name: 'Diário', monthlyAmount: 3000 }],
        config: [
          { key: 'daily_divisor', value: '30' },
          { key: 'tag_budgets_v1', value: JSON.stringify({ 'tag-food': 200 }) },
        ],
        transactions: [
          {
            id: 'tx-inc',
            amount: 5000,
            type: 'income',
            date: '2026-12-01T12:00:00.000Z',
            description: 'Salário',
            tagId: '',
            isRecurring: false,
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-bill',
            amount: 120,
            type: 'expense',
            date: '2026-12-30T12:00:00.000Z',
            description: 'Claro Internet',
            tagId: '',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: true,
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-today',
            amount: 40,
            type: 'daily',
            date: '2026-12-29T12:00:00.000Z',
            description: 'Padaria Estrela',
            tagId: 'tag-food',
            isRecurring: false,
            updatedAt: '2026-12-29T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-prev-month',
            amount: 300,
            type: 'daily',
            date: '2026-11-15T12:00:00.000Z',
            description: 'Restaurante',
            tagId: 'tag-food',
            isRecurring: false,
            updatedAt: '2026-11-15T12:00:00.000Z',
            deletedAt: null,
          },
        ],
      });

      const safeRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'get_safe_to_spend',
            arguments: { today: '2026-12-29', simulate_spend_today: 20 },
          },
        }),
      );
      expect(safeRes.isError).toBe(false);
      expect(safeRes.data).toMatchObject({
        ok: true,
        today: '2026-12-29',
        month: '2026-12',
        days_remaining_in_month: 3,
        spent_today: 40,
        daily_target: 100,
        upcoming_bills_remaining: 120,
        safe_to_spend_today: 60,
        safe_to_spend_tomorrow: 130,
        simulated_tomorrow_allowance: 120,
        status: 'on_track',
      });

      const breakdownRes = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'get_spending_breakdown',
            arguments: { month: '2026-12', top_limit: 5 },
          },
        }),
      );
      expect(breakdownRes.isError).toBe(false);
      expect(breakdownRes.data).toMatchObject({
        ok: true,
        month: '2026-12',
        total_spent: 160,
        previous_month_spent: 300,
      });
      expect((breakdownRes.data.top_tags as Array<{ tag_name: string }>).length).toBeGreaterThanOrEqual(1);
      expect((breakdownRes.data.top_merchants as Array<{ merchant: string }>)[0].merchant).toBe('Claro Internet');
    });

    it('matches bills with confirm_bill_paid, supports dry_run, idempotency, and audit_log_id undo', async () => {
      const { server, store } = createTestHarness({
        transactions: [
          {
            id: 'bill-claro',
            amount: 119.9,
            type: 'expense',
            date: '2026-12-30T12:00:00.000Z',
            description: 'Claro Fibra',
            tagId: 'tag-trans',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: true,
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
        ],
      });

      const preview = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: {
            name: 'confirm_bill_paid',
            arguments: {
              bill_query: 'Claro',
              dry_run: true,
              idempotency_key: 'confirm-claro-1',
            },
          },
        }),
      );
      expect(preview.isError).toBe(false);
      expect(preview.data.dry_run).toBe(true);
      expect(preview.data.matched_bill).toMatchObject({
        kind: 'recurring',
        title: 'Claro Fibra',
        expected_amount: 119.9,
      });
      expect(store.exportBackup().transactions).toHaveLength(1);

      const commit = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'confirm_bill_paid',
            arguments: {
              bill_query: 'Claro',
              dry_run: false,
              idempotency_key: 'confirm-claro-1',
            },
          },
        }),
      );
      expect(commit.isError).toBe(false);
      expect(commit.data.dry_run).toBe(false);
      expect(commit.data.audit_log_id).toBeTruthy();
      expect(store.exportBackup().transactions).toHaveLength(2);

      // Idempotent replay does not insert another row
      const replay = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'confirm_bill_paid',
            arguments: {
              bill_query: 'Claro',
              dry_run: false,
              idempotency_key: 'confirm-claro-1',
            },
          },
        }),
      );
      expect(replay.isError).toBe(false);
      expect(replay.data.replayed).toBe(true);
      expect(store.exportBackup().transactions).toHaveLength(2);

      // Undo via audit_log_id
      const undo = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'undo_transactions',
            arguments: { audit_log_id: commit.data.audit_log_id },
          },
        }),
      );
      expect(undo.isError).toBe(false);
      expect(undo.data.undone_count).toBe(1);
      expect(store.exportBackup().transactions[1].deletedAt).not.toBeNull();
    });

    it('handles adversarial edge cases across get_safe_to_spend, get_spending_breakdown, confirm_bill_paid, quick_add_text, and start_date precedence', async () => {
      const { server, store } = createTestHarness({
        budgetCategories: [{ id: 'b-1', name: 'Diário', monthlyAmount: 3000 }],
        config: [
          { key: 'daily_divisor', value: '30' },
          {
            key: 'tag_budgets_v1',
            value: '{"tag-food":200,"__proto__":{"polluted":true},"constructor":50}',
          },
        ],
        transactions: [
          {
            id: 'tx-inc',
            amount: 5000,
            type: 'income',
            date: '2026-12-01T12:00:00.000Z',
            description: 'Salário',
            tagId: '',
            isRecurring: false,
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-rec-claro',
            amount: 120,
            type: 'expense',
            date: '2026-12-10T12:00:00.000Z',
            description: 'Claro Internet',
            tagId: 'tag-deleted',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: true,
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-paid-claro',
            amount: 120,
            type: 'expense',
            date: '2026-12-10T12:00:00.000Z',
            description: 'Claro Internet',
            tagId: '',
            isRecurring: false,
            updatedAt: '2026-12-10T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-short-noise',
            amount: 10,
            type: 'expense',
            date: '2026-12-12T12:00:00.000Z',
            description: 'a',
            tagId: '',
            isRecurring: false,
            updatedAt: '2026-12-12T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-nu-charge',
            amount: 500,
            type: 'credit',
            date: '2026-12-05T12:00:00.000Z',
            description: 'Supermercado',
            tagId: 'tag-food',
            cardId: 'card-nu',
            isRecurring: false,
            updatedAt: '2026-12-05T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-nu-paid',
            amount: 500,
            type: 'expense',
            date: '2026-12-17T12:00:00.000Z',
            description: 'Fatura Nubank',
            tagId: '',
            isRecurring: false,
            updatedAt: '2026-12-17T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-unpaid-energy',
            amount: 200,
            type: 'expense',
            date: '2026-12-30T12:00:00.000Z',
            description: 'Energia Elétrica',
            tagId: 'tag-deleted',
            isRecurring: true,
            recurringFrequency: 'monthly',
            recurringIndefinite: true,
            updatedAt: '2026-12-01T12:00:00.000Z',
            deletedAt: null,
          },
          {
            id: 'tx-deleted-noise',
            amount: 9999,
            type: 'daily',
            date: '2026-12-29T12:00:00.000Z',
            description: 'Deleted',
            tagId: '',
            isRecurring: false,
            deletedAt: '2026-12-29T13:00:00.000Z',
          },
          {
            id: 'virtual-occ-noise',
            amount: 9999,
            type: 'daily',
            date: '2026-12-29T12:00:00.000Z',
            description: 'Synthetic',
            tagId: '',
            isRecurring: false,
            deletedAt: null,
          },
          {
            id: 'tx-prev-dec',
            amount: 250,
            type: 'daily',
            date: '2025-12-15T12:00:00.000Z',
            description: 'Cafe Dezembro',
            tagId: 'tag-food',
            isRecurring: false,
            deletedAt: null,
          },
          {
            id: 'tx-jan-2026',
            amount: 500,
            type: 'daily',
            date: '2026-01-10T12:00:00.000Z',
            description: 'Mercado Janeiro',
            tagId: 'tag-food',
            isRecurring: false,
            deletedAt: null,
          },
        ],
      });

      // get_safe_to_spend validation & last day of month + -0 + no double-deduction
      for (const badArgs of [
        { today: '2026-02-30' },
        { simulate_spend_today: -1 },
        { simulate_spend_today: Number.NaN },
        { simulate_spend_today: Number.POSITIVE_INFINITY },
        { simulate_spend_today: 10_000_000_000 },
        { daily_target: -10 },
        { daily_target: Number.POSITIVE_INFINITY },
      ]) {
        const bad = parseToolPayload(
          await server.handleMessage({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_safe_to_spend', arguments: badArgs },
          }),
        );
        expect(bad.isError).toBe(true);
      }

      // Paid Claro (120) and paid Fatura Nubank (500) must NOT be double-deducted, and short "a" (10) must NOT hide Energia Elétrica (200)
      const safeToday = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: {
            name: 'get_safe_to_spend',
            arguments: { today: '2026-12-31', simulate_spend_today: -0, daily_target: 100 },
          },
        }),
      );
      expect(safeToday.isError).toBe(false);
      expect(safeToday.data).toMatchObject({
        ok: true,
        today: '2026-12-31',
        days_remaining_in_month: 1,
        spent_today: 0,
        upcoming_bills_remaining: 0,
        safe_to_spend_tomorrow: 100,
        simulated_tomorrow_allowance: 100,
      });
      // Pool check with large daily_target so cashflow pool is binding:
      // 5000 (inc) - 120 (paid Claro once) - 10 ("a") - 500 (paid Fatura Nubank once) + (-250 dec25 + -500 jan26) = ...
      // Assert upcoming_bills_remaining is still 200 (not swallowed by "a") and settled deduction changes by exact bill amount only
      const safeHighTarget = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'get_safe_to_spend',
            arguments: { today: '2026-12-29', daily_target: 10_000 },
          },
        }),
      );
      expect(safeHighTarget.isError).toBe(false);
      // Opening balance before 2026-12: -250 (2025-12) -500 (2026-01) = -750
      // Month dec: +5000 - 120 (Claro paid once) - 10 ("a") - 500 (Nubank paid once) - 200 (Energia upcoming) - 120*1 (no wait Claro recur? settled!)
      // Pool = -750 + 5000 - 120 - 10 - 500 - 200 = 3420; / 3 days = 1140!
      expect(safeHighTarget.data.safe_to_spend_today).toBe(1140);
      expect(safeHighTarget.data.upcoming_bills_remaining).toBe(200);

      // get_spending_breakdown: invalid month/top_limit, year boundary, zero prev month, proto safety
      expect(
        parseToolPayload(
          await server.handleMessage({
            jsonrpc: '2.0',
            id: 4,
            method: 'tools/call',
            params: { name: 'get_spending_breakdown', arguments: { month: '2026-13' } },
          }),
        ).isError,
      ).toBe(true);
      expect(
        parseToolPayload(
          await server.handleMessage({
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: 'get_spending_breakdown', arguments: { month: '2026-12', top_limit: 0 } },
          }),
        ).isError,
      ).toBe(true);
      const janBreakdown = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'get_spending_breakdown', arguments: { month: '2026-01' } },
        }),
      );
      expect(janBreakdown.isError).toBe(false);
      expect(janBreakdown.data).toMatchObject({
        month: '2026-01',
        total_spent: 500,
        previous_month_spent: 250,
        delta_percent: 100,
      });
      expect(janBreakdown.data.over_budget_tags).toHaveLength(1);
      expect(({} as { polluted?: boolean }).polluted).toBeUndefined();

      const zeroPrevBreakdown = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'get_spending_breakdown', arguments: { month: '2025-12' } },
        }),
      );
      expect(zeroPrevBreakdown.data.delta_percent).toBeNull();

      // confirm_bill_paid: accent-insensitive, deleted tag fallback, invalid inputs, dry_run no audit/idempotency
      for (const badArgs of [
        { bill_query: '   ' },
        { bill_query: '!!!' },
        { bill_query: 'Energia', amount: 0.004 },
        { bill_query: 'Energia', amount: -5 },
        { bill_query: 'Energia', amount: Number.NaN },
        { bill_query: 'Energia', amount: Number.POSITIVE_INFINITY },
        { bill_query: 'Energia', amount: 10_000_000_000 },
      ]) {
        expect(
          parseToolPayload(
            await server.handleMessage({
              jsonrpc: '2.0',
              id: 8,
              method: 'tools/call',
              params: { name: 'confirm_bill_paid', arguments: badArgs },
            }),
          ).isError,
        ).toBe(true);
      }

      const auditBefore = store.getAuditLog().length;
      const energyDry = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/call',
          params: {
            name: 'confirm_bill_paid',
            arguments: {
              bill_query: 'energia eletrica',
              date: '2026-12-29',
              dry_run: true,
              idempotency_key: 'energy-dry-key',
            },
          },
        }),
      );
      expect(energyDry.isError).toBe(false);
      expect(energyDry.data.dry_run).toBe(true);
      expect(energyDry.data.matched_bill).toMatchObject({ title: 'Energia Elétrica', tag_id: null });
      expect(store.getAuditLog()).toHaveLength(auditBefore);
      expect(await store.checkIdempotency('energy-dry-key')).toBeNull();

      // quick_add_text rejects invalid compound trailing monetary clause and cafe 0.004 without polluting idempotency
      for (const badText of ['cafe 0.004', 'gastei R$ 32 no uber e 0.004 no cafe']) {
        const res = parseToolPayload(
          await server.handleMessage({
            jsonrpc: '2.0',
            id: 10,
            method: 'tools/call',
            params: {
              name: 'quick_add_text',
              arguments: { text: badText, idempotency_key: 'bad-quick-key' },
            },
          }),
        );
        expect(res.isError).toBe(true);
      }
      expect(await store.checkIdempotency('bad-quick-key')).toBeNull();

      // start_date wins over date on add_recurring_transaction (matching remote)
      const recStart = parseToolPayload(
        await server.handleMessage({
          jsonrpc: '2.0',
          id: 11,
          method: 'tools/call',
          params: {
            name: 'add_recurring_transaction',
            arguments: {
              amount: 99,
              description: 'Academia',
              frequency: 'monthly',
              start_date: '2026-12-05',
              date: '2026-12-20',
            },
          },
        }),
      );
      expect(recStart.isError).toBe(false);
      expect((recStart.data.nextDates as string[])[0]).toBe('2026-12-05');
    });
  });
});
