import type {
  AgentPendingConfirmation,
  AgentStepProgress,
  AgentUndoBundle,
} from '../utils/aiAgentTools';
import type { AgenticChatTurnResult, RunAgenticChatTurnParams } from './aiAgentLoop';
import { runAgenticChatTurn } from './aiAgentLoop';

export interface ActiveChatRun {
  runId: string;
  conversationId: string;
  scopeUserId: string | null;
  allowBankSnapshot: boolean;
  startedAt: number;
  stepLabel: string | null;
  userMessageText: string;
}

export interface CompletedRunMeta {
  assistantMsgId: string;
  conversationId: string;
  scopeUserId: string | null;
  undoBundle?: AgentUndoBundle;
  pendingConfirmations: AgentPendingConfirmation[];
  createdAt: number;
}

export interface BackgroundRunCompletion {
  run: ActiveChatRun;
  result?: AgenticChatTurnResult;
  error?: unknown;
  isStale: boolean;
  handledByMountedScreen: boolean;
}

export interface StartBackgroundChatRunParams {
  runId: string;
  conversationId: string;
  scopeUserId: string | null;
  allowBankSnapshot: boolean;
  userMessageText: string;
  turnParams: Omit<RunAgenticChatTurnParams, 'onStepProgress'>;
  runTurnImpl?: (params: RunAgenticChatTurnParams) => Promise<AgenticChatTurnResult>;
  onComplete?: (completion: BackgroundRunCompletion) => boolean | void | Promise<boolean | void>;
}

const MAX_COMPLETED_META = 40;

type RuntimeSnapshot = {
  version: number;
  activeRuns: readonly ActiveChatRun[];
};

type Listener = () => void;

let version = 0;
let scopeEpoch = 0;
const activeRunsByConvId = new Map<string, ActiveChatRun>();
const runEpochByRunId = new Map<string, number>();
const completedMetaByMsgId = new Map<string, CompletedRunMeta>();
const listeners = new Set<Listener>();
let mountedScreenCount = 0;
let cachedSnapshot: RuntimeSnapshot = { version: 0, activeRuns: [] };

function emitChange(): void {
  version += 1;
  cachedSnapshot = {
    version,
    activeRuns: Array.from(activeRunsByConvId.values()),
  };
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore individual subscriber errors so runtime notifications never stall.
    }
  }
}

export function subscribeAiChatRuntime(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getAiChatRuntimeSnapshot(): RuntimeSnapshot {
  return cachedSnapshot;
}

export function registerAiChatScreenMounted(): () => void {
  mountedScreenCount += 1;
  return () => {
    mountedScreenCount = Math.max(0, mountedScreenCount - 1);
  };
}

export function isAiChatScreenMounted(): boolean {
  return mountedScreenCount > 0;
}

export function getActiveChatRun(conversationId: string | null | undefined): ActiveChatRun | null {
  if (!conversationId) return null;
  return activeRunsByConvId.get(conversationId) ?? null;
}

export function hasAnyActiveChatRun(): boolean {
  return activeRunsByConvId.size > 0;
}

export function storeCompletedChatRunMeta(meta: CompletedRunMeta): void {
  completedMetaByMsgId.set(meta.assistantMsgId, meta);
  if (completedMetaByMsgId.size > MAX_COMPLETED_META) {
    const oldestKey = completedMetaByMsgId.keys().next().value;
    if (typeof oldestKey === 'string') {
      completedMetaByMsgId.delete(oldestKey);
    }
  }
}

export function getCompletedChatRunMeta(
  assistantMsgId: string,
  scopeUserId: string | null,
): CompletedRunMeta | null {
  const entry = completedMetaByMsgId.get(assistantMsgId);
  if (!entry) return null;
  if (entry.scopeUserId !== scopeUserId) return null;
  return entry;
}

export function deleteCompletedChatRunMeta(assistantMsgId: string): void {
  completedMetaByMsgId.delete(assistantMsgId);
}

/**
 * Invalidate in-flight runs and cached undo/confirm state on user switch or sign-out.
 * Tab navigation does NOT call this — runs keep executing in the background.
 */
export function resetAiChatRuntimeForScopeChange(): void {
  scopeEpoch += 1;
  activeRunsByConvId.clear();
  runEpochByRunId.clear();
  completedMetaByMsgId.clear();
  emitChange();
}

/**
 * Launch an agentic Prumo AI turn that continues executing even if `/ai-chat` unmounts
 * when the user switches tabs or visits another route.
 */
export function startBackgroundChatRun(
  params: StartBackgroundChatRunParams,
): Promise<BackgroundRunCompletion> {
  const myEpoch = scopeEpoch;
  const run: ActiveChatRun = {
    runId: params.runId,
    conversationId: params.conversationId,
    scopeUserId: params.scopeUserId,
    allowBankSnapshot: params.allowBankSnapshot,
    startedAt: Date.now(),
    stepLabel: null,
    userMessageText: params.userMessageText,
  };

  activeRunsByConvId.set(run.conversationId, run);
  runEpochByRunId.set(run.runId, myEpoch);
  emitChange();

  const runner = params.runTurnImpl ?? runAgenticChatTurn;

  return (async (): Promise<BackgroundRunCompletion> => {
    let result: AgenticChatTurnResult | undefined;
    let error: unknown;

    try {
      result = await runner({
        ...params.turnParams,
        onStepProgress: (progress: AgentStepProgress) => {
          if (scopeEpoch !== myEpoch) return;
          const current = activeRunsByConvId.get(run.conversationId);
          if (!current || current.runId !== run.runId) return;
          activeRunsByConvId.set(run.conversationId, {
            ...current,
            stepLabel: progress.label,
          });
          emitChange();
        },
      });
    } catch (err) {
      error = err;
    }

    const isStale = scopeEpoch !== myEpoch;
    const current = activeRunsByConvId.get(run.conversationId);
    if (!isStale && current && current.runId === run.runId) {
      activeRunsByConvId.delete(run.conversationId);
    }
    runEpochByRunId.delete(run.runId);
    if (!isStale) {
      emitChange();
    }

    let handledByMountedScreen = false;
    if (!isStale && params.onComplete) {
      try {
        const res = await params.onComplete({
          run,
          result,
          error,
          isStale,
          handledByMountedScreen: false,
        });
        handledByMountedScreen = Boolean(res);
      } catch {
        // Completion persistence handles its own errors; never reject background task.
      }
    }

    return {
      run,
      result,
      error,
      isStale,
      handledByMountedScreen,
    };
  })();
}
