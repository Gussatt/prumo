import {
  buildAgentSystemPrompt,
  compactToolResultForHistory,
  createEmptyAgentUndoBundle,
  getAgentToolStepLabel,
  hasAgentUndoEntries,
  matchOfflineAgenticCalls,
  MAX_AGENT_CALLS_PER_STEP,
  MAX_AGENT_RECEIPTS_PER_REPLY,
  MAX_AGENT_STEPS_DEFAULT,
  parseAgentModelOutput,
  type AgentActionReceipt,
  type AgentNavRoute,
  type AgentPendingConfirmation,
  type AgentStepProgress,
  type AgentToolCall,
  type AgentTurnSummary,
  type AgentUndoBundle,
} from '../utils/aiAgentTools';
import {
  computeSafeToSpendToday,
  computeSpendingBreakdown,
  parseAiChatStructuredResponse,
  runLocalAssistantTurn,
  type AiAssistantContext,
  type AiAssistantReply,
  type AiSettingChange,
} from '../utils/aiFinanceAssistant';
import { buildBankSnapshotPromptBlock, MAX_BANK_PROMPT_BLOCK_CHARS } from '../utils/pluggyAiContext';
import {
  buildAssistantContextFromSnapshot,
  executeAgentToolCall,
  loadFreshLedgerSnapshot,
  type AgentExecutorDeps,
} from './aiAgentExecutor';
import {
  requestRawAiJsonTurn,
  type AiChatHistoryItem,
  type AiConnectionMode,
  type AiFallbackReason,
  type AiProviderConfig,
  type AiProviderId,
} from './aiProvider';

export const MAX_AGENT_STEPS = MAX_AGENT_STEPS_DEFAULT;
export const MAX_CALLS_PER_STEP = MAX_AGENT_CALLS_PER_STEP;
const MAX_SLIDING_HISTORY = 12;

export interface RunAgenticChatTurnParams {
  message: string;
  history?: readonly AiChatHistoryItem[];
  context: AiAssistantContext;
  executorDeps: AgentExecutorDeps;
  config?: Partial<AiProviderConfig>;
  maxSteps?: number;
  onStepProgress?: (progress: AgentStepProgress) => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
  accessToken?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

export interface AgenticChatTurnResult {
  reply: AiAssistantReply;
  provider: AiProviderId;
  mode: AiConnectionMode;
  model: string;
  usedFallback: boolean;
  fallbackReason?: AiFallbackReason;
  fallbackNotice?: string;
  undoBundle?: AgentUndoBundle;
  pendingConfirmations: AgentPendingConfirmation[];
}

function buildCompactSummaryMessage(
  receipts: readonly AgentActionReceipt[],
  language: 'pt' | 'en',
): string {
  if (receipts.length === 0) {
    return language === 'en' ? 'Done.' : 'Pronto.';
  }
  const bullets = receipts.slice(0, 6).map((r) => `• ${r.label}`);
  const header =
    language === 'en'
      ? `Completed ${receipts.length} step(s):`
      : `Executei ${receipts.length} etapa(s):`;
  return `${header}\n${bullets.join('\n')}`;
}

function buildTurnSummary(
  receipts: readonly AgentActionReceipt[],
  navigateRoute: AgentNavRoute | undefined,
): AgentTurnSummary | undefined {
  const capped = receipts.slice(0, MAX_AGENT_RECEIPTS_PER_REPLY);
  if (capped.length === 0 && !navigateRoute) return undefined;
  return {
    receipts: capped,
    ...(navigateRoute ? { navigateRoute } : {}),
    hasMutations: capped.some((r) => Boolean(r.mutated)),
  };
}

function pushSlidingHistory(
  history: AiChatHistoryItem[],
  item: AiChatHistoryItem,
): AiChatHistoryItem[] {
  const next = [...history, item];
  return next.length > MAX_SLIDING_HISTORY ? next.slice(-MAX_SLIDING_HISTORY) : next;
}

async function runOfflineAgenticFallback(params: {
  message: string;
  context: AiAssistantContext;
  executorDeps: AgentExecutorDeps;
  provider: AiProviderId;
  mode: AiConnectionMode;
  model: string;
  fallbackReason: AiFallbackReason;
  fallbackNotice: string;
  maxSteps: number;
  onStepProgress?: (progress: AgentStepProgress) => void;
}): Promise<AgenticChatTurnResult> {
  const lang = params.executorDeps.language;
  const offlineCalls = matchOfflineAgenticCalls(params.message, {
    isOwner: params.executorDeps.isOwner,
  });

  if (offlineCalls.length === 0) {
    const localReply = runLocalAssistantTurn(params.message, params.context);
    return {
      reply: localReply,
      provider: params.provider,
      mode: params.mode,
      model: params.model,
      usedFallback: true,
      fallbackReason: params.fallbackReason,
      fallbackNotice: params.fallbackNotice,
      pendingConfirmations: [],
    };
  }

  const undoBundle = createEmptyAgentUndoBundle();
  const receipts: AgentActionReceipt[] = [];
  const pendingConfirmations: AgentPendingConfirmation[] = [];
  let navigateRoute: AgentNavRoute | undefined;
  let mutated = false;

  for (let i = 0; i < offlineCalls.length; i += 1) {
    const call = offlineCalls[i];
    params.onStepProgress?.({
      step: 1,
      maxSteps: params.maxSteps,
      tool: call.tool,
      label: getAgentToolStepLabel(call.tool, lang),
    });
    const exec = await executeAgentToolCall(call, params.executorDeps, undoBundle);
    receipts.push(exec.receipt);
    if (exec.mutated) mutated = true;
    if (exec.pendingConfirmation) pendingConfirmations.push(exec.pendingConfirmation);
    if (exec.navigateRoute) navigateRoute = exec.navigateRoute;
  }

  if (mutated) {
    await params.executorDeps.syncNow();
  }

  const agentSummary = buildTurnSummary(receipts, navigateRoute);
  return {
    reply: {
      intent: 'agent_actions',
      message: buildCompactSummaryMessage(receipts, lang),
      drafts: [],
      ...(agentSummary ? { agentSummary } : {}),
      requiresConfirmation: pendingConfirmations.length > 0,
    },
    provider: params.provider,
    mode: params.mode,
    model: params.model,
    usedFallback: true,
    fallbackReason: params.fallbackReason,
    fallbackNotice: params.fallbackNotice,
    undoBundle: hasAgentUndoEntries(undoBundle) ? undoBundle : undefined,
    pendingConfirmations,
  };
}

/**
 * Multi-step ReAct orchestrator enabling Prumo AI Chat to inspect live SQLite state,
 * pull & align Pluggy (owner-only), categorize untagged transactions, configure
 * recurrences, manage tags/cards/goals/budgets/settings, gate deletes, and sync cloud.
 */
export async function runAgenticChatTurn(
  params: RunAgenticChatTurnParams,
): Promise<AgenticChatTurnResult> {
  const maxSteps = Math.max(
    1,
    Math.min(MAX_AGENT_STEPS, Math.floor(params.maxSteps ?? MAX_AGENT_STEPS)),
  );
  const lang = params.executorDeps.language;
  const undoBundle = createEmptyAgentUndoBundle();
  const receipts: AgentActionReceipt[] = [];
  const pendingConfirmations: AgentPendingConfirmation[] = [];
  const collectedSettingChanges: AiSettingChange[] = [];
  let navigateRoute: AgentNavRoute | undefined;
  let mutated = false;

  const baseHistory: AiChatHistoryItem[] = (params.history ?? []).slice(-6);
  let loopHistory: AiChatHistoryItem[] = [...baseHistory];

  let lastProvider: AiProviderId = params.config?.provider ?? 'google';
  let lastMode: AiConnectionMode = params.config?.mode ?? 'direct';
  let lastModel = params.config?.model ?? 'gemini-3.5-flash-lite';

  for (let step = 1; step <= maxSteps; step += 1) {
    const snap = await loadFreshLedgerSnapshot(params.executorDeps);
    const freshCtx = buildAssistantContextFromSnapshot(snap, params.executorDeps);
    const safe = computeSafeToSpendToday(freshCtx);
    const breakdown = computeSpendingBreakdown(freshCtx);

    const systemPrompt = buildAgentSystemPrompt({
      todayYmd: freshCtx.todayYmd ?? snap.todayYmd,
      language: lang,
      isOwner: params.executorDeps.isOwner,
      tagNames: snap.tags.map((t) => t.name),
      cardNames: snap.creditCards.map((c) => c.name),
      safeToSpendLine: `Safe: dailyTarget=${safe.dailyTarget.toFixed(2)}, spentToday=${safe.spentToday.toFixed(2)}, safeToday=${safe.safeToSpendToday.toFixed(2)}, safeTomorrow=${safe.safeToSpendTomorrow.toFixed(2)}, upcomingBills=${safe.upcomingBillsRemainingTotal.toFixed(2)}.`,
      monthSpendingLine: `Month ${breakdown.monthKey}: total=${breakdown.totalSpent.toFixed(2)}, prevMonth=${breakdown.previousMonthSpent.toFixed(2)}.`,
      bankSnapshotLine:
        params.executorDeps.isOwner && freshCtx.bankContext
          ? buildBankSnapshotPromptBlock(freshCtx.bankContext, Math.min(580, MAX_BANK_PROMPT_BLOCK_CHARS))
          : null,
    });

    const stepMessage =
      step === 1
        ? params.message
        : lang === 'en'
          ? 'Continue based on the tool observations above. Call more tools if needed or return {"mode":"final",...}.'
          : 'Continue com base nos resultados das ferramentas acima. Chame mais ferramentas se precisar ou retorne {"mode":"final",...}.';

    params.onStepProgress?.({
      step,
      maxSteps,
      label:
        step === 1
          ? lang === 'en' ? 'Thinking…' : 'Analisando…'
          : lang === 'en' ? `Finishing step ${step}…` : `Continuando (etapa ${step})…`,
    });

    const llmRes = await requestRawAiJsonTurn({
      systemPrompt,
      message: stepMessage,
      history: loopHistory,
      language: lang,
      config: params.config,
      fetchImpl: params.fetchImpl,
      timeoutMs: params.timeoutMs,
      retryDelayMs: params.retryDelayMs,
      accessToken: params.accessToken,
      supabaseUrl: params.supabaseUrl,
      supabaseAnonKey: params.supabaseAnonKey,
    });

    lastProvider = llmRes.provider;
    lastMode = llmRes.mode;
    lastModel = llmRes.model;

    if (!llmRes.ok) {
      if (step === 1) {
        return runOfflineAgenticFallback({
          message: params.message,
          context: freshCtx,
          executorDeps: params.executorDeps,
          provider: llmRes.provider,
          mode: llmRes.mode,
          model: llmRes.model,
          fallbackReason: llmRes.fallbackReason,
          fallbackNotice: llmRes.fallbackNotice,
          maxSteps,
          onStepProgress: params.onStepProgress,
        });
      }
      break;
    }

    const parsed = parseAgentModelOutput(llmRes.rawText, {
      isOwner: params.executorDeps.isOwner,
    });

    if (parsed.mode === 'legacy') {
      const legacyReply = parseAiChatStructuredResponse(llmRes.rawText, freshCtx);
      const agentSummary = buildTurnSummary(receipts, navigateRoute);
      if (mutated) await params.executorDeps.syncNow();
      return {
        reply: {
          ...legacyReply,
          ...(agentSummary ? { agentSummary } : {}),
        },
        provider: lastProvider,
        mode: lastMode,
        model: lastModel,
        usedFallback: false,
        undoBundle: hasAgentUndoEntries(undoBundle) ? undoBundle : undefined,
        pendingConfirmations,
      };
    }

    if (parsed.mode === 'tool_calls') {
      const calls: AgentToolCall[] = parsed.calls.slice(0, MAX_CALLS_PER_STEP);
      loopHistory = pushSlidingHistory(loopHistory, {
        role: 'assistant',
        content: JSON.stringify({
          mode: 'tool_calls',
          calls: calls.map((c) => ({ tool: c.tool })),
        }).slice(0, 1200),
      });

      const obsParts: string[] = [];
      for (const call of calls) {
        params.onStepProgress?.({
          step,
          maxSteps,
          tool: call.tool,
          label: getAgentToolStepLabel(call.tool, lang),
        });
        const exec = await executeAgentToolCall(call, params.executorDeps, undoBundle);
        receipts.push(exec.receipt);
        if (exec.mutated) mutated = true;
        if (exec.pendingConfirmation) pendingConfirmations.push(exec.pendingConfirmation);
        if (exec.navigateRoute) navigateRoute = exec.navigateRoute;
        if (exec.settingChanges && exec.settingChanges.length > 0) {
          collectedSettingChanges.push(...exec.settingChanges);
        }
        obsParts.push(compactToolResultForHistory(call.tool, exec.output));
      }

      // Append each observation cleanly (capped at 1,850 chars valid JSON)
      for (const obs of obsParts) {
        loopHistory = pushSlidingHistory(loopHistory, {
          role: 'user',
          content: obs,
        });
      }
      continue;
    }

    // parsed.mode === 'final'
    const finalSnap = await loadFreshLedgerSnapshot(params.executorDeps);
    const finalCtx = buildAssistantContextFromSnapshot(finalSnap, params.executorDeps);
    if (parsed.cards?.navigateRoute) {
      navigateRoute = parsed.cards.navigateRoute;
    }
    if (mutated) {
      await params.executorDeps.syncNow();
    }

    const agentSummary = buildTurnSummary(receipts, navigateRoute);
    const reply: AiAssistantReply = {
      intent: agentSummary ? 'agent_actions' : 'help',
      message: parsed.message || buildCompactSummaryMessage(receipts, lang),
      drafts: [],
      ...(agentSummary ? { agentSummary } : {}),
      ...(collectedSettingChanges.length > 0 ? { settingChanges: collectedSettingChanges } : {}),
      requiresConfirmation: pendingConfirmations.length > 0,
    };

    if (parsed.cards?.safeToSpend) {
      const freshSafe = computeSafeToSpendToday(finalCtx);
      reply.safeToSpend = freshSafe;
      reply.intent = agentSummary ? 'agent_actions' : 'safe_to_spend';
      if (typeof parsed.cards.simulateSpendToday === 'number') {
        reply.simulation = freshSafe.simulateTomorrowAfterSpend(parsed.cards.simulateSpendToday);
      }
    }
    if (parsed.cards?.spendingBreakdown) {
      reply.spendingBreakdown = computeSpendingBreakdown(
        finalCtx,
        parsed.cards.monthKey ?? undefined,
      );
      if (!agentSummary) reply.intent = 'spending_breakdown';
    }
    if (params.executorDeps.isOwner && parsed.cards?.bankSnapshot && finalCtx.bankContext) {
      reply.bankSnapshot = finalCtx.bankContext;
      reply.bankSnapshotFocus = parsed.cards.bankSnapshotFocus ?? 'overview';
      if (!agentSummary) reply.intent = 'bank_snapshot';
    }

    return {
      reply,
      provider: lastProvider,
      mode: lastMode,
      model: lastModel,
      usedFallback: false,
      undoBundle: hasAgentUndoEntries(undoBundle) ? undoBundle : undefined,
      pendingConfirmations,
    };
  }

  if (mutated) {
    await params.executorDeps.syncNow();
  }
  const agentSummary = buildTurnSummary(receipts, navigateRoute);
  return {
    reply: {
      intent: 'agent_actions',
      message: buildCompactSummaryMessage(receipts, lang),
      drafts: [],
      ...(agentSummary ? { agentSummary } : {}),
      ...(collectedSettingChanges.length > 0 ? { settingChanges: collectedSettingChanges } : {}),
      requiresConfirmation: pendingConfirmations.length > 0,
    },
    provider: lastProvider,
    mode: lastMode,
    model: lastModel,
    usedFallback: false,
    undoBundle: hasAgentUndoEntries(undoBundle) ? undoBundle : undefined,
    pendingConfirmations,
  };
}
