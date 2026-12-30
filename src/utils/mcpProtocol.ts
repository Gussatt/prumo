import type { BudgetCategory, CreditCard, Tag, Transaction } from '../db/db';
import type { KeywordEntry } from './autoTag';
import { applyCreditCardCycles } from './creditCardCycle';
import { getDateKey, parseDateKey, toDateKey, toLocalNoonDate } from './dateKey';
import {
  computeMcpSafeToSpend,
  computeMcpSpendingBreakdown,
  matchBillForPayment,
} from './mcpAnalytics';
import {
  parseMcpBankStatement,
  parseMcpQuickTextItems,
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

export type McpScope = 'read' | 'write' | 'transactions:read' | 'transactions:write';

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
  budgetCategories?: BudgetCategory[];
  config?: Array<{ key: string; value: string }>;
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
  auditLogId?: string;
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
  getIdsByAuditLogId?(auditLogId: string): Promise<{
    found: boolean;
    alreadyUndone: boolean;
    ids: string[];
  }>;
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
  tag_id: {
    type: ['string', 'null'],
    description: 'Optional exact tag ID.',
  },
  tag_name: {
    type: ['string', 'null'],
    description: 'Optional tag name (accent/case-insensitive match).',
  },
  card_id: {
    type: ['string', 'null'],
    description: 'Optional credit card ID (used when type is credit).',
  },
  card_name: {
    type: ['string', 'null'],
    description: 'Optional credit card name (used when type is credit).',
  },
  auto_tag: {
    type: 'boolean',
    default: true,
    description: 'Whether to auto-match a tag from keywords when no tag_id/tag_name is supplied.',
  },
  idempotency_key: {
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
      required: ['amount', 'description'],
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
      required: ['amount', 'description', 'frequency'],
      properties: {
        ...COMMON_TRANSACTION_PROPERTIES,
        start_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Start calendar date in YYYY-MM-DD format. Defaults to today.',
        },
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
      required: ['amount', 'description', 'installments'],
      properties: {
        ...COMMON_TRANSACTION_PROPERTIES,
        start_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'First installment date in YYYY-MM-DD format. Defaults to today.',
        },
        installments: {
          type: 'integer',
          minimum: MIN_MCP_INSTALLMENTS,
          maximum: MAX_MCP_INSTALLMENTS,
          description: 'Number of monthly installments (2 to 48).',
        },
        amount_mode: {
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
      required: ['total_amount', 'description'],
      properties: {
        ...COMMON_TRANSACTION_PROPERTIES,
        total_amount: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_MCP_TRANSACTION_AMOUNT,
          description: 'Gross bill total in BRL before splitting.',
        },
        mode: {
          type: 'string',
          enum: ['equal', 'custom_amount', 'custom_percent'],
          default: 'equal',
          description: 'Bill split strategy.',
        },
        people_count: {
          type: 'integer',
          minimum: 2,
          maximum: 20,
          description: 'Number of people in an equal split (2 to 20).',
        },
        custom_amount: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_MCP_TRANSACTION_AMOUNT,
          description: 'User share amount when mode is custom_amount.',
        },
        custom_percent: {
          type: ['number', 'string'],
          description: 'User share percentage when mode is custom_percent (e.g. 40 or "40%").',
        },
        user_absorbs_remainder: {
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
        installment_mode: {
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
      'Parse a natural-language expense or income string (supports compound sentences like "gastei 32 no uber e 18 na padaria", recurring, installments, bill splits, cards, dates) and optionally persist it.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['text'],
      properties: {
        text: {
          type: 'string',
          minLength: 1,
          description:
            'Natural-language transaction text, e.g. "uber 24,90", "gastei 32 no uber e 18 na padaria", or "notebook 3000 10x nubank".',
        },
        default_type: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
          description: 'Fallback type when text has no card/type cue.',
        },
        dry_run: {
          type: 'boolean',
          default: false,
          description: 'When true, preview parsed drafts without writing to storage.',
        },
        idempotency_key: {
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
        default_type: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
          description: 'Fallback transaction type when receipt lines do not imply one.',
        },
        dry_run: {
          type: 'boolean',
          default: false,
          description: 'When true, preview extracted drafts and duplicate warnings without saving.',
        },
        idempotency_key: {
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
            required: ['description'],
            properties: {
              ...COMMON_TRANSACTION_PROPERTIES,
              kind: {
                type: 'string',
                enum: ['single', 'recurring', 'installment', 'split'],
                default: 'single',
              },
              start_date: {
                type: 'string',
                pattern: '^\\d{4}-\\d{2}-\\d{2}$',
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
              installments: {
                type: 'integer',
                minimum: MIN_MCP_INSTALLMENTS,
                maximum: MAX_MCP_INSTALLMENTS,
              },
              amount_mode: {
                type: 'string',
                enum: ['total', 'per_installment'],
              },
              mode: {
                type: 'string',
                enum: ['total', 'per_installment', 'equal', 'custom_amount', 'custom_percent'],
              },
              total_amount: {
                type: 'number',
                exclusiveMinimum: 0,
              },
              people_count: {
                type: 'integer',
                minimum: 2,
                maximum: 20,
              },
              custom_amount: {
                type: 'number',
                exclusiveMinimum: 0,
              },
              custom_percent: {
                type: ['number', 'string'],
              },
              user_absorbs_remainder: {
                type: 'boolean',
              },
              counterparties: {
                oneOf: [
                  { type: 'string' },
                  { type: 'array', items: { type: 'string' }, maxItems: 20 },
                ],
              },
              installment_mode: {
                type: 'string',
                enum: ['total', 'per_installment'],
              },
            },
          },
        },
        dry_run: {
          type: 'boolean',
          default: false,
          description: 'When true, validate and preview without saving.',
        },
        skip_duplicates: {
          type: 'boolean',
          default: false,
          description: 'When true, omit items flagged as duplicates of existing or earlier batch items.',
        },
        idempotency_key: {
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
        card_id: {
          type: ['string', 'null'],
          description: 'Optional credit card ID override for statement entries.',
        },
        card_name: {
          type: ['string', 'null'],
          description: 'Optional credit card name override for statement entries.',
        },
        default_type: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
          description: 'Default transaction type for outflow rows.',
        },
        default_outflow_type: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
          description: 'Alias for default_type for outflow rows.',
        },
        start_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Optional inclusive start date filter (YYYY-MM-DD).',
        },
        end_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Optional inclusive end date filter (YYYY-MM-DD).',
        },
        include_duplicates: {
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
        dry_run: {
          type: 'boolean',
          default: false,
          description: 'When true, preview parsed items without persisting.',
        },
        skip_duplicates: {
          type: 'boolean',
          default: true,
          description: 'When true (default), skip importing duplicate statement items.',
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'list_tags_and_cards',
    description: 'List active tags, auto-tag keywords, credit cards, and budget categories configured in Prumo.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        include_deleted: {
          type: 'boolean',
          default: false,
          description: 'Include soft-deleted tags and credit cards.',
        },
        include_keywords: {
          type: 'boolean',
          default: true,
          description: 'Include auto-tag keywords in response.',
        },
      },
    },
  },
  {
    name: 'list_transactions',
    description:
      'Search and filter active transactions by search text/filters, date range, type, tag_id, or card_id.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        search: {
          type: 'string',
          description: 'Search query (supports text and local filter syntax such as tag:, card:, type:, >100).',
        },
        start_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Inclusive start date (YYYY-MM-DD).',
        },
        end_date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Inclusive end date (YYYY-MM-DD).',
        },
        type: {
          type: 'string',
          enum: [...VALID_TRANSACTION_TYPES],
        },
        tag_id: {
          type: 'string',
        },
        card_id: {
          type: 'string',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          default: 50,
          description: 'Maximum results to return (1 to 100).',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          default: 0,
          description: 'Optional result pagination offset.',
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
      required: ['transaction_id'],
      properties: {
        transaction_id: {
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
        tag_id: {
          type: ['string', 'null'],
        },
        tag_name: {
          type: ['string', 'null'],
        },
        card_id: {
          type: ['string', 'null'],
        },
        card_name: {
          type: ['string', 'null'],
        },
        is_recurring: {
          type: 'boolean',
        },
        recurring_frequency: {
          type: ['string', 'null'],
          enum: [...VALID_FREQUENCIES, null],
        },
        recurring_indefinite: {
          type: 'boolean',
        },
        recurring_count: {
          type: ['integer', 'null'],
          minimum: MIN_MCP_RECURRING_COUNT,
          maximum: MAX_MCP_RECURRING_COUNT,
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'undo_transactions',
    description: 'Soft-delete transactions by explicit transaction_ids, audit_log_id, or the most recent MCP insert batch.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        transaction_ids: {
          type: 'array',
          minItems: 1,
          maxItems: 200,
          items: { type: 'string', minLength: 1 },
          description: 'Explicit transaction IDs to soft-delete.',
        },
        audit_log_id: {
          type: 'string',
          minLength: 1,
          description: 'Audit log ID from a previous write call to revert.',
        },
        last_batch: {
          type: 'boolean',
          default: false,
          description: 'When true, soft-delete the transactions from the most recent non-undone MCP insert.',
        },
        idempotency_key: {
          type: 'string',
          minLength: 1,
          maxLength: 128,
        },
      },
    },
  },
  {
    name: 'get_safe_to_spend',
    description:
      'Compute safe-to-spend daily allowance today and tomorrow after deducting upcoming bills in the current month, with optional what-if simulation for spending today.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        today: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Optional reference date (YYYY-MM-DD). Defaults to user today.',
        },
        daily_target: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MCP_TRANSACTION_AMOUNT,
          description: 'Optional daily target override in BRL. Defaults to configured budget daily target.',
        },
        simulate_spend_today: {
          type: 'number',
          minimum: 0,
          maximum: MAX_MCP_TRANSACTION_AMOUNT,
          description: 'Optional simulated extra spend today in BRL to project tomorrow allowance impact.',
        },
      },
    },
  },
  {
    name: 'get_spending_breakdown',
    description:
      'Summarize monthly spending by top tags (with budget usage), top merchants, over-budget alerts, and month-over-month delta.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        month: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}$',
          description: 'Target calendar month in YYYY-MM format. Defaults to current month.',
        },
        top_limit: {
          type: 'integer',
          minimum: 1,
          maximum: 25,
          default: 5,
          description: 'Maximum top tags and top merchants to return (1 to 25).',
        },
      },
    },
  },
  {
    name: 'confirm_bill_paid',
    description:
      'Match an upcoming or overdue recurring bill, installment, or active credit card by name (accent-insensitive), previewing or recording its payment transaction.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['bill_query'],
      properties: {
        bill_query: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_MCP_DESCRIPTION_LENGTH,
          description: 'Bill or credit card search query, e.g. "Claro" or "Nubank".',
        },
        amount: {
          type: 'number',
          exclusiveMinimum: 0,
          maximum: MAX_MCP_TRANSACTION_AMOUNT,
          description: 'Optional payment amount override in BRL.',
        },
        date: {
          type: 'string',
          pattern: '^\\d{4}-\\d{2}-\\d{2}$',
          description: 'Payment date in YYYY-MM-DD format. Defaults to today.',
        },
        dry_run: {
          type: 'boolean',
          default: false,
          description: 'When true, preview matched bill and payment without committing.',
        },
        idempotency_key: {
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
  'confirm_bill_paid',
]);

const READ_TOOLS = new Set<string>([
  'list_tags_and_cards',
  'list_transactions',
  'get_safe_to_spend',
  'get_spending_breakdown',
]);

const DRY_RUN_TOOLS = new Set<string>([
  'quick_add_text',
  'import_receipt_text',
  'batch_add_transactions',
  'import_bank_statement',
  'confirm_bill_paid',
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

function normalizeMcpScopeValue(scope: McpScope): 'read' | 'write' | null {
  if (scope === 'read' || scope === 'transactions:read') return 'read';
  if (scope === 'write' || scope === 'transactions:write') return 'write';
  return null;
}

function pickArg<T = unknown>(
  args: Record<string, unknown>,
  snakeKey: string,
  camelKey?: string,
  extraAliasKey?: string,
): T | undefined {
  if (Object.hasOwn(args, snakeKey) && args[snakeKey] !== undefined) {
    return args[snakeKey] as T;
  }
  if (camelKey && Object.hasOwn(args, camelKey) && args[camelKey] !== undefined) {
    return args[camelKey] as T;
  }
  if (extraAliasKey && Object.hasOwn(args, extraAliasKey) && args[extraAliasKey] !== undefined) {
    return args[extraAliasKey] as T;
  }
  return undefined;
}

function hasStringArg(val: unknown): boolean {
  return typeof val === 'string' && val.trim().length > 0;
}

function normalizeCommonTxArgs(
  src: Record<string, unknown>,
  defaultTypeIfOmitted: Transaction['type'] | null,
  preferStartDate = false,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (Object.hasOwn(src, 'amount')) out.amount = src.amount;
  if (Object.hasOwn(src, 'description')) out.description = src.description;

  const tagId = pickArg(src, 'tag_id', 'tagId');
  if (tagId !== undefined) out.tagId = tagId;

  const tagName = pickArg(src, 'tag_name', 'tagName');
  if (tagName !== undefined) out.tagName = tagName;

  const cardId = pickArg(src, 'card_id', 'cardId');
  if (cardId !== undefined) out.cardId = cardId;

  const cardName = pickArg(src, 'card_name', 'cardName');
  if (cardName !== undefined) out.cardName = cardName;

  const autoTag = pickArg(src, 'auto_tag', 'autoTag');
  if (autoTag !== undefined) out.autoTag = autoTag;

  const dateVal = preferStartDate
    ? pickArg(src, 'start_date', 'startDate', 'date')
    : pickArg(src, 'date', 'start_date', 'startDate');
  if (dateVal !== undefined) out.date = dateVal;

  if (Object.hasOwn(src, 'type') && src.type !== undefined) {
    out.type = src.type;
  } else if (defaultTypeIfOmitted !== null) {
    out.type = hasStringArg(cardId) || hasStringArg(cardName) ? 'credit' : defaultTypeIfOmitted;
  }

  return out;
}

export function createPrumoMcpServer(options: PrumoMcpServerOptions): PrumoMcpServer {
  if (!options || typeof options.storage !== 'object' || options.storage === null) {
    throw new Error('createPrumoMcpServer requires a storage adapter');
  }

  const normalizedScopes: Array<'read' | 'write'> = [];
  if (options.allowedScopes !== undefined) {
    for (const s of options.allowedScopes) {
      const norm = normalizeMcpScopeValue(s);
      if (norm) normalizedScopes.push(norm);
    }
  } else {
    normalizedScopes.push('read', 'write');
  }
  const allowedScopes = new Set<'read' | 'write'>(normalizedScopes);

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

    const rawIdempotencyKey = pickArg(args, 'idempotency_key', 'idempotencyKey');
    const idempRes = validateIdempotencyKey(rawIdempotencyKey);
    if (!idempRes.ok) {
      return toolError('invalid_params', idempRes.error);
    }
    const idempotencyKey = idempRes.key;

    const rawDryRun = pickArg(args, 'dry_run', 'dryRun');
    if (DRY_RUN_TOOLS.has(toolName) && rawDryRun !== undefined && typeof rawDryRun !== 'boolean') {
      return toolError('invalid_params', 'dry_run must be a boolean');
    }
    const isDryRun = DRY_RUN_TOOLS.has(toolName) && rawDryRun === true;

    if (idempotencyKey && !isDryRun && WRITE_TOOLS.has(toolName)) {
      const cached = await options.storage.checkIdempotency(idempotencyKey);
      if (cached !== null && cached !== undefined) {
        if (isPlainObject(cached)) {
          return toolJson({ ...cached, idempotentReplay: true, replayed: true });
        }
        return toolJson(cached);
      }
    }

    const snapshot = await options.storage.getContext();
    const txCtx = buildTxContext(snapshot, options);
    const nowIso = txCtx.nowIso ?? resolveNowIso(snapshot, options);
    const todayYmd = txCtx.todayYmd;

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
        const normalized = normalizeCommonTxArgs(args, 'daily');
        const res = buildSingleTransactionInput(
          normalized as unknown as McpSingleTransactionInput,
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
        const normalized = {
          ...normalizeCommonTxArgs(args, 'daily', true),
          frequency: args.frequency,
          ...(args.indefinite !== undefined ? { indefinite: args.indefinite } : {}),
          ...(args.count !== undefined ? { count: args.count } : {}),
        };
        const res = buildRecurringTransactionInput(
          normalized as unknown as McpRecurringTransactionInput,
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
        const count = pickArg(args, 'installments', 'count');
        const mode = pickArg(args, 'amount_mode', 'mode');
        const normalized = {
          ...normalizeCommonTxArgs(args, 'credit', true),
          count,
          ...(mode !== undefined ? { mode } : {}),
        };
        const res = buildInstallmentTransactionInputs(
          normalized as unknown as McpInstallmentTransactionInput,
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
        const amount = pickArg(args, 'total_amount', 'amount');
        const peopleCount = pickArg(args, 'people_count', 'peopleCount');
        const userAmount = pickArg(args, 'custom_amount', 'userAmount');
        const userPercent = pickArg(args, 'custom_percent', 'userPercent');
        const userAbsorbsRemainder = pickArg(
          args,
          'user_absorbs_remainder',
          'userAbsorbsRemainder',
        );
        const installmentMode = pickArg(args, 'installment_mode', 'installmentMode');
        const normalized = {
          ...normalizeCommonTxArgs(args, 'daily'),
          amount,
          ...(args.mode !== undefined ? { mode: args.mode } : {}),
          ...(peopleCount !== undefined ? { peopleCount } : {}),
          ...(userAmount !== undefined ? { userAmount } : {}),
          ...(userPercent !== undefined ? { userPercent } : {}),
          ...(userAbsorbsRemainder !== undefined ? { userAbsorbsRemainder } : {}),
          ...(args.counterparties !== undefined ? { counterparties: args.counterparties } : {}),
          ...(args.installments !== undefined ? { installments: args.installments } : {}),
          ...(installmentMode !== undefined ? { installmentMode } : {}),
        };
        const res = buildSplitTransactionInputs(
          normalized as unknown as McpSplitTransactionInput,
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
        const defaultType = pickArg(args, 'default_type', 'defaultType');
        if (
          defaultType !== undefined &&
          (typeof defaultType !== 'string' ||
            !VALID_TRANSACTION_TYPES.includes(defaultType as Transaction['type']))
        ) {
          return toolError(
            'invalid_type',
            'default_type must be one of: income, expense, daily, savings, credit',
          );
        }

        const ingCtx = buildIngestionContext(
          snapshot,
          options,
          defaultType as Transaction['type'] | undefined,
        );
        const parsedItems = parseMcpQuickTextItems(args.text, ingCtx);
        if (parsedItems.length === 0) {
          return toolError('parse_failed', 'Could not parse a valid transaction from text');
        }

        const buildItemDrafts = (parsed: (typeof parsedItems)[number]) => {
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
            if (!built.ok) return { ok: false as const, code: built.code, error: built.error };
            return {
              ok: true as const,
              mode: 'recurring' as const,
              drafts: [built.value.draft],
              warnings: built.warnings,
              extra: { nextDates: built.value.nextDates },
            };
          }
          if (parsed.split) {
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
            if (!built.ok) return { ok: false as const, code: built.code, error: built.error };
            return {
              ok: true as const,
              mode: hasSplitInstallments
                ? ('split_installment' as const)
                : ('split' as const),
              drafts: built.value.drafts,
              warnings: built.warnings,
              extra: {
                split: built.value.split,
                splitNote: built.value.splitNote,
                groupId: built.value.groupId,
              },
            };
          }
          if (parsed.installments && parsed.installments >= MIN_MCP_INSTALLMENTS) {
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
            if (!built.ok) return { ok: false as const, code: built.code, error: built.error };
            return {
              ok: true as const,
              mode: 'installment' as const,
              drafts: built.value.drafts,
              warnings: built.warnings,
              extra: {
                groupId: built.value.groupId,
                dueDates: built.value.dueDates,
              },
            };
          }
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
          if (!built.ok) return { ok: false as const, code: built.code, error: built.error };
          return {
            ok: true as const,
            mode: 'single' as const,
            drafts: [built.value],
            warnings: built.warnings,
            extra: {},
          };
        };

        if (parsedItems.length === 1) {
          const parsed = parsedItems[0];
          const built = buildItemDrafts(parsed);
          if (!built.ok) return toolError(built.code, built.error);

          if (isDryRun) {
            return persistAndRespond({
              ok: true,
              dryRun: true,
              dry_run: true,
              mode: built.mode,
              parsed,
              parsed_items: parsedItems,
              drafts: built.drafts,
              warnings: built.warnings,
              ...built.extra,
            });
          }

          const insertedRes = await options.storage.insertTransactions(built.drafts, {
            toolName,
            idempotencyKey,
            nowIso,
          });

          return persistAndRespond({
            ok: true,
            dryRun: false,
            dry_run: false,
            mode: built.mode,
            created_count: insertedRes.inserted.length,
            parsed,
            parsed_items: parsedItems,
            transactions: insertedRes.inserted,
            drafts: built.drafts,
            warnings: built.warnings,
            ...built.extra,
          });
        }

        // Compound multi-clause sentence
        const allDrafts: McpTransactionDraft[] = [];
        const allWarnings: string[] = [];
        for (const item of parsedItems) {
          const built = buildItemDrafts(item);
          if (!built.ok) return toolError(built.code, built.error);
          allDrafts.push(...built.drafts);
          allWarnings.push(...built.warnings);
        }

        if (isDryRun) {
          return persistAndRespond({
            ok: true,
            dryRun: true,
            dry_run: true,
            mode: 'compound',
            parsed: parsedItems[0],
            parsed_items: parsedItems,
            drafts: allDrafts,
            warnings: allWarnings,
          });
        }

        const insertedRes = await options.storage.insertTransactions(allDrafts, {
          toolName,
          idempotencyKey,
          nowIso,
        });

        return persistAndRespond({
          ok: true,
          dryRun: false,
          dry_run: false,
          mode: 'compound',
          created_count: insertedRes.inserted.length,
          parsed: parsedItems[0],
          parsed_items: parsedItems,
          transactions: insertedRes.inserted,
          drafts: allDrafts,
          warnings: allWarnings,
        });
      }

      case 'import_receipt_text': {
        if (typeof args.text !== 'string' || !args.text.trim()) {
          return toolError('invalid_params', 'text must be a non-empty string');
        }
        const defaultType = pickArg(args, 'default_type', 'defaultType');
        if (
          defaultType !== undefined &&
          (typeof defaultType !== 'string' ||
            !VALID_TRANSACTION_TYPES.includes(defaultType as Transaction['type']))
        ) {
          return toolError(
            'invalid_type',
            'default_type must be one of: income, expense, daily, savings, credit',
          );
        }

        const ingCtx = buildIngestionContext(
          snapshot,
          options,
          defaultType as Transaction['type'] | undefined,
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
            dry_run: true,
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
          dry_run: false,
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
        const rawSkipDuplicates = pickArg(args, 'skip_duplicates', 'skipDuplicates');
        if (rawSkipDuplicates !== undefined && typeof rawSkipDuplicates !== 'boolean') {
          return toolError('invalid_params', 'skip_duplicates must be a boolean');
        }

        const normalizedItems = args.items.map((rawItem) => {
          if (!isPlainObject(rawItem)) return rawItem;
          const kind = typeof rawItem.kind === 'string' ? rawItem.kind : 'single';
          const defaultType = kind === 'installment' ? 'credit' : 'daily';
          const common = normalizeCommonTxArgs(rawItem, defaultType);
          const count =
            kind === 'installment'
              ? pickArg(rawItem, 'installments', 'count')
              : rawItem.count;
          const mode =
            kind === 'installment'
              ? pickArg(rawItem, 'amount_mode', 'mode')
              : rawItem.mode;
          const amount =
            kind === 'split'
              ? pickArg(rawItem, 'total_amount', 'amount')
              : rawItem.amount;
          const peopleCount = pickArg(rawItem, 'people_count', 'peopleCount');
          const userAmount = pickArg(rawItem, 'custom_amount', 'userAmount');
          const userPercent = pickArg(rawItem, 'custom_percent', 'userPercent');
          const userAbsorbsRemainder = pickArg(
            rawItem,
            'user_absorbs_remainder',
            'userAbsorbsRemainder',
          );
          const installmentMode = pickArg(rawItem, 'installment_mode', 'installmentMode');

          return {
            ...common,
            ...(rawItem.kind !== undefined ? { kind: rawItem.kind } : {}),
            ...(rawItem.frequency !== undefined ? { frequency: rawItem.frequency } : {}),
            ...(rawItem.indefinite !== undefined ? { indefinite: rawItem.indefinite } : {}),
            ...(count !== undefined ? { count } : {}),
            ...(mode !== undefined ? { mode } : {}),
            ...(amount !== undefined ? { amount } : {}),
            ...(peopleCount !== undefined ? { peopleCount } : {}),
            ...(userAmount !== undefined ? { userAmount } : {}),
            ...(userPercent !== undefined ? { userPercent } : {}),
            ...(userAbsorbsRemainder !== undefined ? { userAbsorbsRemainder } : {}),
            ...(rawItem.counterparties !== undefined
              ? { counterparties: rawItem.counterparties }
              : {}),
            ...(rawItem.installments !== undefined
              ? { installments: rawItem.installments }
              : {}),
            ...(installmentMode !== undefined ? { installmentMode } : {}),
          };
        }) as McpBatchTransactionItem[];

        const plan = buildBatchTransactionPlan(normalizedItems, txCtx);
        if (!plan.ok) {
          return toolError(plan.code, plan.error);
        }

        if (plan.value.drafts.length === 0 && plan.value.rejected.length > 0) {
          return toolError('invalid_params', 'All batch items failed validation', {
            rejected: plan.value.rejected,
          });
        }

        const skipDuplicates = rawSkipDuplicates === true;
        const rejectedIndices = new Set(plan.value.rejected.map((r) => r.index));
        const duplicateIndices = new Set(plan.value.duplicateWarnings.map((w) => w.index));
        const finalDrafts =
          skipDuplicates && duplicateIndices.size > 0
            ? filterOutDuplicateDrafts(
                normalizedItems,
                plan.value.drafts,
                rejectedIndices,
                duplicateIndices,
              )
            : plan.value.drafts;

        if (isDryRun) {
          return persistAndRespond({
            ok: true,
            dryRun: true,
            dry_run: true,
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
          dry_run: false,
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
        const rawCardId = pickArg(args, 'card_id', 'cardId');
        const rawCardName = pickArg(args, 'card_name', 'cardName');
        const rawFromDate = pickArg(args, 'start_date', 'from_date', 'fromDate');
        const rawToDate = pickArg(args, 'end_date', 'to_date', 'toDate');
        const rawSkipDuplicates = pickArg(args, 'skip_duplicates', 'skipDuplicates');
        const rawIncludeDuplicates = pickArg(args, 'include_duplicates', 'includeDuplicates');
        const rawDefaultType = pickArg(
          args,
          'default_type',
          'default_outflow_type',
          'defaultType',
        );

        if (rawCardId !== undefined && rawCardId !== null && typeof rawCardId !== 'string') {
          return toolError('invalid_params', 'card_id must be a string or null');
        }
        if (rawCardName !== undefined && rawCardName !== null && typeof rawCardName !== 'string') {
          return toolError('invalid_params', 'card_name must be a string or null');
        }
        if (rawFromDate !== undefined && typeof rawFromDate !== 'string') {
          return toolError('invalid_params', 'start_date must be a YYYY-MM-DD string');
        }
        if (rawToDate !== undefined && typeof rawToDate !== 'string') {
          return toolError('invalid_params', 'end_date must be a YYYY-MM-DD string');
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
        if (rawSkipDuplicates !== undefined && typeof rawSkipDuplicates !== 'boolean') {
          return toolError('invalid_params', 'skip_duplicates must be a boolean');
        }
        if (rawIncludeDuplicates !== undefined && typeof rawIncludeDuplicates !== 'boolean') {
          return toolError('invalid_params', 'include_duplicates must be a boolean');
        }
        if (
          rawDefaultType !== undefined &&
          (typeof rawDefaultType !== 'string' ||
            !VALID_TRANSACTION_TYPES.includes(rawDefaultType as Transaction['type']))
        ) {
          return toolError(
            'invalid_type',
            'default_type must be one of: income, expense, daily, savings, credit',
          );
        }

        let resolvedCardId: string | null | undefined =
          rawCardId !== undefined ? (rawCardId as string | null) : undefined;
        if (resolvedCardId === undefined && typeof rawCardName === 'string' && rawCardName.trim()) {
          const needle = rawCardName
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .toLowerCase()
            .trim();
          const matchedCard = (snapshot.creditCards ?? []).find(
            (c) =>
              c &&
              c.deletedAt == null &&
              c.name
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .toLowerCase()
                .trim() === needle,
          );
          if (!matchedCard) {
            return toolError('invalid_params', `card_name "${rawCardName.trim()}" not found`);
          }
          resolvedCardId = matchedCard.id;
        }

        const skipDuplicates = rawSkipDuplicates !== false;
        const includeDuplicatesInOutput = rawIncludeDuplicates === true;
        const ingCtx = buildIngestionContext(snapshot, options);
        const stmtRes = parseMcpBankStatement(args.content, ingCtx, {
          ...(resolvedCardId !== undefined ? { cardId: resolvedCardId } : {}),
          defaultType: rawDefaultType as Transaction['type'] | undefined,
          fromDate: rawFromDate as string | undefined,
          toDate: rawToDate as string | undefined,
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
            dry_run: true,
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
          dry_run: false,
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
        const rawIncludeDeleted = pickArg(args, 'include_deleted', 'includeDeleted');
        const rawIncludeKeywords = pickArg(args, 'include_keywords', 'includeKeywords');
        if (rawIncludeDeleted !== undefined && typeof rawIncludeDeleted !== 'boolean') {
          return toolError('invalid_params', 'include_deleted must be a boolean');
        }
        if (rawIncludeKeywords !== undefined && typeof rawIncludeKeywords !== 'boolean') {
          return toolError('invalid_params', 'include_keywords must be a boolean');
        }
        const includeDeleted = rawIncludeDeleted === true;
        const includeKeywords = rawIncludeKeywords !== false;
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
        const budgetCategories = (snapshot.budgetCategories ?? [])
          .filter((b) => b && (includeDeleted || b.deletedAt == null))
          .map((b) => ({
            id: b.id,
            name: b.name,
            monthly_amount: b.monthlyAmount,
          }));

        return toolJson({
          ok: true,
          tags,
          ...(includeKeywords ? { tagKeywords, tag_keywords: tagKeywords } : {}),
          creditCards,
          credit_cards: creditCards,
          budget_categories: budgetCategories,
        });
      }

      case 'list_transactions': {
        const rawSearch = pickArg(args, 'search', 'query');
        const rawStartDate = pickArg(args, 'start_date', 'from_date', 'fromDate');
        const rawEndDate = pickArg(args, 'end_date', 'to_date', 'toDate');
        const rawTagId = pickArg(args, 'tag_id', 'tagId');
        const rawCardId = pickArg(args, 'card_id', 'cardId');

        if (rawSearch !== undefined && typeof rawSearch !== 'string') {
          return toolError('invalid_params', 'search must be a string');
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
        if (rawTagId !== undefined && typeof rawTagId !== 'string') {
          return toolError('invalid_params', 'tag_id must be a string');
        }
        if (rawCardId !== undefined && typeof rawCardId !== 'string') {
          return toolError('invalid_params', 'card_id must be a string');
        }
        if (
          args.limit !== undefined &&
          (typeof args.limit !== 'number' || !Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100)
        ) {
          return toolError('invalid_params', 'limit must be an integer between 1 and 100');
        }
        if (
          args.offset !== undefined &&
          (typeof args.offset !== 'number' || !Number.isInteger(args.offset) || args.offset < 0 || args.offset > 10_000)
        ) {
          return toolError('invalid_params', 'offset must be an integer between 0 and 10000');
        }

        const ingCtx = buildIngestionContext(snapshot, options);
        const result = queryMcpTransactions(
          {
            query: rawSearch as string | undefined,
            fromDate: rawStartDate as string | undefined,
            toDate: rawEndDate as string | undefined,
            type: args.type as Transaction['type'] | undefined,
            tagId: rawTagId as string | undefined,
            cardId: rawCardId as string | undefined,
            limit: args.limit as number | undefined,
            offset: args.offset as number | undefined,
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
          total_count: result.totalMatched,
          truncated: result.truncated,
        });
      }

      case 'update_transaction': {
        const rawTargetId = pickArg(args, 'transaction_id', 'id');
        if (typeof rawTargetId !== 'string' || !rawTargetId.trim()) {
          return toolError('invalid_params', 'transaction_id must be a non-empty string');
        }
        const targetId = rawTargetId.trim();
        if (FORBIDDEN_KEYS.has(targetId)) {
          return toolError('invalid_params', 'Forbidden prototype key in "transaction_id"');
        }
        const existing = (snapshot.existingTransactions ?? []).find(
          (tx) => tx && tx.id === targetId,
        );
        if (!existing) {
          return toolError('not_found', `Transaction "${targetId}" was not found`);
        }

        const patchInput: Record<string, unknown> = {
          ...normalizeCommonTxArgs(args, null),
        };
        const isRecurring = pickArg(args, 'is_recurring', 'isRecurring');
        if (isRecurring !== undefined) patchInput.isRecurring = isRecurring;
        const recurringFrequency = pickArg(args, 'recurring_frequency', 'recurringFrequency');
        if (recurringFrequency !== undefined) patchInput.recurringFrequency = recurringFrequency;
        const recurringIndefinite = pickArg(args, 'recurring_indefinite', 'recurringIndefinite');
        if (recurringIndefinite !== undefined) patchInput.recurringIndefinite = recurringIndefinite;
        const recurringCount = pickArg(args, 'recurring_count', 'recurringCount');
        if (recurringCount !== undefined) patchInput.recurringCount = recurringCount;

        for (const immField of [
          'userId',
          'deletedAt',
          'updatedAt',
          'installmentGroupId',
          'installmentIndex',
          'installmentTotal',
          'debtId',
        ]) {
          if (Object.hasOwn(args, immField)) patchInput[immField] = args[immField];
        }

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
          transaction_id: patchRes.value.id,
          dateKey: patchRes.value.dateKey,
          updatedFields: patchRes.value.updatedFields,
          clearedFields,
          transaction: updateRes.updated,
          warnings: patchRes.warnings,
        });
      }

      case 'undo_transactions': {
        const rawLastBatch = pickArg(args, 'last_batch', 'lastBatch');
        const rawIds = pickArg(args, 'transaction_ids', 'ids');
        const rawAuditLogId = pickArg(args, 'audit_log_id', 'auditLogId');

        if (rawLastBatch !== undefined && typeof rawLastBatch !== 'boolean') {
          return toolError('invalid_params', 'last_batch must be a boolean');
        }

        let targetIds: string[];
        if (rawLastBatch === true) {
          targetIds = await options.storage.getLastUndoableIds();
          if (targetIds.length === 0) {
            return toolError('nothing_to_undo', 'No recent MCP batch available to undo');
          }
        } else if (rawAuditLogId !== undefined) {
          if (typeof rawAuditLogId !== 'string' || !rawAuditLogId.trim()) {
            return toolError('invalid_params', 'audit_log_id must be a non-empty string');
          }
          const cleanAuditId = rawAuditLogId.trim();
          if (FORBIDDEN_KEYS.has(cleanAuditId)) {
            return toolError('invalid_params', 'Forbidden prototype key in "audit_log_id"');
          }
          if (!options.storage.getIdsByAuditLogId) {
            return toolError('invalid_params', 'audit_log_id lookup is not supported by this storage adapter');
          }
          const auditLookup = await options.storage.getIdsByAuditLogId(cleanAuditId);
          if (!auditLookup.found) {
            return toolError('not_found', `Audit log "${cleanAuditId}" was not found`);
          }
          if (auditLookup.alreadyUndone) {
            return persistAndRespond({
              ok: true,
              already_undone: true,
              deletedIds: [],
              notFoundIds: [],
              transaction_ids: [],
              undone_count: 0,
            });
          }
          targetIds = auditLookup.ids;
        } else {
          if (!Array.isArray(rawIds) || rawIds.length === 0) {
            return toolError(
              'invalid_params',
              'Provide transaction_ids (or ids), audit_log_id, or last_batch: true',
            );
          }
          if (rawIds.length > 200) {
            return toolError('limit_exceeded', 'Cannot undo more than 200 IDs at once');
          }
          const deduped = new Set<string>();
          for (const rawId of rawIds) {
            if (typeof rawId !== 'string' || !rawId.trim()) {
              return toolError('invalid_params', 'All transaction_ids entries must be non-empty strings');
            }
            const clean = rawId.trim();
            if (FORBIDDEN_KEYS.has(clean)) {
              return toolError('invalid_params', 'Forbidden prototype key in "transaction_ids"');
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
          transaction_ids: delRes.deletedIds,
          undone_count: delRes.deletedIds.length,
          notFoundIds: delRes.notFoundIds,
        });
      }

      case 'get_safe_to_spend': {
        let refToday = todayYmd;
        if (args.today !== undefined) {
          if (typeof args.today !== 'string') {
            return toolError('invalid_date', 'today must be a YYYY-MM-DD string');
          }
          const trimmedToday = args.today.trim();
          const parsedToday = parseDateKey(trimmedToday);
          if (Number.isNaN(parsedToday.getTime()) || toDateKey(parsedToday) !== trimmedToday) {
            return toolError('invalid_date', `Invalid calendar date "${trimmedToday}" (expected YYYY-MM-DD)`);
          }
          refToday = trimmedToday;
        }

        const rawDailyTarget = pickArg(args, 'daily_target', 'dailyTarget');
        let dailyTargetOverride: number | undefined;
        if (rawDailyTarget !== undefined && rawDailyTarget !== null) {
          if (
            typeof rawDailyTarget !== 'number' ||
            !Number.isFinite(rawDailyTarget) ||
            rawDailyTarget < 0 ||
            rawDailyTarget > MAX_MCP_TRANSACTION_AMOUNT
          ) {
            return toolError('invalid_amount', 'daily_target must be a finite non-negative number');
          }
          const roundedTarget = Math.round(rawDailyTarget * 100) / 100;
          dailyTargetOverride = roundedTarget === 0 ? 0 : roundedTarget;
        }

        const rawSimulate = pickArg(args, 'simulate_spend_today', 'simulateSpendToday');
        let simulateSpendToday: number | undefined;
        if (rawSimulate !== undefined && rawSimulate !== null) {
          if (
            typeof rawSimulate !== 'number' ||
            !Number.isFinite(rawSimulate) ||
            rawSimulate < 0 ||
            rawSimulate > MAX_MCP_TRANSACTION_AMOUNT
          ) {
            return toolError('invalid_amount', 'simulate_spend_today must be a finite non-negative number');
          }
          const roundedSim = Math.round(rawSimulate * 100) / 100;
          simulateSpendToday = roundedSim === 0 ? 0 : roundedSim;
        }

        const result = computeMcpSafeToSpend({
          todayYmd: refToday,
          transactions: snapshot.existingTransactions ?? [],
          tags: snapshot.tags ?? [],
          creditCards: snapshot.creditCards ?? [],
          budgetCategories: snapshot.budgetCategories ?? [],
          config: snapshot.config ?? [],
          dailyTargetOverride,
          simulateSpendToday,
        });

        return toolJson({ ok: true, ...result });
      }

      case 'get_spending_breakdown': {
        let targetMonth = todayYmd.slice(0, 7);
        if (args.month !== undefined) {
          if (typeof args.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(args.month.trim())) {
            return toolError('invalid_date', 'month must be in YYYY-MM format');
          }
          targetMonth = args.month.trim();
        }

        const rawTopLimit = pickArg(args, 'top_limit', 'topLimit');
        let topLimit = 5;
        if (rawTopLimit !== undefined && rawTopLimit !== null) {
          if (
            typeof rawTopLimit !== 'number' ||
            !Number.isInteger(rawTopLimit) ||
            rawTopLimit < 1 ||
            rawTopLimit > 25
          ) {
            return toolError('invalid_params', 'top_limit must be an integer between 1 and 25');
          }
          topLimit = rawTopLimit;
        }

        const result = computeMcpSpendingBreakdown({
          month: targetMonth,
          topLimit,
          transactions: snapshot.existingTransactions ?? [],
          tags: snapshot.tags ?? [],
          creditCards: snapshot.creditCards ?? [],
          config: snapshot.config ?? [],
        });

        return toolJson({ ok: true, ...result });
      }

      case 'confirm_bill_paid': {
        const rawQuery = pickArg(args, 'bill_query', 'billQuery');
        if (typeof rawQuery !== 'string' || !rawQuery.trim()) {
          return toolError('invalid_params', 'bill_query must be a non-empty string');
        }
        if (rawQuery.trim().length > MAX_MCP_DESCRIPTION_LENGTH) {
          return toolError(
            'invalid_params',
            `bill_query cannot exceed ${MAX_MCP_DESCRIPTION_LENGTH} characters`,
          );
        }

        let paymentDate = todayYmd;
        if (args.date !== undefined) {
          if (typeof args.date !== 'string') {
            return toolError('invalid_date', 'date must be a YYYY-MM-DD string');
          }
          const trimmedDate = args.date.trim();
          const parsedDate = parseDateKey(trimmedDate);
          if (Number.isNaN(parsedDate.getTime()) || toDateKey(parsedDate) !== trimmedDate) {
            return toolError('invalid_date', `Invalid calendar date "${trimmedDate}" (expected YYYY-MM-DD)`);
          }
          paymentDate = trimmedDate;
        }

        let overrideAmount: number | undefined;
        if (args.amount !== undefined && args.amount !== null) {
          if (
            typeof args.amount !== 'number' ||
            !Number.isFinite(args.amount) ||
            args.amount <= 0 ||
            args.amount > MAX_MCP_TRANSACTION_AMOUNT
          ) {
            return toolError('invalid_amount', 'amount must be a positive finite number');
          }
          overrideAmount = Math.round(args.amount * 100) / 100;
          if (overrideAmount <= 0) {
            return toolError('invalid_amount', 'amount must be greater than zero');
          }
        }

        const matchRes = matchBillForPayment({
          billQuery: rawQuery.trim(),
          todayYmd: paymentDate,
          transactions: snapshot.existingTransactions ?? [],
          creditCards: snapshot.creditCards ?? [],
        });

        if (!matchRes.ok) {
          return toolError(matchRes.code, matchRes.error);
        }

        const matched = matchRes.match;
        const paymentAmount = overrideAmount ?? matched.expectedAmount;
        if (!Number.isFinite(paymentAmount) || paymentAmount <= 0) {
          return toolError(
            'bill_amount_required',
            `Matched "${matched.title}" has amount 0; provide an explicit positive amount`,
          );
        }

        const activeMatchedTagId =
          matched.tagId &&
          (snapshot.tags ?? []).some((t) => t && t.deletedAt == null && t.id === matched.tagId)
            ? matched.tagId
            : null;

        const built = buildSingleTransactionInput(
          {
            amount: paymentAmount,
            type: 'expense',
            date: paymentDate,
            description: matched.paymentDescription,
            tagId: activeMatchedTagId,
            cardId: null,
            autoTag: activeMatchedTagId === null,
          },
          txCtx,
        );
        if (!built.ok) {
          return toolError(built.code, built.error);
        }

        const matchedBillPayload = {
          kind: matched.kind,
          title: matched.title,
          due_date: matched.dueDate,
          status: matched.status,
          days_until: matched.daysUntil,
          expected_amount: matched.expectedAmount,
          source_id: matched.sourceId,
          card_id: matched.cardId,
          tag_id: activeMatchedTagId,
        };
        const paymentPayload = {
          amount: built.value.amount,
          date: built.value.date,
          type: built.value.type,
          description: built.value.description,
          tag_id: built.value.tagId,
          card_id: null,
        };

        if (isDryRun) {
          return persistAndRespond({
            ok: true,
            dryRun: true,
            dry_run: true,
            matched_bill: matchedBillPayload,
            payment: paymentPayload,
            draft: built.value,
            warnings: built.warnings,
          });
        }

        const insertedRes = await options.storage.insertTransactions([built.value], {
          toolName,
          idempotencyKey,
          nowIso,
        });
        if (insertedRes.inserted.length === 0) {
          return toolError('insert_conflict', 'Transaction ID already exists', {
            skippedIds: insertedRes.skippedIds ?? [built.value.id],
          });
        }

        return persistAndRespond({
          ok: true,
          dryRun: false,
          dry_run: false,
          matched_bill: matchedBillPayload,
          payment: paymentPayload,
          transaction: insertedRes.inserted[0],
          transaction_ids: insertedRes.inserted.map((t) => t.id),
          ...(insertedRes.auditLogId ? { audit_log_id: insertedRes.auditLogId } : {}),
          replayed: false,
          draft: built.value,
          warnings: built.warnings,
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
