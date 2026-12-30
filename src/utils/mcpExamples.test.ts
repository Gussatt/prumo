import { describe, expect, it } from 'vitest';
import { parseBankStatement } from './bankImport';
import {
  MCP_PROMPT_EXAMPLES,
  MCP_PROMPT_NAMES,
  MCP_RESOURCE_EXAMPLES,
  MCP_RESOURCE_URIS,
  MCP_TOOL_EXAMPLES,
  MCP_TOOL_NAMES,
} from './mcpExamples';
import { parsePastedReceiptText } from './receiptTextParser';
import { parseSearchFilters } from './searchFilterParser';
import { parseQuickTextPurchase, resolveTagAndCard } from './telegramReceipt';

const fs = require('node:fs') as { readFileSync(filePath: string, encoding: string): string };
const path = require('node:path') as { resolve(...parts: string[]): string };
const REPO_ROOT = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();

const TEST_CONTEXT = {
  todayYmd: '2026-12-29',
  defaultType: 'daily' as const,
  tags: [
    { id: 'tag-food', name: 'Alimentação' },
    { id: 'tag-trans', name: 'Transporte' },
    { id: 'tag-home', name: 'Moradia' },
    { id: 'tag-tech', name: 'Eletrônicos' },
  ],
  tagKeywords: [
    { tagId: 'tag-food', keyword: 'padaria' },
    { tagId: 'tag-food', keyword: 'almoço' },
    { tagId: 'tag-trans', keyword: 'uber' },
  ],
  creditCards: [
    { id: 'card-nu', name: 'Nubank' },
    { id: 'card-inter', name: 'Inter' },
  ],
};

const EXPECTED_TOOLS = [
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

const EXPECTED_RESOURCES = [
  'prumo://tags',
  'prumo://credit-cards',
  'prumo://summary/current-month',
] as const;

const EXPECTED_PROMPTS = [
  'log-expense-from-text',
  'audit-and-import-statement',
] as const;

const PLACEHOLDER_JUNK_RE = /\b(?:foo|bar|baz|lorem|ipsum|placeholder|asdf|qwerty|tbd|dummy)\b/i;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertValidTomlServerConfig(toml: string): void {
  const lines = toml
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  expect(lines.length).toBeGreaterThan(0);

  let sectionCount = 0;
  let inArray = false;
  let currentArrayItems: string[] = [];

  for (const line of lines) {
    if (inArray) {
      if (line === ']') {
        expect(currentArrayItems.length).toBeGreaterThan(0);
        inArray = false;
        currentArrayItems = [];
        continue;
      }
      // Every non-final item may end with a single comma; disallow double commas or unquoted values.
      expect(line).toMatch(/^"[^"]*",?$/);
      currentArrayItems.push(line);
      continue;
    }

    if (line.startsWith('[')) {
      expect(line).toMatch(/^\[mcp_servers\.[a-zA-Z0-9_-]+\]$/);
      sectionCount += 1;
      continue;
    }

    const kv = line.match(/^([a-zA-Z0-9_-]+)\s*=\s*(.+)$/);
    expect(kv).not.toBeNull();
    const [, key, value] = kv!;

    if (value === '[') {
      expect(key).toBe('args');
      inArray = true;
      continue;
    }

    // Single-line string value
    expect(value).toMatch(/^"[^"]*"$/);
  }

  expect(inArray).toBe(false);
  expect(sectionCount).toBeGreaterThanOrEqual(2);
}

describe('MCP Examples Catalog', () => {
  it('lists all 15 tool names, 3 resource URIs, and 2 prompt names with no duplicates', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(15);
    expect(new Set(MCP_TOOL_NAMES).size).toBe(15);
    expect([...MCP_TOOL_NAMES]).toEqual([...EXPECTED_TOOLS]);

    const coveredTools = new Set(MCP_TOOL_EXAMPLES.map((example) => example.tool));
    expect(coveredTools.size).toBe(15);
    for (const toolName of EXPECTED_TOOLS) {
      expect(coveredTools.has(toolName)).toBe(true);
    }

    const titles = MCP_TOOL_EXAMPLES.map((example) => example.title);
    expect(new Set(titles).size).toBe(MCP_TOOL_EXAMPLES.length);

    expect(MCP_RESOURCE_URIS).toHaveLength(3);
    expect(new Set(MCP_RESOURCE_URIS).size).toBe(3);
    expect([...MCP_RESOURCE_URIS]).toEqual([...EXPECTED_RESOURCES]);

    expect(MCP_RESOURCE_EXAMPLES).toHaveLength(3);
    const resourceUris = MCP_RESOURCE_EXAMPLES.map((resource) => resource.uri);
    expect(new Set(resourceUris).size).toBe(3);
    expect(resourceUris).toEqual([...EXPECTED_RESOURCES]);

    expect(MCP_PROMPT_NAMES).toHaveLength(2);
    expect(new Set(MCP_PROMPT_NAMES).size).toBe(2);
    expect([...MCP_PROMPT_NAMES]).toEqual([...EXPECTED_PROMPTS]);

    expect(MCP_PROMPT_EXAMPLES).toHaveLength(2);
    const promptNames = MCP_PROMPT_EXAMPLES.map((prompt) => prompt.name);
    expect(new Set(promptNames).size).toBe(2);
    expect(promptNames).toEqual([...EXPECTED_PROMPTS]);
  });

  it('keeps src/utils/mcpExamples.ts free of database, react-native, and expo runtime imports', () => {
    const sourcePath = path.resolve(REPO_ROOT, 'src', 'utils', 'mcpExamples.ts');
    const source = fs.readFileSync(sourcePath, 'utf8');

    expect(source).not.toMatch(/from\s+['"]\.\.\/db\/db['"]/);
    expect(source).not.toMatch(/from\s+['"]react-native['"]/);
    expect(source).not.toMatch(/from\s+['"]expo-[^'"]+['"]/);
    expect(source).not.toMatch(/require\s*\(/);
  });

  it('assigns accurate read vs write scopes across all tool examples', () => {
    const readOnlyTools = new Set([
      'list_tags_and_cards',
      'list_transactions',
      'get_safe_to_spend',
      'get_spending_breakdown',
    ]);
    for (const example of MCP_TOOL_EXAMPLES) {
      const expectedScope = readOnlyTools.has(example.tool)
        ? 'transactions:read'
        : 'transactions:write';
      expect(example.scope).toBe(expectedScope);
    }
  });

  it('round-trips every payload cleanly through JSON, obeys Prumo conventions, and avoids placeholder junk', () => {
    const serializedPayloads: string[] = [];

    for (const example of MCP_TOOL_EXAMPLES) {
      const serialized = JSON.stringify(example.payload);
      const roundTripped = JSON.parse(serialized) as Record<string, unknown>;
      expect(roundTripped).toEqual(example.payload);
      expect(serialized).not.toMatch(PLACEHOLDER_JUNK_RE);
      expect(example.title.trim().length).toBeGreaterThan(5);
      expect(example.description.trim().length).toBeGreaterThan(10);
      expect(example.payload).not.toHaveProperty('amountCents');
      expect(example.payload).not.toHaveProperty('tagId');
      expect(example.payload).not.toHaveProperty('cardId');

      for (const dateField of ['date', 'start_date', 'end_date']) {
        const value = example.payload[dateField];
        if (value !== undefined) {
          expect(typeof value).toBe('string');
          expect(value).toMatch(YMD_RE);
        }
      }

      if (example.payload.card_name !== undefined || example.payload.card_id !== undefined) {
        expect(example.payload.type).toBe('credit');
      }

      if (example.tool === 'batch_add_transactions') {
        const items = example.payload.items as Record<string, unknown>[];
        expect(Array.isArray(items)).toBe(true);
        expect(items.length).toBeGreaterThanOrEqual(1);
        expect(items.length).toBeLessThanOrEqual(50);
        for (const item of items) {
          expect(item).not.toHaveProperty('amountCents');
          if (item.date !== undefined) {
            expect(item.date).toMatch(YMD_RE);
          }
          if (item.card_name !== undefined || item.card_id !== undefined) {
            expect(item.type).toBe('credit');
          }
        }
      }

      if (example.tool === 'update_transaction') {
        expect(example.payload.transaction_id).toMatch(UUID_RE);
      }

      if (example.tool === 'undo_transactions' && example.payload.audit_log_id !== undefined) {
        expect(example.payload.audit_log_id).toMatch(UUID_RE);
      }

      serializedPayloads.push(serialized);
    }

    for (const resource of MCP_RESOURCE_EXAMPLES) {
      const serialized = JSON.stringify(resource.sampleResponse);
      expect(JSON.parse(serialized)).toEqual(resource.sampleResponse);
      expect(serialized).not.toMatch(PLACEHOLDER_JUNK_RE);
    }

    for (const prompt of MCP_PROMPT_EXAMPLES) {
      const serialized = JSON.stringify(prompt.arguments);
      expect(JSON.parse(serialized)).toEqual(prompt.arguments);
      expect(serialized).not.toMatch(PLACEHOLDER_JUNK_RE);
    }

    const combined = serializedPayloads.join('\n');
    expect(combined).toMatch(/Padaria|Almoço|Aluguel|Alimentação|tênis/i);
    expect(combined).toMatch(/Coffee|Emergency Reserve Transfer/i);
  });

  it('matches the real prumo-mcp response shapes for all 3 resources', () => {
    const byUri = new Map(MCP_RESOURCE_EXAMPLES.map((r) => [r.uri, r.sampleResponse]));

    const tags = byUri.get('prumo://tags')!;
    expect(Object.keys(tags).sort()).toEqual(['budget_categories', 'tag_keywords', 'tags']);
    const firstTag = (tags.tags as Record<string, unknown>[])[0];
    expect(firstTag).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      color: expect.any(String),
      calc_saldos: expect.any(Boolean),
      calc_performance: expect.any(Boolean),
      calc_economizado: expect.any(Boolean),
      calc_custo_vida: expect.any(Boolean),
      calc_diario_medio: expect.any(Boolean),
    });

    const cards = byUri.get('prumo://credit-cards')!;
    expect(Object.keys(cards)).toEqual(['credit_cards']);
    const firstCard = (cards.credit_cards as Record<string, unknown>[])[0];
    expect(firstCard).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      closing_day: expect.any(Number),
      due_day: expect.any(Number),
      color: expect.any(String),
    });

    const summary = byUri.get('prumo://summary/current-month')!;
    expect(Object.keys(summary).sort()).toEqual([
      'month',
      'net_cashflow',
      'timezone',
      'top_spending_tags',
      'totals_by_type',
      'transaction_count',
      'truncated',
    ]);
    const totals = summary.totals_by_type as Record<string, number>;
    const expectedNet =
      Math.round((totals.income - totals.expense - totals.daily - totals.credit) * 100) / 100;
    expect(summary.net_cashflow).toBe(expectedNet);
  });

  it('parses every quick_text example accurately via parseQuickTextPurchase + resolveTagAndCard', () => {
    const quickTextExamples = MCP_TOOL_EXAMPLES.filter(
      (example) => example.parserCheck?.kind === 'quick_text',
    );
    expect(quickTextExamples.length).toBeGreaterThanOrEqual(2);

    for (const example of quickTextExamples) {
      const check = example.parserCheck!;
      const parsed = parseQuickTextPurchase(check.input, {
        todayYmd: TEST_CONTEXT.todayYmd,
        defaultType: TEST_CONTEXT.defaultType,
      });
      expect(parsed).not.toBeNull();

      const resolved = resolveTagAndCard(parsed!, TEST_CONTEXT);
      if (check.expectedType !== undefined) {
        expect(resolved.resolvedType).toBe(check.expectedType);
      }
      if (check.expectedAmount !== undefined) {
        expect(parsed!.amount).toBe(check.expectedAmount);
      }
      if (check.expectedDescription !== undefined) {
        expect(parsed!.description).toBe(check.expectedDescription);
      }
      if (check.expectedDateYmd !== undefined) {
        expect(parsed!.date).toBe(check.expectedDateYmd);
      }
      if (check.expectedInstallments !== undefined) {
        expect(parsed!.installments).toBe(check.expectedInstallments);
      }
      if (check.expectedTagId !== undefined) {
        expect(resolved.tagId).toBe(check.expectedTagId);
      }
      if (check.expectedCardId !== undefined) {
        expect(resolved.cardId).toBe(check.expectedCardId);
      }
    }
  });

  it('parses every receipt example accurately via parsePastedReceiptText', () => {
    const receiptExamples = MCP_TOOL_EXAMPLES.filter(
      (example) => example.parserCheck?.kind === 'receipt',
    );
    expect(receiptExamples.length).toBeGreaterThanOrEqual(2);

    for (const example of receiptExamples) {
      const check = example.parserCheck!;
      const parsed = parsePastedReceiptText(check.input, TEST_CONTEXT);
      expect(parsed).not.toBeNull();

      if (check.expectedType !== undefined) {
        expect(parsed!.type).toBe(check.expectedType);
      }
      if (check.expectedAmount !== undefined) {
        expect(parsed!.amount).toBe(check.expectedAmount);
      }
      if (check.expectedDescription !== undefined) {
        expect(parsed!.description).toBe(check.expectedDescription);
      }
      if (check.expectedDateYmd !== undefined) {
        expect(parsed!.dateYmd).toBe(check.expectedDateYmd);
      }
      if (check.expectedTagId !== undefined) {
        expect(parsed!.tagId).toBe(check.expectedTagId);
      }
      if (check.expectedCardId !== undefined) {
        expect(parsed!.cardId).toBe(check.expectedCardId);
      }
      if (check.expectedInstallments !== undefined) {
        expect(parsed!.installments).toBe(check.expectedInstallments);
      }
    }
  });

  it('parses every bank_statement example (CSV and OFX) cleanly via parseBankStatement', () => {
    const statementExamples = MCP_TOOL_EXAMPLES.filter(
      (example) => example.parserCheck?.kind === 'bank_statement',
    );
    expect(statementExamples.length).toBeGreaterThanOrEqual(2);

    const detectedFormats = new Set<string>();
    for (const example of statementExamples) {
      const check = example.parserCheck!;
      const result = parseBankStatement(check.input);
      detectedFormats.add(result.format);
      expect(result.skipped).toHaveLength(0);
      expect(result.rows.length).toBeGreaterThanOrEqual(check.expectedMinItems ?? 1);
      if (check.expectedFormat !== undefined) {
        expect(result.format).toBe(check.expectedFormat);
      }
      if (check.expectedBankHint !== undefined) {
        expect(result.bankHint).toBe(check.expectedBankHint);
      }
      if (check.expectedRows !== undefined) {
        expect(result.rows).toHaveLength(check.expectedRows.length);
        for (let i = 0; i < check.expectedRows.length; i++) {
          expect(result.rows[i]).toMatchObject(check.expectedRows[i]);
        }
      }
    }

    expect(detectedFormats.has('csv')).toBe(true);
    expect(detectedFormats.has('ofx')).toBe(true);
  });

  it('validates every search example cleanly via parseSearchFilters', () => {
    const searchExamples = MCP_TOOL_EXAMPLES.filter(
      (example) => example.parserCheck?.kind === 'search',
    );
    expect(searchExamples.length).toBeGreaterThanOrEqual(1);

    for (const example of searchExamples) {
      const check = example.parserCheck!;
      const parsed = parseSearchFilters(check.input);
      expect(parsed.hasInvalidFilter).toBe(false);
      expect(parsed.hasIncompleteOperator).toBe(false);
      expect(parsed.hasFilters).toBe(true);
      if (check.expectedType !== undefined) {
        expect(parsed.typeFilters).toContain(check.expectedType);
      }
      if (check.expectedMonth !== undefined) {
        expect(parsed.monthFilters).toContain(check.expectedMonth);
      }
      if (check.expectedMinAmountCents !== undefined) {
        expect(parsed.amountFilters).toContainEqual({
          op: '>=',
          cents: check.expectedMinAmountCents,
        });
      }
      if (check.expectedFreeTextTokens !== undefined) {
        expect(parsed.freeTextTokens).toEqual([...check.expectedFreeTextTokens]);
      }
    }
  });

  it('verifies docs/mcp-setup.md contract coverage and validates all JSON, TOML, and markdown tables', () => {
    const docPath = path.resolve(REPO_ROOT, 'docs', 'mcp-setup.md');
    const docContent = fs.readFileSync(docPath, 'utf8');

    for (const toolName of EXPECTED_TOOLS) {
      expect(docContent).toContain(toolName);
    }
    for (const resourceUri of EXPECTED_RESOURCES) {
      expect(docContent).toContain(resourceUri);
    }
    for (const promptName of EXPECTED_PROMPTS) {
      expect(docContent).toContain(promptName);
    }

    expect(docContent).toContain('0007_mcp_tokens.sql');
    expect(docContent).toContain('prumo-mcp');
    expect(docContent).toContain('prumo-mcp-stdio.mjs');
    expect(docContent).toContain('/mcp');
    expect(docContent).toContain('--no-verify-jwt');
    expect(docContent).toContain('1–50');
    expect(docContent).toContain('max 200 rows');
    expect(docContent).toContain('totals_by_type');
    expect(docContent).toContain('transactions:read');
    expect(docContent).toContain('transactions:write');
    expect(docContent).toContain('ILIKE');
    expect(docContent).toContain('parseSearchFilters');

    // Validate all fenced JSON blocks
    const jsonBlocks = [...docContent.matchAll(/```json\n([\s\S]*?)```/g)];
    expect(jsonBlocks.length).toBeGreaterThanOrEqual(4);
    for (const match of jsonBlocks) {
      const parsed = JSON.parse(match[1]) as { mcpServers?: Record<string, unknown> };
      expect(parsed.mcpServers).toBeDefined();
      expect(Object.keys(parsed.mcpServers!).length).toBeGreaterThanOrEqual(1);
    }

    // Validate TOML config snippet
    const tomlBlocks = [...docContent.matchAll(/```toml\n([\s\S]*?)```/g)];
    expect(tomlBlocks).toHaveLength(1);
    assertValidTomlServerConfig(tomlBlocks[0][1]);

    // Validate markdown table column counts and inline JSON payloads for all 15 tool rows
    const lines = docContent.split(/\r?\n/);
    let inTable = false;
    let expectedCols = 0;
    let toolTableJsonCount = 0;

    for (const line of lines) {
      if (line.startsWith('|')) {
        const cols = line.split(/(?<!\\)\|/).length - 2;
        if (!inTable) {
          inTable = true;
          expectedCols = cols;
        } else {
          expect(cols).toBe(expectedCols);
        }

        const inlineJsonMatch = line.match(/`(\{[^`]+\})`/);
        if (inlineJsonMatch) {
          expect(() => JSON.parse(inlineJsonMatch[1])).not.toThrow();
          toolTableJsonCount += 1;
        }
      } else {
        inTable = false;
      }
    }

    expect(toolTableJsonCount).toBe(15);
  });
});
