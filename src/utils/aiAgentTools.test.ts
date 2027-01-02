import { describe, expect, it } from 'vitest';
import {
  MAX_AGENT_HISTORY_ENTRY_CHARS,
  MAX_AGENT_SYSTEM_PROMPT_CHARS,
  buildAgentSystemPrompt,
  compactToolResultForHistory,
  isAgentToolAllowed,
  isValidAgentNavRoute,
  matchOfflineAgenticCalls,
  parseAgentModelOutput,
} from './aiAgentTools';

describe('aiAgentTools', () => {
  it('keeps buildAgentSystemPrompt strictly under 10,500 chars and isolates Pluggy tools for non-owners', () => {
    const manyTags = Array.from({ length: 80 }, (_, i) => `Categoria Muito Longa Numero ${i}`);
    const manyCards = Array.from({ length: 30 }, (_, i) => `Cartao Banco Exemplo ${i}`);

    const ownerPrompt = buildAgentSystemPrompt({
      todayYmd: '2027-01-02',
      language: 'pt',
      isOwner: true,
      tagNames: manyTags,
      cardNames: manyCards,
      safeToSpendLine: 'Safe: dailyTarget=100.00, safeToday=80.00',
      monthSpendingLine: 'Month: total=1200.00, prevMonth=900.00',
      upcomingBillsLine: 'Upcoming: Sabesp (120.00), Enel (300.00)',
      bankSnapshotLine: 'Banks: Nubank 8501.60, Mercado Pago 12.09, Santander 0.00',
    });

    expect(ownerPrompt.length).toBeLessThanOrEqual(MAX_AGENT_SYSTEM_PROMPT_CHARS);
    expect(ownerPrompt).toContain('pluggy_sync_and_import');
    expect(ownerPrompt).toContain('pluggy_align_parity');
    expect(ownerPrompt).toContain('pluggy_get_overview');

    const regularPrompt = buildAgentSystemPrompt({
      todayYmd: '2027-01-02',
      language: 'en',
      isOwner: false,
      tagNames: manyTags,
      cardNames: manyCards,
      safeToSpendLine: 'Safe: dailyTarget=100.00',
      monthSpendingLine: 'Month: total=1200.00',
      bankSnapshotLine: 'SECRET BANK 8501.60',
    });

    expect(regularPrompt.length).toBeLessThanOrEqual(MAX_AGENT_SYSTEM_PROMPT_CHARS);
    expect(regularPrompt).not.toContain('pluggy_');
    expect(regularPrompt).not.toContain('SECRET BANK');
    expect(regularPrompt).not.toContain('/pluggy');
  });

  it('enforces owner-only checks in isAgentToolAllowed and isValidAgentNavRoute', () => {
    expect(isAgentToolAllowed('pluggy_sync_and_import', true)).toBe(true);
    expect(isAgentToolAllowed('pluggy_sync_and_import', false)).toBe(false);
    expect(isAgentToolAllowed('unknown_tool', true)).toBe(false);

    expect(isValidAgentNavRoute('/pluggy', true)).toBe(true);
    expect(isValidAgentNavRoute('/pluggy', false)).toBe(false);
    expect(isValidAgentNavRoute('/pluggy-portfolio', false)).toBe(false);
    expect(isValidAgentNavRoute('/recurring', false)).toBe(true);
    expect(isValidAgentNavRoute('/evil', true)).toBe(false);
  });

  it('parses tool_calls, strips unauthorized Pluggy calls, caps at 4, and falls back to legacy', () => {
    const parsedOwner = parseAgentModelOutput(
      '```json\n' +
        JSON.stringify({
          mode: 'tool_calls',
          thought: 'sync then search',
          calls: [
            { tool: 'pluggy_sync_and_import', args: { rangeDays: 30 } },
            { tool: 'search_transactions', args: { untaggedOnly: true } },
            { tool: 'scan_recurring_bills', args: {} },
            { tool: 'detect_duplicates', args: {} },
            { tool: 'sync_cloud_now', args: {} },
          ],
        }) +
        '\n```',
      { isOwner: true },
    );
    expect(parsedOwner.mode).toBe('tool_calls');
    if (parsedOwner.mode === 'tool_calls') {
      expect(parsedOwner.calls).toHaveLength(4);
      expect(parsedOwner.calls[0].tool).toBe('pluggy_sync_and_import');
    }

    const parsedNonOwner = parseAgentModelOutput(
      JSON.stringify({
        mode: 'tool_calls',
        calls: [
          { tool: 'pluggy_sync_and_import', args: {} },
          { tool: 'clean_descriptions', args: {} },
        ],
      }),
      { isOwner: false },
    );
    expect(parsedNonOwner.mode).toBe('tool_calls');
    if (parsedNonOwner.mode === 'tool_calls') {
      expect(parsedNonOwner.calls).toEqual([{ tool: 'clean_descriptions', args: {} }]);
    }

    const parsedLegacy = parseAgentModelOutput(
      JSON.stringify({ intent: 'safe_to_spend', message: 'ok' }),
      { isOwner: false },
    );
    expect(parsedLegacy.mode).toBe('legacy');

    const parsedFinal = parseAgentModelOutput(
      JSON.stringify({
        mode: 'final',
        message: 'Done',
        cards: { safeToSpend: true, bankSnapshot: true, navigateRoute: '/pluggy' },
      }),
      { isOwner: false },
    );
    expect(parsedFinal.mode).toBe('final');
    if (parsedFinal.mode === 'final') {
      expect(parsedFinal.cards?.safeToSpend).toBe(true);
      expect(parsedFinal.cards?.bankSnapshot).toBeUndefined();
      expect(parsedFinal.cards?.navigateRoute).toBeUndefined();
    }
  });

  it('compacts huge tool results into valid JSON strictly within 1,850 chars', () => {
    const huge = {
      ok: true,
      transactions: Array.from({ length: 60 }, (_, i) => ({
        id: `tx-${i}-uuid-123456789`,
        description: `Transferência enviada pelo Pix|ESTABELECIMENTO MUITO LONGO ${i} LTDA`,
        amount: 123.45 + i,
        date: '2027-01-01',
        tagId: null,
      })),
    };
    const compacted = compactToolResultForHistory('search_transactions', huge);
    expect(compacted.length).toBeLessThanOrEqual(MAX_AGENT_HISTORY_ENTRY_CHARS);
    const reparsed = JSON.parse(compacted) as { tool: string; truncated?: boolean };
    expect(reparsed.tool).toBe('search_transactions');
    expect(reparsed.truncated).toBe(true);
  });

  it('routes common offline commands safely respecting owner-only Pluggy rules', () => {
    expect(
      matchOfflineAgenticCalls('Puxa meus bancos da Pluggy últimos 60 dias', { isOwner: true }),
    ).toEqual([{ tool: 'pluggy_sync_and_import', args: { rangeDays: 60, includePending: true } }]);

    expect(
      matchOfflineAgenticCalls('Puxa meus bancos da Pluggy', { isOwner: false }),
    ).toEqual([]);

    expect(
      matchOfflineAgenticCalls('Alinhar paridade com a Pluggy', { isOwner: true }),
    ).toEqual([{ tool: 'pluggy_align_parity', args: {} }]);

    expect(
      matchOfflineAgenticCalls('Limpa os nomes de pix', { isOwner: false }),
    ).toEqual([{ tool: 'clean_descriptions', args: {} }]);

    expect(
      matchOfflineAgenticCalls('Detectar contas recorrentes', { isOwner: false }),
    ).toEqual([{ tool: 'scan_recurring_bills', args: {} }]);

    expect(
      matchOfflineAgenticCalls('Tem compras duplicadas?', { isOwner: false }),
    ).toEqual([{ tool: 'detect_duplicates', args: {} }]);

    expect(
      matchOfflineAgenticCalls('Abrir pluggy', { isOwner: false }),
    ).toEqual([]);

    expect(
      matchOfflineAgenticCalls('Abrir recorrentes', { isOwner: false }),
    ).toEqual([{ tool: 'navigate_to_screen', args: { route: '/recurring' } }]);

    expect(
      matchOfflineAgenticCalls('Fazer configuração inicial', { isOwner: false }),
    ).toEqual([{ tool: 'get_onboarding_status', args: {} }]);

    expect(
      matchOfflineAgenticCalls('Run initial setup please', { isOwner: false }),
    ).toEqual([{ tool: 'get_onboarding_status', args: {} }]);
  });
});
