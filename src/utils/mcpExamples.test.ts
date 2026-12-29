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
  'update_transaction',
  'undo_transactions',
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

describe('MCP Examples Catalog', () => {
  it('lists all 12 tool names, 3 resource URIs, and 2 prompt names with no duplicates', () => {
    expect(MCP_TOOL_NAMES).toHaveLength(12);
    expect(new Set(MCP_TOOL_NAMES).size).toBe(12);
    expect([...MCP_TOOL_NAMES]).toEqual([...EXPECTED_TOOLS]);

    const coveredTools = new Set(MCP_TOOL_EXAMPLES.map((example) => example.tool));
    expect(coveredTools.size).toBe(12);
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

  it('assigns accurate read vs write scopes across all tool examples', () => {
    const readOnlyTools = new Set(['list_tags_and_cards', 'list_transactions']);
    for (const example of MCP_TOOL_EXAMPLES) {
      const expectedScope = readOnlyTools.has(example.tool)
        ? 'transactions:read'
        : 'transactions:write';
      expect(example.scope).toBe(expectedScope);
    }
  });

  it('round-trips every payload cleanly through JSON and avoids placeholder junk across PT-BR & EN examples', () => {
    const serializedPayloads: string[] = [];

    for (const example of MCP_TOOL_EXAMPLES) {
      const serialized = JSON.stringify(example.payload);
      const roundTripped = JSON.parse(serialized) as Record<string, unknown>;
      expect(roundTripped).toEqual(example.payload);
      expect(serialized).not.toMatch(PLACEHOLDER_JUNK_RE);
      expect(example.title.trim().length).toBeGreaterThan(5);
      expect(example.description.trim().length).toBeGreaterThan(10);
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
      if (check.expectedInstallments !== undefined) {
        expect(parsed!.installments).toBe(check.expectedInstallments);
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
      if (check.expectedMinItems !== undefined) {
        expect(check.expectedMinItems).toBe(1);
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
    }
  });

  it('verifies docs/mcp-setup.md covers all tools, resources, prompts, migrations, scripts, and scopes', () => {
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
    expect(docContent).toContain('transactions:read');
    expect(docContent).toContain('transactions:write');
  });
});
