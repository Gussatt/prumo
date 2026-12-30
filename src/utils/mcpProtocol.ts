import type { CreditCard, Tag, Transaction } from '../db/db';
import type { KeywordEntry } from './autoTag';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import {
  parseMcpBankStatement,
  parseMcpQuickText,
  parseMcpReceiptText,
  queryMcpTransactions,
  type McpIngestionContext,
} from './mcpIngestion';
import {
  buildBatchTransactionPlan,
  buildInstallmentTransactionInputs,
  buildRecurringTransactionInput,
  buildSingleTransactionInput,
  buildSplitTransactionInputs,
  buildTransactionUpdatePatch,
  MAX_MCP_BATCH_SIZE,
  MAX_MCP_DESCRIPTION_LENGTH,
  MAX_MCP_INSTALLMENTS,
  MAX_MCP_RECURRING_COUNT,
  MAX_MCP_TRANSACTION_AMOUNT,
  MIN_MCP_INSTALLMENTS,
  MIN_MCP_RECURRING_COUNT,
  type McpBatchTransactionItem,
  type McpInstallmentTransactionInput,
  type McpRecurringTransactionInput,
  type McpSingleTransactionInput,
  type McpSplitTransactionInput,
  type McpTransactionContext,
  type McpTransactionDraft,
  type McpTransactionUpdateInput,
} from './mcpTransactions';
import { expandRecurringTransactions } from './recurrence';

export const MCP_PROTOCOL_VERSION = '2025-03-26';
export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-03-26',
  '2024-11-05',
] as const;

export const PRUMO_MCP_SERVER_INFO = {
  name: 'prumo-mcp',
  version: '1.0.0',
} as const;

export const JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
} as const;

export type McpScope = 'read' | 'write';

export type JsonRpcId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result?: unknown;
  error?: JsonRpcErrorObject;
}

export interface McpToolTextContent {
  type: 'text';
  text: string;
}

export interface McpToolCallResult {
  content: McpToolTextContent[];
  isError?: boolean;
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

export interface McpPromptMessage {
  role: 'user' | 'assistant';
  content: McpToolTextContent;
}

export interface McpContextSnapshot {
  tags: Tag[];
  tagKeywords: KeywordEntry[];
  creditCards: CreditCard[];
  existingTransactions: Transaction[];
  todayYmd?: string;
  nowIso?: string;
  language?: 'pt' | 'en';
  importedRefs?: ReadonlySet<string> | ReadonlyArray<string>;
}

export interface McpMutationMeta {
  toolName: string;
  idempotencyKey?: string;
  nowIso: string;
  externalRefs?: string[];
  note?: string;
}

export interface McpInsertResult {
  inserted: Transaction[];
  skippedIds?: string[];
}

export interface McpUpdateResult {
  updated: Transaction | null;
  notFound?: boolean;
}

export interface McpSoftDeleteResult {
  deletedIds: string[];
  notFoundIds: string[];
}

export interface PrumoMcpStorageAdapter {
  getContext(): Promise<McpContextSnapshot>;
  insertTransactions(
    drafts: ReadonlyArray<McpTransactionDraft>,
    meta: McpMutationMeta,
  ): Promise<McpInsertResult>;
  updateTransaction(
    id: string,
    patch: Partial<Transaction>,
    meta: McpMutationMeta,
  ): Promise<McpUpdateResult>;
  softDeleteTransactions(
    ids: ReadonlyArray<string>,
    meta: McpMutationMeta,
  ): Promise<McpSoftDeleteResult>;
  getLastUndoableIds(): Promise<string[]>;
  checkIdempotency(key: string): Promise<unknown | null>;
  saveIdempotency(key: string, result: unknown): Promise<void>;
}

export interface PrumoMcpServerOptions {
  storage: PrumoMcpStorageAdapter;
  allowedScopes?: ReadonlyArray<McpScope>;
  todayYmd?: string;
  nowIso?: string;
  language?: 'pt' | 'en';
  idGenerator?: () => string;
}

export interface PrumoMcpServer {
  handleMessage(message: unknown): Promise<JsonRpcResponse | null>;
  handleJsonLine(line: string): Promise<JsonRpcResponse | null>;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpResourceDefinition {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpPromptDefinition {
  name: string;
  description: string;
  arguments?: Array<{
    name: string;
    description: string;
    required?: boolean;
  }>;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TRANSACTION_TYPES = ['income', 'expense', 'daily', 'savings', 'credit'] as const;
const VALID_FREQUENCIES = ['daily', 'weekly', 'monthly', 'yearly'] as const;

const COMMON_TRANSACTION_PROPERTIES = {
  amount: {
    type: 'number',
    exclusiveMinimum: 0,
    maximum: MAX_MCP_TRANSACTION_AMOUNT,
    description: 'Positive monetary amount in BRL with at most 2 decimal places.',
  },
  type: {
    type: 'string',
    enum: [...VALID_TRANSACTION_TYPES],
    description: 'Transaction bucket: income, expense (fixed), daily, savings, or credit.',
  },
  description: {
    type: 'string',
    minLength: 1,
    maxLength: MAX_MCP_DESCRIPTION_LENGTH,
    description: 'Short description of the transaction.',
  },
  date: {
    type: 'string',
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
    description: 'Calendar date in YYYY-MM-DD format. Defaults to today.',
  },
  tagId: {
    type: ['string', 'null'],
    description: 'Optional exact tag ID.',
  },
  tagName: {
    type: ['string', 'null'],
    description: 'Optional tag name (accent/case-insensitive match).',
  },
  cardId: {
    type: ['string', 'null'],
    description: 'Optional credit card ID (used when type is credit).',
  },
  cardName: {
    type: ['string', 'null'],
    description: 'Optional credit card name (used when type is credit).',
  },
  autoTag: {
    type: 'boolean',
    default: true,
    description: 'Whether to auto-match a tag from keywords when no tagId/tagName is supplied.',
  },
  idempotencyKey: {
    type: 'string',
    minLength: 1,
    maxLength: 128,
    description: 'Optional idempotency key to prevent duplicate writes on retry.',
  },
} as const;

export const PRUMO_MCP_TOOLS: ReadonlyArray<McpToolDefinition> = [
  {
    name: 'add_transaction',
    description: 'Create and persist a single one-off transaction.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['amount', 'type', 'description'],
      properties: {
        ...COMMON_TRANSACTION_PROPERTIES,
      },
    },
  },
  {
    name: 'add_recurring_transaction',
    description: 'Create and persist a recurring transaction (daily, weekly, monthly, or yearly).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['amount', 'type', 'description', 'frequency'],
      properties: {
        ...COMMON_TRANSACTION_PROPERTIES,
        frequency: {
          type: 'string',
          enum: [...VALID_FREQUENCIES],
          description: 'Recurrence cadence.',
        },
        indefinite: {
          type: 'boolean',
          description: 'If true, recurs indefinitely. Defaults to true when count is omitted.',
        },
        count: {
          type: 'integer',
          minimum: MIN_MCP_RECURRING_COUNT,
          maximum: MAX_MCP_RECURRING_COUNT,
          description: 'Finite number of occurrences when indefinite is false.',
        },
      },
    },
  },
  {
    name: 'add_installment_purchase',
    description: 'Create and persist a monthly installment purchase series.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['amount', 'type', 'description', 'count'],
      properties: {
        ...COMMON_TRANSACTION_PROPERTIES,
        count: {
          type: 'integer',
          minimum: MIN_MCP_INSTALLMENTS,
          maximum: MAX_MCP_INSTALLMENTS,
          description: 'Number of monthly installments (2 to 48).',
        },
        mode: {
          type: 'string',
          enum: ['total', 'per_installment'],
          default: 'total',
          description: 'Whether amount represents the purchase total or each installment.',
        },
      },
    },
  },
  {
    name: 'add_split_transaction',
    description: 'Create and persist a bill-split transaction (optionally combined with installments).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['amount', 'type', 'description'],
      properties: {
        ...COMMON_TRANSACTION_PROPERTIES,
        mode: {
          type: 'string',
          enum: ['equal', 'custom_amount', 'custom_percent'],
          default: 'equal',
          description: 'Bill split strategy.',
        },
        peopleCount: {
          type: 'integer',
          minimum: 2,
          maximum: 20,
          description: 'Number of people in an equal split (2 to 20).',
        },
        userAmount: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_MCP_TRANSACTION_AMOUNT,
          description: 'User share amount when mode is custom_amount.',
        },
        userPercent: {
          type: ['number', 'string'],
          description: 'User share percentage when mode is custom_percent (e.g. 40 or "40%").',
        },
        userAbsorbsRemainder: {
          type: 'boolean',
          description: 'Whether the user absorbs odd cent remainders.',
        },
        counterparties: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, maxItems: 20 },
          ],
          description: 'Names of people splitting the bill.',
        },
        installments: {
          type: 'integer',
          minimum: MIN_MCP_INSTALLMENTS,
          maximum: MAX_MCP_INSTALLMENTS,
          description: 'Optional monthly installment count applied to the user share.',
        },
        installmentMode: {
          type: 'string',
          enum: ['total', 'per_installment'],
          default: 'total',
          description: 'Whether user share is split across installments or charged per installment.',
        },
      },
    },
  },
  {
    name: 'quick_add_text',
    description:
      'Parse a natural-language expense or income string (supports recurring, installments, bill splits, cards, dates) and optionally persist it.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          minLength: 1,
          description: 'Natural-language transaction text, e.g. "uber 24,90" or "notebook 3000 10x nubank".',
        },
        defaultType: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
          description: 'Fallback type when text has no card/type cue.',
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description: 'When true, preview parsed drafts without writing to storage.',
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'import_receipt_text',
    description:
      'Extract one or multiple transactions from pasted receipt text, bank notification, or JSON items payload.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          minLength: 1,
          description: 'Raw receipt text, SMS/push notification, or JSON items object.',
        },
        defaultType: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
          description: 'Fallback transaction type when receipt lines do not imply one.',
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description: 'When true, preview extracted drafts and duplicate warnings without saving.',
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'batch_add_transactions',
    description:
      'Validate and persist up to 50 mixed transactions (single, recurring, installment, split) with partial rejection and duplicate detection.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['items'],
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_MCP_BATCH_SIZE,
          description: 'Array of up to 50 transaction items.',
          items: {
            type: 'object',
            required: ['amount', 'type', 'description'],
            properties: {
              ...COMMON_TRANSACTION_PROPERTIES,
              kind: {
                type: 'string',
                enum: ['single', 'recurring', 'installment', 'split'],
                default: 'single',
              },
              frequency: {
                type: 'string',
                enum: [...VALID_FREQUENCIES],
              },
              indefinite: {
                type: 'boolean',
              },
              count: {
                type: 'integer',
                minimum: 2,
                maximum: MAX_MCP_RECURRING_COUNT,
              },
              mode: {
                type: 'string',
                enum: ['total', 'per_installment', 'equal', 'custom_amount', 'custom_percent'],
              },
              peopleCount: {
                type: 'integer',
                minimum: 2,
                maximum: 20,
              },
              userAmount: {
                type: 'number',
                exclusiveMinimum: 0,
              },
              userPercent: {
                type: ['number', 'string'],
              },
              userAbsorbsRemainder: {
                type: 'boolean',
              },
              counterparties: {
                oneOf: [
                  { type: 'string' },
                  { type: 'array', items: { type: 'string' }, maxItems: 20 },
                ],
              },
              installments: {
                type: 'integer',
                minimum: MIN_MCP_INSTALLMENTS,
                maximum: MAX_MCP_INSTALLMENTS,
              },
              installmentMode: {
                type: 'string',
                enum: ['total', 'per_installment'],
              },
            },
          },
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description: 'When true, validate and preview without saving.',
        },
        skipDuplicates: {
          type: 'boolean',
          default: false,
          description: 'When true, omit items flagged as duplicates of existing or earlier batch items.',
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'import_bank_statement',
    description:
      'Parse a CSV or OFX bank/credit-card statement (max 200 items), detect duplicates, and optionally persist.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['content'],
      properties: {
        content: {
          type: 'string',
          minLength: 1,
          description: 'Raw CSV or OFX statement text.',
        },
        cardId: {
          type: ['string', 'null'],
          description: 'Optional credit card ID override for statement entries.',
        },
        defaultType: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
          description: 'Default transaction type for outflow rows.',
        },
        fromDate: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Optional inclusive start date filter (YYYY-MM-DD).',
        },
        toDate: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Optional inclusive end date filter (YYYY-MM-DD).',
        },
        includeDuplicates: {
          type: 'boolean',
          default: false,
          description: 'Include duplicate rows in returned statement preview items.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          default: 200,
          description: 'Maximum number of statement items to process (1 to 200).',
        },
        dryRun: {
          type: 'boolean',
          default: false,
          description: 'When true, preview parsed items without persisting.',
        },
        skipDuplicates: {
          type: 'boolean',
          default: true,
          description: 'When true (default), skip importing duplicate statement items.',
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'list_tags_and_cards',
    description: 'List active tags, auto-tag keywords, and credit cards configured in Prumo.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        includeDeleted: {
          type: 'boolean',
          default: false,
          description: 'Include soft-deleted tags and credit cards.',
        },
      },
    },
  },
  {
    name: 'list_transactions',
    description:
      'Search and filter active transactions by natural search syntax, date range, type, tagId, or cardId.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Search query (supports text and filters such as tag:, card:, type:, >100).',
        },
        fromDate: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Inclusive start date (YYYY-MM-DD).',
        },
        toDate: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Inclusive end date (YYYY-MM-DD).',
        },
        type: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
        },
        tagId: {
          type: 'string',
        },
        cardId: {
          type: 'string',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 50,
          description: 'Maximum results to return (1 to 100).',
        },
      },
    },
  },
  {
    name: 'update_transaction',
    description:
      'Update fields on an existing non-deleted transaction (amount, type, date, description, tag, card, or recurrence).',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: {
          type: 'string',
          minLength: 1,
          description: 'ID of the existing transaction to update.',
        },
        amount: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_MCP_TRANSACTION_AMOUNT,
        },
        type: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
        },
        date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
        },
        description: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_MCP_DESCRIPTION_LENGTH,
        },
        tagId: {
          type: ['string', 'null'],
        },
        tagName: {
          type: ['string', 'null'],
        },
        cardId: {
          type: ['string', 'null'],
        },
        cardName: {
          type: ['string', 'null'],
        },
        isRecurring: {
          type: 'boolean',
        },
        recurringFrequency: {
          type: ['string', 'null'],
          enum: [...VALID_FREQUENCIES, null],
        },
        recurringIndefinite: {
          type: 'boolean',
        },
        recurringCount: {
          type: ['integer', 'null'],
          minimum: MIN_MCP_RECURRING_COUNT,
          maximum: MAX_MCP_RECURRING_COUNT,
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'undo_transactions',
    description: 'Soft-delete transactions by explicit IDs or undo the most recent MCP insert batch.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ids: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: { type: 'string', minLength: 1 },
          description: 'Explicit transaction IDs to soft-delete.',
        },
        lastBatch: {
          type: 'boolean',
          default: false,
          description: 'When true, soft-delete the transactions from the most recent non-undone MCP insert.',
        },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
];

export const PRUMO_MCP_RESOURCES: ReadonlyArray<McpResourceDefinition> = [
  {
    uri: 'prumo://tags',
    name: 'Prumo Tags',
    description: 'Active spending and income tags with metric calculation flags.',
    mimeType: 'application/json',
  },
  {
    uri: 'prumo://credit-cards',
    name: 'Prumo Credit Cards',
    description: 'Active credit cards with closing day and due day billing cycle settings.',
    mimeType: 'application/json',
  },
  {
    uri: 'prumo://summary/current-month',
    name: 'Current Month Summary',
    description: 'Current calendar month totals by type, net cashflow, and top spending tags.',
    mimeType: 'application/json',
  },
];

export const PRUMO_MCP_PROMPTS: ReadonlyArray<McpPromptDefinition> = [
  {
    name: 'log-expense-from-text',
    description:
      'Parse natural-language expenses, bills, splits, or receipts and record them cleanly in Prumo.',
    arguments: [
      {
        name: 'text',
        description: 'Natural-language expense description or receipt text.',
        required: true,
      },
    ],
  },
  {
    name: 'audit-and-import-statement',
    description:
      'Audit a CSV/OFX bank or card statement with dry-run duplicate checks before importing.',
    arguments: [
      {
        name: 'format',
        description: 'Statement format (csv or ofx).',
        required: false,
      },
      {
        name: 'cardName',
        description: 'Optional credit card name for credit card statements.',
        required: false,
      },
    ],
  },
];

const WRITE_TOOLS = new Set<string>([
  'add_transaction',
  'add_recurring_transaction',
  'add_installment_purchase',
  'add_split_transaction',
  'quick_add_text',
  'import_receipt_text',
  'batch_add_transactions',
  'import_bank_statement',
  'update_transaction',
  'undo_transactions',
]);

const READ_TOOLS = new Set<string>(['list_tags_and_cards', 'list_transactions']);

const DRY_RUN_TOOLS = new Set<string>([
  'quick_add_text',
  'import_receipt_text',
  'batch_add_transactions',
  'import_bank_statement',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasForbiddenKeys(obj: object): boolean {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
  }
  return false;
}

function hasForbiddenKeysDeep(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasForbiddenKeysDeep(item, seen)) return true;
    }
    return false;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasForbiddenKeysDeep((value as Record<string, unknown>)[key], seen)) {
      return true;
    }
  }
  return false;
}

function isValidJsonRpcId(id: unknown): id is JsonRpcId {
  if (id === null || typeof id === 'string') return true;
  if (typeof id === 'number') return Number.isFinite(id);
  return false;
}

export function createJsonRpcResult(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    result,
  };
}

export function createJsonRpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    error: data !== undefined ? { code, message, data } : { code, message },
  };
}

export function createJsonRpcParseError(): JsonRpcResponse {
  return createJsonRpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, 'Parse error');
}

export function draftToTransaction(draft: McpTransactionDraft, nowIso: string): Transaction {
  return {
    id: draft.id,
    amount: draft.amount,
    type: draft.type,
    date: draft.dateIso,
    tagId: draft.tagId ?? '',
    isRecurring: draft.isRecurring,
    ...(draft.recurringFrequency !== undefined
      ? { recurringFrequency: draft.recurringFrequency }
      : {}),
    ...(draft.recurringIndefinite !== undefined
      ? { recurringIndefinite: draft.recurringIndefinite }
      : {}),
    ...(draft.recurringCount !== undefined ? { recurringCount: draft.recurringCount } : {}),
    description: draft.description,
    cardId: draft.cardId ?? null,
    installmentGroupId: draft.installmentGroupId ?? null,
    installmentIndex: draft.installmentIndex ?? null,
    installmentTotal: draft.installmentTotal ?? null,
    updatedAt: nowIso,
    deletedAt: null,
  };
}

function toolJson(payload: unknown, isError = false): McpToolCallResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

function toolError(code: string, error: string, extra?: Record<string, unknown>): McpToolCallResult {
  return toolJson({ ok: false, code, error, ...(extra ?? {}) }, true);
}

function resolveTodayYmd(snapshot: McpContextSnapshot, options: PrumoMcpServerOptions): string {
  const candidate = snapshot.todayYmd ?? options.todayYmd;
  if (typeof candidate === 'string' && !Number.isNaN(parseDateKey(candidate).getTime())) {
    return candidate;
  }
  return toDateKey(new Date());
}

function resolveNowIso(snapshot: McpContextSnapshot, options: PrumoMcpServerOptions): string {
  const candidate = snapshot.nowIso ?? options.nowIso;
  if (typeof candidate === 'string' && !Number.isNaN(Date.parse(candidate))) {
    return candidate;
  }
  return new Date().toISOString();
}

function buildTxContext(
  snapshot: McpContextSnapshot,
  options: PrumoMcpServerOptions,
): McpTransactionContext {
  return {
    tags: snapshot.tags,
    tagKeywords: snapshot.tagKeywords,
    creditCards: snapshot.creditCards,
    existingTransactions: snapshot.existingTransactions,
    todayYmd: resolveTodayYmd(snapshot, options),
    nowIso: resolveNowIso(snapshot, options),
    language: snapshot.language ?? options.language ?? 'pt',
    idGenerator: options.idGenerator,
  };
}

function buildIngestionContext(
  snapshot: McpContextSnapshot,
  options: PrumoMcpServerOptions,
  defaultType?: Transaction['type'],
): McpIngestionContext {
  const importedRefs = snapshot.importedRefs
    ? snapshot.importedRefs instanceof Set
      ? snapshot.importedRefs
      : new Set(snapshot.importedRefs)
    : undefined;
  return {
    todayYmd: resolveTodayYmd(snapshot, options),
    defaultType: defaultType ?? 'daily',
    tags: snapshot.tags,
    tagKeywords: snapshot.tagKeywords,
    creditCards: snapshot.creditCards,
    existingTransactions: snapshot.existingTransactions,
    importedRefs,
  };
}

function validateIdempotencyKey(
  raw: unknown,
): { ok: true; key: string | undefined } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, key: undefined };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'idempotencyKey must be a non-empty string' };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: 'idempotencyKey cannot be empty' };
  }
  if (trimmed.length > 128) {
    return { ok: false, error: 'idempotencyKey cannot exceed 128 characters' };
  }
  if (FORBIDDEN_KEYS.has(trimmed)) {
    return { ok: false, error: 'Forbidden prototype key in idempotencyKey' };
  }
  return { ok: true, key: trimmed };
}

function serializeTagResourceEntry(tag: Tag) {
  return {
    id: tag.id,
    name: tag.name,
    color: tag.color,
    calc_saldos: Boolean(tag.calcSaldos),
    calc_performance: Boolean(tag.calcPerformance),
    calc_economizado: Boolean(tag.calcEconomizado),
    calc_custo_vida: Boolean(tag.calcCustoVida),
    calc_diario_medio: Boolean(tag.calcDiarioMedio),
  };
}

function serializeCardResourceEntry(card: CreditCard) {
  return {
    id: card.id,
    name: card.name,
    closing_day: card.closingDay ?? null,
    due_day: card.dueDay ?? null,
    color: card.color ?? null,
  };
}

function addSafeCents(acc: number, delta: number): number {
  if (!Number.isSafeInteger(delta)) return acc;
  const next = acc + delta;
  if (Number.isSafeInteger(next)) return next;
  return delta >= 0 ? Number.MAX_SAFE_INTEGER : Number.MIN_SAFE_INTEGER;
}

function computeCurrentMonthSummaryResource(
  snapshot: McpContextSnapshot,
  todayYmd: string,
) {
  const todayDate = parseDateKey(todayYmd);
  const safeToday = Number.isNaN(todayDate.getTime()) ? toLocalNoonDate(new Date()) : todayDate;
  const monthKey = toDateKey(safeToday).slice(0, 7);

  const activeTags = (snapshot.tags ?? []).filter((t) => t && t.deletedAt == null);
  const activeCards = (snapshot.creditCards ?? []).filter((c) => c && c.deletedAt == null);
  const activeTxs = (snapshot.existingTransactions ?? []).filter(
    (tx) => tx && tx.deletedAt == null,
  );

  const tagMap = new Map<string, Tag>();
  for (const tag of activeTags) {
    tagMap.set(tag.id, tag);
  }

  const rangeStart = parseDateKey(`${monthKey}-01`);
  const rangeEnd = new Date(
    rangeStart.getFullYear(),
    rangeStart.getMonth() + 1,
    0,
    12,
    0,
    0,
    0,
  );

  const cycled = applyCreditCardCycles(activeTxs, activeCards);
  const expanded = expandRecurringTransactions(cycled, rangeStart, rangeEnd);

  let incomeCents = 0;
  let expenseCents = 0;
  let dailyCents = 0;
  let creditCents = 0;
  let savingsCents = 0;
  let transactionCount = 0;

  const tagSpendingCents = new Map<string | null, number>();

  for (const tx of expanded) {
    const dk = getDateKey(tx.date);
    if (!dk || dk.slice(0, 7) !== monthKey) continue;

    const num = Number(tx.amount);
    if (!Number.isFinite(num) || num <= 0) continue;
    const cents = Math.round(num * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) continue;

    transactionCount += 1;

    if (tx.type === 'income') {
      incomeCents = addSafeCents(incomeCents, cents);
    } else if (tx.type === 'expense') {
      expenseCents = addSafeCents(expenseCents, cents);
    } else if (tx.type === 'daily') {
      dailyCents = addSafeCents(dailyCents, cents);
    } else if (tx.type === 'credit') {
      creditCents = addSafeCents(creditCents, cents);
    } else if (tx.type === 'savings') {
      savingsCents = addSafeCents(savingsCents, cents);
    }

    if (tx.type === 'expense' || tx.type === 'daily' || tx.type === 'credit') {
      const resolvedTagId = tx.tagId && tagMap.has(tx.tagId) ? tx.tagId : null;
      tagSpendingCents.set(
        resolvedTagId,
        addSafeCents(tagSpendingCents.get(resolvedTagId) ?? 0, cents),
      );
    }
  }

  const totalSpendingCents = addSafeCents(
    addSafeCents(expenseCents, dailyCents),
    creditCents,
  );
  const netCashflowCents = incomeCents - totalSpendingCents - savingsCents;

  const topSpendingTags = Array.from(tagSpendingCents.entries())
    .filter(([, cents]) => cents > 0)
    .map(([tagId, cents]) => {
      const tag = tagId !== null ? tagMap.get(tagId) ?? null : null;
      return {
        tag_id: tagId,
        tag_name: tag?.name ?? 'Sem tag',
        color: tag?.color ?? null,
        amount: cents / 100,
        share_percent:
          totalSpendingCents > 0 ? Math.round((cents / totalSpendingCents) * 100) : 0,
      };
    })
    .sort((a, b) => {
      if (b.amount !== a.amount) return b.amount - a.amount;
      return a.tag_name.localeCompare(b.tag_name);
    })
    .slice(0, 5);

  return {
    month: monthKey,
    totals_by_type: {
      income: incomeCents / 100,
      expense: expenseCents / 100,
      daily: dailyCents / 100,
      credit: creditCents / 100,
      savings: savingsCents / 100,
    },
    transaction_count: transactionCount,
    truncated: false,
    net_cashflow: netCashflowCents / 100,
    top_spending_tags: topSpendingTags,
  };
}

function resolveBatchItemDraftCount(item: McpBatchTransactionItem): number {
  const kind = item.kind ?? 'single';
  if (kind === 'installment') {
    return typeof item.count === 'number' && Number.isInteger(item.count) && item.count > 0
      ? item.count
      : 0;
  }
  if (kind === 'split') {
    return typeof item.installments === 'number' &&
      Number.isInteger(item.installments) &&
      item.installments > 0
      ? item.installments
      : 1;
  }
  return 1;
}

function filterOutDuplicateDrafts(
  items: ReadonlyArray<McpBatchTransactionItem>,
  drafts: ReadonlyArray<McpTransactionDraft>,
  rejectedIndices: ReadonlySet<number>,
  duplicateIndices: ReadonlySet<number>,
): McpTransactionDraft[] {
  const kept: McpTransactionDraft[] = [];
  let cursor = 0;

  for (let i = 0; i < items.length; i += 1) {
    if (rejectedIndices.has(i)) continue;
    const count = resolveBatchItemDraftCount(items[i]);
    const slice = drafts.slice(cursor, cursor + count);
    cursor += count;
    if (!duplicateIndices.has(i)) {
      kept.push(...slice);
    }
  }

  return kept;
}

export function createPrumoMcpServer(options: PrumoMcpServerOptions): PrumoMcpServer {
  if (!options || typeof options.storage !== 'object' || options.storage === null) {
    throw new Error('createPrumoMcpServer requires a storage adapter');
  }

  const allowedScopes = new Set<McpScope>(
    options.allowedScopes !== undefined ? options.allowedScopes : ['read', 'write'],
  );

  const checkScopeForTool = (toolName: string): McpToolCallResult | null => {
    if (WRITE_TOOLS.has(toolName) && !allowedScopes.has('write')) {
      return toolError(
        'forbidden_scope',
        `Tool "${toolName}" requires "write" scope`,
      );
    }
    if (READ_TOOLS.has(toolName) && !allowedScopes.has('read')) {
      return toolError(
        'forbidden_scope',
        `Tool "${toolName}" requires "read" scope`,
      );
    }
    return null;
  };

  async function executeToolCall(
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    if (hasForbiddenKeysDeep(args)) {
      return toolError('invalid_params', 'Forbidden prototype key in tool arguments');
    }

    const scopeViolation = checkScopeForTool(toolName);
    if (scopeViolation) {
      return scopeViolation;
    }

    const idempRes = validateIdempotencyKey(args.idempotencyKey);
    if (!idempRes.ok) {
      return toolError('invalid_params', idempRes.error);
    }
    const idempotencyKey = idempRes.key;
    const isDryRun = DRY_RUN_TOOLS.has(toolName) && args.dryRun === true;

    if (idempotencyKey && !isDryRun && WRITE_TOOLS.has(toolName)) {
      const cached = await options.storage.checkIdempotency(idempotencyKey);
      if (cached !== null && cached !== undefined) {
        if (isPlainObject(cached)) {
          return toolJson({ ...cached, idempotentReplay: true });
        }
        return toolJson(cached);
      }
    }

    const snapshot = await options.storage.getContext();
    const txCtx = buildTxContext(snapshot, options);
    const nowIso = txCtx.nowIso ?? resolveNowIso(snapshot, options);

    const persistAndRespond = async (
      payload: Record<string, unknown>,
      isError = false,
    ): Promise<McpToolCallResult> => {
      if (!isError && !isDryRun && idempotencyKey && WRITE_TOOLS.has(toolName)) {
        await options.storage.saveIdempotency(idempotencyKey, payload);
      }
      return toolJson(payload, isError);
    };

    switch (toolName) {
      case 'add_transaction': {
        const res = buildSingleTransactionInput(
          args as unknown as McpSingleTransactionInput,
          txCtx,
        );
        if (!res.ok) return toolError(res.code, res.error);
        const insertedRes = await options.storage.insertTransactions([res.value], {
          toolName,
          idempotencyKey,
          nowIso,
        });
        if (insertedRes.inserted.length === 0) {
          return toolError('insert_conflict', 'Transaction ID already exists', {
            skippedIds: insertedRes.skippedIds ?? [res.value.id],
          });
        }
        return persistAndRespond({
          ok: true,
          transaction: insertedRes.inserted[0],
          draft: res.value,
          warnings: res.warnings,
        });
      }

      case 'add_recurring_transaction': {
        const res = buildRecurringTransactionInput(
          args as unknown as McpRecurringTransactionInput,
          txCtx,
        );
        if (!res.ok) return toolError(res.code, res.error);
        const insertedRes = await options.storage.insertTransactions([res.value.draft], {
          toolName,
          idempotencyKey,
          nowIso,
        });
        if (insertedRes.inserted.length === 0) {
          return toolError('insert_conflict', 'Transaction ID already exists', {
            skippedIds: insertedRes.skippedIds ?? [res.value.draft.id],
          });
        }
        return persistAndRespond({
          ok: true,
          transaction: insertedRes.inserted[0],
          draft: res.value.draft,
          nextDates: res.value.nextDates,
          warnings: res.warnings,
        });
      }

      case 'add_installment_purchase': {
        const res = buildInstallmentTransactionInputs(
          args as unknown as McpInstallmentTransactionInput,
          txCtx,
        );
        if (!res.ok) return toolError(res.code, res.error);
        const insertedRes = await options.storage.insertTransactions(res.value.drafts, {
          toolName,
          idempotencyKey,
          nowIso,
        });
        if (insertedRes.inserted.length === 0 && res.value.drafts.length > 0) {
          return toolError('insert_conflict', 'All installment transaction IDs already exist', {
            skippedIds: insertedRes.skippedIds ?? res.value.drafts.map((d) => d.id),
          });
        }
        return persistAndRespond({
          ok: true,
          groupId: res.value.groupId,
          mode: res.value.mode,
          count: res.value.count,
          totalAmount: res.value.totalAmount,
          perInstallment: res.value.perInstallment,
          remainderCents: res.value.remainderCents,
          dueDates: res.value.dueDates,
          transactions: insertedRes.inserted,
          ...(insertedRes.skippedIds && insertedRes.skippedIds.length > 0
            ? { skippedIds: insertedRes.skippedIds }
            : {}),
          drafts: res.value.drafts,
          warnings: res.warnings,
        });
      }

      case 'add_split_transaction': {
        const res = buildSplitTransactionInputs(
          args as unknown as McpSplitTransactionInput,
          txCtx,
        );
        if (!res.ok) return toolError(res.code, res.error);
        const insertedRes = await options.storage.insertTransactions(res.value.drafts, {
          toolName,
          idempotencyKey,
          nowIso,
        });
        if (insertedRes.inserted.length === 0 && res.value.drafts.length > 0) {
          return toolError('insert_conflict', 'All split transaction IDs already exist', {
            skippedIds: insertedRes.skippedIds ?? res.value.drafts.map((d) => d.id),
          });
        }
        return persistAndRespond({
          ok: true,
          split: res.value.split,
          splitNote: res.value.splitNote,
          groupId: res.value.groupId,
          transactions: insertedRes.inserted,
          ...(insertedRes.skippedIds && insertedRes.skippedIds.length > 0
            ? { skippedIds: insertedRes.skippedIds }
            : {}),
          drafts: res.value.drafts,
          warnings: res.warnings,
        });
      }

      case 'quick_add_text': {
        if (typeof args.text !== 'string' || !args.text.trim()) {
          return toolError('invalid_params', 'text must be a non-empty string');
        }
        if (
          args.defaultType !== undefined &&
          (typeof args.defaultType !== 'string' ||
            !VALID_TRANSACTION_TYPES.includes(args.defaultType as Transaction['type']))
        ) {
          return toolError(
            'invalid_type',
            'defaultType must be one of: income, expense, daily, savings, credit',
          );
        }
        if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') {
          return toolError('invalid_params', 'dryRun must be a boolean');
        }

        const ingCtx = buildIngestionContext(
          snapshot,
          options,
          args.defaultType as Transaction['type'] | undefined,
        );
        const parsed = parseMcpQuickText(args.text, ingCtx);
        if (!parsed) {
          return toolError('parse_failed', 'Could not parse a valid transaction from text');
        }

        let mode: 'single' | 'recurring' | 'installment' | 'split' | 'split_installment';
        let drafts: McpTransactionDraft[];
        let warnings: string[];
        let extra: Record<string, unknown> = {};

        if (parsed.recurring) {
          const built = buildRecurringTransactionInput(
            {
              amount: parsed.amount,
              type: parsed.type,
              date: parsed.dateYmd,
              description: parsed.description,
              tagId: parsed.tagId,
              cardId: parsed.cardId,
              autoTag: false,
              frequency: parsed.recurring.frequency,
              indefinite: parsed.recurring.indefinite,
              count: parsed.recurring.count ?? undefined,
            },
            txCtx,
          );
          if (!built.ok) return toolError(built.code, built.error);
          mode = 'recurring';
          drafts = [built.value.draft];
          warnings = built.warnings;
          extra = { nextDates: built.value.nextDates };
        } else if (parsed.split) {
          const hasSplitInstallments = Boolean(
            parsed.installments && parsed.installments >= MIN_MCP_INSTALLMENTS,
          );
          const built = buildSplitTransactionInputs(
            {
              amount: parsed.amount,
              type: parsed.type,
              date: parsed.dateYmd,
              description: parsed.description,
              tagId: parsed.tagId,
              cardId: parsed.cardId,
              autoTag: false,
              mode: parsed.split.mode,
              peopleCount: parsed.split.peopleCount,
              installments: hasSplitInstallments ? (parsed.installments ?? undefined) : undefined,
            },
            txCtx,
          );
          if (!built.ok) return toolError(built.code, built.error);
          mode = hasSplitInstallments ? 'split_installment' : 'split';
          drafts = built.value.drafts;
          warnings = built.warnings;
          extra = {
            split: built.value.split,
            splitNote: built.value.splitNote,
            groupId: built.value.groupId,
          };
        } else if (parsed.installments && parsed.installments >= MIN_MCP_INSTALLMENTS) {
          const built = buildInstallmentTransactionInputs(
            {
              amount: parsed.amount,
              type: parsed.type,
              date: parsed.dateYmd,
              description: parsed.description,
              tagId: parsed.tagId,
              cardId: parsed.cardId,
              autoTag: false,
              count: parsed.installments,
              mode: 'total',
            },
            txCtx,
          );
          if (!built.ok) return toolError(built.code, built.error);
          mode = 'installment';
          drafts = built.value.drafts;
          warnings = built.warnings;
          extra = {
            groupId: built.value.groupId,
            dueDates: built.value.dueDates,
          };
        } else {
          const built = buildSingleTransactionInput(
            {
              amount: parsed.amount,
              type: parsed.type,
              date: parsed.dateYmd,
              description: parsed.description,
              tagId: parsed.tagId,
              cardId: parsed.cardId,
              autoTag: false,
            },
            txCtx,
          );
          if (!built.ok) return toolError(built.code, built.error);
          mode = 'single';
          drafts = [built.value];
          warnings = built.warnings;
        }

        if (isDryRun) {
          return persistAndRespond({
            ok: true,
            dryRun: true,
            mode,
            parsed,
            drafts,
            warnings,
            ...extra,
          });
        }

        const insertedRes = await options.storage.insertTransactions(drafts, {
          toolName,
          idempotencyKey,
          nowIso,
        });

        return persistAndRespond({
          ok: true,
          dryRun: false,
          mode,
          parsed,
          transactions: insertedRes.inserted,
          drafts,
          warnings,
          ...extra,
        });
      }

      case 'import_receipt_text': {
        if (typeof args.text !== 'string' || !args.text.trim()) {
          return toolError('invalid_params', 'text must be a non-empty string');
        }
        if (
          args.defaultType !== undefined &&
          (typeof args.defaultType !== 'string' ||
            !VALID_TRANSACTION_TYPES.includes(args.defaultType as Transaction['type']))
        ) {
          return toolError(
            'invalid_type',
            'defaultType must be one of: income, expense, daily, savings, credit',
          );
        }
        if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') {
          return toolError('invalid_params', 'dryRun must be a boolean');
        }

        const ingCtx = buildIngestionContext(
          snapshot,
          options,
          args.defaultType as Transaction['type'] | undefined,
        );
        const receipt = parseMcpReceiptText(args.text, ingCtx);
        if (receipt.items.length === 0) {
          return toolError('parse_failed', 'No valid transactions found in receipt text', {
            source: receipt.source,
            skippedLines: receipt.skippedLines,
          });
        }

        const batchItems: McpBatchTransactionItem[] = receipt.items.map((item) =>
          item.installments && item.installments >= MIN_MCP_INSTALLMENTS
            ? {
                kind: 'installment',
                amount: item.amount,
                type: item.type,
                date: item.dateYmd,
                description: item.description,
                tagId: item.tagId,
                cardId: item.cardId,
                autoTag: false,
                count: item.installments,
                mode: 'total',
              }
            : {
                kind: 'single',
                amount: item.amount,
                type: item.type,
                date: item.dateYmd,
                description: item.description,
                tagId: item.tagId,
                cardId: item.cardId,
                autoTag: false,
              },
        );

        const plan = buildBatchTransactionPlan(batchItems, txCtx);
        if (!plan.ok) {
          return toolError(plan.code, plan.error);
        }
        if (plan.value.drafts.length === 0) {
          return toolError('invalid_params', 'All extracted receipt items failed validation', {
            rejected: plan.value.rejected,
          });
        }

        if (isDryRun) {
          return persistAndRespond({
            ok: true,
            dryRun: true,
            source: receipt.source,
            truncated: receipt.truncated,
            skippedLines: receipt.skippedLines,
            drafts: plan.value.drafts,
            rejected: plan.value.rejected,
            duplicateWarnings: plan.value.duplicateWarnings,
            warnings: plan.warnings,
          });
        }

        const insertedRes = await options.storage.insertTransactions(plan.value.drafts, {
          toolName,
          idempotencyKey,
          nowIso,
        });

        return persistAndRespond({
          ok: true,
          dryRun: false,
          source: receipt.source,
          truncated: receipt.truncated,
          skippedLines: receipt.skippedLines,
          transactions: insertedRes.inserted,
          drafts: plan.value.drafts,
          rejected: plan.value.rejected,
          duplicateWarnings: plan.value.duplicateWarnings,
          warnings: plan.warnings,
        });
      }

      case 'batch_add_transactions': {
        if (!Array.isArray(args.items)) {
          return toolError('invalid_params', 'items must be an array');
        }
        if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') {
          return toolError('invalid_params', 'dryRun must be a boolean');
        }
        if (args.skipDuplicates !== undefined && typeof args.skipDuplicates !== 'boolean') {
          return toolError('invalid_params', 'skipDuplicates must be a boolean');
        }

        const items = args.items as McpBatchTransactionItem[];
        const plan = buildBatchTransactionPlan(items, txCtx);
        if (!plan.ok) {
          return toolError(plan.code, plan.error);
        }

        if (plan.value.drafts.length === 0 && plan.value.rejected.length > 0) {
          return toolError('invalid_params', 'All batch items failed validation', {
            rejected: plan.value.rejected,
          });
        }

        const skipDuplicates = args.skipDuplicates === true;
        const rejectedIndices = new Set(plan.value.rejected.map((r) => r.index));
        const duplicateIndices = new Set(plan.value.duplicateWarnings.map((w) => w.index));
        const finalDrafts =
          skipDuplicates && duplicateIndices.size > 0
            ? filterOutDuplicateDrafts(
                items,
                plan.value.drafts,
                rejectedIndices,
                duplicateIndices,
              )
            : plan.value.drafts;

        if (isDryRun) {
          return persistAndRespond({
            ok: true,
            dryRun: true,
            drafts: finalDrafts,
            rejected: plan.value.rejected,
            duplicateWarnings: plan.value.duplicateWarnings,
            skippedDuplicateCount: skipDuplicates ? duplicateIndices.size : 0,
            warnings: plan.warnings,
          });
        }

        const insertedRes =
          finalDrafts.length > 0
            ? await options.storage.insertTransactions(finalDrafts, {
                toolName,
                idempotencyKey,
                nowIso,
              })
            : { inserted: [] };

        return persistAndRespond({
          ok: true,
          dryRun: false,
          transactions: insertedRes.inserted,
          drafts: finalDrafts,
          rejected: plan.value.rejected,
          duplicateWarnings: plan.value.duplicateWarnings,
          skippedDuplicateCount: skipDuplicates ? duplicateIndices.size : 0,
          warnings: plan.warnings,
        });
      }

      case 'import_bank_statement': {
        if (typeof args.content !== 'string' || !args.content.trim()) {
          return toolError('invalid_params', 'content must be a non-empty string');
        }
        if (args.cardId !== undefined && args.cardId !== null && typeof args.cardId !== 'string') {
          return toolError('invalid_params', 'cardId must be a string or null');
        }
        if (args.fromDate !== undefined && typeof args.fromDate !== 'string') {
          return toolError('invalid_params', 'fromDate must be a YYYY-MM-DD string');
        }
        if (args.toDate !== undefined && typeof args.toDate !== 'string') {
          return toolError('invalid_params', 'toDate must be a YYYY-MM-DD string');
        }
        if (
          args.limit !== undefined &&
          (typeof args.limit !== 'number' ||
            !Number.isInteger(args.limit) ||
            args.limit < 1 ||
            args.limit > 200)
        ) {
          return toolError('invalid_params', 'limit must be an integer between 1 and 200');
        }
        if (args.dryRun !== undefined && typeof args.dryRun !== 'boolean') {
          return toolError('invalid_params', 'dryRun must be a boolean');
        }
        if (args.skipDuplicates !== undefined && typeof args.skipDuplicates !== 'boolean') {
          return toolError('invalid_params', 'skipDuplicates must be a boolean');
        }
        if (args.includeDuplicates !== undefined && typeof args.includeDuplicates !== 'boolean') {
          return toolError('invalid_params', 'includeDuplicates must be a boolean');
        }
        if (
          args.defaultType !== undefined &&
          (typeof args.defaultType !== 'string' ||
            !VALID_TRANSACTION_TYPES.includes(args.defaultType as Transaction['type']))
        ) {
          return toolError(
            'invalid_type',
            'defaultType must be one of: income, expense, daily, savings, credit',
          );
        }

        const skipDuplicates = args.skipDuplicates !== false;
        const includeDuplicatesInOutput = args.includeDuplicates === true;
        const ingCtx = buildIngestionContext(snapshot, options);
        const stmtRes = parseMcpBankStatement(args.content, ingCtx, {
          ...(args.cardId !== undefined ? { cardId: args.cardId as string | null } : {}),
          defaultType: args.defaultType as Transaction['type'] | undefined,
          fromDate: args.fromDate as string | undefined,
          toDate: args.toDate as string | undefined,
          includeDuplicates: includeDuplicatesInOutput || !skipDuplicates,
          limit: args.limit as number | undefined,
        });

        if (!stmtRes.ok) {
          return toolError(stmtRes.code, stmtRes.error);
        }

        const itemsToImport = skipDuplicates
          ? stmtRes.items.filter((item) => !item.isDuplicate)
          : stmtRes.items;
        const previewItems =
          includeDuplicatesInOutput || !skipDuplicates ? stmtRes.items : itemsToImport;

        const drafts: McpTransactionDraft[] = [];
        const externalRefs: string[] = [];
        const warnings: string[] = [];

        for (const item of itemsToImport) {
          const built = buildSingleTransactionInput(
            {
              amount: item.amount,
              type: item.type,
              date: item.dateYmd,
              description: item.description,
              tagId: item.tagId,
              cardId: item.cardId,
              autoTag: false,
            },
            txCtx,
          );
          if (!built.ok) {
            warnings.push(`Skipped statement row "${item.description}": ${built.error}`);
            continue;
          }
          drafts.push(built.value);
          if (item.externalRef) {
            externalRefs.push(item.externalRef);
          }
        }

        if (isDryRun) {
          return persistAndRespond({
            ok: true,
            dryRun: true,
            format: stmtRes.format,
            statementKind: stmtRes.statementKind,
            bankHint: stmtRes.bankHint,
            totalParsed: stmtRes.totalParsed,
            duplicateCount: stmtRes.duplicateCount,
            skippedByDate: stmtRes.skippedByDate,
            truncated: stmtRes.truncated,
            items: previewItems,
            drafts,
            warnings,
          });
        }

        const insertedRes =
          drafts.length > 0
            ? await options.storage.insertTransactions(drafts, {
                toolName,
                idempotencyKey,
                nowIso,
                externalRefs,
              })
            : { inserted: [] };

        return persistAndRespond({
          ok: true,
          dryRun: false,
          format: stmtRes.format,
          statementKind: stmtRes.statementKind,
          bankHint: stmtRes.bankHint,
          totalParsed: stmtRes.totalParsed,
          duplicateCount: stmtRes.duplicateCount,
          skippedByDate: stmtRes.skippedByDate,
          truncated: stmtRes.truncated,
          importedCount: insertedRes.inserted.length,
          transactions: insertedRes.inserted,
          drafts,
          warnings,
        });
      }

      case 'list_tags_and_cards': {
        if (args.includeDeleted !== undefined && typeof args.includeDeleted !== 'boolean') {
          return toolError('invalid_params', 'includeDeleted must be a boolean');
        }
        const includeDeleted = args.includeDeleted === true;
        const tags = (snapshot.tags ?? [])
          .filter((t) => t && (includeDeleted || t.deletedAt == null))
          .map((t) => ({
            ...serializeTagResourceEntry(t),
            ...(includeDeleted ? { deletedAt: t.deletedAt ?? null } : {}),
          }));
        const activeTagIds = new Set(tags.map((t) => t.id));
        const tagKeywords = (snapshot.tagKeywords ?? []).filter(
          (kw) => kw && activeTagIds.has(kw.tagId),
        );
        const creditCards = (snapshot.creditCards ?? [])
          .filter((c) => c && (includeDeleted || c.deletedAt == null))
          .map((c) => ({
            ...serializeCardResourceEntry(c),
            ...(includeDeleted ? { deletedAt: c.deletedAt ?? null } : {}),
          }));

        return toolJson({
          ok: true,
          tags,
          tagKeywords,
          creditCards,
        });
      }

      case 'list_transactions': {
        if (args.query !== undefined && typeof args.query !== 'string') {
          return toolError('invalid_params', 'query must be a string');
        }
        if (
          args.type !== undefined &&
          (typeof args.type !== 'string' ||
            !VALID_TRANSACTION_TYPES.includes(args.type as Transaction['type']))
        ) {
          return toolError(
            'invalid_type',
            'type must be one of: income, expense, daily, savings, credit',
          );
        }
        if (args.tagId !== undefined && typeof args.tagId !== 'string') {
          return toolError('invalid_params', 'tagId must be a string');
        }
        if (args.cardId !== undefined && typeof args.cardId !== 'string') {
          return toolError('invalid_params', 'cardId must be a string');
        }
        if (
          args.limit !== undefined &&
          (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100)
        ) {
          return toolError('invalid_params', 'limit must be an integer between 1 and 100');
        }

        const ingCtx = buildIngestionContext(snapshot, options);
        const result = queryMcpTransactions(
          {
            query: args.query as string | undefined,
            fromDate: args.fromDate as string | undefined,
            toDate: args.toDate as string | undefined,
            type: args.type as Transaction['type'] | undefined,
            tagId: args.tagId as string | undefined,
            cardId: args.cardId as string | undefined,
            limit: args.limit as number | undefined,
          },
          ingCtx,
        );

        if (!result.ok) {
          return toolError('invalid_params', result.error);
        }

        return toolJson({
          ok: true,
          hits: result.hits,
          totalMatched: result.totalMatched,
          truncated: result.truncated,
        });
      }

      case 'update_transaction': {
        if (typeof args.id !== 'string' || !args.id.trim()) {
          return toolError('invalid_params', 'id must be a non-empty string');
        }
        const targetId = args.id.trim();
        if (FORBIDDEN_KEYS.has(targetId)) {
          return toolError('invalid_params', 'Forbidden prototype key in "id"');
        }
        const existing = (snapshot.existingTransactions ?? []).find(
          (tx) => tx && tx.id === targetId,
        );
        if (!existing) {
          return toolError('not_found', `Transaction "${targetId}" was not found`);
        }

        const { id: _id, idempotencyKey: _ik, ...patchInput } = args;
        const patchRes = buildTransactionUpdatePatch(
          existing,
          patchInput as McpTransactionUpdateInput,
          txCtx,
        );
        if (!patchRes.ok) {
          return toolError(patchRes.code, patchRes.error);
        }

        const clearedFields: string[] = [];
        if (
          Object.hasOwn(patchRes.value.updatedFields, 'recurringFrequency') &&
          patchRes.value.updatedFields.recurringFrequency === undefined
        ) {
          clearedFields.push('recurringFrequency');
        }
        if (
          Object.hasOwn(patchRes.value.updatedFields, 'recurringCount') &&
          patchRes.value.updatedFields.recurringCount === undefined
        ) {
          clearedFields.push('recurringCount');
        }

        const updateRes = await options.storage.updateTransaction(
          patchRes.value.id,
          patchRes.value.updatedFields,
          {
            toolName,
            idempotencyKey,
            nowIso,
          },
        );
        if (updateRes.notFound || !updateRes.updated) {
          return toolError('not_found', `Transaction "${targetId}" was not found`);
        }

        return persistAndRespond({
          ok: true,
          id: patchRes.value.id,
          dateKey: patchRes.value.dateKey,
          updatedFields: patchRes.value.updatedFields,
          clearedFields,
          transaction: updateRes.updated,
          warnings: patchRes.warnings,
        });
      }

      case 'undo_transactions': {
        if (args.lastBatch !== undefined && typeof args.lastBatch !== 'boolean') {
          return toolError('invalid_params', 'lastBatch must be a boolean');
        }

        let targetIds: string[];
        if (args.lastBatch === true) {
          targetIds = await options.storage.getLastUndoableIds();
          if (targetIds.length === 0) {
            return toolError('nothing_to_undo', 'No recent MCP batch available to undo');
          }
        } else {
          if (!Array.isArray(args.ids) || args.ids.length === 0) {
            return toolError(
              'invalid_params',
              'Provide either a non-empty ids array or lastBatch: true',
            );
          }
          if (args.ids.length > 200) {
            return toolError('limit_exceeded', 'Cannot undo more than 200 IDs at once');
          }
          const deduped = new Set<string>();
          for (const rawId of args.ids) {
            if (typeof rawId !== 'string' || !rawId.trim()) {
              return toolError('invalid_params', 'All ids entries must be non-empty strings');
            }
            const clean = rawId.trim();
            if (FORBIDDEN_KEYS.has(clean)) {
              return toolError('invalid_params', 'Forbidden prototype key in "ids"');
            }
            deduped.add(clean);
          }
          targetIds = Array.from(deduped);
        }

        const delRes = await options.storage.softDeleteTransactions(targetIds, {
          toolName,
          idempotencyKey,
          nowIso,
        });
        if (delRes.deletedIds.length === 0) {
          return toolError('not_found', 'No active transactions matched the requested IDs', {
            notFoundIds: delRes.notFoundIds,
          });
        }

        return persistAndRespond({
          ok: true,
          deletedIds: delRes.deletedIds,
          notFoundIds: delRes.notFoundIds,
        });
      }

      default:
        return toolError('unknown_tool', `Unknown tool "${toolName}"`);
    }
  }

  async function readResource(uri: string): Promise<McpResourceContent> {
    const snapshot = await options.storage.getContext();
    const todayYmd = resolveTodayYmd(snapshot, options);

    switch (uri) {
      case 'prumo://tags': {
        const activeTags = (snapshot.tags ?? [])
          .filter((t) => t && t.deletedAt == null)
          .map(serializeTagResourceEntry);
        return {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              tags: activeTags,
              count: activeTags.length,
            },
            null,
            2,
          ),
        };
      }

      case 'prumo://credit-cards': {
        const activeCards = (snapshot.creditCards ?? [])
          .filter((c) => c && c.deletedAt == null)
          .map(serializeCardResourceEntry);
        return {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(
            {
              credit_cards: activeCards,
              count: activeCards.length,
            },
            null,
            2,
          ),
        };
      }

      case 'prumo://summary/current-month': {
        const summary = computeCurrentMonthSummaryResource(snapshot, todayYmd);
        return {
          uri,
          mimeType: 'application/json',
          text: JSON.stringify(summary, null, 2),
        };
      }

      default:
        throw new Error(`UNKNOWN_RESOURCE:${uri}`);
    }
  }

  function getPrompt(
    name: string,
    args: Record<string, unknown>,
  ): { description: string; messages: McpPromptMessage[] } {
    switch (name) {
      case 'log-expense-from-text': {
        const rawText = typeof args.text === 'string' ? args.text.trim() : '';
        return {
          description: PRUMO_MCP_PROMPTS[0].description,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: [
                  'Help me log transaction(s) in Prumo from the text below.',
                  '1. Inspect prumo://tags and prumo://credit-cards (or call list_tags_and_cards) to verify available categories and cards.',
                  '2. For natural-language quick entries, run quick_add_text with dryRun: true first when type, card, or split ambiguity is possible.',
                  '3. For multi-line receipts or bank notifications, use import_receipt_text with dryRun: true to inspect extracted items and duplicates before saving.',
                  '4. Use add_split_transaction or add_installment_purchase directly if explicit custom split or installment breakdown is needed.',
                  rawText ? `\nInput text:\n${rawText}` : '',
                ]
                  .filter(Boolean)
                  .join('\n'),
              },
            },
          ],
        };
      }

      case 'audit-and-import-statement': {
        const format = typeof args.format === 'string' ? args.format.trim() : 'csv or ofx';
        const cardName = typeof args.cardName === 'string' ? args.cardName.trim() : '';
        return {
          description: PRUMO_MCP_PROMPTS[1].description,
          messages: [
            {
              role: 'user',
              content: {
                type: 'text',
                text: [
                  `Help me audit and safely import a ${format} bank/card statement into Prumo.`,
                  '1. Call list_tags_and_cards and read prumo://summary/current-month to understand current tags, cards, and monthly totals.',
                  cardName
                    ? `2. Match the card "${cardName}" to its cardId from list_tags_and_cards.`
                    : '2. If this is a credit card statement, identify the matching cardId from list_tags_and_cards.',
                  '3. Run import_bank_statement with dryRun: true and includeDuplicates: true first to inspect parsed rows, date bounds, and duplicateCount.',
                  '4. Once confirmed, run import_bank_statement with dryRun: false and skipDuplicates: true (and an idempotencyKey).',
                  '5. If anything looks wrong after importing, roll back immediately with undo_transactions (lastBatch: true).',
                ].join('\n'),
              },
            },
          ],
        };
      }

      default:
        throw new Error(`UNKNOWN_PROMPT:${name}`);
    }
  }

  async function handleMessage(message: unknown): Promise<JsonRpcResponse | null> {
    if (!isPlainObject(message) || hasForbiddenKeys(message)) {
      return createJsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request');
    }

    const hasId = Object.hasOwn(message, 'id') && message.id !== undefined;
    const rawId = hasId ? message.id : undefined;

    if (hasId && !isValidJsonRpcId(rawId)) {
      return createJsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request id');
    }

    const id: JsonRpcId = hasId ? (rawId as JsonRpcId) : null;

    if (message.jsonrpc !== '2.0' || typeof message.method !== 'string' || !message.method.trim()) {
      return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_REQUEST, 'Invalid Request');
    }

    const method = message.method;
    const isNotification = !hasId;

    if (isNotification) {
      return null;
    }

    const params = message.params;

    try {
      switch (method) {
        case 'initialize': {
          if (params !== undefined && (!isPlainObject(params) || hasForbiddenKeysDeep(params))) {
            return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid initialize params');
          }
          const requestedVersion =
            isPlainObject(params) && typeof params.protocolVersion === 'string'
              ? params.protocolVersion.trim()
              : '';
          const negotiatedVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(
            requestedVersion as (typeof SUPPORTED_MCP_PROTOCOL_VERSIONS)[number],
          )
            ? requestedVersion
            : MCP_PROTOCOL_VERSION;

          return createJsonRpcResult(id, {
            protocolVersion: negotiatedVersion,
            capabilities: {
              tools: {},
              resources: {},
              prompts: {},
            },
            serverInfo: PRUMO_MCP_SERVER_INFO,
          });
        }

        case 'ping': {
          return createJsonRpcResult(id, {});
        }

        case 'tools/list': {
          if (params !== undefined && (!isPlainObject(params) || hasForbiddenKeysDeep(params))) {
            return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params');
          }
          const visibleTools = PRUMO_MCP_TOOLS.filter(
            (t) =>
              (READ_TOOLS.has(t.name) && allowedScopes.has('read')) ||
              (WRITE_TOOLS.has(t.name) && allowedScopes.has('write')),
          );
          return createJsonRpcResult(id, { tools: visibleTools });
        }

        case 'tools/call': {
          if (!isPlainObject(params) || hasForbiddenKeysDeep(params)) {
            return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params');
          }
          if (typeof params.name !== 'string' || !params.name.trim()) {
            return createJsonRpcError(
              id,
              JSON_RPC_ERRORS.INVALID_PARAMS,
              'tools/call requires a non-empty tool name',
            );
          }
          const toolArgs =
            params.arguments === undefined ? {} : params.arguments;
          if (!isPlainObject(toolArgs) || hasForbiddenKeysDeep(toolArgs)) {
            return createJsonRpcError(
              id,
              JSON_RPC_ERRORS.INVALID_PARAMS,
              'tools/call arguments must be a plain object',
            );
          }
          const knownTool = PRUMO_MCP_TOOLS.some((t) => t.name === params.name);
          if (!knownTool) {
            return createJsonRpcResult(
              id,
              toolError('unknown_tool', `Unknown tool "${params.name}"`),
            );
          }
          const toolResult = await executeToolCall(params.name, toolArgs);
          return createJsonRpcResult(id, toolResult);
        }

        case 'resources/list': {
          if (params !== undefined && (!isPlainObject(params) || hasForbiddenKeysDeep(params))) {
            return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params');
          }
          return createJsonRpcResult(id, {
            resources: allowedScopes.has('read') ? PRUMO_MCP_RESOURCES : [],
          });
        }

        case 'resources/read': {
          if (!isPlainObject(params) || hasForbiddenKeysDeep(params)) {
            return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params');
          }
          if (typeof params.uri !== 'string' || !params.uri.trim()) {
            return createJsonRpcError(
              id,
              JSON_RPC_ERRORS.INVALID_PARAMS,
              'resources/read requires a non-empty uri',
            );
          }
          if (!allowedScopes.has('read')) {
            return createJsonRpcError(
              id,
              JSON_RPC_ERRORS.INVALID_REQUEST,
              'Resource read requires "read" scope',
            );
          }
          try {
            const content = await readResource(params.uri.trim());
            return createJsonRpcResult(id, { contents: [content] });
          } catch (err) {
            if (err instanceof Error && err.message.startsWith('UNKNOWN_RESOURCE:')) {
              return createJsonRpcError(
                id,
                JSON_RPC_ERRORS.INVALID_PARAMS,
                `Unknown resource URI "${params.uri}"`,
              );
            }
            throw err;
          }
        }

        case 'prompts/list': {
          if (params !== undefined && (!isPlainObject(params) || hasForbiddenKeysDeep(params))) {
            return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params');
          }
          return createJsonRpcResult(id, {
            prompts: allowedScopes.has('read') ? PRUMO_MCP_PROMPTS : [],
          });
        }

        case 'prompts/get': {
          if (!isPlainObject(params) || hasForbiddenKeysDeep(params)) {
            return createJsonRpcError(id, JSON_RPC_ERRORS.INVALID_PARAMS, 'Invalid params');
          }
          if (typeof params.name !== 'string' || !params.name.trim()) {
            return createJsonRpcError(
              id,
              JSON_RPC_ERRORS.INVALID_PARAMS,
              'prompts/get requires a non-empty prompt name',
            );
          }
          if (!allowedScopes.has('read')) {
            return createJsonRpcError(
              id,
              JSON_RPC_ERRORS.INVALID_REQUEST,
              'Prompt read requires "read" scope',
            );
          }
          const promptArgs =
            params.arguments === undefined ? {} : params.arguments;
          if (!isPlainObject(promptArgs) || hasForbiddenKeysDeep(promptArgs)) {
            return createJsonRpcError(
              id,
              JSON_RPC_ERRORS.INVALID_PARAMS,
              'prompts/get arguments must be a plain object',
            );
          }
          try {
            const prompt = getPrompt(params.name.trim(), promptArgs);
            return createJsonRpcResult(id, prompt);
          } catch (err) {
            if (err instanceof Error && err.message.startsWith('UNKNOWN_PROMPT:')) {
              return createJsonRpcError(
                id,
                JSON_RPC_ERRORS.INVALID_PARAMS,
                `Unknown prompt "${params.name}"`,
              );
            }
            throw err;
          }
        }

        default:
          return createJsonRpcError(
            id,
            JSON_RPC_ERRORS.METHOD_NOT_FOUND,
            `Method not found: ${method}`,
          );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Internal error';
      return createJsonRpcError(id, JSON_RPC_ERRORS.INTERNAL_ERROR, msg);
    }
  }

  async function handleJsonLine(line: string): Promise<JsonRpcResponse | null> {
    if (typeof line !== 'string' || !line.trim()) {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return createJsonRpcParseError();
    }
    return handleMessage(parsed);
  }

  return {
    handleMessage,
    handleJsonLine,
  };
}
