export type McpScope = 'transactions:read' | 'transactions:write';

export type McpToolName =
  | 'add_transaction'
  | 'add_recurring_transaction'
  | 'add_installment_purchase'
  | 'add_split_transaction'
  | 'quick_add_text'
  | 'import_receipt_text'
  | 'batch_add_transactions'
  | 'import_bank_statement'
  | 'list_tags_and_cards'
  | 'list_transactions'
  | 'get_safe_to_spend'
  | 'get_spending_breakdown'
  | 'update_transaction'
  | 'undo_transactions'
  | 'confirm_bill_paid';

export type McpResourceUri =
  | 'prumo://tags'
  | 'prumo://credit-cards'
  | 'prumo://summary/current-month';

export type McpPromptName =
  | 'log-expense-from-text'
  | 'audit-and-import-statement';

export type McpParserCheckKind = 'quick_text' | 'receipt' | 'bank_statement' | 'search';

export interface McpExpectedStatementRow {
  dateYmd: string;
  amount: number;
  direction: 'inflow' | 'outflow';
  description: string;
  externalId?: string;
}

export interface McpParserCheck {
  kind: McpParserCheckKind;
  input: string;
  expectedMinItems?: number;
  expectedType?: string;
  expectedAmount?: number;
  expectedDescription?: string;
  expectedDateYmd?: string;
  expectedTagId?: string | null;
  expectedCardId?: string | null;
  expectedInstallments?: number | null;
  expectedFormat?: 'csv' | 'ofx';
  expectedBankHint?: string;
  expectedMonth?: string;
  expectedMinAmountCents?: number;
  expectedFreeTextTokens?: readonly string[];
  expectedRows?: readonly McpExpectedStatementRow[];
}

export interface McpToolExample {
  tool: McpToolName;
  title: string;
  description: string;
  payload: Record<string, unknown>;
  scope: McpScope;
  parserCheck?: McpParserCheck;
}

export interface McpResourceExample {
  uri: McpResourceUri;
  name: string;
  description: string;
  scope: 'transactions:read';
  sampleResponse: Record<string, unknown>;
}

export interface McpPromptExample {
  name: McpPromptName;
  description: string;
  scope: 'transactions:read';
  arguments: Record<string, string>;
}

export const MCP_TOOL_NAMES: readonly McpToolName[] = [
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
] as const;

export const MCP_RESOURCE_URIS: readonly McpResourceUri[] = [
  'prumo://tags',
  'prumo://credit-cards',
  'prumo://summary/current-month',
] as const;

export const MCP_PROMPT_NAMES: readonly McpPromptName[] = [
  'log-expense-from-text',
  'audit-and-import-statement',
] as const;

const SAMPLE_CSV_STATEMENT = [
  'Data,Valor,Identificador,Descrição',
  '05/12/2026,5500.00,nu-20261205-01,Transferência recebida pelo Pix - Consultoria Tech LTDA',
  '06/12/2026,-45.90,nu-20261206-02,Compra no débito - Padaria Pão Quente',
  '08/12/2026,-89.90,nu-20261208-03,Farmácia Droga Raia',
].join('\n');

const SAMPLE_OFX_STATEMENT = [
  'OFXHEADER:100',
  'DATA:OFXSGML',
  'VERSION:102',
  'SECURITY:NONE',
  'ENCODING:USASCII',
  'CHARSET:1252',
  '',
  '<OFX>',
  '<SIGNONMSGSRSV1>',
  '  <SONRS>',
  '    <FI>',
  '      <ORG>Banco Itau S/A</ORG>',
  '      <FID>0341</FID>',
  '    </FI>',
  '  </SONRS>',
  '</SIGNONMSGSRSV1>',
  '<BANKMSGSRSV1>',
  '  <STMTTRNRS>',
  '    <STMTRS>',
  '      <BANKACCTFROM>',
  '        <BANKID>0341</BANKID>',
  '        <ACCTID>12345-6</ACCTID>',
  '      </BANKACCTFROM>',
  '      <BANKTRANLIST>',
  '        <STMTTRN>',
  '          <TRNTYPE>DEBIT',
  '          <DTPOSTED>20261210120000[-3:BRT]',
  '          <TRNAMT>-150,50',
  '          <FITID>20261210001',
  '          <NAME>Supermercado Estrela',
  '          <MEMO>Compra Debito',
  '        </STMTTRN>',
  '        <STMTTRN>',
  '          <TRNTYPE>CREDIT',
  '          <DTPOSTED>20261211093000[-3:BRT]',
  '          <TRNAMT>3200.00',
  '          <FITID>20261211002',
  '          <MEMO>PIX RECEBIDO FREELANCE DESIGN',
  '        </STMTTRN>',
  '      </BANKTRANLIST>',
  '    </STMTRS>',
  '  </STMTTRNRS>',
  '</BANKMSGSRSV1>',
  '</OFX>',
].join('\n');

export const MCP_TOOL_EXAMPLES: readonly McpToolExample[] = [
  {
    tool: 'add_transaction',
    title: 'Single daily lunch expense (PT-BR)',
    description:
      'Creates one transaction with explicit type, YYYY-MM-DD date, tag name resolution, and idempotency key.',
    scope: 'transactions:write',
    payload: {
      amount: 42.9,
      description: 'Almoço Executivo Restaurante Sabor',
      type: 'daily',
      date: '2026-12-29',
      tag_name: 'Alimentação',
      idempotency_key: 'mcp-ex-add-lunch-001',
    },
  },
  {
    tool: 'add_recurring_transaction',
    title: 'Monthly recurring apartment rent (PT-BR)',
    description:
      'Creates an indefinite monthly recurring fixed expense anchored on the fifth day of the month.',
    scope: 'transactions:write',
    payload: {
      amount: 1850,
      description: 'Aluguel Apartamento',
      frequency: 'monthly',
      type: 'expense',
      start_date: '2026-12-05',
      indefinite: true,
      tag_name: 'Moradia',
      idempotency_key: 'mcp-ex-recurring-rent-001',
    },
  },
  {
    tool: 'add_installment_purchase',
    title: '12x credit card installment purchase (PT-BR)',
    description:
      'Splits a total purchase amount across 12 monthly credit card installments with exact cent remainder handling.',
    scope: 'transactions:write',
    payload: {
      amount: 3600,
      description: 'Notebook Dell Inspiron',
      installments: 12,
      amount_mode: 'total',
      start_date: '2026-12-10',
      type: 'credit',
      tag_name: 'Eletrônicos',
      card_name: 'Nubank',
      idempotency_key: 'mcp-ex-installment-dell-001',
    },
  },
  {
    tool: 'add_split_transaction',
    title: 'Equal 4-way dinner split on credit card (PT-BR)',
    description:
      'Records only the user share of a split bill with split metadata appended to the description.',
    scope: 'transactions:write',
    payload: {
      total_amount: 240,
      description: 'Jantar Pizzaria Bella Napoli',
      mode: 'equal',
      people_count: 4,
      user_absorbs_remainder: true,
      date: '2026-12-28',
      type: 'credit',
      tag_name: 'Alimentação',
      card_name: 'Nubank',
      idempotency_key: 'mcp-ex-split-dinner-001',
    },
  },
  {
    tool: 'quick_add_text',
    title: 'Quick shorthand with installments (PT-BR)',
    description:
      'Parses natural Brazilian shorthand with Nx installments and card hint into structured credit installments.',
    scope: 'transactions:write',
    payload: {
      text: 'tênis nike 300 3x cartão',
      default_type: 'daily',
      idempotency_key: 'mcp-ex-quick-pt-001',
    },
    parserCheck: {
      kind: 'quick_text',
      input: 'tênis nike 300 3x cartão',
      expectedMinItems: 1,
      expectedType: 'credit',
      expectedAmount: 300,
      expectedDescription: 'Tênis nike',
      expectedDateYmd: '2026-12-29',
      expectedInstallments: 3,
      expectedTagId: null,
      expectedCardId: null,
    },
  },
  {
    tool: 'quick_add_text',
    title: 'Quick shorthand daily expense (EN)',
    description:
      'Parses an English shorthand purchase with decimal dot amount and explicit daily type.',
    scope: 'transactions:write',
    payload: {
      text: 'Coffee and pastry 18.50 daily',
      default_type: 'daily',
      idempotency_key: 'mcp-ex-quick-en-001',
    },
    parserCheck: {
      kind: 'quick_text',
      input: 'Coffee and pastry 18.50 daily',
      expectedMinItems: 1,
      expectedType: 'daily',
      expectedAmount: 18.5,
      expectedDescription: 'Coffee and pastry',
      expectedDateYmd: '2026-12-29',
      expectedInstallments: null,
      expectedTagId: null,
      expectedCardId: null,
    },
  },
  {
    tool: 'quick_add_text',
    title: 'Compound multi-purchase natural text (PT-BR)',
    description:
      'Splits a natural-language sentence with multiple monetary clauses into categorized transactions in one call.',
    scope: 'transactions:write',
    payload: {
      text: 'gastei 32 no uber e 18 na padaria',
      default_type: 'daily',
      dry_run: false,
      idempotency_key: 'mcp-ex-quick-compound-001',
    },
  },
  {
    tool: 'import_receipt_text',
    title: 'Brazilian bank push notification receipt (PT-BR)',
    description:
      'Extracts amount, card, merchant, Brazilian DD/MM/YYYY date, and auto-tag from a pasted bank notification.',
    scope: 'transactions:write',
    payload: {
      text: 'Compra aprovada no cartão Nubank de R$ 47,90 em PADARIA ESTRELA em 08/12/2026',
      default_type: 'daily',
      dry_run: false,
      idempotency_key: 'mcp-ex-receipt-card-001',
    },
    parserCheck: {
      kind: 'receipt',
      input: 'Compra aprovada no cartão Nubank de R$ 47,90 em PADARIA ESTRELA em 08/12/2026',
      expectedMinItems: 1,
      expectedType: 'credit',
      expectedAmount: 47.9,
      expectedDescription: 'Padaria Estrela',
      expectedDateYmd: '2026-12-08',
      expectedTagId: 'tag-food',
      expectedCardId: 'card-nu',
      expectedInstallments: null,
    },
  },
  {
    tool: 'import_receipt_text',
    title: 'Pix received notification dry-run (PT-BR)',
    description:
      'Previews an incoming Pix transfer notification as income without writing rows while dry_run is true.',
    scope: 'transactions:write',
    payload: {
      text: 'Você recebeu um Pix de R$ 850,00 de Ana Beatriz Costa em 15/12/2026',
      default_type: 'daily',
      dry_run: true,
    },
    parserCheck: {
      kind: 'receipt',
      input: 'Você recebeu um Pix de R$ 850,00 de Ana Beatriz Costa em 15/12/2026',
      expectedMinItems: 1,
      expectedType: 'income',
      expectedAmount: 850,
      expectedDescription: 'Ana Beatriz Costa',
      expectedDateYmd: '2026-12-15',
      expectedTagId: null,
      expectedCardId: null,
      expectedInstallments: null,
    },
  },
  {
    tool: 'batch_add_transactions',
    title: 'Atomic mixed-type batch (PT-BR & EN)',
    description:
      'Inserts income, daily expenses, savings transfers, and credit card charges in a single atomic batch (1–50 items).',
    scope: 'transactions:write',
    payload: {
      items: [
        {
          amount: 6500,
          description: 'Salário Mensal',
          type: 'income',
          date: '2026-12-05',
          tag_name: 'Renda',
        },
        {
          amount: 189.4,
          description: 'Supermercado Pão de Açúcar',
          type: 'daily',
          date: '2026-12-07',
          tag_name: 'Alimentação',
        },
        {
          amount: 500,
          description: 'Emergency Reserve Transfer',
          type: 'savings',
          date: '2026-12-10',
          tag_name: 'Reserva',
        },
        {
          amount: 64.9,
          description: 'Uber Centro para Aeroporto',
          type: 'credit',
          date: '2026-12-12',
          tag_name: 'Transporte',
          card_name: 'Nubank',
        },
      ],
      idempotency_key: 'mcp-ex-batch-dec-001',
    },
  },
  {
    tool: 'import_bank_statement',
    title: 'Nubank checking CSV statement import (PT-BR)',
    description:
      'Parses a Nubank checking CSV export (max 200 rows) and previews deduplication and auto-tagging while dry_run is true.',
    scope: 'transactions:write',
    payload: {
      content: SAMPLE_CSV_STATEMENT,
      default_outflow_type: 'daily',
      skip_duplicates: true,
      dry_run: true,
    },
    parserCheck: {
      kind: 'bank_statement',
      input: SAMPLE_CSV_STATEMENT,
      expectedMinItems: 3,
      expectedFormat: 'csv',
      expectedBankHint: 'Nubank',
      expectedRows: [
        {
          dateYmd: '2026-12-05',
          amount: 5500,
          direction: 'inflow',
          description: 'Transferência recebida pelo Pix - Consultoria Tech LTDA',
          externalId: 'nu-20261205-01',
        },
        {
          dateYmd: '2026-12-06',
          amount: 45.9,
          direction: 'outflow',
          description: 'Compra no débito - Padaria Pão Quente',
          externalId: 'nu-20261206-02',
        },
        {
          dateYmd: '2026-12-08',
          amount: 89.9,
          direction: 'outflow',
          description: 'Farmácia Droga Raia',
          externalId: 'nu-20261208-03',
        },
      ],
    },
  },
  {
    tool: 'import_bank_statement',
    title: 'Banco Itaú OFX statement import (PT-BR)',
    description:
      'Parses an OFX 1.x SGML bank statement (max 200 rows) with BRT timestamps and comma decimals in dry-run preview mode.',
    scope: 'transactions:write',
    payload: {
      content: SAMPLE_OFX_STATEMENT,
      default_outflow_type: 'daily',
      skip_duplicates: true,
      dry_run: true,
    },
    parserCheck: {
      kind: 'bank_statement',
      input: SAMPLE_OFX_STATEMENT,
      expectedMinItems: 2,
      expectedFormat: 'ofx',
      expectedBankHint: 'Itaú',
      expectedRows: [
        {
          dateYmd: '2026-12-10',
          amount: 150.5,
          direction: 'outflow',
          description: 'Supermercado Estrela — Compra Debito',
          externalId: '20261210001',
        },
        {
          dateYmd: '2026-12-11',
          amount: 3200,
          direction: 'inflow',
          description: 'PIX RECEBIDO FREELANCE DESIGN',
          externalId: '20261211002',
        },
      ],
    },
  },
  {
    tool: 'list_tags_and_cards',
    title: 'Fetch active tags, keywords, and credit cards',
    description:
      'Reads active tags, auto-tag keywords, credit cards, and budget categories before creating entries.',
    scope: 'transactions:read',
    payload: {
      include_keywords: true,
    },
  },
  {
    tool: 'list_transactions',
    title: 'Filter December credit transactions over R$ 50',
    description:
      'Queries active transactions using structured date range and type. Filter search syntax (type:, month:, >=) applies to local Prumo search (parseSearchFilters); remote prumo-mcp performs case-insensitive description substring matching (ILIKE).',
    scope: 'transactions:read',
    payload: {
      start_date: '2026-12-01',
      end_date: '2026-12-31',
      type: 'credit',
      search: 'type:credit month:2026-12 >=50 padaria',
      limit: 25,
      offset: 0,
    },
    parserCheck: {
      kind: 'search',
      input: 'type:credit month:2026-12 >=50 padaria',
      expectedType: 'credit',
      expectedMonth: '2026-12',
      expectedMinAmountCents: 5000,
      expectedFreeTextTokens: ['padaria'],
    },
  },
  {
    tool: 'update_transaction',
    title: 'Correct transaction amount and category',
    description:
      'Updates an existing active transaction by UUID while refreshing LWW sync timestamps.',
    scope: 'transactions:write',
    payload: {
      transaction_id: '7d9c2a10-4b3e-4f8a-9c1d-2e5f6a7b8c9d',
      amount: 52.4,
      description: 'Padaria Estrela — Café e Pães',
      type: 'credit',
      tag_name: 'Alimentação',
      card_name: 'Nubank',
      idempotency_key: 'mcp-ex-update-001',
    },
  },
  {
    tool: 'undo_transactions',
    title: 'Soft-delete an MCP import by audit_log_id',
    description:
      'Reverts all transactions created by a previous MCP audit log entry using LWW soft-delete.',
    scope: 'transactions:write',
    payload: {
      audit_log_id: '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d',
      idempotency_key: 'mcp-ex-undo-001',
    },
  },
  {
    tool: 'get_safe_to_spend',
    title: 'Daily safe-to-spend allowance & simulation (PT-BR)',
    description:
      'Answers "quanto posso gastar hoje?" with today allowance, tomorrow projection, remaining bills, and optional spend simulation.',
    scope: 'transactions:read',
    payload: {
      today: '2026-12-29',
      simulate_spend_today: 45,
    },
  },
  {
    tool: 'get_spending_breakdown',
    title: 'Monthly spending breakdown by tags & merchants (EN)',
    description:
      'Returns top spending tags with budget usage, top merchants, over-budget alerts, and month-over-month delta.',
    scope: 'transactions:read',
    payload: {
      month: '2026-12',
      top_limit: 5,
    },
  },
  {
    tool: 'confirm_bill_paid',
    title: 'Preview recurring utility bill payment (PT-BR)',
    description:
      'Matches an upcoming or overdue recurring bill by name and previews the settlement expense without writing while dry_run is true.',
    scope: 'transactions:write',
    payload: {
      bill_query: 'Claro',
      date: '2026-12-29',
      dry_run: true,
      idempotency_key: 'mcp-ex-confirm-bill-preview-001',
    },
  },
  {
    tool: 'confirm_bill_paid',
    title: 'Confirm credit card statement payment (EN)',
    description:
      'Confirms and records a credit card bill payment with an explicit amount and idempotency protection.',
    scope: 'transactions:write',
    payload: {
      bill_query: 'Nubank',
      amount: 980.4,
      date: '2026-12-29',
      dry_run: false,
      idempotency_key: 'mcp-ex-confirm-bill-commit-001',
    },
  },
];

export const MCP_RESOURCE_EXAMPLES: readonly McpResourceExample[] = [
  {
    uri: 'prumo://tags',
    name: 'Prumo Tags & Budget Categories',
    description: 'Active tags, auto-tag keywords, and monthly budget categories.',
    scope: 'transactions:read',
    sampleResponse: {
      tags: [
        {
          id: 'tag-food',
          name: 'Alimentação',
          color: '#FFB74D',
          calc_saldos: true,
          calc_performance: true,
          calc_economizado: false,
          calc_custo_vida: true,
          calc_diario_medio: true,
        },
      ],
      tag_keywords: [{ id: 'kw-1', tag_id: 'tag-food', keyword: 'padaria' }],
      budget_categories: [{ id: 'cat-1', name: 'Alimentação', monthly_amount: 1400 }],
    },
  },
  {
    uri: 'prumo://credit-cards',
    name: 'Prumo Credit Cards',
    description: 'Active credit cards with closing and due days.',
    scope: 'transactions:read',
    sampleResponse: {
      credit_cards: [
        { id: 'card-nu', name: 'Nubank', closing_day: 3, due_day: 10, color: '#8A05BE' },
      ],
    },
  },
  {
    uri: 'prumo://summary/current-month',
    name: 'Prumo Current Month Summary',
    description: 'Current month totals by transaction type, net cashflow, and top spending tags.',
    scope: 'transactions:read',
    sampleResponse: {
      month: '2026-12',
      timezone: 'America/Sao_Paulo',
      transaction_count: 18,
      truncated: false,
      totals_by_type: {
        income: 6500,
        expense: 1850,
        daily: 642.3,
        savings: 500,
        credit: 980.4,
      },
      net_cashflow: 3027.3,
      top_spending_tags: [
        { tag_id: 'tag-home', tag_name: 'Moradia', amount: 1850 },
        { tag_id: 'tag-food', tag_name: 'Alimentação', amount: 642.3 },
      ],
    },
  },
];

export const MCP_PROMPT_EXAMPLES: readonly McpPromptExample[] = [
  {
    name: 'log-expense-from-text',
    description: 'Parse a natural-language expense, Pix receipt, or shorthand text into Prumo.',
    scope: 'transactions:read',
    arguments: {
      text: 'Compra aprovada no cartão Nubank de R$ 47,90 em PADARIA ESTRELA em 08/12/2026',
    },
  },
  {
    name: 'audit-and-import-statement',
    description: 'Safely preview, deduplicate, and import a CSV or OFX bank/card statement.',
    scope: 'transactions:read',
    arguments: {
      statement_text: SAMPLE_CSV_STATEMENT,
    },
  },
];
