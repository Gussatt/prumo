import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type PressableStateCallbackType,
} from 'react-native';
import { format, subDays } from 'date-fns';
import * as Crypto from 'expo-crypto';
import { useRouter } from 'expo-router';
import {
  ArrowLeft,
  Check,
  History,
  RotateCcw,
  Send,
  SlidersHorizontal,
  SquarePen,
  X,
} from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AgentActionsCard } from '../src/components/AiChat/AgentActionsCard';
import { AiChatHistorySheet } from '../src/components/AiChat/AiChatHistorySheet';
import { PrumoAiAvatar } from '../src/components/ui/PrumoAiAvatar';
import { ResponsiveModal } from '../src/components/ui/ResponsiveModal';
import { showToast } from '../src/components/ui/ToastHost';
import {
  VividFeatureIcon,
  type VividFeatureIconName,
} from '../src/components/ui/VividFeatureIcon';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { useTheme, type ColorSchemeId, type Theme } from '../src/context/ThemeContext';
import type { Language } from '../src/context/translations';
import { db, nowIso, setConfigValue, useConfigValue } from '../src/db/db';
import {
  createQuickTransaction,
  softDeleteActiveTransactions,
} from '../src/hooks/useTransaction';
import {
  executeConfirmedAgentAction,
  undoAgentBundle,
  type AgentExecutorDeps,
  type AgentSettingsSnapshot,
} from '../src/services/aiAgentExecutor';
import {
  getAiChatRuntimeSnapshot,
  getCompletedChatRunMeta,
  registerAiChatScreenMounted,
  resetAiChatRuntimeForScopeChange,
  startBackgroundChatRun,
  storeCompletedChatRunMeta,
  subscribeAiChatRuntime,
} from '../src/services/aiChatRuntime';
import {
  DEFAULT_AI_PROVIDER_CONFIG,
  getDefaultModelForProvider,
  loadAiProviderConfigForSession,
  saveAiProviderConfig,
  validateCustomEndpointUrl,
  type AiChatHistoryItem,
  type AiConnectionMode,
  type AiProviderConfig,
  type AiProviderId,
} from '../src/services/aiProvider';
import {
  createEmptyAgentUndoBundle,
  hasAgentUndoEntries,
  isValidAgentNavRoute,
  OWNER_ONLY_AGENT_TOOLS,
  type AgentNavRoute,
  type AgentPendingConfirmation,
  type AgentUndoBundle,
} from '../src/utils/aiAgentTools';
import { COLOR_SCHEMES, useAppTheme, type AppColors } from '../src/styles/theme';
import {
  AI_CHAT_ACTIVE_ID_CONFIG_KEY,
  AI_CHAT_HISTORY_CONFIG_KEY,
  deriveConversationPreview,
  deriveConversationTitle,
  listActiveConversations,
  parseChatHistory,
  pruneChatHistory,
  renameConversation,
  restoreSafeToSpendSummary,
  softDeleteConversation,
  stripOwnerOnlyContent,
  toStoredSafeToSpendSummary,
  upsertConversation,
  type StoredAiReply,
  type StoredChatCardState,
  type StoredChatConversation,
  type StoredChatMessage,
  type StoredChatSettingState,
  type StoredSimPresetSelection,
} from '../src/utils/aiChatHistory';
import {
  buildChatHistoryRowSummary,
  maskChatMoneyText,
  type ChatRecencyBucket,
} from '../src/utils/aiChatHistoryUi';
import {
  simulateTomorrowAfterSpend,
  type AiAssistantContext,
  type AiAssistantReply,
  type AiSettingChange,
  type AiTransactionDraft,
  type AiTransactionType,
  type BillPaymentCandidate,
  type SafeToSpendSummary,
  type SpendingBreakdownSummary,
} from '../src/utils/aiFinanceAssistant';
import {
  compositeHex,
  ensureBadgeTextTone,
} from '../src/utils/color';
import {
  readCompactDaysPreference,
  setCompactDaysPreference,
} from '../src/utils/compactDaysBus';
import { parseDateKey, toDateKey, toLocalNoonIso } from '../src/utils/dateKey';
import { formatMonthShort, getDateLocale } from '../src/utils/format';
import { interpolate } from '../src/utils/interpolate';
import { isPluggyPassportOwner } from '../src/utils/pluggyAccess';
import {
  buildBankSnapshotSummary,
  parseAccountsSnapshotForAi,
  parsePortfolioSnapshotForAi,
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY,
  type AiBankSnapshotSummary,
  type BankSnapshotFocus,
} from '../src/utils/pluggyAiContext';
import {
  parseTagBudgetsConfig,
  serializeTagBudgetsConfig,
  TAG_BUDGETS_CONFIG_KEY,
} from '../src/utils/tagBudgets';
import {
  CONFIRMED_BILLS_CONFIG_KEY,
  makeBillConfirmationKey,
  parseConfirmedBillsConfig,
  serializeConfirmedBillsConfig,
} from '../src/utils/upcomingBills';

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

type SaveStatus = 'idle' | 'saved' | 'undone';

interface BillConfirmSnapshot {
  key: string;
  previousRaw: string;
  writtenRaw: string;
  hadKey: boolean;
  previousValue?: string;
}

interface CardSaveState {
  status: SaveStatus;
  savedIds: string[];
  billConfirm?: BillConfirmSnapshot;
  alreadyConfirmed?: boolean;
}

interface SettingApplySnapshot {
  prevTheme?: Theme;
  prevColorScheme?: ColorSchemeId;
  prevLanguage?: Language;
  prevPrivacy?: boolean;
  prevCompactDays?: boolean;
  prevDailyDivisor?: string;
  prevUserName?: string;
  prevTagBudgetsRaw?: string;
}

interface SettingCardState {
  status: 'applied' | 'undone';
  snapshot?: SettingApplySnapshot;
}

function getBillCandidateConfirmationKey(candidate: BillPaymentCandidate): string {
  return makeBillConfirmationKey({
    kind: candidate.kind,
    sourceId: candidate.kind === 'card_due' ? undefined : candidate.sourceBillId,
    cardId:
      candidate.kind === 'card_due'
        ? (candidate.draft.cardId ?? candidate.sourceBillId)
        : (candidate.draft.cardId ?? undefined),
    dueDateKey: candidate.dueDateKey,
  });
}

interface SimPresetSelection {
  key: '0' | '50' | '100' | 'max' | 'custom';
  amount: number;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  reply?: AiAssistantReply;
  fallbackNotice?: string;
  fallbackReason?: string;
  createdAt?: string;
}

const RECENCY_BUCKET_LABEL_KEYS: Record<ChatRecencyBucket, string> = {
  today: 'aiChatHist.bucket_today',
  yesterday: 'aiChatHist.bucket_yesterday',
  last7d: 'aiChatHist.bucket_last7d',
  older: 'aiChatHist.bucket_older',
};

const NEW_CHAT_ACTIVE_ID_SENTINEL = '__new__';

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function isValidHexColor(value: string | null | undefined): value is string {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim());
}

function maskMoneyInProse(text: string, hideBalances: boolean): string {
  return maskChatMoneyText(text, hideBalances);
}

function toStoredReply(
  reply: AiAssistantReply,
  allowBankSnapshot: boolean,
): StoredAiReply | undefined {
  if (!allowBankSnapshot && reply.intent === 'bank_snapshot') {
    return undefined;
  }
  const stored: StoredAiReply = {
    intent: reply.intent,
    message: reply.message,
    drafts: reply.drafts,
    requiresConfirmation: reply.requiresConfirmation,
  };
  const safeToSpend = toStoredSafeToSpendSummary(reply.safeToSpend);
  if (safeToSpend) stored.safeToSpend = safeToSpend;
  if (reply.spendingBreakdown) stored.spendingBreakdown = reply.spendingBreakdown;
  if (reply.billMatch) stored.billMatch = reply.billMatch;
  if (reply.simulation) stored.simulation = reply.simulation;
  if (reply.settingChanges && reply.settingChanges.length > 0) {
    stored.settingChanges = reply.settingChanges;
  }
  if (allowBankSnapshot) {
    if (reply.bankSnapshot) stored.bankSnapshot = reply.bankSnapshot;
    if (reply.bankSnapshotFocus) stored.bankSnapshotFocus = reply.bankSnapshotFocus;
  }
  if (reply.agentSummary) {
    const cleanReceipts = reply.agentSummary.receipts.filter(
      (r) => allowBankSnapshot || !OWNER_ONLY_AGENT_TOOLS.has(r.tool),
    );
    const cleanRoute =
      reply.agentSummary.navigateRoute &&
      isValidAgentNavRoute(reply.agentSummary.navigateRoute, allowBankSnapshot)
        ? reply.agentSummary.navigateRoute
        : undefined;
    if (cleanReceipts.length > 0 || cleanRoute) {
      stored.agentSummary = {
        receipts: cleanReceipts,
        ...(cleanRoute ? { navigateRoute: cleanRoute } : {}),
        hasMutations: cleanReceipts.some((r) => Boolean(r.mutated)),
      };
    }
  }
  return stored;
}

function toStoredMessage(
  msg: ChatMessage,
  allowBankSnapshot: boolean,
): StoredChatMessage | null {
  if (!allowBankSnapshot && msg.reply?.intent === 'bank_snapshot') {
    return null;
  }
  const stored: StoredChatMessage = {
    id: msg.id,
    role: msg.role,
    text: msg.text,
  };
  if (msg.reply) {
    const storedReply = toStoredReply(msg.reply, allowBankSnapshot);
    if (storedReply) stored.reply = storedReply;
  }
  if (msg.fallbackNotice) stored.fallbackNotice = msg.fallbackNotice;
  if (msg.fallbackReason) stored.fallbackReason = msg.fallbackReason;
  if (msg.createdAt) stored.createdAt = msg.createdAt;
  return stored;
}

function fromStoredReply(
  stored: StoredAiReply,
  allowBankSnapshot: boolean,
): AiAssistantReply {
  const reply: AiAssistantReply = {
    intent: stored.intent,
    message: stored.message,
    drafts: stored.drafts,
    requiresConfirmation: stored.requiresConfirmation,
  };
  const safeToSpend = restoreSafeToSpendSummary(stored.safeToSpend);
  if (safeToSpend) reply.safeToSpend = safeToSpend;
  if (stored.spendingBreakdown) reply.spendingBreakdown = stored.spendingBreakdown;
  if (stored.billMatch) reply.billMatch = stored.billMatch;
  if (stored.simulation) reply.simulation = stored.simulation;
  if (stored.settingChanges && stored.settingChanges.length > 0) {
    reply.settingChanges = stored.settingChanges;
  }
  if (allowBankSnapshot) {
    if (stored.bankSnapshot) reply.bankSnapshot = stored.bankSnapshot;
    if (stored.bankSnapshotFocus) reply.bankSnapshotFocus = stored.bankSnapshotFocus;
  }
  if (stored.agentSummary) {
    const cleanReceipts = stored.agentSummary.receipts.filter(
      (r) => allowBankSnapshot || !OWNER_ONLY_AGENT_TOOLS.has(r.tool),
    );
    const cleanRoute =
      stored.agentSummary.navigateRoute &&
      isValidAgentNavRoute(stored.agentSummary.navigateRoute, allowBankSnapshot)
        ? stored.agentSummary.navigateRoute
        : undefined;
    if (cleanReceipts.length > 0 || cleanRoute) {
      reply.agentSummary = {
        receipts: cleanReceipts,
        ...(cleanRoute ? { navigateRoute: cleanRoute } : {}),
        hasMutations: cleanReceipts.some((r) => Boolean(r.mutated)),
      };
    }
  }
  return reply;
}

function fromStoredMessage(
  stored: StoredChatMessage,
  allowBankSnapshot: boolean,
): ChatMessage | null {
  if (!allowBankSnapshot && stored.reply?.intent === 'bank_snapshot') {
    return null;
  }
  const msg: ChatMessage = {
    id: stored.id,
    role: stored.role,
    text: stored.text,
  };
  if (stored.reply) {
    msg.reply = fromStoredReply(stored.reply, allowBankSnapshot);
  }
  if (stored.fallbackNotice) msg.fallbackNotice = stored.fallbackNotice;
  if (stored.fallbackReason) msg.fallbackReason = stored.fallbackReason;
  if (stored.createdAt) msg.createdAt = stored.createdAt;
  return msg;
}

function toStoredCardStates(
  map: Record<string, CardSaveState>,
  allowedIds: ReadonlySet<string>,
): Record<string, StoredChatCardState> | undefined {
  const out: Record<string, StoredChatCardState> = {};
  let count = 0;
  for (const key of Object.keys(map)) {
    if (!allowedIds.has(key)) continue;
    const entry = map[key];
    if (!entry) continue;
    const stored: StoredChatCardState = {
      status: entry.status,
      savedIds: entry.savedIds.slice(),
    };
    if (entry.alreadyConfirmed) {
      stored.alreadyConfirmed = true;
    }
    out[key] = stored;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function toStoredSettingStates(
  map: Record<string, SettingCardState>,
  allowedIds: ReadonlySet<string>,
): Record<string, StoredChatSettingState> | undefined {
  const out: Record<string, StoredChatSettingState> = {};
  let count = 0;
  for (const key of Object.keys(map)) {
    if (!allowedIds.has(key)) continue;
    const entry = map[key];
    if (!entry) continue;
    out[key] = { status: entry.status };
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function filterRecordByIds<T>(
  map: Record<string, T> | undefined,
  allowedIds: ReadonlySet<string>,
): Record<string, T> | undefined {
  if (!map) return undefined;
  const out: Record<string, T> = {};
  let count = 0;
  for (const key of Object.keys(map)) {
    if (!allowedIds.has(key)) continue;
    out[key] = map[key];
    count += 1;
  }
  return count > 0 ? out : undefined;
}

function formatDraftDate(dateYmd: string, language: Language): string {
  const parsed = parseDateKey(dateYmd);
  if (Number.isNaN(parsed.getTime())) return dateYmd;
  if (language === 'pt') {
    return format(parsed, 'dd/MM/yyyy');
  }
  return format(parsed, 'MMM d, yyyy', { locale: getDateLocale(language) });
}

function formatShortDueDate(dateYmd: string, language: Language): string {
  const parsed = parseDateKey(dateYmd);
  if (Number.isNaN(parsed.getTime())) return dateYmd;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function getTypeAccent(type: AiTransactionType, colors: AppColors, isDark: boolean): string {
  switch (type) {
    case 'income':
      return isDark ? colors.greenDark : colors.green;
    case 'expense':
      return isDark ? colors.redDark : colors.red;
    case 'daily':
      return isDark ? colors.pinkDark : colors.pink;
    case 'savings':
      return isDark ? colors.lightGreenDark : colors.lightGreen;
    case 'credit':
      return isDark ? colors.purpleDark : colors.purple;
  }
}

async function persistDraftsToDb(
  drafts: readonly AiTransactionDraft[],
  userId: string | null,
): Promise<string[]> {
  const createdIds: string[] = [];
  try {
    for (const draft of drafts) {
      if (draft.isRecurring) {
        const parsedDate = parseDateKey(draft.date);
        if (Number.isNaN(parsedDate.getTime())) {
          throw new Error('Invalid draft date');
        }
        const amount = Number(draft.amount);
        if (!Number.isFinite(amount) || amount <= 0) {
          throw new Error('Invalid draft amount');
        }
        const newId = Crypto.randomUUID();
        const now = nowIso();
        const dateIso = toLocalNoonIso(parsedDate);
        const cardId = draft.type === 'credit' ? (draft.cardId || null) : null;
        await db.exec(
          `INSERT INTO transactions (
             id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
             recurring_frequency, recurring_indefinite, recurring_count,
             installment_group_id, installment_index, installment_total,
             updated_at, deleted_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, NULL, NULL, NULL, NULL, ?, NULL)`,
          [
            newId,
            userId,
            amount,
            draft.type,
            dateIso,
            draft.description.trim(),
            draft.tagId || null,
            cardId,
            draft.recurringFrequency ?? 'monthly',
            now,
          ],
        );
        createdIds.push(newId);
      } else {
        const ids = await createQuickTransaction({
          amount: draft.amount,
          description: draft.description,
          dateYmd: draft.date,
          type: draft.type,
          tagId: draft.tagId,
          cardId: draft.cardId,
          installments: draft.installments,
        });
        createdIds.push(...ids);
      }
    }
    return createdIds;
  } catch (err) {
    if (createdIds.length > 0) {
      await softDeleteActiveTransactions(createdIds).catch(() => {});
    }
    throw err;
  }
}

export default function AiChatScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { colors, isDark } = useAppTheme();
  const { theme, colorScheme, setTheme, setColorScheme } = useTheme();
  const { language, setLanguage, t } = useLanguage();
  const { hideBalances, setHideBalances, formatMoney } = usePrivacy();
  const { user, syncNow } = useAuth();
  const {
    saldosTransactions,
    tags,
    tagKeywords,
    creditCards,
    budgetCategories,
    dailyAllowance,
    futureBalances9,
  } = useFinanceData();

  const isOwner = useMemo(() => isPluggyPassportOwner(user), [user]);
  const rawDailyDivisor = useConfigValue('daily_divisor', '30');
  const rawUserName = useConfigValue('user_name', '');
  const rawTagBudgets = useConfigValue(TAG_BUDGETS_CONFIG_KEY, '{}');
  const rawPluggyAccounts = useConfigValue(
    isOwner ? PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY : '__pluggy_disabled_accounts__',
    '',
  );
  const rawPluggyPortfolio = useConfigValue(
    isOwner ? PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY : '__pluggy_disabled_portfolio__',
    '',
  );
  const tagBudgetsByTagId = useMemo(
    () => parseTagBudgetsConfig(rawTagBudgets),
    [rawTagBudgets],
  );

  const rawConfirmedBills = useConfigValue(CONFIRMED_BILLS_CONFIG_KEY, '{}');
  const confirmedBills = useMemo(
    () => parseConfirmedBillsConfig(rawConfirmedBills),
    [rawConfirmedBills],
  );
  const rawConfirmedBillsRef = useRef<string>(rawConfirmedBills);
  const confirmedBillsRef = useRef<Record<string, string>>(confirmedBills);
  const latestDbRawConfirmedBillsRef = useRef<string>(rawConfirmedBills);
  const latestDbConfirmedBillsRef = useRef<Record<string, string>>(confirmedBills);
  const pendingBillConfirmOpsRef = useRef(0);
  const billConfirmQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    latestDbRawConfirmedBillsRef.current = rawConfirmedBills;
    latestDbConfirmedBillsRef.current = confirmedBills;
    if (pendingBillConfirmOpsRef.current === 0) {
      rawConfirmedBillsRef.current = rawConfirmedBills;
      confirmedBillsRef.current = confirmedBills;
    }
  }, [rawConfirmedBills, confirmedBills]);

  const rawChatHistory = useConfigValue(AI_CHAT_HISTORY_CONFIG_KEY, '[]');

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [saveStateByMsgId, setSaveStateByMsgId] = useState<Record<string, CardSaveState>>({});
  const [settingStateByMsgId, setSettingStateByMsgId] = useState<Record<string, SettingCardState>>({});
  const [agentActionStateByMsgId, setAgentActionStateByMsgId] = useState<
    Record<string, 'applied' | 'undone'>
  >({});
  const [pendingConfirmationsByMsgId, setPendingConfirmationsByMsgId] = useState<
    Record<string, AgentPendingConfirmation[]>
  >({});
  const [busyMsgIds, setBusyMsgIds] = useState<Record<string, boolean>>({});
  const [simSelectionByMsgId, setSimSelectionByMsgId] = useState<
    Record<string, SimPresetSelection>
  >({});
  const [selectedBillIdByMsgId, setSelectedBillIdByMsgId] = useState<Record<string, string>>({});
  const [saveToastClearance, setSaveToastClearance] = useState(false);

  const [conversations, setConversations] = useState<StoredChatConversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);

  const runtimeSnapshot = useSyncExternalStore(
    subscribeAiChatRuntime,
    getAiChatRuntimeSnapshot,
    getAiChatRuntimeSnapshot,
  );
  const activeRun = useMemo(
    () =>
      activeConversationId
        ? runtimeSnapshot.activeRuns.find((r) => r.conversationId === activeConversationId) ?? null
        : null,
    [runtimeSnapshot.activeRuns, activeConversationId],
  );
  const isSending = Boolean(activeRun);
  const liveStepLabel = activeRun?.stepLabel ?? null;

  const [providerConfig, setProviderConfig] = useState<AiProviderConfig>(
    DEFAULT_AI_PROVIDER_CONFIG,
  );
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [draftMode, setDraftMode] = useState<AiConnectionMode>(DEFAULT_AI_PROVIDER_CONFIG.mode);
  const [draftProvider, setDraftProvider] = useState<AiProviderId>(
    DEFAULT_AI_PROVIDER_CONFIG.provider,
  );
  const [draftModel, setDraftModel] = useState(DEFAULT_AI_PROVIDER_CONFIG.model);
  const [draftApiKey, setDraftApiKey] = useState('');
  const [draftCustomEndpoint, setDraftCustomEndpoint] = useState('');
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [isSavingSettings, setIsSavingSettings] = useState(false);

  const mountedRef = useRef(true);
  const chatEpochRef = useRef(0);
  const sendInFlightRef = useRef(false);
  const actionBusyRef = useRef<Set<string>>(new Set());
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const saveStateByMsgIdRef = useRef<Record<string, CardSaveState>>(saveStateByMsgId);
  const settingStateByMsgIdRef = useRef<Record<string, SettingCardState>>(settingStateByMsgId);
  const agentUndoByMsgIdRef = useRef<Record<string, AgentUndoBundle>>({});
  const simSelectionByMsgIdRef = useRef<Record<string, SimPresetSelection>>(simSelectionByMsgId);
  const selectedBillIdByMsgIdRef = useRef<Record<string, string>>(selectedBillIdByMsgId);
  const conversationsRef = useRef<StoredChatConversation[]>(conversations);
  const activeConversationIdRef = useRef<string | null>(activeConversationId);
  const historyHydratedRef = useRef(false);
  const historyScopeUserIdRef = useRef<string | null>(user?.id ?? null);
  const historyScopeOwnerRef = useRef<boolean>(isOwner);
  const hydrationGenRef = useRef(0);
  const lastWrittenHistoryRawRef = useRef<string | null>(null);
  const recentWrittenHistoryRawsRef = useRef<string[]>([]);
  const inFlightHistoryRawsRef = useRef<Map<string, number>>(new Map());
  const foreignConfigRowRef = useRef(false);
  const lastWrittenActiveIdRef = useRef<string | null>(null);
  const historyWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const prevMsgCountRef = useRef(0);
  const pendingToastScrollRef = useRef(false);
  const shouldStickToBottomRef = useRef(true);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const saveToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    saveStateByMsgIdRef.current = saveStateByMsgId;
  }, [saveStateByMsgId]);

  useEffect(() => {
    settingStateByMsgIdRef.current = settingStateByMsgId;
  }, [settingStateByMsgId]);

  useEffect(() => {
    simSelectionByMsgIdRef.current = simSelectionByMsgId;
  }, [simSelectionByMsgId]);

  useEffect(() => {
    selectedBillIdByMsgIdRef.current = selectedBillIdByMsgId;
  }, [selectedBillIdByMsgId]);

  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  useEffect(() => {
    activeConversationIdRef.current = activeConversationId;
  }, [activeConversationId]);

  useEffect(() => {
    mountedRef.current = true;
    const unregister = registerAiChatScreenMounted();
    return () => {
      mountedRef.current = false;
      unregister();
      if (scrollTimerRef.current !== null) {
        clearTimeout(scrollTimerRef.current);
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
      if (saveToastTimerRef.current !== null) {
        clearTimeout(saveToastTimerRef.current);
      }
    };
  }, []);

  const isAuthenticated = Boolean(user?.id);
  useEffect(() => {
    let cancelled = false;
    loadAiProviderConfigForSession({ isAuthenticated })
      .then((cfg) => {
        if (!cancelled && mountedRef.current) {
          setProviderConfig(cfg);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated]);

  const isCompact = width < 360;
  const successColor = isDark ? colors.greenDark : colors.green;
  const dangerColor = isDark ? colors.redDark : colors.red;
  const warningColor = isDark ? colors.pinkDark : colors.pink;

  const bankContext = useMemo<AiBankSnapshotSummary | null>(() => {
    if (!isOwner) return null;
    const accountsSnap = parseAccountsSnapshotForAi(rawPluggyAccounts);
    const portfolioSnap = parsePortfolioSnapshotForAi(rawPluggyPortfolio);
    if (!accountsSnap && !portfolioSnap) return null;
    const projected =
      futureBalances9.length > 0 && Number.isFinite(futureBalances9[0])
        ? futureBalances9[0]
        : undefined;
    return buildBankSnapshotSummary(accountsSnap, portfolioSnap, projected);
  }, [isOwner, rawPluggyAccounts, rawPluggyPortfolio, futureBalances9]);

  const assistantContext = useMemo<AiAssistantContext>(
    () => ({
      transactions: saldosTransactions,
      tags,
      tagKeywords,
      creditCards,
      budgetCategories,
      tagBudgetsByTagId,
      dailyTarget: dailyAllowance > 0 ? dailyAllowance : undefined,
      todayYmd: toDateKey(new Date()),
      language,
      confirmedBillKeys: confirmedBills,
      bankContext,
    }),
    [
      saldosTransactions,
      tags,
      tagKeywords,
      creditCards,
      budgetCategories,
      tagBudgetsByTagId,
      dailyAllowance,
      language,
      confirmedBills,
      bankContext,
    ],
  );

  const starterPrompts = useMemo<Array<{ icon: VividFeatureIconName; text: string }>>(
    () => [
      ...(isOwner
        ? [{ icon: 'pluggy' as const, text: t('aiAgent.starter_pluggy_sync') }]
        : []),
      { icon: 'quick_log', text: t('aiAgent.starter_categorize') },
      { icon: 'bill_check', text: t('aiAgent.starter_recurring') },
      { icon: 'onboarding', text: t('aiAgent.starter_onboarding') },
      { icon: 'safe_spend', text: t('aiChat.starter_safe_to_spend') },
      { icon: 'breakdown', text: t('aiChat.starter_breakdown') },
      ...(isOwner && bankContext
        ? [{ icon: 'pluggy' as const, text: t('pluggy_ai.starter_banks') }]
        : []),
      { icon: isDark ? 'theme_light' : 'theme_dark', text: t('aiChat.starter_setting') },
    ],
    [t, isDark, isOwner, bankContext],
  );

  const activeProviderLabel = useMemo(() => {
    if (providerConfig.mode === 'offline' || providerConfig.provider === 'offline') {
      return t('aiChat.badge_offline');
    }
    const effectiveMode: AiConnectionMode =
      !isAuthenticated && providerConfig.mode === 'cloud_proxy' ? 'direct' : providerConfig.mode;
    if (effectiveMode === 'direct') {
      if (providerConfig.provider !== 'custom' && !providerConfig.apiKey.trim()) {
        return t('aichat_fix_badge_offline_no_key');
      }
      if (providerConfig.provider === 'custom' && !providerConfig.customEndpoint.trim()) {
        return t('aichat_fix_badge_offline_no_endpoint');
      }
    }
    const providerTitle =
      providerConfig.provider === 'google'
        ? 'Gemini'
        : providerConfig.provider === 'openai'
          ? 'OpenAI'
          : providerConfig.provider === 'anthropic'
            ? 'Anthropic'
            : 'Custom';
    const modeLabel =
      effectiveMode === 'cloud_proxy' ? t('aiChat.badge_cloud') : t('aiChat.badge_direct');
    return `${providerTitle} · ${modeLabel}`;
  }, [providerConfig, isAuthenticated, t]);

  const handleBack = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  }, [router]);

  const openHistorySheet = useCallback(() => {
    Keyboard.dismiss();
    setIsSettingsOpen(false);
    setIsHistoryOpen(true);
  }, []);

  const openSettingsModal = useCallback(() => {
    Keyboard.dismiss();
    setIsHistoryOpen(false);
    setDraftMode(
      !isAuthenticated && providerConfig.mode === 'cloud_proxy' ? 'direct' : providerConfig.mode,
    );
    setDraftProvider(providerConfig.provider);
    setDraftModel(providerConfig.model);
    setDraftApiKey(providerConfig.apiKey);
    setDraftCustomEndpoint(providerConfig.customEndpoint);
    setSettingsError(null);
    setIsSettingsOpen(true);
  }, [providerConfig, isAuthenticated]);

  const handleSelectDraftMode = useCallback(
    (nextMode: AiConnectionMode) => {
      setDraftMode(nextMode);
      setSettingsError(null);
      if (nextMode === 'offline') {
        setDraftProvider('offline');
        setDraftModel(getDefaultModelForProvider('offline'));
        setDraftApiKey('');
      } else if (
        draftProvider === 'offline' ||
        (nextMode === 'cloud_proxy' && draftProvider === 'custom')
      ) {
        setDraftProvider('google');
        setDraftModel(getDefaultModelForProvider('google'));
        setDraftApiKey(providerConfig.provider === 'google' ? providerConfig.apiKey : '');
      }
    },
    [draftProvider, providerConfig.provider, providerConfig.apiKey],
  );

  const handleSelectDraftProvider = useCallback(
    (nextProvider: AiProviderId) => {
      const changed = nextProvider !== draftProvider;
      setDraftProvider(nextProvider);
      setSettingsError(null);
      setDraftModel(getDefaultModelForProvider(nextProvider));
      if (changed) {
        setDraftApiKey('');
      }
      if (nextProvider === 'offline') {
        setDraftMode('offline');
      } else if (nextProvider === 'custom' && draftMode !== 'direct') {
        setDraftMode('direct');
      } else if (draftMode === 'offline') {
        setDraftMode('direct');
      }
    },
    [draftMode, draftProvider],
  );

  const handleSaveSettings = useCallback(async () => {
    if (isSavingSettings) return;
    const isOffline = draftMode === 'offline' || draftProvider === 'offline';
    const effectiveMode: AiConnectionMode = isOffline
      ? 'offline'
      : !isAuthenticated && draftMode === 'cloud_proxy'
        ? 'direct'
        : draftMode;
    if (!isOffline && effectiveMode === 'direct' && draftProvider === 'custom') {
      const check = validateCustomEndpointUrl(draftCustomEndpoint);
      if (!check.valid) {
        setSettingsError(t('aiChat.invalid_custom_url'));
        return;
      }
    }

    setIsSavingSettings(true);
    setSettingsError(null);
    try {
      const effectiveProvider: AiProviderId = isOffline ? 'offline' : draftProvider;
      const effectiveApiKey = isOffline ? '' : draftApiKey.trim();
      const saved = await saveAiProviderConfig({
        mode: effectiveMode,
        provider: effectiveProvider,
        model: draftModel.trim() || getDefaultModelForProvider(effectiveProvider),
        apiKey: effectiveApiKey,
        customEndpoint:
          !isOffline && effectiveMode === 'direct' && effectiveProvider === 'custom'
            ? draftCustomEndpoint.trim()
            : '',
      });
      if (!mountedRef.current) return;
      setProviderConfig(saved);
      setIsSettingsOpen(false);
      showToast({ message: t('aiChat.settings_saved_toast') });
    } catch {
      if (!mountedRef.current) return;
      setSettingsError(t('aiChat.settings_save_error'));
    } finally {
      if (mountedRef.current) {
        setIsSavingSettings(false);
      }
    }
  }, [
    isSavingSettings,
    draftMode,
    draftProvider,
    draftModel,
    draftApiKey,
    draftCustomEndpoint,
    isAuthenticated,
    t,
  ]);

  const handleClearApiKey = useCallback(async () => {
    if (isSavingSettings) return;
    const clearingSavedProvider =
      draftProvider === providerConfig.provider && Boolean(providerConfig.apiKey);
    if (!clearingSavedProvider) {
      setDraftApiKey('');
      setSettingsError(null);
      return;
    }

    setIsSavingSettings(true);
    setSettingsError(null);
    try {
      const saved = await saveAiProviderConfig({ apiKey: '' });
      if (!mountedRef.current) return;
      setProviderConfig(saved);
      setDraftApiKey('');
      showToast({ message: t('aiChat.key_cleared_toast') });
    } catch {
      if (!mountedRef.current) return;
      setSettingsError(t('aiChat.settings_save_error'));
    } finally {
      if (mountedRef.current) {
        setIsSavingSettings(false);
      }
    }
  }, [isSavingSettings, draftProvider, providerConfig.provider, providerConfig.apiKey, t]);

  const scrollListToBottom = useCallback((animated: boolean) => {
    const list = listRef.current;
    if (!list) return;
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined' && window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }
      type WebScrollNode = {
        scrollHeight?: number;
        scrollTop?: number;
      };
      const nativeRef = (
        list as unknown as { getNativeScrollRef?: () => WebScrollNode | undefined }
      ).getNativeScrollRef?.();
      const node = (list.getScrollableNode?.() ?? nativeRef) as WebScrollNode | undefined;
      if (node && typeof node.scrollHeight === 'number') {
        node.scrollTop = node.scrollHeight;
        return;
      }
    }
    if (contentHeightRef.current > 0 && viewportHeightRef.current > 0) {
      const targetOffset = Math.max(0, contentHeightRef.current - viewportHeightRef.current);
      list.scrollToOffset({ offset: targetOffset, animated });
      return;
    }
    list.scrollToEnd({ animated });
  }, []);

  const triggerSaveToastClearance = useCallback(
    (msgId: string) => {
      setSaveToastClearance(true);
      if (saveToastTimerRef.current !== null) {
        clearTimeout(saveToastTimerRef.current);
      }
      saveToastTimerRef.current = setTimeout(() => {
        saveToastTimerRef.current = null;
        if (mountedRef.current) {
          setSaveToastClearance(false);
        }
      }, 5200);
      if (messagesRef.current[messagesRef.current.length - 1]?.id === msgId) {
        pendingToastScrollRef.current = true;
        shouldStickToBottomRef.current = true;
        if (scrollTimerRef.current !== null) {
          clearTimeout(scrollTimerRef.current);
        }
        if (scrollRafRef.current !== null) {
          cancelAnimationFrame(scrollRafRef.current);
        }
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = requestAnimationFrame(() => {
            scrollRafRef.current = null;
            if (mountedRef.current && saveToastTimerRef.current !== null) {
              scrollListToBottom(false);
            }
          });
        });
        scrollTimerRef.current = setTimeout(() => {
          scrollTimerRef.current = null;
          if (mountedRef.current && saveToastTimerRef.current !== null) {
            pendingToastScrollRef.current = false;
            scrollListToBottom(false);
          }
        }, 160);
      }
    },
    [scrollListToBottom],
  );

  useEffect(() => {
    if (saveToastClearance && pendingToastScrollRef.current) {
      scrollListToBottom(false);
    }
  }, [saveToastClearance, scrollListToBottom]);

  const resetChatViewport = useCallback(() => {
    chatEpochRef.current += 1;
    sendInFlightRef.current = false;
    shouldStickToBottomRef.current = true;
    contentHeightRef.current = 0;
    setMessages([]);
    messagesRef.current = [];
    setSaveStateByMsgId({});
    saveStateByMsgIdRef.current = {};
    setSettingStateByMsgId({});
    settingStateByMsgIdRef.current = {};
    setAgentActionStateByMsgId({});
    setPendingConfirmationsByMsgId({});
    agentUndoByMsgIdRef.current = {};
    setBusyMsgIds({});
    setSimSelectionByMsgId({});
    simSelectionByMsgIdRef.current = {};
    setSelectedBillIdByMsgId({});
    selectedBillIdByMsgIdRef.current = {};
    setActiveConversationId(null);
    activeConversationIdRef.current = null;
    setSaveToastClearance(false);
    pendingToastScrollRef.current = false;
    if (scrollTimerRef.current !== null) {
      clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    if (saveToastTimerRef.current !== null) {
      clearTimeout(saveToastTimerRef.current);
      saveToastTimerRef.current = null;
    }
    prevMsgCountRef.current = 0;
  }, []);

  const persistActiveId = useCallback(
    (nextId: string, scopeUserId?: string | null) => {
      const effectiveUserId = scopeUserId !== undefined ? scopeUserId : (user?.id ?? null);
      if (historyScopeUserIdRef.current !== effectiveUserId) return;
      lastWrittenActiveIdRef.current = nextId;
      void setConfigValue(AI_CHAT_ACTIVE_ID_CONFIG_KEY, nextId, effectiveUserId).catch(() => {});
    },
    [user?.id],
  );

  const persistHistory = useCallback(
    (
      nextConversations: StoredChatConversation[],
      opts?: { sync?: boolean; scopeUserId?: string | null; allowBankSnapshot?: boolean },
    ): Promise<void> => {
      const effectiveUserId =
        opts?.scopeUserId !== undefined ? opts.scopeUserId : (user?.id ?? null);
      if (
        !historyHydratedRef.current ||
        historyScopeUserIdRef.current !== effectiveUserId
      ) {
        return Promise.resolve();
      }
      const allowBankSnapshot =
        (opts?.allowBankSnapshot !== undefined ? opts.allowBankSnapshot : isOwner) &&
        historyScopeOwnerRef.current;
      const pruned = pruneChatHistory(nextConversations, { allowBankSnapshot });
      const serialized = JSON.stringify(pruned);

      conversationsRef.current = pruned;
      setConversations(pruned);

      foreignConfigRowRef.current = false;
      lastWrittenHistoryRawRef.current = serialized;
      const recent = recentWrittenHistoryRawsRef.current;
      recent.push(serialized);
      if (recent.length > 24) {
        recent.splice(0, recent.length - 24);
      }
      const inFlight = inFlightHistoryRawsRef.current;
      inFlight.set(serialized, (inFlight.get(serialized) ?? 0) + 1);

      const shouldSync = Boolean(opts?.sync && user);
      const writePromise = historyWriteQueueRef.current
        .then(async () => {
          if (
            historyScopeUserIdRef.current !== effectiveUserId ||
            (allowBankSnapshot && !historyScopeOwnerRef.current)
          ) {
            return;
          }
          await setConfigValue(AI_CHAT_HISTORY_CONFIG_KEY, serialized, effectiveUserId);
          if (
            shouldSync &&
            historyScopeUserIdRef.current === effectiveUserId &&
            !(allowBankSnapshot && !historyScopeOwnerRef.current)
          ) {
            void Promise.resolve(syncNow()).catch(() => {});
          }
        })
        .catch(() => {})
        .finally(() => {
          const remaining = (inFlight.get(serialized) ?? 1) - 1;
          if (remaining <= 0) {
            inFlight.delete(serialized);
          } else {
            inFlight.set(serialized, remaining);
          }
        });
      historyWriteQueueRef.current = writePromise;
      return writePromise;
    },
    [user, isOwner, syncNow],
  );

  const persistConversationSnapshot = useCallback(
    (
      targetConvId: string,
      opts?: {
        messages?: readonly ChatMessage[];
        cardStates?: Record<string, CardSaveState>;
        settingStates?: Record<string, SettingCardState>;
        simPresets?: Record<string, SimPresetSelection>;
        selectedBillIds?: Record<string, string>;
        sync?: boolean;
        scopeUserId?: string | null;
        allowBankSnapshot?: boolean;
      },
    ): Promise<void> => {
      const effectiveUserId =
        opts?.scopeUserId !== undefined ? opts.scopeUserId : (user?.id ?? null);
      if (
        !historyHydratedRef.current ||
        historyScopeUserIdRef.current !== effectiveUserId
      ) {
        return Promise.resolve();
      }
      const allowBankSnapshot =
        (opts?.allowBankSnapshot !== undefined ? opts.allowBankSnapshot : isOwner) &&
        historyScopeOwnerRef.current;
      const liveMessages = opts?.messages ?? messagesRef.current;
      const liveCardStates = opts?.cardStates ?? saveStateByMsgIdRef.current;
      const liveSettingStates = opts?.settingStates ?? settingStateByMsgIdRef.current;
      const liveSimPresets = opts?.simPresets ?? simSelectionByMsgIdRef.current;
      const liveSelectedBillIds = opts?.selectedBillIds ?? selectedBillIdByMsgIdRef.current;

      const storedMessages: StoredChatMessage[] = [];
      for (const msg of liveMessages) {
        const converted = toStoredMessage(msg, allowBankSnapshot);
        if (converted) storedMessages.push(converted);
      }

      const allowedIds = new Set(storedMessages.map((m) => m.id));
      const existing = conversationsRef.current.find(
        (c) => c.id === targetConvId && !c.deletedAt,
      );
      const now = nowIso();
      const preserveCustomTitle =
        existing?.customTitle === true && existing.title.trim().length > 0;
      const title = preserveCustomTitle
        ? existing.title
        : deriveConversationTitle(storedMessages) || existing?.title || '';

      const storedCardStates = toStoredCardStates(liveCardStates, allowedIds);
      const storedSettingStates = toStoredSettingStates(liveSettingStates, allowedIds);
      const storedSimPresets = filterRecordByIds(
        liveSimPresets as Record<string, StoredSimPresetSelection>,
        allowedIds,
      );
      const storedSelectedBillIds = filterRecordByIds(liveSelectedBillIds, allowedIds);

      const record: StoredChatConversation = {
        id: targetConvId,
        title,
        preview: deriveConversationPreview(storedMessages),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        messageCount: storedMessages.length,
        messages: storedMessages,
      };
      if (preserveCustomTitle) {
        record.customTitle = true;
      }
      if (storedCardStates) record.cardStates = storedCardStates;
      if (storedSettingStates) record.settingStates = storedSettingStates;
      if (storedSimPresets) record.simPresets = storedSimPresets;
      if (storedSelectedBillIds) record.selectedBillIdByMsgId = storedSelectedBillIds;

      const next = upsertConversation(conversationsRef.current, record, { allowBankSnapshot });
      return persistHistory(next, {
        sync: opts?.sync ?? false,
        scopeUserId: effectiveUserId,
        allowBankSnapshot,
      });
    },
    [user?.id, isOwner, persistHistory],
  );
  const persistConversationSnapshotRef = useRef(persistConversationSnapshot);
  useEffect(() => {
    persistConversationSnapshotRef.current = persistConversationSnapshot;
  }, [persistConversationSnapshot]);

  const applyConversationToViewport = useCallback(
    (conv: StoredChatConversation, allowBankSnapshot: boolean) => {
      chatEpochRef.current += 1;
      sendInFlightRef.current = false;
      shouldStickToBottomRef.current = true;
      setBusyMsgIds({});
      setSaveToastClearance(false);
      pendingToastScrollRef.current = false;
      if (scrollTimerRef.current !== null) {
        clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
      if (saveToastTimerRef.current !== null) {
        clearTimeout(saveToastTimerRef.current);
        saveToastTimerRef.current = null;
      }

      const nextMessages: ChatMessage[] = [];
      for (const storedMsg of conv.messages) {
        const liveMsg = fromStoredMessage(storedMsg, allowBankSnapshot);
        if (liveMsg) nextMessages.push(liveMsg);
      }
      const allowedIds = new Set(nextMessages.map((m) => m.id));

      const restoredUndo: Record<string, AgentUndoBundle> = {};
      const restoredActionStates: Record<string, 'applied' | 'undone'> = {};
      const restoredPending: Record<string, AgentPendingConfirmation[]> = {};
      for (const m of nextMessages) {
        const meta = getCompletedChatRunMeta(m.id, historyScopeUserIdRef.current);
        if (!meta) continue;
        if (meta.undoBundle && hasAgentUndoEntries(meta.undoBundle)) {
          restoredUndo[m.id] = meta.undoBundle;
          restoredActionStates[m.id] = 'applied';
        }
        if (meta.pendingConfirmations.length > 0) {
          restoredPending[m.id] = meta.pendingConfirmations;
        }
      }
      agentUndoByMsgIdRef.current = restoredUndo;
      setAgentActionStateByMsgId(restoredActionStates);
      setPendingConfirmationsByMsgId(restoredPending);

      const nextCardStates: Record<string, CardSaveState> = {};
      if (conv.cardStates) {
        for (const msgId of Object.keys(conv.cardStates)) {
          if (!allowedIds.has(msgId)) continue;
          const entry = conv.cardStates[msgId];
          if (!entry) continue;
          nextCardStates[msgId] = {
            status: entry.status,
            savedIds: entry.savedIds.slice(),
            ...(entry.alreadyConfirmed ? { alreadyConfirmed: true } : {}),
          };
        }
      }

      const nextSettingStates: Record<string, SettingCardState> = {};
      if (conv.settingStates) {
        for (const msgId of Object.keys(conv.settingStates)) {
          if (!allowedIds.has(msgId)) continue;
          const entry = conv.settingStates[msgId];
          if (!entry) continue;
          // Intentionally omit snapshot on reload; Undo button only shows when live snapshot exists.
          nextSettingStates[msgId] = { status: entry.status };
        }
      }

      const nextSimPresets: Record<string, SimPresetSelection> = {};
      if (conv.simPresets) {
        for (const msgId of Object.keys(conv.simPresets)) {
          if (!allowedIds.has(msgId)) continue;
          const entry = conv.simPresets[msgId];
          if (!entry) continue;
          nextSimPresets[msgId] = { key: entry.key, amount: entry.amount };
        }
      }

      const nextSelectedBillIds: Record<string, string> = {};
      if (conv.selectedBillIdByMsgId) {
        for (const msgId of Object.keys(conv.selectedBillIdByMsgId)) {
          if (!allowedIds.has(msgId)) continue;
          const billId = conv.selectedBillIdByMsgId[msgId];
          if (typeof billId === 'string' && billId) {
            nextSelectedBillIds[msgId] = billId;
          }
        }
      }

      messagesRef.current = nextMessages;
      prevMsgCountRef.current = nextMessages.length;
      setMessages(nextMessages);

      saveStateByMsgIdRef.current = nextCardStates;
      setSaveStateByMsgId(nextCardStates);

      settingStateByMsgIdRef.current = nextSettingStates;
      setSettingStateByMsgId(nextSettingStates);

      simSelectionByMsgIdRef.current = nextSimPresets;
      setSimSelectionByMsgId(nextSimPresets);

      selectedBillIdByMsgIdRef.current = nextSelectedBillIds;
      setSelectedBillIdByMsgId(nextSelectedBillIds);

      activeConversationIdRef.current = conv.id;
      setActiveConversationId(conv.id);

      scrollTimerRef.current = setTimeout(() => {
        scrollTimerRef.current = null;
        if (mountedRef.current) {
          scrollListToBottom(false);
        }
      }, 80);
    },
    [scrollListToBottom],
  );

  const prevUserIdRef = useRef<string | null>(user?.id ?? null);
  const prevIsOwnerRef = useRef<boolean>(isOwner);

  // Explicit async hydration on mount, user switch, or owner-role transition.
  // Never writes before hydration completes to avoid clobbering synced history.
  useEffect(() => {
    const nextUserId = user?.id ?? null;
    const scopeIsOwner = isOwner;
    const userChanged = prevUserIdRef.current !== nextUserId;
    const ownerLost = prevIsOwnerRef.current && !scopeIsOwner;

    if (userChanged || ownerLost) {
      resetAiChatRuntimeForScopeChange();
      resetChatViewport();
      setIsHistoryOpen(false);
      lastWrittenHistoryRawRef.current = null;
      recentWrittenHistoryRawsRef.current = [];
      inFlightHistoryRawsRef.current.clear();
      lastWrittenActiveIdRef.current = null;
      if (userChanged) {
        foreignConfigRowRef.current = false;
        conversationsRef.current = [];
        setConversations([]);
      } else if (ownerLost) {
        const stripped = pruneChatHistory(conversationsRef.current, {
          allowBankSnapshot: false,
        });
        conversationsRef.current = stripped;
        setConversations(stripped);
      }
    }

    prevUserIdRef.current = nextUserId;
    prevIsOwnerRef.current = scopeIsOwner;
    historyScopeUserIdRef.current = nextUserId;
    historyScopeOwnerRef.current = scopeIsOwner;
    historyHydratedRef.current = false;
    const gen = ++hydrationGenRef.current;

    void (async () => {
      try {
        const rows = await db.query<{ key: string; value: string; userId?: string | null }>(
          'SELECT key, value, user_id FROM config WHERE key IN (?, ?) AND deleted_at IS NULL',
          [AI_CHAT_HISTORY_CONFIG_KEY, AI_CHAT_ACTIVE_ID_CONFIG_KEY],
        );
        if (
          !mountedRef.current ||
          gen !== hydrationGenRef.current ||
          historyScopeUserIdRef.current !== nextUserId
        ) {
          return;
        }

        let historyRaw: string | null = null;
        let activeIdRaw: string | null = null;
        let isForeignHistoryRow = false;
        for (const row of rows) {
          const rowOwnerMismatch = Boolean(nextUserId && row.userId && row.userId !== nextUserId);
          if (row.key === AI_CHAT_HISTORY_CONFIG_KEY) {
            if (rowOwnerMismatch) {
              isForeignHistoryRow = true;
            } else {
              historyRaw = row.value;
            }
          } else if (row.key === AI_CHAT_ACTIVE_ID_CONFIG_KEY && !rowOwnerMismatch) {
            activeIdRaw = row.value;
          }
        }

        foreignConfigRowRef.current = isForeignHistoryRow;
        lastWrittenHistoryRawRef.current = isForeignHistoryRow ? '[]' : (historyRaw ?? '[]');
        lastWrittenActiveIdRef.current = activeIdRaw ?? '';

        const parsed = isForeignHistoryRow
          ? []
          : parseChatHistory(historyRaw, { allowBankSnapshot: scopeIsOwner });
        const activeList = listActiveConversations(parsed, { allowBankSnapshot: scopeIsOwner }).filter(
          (c) => c.messageCount > 0,
        );

        conversationsRef.current = parsed;
        setConversations(parsed);
        historyHydratedRef.current = true;

        if (messagesRef.current.length > 0 && activeConversationIdRef.current) {
          // Flush any message sent before async hydration completed into the hydrated store.
          persistConversationSnapshotRef.current(activeConversationIdRef.current, {
            sync: !sendInFlightRef.current,
            scopeUserId: nextUserId,
            allowBankSnapshot: scopeIsOwner,
          });
        } else if (messagesRef.current.length === 0 && !sendInFlightRef.current) {
          const trimmedActiveId = (activeIdRaw ?? '').trim();
          if (trimmedActiveId !== NEW_CHAT_ACTIVE_ID_SENTINEL) {
            const target =
              (trimmedActiveId ? activeList.find((c) => c.id === trimmedActiveId) : undefined) ??
              activeList[0] ??
              null;
            if (target) {
              applyConversationToViewport(target, scopeIsOwner);
            }
          }
        }
      } catch {
        if (
          mountedRef.current &&
          gen === hydrationGenRef.current &&
          historyScopeUserIdRef.current === nextUserId
        ) {
          historyHydratedRef.current = true;
        }
      }
    })();
  }, [user?.id, isOwner, resetChatViewport, applyConversationToViewport]);

  // Apply external updates (e.g. cloud sync pull) while ignoring echoes of our own writes.
  useEffect(() => {
    if (!historyHydratedRef.current) return;
    if (foreignConfigRowRef.current) return;
    const scopeUserId = user?.id ?? null;
    if (historyScopeUserIdRef.current !== scopeUserId) return;
    if (
      lastWrittenHistoryRawRef.current !== null &&
      rawChatHistory === lastWrittenHistoryRawRef.current
    ) {
      return;
    }
    if (
      inFlightHistoryRawsRef.current.has(rawChatHistory) ||
      recentWrittenHistoryRawsRef.current.includes(rawChatHistory)
    ) {
      return;
    }

    const parsed = parseChatHistory(rawChatHistory, { allowBankSnapshot: isOwner });
    conversationsRef.current = parsed;
    setConversations(parsed);

    const currentActiveId = activeConversationIdRef.current;
    if (currentActiveId) {
      const activeList = listActiveConversations(parsed, { allowBankSnapshot: isOwner }).filter(
        (c) => c.messageCount > 0,
      );
      const matching = activeList.find((c) => c.id === currentActiveId);
      if (!matching) {
        // Active conversation was soft-deleted remotely; reset gracefully without writing a tombstone back.
        resetChatViewport();
      }
    }
  }, [rawChatHistory, user?.id, isOwner, resetChatViewport]);

  const activeConversations = useMemo(
    () =>
      listActiveConversations(conversations, { allowBankSnapshot: isOwner }).filter(
        (c) => c.messageCount > 0,
      ),
    [conversations, isOwner],
  );

  const recentConversationRows = useMemo(() => {
    const fallbackTitle = t('aiChatHist.untitled');
    return activeConversations.slice(0, 3).map((conv) =>
      buildChatHistoryRowSummary(conv, { hideBalances, fallbackTitle }),
    );
  }, [activeConversations, hideBalances, t]);

  const handleStartNewChat = useCallback(() => {
    Keyboard.dismiss();
    setIsHistoryOpen(false);
    resetChatViewport();
    persistActiveId(NEW_CHAT_ACTIVE_ID_SENTINEL);
  }, [resetChatViewport, persistActiveId]);

  const handleSelectConversation = useCallback(
    (id: string) => {
      Keyboard.dismiss();
      const target = listActiveConversations(conversationsRef.current, {
        allowBankSnapshot: isOwner,
      }).find((c) => c.id === id && c.messageCount > 0);
      setIsHistoryOpen(false);
      if (!target) return;
      if (activeConversationIdRef.current === target.id && messagesRef.current.length > 0) {
        return;
      }
      applyConversationToViewport(target, isOwner);
      persistActiveId(target.id);
    },
    [isOwner, applyConversationToViewport, persistActiveId],
  );

  const handleRenameConversation = useCallback(
    (id: string, nextTitle: string) => {
      const updated = renameConversation(conversationsRef.current, id, nextTitle, nowIso());
      persistHistory(updated, { sync: true });
    },
    [persistHistory],
  );

  const handleDeleteConversation = useCallback(
    (id: string) => {
      const deleteScopeUserId = user?.id ?? null;
      const deleteIsOwner = isOwner;
      const snapshotConv = conversationsRef.current.find((c) => c.id === id && !c.deletedAt);
      if (!snapshotConv) return;

      const wasActive = activeConversationIdRef.current === id;
      const safeTitle = maskChatMoneyText(
        snapshotConv.title.trim() || t('aiChatHist.untitled'),
        hideBalances,
      );
      const deleteNow = nowIso();
      const afterDelete = softDeleteConversation(conversationsRef.current, id, deleteNow);
      const tombstone = afterDelete.find((c) => c.id === id);
      const tombstoneMs = tombstone
        ? Math.max(
            Date.parse(tombstone.updatedAt) || 0,
            Date.parse(tombstone.deletedAt ?? '') || 0,
            Date.now(),
          )
        : Date.now();

      // Close sheet so the Undo toast is visible immediately above the chat screen.
      setIsHistoryOpen(false);
      persistHistory(afterDelete, {
        sync: true,
        scopeUserId: deleteScopeUserId,
        allowBankSnapshot: deleteIsOwner,
      });
      if (wasActive) {
        resetChatViewport();
        persistActiveId('', deleteScopeUserId);
      }

      showToast({
        message: interpolate(t('aiChatHist.deleted_toast'), { title: safeTitle }),
        durationMs: 6000,
        actionLabel: t('aiChatHist.undo'),
        onAction: () => {
          if (
            !mountedRef.current ||
            !historyHydratedRef.current ||
            historyScopeUserIdRef.current !== deleteScopeUserId
          ) {
            return;
          }
          const effectiveAllowBankSnapshot = deleteIsOwner && historyScopeOwnerRef.current;
          const baseConv = effectiveAllowBankSnapshot
            ? snapshotConv
            : stripOwnerOnlyContent(snapshotConv);
          if (baseConv.messageCount === 0) {
            return;
          }
          const liveEntry = conversationsRef.current.find((c) => c.id === id);
          const liveEntryMs = liveEntry
            ? Math.max(
                Date.parse(liveEntry.updatedAt) || 0,
                Date.parse(liveEntry.deletedAt ?? '') || 0,
              )
            : 0;
          const restoreMs = Math.min(
            Math.max(tombstoneMs + 1, liveEntryMs + 1, Date.now()),
            8_640_000_000_000_000,
          );
          const restoreIso = new Date(restoreMs).toISOString();
          const restoredConv: StoredChatConversation = {
            ...baseConv,
            deletedAt: undefined,
            updatedAt: restoreIso,
          };
          const restoredList = upsertConversation(conversationsRef.current, restoredConv, {
            allowBankSnapshot: effectiveAllowBankSnapshot,
          });
          persistHistory(restoredList, {
            sync: true,
            scopeUserId: deleteScopeUserId,
            allowBankSnapshot: effectiveAllowBankSnapshot,
          });
          if (wasActive) {
            applyConversationToViewport(restoredConv, effectiveAllowBankSnapshot);
            persistActiveId(restoredConv.id, deleteScopeUserId);
          }
        },
      });
    },
    [
      user?.id,
      isOwner,
      hideBalances,
      persistHistory,
      persistActiveId,
      resetChatViewport,
      applyConversationToViewport,
      t,
    ],
  );

  const handleSelectSimPreset = useCallback(
    (msgId: string, selection: SimPresetSelection) => {
      const next = {
        ...simSelectionByMsgIdRef.current,
        [msgId]: selection,
      };
      simSelectionByMsgIdRef.current = next;
      setSimSelectionByMsgId(next);
      const targetConvId = activeConversationIdRef.current;
      if (targetConvId) {
        persistConversationSnapshot(targetConvId, { simPresets: next, sync: false });
      }
    },
    [persistConversationSnapshot],
  );

  const handleSelectBillCandidate = useCallback(
    (msgId: string, candidateId: string) => {
      const next = {
        ...selectedBillIdByMsgIdRef.current,
        [msgId]: candidateId,
      };
      selectedBillIdByMsgIdRef.current = next;
      setSelectedBillIdByMsgId(next);
      const targetConvId = activeConversationIdRef.current;
      if (targetConvId) {
        persistConversationSnapshot(targetConvId, { selectedBillIds: next, sync: false });
      }
    },
    [persistConversationSnapshot],
  );

  const applySettingChanges = useCallback(
    async (
      msgId: string,
      changes: readonly AiSettingChange[],
      targetConvId: string | null,
      requestEpoch: number,
    ) => {
      if (changes.length === 0) return;
      const snapshot: SettingApplySnapshot = {};
      let needsDbSync = false;
      let nextBudgetsMap: Record<string, number> | null = null;

      for (const ch of changes) {
        switch (ch.key) {
          case 'theme':
            if (snapshot.prevTheme === undefined) snapshot.prevTheme = theme;
            setTheme(ch.value);
            break;
          case 'colorScheme':
            if (snapshot.prevColorScheme === undefined) snapshot.prevColorScheme = colorScheme;
            setColorScheme(ch.value);
            break;
          case 'language':
            if (snapshot.prevLanguage === undefined) snapshot.prevLanguage = language;
            setLanguage(ch.value);
            break;
          case 'privacy':
            if (snapshot.prevPrivacy === undefined) snapshot.prevPrivacy = hideBalances;
            setHideBalances(ch.value);
            break;
          case 'compactDays':
            if (snapshot.prevCompactDays === undefined) {
              snapshot.prevCompactDays = await readCompactDaysPreference();
            }
            setCompactDaysPreference(ch.value);
            break;
          case 'dailyDivisor':
            if (snapshot.prevDailyDivisor === undefined) snapshot.prevDailyDivisor = rawDailyDivisor;
            await setConfigValue('daily_divisor', String(ch.value), user?.id ?? null);
            needsDbSync = true;
            break;
          case 'userName':
            if (snapshot.prevUserName === undefined) snapshot.prevUserName = rawUserName;
            await setConfigValue('user_name', ch.value, user?.id ?? null);
            needsDbSync = true;
            break;
          case 'tagBudget':
            if (snapshot.prevTagBudgetsRaw === undefined) {
              snapshot.prevTagBudgetsRaw = rawTagBudgets;
            }
            if (nextBudgetsMap === null) {
              nextBudgetsMap = { ...parseTagBudgetsConfig(rawTagBudgets) };
            }
            nextBudgetsMap[ch.tagId] = ch.limit;
            needsDbSync = true;
            break;
        }
      }

      if (nextBudgetsMap !== null) {
        await setConfigValue(
          TAG_BUDGETS_CONFIG_KEY,
          serializeTagBudgetsConfig(nextBudgetsMap),
          user?.id ?? null,
        );
      }

      if (mountedRef.current && chatEpochRef.current === requestEpoch) {
        const nextSettingStates: Record<string, SettingCardState> = {
          ...settingStateByMsgIdRef.current,
          [msgId]: { status: 'applied', snapshot },
        };
        settingStateByMsgIdRef.current = nextSettingStates;
        setSettingStateByMsgId(nextSettingStates);
        if (targetConvId && activeConversationIdRef.current === targetConvId) {
          await persistConversationSnapshot(targetConvId, {
            settingStates: nextSettingStates,
            sync: false,
          });
        }
      }

      if (needsDbSync && user) {
        void syncNow();
      }

      showToast({ message: t('aiChat.setting_applied_toast') });
    },
    [
      theme,
      colorScheme,
      language,
      hideBalances,
      rawDailyDivisor,
      rawUserName,
      rawTagBudgets,
      user,
      syncNow,
      setTheme,
      setColorScheme,
      setLanguage,
      setHideBalances,
      persistConversationSnapshot,
      t,
    ],
  );

  const handleUndoSettings = useCallback(
    async (msgId: string) => {
      const entry = settingStateByMsgIdRef.current[msgId];
      if (!entry || entry.status !== 'applied' || !entry.snapshot) return;
      const snap = entry.snapshot;
      const requestEpoch = chatEpochRef.current;
      const targetConvId = activeConversationIdRef.current;
      let needsDbSync = false;

      if (snap.prevTheme !== undefined) setTheme(snap.prevTheme);
      if (snap.prevColorScheme !== undefined) setColorScheme(snap.prevColorScheme);
      if (snap.prevLanguage !== undefined) setLanguage(snap.prevLanguage);
      if (snap.prevPrivacy !== undefined) setHideBalances(snap.prevPrivacy);
      if (snap.prevCompactDays !== undefined) setCompactDaysPreference(snap.prevCompactDays);
      if (snap.prevDailyDivisor !== undefined) {
        await setConfigValue('daily_divisor', snap.prevDailyDivisor, user?.id ?? null);
        needsDbSync = true;
      }
      if (snap.prevUserName !== undefined) {
        await setConfigValue('user_name', snap.prevUserName, user?.id ?? null);
        needsDbSync = true;
      }
      if (snap.prevTagBudgetsRaw !== undefined) {
        await setConfigValue(TAG_BUDGETS_CONFIG_KEY, snap.prevTagBudgetsRaw, user?.id ?? null);
        needsDbSync = true;
      }
      if (mountedRef.current && chatEpochRef.current === requestEpoch) {
        const nextSettingStates: Record<string, SettingCardState> = {
          ...settingStateByMsgIdRef.current,
          [msgId]: { ...entry, status: 'undone' },
        };
        settingStateByMsgIdRef.current = nextSettingStates;
        setSettingStateByMsgId(nextSettingStates);
        if (targetConvId && activeConversationIdRef.current === targetConvId) {
          await persistConversationSnapshot(targetConvId, {
            settingStates: nextSettingStates,
            sync: false,
          });
        }
      }
      if (needsDbSync && user) {
        void syncNow();
      }
      showToast({ message: t('aiChat.setting_undone_toast') });
    },
    [
      setTheme,
      setColorScheme,
      setLanguage,
      setHideBalances,
      user,
      syncNow,
      persistConversationSnapshot,
      t,
    ],
  );

  const compactDaysRef = useRef(false);
  useEffect(() => {
    void readCompactDaysPreference()
      .then((val) => {
        compactDaysRef.current = Boolean(val);
      })
      .catch(() => {});
  }, []);

  const agentExecutorDeps = useMemo<AgentExecutorDeps>(
    () => ({
      userId: user?.id ?? null,
      isOwner,
      language,
      todayYmd: toDateKey(new Date()),
      getSettings: (): AgentSettingsSnapshot => ({
        theme,
        colorScheme,
        language,
        hideBalances,
        compactDays: compactDaysRef.current,
      }),
      applySettings: async (changes) => {
        if (changes.theme) setTheme(changes.theme);
        if (changes.colorScheme) setColorScheme(changes.colorScheme);
        if (changes.language) setLanguage(changes.language);
        if (typeof changes.hideBalances === 'boolean') setHideBalances(changes.hideBalances);
        if (typeof changes.compactDays === 'boolean') {
          compactDaysRef.current = changes.compactDays;
          setCompactDaysPreference(changes.compactDays);
        }
      },
      syncNow: async () => {
        if (user) {
          await syncNow();
        }
      },
    }),
    [
      user,
      isOwner,
      language,
      theme,
      colorScheme,
      hideBalances,
      setTheme,
      setColorScheme,
      setLanguage,
      setHideBalances,
      syncNow,
    ],
  );

  const handleUndoAgentActions = useCallback(
    async (msgId: string) => {
      const bundle = agentUndoByMsgIdRef.current[msgId];
      if (!bundle || actionBusyRef.current.has(msgId)) return;
      actionBusyRef.current.add(msgId);
      setBusyMsgIds((prev) => ({ ...prev, [msgId]: true }));
      try {
        await undoAgentBundle(bundle, agentExecutorDeps);
        if (mountedRef.current) {
          setAgentActionStateByMsgId((prev) => ({ ...prev, [msgId]: 'undone' }));
          showToast({ message: t('aiAgent.undone_toast') });
        }
      } catch {
        if (mountedRef.current) {
          showToast({ message: t('aiAgent.error_toast') });
        }
      } finally {
        actionBusyRef.current.delete(msgId);
        if (mountedRef.current) {
          setBusyMsgIds((prev) => ({ ...prev, [msgId]: false }));
        }
      }
    },
    [agentExecutorDeps, t],
  );

  const handleConfirmAgentAction = useCallback(
    async (msgId: string, confirmation: AgentPendingConfirmation) => {
      if (actionBusyRef.current.has(msgId)) return;
      actionBusyRef.current.add(msgId);
      setBusyMsgIds((prev) => ({ ...prev, [msgId]: true }));
      try {
        const bundle = agentUndoByMsgIdRef.current[msgId] ?? createEmptyAgentUndoBundle();
        const res = await executeConfirmedAgentAction(confirmation, agentExecutorDeps, bundle);
        agentUndoByMsgIdRef.current[msgId] = bundle;
        if (mountedRef.current) {
          setPendingConfirmationsByMsgId((prev) => ({
            ...prev,
            [msgId]: (prev[msgId] ?? []).filter((c) => c.id !== confirmation.id),
          }));
          if (res.ok) {
            setAgentActionStateByMsgId((prev) => ({ ...prev, [msgId]: 'applied' }));
            showToast({ message: t('aiAgent.confirmed_toast') });
          } else {
            showToast({ message: t('aiAgent.error_toast') });
          }
        }
      } catch {
        if (mountedRef.current) {
          showToast({ message: t('aiAgent.error_toast') });
        }
      } finally {
        actionBusyRef.current.delete(msgId);
        if (mountedRef.current) {
          setBusyMsgIds((prev) => ({ ...prev, [msgId]: false }));
        }
      }
    },
    [agentExecutorDeps, t],
  );

  const handleCancelAgentConfirmation = useCallback((msgId: string, confirmationId: string) => {
    setPendingConfirmationsByMsgId((prev) => ({
      ...prev,
      [msgId]: (prev[msgId] ?? []).filter((c) => c.id !== confirmationId),
    }));
  }, []);

  const handleAgentNavigate = useCallback(
    (route: AgentNavRoute) => {
      if (!isValidAgentNavRoute(route, isOwner)) return;
      router.push(route as never);
    },
    [isOwner, router],
  );

  const handleSendMessage = useCallback(
    async (overrideText?: string) => {
      const raw = overrideText !== undefined ? overrideText : inputText;
      const trimmed = raw.trim();
      if (!trimmed || sendInFlightRef.current || isSending) return;

      const requestEpoch = chatEpochRef.current;
      const scopeUserId = user?.id ?? null;
      const scopeIsOwner = isOwner;
      let targetConvId = activeConversationIdRef.current;
      if (!targetConvId) {
        targetConvId = Crypto.randomUUID();
        activeConversationIdRef.current = targetConvId;
        setActiveConversationId(targetConvId);
        persistActiveId(targetConvId, scopeUserId);
      }

      sendInFlightRef.current = true;
      shouldStickToBottomRef.current = true;
      if (overrideText === undefined) {
        setInputText('');
      }

      const userMsg: ChatMessage = {
        id: `user-${Crypto.randomUUID()}`,
        role: 'user',
        text: trimmed,
        createdAt: nowIso(),
      };

      const prevMessages = messagesRef.current;
      const historySnapshot: AiChatHistoryItem[] = prevMessages
        .filter(
          (m) => scopeIsOwner || (m.reply?.intent !== 'bank_snapshot' && !m.reply?.bankSnapshot),
        )
        .slice(-10)
        .map((m) => ({
          role: m.role,
          content: m.text,
        }));

      const withUserMessages = [...prevMessages, userMsg];
      messagesRef.current = withUserMessages;
      setMessages(withUserMessages);
      void persistConversationSnapshot(targetConvId, {
        messages: withUserMessages,
        sync: false,
        scopeUserId,
        allowBankSnapshot: scopeIsOwner,
      });

      if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current);
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = requestAnimationFrame(() => {
          scrollRafRef.current = null;
          if (mountedRef.current) scrollListToBottom(false);
        });
      });

      const runId = `run-${Crypto.randomUUID()}`;
      const finishErrorLabel = t('aiChat.send_error');
      const bgDoneToastLabel = t('aiChat.bg_done_toast');
      const capturedUser = user;
      const capturedSyncNow = syncNow;

      void startBackgroundChatRun({
        runId,
        conversationId: targetConvId,
        scopeUserId,
        allowBankSnapshot: scopeIsOwner,
        userMessageText: trimmed,
        turnParams: {
          message: trimmed,
          history: historySnapshot,
          context: assistantContext,
          executorDeps: agentExecutorDeps,
        },
        onComplete: async ({ result, error, isStale }) => {
          if (chatEpochRef.current === requestEpoch) {
            sendInFlightRef.current = false;
          }
          if (isStale) return false;

          const assistantId = `assistant-${Crypto.randomUUID()}`;
          let assistantMsg: ChatMessage;
          let undoBundle: AgentUndoBundle | undefined;
          let pendingConfirmations: AgentPendingConfirmation[] = [];

          if (result && !error) {
            undoBundle =
              result.undoBundle && hasAgentUndoEntries(result.undoBundle)
                ? result.undoBundle
                : undefined;
            pendingConfirmations = result.pendingConfirmations;
            storeCompletedChatRunMeta({
              assistantMsgId: assistantId,
              conversationId: targetConvId,
              scopeUserId,
              undoBundle,
              pendingConfirmations,
              createdAt: Date.now(),
            });
            assistantMsg = {
              id: assistantId,
              role: 'assistant',
              text: result.reply.message,
              reply: result.reply,
              fallbackNotice: result.usedFallback ? result.fallbackNotice : undefined,
              fallbackReason: result.usedFallback ? result.fallbackReason : undefined,
              createdAt: nowIso(),
            };
          } else {
            assistantMsg = {
              id: assistantId,
              role: 'assistant',
              text: finishErrorLabel,
              createdAt: nowIso(),
            };
          }

          const viewingSameThread =
            mountedRef.current &&
            historyScopeUserIdRef.current === scopeUserId &&
            activeConversationIdRef.current === targetConvId &&
            chatEpochRef.current === requestEpoch;

          if (viewingSameThread) {
            if (undoBundle) {
              agentUndoByMsgIdRef.current[assistantId] = undoBundle;
              setAgentActionStateByMsgId((prev) => ({ ...prev, [assistantId]: 'applied' }));
            }
            if (pendingConfirmations.length > 0) {
              setPendingConfirmationsByMsgId((prev) => ({
                ...prev,
                [assistantId]: pendingConfirmations,
              }));
            }

            const withAssistantMessages = [...messagesRef.current, assistantMsg];
            messagesRef.current = withAssistantMessages;
            setMessages(withAssistantMessages);
            void persistConversationSnapshot(targetConvId, {
              messages: withAssistantMessages,
              sync: true,
              scopeUserId,
              allowBankSnapshot: scopeIsOwner,
            });

            if (
              result?.reply.intent === 'change_setting' &&
              result.reply.settingChanges &&
              result.reply.settingChanges.length > 0
            ) {
              void applySettingChanges(
                assistantId,
                result.reply.settingChanges,
                targetConvId,
                requestEpoch,
              );
            }
            return true;
          }

          // Background path: screen unmounted or switched to another conversation.
          // Read fresh history directly from SQLite and append without clobbering other threads.
          try {
            const rows = await db.query<{ value: string; userId?: string | null }>(
              'SELECT value, user_id FROM config WHERE key = ? AND deleted_at IS NULL LIMIT 1',
              [AI_CHAT_HISTORY_CONFIG_KEY],
            );
            const existingRaw = rows[0]?.value ?? '[]';
            const parsed = parseChatHistory(existingRaw, { allowBankSnapshot: scopeIsOwner });
            const existingConv = parsed.find((c) => c.id === targetConvId && !c.deletedAt);
            const storedReply = toStoredMessage(assistantMsg, scopeIsOwner);
            if (storedReply) {
              const baseMsgs = existingConv?.messages ?? [];
              const mergedMsgs = baseMsgs.some((m) => m.id === storedReply.id)
                ? baseMsgs
                : [...baseMsgs, storedReply];
              const tsNow = nowIso();
              const record: StoredChatConversation = {
                id: targetConvId,
                title:
                  existingConv?.customTitle && existingConv.title.trim()
                    ? existingConv.title
                    : deriveConversationTitle(mergedMsgs) || existingConv?.title || '',
                preview: deriveConversationPreview(mergedMsgs),
                createdAt: existingConv?.createdAt ?? tsNow,
                updatedAt: tsNow,
                messageCount: mergedMsgs.length,
                messages: mergedMsgs,
                ...(existingConv?.customTitle ? { customTitle: true } : {}),
                ...(existingConv?.cardStates ? { cardStates: existingConv.cardStates } : {}),
                ...(existingConv?.settingStates ? { settingStates: existingConv.settingStates } : {}),
                ...(existingConv?.simPresets ? { simPresets: existingConv.simPresets } : {}),
                ...(existingConv?.selectedBillIdByMsgId
                  ? { selectedBillIdByMsgId: existingConv.selectedBillIdByMsgId }
                  : {}),
              };
              const nextHistory = pruneChatHistory(
                upsertConversation(parsed, record, { allowBankSnapshot: scopeIsOwner }),
                { allowBankSnapshot: scopeIsOwner },
              );
              const serialized = JSON.stringify(nextHistory);
              await setConfigValue(AI_CHAT_HISTORY_CONFIG_KEY, serialized, scopeUserId);
              if (capturedUser) {
                void Promise.resolve(capturedSyncNow()).catch(() => {});
              }
              if (mountedRef.current && historyScopeUserIdRef.current === scopeUserId) {
                conversationsRef.current = nextHistory;
                setConversations(nextHistory);
              }
            }
          } catch {
            // Best-effort background persistence.
          }
          showToast({ message: bgDoneToastLabel });
          return false;
        },
      });
    },
    [
      inputText,
      isSending,
      user,
      isOwner,
      assistantContext,
      agentExecutorDeps,
      applySettingChanges,
      persistActiveId,
      persistConversationSnapshot,
      scrollListToBottom,
      syncNow,
      t,
    ],
  );

  const handleSaveDrafts = useCallback(
    async (msgId: string, drafts: readonly AiTransactionDraft[]) => {
      if (
        drafts.length === 0 ||
        actionBusyRef.current.has(msgId) ||
        saveStateByMsgIdRef.current[msgId]?.status === 'saved'
      ) {
        return;
      }
      const requestEpoch = chatEpochRef.current;
      const targetConvId = activeConversationIdRef.current;
      actionBusyRef.current.add(msgId);
      setBusyMsgIds((prev) => ({ ...prev, [msgId]: true }));

      try {
        const createdIds = await persistDraftsToDb(drafts, user?.id ?? null);
        if (createdIds.length === 0) {
          throw new Error('No transactions persisted');
        }
        if (mountedRef.current && chatEpochRef.current === requestEpoch) {
          const nextCardStates: Record<string, CardSaveState> = {
            ...saveStateByMsgIdRef.current,
            [msgId]: { status: 'saved', savedIds: createdIds },
          };
          saveStateByMsgIdRef.current = nextCardStates;
          setSaveStateByMsgId(nextCardStates);
          if (targetConvId && activeConversationIdRef.current === targetConvId) {
            await persistConversationSnapshot(targetConvId, {
              cardStates: nextCardStates,
              sync: false,
            });
          }
        }
        if (user) {
          void syncNow();
        }
        if (!mountedRef.current || chatEpochRef.current !== requestEpoch) return;
        showToast({ message: t('aiChat.saved_toast') });
        triggerSaveToastClearance(msgId);
      } catch {
        if (!mountedRef.current || chatEpochRef.current !== requestEpoch) return;
        showToast({ message: t('aiChat.save_error') });
      } finally {
        actionBusyRef.current.delete(msgId);
        if (mountedRef.current && chatEpochRef.current === requestEpoch) {
          setBusyMsgIds((prev) => ({ ...prev, [msgId]: false }));
        }
      }
    },
    [user, syncNow, t, triggerSaveToastClearance, persistConversationSnapshot],
  );

  const handleConfirmBillPaid = useCallback(
    async (msgId: string, candidate: BillPaymentCandidate) => {
      if (
        actionBusyRef.current.has(msgId) ||
        saveStateByMsgIdRef.current[msgId]?.status === 'saved'
      ) {
        return;
      }

      const key = getBillCandidateConfirmationKey(candidate);
      const requestEpoch = chatEpochRef.current;
      const targetConvId = activeConversationIdRef.current;
      actionBusyRef.current.add(msgId);
      setBusyMsgIds((prev) => ({ ...prev, [msgId]: true }));

      try {
        await new Promise<void>((resolve, reject) => {
          pendingBillConfirmOpsRef.current += 1;
          billConfirmQueueRef.current = billConfirmQueueRef.current
            .then(async () => {
              const previousRaw = rawConfirmedBillsRef.current;
              const prevMap = confirmedBillsRef.current;
              const hadKey = Object.prototype.hasOwnProperty.call(prevMap, key);
              if (hadKey) {
                if (mountedRef.current && chatEpochRef.current === requestEpoch) {
                  const nextCardStates: Record<string, CardSaveState> = {
                    ...saveStateByMsgIdRef.current,
                    [msgId]: { status: 'saved', savedIds: [], alreadyConfirmed: true },
                  };
                  saveStateByMsgIdRef.current = nextCardStates;
                  setSaveStateByMsgId(nextCardStates);
                  if (targetConvId && activeConversationIdRef.current === targetConvId) {
                    persistConversationSnapshot(targetConvId, {
                      cardStates: nextCardStates,
                      sync: false,
                    });
                  }
                  showToast({ message: t('aichat_fix_bill_already_paid') });
                  triggerSaveToastClearance(msgId);
                }
                resolve();
                return;
              }

              const todayKey = toDateKey(new Date());
              const nextMap: Record<string, string> = {
                ...prevMap,
                [key]: todayKey,
              };
              const ninetyDaysAgoKey = toDateKey(subDays(new Date(), 90));
              const serialized = serializeConfirmedBillsConfig(nextMap, ninetyDaysAgoKey);
              const persistedMap = parseConfirmedBillsConfig(serialized);

              rawConfirmedBillsRef.current = serialized;
              confirmedBillsRef.current = persistedMap;

              try {
                await setConfigValue(CONFIRMED_BILLS_CONFIG_KEY, serialized, user?.id);
              } catch (writeErr) {
                rawConfirmedBillsRef.current = previousRaw;
                confirmedBillsRef.current = prevMap;
                throw writeErr;
              }

              if (mountedRef.current && chatEpochRef.current === requestEpoch) {
                const nextCardStates: Record<string, CardSaveState> = {
                  ...saveStateByMsgIdRef.current,
                  [msgId]: {
                    status: 'saved',
                    savedIds: [],
                    billConfirm: {
                      key,
                      previousRaw,
                      writtenRaw: serialized,
                      hadKey: false,
                    },
                  },
                };
                saveStateByMsgIdRef.current = nextCardStates;
                setSaveStateByMsgId(nextCardStates);
                if (targetConvId && activeConversationIdRef.current === targetConvId) {
                  await persistConversationSnapshot(targetConvId, {
                    cardStates: nextCardStates,
                    sync: false,
                  });
                }
              }

              if (user) {
                void Promise.resolve(syncNow()).catch(() => {});
              }

              if (mountedRef.current && chatEpochRef.current === requestEpoch) {
                const billTitle = candidate.title || t('upcoming.untitled_bill');
                showToast({
                  message: interpolate(t('upcoming.marked_paid_toast'), { title: billTitle }),
                });
                triggerSaveToastClearance(msgId);
              }
              resolve();
            })
            .catch((err) => {
              reject(err);
            })
            .finally(() => {
              pendingBillConfirmOpsRef.current = Math.max(
                0,
                pendingBillConfirmOpsRef.current - 1,
              );
            });
        });
      } catch {
        if (!mountedRef.current || chatEpochRef.current !== requestEpoch) return;
        showToast({ message: t('aichat_fix_bill_confirm_error') });
      } finally {
        actionBusyRef.current.delete(msgId);
        if (mountedRef.current && chatEpochRef.current === requestEpoch) {
          setBusyMsgIds((prev) => ({ ...prev, [msgId]: false }));
        }
      }
    },
    [user, syncNow, t, triggerSaveToastClearance, persistConversationSnapshot],
  );

  const handleUndoSaved = useCallback(
    async (msgId: string) => {
      const current = saveStateByMsgIdRef.current[msgId];
      if (!current || current.status !== 'saved') return;
      if (current.alreadyConfirmed) return;
      if (!current.billConfirm && current.savedIds.length === 0) return;
      if (actionBusyRef.current.has(msgId)) return;

      const requestEpoch = chatEpochRef.current;
      const targetConvId = activeConversationIdRef.current;
      actionBusyRef.current.add(msgId);
      setBusyMsgIds((prev) => ({ ...prev, [msgId]: true }));

      try {
        if (current.billConfirm) {
          const snap = current.billConfirm;
          await new Promise<void>((resolve, reject) => {
            pendingBillConfirmOpsRef.current += 1;
            billConfirmQueueRef.current = billConfirmQueueRef.current
              .then(async () => {
                const rollbackRaw = rawConfirmedBillsRef.current;
                const rollbackMap = confirmedBillsRef.current;
                let undoSerialized: string;
                if (rawConfirmedBillsRef.current === snap.writtenRaw) {
                  undoSerialized = snap.previousRaw;
                } else {
                  const restoredMap: Record<string, string> = { ...confirmedBillsRef.current };
                  if (snap.hadKey && snap.previousValue) {
                    restoredMap[snap.key] = snap.previousValue;
                  } else {
                    delete restoredMap[snap.key];
                  }
                  undoSerialized = serializeConfirmedBillsConfig(restoredMap);
                }

                rawConfirmedBillsRef.current = undoSerialized;
                confirmedBillsRef.current = parseConfirmedBillsConfig(undoSerialized);

                try {
                  await setConfigValue(CONFIRMED_BILLS_CONFIG_KEY, undoSerialized, user?.id);
                } catch (writeErr) {
                  rawConfirmedBillsRef.current = rollbackRaw;
                  confirmedBillsRef.current = rollbackMap;
                  throw writeErr;
                }

                if (mountedRef.current && chatEpochRef.current === requestEpoch) {
                  const nextCardStates: Record<string, CardSaveState> = {
                    ...saveStateByMsgIdRef.current,
                    [msgId]: { status: 'undone', savedIds: [] },
                  };
                  saveStateByMsgIdRef.current = nextCardStates;
                  setSaveStateByMsgId(nextCardStates);
                  if (targetConvId && activeConversationIdRef.current === targetConvId) {
                    await persistConversationSnapshot(targetConvId, {
                      cardStates: nextCardStates,
                      sync: false,
                    });
                  }
                }

                if (user) {
                  void Promise.resolve(syncNow()).catch(() => {});
                }

                if (mountedRef.current && chatEpochRef.current === requestEpoch) {
                  showToast({ message: t('aichat_fix_bill_unconfirmed_toast') });
                }
                resolve();
              })
              .catch((err) => {
                rawConfirmedBillsRef.current = latestDbRawConfirmedBillsRef.current;
                confirmedBillsRef.current = latestDbConfirmedBillsRef.current;
                reject(err);
              })
              .finally(() => {
                pendingBillConfirmOpsRef.current = Math.max(
                  0,
                  pendingBillConfirmOpsRef.current - 1,
                );
              });
          });
          return;
        }

        const deletedIds = await softDeleteActiveTransactions(current.savedIds);
        if (mountedRef.current && chatEpochRef.current === requestEpoch) {
          const nextCardStates: Record<string, CardSaveState> = {
            ...saveStateByMsgIdRef.current,
            [msgId]: { status: 'undone', savedIds: [] },
          };
          saveStateByMsgIdRef.current = nextCardStates;
          setSaveStateByMsgId(nextCardStates);
          if (targetConvId && activeConversationIdRef.current === targetConvId) {
            await persistConversationSnapshot(targetConvId, {
              cardStates: nextCardStates,
              sync: false,
            });
          }
        }
        if (deletedIds.length > 0 && user) {
          void syncNow();
        }
        if (!mountedRef.current || chatEpochRef.current !== requestEpoch) return;
        showToast({ message: t('aiChat.undone_toast') });
      } catch {
        if (!mountedRef.current || chatEpochRef.current !== requestEpoch) return;
        showToast({ message: t('aiChat.undo_error') });
      } finally {
        actionBusyRef.current.delete(msgId);
        if (mountedRef.current && chatEpochRef.current === requestEpoch) {
          setBusyMsgIds((prev) => ({ ...prev, [msgId]: false }));
        }
      }
    },
    [user, syncNow, t, persistConversationSnapshot],
  );

  const handleListLayout = useCallback((event: LayoutChangeEvent) => {
    viewportHeightRef.current = event.nativeEvent.layout.height;
    if (shouldStickToBottomRef.current) {
      scrollListToBottom(false);
    }
  }, [scrollListToBottom]);

  const handleListScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    contentHeightRef.current = contentSize.height;
    viewportHeightRef.current = layoutMeasurement.height;
    const distanceFromBottom =
      contentSize.height - (contentOffset.y + layoutMeasurement.height);
    shouldStickToBottomRef.current = distanceFromBottom <= 120;
  }, []);

  const handleContentSizeChange = useCallback(
    (_w: number, h: number) => {
      contentHeightRef.current = h;
      if (pendingToastScrollRef.current) {
        scrollListToBottom(false);
        return;
      }
      if (messages.length > prevMsgCountRef.current || shouldStickToBottomRef.current) {
        prevMsgCountRef.current = Math.max(prevMsgCountRef.current, messages.length);
        if (scrollTimerRef.current !== null) {
          clearTimeout(scrollTimerRef.current);
        }
        scrollTimerRef.current = setTimeout(() => {
          scrollTimerRef.current = null;
          if (mountedRef.current && shouldStickToBottomRef.current) {
            scrollListToBottom(false);
          }
        }, 40);
      }
    },
    [messages.length, scrollListToBottom],
  );

  useEffect(() => {
    if (messages.length === 0 || !shouldStickToBottomRef.current) return;
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
    }
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        if (mountedRef.current && shouldStickToBottomRef.current) {
          scrollListToBottom(false);
        }
      });
    });
  }, [messages.length, isSending, liveStepLabel, scrollListToBottom]);

  const tagById = useMemo(() => {
    const map = new Map<string, string>();
    for (const tg of tags) {
      if (tg && tg.deletedAt == null && isValidHexColor(tg.color)) {
        map.set(tg.id, tg.color.trim());
      }
    }
    return map;
  }, [tags]);

  const renderDraftsCard = (msgId: string, drafts: readonly AiTransactionDraft[]) => {
    const saveState = saveStateByMsgId[msgId] ?? { status: 'idle', savedIds: [] };
    const isBusy = Boolean(busyMsgIds[msgId]);
    const isSaved = saveState.status === 'saved';
    const totalAmount = drafts.reduce((sum, d) => sum + d.amount, 0);

    const savedBg = compositeHex(successColor, colors.cardBg, 0.14);
    const savedFg = ensureBadgeTextTone(successColor, savedBg, isDark);

    return (
      <View style={[styles.richCard, { backgroundColor: colors.cardBg }]}>
        <View style={styles.cardHeaderRow}>
          <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
            {drafts.length === 1
              ? t('aiChat.draft_card_title')
              : interpolate(t('aiChat.draft_card_title_many'), { count: drafts.length })}
          </Text>
          {saveState.status === 'saved' && (
            <View style={[styles.statusChip, { backgroundColor: savedBg }]}>
              <Check size={12} color={savedFg} strokeWidth={2.5} />
              <Text style={[styles.statusChipText, { color: savedFg }]}>
                {t('aiChat.saved_badge')}
              </Text>
            </View>
          )}
          {saveState.status === 'undone' && (
            <View style={[styles.statusChip, { backgroundColor: colors.surface }]}>
              <Text style={[styles.statusChipText, { color: colors.textSecondary }]}>
                {t('aiChat.undone_badge')}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.draftList}>
          {drafts.map((draft, idx) => {
            const typeAccent = getTypeAccent(draft.type, colors, isDark);
            const typeChipBg = compositeHex(typeAccent, colors.cardBg, 0.14);
            const typeChipFg = ensureBadgeTextTone(typeAccent, typeChipBg, isDark);
            const tagColor = draft.tagId ? tagById.get(draft.tagId) : undefined;
            const tagChipBg = tagColor
              ? compositeHex(tagColor, colors.cardBg, 0.16)
              : colors.surface;
            const tagChipFg = tagColor
              ? ensureBadgeTextTone(tagColor, tagChipBg, isDark)
              : colors.textSecondary;

            return (
              <View
                key={`${draft.id}-${idx}`}
                style={[
                  styles.draftRow,
                  idx > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: colors.border,
                    paddingTop: 10,
                  },
                ]}
              >
                <View style={styles.draftTopLine}>
                  <Text
                    style={[styles.draftDesc, { color: colors.textPrimary }]}
                    numberOfLines={2}
                  >
                    {draft.description}
                  </Text>
                  <Text style={[styles.draftAmount, { color: colors.textPrimary }]}>
                    {formatMoney(draft.amount, language)}
                  </Text>
                </View>

                <View style={styles.chipWrapRow}>
                  <View style={[styles.metaChip, { backgroundColor: typeChipBg }]}>
                    <Text style={[styles.metaChipText, { color: typeChipFg }]}>
                      {t(`type.${draft.type}`)}
                    </Text>
                  </View>

                  {draft.tagName ? (
                    <View style={[styles.metaChip, { backgroundColor: tagChipBg }]}>
                      <Text style={[styles.metaChipText, { color: tagChipFg }]}>
                        {draft.tagName}
                      </Text>
                    </View>
                  ) : null}

                  <Text style={[styles.draftDateText, { color: colors.textMuted }]}>
                    {[
                      draft.type === 'credit' && draft.cardName ? draft.cardName : null,
                      draft.installments && draft.installments >= 2 ? `${draft.installments}x` : null,
                      draft.isRecurring ? t('tx.recurring_badge') : null,
                      formatDraftDate(draft.date, language),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>

        {drafts.length > 1 && (
          <View
            style={[
              styles.totalRow,
              { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <Text style={[styles.totalLabel, { color: colors.textSecondary }]}>
              {t('aiChat.draft_total')}
            </Text>
            <Text style={[styles.totalAmount, { color: colors.textPrimary }]}>
              {formatMoney(totalAmount, language)}
            </Text>
          </View>
        )}

        <View style={styles.cardActionRow}>
          {isSaved ? (
            saveState.savedIds.length > 0 ? (
              <Pressable
                onPress={() => void handleUndoSaved(msgId)}
                disabled={isBusy}
                accessibilityRole="button"
                accessibilityLabel={t('aiChat.undo')}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.secondaryActionBtn,
                  {
                    backgroundColor: hovered ? colors.bg : colors.surface,
                    opacity: isBusy ? 0.55 : pressed ? 0.78 : 1,
                  },
                ]}
              >
                {isBusy ? (
                  <ActivityIndicator size="small" color={colors.textPrimary} />
                ) : (
                  <RotateCcw size={15} color={colors.textPrimary} />
                )}
                <Text style={[styles.secondaryActionBtnText, { color: colors.textPrimary }]}>
                  {isBusy ? t('aiChat.undoing') : t('aiChat.undo')}
                </Text>
              </Pressable>
            ) : (
              <View style={[styles.secondaryActionBtn, { backgroundColor: savedBg }]}>
                <Check size={15} color={savedFg} strokeWidth={2.4} />
                <Text style={[styles.secondaryActionBtnText, { color: savedFg }]}>
                  {t('aiChat.saved_badge')}
                </Text>
              </View>
            )
          ) : (
            <Pressable
              onPress={() => void handleSaveDrafts(msgId, drafts)}
              disabled={isBusy}
              accessibilityRole="button"
              accessibilityLabel={
                drafts.length === 1
                  ? t('aiChat.save_draft')
                  : interpolate(t('aiChat.save_draft_many'), { count: drafts.length })
              }
              style={({ pressed }: WebPressableState) => [
                styles.primaryActionBtn,
                {
                  backgroundColor: colors.brand,
                  opacity: isBusy ? 0.65 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {isBusy ? (
                <ActivityIndicator size="small" color={colors.brandOn} />
              ) : (
                <Check size={16} color={colors.brandOn} strokeWidth={2.4} />
              )}
              <Text style={[styles.primaryActionBtnText, { color: colors.brandOn }]}>
                {isBusy
                  ? t('aiChat.saving')
                  : drafts.length === 1
                    ? t('aiChat.save_draft')
                    : interpolate(t('aiChat.save_draft_many'), { count: drafts.length })}
              </Text>
            </Pressable>
          )}
        </View>
      </View>
    );
  };

  const renderSafeToSpendCard = (msg: ChatMessage, summary: SafeToSpendSummary) => {
    const rawInitialSpend = msg.reply?.simulation?.spendToday ?? 0;
    const initialSpend =
      Number.isFinite(rawInitialSpend) && rawInitialSpend >= 0 ? rawInitialSpend : 0;
    const safeMaxSpend = Number.isFinite(summary.safeToSpendToday)
      ? Math.max(0, summary.safeToSpendToday)
      : 0;
    const activeSelection: SimPresetSelection = simSelectionByMsgId[msg.id] ?? {
      key:
        initialSpend === 0
          ? '0'
          : initialSpend === 50
            ? '50'
            : initialSpend === 100
              ? '100'
              : 'custom',
      amount: initialSpend,
    };
    const safeSelectedAmount =
      Number.isFinite(activeSelection.amount) && activeSelection.amount >= 0
        ? activeSelection.amount
        : 0;
    const sim =
      typeof summary.simulateTomorrowAfterSpend === 'function'
        ? summary.simulateTomorrowAfterSpend(safeSelectedAmount)
        : simulateTomorrowAfterSpend(safeSelectedAmount, summary);

    const statusAccent =
      summary.status === 'over'
        ? dangerColor
        : summary.status === 'tight'
          ? warningColor
          : successColor;
    const statusBg = compositeHex(statusAccent, colors.cardBg, 0.14);
    const statusFg = ensureBadgeTextTone(statusAccent, statusBg, isDark);
    const statusLabel =
      summary.status === 'over'
        ? t('aiChat.safe_status_over')
        : summary.status === 'tight'
          ? t('aiChat.safe_status_tight')
          : t('aiChat.safe_status_comfortable');

    const presets: { key: SimPresetSelection['key']; label: string; amount: number }[] = [
      { key: '0', label: 'R$ 0', amount: 0 },
      { key: '50', label: 'R$ 50', amount: 50 },
      { key: '100', label: 'R$ 100', amount: 100 },
      { key: 'max', label: t('aiChat.simulate_max'), amount: safeMaxSpend },
    ];

    return (
      <View style={[styles.richCard, { backgroundColor: colors.cardBg }]}>
        <View style={styles.cardHeaderRow}>
          <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
            {t('aiChat.safe_today_label')}
          </Text>
          <View style={[styles.statusChip, { backgroundColor: statusBg }]}>
            <Text style={[styles.statusChipText, { color: statusFg }]}>{statusLabel}</Text>
          </View>
        </View>

        <Text style={[styles.heroAmount, { color: colors.textPrimary }]}>
          {formatMoney(summary.safeToSpendToday, language)}
        </Text>
        <Text style={[styles.cardSubMeta, { color: colors.textSecondary }]}>
          {interpolate(t('aiChat.safe_spent_of'), {
            spent: formatMoney(summary.spentToday, language),
            target: formatMoney(summary.dailyTarget, language),
          })}
        </Text>

        <View
          style={[
            styles.metricSplitRow,
            { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
          ]}
        >
          <View style={styles.metricCol}>
            <Text style={[styles.metricLabel, { color: colors.textMuted }]}>
              {t('aiChat.safe_tomorrow_label')}
            </Text>
            <Text
              style={[styles.metricValue, { color: colors.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {formatMoney(summary.safeToSpendTomorrow, language)}
            </Text>
          </View>
          <View
            style={[styles.metricDividerV, { backgroundColor: colors.border }]}
          />
          <View style={styles.metricCol}>
            <Text style={[styles.metricLabel, { color: colors.textMuted }]}>
              {t('aiChat.safe_bills_label')}
              {summary.upcomingBillsCount > 0 ? ` (${summary.upcomingBillsCount})` : ''}
            </Text>
            <Text
              style={[styles.metricValue, { color: colors.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {formatMoney(summary.upcomingBillsRemainingTotal, language)}
            </Text>
          </View>
        </View>

        <View
          style={[
            styles.simBox,
            { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
          ]}
        >
          <Text style={[styles.simTitle, { color: colors.textSecondary }]}>
            {activeSelection.key === 'custom'
              ? `${t('aiChat.simulate_title')} · ${formatMoney(safeSelectedAmount, language)}`
              : t('aiChat.simulate_title')}
          </Text>

          <View style={styles.chipWrapRow}>
            {presets.map((preset) => {
              const selected = activeSelection.key === preset.key;
              return (
                <Pressable
                  key={preset.key}
                  onPress={() =>
                    handleSelectSimPreset(msg.id, { key: preset.key, amount: preset.amount })
                  }
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={`${t('aiChat.simulate_title')}: ${preset.label}`}
                  style={({ pressed, hovered }: WebPressableState) => [
                    styles.simChip,
                    {
                      backgroundColor: selected
                        ? colors.brand
                        : hovered
                          ? colors.bg
                          : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.simChipText,
                      { color: selected ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {preset.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View
            style={[
              styles.simOutputRow,
              { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <View style={styles.metricCol}>
              <Text style={[styles.metricLabel, { color: colors.textMuted }]}>
                {t('aiChat.simulate_remaining_today')}
              </Text>
              <Text
                style={[styles.metricValue, { color: colors.textPrimary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
              >
                {formatMoney(sim.remainingToday, language)}
              </Text>
            </View>
            <View style={[styles.metricDividerV, { backgroundColor: colors.border }]} />
            <View style={styles.metricCol}>
              <Text style={[styles.metricLabel, { color: colors.textMuted }]}>
                {t('aiChat.simulate_tomorrow')}
              </Text>
              <Text
                style={[styles.metricValue, { color: colors.textPrimary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
              >
                {formatMoney(sim.tomorrowAllowance, language)}
              </Text>
            </View>
          </View>
        </View>
      </View>
    );
  };

  const renderSpendingBreakdownCard = (breakdown: SpendingBreakdownSummary) => {
    const monthDate = parseDateKey(`${breakdown.monthKey}-01`);
    const monthLabel = Number.isNaN(monthDate.getTime())
      ? breakdown.monthKey
      : formatMonthShort(monthDate, language);

    const deltaAccent =
      breakdown.deltaPercent !== null && breakdown.deltaPercent > 0 ? dangerColor : successColor;
    const deltaBg = compositeHex(deltaAccent, colors.cardBg, 0.14);
    const deltaFg = ensureBadgeTextTone(deltaAccent, deltaBg, isDark);

    return (
      <View style={[styles.richCard, { backgroundColor: colors.cardBg }]}>
        <View style={styles.cardHeaderRow}>
          <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
            {`${t('aiChat.breakdown_title')} · ${monthLabel}`}
          </Text>
          {breakdown.deltaPercent !== null ? (
            <View style={[styles.statusChip, { backgroundColor: deltaBg }]}>
              <Text style={[styles.statusChipText, { color: deltaFg }]}>
                {interpolate(t('aiChat.breakdown_vs_prev'), {
                  delta: `${breakdown.deltaPercent >= 0 ? '+' : ''}${breakdown.deltaPercent}%`,
                })}
              </Text>
            </View>
          ) : null}
        </View>

        <Text style={[styles.heroAmount, { color: colors.textPrimary }]}>
          {formatMoney(breakdown.totalSpent, language)}
        </Text>
        {breakdown.previousMonthSpent > 0 ? (
          <Text style={[styles.cardSubMeta, { color: colors.textSecondary }]}>
            {interpolate(t('aiChat.breakdown_prev_total'), {
              amount: formatMoney(breakdown.previousMonthSpent, language),
            })}
          </Text>
        ) : null}

        {breakdown.totalSpent <= 0 ? (
          <Text style={[styles.cardSubMeta, { color: colors.textMuted, marginTop: 10 }]}>
            {t('aiChat.breakdown_empty')}
          </Text>
        ) : (
          <>
            {breakdown.topTags.length > 0 && (
              <View
                style={[
                  styles.breakdownSection,
                  { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
                ]}
              >
                <Text style={[styles.subSectionLabel, { color: colors.textSecondary }]}>
                  {t('aiChat.breakdown_top_tags')}
                </Text>
                {breakdown.topTags.map((tag) => {
                  const barColor = tag.overBudget
                    ? dangerColor
                    : isValidHexColor(tag.color)
                      ? tag.color.trim()
                      : colors.brand;
                  const fillPercent =
                    tag.budgetPercent !== null
                      ? Math.min(100, Math.max(2, tag.budgetPercent))
                      : Math.min(100, Math.max(2, tag.sharePercent));
                  const overBg = compositeHex(dangerColor, colors.cardBg, 0.14);
                  const overFg = ensureBadgeTextTone(dangerColor, overBg, isDark);

                  return (
                    <View
                      key={tag.tagId ?? `untagged-${tag.name}`}
                      style={styles.tagBarRow}
                    >
                      <View style={styles.tagBarTop}>
                        <View style={styles.tagNameWrap}>
                          <View style={[styles.tagDot, { backgroundColor: barColor }]} />
                          <Text
                            style={[styles.tagNameText, { color: colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {tag.name}
                          </Text>
                        </View>
                        <Text style={[styles.tagAmountText, { color: colors.textPrimary }]}>
                          {`${formatMoney(tag.amount, language)} · ${tag.sharePercent}%`}
                        </Text>
                      </View>

                      <View style={[styles.progressTrack, { backgroundColor: colors.surface }]}>
                        <View
                          style={[
                            styles.progressFill,
                            { width: `${fillPercent}%`, backgroundColor: barColor },
                          ]}
                        />
                      </View>

                      {(tag.budgetLimit !== null && tag.budgetPercent !== null) || tag.overBudget ? (
                        <View style={styles.chipWrapRow}>
                          {tag.budgetLimit !== null && tag.budgetPercent !== null ? (
                            <Text
                              style={[
                                styles.budgetSubText,
                                { color: tag.overBudget ? overFg : colors.textMuted },
                              ]}
                            >
                              {interpolate(t('aiChat.breakdown_budget_progress'), {
                                spent: formatMoney(tag.amount, language),
                                limit: formatMoney(tag.budgetLimit, language),
                                percent: tag.budgetPercent,
                              })}
                            </Text>
                          ) : null}
                          {tag.overBudget ? (
                            <View style={[styles.metaChip, { backgroundColor: overBg }]}>
                              <Text style={[styles.metaChipText, { color: overFg }]}>
                                {t('aiChat.breakdown_over_budget')}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}

            {breakdown.topMerchants.length > 0 && (
              <View
                style={[
                  styles.breakdownSection,
                  { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
                ]}
              >
                <Text style={[styles.subSectionLabel, { color: colors.textSecondary }]}>
                  {t('aiChat.breakdown_top_merchants')}
                </Text>
                {breakdown.topMerchants.map((merchant) => (
                  <View key={merchant.name} style={styles.merchantRow}>
                    <Text
                      style={[styles.merchantName, { color: colors.textPrimary }]}
                      numberOfLines={1}
                    >
                      {merchant.name}
                    </Text>
                    <Text style={[styles.merchantMeta, { color: colors.textMuted }]}>
                      {`${merchant.count}x`}
                    </Text>
                    <Text style={[styles.merchantAmount, { color: colors.textPrimary }]}>
                      {formatMoney(merchant.amount, language)}
                    </Text>
                  </View>
                ))}
              </View>
            )}
          </>
        )}
      </View>
    );
  };

  const renderBillMatchCard = (
    msgId: string,
    candidates: readonly BillPaymentCandidate[],
    bestMatch: BillPaymentCandidate | null,
  ) => {
    if (candidates.length === 0) return null;

    const selectedId = selectedBillIdByMsgId[msgId];
    const activeCandidate =
      candidates.find((c) => c.id === selectedId) ?? bestMatch ?? candidates[0];
    if (!activeCandidate) return null;

    const saveState = saveStateByMsgId[msgId] ?? { status: 'idle', savedIds: [] };
    const isBusy = Boolean(busyMsgIds[msgId]);
    const isSaved = saveState.status === 'saved';
    const activeConfirmKey = getBillCandidateConfirmationKey(activeCandidate);
    const isActiveAlreadyConfirmed =
      Boolean(saveState.alreadyConfirmed) ||
      (!isSaved &&
        saveState.status !== 'undone' &&
        Object.prototype.hasOwnProperty.call(confirmedBills, activeConfirmKey));
    const otherCandidates = candidates.filter((cand) => cand.id !== activeCandidate.id);

    const savedBg = compositeHex(successColor, colors.cardBg, 0.14);
    const savedFg = ensureBadgeTextTone(successColor, savedBg, isDark);

    const overdueBg = compositeHex(dangerColor, colors.cardBg, 0.14);
    const overdueFg = ensureBadgeTextTone(dangerColor, overdueBg, isDark);

    const dueStr = formatShortDueDate(activeCandidate.dueDateKey, language);
    const dueLabel = activeCandidate.overdue
      ? interpolate(t('aiChat.bill_overdue'), { date: dueStr })
      : activeCandidate.daysUntil === 0
        ? t('aiChat.bill_due_today')
        : interpolate(t('aiChat.bill_due'), { date: dueStr });

    const kindLabel = t(`upcoming.kind_${activeCandidate.kind}`);

    return (
      <View style={[styles.richCard, { backgroundColor: colors.cardBg }]}>
        <View style={styles.cardHeaderRow}>
          <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]}>
            {t('aiChat.bill_title')}
          </Text>
          {isSaved || isActiveAlreadyConfirmed ? (
            <View style={[styles.statusChip, { backgroundColor: savedBg }]}>
              <Check size={12} color={savedFg} strokeWidth={2.5} />
              <Text style={[styles.statusChipText, { color: savedFg }]}>
                {isActiveAlreadyConfirmed
                  ? t('aichat_fix_bill_already_paid')
                  : t('aiChat.saved_badge')}
              </Text>
            </View>
          ) : saveState.status === 'undone' ? (
            <View style={[styles.statusChip, { backgroundColor: colors.surface }]}>
              <Text style={[styles.statusChipText, { color: colors.textSecondary }]}>
                {t('aiChat.undone_badge')}
              </Text>
            </View>
          ) : (
            <View style={[styles.statusChip, { backgroundColor: colors.surface }]}>
              <Text style={[styles.statusChipText, { color: colors.textSecondary }]}>
                {kindLabel}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.draftTopLine}>
          <Text style={[styles.billTitle, { color: colors.textPrimary }]} numberOfLines={2}>
            {activeCandidate.title}
          </Text>
          <Text style={[styles.heroAmountCompact, { color: colors.textPrimary }]}>
            {formatMoney(activeCandidate.amount, language)}
          </Text>
        </View>

        <View style={styles.chipWrapRow}>
          <View
            style={[
              styles.metaChip,
              { backgroundColor: activeCandidate.overdue ? overdueBg : colors.surface },
            ]}
          >
            <Text
              style={[
                styles.metaChipText,
                { color: activeCandidate.overdue ? overdueFg : colors.textSecondary },
              ]}
            >
              {dueLabel}
            </Text>
          </View>
          {activeCandidate.draft.tagName ? (
            <View style={[styles.metaChip, { backgroundColor: colors.surface }]}>
              <Text style={[styles.metaChipText, { color: colors.textSecondary }]}>
                {activeCandidate.draft.tagName}
              </Text>
            </View>
          ) : null}
        </View>

        {activeCandidate.amount <= 0 ? (
          <Text style={[styles.cardSubMeta, { color: colors.textMuted, marginTop: 10 }]}>
            {t('aiChat.bill_no_amount')}
          </Text>
        ) : null}

        <View style={styles.cardActionRow}>
          {isActiveAlreadyConfirmed ||
          (isSaved && !saveState.billConfirm && saveState.savedIds.length === 0) ? (
            <View style={[styles.secondaryActionBtn, { backgroundColor: savedBg }]}>
              <Check size={15} color={savedFg} strokeWidth={2.4} />
              <Text style={[styles.secondaryActionBtnText, { color: savedFg }]}>
                {isActiveAlreadyConfirmed
                  ? t('aichat_fix_bill_already_paid')
                  : t('aiChat.saved_badge')}
              </Text>
            </View>
          ) : isSaved ? (
            <Pressable
              onPress={() => void handleUndoSaved(msgId)}
              disabled={isBusy}
              accessibilityRole="button"
              accessibilityLabel={t('aiChat.undo')}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.secondaryActionBtn,
                {
                  backgroundColor: hovered ? colors.bg : colors.surface,
                  opacity: isBusy ? 0.55 : pressed ? 0.78 : 1,
                },
              ]}
            >
              {isBusy ? (
                <ActivityIndicator size="small" color={colors.textPrimary} />
              ) : (
                <RotateCcw size={15} color={colors.textPrimary} />
              )}
              <Text style={[styles.secondaryActionBtnText, { color: colors.textPrimary }]}>
                {isBusy ? t('aiChat.undoing') : t('aiChat.undo')}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={() => void handleConfirmBillPaid(msgId, activeCandidate)}
              disabled={isBusy || activeCandidate.amount <= 0}
              accessibilityRole="button"
              accessibilityLabel={t('aiChat.bill_confirm_btn')}
              style={({ pressed }: WebPressableState) => [
                styles.primaryActionBtn,
                {
                  backgroundColor: colors.brand,
                  opacity: isBusy || activeCandidate.amount <= 0 ? 0.55 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {isBusy ? (
                <ActivityIndicator size="small" color={colors.brandOn} />
              ) : (
                <Check size={16} color={colors.brandOn} strokeWidth={2.4} />
              )}
              <Text style={[styles.primaryActionBtnText, { color: colors.brandOn }]}>
                {isBusy ? t('aiChat.saving') : t('aiChat.bill_confirm_btn')}
              </Text>
            </Pressable>
          )}
        </View>

        {otherCandidates.length > 0 && (
          <View
            style={[
              styles.altBillsWrap,
              { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <Text style={[styles.subSectionLabel, { color: colors.textMuted }]}>
              {t('aiChat.bill_alternatives')}
            </Text>
            <View style={styles.chipWrapRow}>
              {otherCandidates.map((cand) => (
                <Pressable
                  key={cand.id}
                  disabled={isSaved || isBusy}
                  onPress={() => handleSelectBillCandidate(msgId, cand.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: false }}
                  style={({ pressed }: WebPressableState) => [
                    styles.altBillChip,
                    {
                      backgroundColor: colors.surface,
                      opacity: isSaved ? 0.5 : pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.altBillChipText,
                      { color: colors.textPrimary },
                    ]}
                    numberOfLines={1}
                  >
                    {`${cand.title} · ${formatMoney(cand.amount, language)}`}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>
        )}
      </View>
    );
  };

  const renderBankSnapshotCard = (
    summary: AiBankSnapshotSummary,
    focus: BankSnapshotFocus,
  ) => {
    const focusLabelKey = `pluggy_ai.focus_${focus}` as const;
    let heroLabel = t('pluggy_ai.hero_total_banks');
    let heroValue = summary.totalBankBalance;
    let heroAccent = successColor;
    let leftMetric = {
      label: t('pluggy_ai.metric_liquid_cash'),
      value: summary.netLiquidCash,
    };
    let rightMetric = {
      label: t('pluggy_ai.metric_invested'),
      value: summary.totalInvestedBalance,
    };

    if (focus === 'investments') {
      heroLabel = t('pluggy_ai.hero_invested');
      heroValue = summary.totalInvestedBalance;
      heroAccent = isDark ? colors.purpleDark : colors.purple;
      leftMetric = {
        label: t('pluggy_ai.metric_liquid_cash'),
        value: summary.netLiquidCash,
      };
      rightMetric = {
        label: t('pluggy_ai.metric_net_worth'),
        value: summary.totalNetWorth,
      };
    } else if (focus === 'cards') {
      heroLabel = t('pluggy_ai.hero_credit_available');
      heroValue = summary.totalAvailableCreditLimit;
      heroAccent = colors.brand;
      leftMetric = {
        label: t('pluggy_ai.metric_credit_balance'),
        value: summary.totalCreditBalance,
      };
      rightMetric = {
        label: t('pluggy_ai.metric_credit_limit'),
        value: summary.totalCreditLimit,
      };
    } else if (focus === 'loans') {
      heroLabel = t('pluggy_ai.hero_loans');
      heroValue = summary.totalLoanOutstanding;
      heroAccent = summary.totalLoanOutstanding > 0 ? dangerColor : successColor;
      leftMetric = {
        label: t('pluggy_ai.metric_liquid_cash'),
        value: summary.netLiquidCash,
      };
      rightMetric = {
        label: t('pluggy_ai.metric_net_worth'),
        value: summary.totalNetWorth,
      };
    } else if (focus === 'outside_prumo') {
      heroLabel = t('pluggy_ai.hero_outside_prumo');
      heroValue =
        summary.outsidePrumoDelta !== null ? summary.outsidePrumoDelta : summary.totalNetWorth;
      heroAccent = heroValue < 0 ? dangerColor : successColor;
      leftMetric = {
        label: t('pluggy_ai.metric_net_worth'),
        value: summary.totalNetWorth,
      };
      rightMetric = {
        label: t('pluggy_ai.metric_prumo_projected'),
        value: summary.prumoProjectedBalance ?? 0,
      };
    } else if (focus === 'overview') {
      heroLabel = t('pluggy_ai.hero_net_worth');
      heroValue = summary.totalNetWorth;
      heroAccent = summary.totalNetWorth < 0 ? dangerColor : successColor;
      leftMetric = {
        label: t('pluggy_ai.metric_invested'),
        value: summary.totalInvestedBalance,
      };
      rightMetric = {
        label: t('pluggy_ai.metric_loans'),
        value: summary.totalLoanOutstanding,
      };
    }

    const chipBg = compositeHex(heroAccent, colors.cardBg, 0.14);
    const chipFg = ensureBadgeTextTone(heroAccent, chipBg, isDark);

    let syncBadgeText = t('pluggy_ai.badge_local');
    if (summary.syncedAt) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(summary.syncedAt)) {
        const parsedDay = parseDateKey(summary.syncedAt);
        if (!Number.isNaN(parsedDay.getTime())) {
          const formattedDate =
            language === 'pt'
              ? format(parsedDay, 'dd/MM')
              : format(parsedDay, 'MMM d', { locale: getDateLocale(language) });
          syncBadgeText = interpolate(t('pluggy_ai.badge_local_snapshot'), { time: formattedDate });
        }
      } else {
        const parsedSync = new Date(summary.syncedAt);
        if (!Number.isNaN(parsedSync.getTime())) {
          const formattedTime =
            language === 'pt'
              ? format(parsedSync, 'dd/MM HH:mm')
              : format(parsedSync, 'MMM d, HH:mm', { locale: getDateLocale(language) });
          syncBadgeText = interpolate(t('pluggy_ai.badge_local_snapshot'), { time: formattedTime });
        }
      }
    }

    const showAccounts =
      summary.bankAccounts.length > 0 &&
      (focus === 'banks' || focus === 'overview' || focus === 'outside_prumo');
    const showCards =
      summary.creditCards.length > 0 && (focus === 'cards' || focus === 'overview');
    const showInstitutions =
      summary.topInstitutions.length > 0 &&
      (focus === 'investments' || focus === 'overview' || focus === 'outside_prumo');
    const showLoans =
      summary.loans.length > 0 && (focus === 'loans' || focus === 'overview');

    const hasAnyRows = showAccounts || showCards || showInstitutions || showLoans;
    const formattedHero = formatMoney(heroValue, language);
    const cardA11yLabel = interpolate(t('pluggy_ai.a11y_card'), {
      label: heroLabel,
      amount: formattedHero,
    });

    return (
      <View
        style={[styles.richCard, { backgroundColor: colors.cardBg }]}
        accessibilityLabel={cardA11yLabel}
      >
        <View style={[styles.cardHeaderRow, styles.bankCardHeaderRow]}>
          <View style={styles.bankHeaderTitleWrap}>
            <VividFeatureIcon name="pluggy" size={22} />
            <Text style={[styles.cardSectionTitle, { color: colors.textSecondary }]} numberOfLines={1}>
              {`${t('pluggy_ai.card_title')} · ${t(focusLabelKey)}`}
            </Text>
          </View>
          <View style={[styles.statusChip, styles.bankStatusChip, { backgroundColor: chipBg }]}>
            <Text style={[styles.statusChipText, { color: chipFg }]} numberOfLines={1}>
              {syncBadgeText}
            </Text>
          </View>
        </View>

        <Text style={[styles.metricLabel, { color: colors.textSecondary }]}>{heroLabel}</Text>
        <Text
          style={[styles.heroAmount, { color: colors.textPrimary }]}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.78}
        >
          {formattedHero}
        </Text>

        {(() => {
          const dupeParts: string[] = [];
          if (summary.duplicateItemsExcluded > 0) {
            dupeParts.push(
              summary.duplicateItemsExcluded === 1
                ? t('pluggy_ai.dupes_excluded_one')
                : interpolate(t('pluggy_ai.dupes_excluded_many'), {
                    count: summary.duplicateItemsExcluded,
                  }),
            );
          }
          if (summary.duplicateEntriesExcluded > 0) {
            dupeParts.push(
              summary.duplicateEntriesExcluded === 1
                ? t('pluggy_ai.dupes_entries_excluded_one')
                : interpolate(t('pluggy_ai.dupes_entries_excluded_many'), {
                    count: summary.duplicateEntriesExcluded,
                  }),
            );
          }
          return dupeParts.length > 0 ? (
            <Text style={[styles.cardSubMeta, { color: colors.textMuted }]}>
              {dupeParts.join(' · ')}
            </Text>
          ) : null;
        })()}

        <View
          style={[
            styles.metricSplitRow,
            { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
          ]}
        >
          <View
            style={styles.metricCol}
            accessibilityLabel={interpolate(t('pluggy_ai.a11y_metric'), {
              label: leftMetric.label,
              amount: formatMoney(leftMetric.value, language),
            })}
          >
            <Text style={[styles.metricLabel, { color: colors.textMuted }]} numberOfLines={1}>
              {leftMetric.label}
            </Text>
            <Text
              style={[styles.metricValue, { color: colors.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.78}
            >
              {formatMoney(leftMetric.value, language)}
            </Text>
          </View>
          <View style={[styles.metricDividerV, { backgroundColor: colors.border }]} />
          <View
            style={styles.metricCol}
            accessibilityLabel={interpolate(t('pluggy_ai.a11y_metric'), {
              label: rightMetric.label,
              amount:
                focus === 'outside_prumo' && summary.prumoProjectedBalance === null
                  ? '--'
                  : formatMoney(rightMetric.value, language),
            })}
          >
            <Text style={[styles.metricLabel, { color: colors.textMuted }]} numberOfLines={1}>
              {rightMetric.label}
            </Text>
            <Text
              style={[styles.metricValue, { color: colors.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.78}
            >
              {focus === 'outside_prumo' && summary.prumoProjectedBalance === null
                ? '--'
                : formatMoney(rightMetric.value, language)}
            </Text>
          </View>
        </View>

        {!hasAnyRows &&
        summary.totalBankBalance === 0 &&
        summary.totalInvestedBalance === 0 &&
        summary.totalCreditLimit === 0 &&
        summary.totalLoanOutstanding === 0 ? (
          <Text style={[styles.cardSubMeta, { color: colors.textMuted }]}>
            {t('pluggy_ai.empty_data')}
          </Text>
        ) : null}

        {showAccounts ? (
          <View
            style={[
              styles.breakdownSection,
              { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <Text style={[styles.subSectionLabel, { color: colors.textSecondary }]}>
              {t('pluggy_ai.section_accounts')}
            </Text>
            {summary.bankAccounts.slice(0, focus === 'overview' ? 3 : 5).map((acc, idx) => (
              <View
                key={`bank-${acc.bankName}-${idx}`}
                style={styles.bankRow}
                accessibilityLabel={interpolate(t('pluggy_ai.a11y_row'), {
                  name: `${acc.bankName} ${acc.label}`,
                  amount: formatMoney(acc.balance, language),
                })}
              >
                <View style={styles.bankRowTextCol}>
                  <Text style={[styles.bankRowTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                    {acc.bankName}
                  </Text>
                  <Text style={[styles.bankRowMeta, { color: colors.textMuted }]} numberOfLines={1}>
                    {acc.label}
                  </Text>
                </View>
                <Text
                  style={[styles.bankRowAmount, { color: colors.textPrimary }]}
                  numberOfLines={1}
                >
                  {formatMoney(acc.balance, language)}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {showCards ? (
          <View
            style={[
              styles.breakdownSection,
              { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <Text style={[styles.subSectionLabel, { color: colors.textSecondary }]}>
              {t('pluggy_ai.section_cards')}
            </Text>
            {summary.creditCards.slice(0, focus === 'overview' ? 3 : 5).map((card, idx) => {
              const dueText = card.balanceDueDate
                ? interpolate(t('pluggy_ai.card_due_prefix'), {
                    date: formatShortDueDate(card.balanceDueDate, language),
                  })
                : null;
              const availText = interpolate(t('pluggy_ai.card_available_short'), {
                amount: formatMoney(card.availableCreditLimit, language),
              });
              const limitText = interpolate(t('pluggy_ai.card_limit_short'), {
                amount: formatMoney(card.creditLimit, language),
              });
              const metaParts = [availText, card.creditLimit > 0 ? limitText : null, dueText]
                .filter(Boolean)
                .join(' · ');
              return (
                <View
                  key={`card-${card.bankName}-${idx}`}
                  style={styles.bankRow}
                  accessibilityLabel={interpolate(t('pluggy_ai.a11y_row'), {
                    name: `${card.bankName} ${metaParts}`,
                    amount: formatMoney(card.balance, language),
                  })}
                >
                  <View style={styles.bankRowTextCol}>
                    <Text style={[styles.bankRowTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                      {card.bankName}
                    </Text>
                    <Text style={[styles.bankRowMeta, { color: colors.textMuted }]} numberOfLines={2}>
                      {metaParts}
                    </Text>
                  </View>
                  <Text
                    style={[styles.bankRowAmount, { color: colors.textPrimary }]}
                    numberOfLines={1}
                  >
                    {formatMoney(card.balance, language)}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : null}

        {showInstitutions ? (
          <View
            style={[
              styles.breakdownSection,
              { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <Text style={[styles.subSectionLabel, { color: colors.textSecondary }]}>
              {t('pluggy_ai.section_institutions')}
            </Text>
            {summary.topInstitutions.slice(0, 5).map((inst, idx) => (
              <View
                key={`inst-${inst.name}-${idx}`}
                style={styles.bankRow}
                accessibilityLabel={interpolate(t('pluggy_ai.a11y_row'), {
                  name: inst.name,
                  amount: formatMoney(inst.balance, language),
                })}
              >
                <View style={styles.bankRowTextCol}>
                  <Text style={[styles.bankRowTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                    {inst.name}
                  </Text>
                </View>
                <Text
                  style={[styles.bankRowAmount, { color: colors.textPrimary }]}
                  numberOfLines={1}
                >
                  {formatMoney(inst.balance, language)}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {showLoans ? (
          <View
            style={[
              styles.breakdownSection,
              { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
            ]}
          >
            <Text style={[styles.subSectionLabel, { color: colors.textSecondary }]}>
              {t('pluggy_ai.section_loans')}
            </Text>
            {summary.loans.slice(0, 4).map((loan, idx) => {
              const parts: string[] = [];
              if (loan.paidInstallments !== null && loan.totalInstallments !== null) {
                parts.push(
                  interpolate(t('pluggy_ai.loan_installments'), {
                    paid: loan.paidInstallments,
                    total: loan.totalInstallments,
                  }),
                );
              }
              if (loan.nextInstallmentAmount !== null && loan.nextDueDate) {
                parts.push(
                  interpolate(t('pluggy_ai.loan_next_due'), {
                    amount: formatMoney(loan.nextInstallmentAmount, language),
                    date: formatShortDueDate(loan.nextDueDate, language),
                  }),
                );
              }
              const metaLine = parts.join(' · ');
              return (
                <View
                  key={`loan-${loan.institutionName}-${idx}`}
                  style={styles.bankRow}
                  accessibilityLabel={interpolate(t('pluggy_ai.a11y_row'), {
                    name: `${loan.institutionName} ${loan.contractName} ${metaLine}`.trim(),
                    amount: formatMoney(loan.outstandingBalance, language),
                  })}
                >
                  <View style={styles.bankRowTextCol}>
                    <Text style={[styles.bankRowTitle, { color: colors.textPrimary }]} numberOfLines={1}>
                      {`${loan.institutionName} · ${loan.contractName}`}
                    </Text>
                    {metaLine ? (
                      <Text style={[styles.bankRowMeta, { color: colors.textMuted }]} numberOfLines={2}>
                        {metaLine}
                      </Text>
                    ) : null}
                  </View>
                  <Text
                    style={[styles.bankRowAmount, { color: colors.textPrimary }]}
                    numberOfLines={1}
                  >
                    {formatMoney(loan.outstandingBalance, language)}
                  </Text>
                </View>
              );
            })}
          </View>
        ) : null}
      </View>
    );
  };

  const renderMessage = useCallback(
    ({ item }: { item: ChatMessage }) => {
      if (item.role === 'user') {
        return (
          <View style={styles.userMsgWrap}>
            <View
              style={[
                styles.userBubble,
                { backgroundColor: isDark ? colors.surface : colors.brandSoft },
              ]}
            >
              <Text style={[styles.userBubbleText, { color: colors.textPrimary }]}>
                {item.text}
              </Text>
            </View>
          </View>
        );
      }

      const reply = item.reply;
      const showPurchaseDrafts =
        reply && reply.intent === 'add_purchase' && reply.drafts.length > 0;
      const showBillCard =
        reply &&
        reply.intent === 'confirm_bill_paid' &&
        reply.billMatch &&
        reply.billMatch.candidates.length > 0;
      const showConfigAction =
        item.fallbackReason === 'missing_api_key' || item.fallbackReason === 'missing_session';
      const showSettingCard =
        reply &&
        reply.intent === 'change_setting' &&
        reply.settingChanges &&
        reply.settingChanges.length > 0;

      const renderSettingChangesCard = (
        msgId: string,
        changes: readonly AiSettingChange[],
      ) => {
        const state = settingStateByMsgId[msgId];
        const isUndone = state?.status === 'undone';
        const iconFor = (ch: AiSettingChange): VividFeatureIconName => {
          switch (ch.key) {
            case 'theme':
              return ch.value === 'dark' ? 'theme_dark' : 'theme_light';
            case 'colorScheme':
              return 'palette';
            case 'language':
              return 'language';
            case 'privacy':
              return 'safe_spend';
            case 'compactDays':
              return 'breakdown';
            case 'dailyDivisor':
              return 'daily_prediction';
            case 'userName':
              return 'onboarding';
            case 'tagBudget':
              return 'bill_check';
          }
        };
        const labelFor = (ch: AiSettingChange): string => {
          switch (ch.key) {
            case 'theme':
              return ch.value === 'dark'
                ? t('aiChat.setting_theme_dark')
                : t('aiChat.setting_theme_light');
            case 'colorScheme': {
              const def = COLOR_SCHEMES[ch.value];
              const name = language === 'pt' ? def.ptName : def.enName;
              return interpolate(t('aiChat.setting_palette_label'), { value: name });
            }
            case 'language':
              return ch.value === 'en'
                ? t('aiChat.setting_lang_en')
                : t('aiChat.setting_lang_pt');
            case 'privacy':
              return ch.value
                ? t('aiChat.setting_privacy_on')
                : t('aiChat.setting_privacy_off');
            case 'compactDays':
              return ch.value
                ? t('aiChat.setting_compact_on')
                : t('aiChat.setting_compact_off');
            case 'dailyDivisor':
              return interpolate(t('aiChat.setting_divisor_label'), {
                value: String(ch.value),
              });
            case 'userName':
              return interpolate(t('aiChat.setting_name_label'), { value: ch.value });
            case 'tagBudget':
              return interpolate(t('aiChat.setting_budget_label'), {
                tag: ch.tagName,
                amount: formatMoney(ch.limit, language),
              });
          }
        };

        return (
          <View style={[styles.actionCard, { backgroundColor: colors.cardBg, marginTop: 8 }]}>
            <View style={styles.settingCardHeader}>
              <Text style={[styles.settingCardTitle, { color: colors.textPrimary }]}>
                {t('aiChat.setting_card_title')}
              </Text>
              <Text
                style={[
                  styles.settingStatusText,
                  { color: isUndone ? colors.textMuted : successColor },
                ]}
              >
                {isUndone ? t('aiChat.undone_badge') : t('aiChat.setting_applied_badge')}
              </Text>
            </View>
            <View style={{ gap: 8 }}>
              {changes.map((ch, idx) => (
                <View key={`${ch.key}-${idx}`} style={styles.settingChangeRow}>
                  <VividFeatureIcon name={iconFor(ch)} size={26} />
                  <Text
                    style={[
                      styles.settingChangeLabel,
                      {
                        color: isUndone ? colors.textMuted : colors.textPrimary,
                        textDecorationLine: isUndone ? 'line-through' : 'none',
                      },
                    ]}
                  >
                    {labelFor(ch)}
                  </Text>
                </View>
              ))}
            </View>
            {!isUndone && state?.status === 'applied' && Boolean(state.snapshot) ? (
              <Pressable
                onPress={() => void handleUndoSettings(msgId)}
                accessibilityRole="button"
                accessibilityLabel={t('aiChat.undo')}
                style={({ pressed }) => [
                  styles.settingUndoBtn,
                  {
                    backgroundColor: colors.surface,
                    opacity: pressed ? 0.75 : 1,
                  },
                ]}
              >
                <RotateCcw size={14} color={colors.textPrimary} />
                <Text style={[styles.settingUndoText, { color: colors.textPrimary }]}>
                  {t('aiChat.undo')}
                </Text>
              </Pressable>
            ) : null}
          </View>
        );
      };

      if (!isOwner && (reply?.intent === 'bank_snapshot' || reply?.bankSnapshot)) {
        return null;
      }

      return (
        <View style={styles.assistantMsgWrap}>
          <View style={[styles.assistantBubble, { backgroundColor: colors.cardBg }]}>
            <Text style={[styles.assistantBubbleText, { color: colors.textPrimary }]}>
              {maskMoneyInProse(item.text, hideBalances)}
            </Text>

            {item.fallbackNotice && item.fallbackReason !== 'offline_mode' ? (
              <View
                style={[
                  styles.noticeRow,
                  { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth },
                ]}
              >
                <Text style={[styles.noticeText, { color: colors.textMuted }]}>
                  {item.fallbackNotice}
                </Text>
                {showConfigAction ? (
                  <Pressable
                    onPress={openSettingsModal}
                    accessibilityRole="button"
                    accessibilityLabel={t('aiChat.open_settings')}
                    hitSlop={8}
                    style={styles.inlineLinkBtn}
                  >
                    <Text style={[styles.inlineLinkText, { color: colors.brandText }]}>
                      {t('aiChat.open_settings')}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>

          {reply?.agentSummary || (pendingConfirmationsByMsgId[item.id]?.length ?? 0) > 0 ? (
            <AgentActionsCard
              summary={reply?.agentSummary}
              pendingConfirmations={pendingConfirmationsByMsgId[item.id] ?? []}
              isOwner={isOwner}
              canUndo={hasAgentUndoEntries(agentUndoByMsgIdRef.current[item.id])}
              isUndone={agentActionStateByMsgId[item.id] === 'undone'}
              isBusy={Boolean(busyMsgIds[item.id])}
              onUndo={() => void handleUndoAgentActions(item.id)}
              onConfirm={(conf) => void handleConfirmAgentAction(item.id, conf)}
              onCancelConfirmation={(confId) => handleCancelAgentConfirmation(item.id, confId)}
              onNavigate={handleAgentNavigate}
            />
          ) : null}
          {showSettingCard && reply.settingChanges
            ? renderSettingChangesCard(item.id, reply.settingChanges)
            : null}
          {showPurchaseDrafts && renderDraftsCard(item.id, reply.drafts)}
          {reply?.safeToSpend ? renderSafeToSpendCard(item, reply.safeToSpend) : null}
          {reply?.spendingBreakdown
            ? renderSpendingBreakdownCard(reply.spendingBreakdown)
            : null}
          {isOwner && reply?.bankSnapshot
            ? renderBankSnapshotCard(
                reply.bankSnapshot,
                reply.bankSnapshotFocus ?? 'overview',
              )
            : null}
          {showBillCard && reply.billMatch
            ? renderBillMatchCard(
                item.id,
                reply.billMatch.candidates,
                reply.billMatch.bestMatch,
              )
            : null}
        </View>
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      colors,
      isDark,
      language,
      hideBalances,
      formatMoney,
      isOwner,
      saveStateByMsgId,
      settingStateByMsgId,
      agentActionStateByMsgId,
      pendingConfirmationsByMsgId,
      busyMsgIds,
      simSelectionByMsgId,
      selectedBillIdByMsgId,
      confirmedBills,
      tagById,
      openSettingsModal,
      handleSaveDrafts,
      handleConfirmBillPaid,
      handleUndoSaved,
      handleUndoSettings,
      handleUndoAgentActions,
      handleConfirmAgentAction,
      handleCancelAgentConfirmation,
      handleAgentNavigate,
      handleSelectSimPreset,
      handleSelectBillCandidate,
      t,
    ],
  );

  const isOfflineMode = draftMode === 'offline' || draftProvider === 'offline';
  const historyBadgeBg = compositeHex(colors.brand, colors.bg, isDark ? 0.22 : 0.14);
  const historyBadgeFg = ensureBadgeTextTone(colors.brandText, historyBadgeBg, isDark);
  const historyCountLabel =
    activeConversations.length > 99 ? '99+' : String(activeConversations.length);
  const historyA11yLabel =
    activeConversations.length > 0
      ? `${t('aiChatHist.history_a11y')} (${historyCountLabel})`
      : t('aiChatHist.history_a11y');

  return (
    <View style={[styles.root, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {/* Header */}
      <View style={[styles.headerOuter, { borderBottomColor: colors.border }]}>
        <View
          style={[
            styles.headerInner,
            { paddingHorizontal: isCompact ? 10 : 14 },
          ]}
        >
          <Pressable
            onPress={handleBack}
            accessibilityRole="button"
            accessibilityLabel={t('aiChat.back')}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.headerIconBtn,
              {
                backgroundColor: hovered ? colors.surface : 'transparent',
                opacity: pressed ? 0.65 : 1,
              },
            ]}
          >
            <ArrowLeft size={21} color={colors.textPrimary} />
          </Pressable>

          <View style={styles.headerTitleRow}>
            {!isCompact ? <PrumoAiAvatar size={32} animated /> : null}
            <View style={styles.headerTitleCol}>
              <Text
                style={[styles.headerTitle, { color: colors.textPrimary }]}
                numberOfLines={1}
              >
                {t('aiChat.title')}
              </Text>
              <Pressable
                onPress={openSettingsModal}
                accessibilityRole="button"
                accessibilityLabel={t('aiChat.settings_a11y')}
                hitSlop={{ top: 12, bottom: 16, left: 6, right: 6 }}
              >
                <Text
                  style={[styles.headerSubtitle, { color: colors.textMuted }]}
                  numberOfLines={1}
                >
                  {activeProviderLabel}
                </Text>
              </Pressable>
            </View>
          </View>

          <View style={styles.headerRight}>
            {messages.length > 0 && !isCompact ? (
              <Pressable
                onPress={handleStartNewChat}
                accessibilityRole="button"
                accessibilityLabel={t('aiChatHist.new_chat')}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.headerIconBtn,
                  {
                    backgroundColor: hovered ? colors.surface : 'transparent',
                    opacity: pressed ? 0.65 : 1,
                  },
                ]}
              >
                <SquarePen size={18} color={colors.textSecondary} />
              </Pressable>
            ) : null}

            <Pressable
              onPress={openHistorySheet}
              accessibilityRole="button"
              accessibilityLabel={historyA11yLabel}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.headerIconBtn,
                {
                  backgroundColor: hovered ? colors.surface : 'transparent',
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <History size={19} color={colors.textPrimary} />
              {activeConversations.length > 0 ? (
                <View
                  style={[
                    styles.historyCountBadge,
                    { backgroundColor: historyBadgeBg },
                  ]}
                  importantForAccessibility="no-hide-descendants"
                >
                  <Text style={[styles.historyCountBadgeText, { color: historyBadgeFg }]}>
                    {historyCountLabel}
                  </Text>
                </View>
              ) : null}
            </Pressable>

            <Pressable
              onPress={openSettingsModal}
              accessibilityRole="button"
              accessibilityLabel={t('aiChat.settings_a11y')}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.headerIconBtn,
                {
                  backgroundColor: hovered ? colors.surface : 'transparent',
                  opacity: pressed ? 0.65 : 1,
                },
              ]}
            >
              <SlidersHorizontal size={19} color={colors.textPrimary} />
            </Pressable>
          </View>
        </View>
      </View>

      {/* Main Chat Body + Composer */}
      <KeyboardAvoidingView
        style={styles.flex1}
        behavior={
          Platform.OS === 'ios'
            ? 'padding'
            : Platform.OS === 'android'
              ? 'height'
              : undefined
        }
      >
        {messages.length === 0 ? (
          <ScrollView
            style={[styles.flex1, { backgroundColor: isDark ? colors.bg : colors.surface }]}
            contentContainerStyle={styles.emptyScrollContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            <View style={[styles.emptyCard, { backgroundColor: colors.cardBg }]}>
              <View style={styles.emptyTitleRow}>
                <PrumoAiAvatar size={38} animated />
                <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                  {t('aiChat.empty_title')}
                </Text>
              </View>
              <Text style={[styles.emptySubtitle, { color: colors.textSecondary }]}>
                {t('aiChat.empty_subtitle')}
              </Text>
            </View>

            {recentConversationRows.length > 0 ? (
              <View style={styles.recentSection}>
                <View style={styles.recentHeaderRow}>
                  <Text style={[styles.starterLabel, { color: colors.textMuted }]}>
                    {t('aiChatHist.recent_heading')}
                  </Text>
                  <Pressable
                    onPress={openHistorySheet}
                    accessibilityRole="button"
                    accessibilityLabel={t('aiChatHist.view_all')}
                    style={({ pressed }: WebPressableState) => [
                      styles.recentViewAllBtn,
                      { opacity: pressed ? 0.65 : 1 },
                    ]}
                  >
                    <Text style={[styles.recentViewAllText, { color: colors.brandText }]}>
                      {t('aiChatHist.view_all')}
                    </Text>
                  </Pressable>
                </View>

                <View style={[styles.recentCard, { backgroundColor: colors.cardBg }]}>
                  {recentConversationRows.map((row, idx) => {
                    const bucketLabel = t(RECENCY_BUCKET_LABEL_KEYS[row.bucket]);
                    const safeTitle = maskChatMoneyText(
                      row.title || t('aiChatHist.untitled'),
                      hideBalances,
                    );
                    const safePreview = maskChatMoneyText(row.preview, hideBalances);
                    const rowA11yLabel =
                      row.messageCount === 1
                        ? interpolate(t('aiChatHist.a11y_row_one'), {
                            title: safeTitle,
                            bucket: bucketLabel,
                          })
                        : interpolate(t('aiChatHist.a11y_row'), {
                            title: safeTitle,
                            bucket: bucketLabel,
                            count: row.messageCount,
                          });
                    const countText =
                      row.messageCount === 1
                        ? t('aiChatHist.msg_count_one')
                        : interpolate(t('aiChatHist.msg_count_many'), {
                            count: row.messageCount,
                          });

                    return (
                      <Pressable
                        key={row.id}
                        onPress={() => handleSelectConversation(row.id)}
                        accessibilityRole="button"
                        accessibilityLabel={rowA11yLabel}
                        style={({ pressed, hovered }: WebPressableState) => [
                          styles.recentRow,
                          idx > 0 && {
                            borderTopWidth: StyleSheet.hairlineWidth,
                            borderTopColor: colors.border,
                          },
                          {
                            backgroundColor: hovered ? colors.surface : 'transparent',
                            opacity: pressed ? 0.72 : 1,
                          },
                        ]}
                      >
                        <View style={styles.recentRowTop}>
                          <Text
                            style={[styles.recentRowTitle, { color: colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {safeTitle}
                          </Text>
                          <Text
                            style={[styles.recentRowBucket, { color: colors.textMuted }]}
                            numberOfLines={1}
                          >
                            {bucketLabel}
                          </Text>
                        </View>
                        {safePreview.length > 0 ? (
                          <Text
                            style={[styles.recentRowPreview, { color: colors.textSecondary }]}
                            numberOfLines={1}
                          >
                            {safePreview}
                          </Text>
                        ) : null}
                        <Text style={[styles.recentRowMeta, { color: colors.textMuted }]}>
                          {countText}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            <View style={styles.starterSection}>
              <Text style={[styles.starterLabel, { color: colors.textMuted }]}>
                {t('aiChat.starter_label')}
              </Text>
              <View style={styles.starterGrid}>
                {starterPrompts.map((prompt) => (
                  <Pressable
                    key={prompt.text}
                    disabled={isSending}
                    onPress={() => void handleSendMessage(prompt.text)}
                    accessibilityRole="button"
                    accessibilityLabel={prompt.text}
                    style={({ pressed, hovered }: WebPressableState) => [
                      styles.starterChip,
                      {
                        backgroundColor: hovered ? colors.surface : colors.cardBg,
                        opacity: isSending ? 0.5 : pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <VividFeatureIcon name={prompt.icon} size={26} />
                    <Text style={[styles.starterChipText, { color: colors.textPrimary }]}>
                      {prompt.text}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </View>
          </ScrollView>
        ) : (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={(item) => item.id}
            renderItem={renderMessage}
            style={[styles.flex1, { backgroundColor: isDark ? colors.bg : colors.surface }]}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            onLayout={handleListLayout}
            onScroll={handleListScroll}
            scrollEventThrottle={32}
            onContentSizeChange={handleContentSizeChange}
            ListFooterComponent={
              isSending || saveToastClearance ? (
                <View>
                  {isSending ? (
                    <View style={styles.thinkingRow}>
                      <ActivityIndicator size="small" color={colors.brandText} />
                      <Text style={[styles.thinkingText, { color: colors.textMuted }]}>
                        {liveStepLabel || t('aiChat.thinking')}
                      </Text>
                    </View>
                  ) : null}
                  {saveToastClearance ? <View style={styles.toastClearanceSpacer} /> : null}
                </View>
              ) : null
            }
          />
        )}

        {/* Composer Bar */}
        <View
          style={[
            styles.composerOuter,
            {
              backgroundColor: colors.bg,
              borderTopColor: colors.border,
              paddingBottom: Math.max(insets.bottom, 10),
            },
          ]}
        >
          <View style={styles.composerInner}>
            <TextInput
              value={inputText}
              onChangeText={setInputText}
              placeholder={t('aiChat.input_placeholder')}
              placeholderTextColor={colors.textMuted}
              returnKeyType="send"
              onSubmitEditing={() => void handleSendMessage()}
              blurOnSubmit={false}
              accessibilityLabel={t('aiChat.input_placeholder')}
              style={[
                styles.composerInput,
                {
                  backgroundColor: colors.surface,
                  color: colors.textPrimary,
                },
              ]}
            />
            <Pressable
              onPress={() => void handleSendMessage()}
              disabled={!inputText.trim() || isSending}
              accessibilityRole="button"
              accessibilityLabel={t('aiChat.send_a11y')}
              style={({ pressed }: WebPressableState) => [
                styles.sendBtn,
                {
                  backgroundColor: colors.brand,
                  opacity: !inputText.trim() || isSending ? 0.45 : pressed ? 0.82 : 1,
                },
              ]}
            >
              <Send size={18} color={colors.brandOn} strokeWidth={2.2} />
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* AI Provider Settings Modal */}
      <ResponsiveModal
        visible={isSettingsOpen}
        onClose={() => {
          if (!isSavingSettings) setIsSettingsOpen(false);
        }}
        maxWidth={500}
      >
        <ScrollView
          contentContainerStyle={styles.modalScroll}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.modalHeader}>
            <View style={styles.modalHeaderText}>
              <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
                {t('aiChat.settings_title')}
              </Text>
              <Text style={[styles.modalSubtitle, { color: colors.textSecondary }]}>
                {isAuthenticated
                  ? t('aiChat.settings_subtitle')
                  : t('aiChat.settings_subtitle_local')}
              </Text>
            </View>
            <Pressable
              onPress={() => setIsSettingsOpen(false)}
              disabled={isSavingSettings}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              style={styles.headerIconBtn}
            >
              <X size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          {/* Connection Mode Selector */}
          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
            {t('aiChat.mode_label')}
          </Text>
          <View style={styles.chipWrapRow}>
            {(isAuthenticated
              ? ([
                  { id: 'cloud_proxy', label: t('aiChat.mode_cloud') },
                  { id: 'direct', label: t('aiChat.mode_direct') },
                  { id: 'offline', label: t('aiChat.mode_offline') },
                ] as const)
              : ([
                  { id: 'direct', label: t('aiChat.mode_direct') },
                  { id: 'offline', label: t('aiChat.mode_offline') },
                ] as const)
            ).map((opt) => {
              const selected = draftMode === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => handleSelectDraftMode(opt.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={({ pressed }: WebPressableState) => [
                    styles.selectChip,
                    {
                      backgroundColor: selected ? colors.brand : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.selectChipText,
                      { color: selected ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Provider Selector */}
          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 18 }]}>
            {t('aiChat.provider_label')}
          </Text>
          <View style={styles.chipWrapRow}>
            {(
              [
                { id: 'google', label: t('aiChat.provider_google') },
                { id: 'openai', label: t('aiChat.provider_openai') },
                { id: 'anthropic', label: t('aiChat.provider_anthropic') },
                { id: 'custom', label: t('aiChat.provider_custom') },
                { id: 'offline', label: t('aiChat.provider_offline') },
              ] as const
            ).map((opt) => {
              const selected = draftProvider === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => handleSelectDraftProvider(opt.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  style={({ pressed }: WebPressableState) => [
                    styles.selectChip,
                    {
                      backgroundColor: selected ? colors.brand : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.selectChipText,
                      { color: selected ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {!isOfflineMode && (
            <>
              {/* Model Override */}
              <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 18 }]}>
                {t('aiChat.model_label')}
              </Text>
              <TextInput
                value={draftModel}
                onChangeText={setDraftModel}
                placeholder={getDefaultModelForProvider(draftProvider)}
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={t('aiChat.model_label')}
                style={[
                  styles.modalInput,
                  {
                    backgroundColor: colors.surface,
                    color: colors.textPrimary,
                  },
                ]}
              />

              {/* Custom Base URL (only for custom provider in direct mode) */}
              {draftMode === 'direct' && draftProvider === 'custom' && (
                <>
                  <Text
                    style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 16 }]}
                  >
                    {t('aiChat.custom_url_label')}
                  </Text>
                  <TextInput
                    value={draftCustomEndpoint}
                    onChangeText={(val) => {
                      setDraftCustomEndpoint(val);
                      if (settingsError) setSettingsError(null);
                    }}
                    placeholder={t('aiChat.custom_url_placeholder')}
                    placeholderTextColor={colors.textMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    accessibilityLabel={t('aiChat.custom_url_label')}
                    style={[
                      styles.modalInput,
                      {
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                      },
                    ]}
                  />
                </>
              )}

              {/* Masked API Key Input (Direct Mode) */}
              {draftMode === 'direct' && (
                <>
                  <Text
                    style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 16 }]}
                  >
                    {t('aiChat.api_key_label')}
                  </Text>
                  <TextInput
                    value={draftApiKey}
                    onChangeText={setDraftApiKey}
                    placeholder={t('aiChat.api_key_placeholder')}
                    placeholderTextColor={colors.textMuted}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="off"
                    accessibilityLabel={t('aiChat.api_key_label')}
                    style={[
                      styles.modalInput,
                      {
                        backgroundColor: colors.surface,
                        color: colors.textPrimary,
                      },
                    ]}
                  />
                  {draftProvider === providerConfig.provider && Boolean(providerConfig.apiKey) && (
                    <Text style={[styles.helperHint, { color: colors.textMuted }]}>
                      {t('aiChat.api_key_saved_hint')}
                    </Text>
                  )}
                </>
              )}
            </>
          )}

          {Boolean(settingsError) && (
            <Text style={[styles.errorText, { color: dangerColor }]}>{settingsError}</Text>
          )}

          <View style={styles.modalFooterRow}>
            {Boolean(
              (draftProvider === providerConfig.provider && providerConfig.apiKey) ||
                draftApiKey.trim(),
            ) &&
            draftMode === 'direct' &&
            !isOfflineMode ? (
              <Pressable
                onPress={() => void handleClearApiKey()}
                disabled={isSavingSettings}
                accessibilityRole="button"
                accessibilityLabel={t('aiChat.clear_key')}
                style={({ pressed }: WebPressableState) => [
                  styles.secondaryActionBtn,
                  styles.modalBtnFlex,
                  {
                    backgroundColor: colors.surface,
                    opacity: isSavingSettings ? 0.55 : pressed ? 0.78 : 1,
                  },
                ]}
              >
                <Text
                  style={[styles.secondaryActionBtnText, { color: colors.textPrimary }]}
                  numberOfLines={1}
                >
                  {t('aiChat.clear_key')}
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              onPress={() => void handleSaveSettings()}
              disabled={isSavingSettings}
              accessibilityRole="button"
              accessibilityLabel={t('common.save')}
              style={({ pressed }: WebPressableState) => [
                styles.primaryActionBtn,
                styles.modalBtnFlexPrimary,
                {
                  backgroundColor: colors.brand,
                  opacity: isSavingSettings ? 0.65 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {isSavingSettings ? (
                <ActivityIndicator size="small" color={colors.brandOn} />
              ) : (
                <Text
                  style={[styles.primaryActionBtnText, { color: colors.brandOn }]}
                  numberOfLines={1}
                >
                  {t('common.save')}
                </Text>
              )}
            </Pressable>
          </View>
        </ScrollView>
      </ResponsiveModal>

      {/* Chat History Sheet */}
      <AiChatHistorySheet
        visible={isHistoryOpen && !isSettingsOpen}
        onClose={() => setIsHistoryOpen(false)}
        conversations={activeConversations}
        activeConversationId={activeConversationId}
        onSelectConversation={handleSelectConversation}
        onNewConversation={handleStartNewChat}
        onRenameConversation={handleRenameConversation}
        onDeleteConversation={handleDeleteConversation}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
    ...(Platform.OS === 'web'
      ? {
          height: '100dvh' as unknown as number,
          maxHeight: '100dvh' as unknown as number,
          overflow: 'hidden' as const,
        }
      : {}),
  },
  flex1: { flex: 1, minHeight: 0 },
  headerOuter: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    width: '100%',
  },
  headerInner: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    gap: 8,
  },
  headerIconBtn: {
    position: 'relative',
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  historyCountBadge: {
    position: 'absolute',
    top: 4,
    right: 3,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyCountBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
    fontVariant: ['tabular-nums'],
  },
  headerTitleRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  actionCard: {
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  settingCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  settingCardTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  settingStatusText: {
    fontSize: 12,
    fontWeight: '700',
  },
  settingChangeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  settingChangeLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '600',
  },
  settingUndoBtn: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
  settingUndoText: {
    fontSize: 13,
    fontWeight: '600',
  },
  headerTitle: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
  },
  headerSubtitle: {
    fontSize: 12,
    fontWeight: '500',
    marginTop: 1,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
  },
  emptyScrollContent: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 24,
    paddingBottom: 24,
    gap: 20,
  },
  emptyCard: {
    borderRadius: 16,
    padding: 18,
    gap: 8,
  },
  emptyTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    flexShrink: 1,
  },
  emptySubtitle: {
    fontSize: 14,
    lineHeight: 20,
  },
  recentSection: {
    gap: 8,
  },
  recentHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingRight: 4,
  },
  recentViewAllBtn: {
    minHeight: 44,
    paddingHorizontal: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  recentViewAllText: {
    fontSize: 13,
    fontWeight: '600',
  },
  recentCard: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  recentRow: {
    minHeight: 52,
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 3,
    justifyContent: 'center',
  },
  recentRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  recentRowTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: '600',
    lineHeight: 19,
  },
  recentRowBucket: {
    fontSize: 12,
    fontWeight: '500',
    flexShrink: 0,
  },
  recentRowPreview: {
    fontSize: 13,
    lineHeight: 18,
  },
  recentRowMeta: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  starterSection: {
    gap: 10,
  },
  starterLabel: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 4,
  },
  starterGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  starterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 46,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    flexShrink: 1,
    maxWidth: '100%',
  },
  starterChipText: {
    fontSize: 14,
    fontWeight: '500',
    flexShrink: 1,
  },
  listContent: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingTop: 16,
    paddingBottom: 16,
    gap: 14,
  },
  toastClearanceSpacer: {
    height: 128,
  },
  userMsgWrap: {
    alignItems: 'flex-end',
  },
  userBubble: {
    maxWidth: '85%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  userBubbleText: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '500',
  },
  assistantMsgWrap: {
    alignItems: 'stretch',
    gap: 10,
  },
  assistantBubble: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
  },
  assistantBubbleText: {
    fontSize: 15,
    lineHeight: 22,
  },
  noticeRow: {
    paddingTop: 8,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  noticeText: {
    fontSize: 12,
    lineHeight: 17,
    flexShrink: 1,
    minWidth: 0,
  },
  inlineLinkBtn: {
    minHeight: 32,
    justifyContent: 'center',
  },
  inlineLinkText: {
    fontSize: 12,
    fontWeight: '700',
  },
  thinkingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  thinkingText: {
    fontSize: 13,
    fontWeight: '500',
  },
  richCard: {
    borderRadius: 16,
    padding: 16,
    gap: 10,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardSectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
    minWidth: 0,
  },
  statusChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    flexShrink: 0,
  },
  statusChipText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  draftList: {
    gap: 10,
  },
  draftRow: {
    gap: 6,
  },
  draftTopLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
  },
  draftDesc: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontWeight: '600',
  },
  draftAmount: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  chipWrapRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  metaChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  metaChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  draftDateText: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  totalRow: {
    paddingTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  totalLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  totalAmount: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  cardActionRow: {
    marginTop: 2,
    flexDirection: 'row',
    gap: 8,
  },
  primaryActionBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  primaryActionBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryActionBtn: {
    flex: 1,
    minHeight: 44,
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  secondaryActionBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
  heroAmount: {
    fontSize: 26,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  heroAmountCompact: {
    fontSize: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  cardSubMeta: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  metricSplitRow: {
    paddingTop: 12,
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  metricCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  metricDividerV: {
    width: StyleSheet.hairlineWidth,
    alignSelf: 'stretch',
  },
  metricLabel: {
    fontSize: 12,
    fontWeight: '500',
  },
  metricValue: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  simBox: {
    paddingTop: 12,
    marginTop: 2,
    gap: 10,
  },
  simTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  simChip: {
    minHeight: 44,
    minWidth: 58,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  simChipText: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  simOutputRow: {
    paddingTop: 10,
    marginTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  breakdownSection: {
    paddingTop: 12,
    marginTop: 2,
    gap: 10,
  },
  subSectionLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  tagBarRow: {
    gap: 5,
  },
  tagBarTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tagNameWrap: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  tagDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    flexShrink: 0,
  },
  tagNameText: {
    fontSize: 14,
    fontWeight: '600',
    flexShrink: 1,
    minWidth: 0,
  },
  tagAmountText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  progressTrack: {
    height: 6,
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 4,
  },
  budgetSubText: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  merchantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  merchantName: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: '500',
  },
  merchantMeta: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  merchantAmount: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  billTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    fontWeight: '700',
  },
  altBillsWrap: {
    paddingTop: 12,
    marginTop: 2,
    gap: 8,
  },
  altBillChip: {
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    justifyContent: 'center',
    maxWidth: '100%',
  },
  altBillChipText: {
    fontSize: 13,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  composerOuter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    paddingHorizontal: 12,
  },
  composerInner: {
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  composerInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    maxHeight: 110,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
  },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  modalScroll: {
    padding: 20,
    paddingBottom: 28,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 18,
  },
  modalHeaderText: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  modalTitle: {
    fontSize: 20,
    fontWeight: '700',
  },
  modalSubtitle: {
    fontSize: 13,
    lineHeight: 19,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 8,
  },
  selectChip: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    justifyContent: 'center',
  },
  selectChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  modalInput: {
    minHeight: 44,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  helperHint: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 8,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 12,
  },
  modalFooterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 22,
  },
  modalBtnFlex: {
    flexGrow: 1,
    flexBasis: 110,
    paddingHorizontal: 12,
  },
  modalBtnFlexPrimary: {
    flexGrow: 1.4,
    flexBasis: 140,
    paddingHorizontal: 12,
  },
  bankCardHeaderRow: {
    flexWrap: 'wrap',
    rowGap: 6,
  },
  bankHeaderTitleWrap: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 140,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  bankStatusChip: {
    maxWidth: '100%',
    flexShrink: 1,
  },
  bankRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  bankRowTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  bankRowTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  bankRowMeta: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  bankRowAmount: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
});
