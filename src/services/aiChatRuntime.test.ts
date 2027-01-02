import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn().mockRejectedValue(new Error('mock')),
}));
vi.mock('expo-crypto', () => ({
  randomUUID: () => '11111111-2222-4333-8444-555555555555',
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async () => null),
    setItem: vi.fn(async () => {}),
    removeItem: vi.fn(async () => {}),
  },
}));
vi.mock('../lib/supabase', () => ({ supabase: null }));

import type { AgenticChatTurnResult, RunAgenticChatTurnParams } from './aiAgentLoop';
import {
  getActiveChatRun,
  getAiChatRuntimeSnapshot,
  getCompletedChatRunMeta,
  hasAnyActiveChatRun,
  registerAiChatScreenMounted,
  resetAiChatRuntimeForScopeChange,
  startBackgroundChatRun,
  storeCompletedChatRunMeta,
  subscribeAiChatRuntime,
} from './aiChatRuntime';
import { createEmptyAgentUndoBundle } from '../utils/aiAgentTools';

function makeDummyResult(message: string): AgenticChatTurnResult {
  const undoBundle = createEmptyAgentUndoBundle();
  undoBundle.createdTxIds.push('tx-1');
  return {
    reply: {
      intent: 'agent_actions',
      message,
      drafts: [],
      requiresConfirmation: false,
    },
    provider: 'google',
    mode: 'cloud_proxy',
    model: 'gemini-3.5-flash-lite',
    usedFallback: false,
    undoBundle,
    pendingConfirmations: [],
  };
}

describe('aiChatRuntime', () => {
  beforeEach(() => {
    resetAiChatRuntimeForScopeChange();
  });

  it('keeps running after the screen unmounts, emits live step progress, and invokes onComplete', async () => {
    const unregister = registerAiChatScreenMounted();
    let resolveTurn!: (r: AgenticChatTurnResult) => void;
    let capturedProgress: RunAgenticChatTurnParams['onStepProgress'];

    const onChange = vi.fn();
    const unsub = subscribeAiChatRuntime(onChange);
    const onComplete = vi.fn();

    const runPromise = startBackgroundChatRun({
      runId: 'run-1',
      conversationId: 'conv-1',
      scopeUserId: 'user-a',
      allowBankSnapshot: false,
      userMessageText: 'oi',
      turnParams: {
        message: 'oi',
        context: {} as never,
        executorDeps: {} as never,
      },
      runTurnImpl: async (params) => {
        capturedProgress = params.onStepProgress;
        return new Promise<AgenticChatTurnResult>((resolve) => {
          resolveTurn = resolve;
        });
      },
      onComplete,
    });

    expect(hasAnyActiveChatRun()).toBe(true);
    expect(getActiveChatRun('conv-1')?.runId).toBe('run-1');

    // Simulate switching away from /ai-chat
    unregister();

    capturedProgress?.({ step: 1, maxSteps: 6, label: 'Analisando…' });
    expect(getActiveChatRun('conv-1')?.stepLabel).toBe('Analisando…');
    expect(getAiChatRuntimeSnapshot().activeRuns).toHaveLength(1);

    resolveTurn(makeDummyResult('Tudo pronto!'));
    const completion = await runPromise;

    expect(completion.isStale).toBe(false);
    expect(completion.result?.reply.message).toBe('Tudo pronto!');
    expect(hasAnyActiveChatRun()).toBe(false);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls.length).toBeGreaterThanOrEqual(3);

    unsub();
  });

  it('invalidates in-flight runs and cached metadata on scope change (sign-out / user switch)', async () => {
    let resolveTurn!: (r: AgenticChatTurnResult) => void;
    const onComplete = vi.fn();

    storeCompletedChatRunMeta({
      assistantMsgId: 'msg-1',
      conversationId: 'conv-1',
      scopeUserId: 'user-a',
      pendingConfirmations: [],
      createdAt: Date.now(),
    });
    expect(getCompletedChatRunMeta('msg-1', 'user-a')).not.toBeNull();
    expect(getCompletedChatRunMeta('msg-1', 'user-b')).toBeNull();

    const runPromise = startBackgroundChatRun({
      runId: 'run-2',
      conversationId: 'conv-2',
      scopeUserId: 'user-a',
      allowBankSnapshot: false,
      userMessageText: 'teste',
      turnParams: {
        message: 'teste',
        context: {} as never,
        executorDeps: {} as never,
      },
      runTurnImpl: async () =>
        new Promise<AgenticChatTurnResult>((resolve) => {
          resolveTurn = resolve;
        }),
      onComplete,
    });

    resetAiChatRuntimeForScopeChange();
    expect(hasAnyActiveChatRun()).toBe(false);
    expect(getCompletedChatRunMeta('msg-1', 'user-a')).toBeNull();

    resolveTurn(makeDummyResult('stale'));
    const completion = await runPromise;
    expect(completion.isStale).toBe(true);
    expect(onComplete).not.toHaveBeenCalled();
  });
});
