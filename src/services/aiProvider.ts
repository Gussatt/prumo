import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import {
  buildAiChatSystemPrompt,
  parseAiChatStructuredResponse,
  runLocalAssistantTurn,
  type AiAssistantContext,
  type AiAssistantReply,
  type AiLanguage,
} from '../utils/aiFinanceAssistant';

export const AI_PROVIDER_STORAGE_KEY = '@prumo_ai_provider_v1';
export const AI_REQUEST_TIMEOUT_MS = 25_000;
export const AI_RETRY_DELAY_MS = 600;
const MAX_RETRY_DELAY_MS = 5_000;
const RETRYABLE_HTTP_STATUSES = new Set([429, 502, 503, 504]);

export type AiProviderId = 'google' | 'openai' | 'anthropic' | 'custom' | 'offline';
export type AiConnectionMode = 'direct' | 'cloud_proxy' | 'offline';

export interface AiProviderConfig {
  mode: AiConnectionMode;
  provider: AiProviderId;
  model: string;
  apiKey: string;
  customEndpoint: string;
}

export interface AiChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

export type AiFallbackReason =
  | 'offline_mode'
  | 'missing_api_key'
  | 'missing_session'
  | 'invalid_endpoint'
  | 'network_error'
  | 'timeout'
  | 'http_error'
  | 'invalid_response';

export interface SendAiChatMessageParams {
  message: string;
  history?: readonly AiChatHistoryItem[];
  context: AiAssistantContext;
  config?: Partial<AiProviderConfig>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
  accessToken?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

export interface AiChatSendResult {
  reply: AiAssistantReply;
  provider: AiProviderId;
  mode: AiConnectionMode;
  model: string;
  usedFallback: boolean;
  fallbackReason?: AiFallbackReason;
  fallbackNotice?: string;
}

export interface CustomEndpointValidationResult {
  valid: boolean;
  normalizedUrl: string | null;
  reason?: string;
}

const DEFAULT_MODELS: Record<AiProviderId, string> = {
  google: 'gemini-3.5-flash-lite',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-3-5-haiku-latest',
  custom: 'gpt-4o-mini',
  offline: 'local-rules-v1',
};

const DEPRECATED_GOOGLE_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]);

export const DEFAULT_AI_PROVIDER_CONFIG: AiProviderConfig = {
  mode: 'direct',
  provider: 'google',
  model: DEFAULT_MODELS.google,
  apiKey: '',
  customEndpoint: '',
};

const VALID_PROVIDERS = new Set<AiProviderId>([
  'google',
  'openai',
  'anthropic',
  'custom',
  'offline',
]);

const VALID_MODES = new Set<AiConnectionMode>(['direct', 'cloud_proxy', 'offline']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const MODEL_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/;

function isValidModelName(raw: string): boolean {
  return MODEL_NAME_RE.test(raw) && !raw.includes('..');
}

export function getDefaultModelForProvider(provider: AiProviderId): string {
  return DEFAULT_MODELS[provider] ?? DEFAULT_MODELS.google;
}

/**
 * Redact API keys, Bearer tokens, JWTs, header-formatted keys, and query-string key tokens from error text.
 */
export function redactAiSecret(
  rawText: string,
  extraSecrets: readonly (string | undefined | null)[] = [],
): string {
  let out = typeof rawText === 'string' ? rawText : String(rawText ?? '');

  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.trim().length > 0) {
      out = out.split(secret).join('[REDACTED]');
      out = out.split(secret.trim()).join('[REDACTED]');
    }
  }

  out = out
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/((?:x-goog-api-key|x-api-key|apikey)\s*[:=]\s*)[^\s,;'"&)\]}]+/gi, '$1[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]')
    .replace(/\bsk-(?:ant-|proj-)?[0-9A-Za-z_-]{12,}\b/g, '[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g, '[REDACTED]')
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s'")\]}]+/gi, '$1[REDACTED]');

  return out;
}

/**
 * Enforce HTTPS for custom OpenAI-compatible endpoints, allowing HTTP only on loopback hosts.
 */
export function validateCustomEndpointUrl(rawUrl: string): CustomEndpointValidationResult {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, normalizedUrl: null, reason: 'Endpoint URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, normalizedUrl: null, reason: 'Invalid endpoint URL.' };
  }

  if (parsed.username || parsed.password) {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Endpoint URL must not contain embedded credentials.',
    };
  }

  const protocol = parsed.protocol.toLowerCase();
  const host = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host);

  if (protocol !== 'https:' && !(protocol === 'http:' && isLoopback)) {
    return {
      valid: false,
      normalizedUrl: null,
      reason: 'Custom endpoints must use https:// (http:// is allowed only for localhost/127.0.0.1/[::1]).',
    };
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  if (!basePath) {
    parsed.pathname = '/v1/chat/completions';
  } else if (basePath.endsWith('/chat/completions')) {
    parsed.pathname = basePath;
  } else {
    parsed.pathname = `${basePath}/chat/completions`;
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

function sanitizeConfig(raw: Partial<AiProviderConfig> | null | undefined): AiProviderConfig {
  const provider: AiProviderId =
    raw?.provider && VALID_PROVIDERS.has(raw.provider)
      ? raw.provider
      : DEFAULT_AI_PROVIDER_CONFIG.provider;

  let mode: AiConnectionMode =
    raw?.mode && VALID_MODES.has(raw.mode) ? raw.mode : DEFAULT_AI_PROVIDER_CONFIG.mode;
  if (provider === 'offline') {
    mode = 'offline';
  }

  const rawModel = typeof raw?.model === 'string' ? raw.model.trim() : '';
  const isDeprecatedGoogleModel =
    provider === 'google' && DEPRECATED_GOOGLE_MODELS.has(rawModel.toLowerCase());
  const model =
    isValidModelName(rawModel) && !isDeprecatedGoogleModel
      ? rawModel
      : getDefaultModelForProvider(provider);

  const apiKey = typeof raw?.apiKey === 'string' ? raw.apiKey.trim() : '';
  const customEndpoint =
    typeof raw?.customEndpoint === 'string' ? raw.customEndpoint.trim() : '';

  return {
    mode,
    provider,
    model,
    apiKey,
    customEndpoint,
  };
}

interface StoredAiProviderConfigState {
  config: AiProviderConfig;
  hasStoredConfig: boolean;
}

async function loadStoredAiProviderConfigState(): Promise<StoredAiProviderConfigState> {
  try {
    const raw = await AsyncStorage.getItem(AI_PROVIDER_STORAGE_KEY);
    if (!raw) {
      return { config: { ...DEFAULT_AI_PROVIDER_CONFIG }, hasStoredConfig: false };
    }
    const parsed = JSON.parse(raw) as Partial<AiProviderConfig>;
    return { config: sanitizeConfig(parsed), hasStoredConfig: true };
  } catch {
    return { config: { ...DEFAULT_AI_PROVIDER_CONFIG }, hasStoredConfig: false };
  }
}

export interface EffectiveAiConfigOptions {
  hasStoredConfig: boolean;
  isAuthenticated: boolean;
  cloudProxyAvailable?: boolean;
}

/**
 * Pure session-aware policy for AI connection mode:
 * - Logged out: never expose or use `cloud_proxy` (coerces to `direct` without erasing saved prefs).
 * - Logged in (with cloud proxy available): auto-select `cloud_proxy` (Google Gemini) when no
 *   config is saved yet OR when saved `direct` mode has no API key (e.g., an old unkeyed default).
 *   Explicit `offline`, `custom`, or keyed `direct` configs are always preserved.
 */
export function resolveEffectiveAiProviderConfig(
  stored: AiProviderConfig,
  options: EffectiveAiConfigOptions,
): AiProviderConfig {
  const cloudProxyAvailable =
    options.cloudProxyAvailable ??
    isValidSupabaseProxyUrl((process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').trim());

  if (!options.isAuthenticated) {
    if (stored.mode === 'cloud_proxy') {
      return { ...stored, mode: 'direct' };
    }
    return { ...stored };
  }

  if (!cloudProxyAvailable) {
    return { ...stored };
  }

  if (!options.hasStoredConfig) {
    return {
      mode: 'cloud_proxy',
      provider: 'google',
      model: getDefaultModelForProvider('google'),
      apiKey: '',
      customEndpoint: '',
    };
  }

  if (stored.mode === 'direct' && stored.provider !== 'custom' && !stored.apiKey.trim()) {
    return {
      ...stored,
      mode: 'cloud_proxy',
    };
  }

  return { ...stored };
}

export async function loadAiProviderConfig(): Promise<AiProviderConfig> {
  const { config } = await loadStoredAiProviderConfigState();
  return config;
}

export async function loadAiProviderConfigForSession(options: {
  isAuthenticated: boolean;
  cloudProxyAvailable?: boolean;
}): Promise<AiProviderConfig> {
  const { config, hasStoredConfig } = await loadStoredAiProviderConfigState();
  return resolveEffectiveAiProviderConfig(config, {
    hasStoredConfig,
    isAuthenticated: options.isAuthenticated,
    cloudProxyAvailable: options.cloudProxyAvailable,
  });
}

export async function saveAiProviderConfig(
  patch: Partial<AiProviderConfig>,
): Promise<AiProviderConfig> {
  const current = await loadAiProviderConfig();
  const nextProvider =
    patch.provider && VALID_PROVIDERS.has(patch.provider)
      ? patch.provider
      : current.provider;
  const providerChanged = patch.provider !== undefined && patch.provider !== current.provider;

  const merged = sanitizeConfig({
    ...current,
    ...patch,
    apiKey:
      patch.apiKey !== undefined
        ? patch.apiKey
        : providerChanged
          ? ''
          : current.apiKey,
    model:
      patch.model !== undefined
        ? patch.model
        : providerChanged
          ? getDefaultModelForProvider(nextProvider)
          : current.model,
  });

  await AsyncStorage.setItem(AI_PROVIDER_STORAGE_KEY, JSON.stringify(merged));
  return merged;
}

export async function clearAiProviderConfig(): Promise<void> {
  await AsyncStorage.removeItem(AI_PROVIDER_STORAGE_KEY);
}

function formatFallbackNotice(
  reason: AiFallbackReason,
  lang: AiLanguage,
  detail?: string,
): string {
  const suffix = detail ? ` (${detail})` : '';
  if (lang === 'en') {
    switch (reason) {
      case 'offline_mode':
        return 'Offline local mode active.';
      case 'missing_api_key':
        return 'No API key configured — using offline local assistant.';
      case 'missing_session':
        return 'Cloud session unavailable — using offline local assistant.';
      case 'invalid_endpoint':
        return 'Invalid custom endpoint — using offline local assistant.';
      case 'timeout':
        return 'AI provider timed out — answered with offline local assistant.';
      case 'http_error':
        return `AI provider returned an error${suffix} — answered with offline local assistant.`;
      case 'invalid_response':
        return 'Could not read AI response — answered with offline local assistant.';
      case 'network_error':
      default:
        return `AI provider unreachable${suffix} — answered with offline local assistant.`;
    }
  }

  switch (reason) {
    case 'offline_mode':
      return 'Modo offline local ativo.';
    case 'missing_api_key':
      return 'Nenhuma chave de API configurada — usando assistente offline local.';
    case 'missing_session':
      return 'Sessão na nuvem indisponível — usando assistente offline local.';
    case 'invalid_endpoint':
      return 'Endpoint personalizado inválido — usando assistente offline local.';
    case 'timeout':
      return 'Tempo limite do provedor de IA excedido — respondido pelo assistente offline.';
    case 'http_error':
      return `Erro do provedor de IA${suffix} — respondido pelo assistente offline.`;
    case 'invalid_response':
      return 'Não foi possível ler a resposta da IA — respondido pelo assistente offline.';
    case 'network_error':
    default:
      return `Provedor de IA inacessível${suffix} — respondido pelo assistente offline.`;
  }
}

function normalizeHistory(history?: readonly AiChatHistoryItem[]): AiChatHistoryItem[] {
  if (!Array.isArray(history) || history.length === 0) return [];
  return history
    .filter(
      (item): item is AiChatHistoryItem =>
        Boolean(item) &&
        (item.role === 'user' || item.role === 'assistant') &&
        typeof item.content === 'string' &&
        item.content.trim().length > 0,
    )
    .slice(-12)
    .map((item) => ({
      role: item.role,
      content: item.content.trim().slice(0, 2000),
    }));
}

async function fetchWithTimeout(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function parseJsonOrThrow<T>(res: Response, label: string): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch {
    throw new InvalidAiResponseError(`Invalid JSON from ${label}`);
  }
}

function isValidSupabaseProxyUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return false;
    const protocol = parsed.protocol.toLowerCase();
    const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    return protocol === 'https:' || (protocol === 'http:' && isLoopback);
  } catch {
    return false;
  }
}

async function callGoogleGemini(params: {
  model: string;
  apiKey: string;
  systemPrompt: string;
  history: AiChatHistoryItem[];
  message: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<string> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const contents = [
    ...params.history.map((h) => ({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.content }],
    })),
    { role: 'user', parts: [{ text: params.message }] },
  ];

  const res = await fetchWithTimeout(
    params.fetchImpl,
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': params.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: params.systemPrompt }] },
        contents,
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
    },
    params.timeoutMs,
  );

  if (!res.ok) {
    throw new HttpStatusError(res.status);
  }

  const json = await parseJsonOrThrow<{
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  }>(res, 'Gemini');
  const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (typeof text !== 'string' || !text.trim()) {
    throw new InvalidAiResponseError('Empty Gemini response');
  }
  return text;
}

async function callOpenAiCompatible(params: {
  endpoint: string;
  model: string;
  apiKey: string;
  systemPrompt: string;
  history: AiChatHistoryItem[];
  message: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<string> {
  const messages = [
    { role: 'system', content: params.systemPrompt },
    ...params.history.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user', content: params.message },
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  const res = await fetchWithTimeout(
    params.fetchImpl,
    params.endpoint,
    {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: params.model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages,
      }),
    },
    params.timeoutMs,
  );

  if (!res.ok) {
    throw new HttpStatusError(res.status);
  }

  const json = await parseJsonOrThrow<{
    choices?: Array<{ message?: { content?: string } }>;
  }>(res, 'OpenAI');
  const text = json?.choices?.[0]?.message?.content;
  if (typeof text !== 'string' || !text.trim()) {
    throw new InvalidAiResponseError('Empty OpenAI response');
  }
  return text;
}

async function callAnthropic(params: {
  model: string;
  apiKey: string;
  systemPrompt: string;
  history: AiChatHistoryItem[];
  message: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<string> {
  const rawMessages = [
    ...params.history.map((h) => ({ role: h.role, content: h.content })),
    { role: 'user' as const, content: params.message },
  ];
  // Anthropic requires alternating roles starting with 'user'
  const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const item of rawMessages) {
    if (messages.length === 0 && item.role !== 'user') continue;
    const prev = messages[messages.length - 1];
    if (prev && prev.role === item.role) {
      prev.content = `${prev.content}\n${item.content}`;
    } else {
      messages.push({ ...item });
    }
  }

  const res = await fetchWithTimeout(
    params.fetchImpl,
    'https://api.anthropic.com/v1/messages',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': params.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: params.model,
        max_tokens: 2048,
        temperature: 0.2,
        system: params.systemPrompt,
        messages,
      }),
    },
    params.timeoutMs,
  );

  if (!res.ok) {
    throw new HttpStatusError(res.status);
  }

  const json = await parseJsonOrThrow<{
    content?: Array<{ type?: string; text?: string }>;
  }>(res, 'Anthropic');
  const textBlock = json?.content?.find((b) => b.type === 'text' && typeof b.text === 'string');
  const text = textBlock?.text;
  if (typeof text !== 'string' || !text.trim()) {
    throw new InvalidAiResponseError('Empty Anthropic response');
  }
  return text;
}

class HttpStatusError extends Error {
  readonly status: number;
  readonly detail?: string;
  constructor(status: number, detail?: string) {
    const clean = typeof detail === 'string' && detail.trim() ? detail.trim().slice(0, 140) : undefined;
    super(clean ? `HTTP ${status}: ${clean}` : `HTTP ${status}`);
    this.status = status;
    this.detail = clean;
  }
}

class InvalidAiResponseError extends Error {}

function isRetryableHttpError(err: unknown): boolean {
  return err instanceof HttpStatusError && RETRYABLE_HTTP_STATUSES.has(err.status);
}

function waitMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function executeWithSingleRetry<T>(
  operation: () => Promise<T>,
  retryDelayMs: number,
): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isRetryableHttpError(err)) {
      throw err;
    }
    await waitMs(retryDelayMs);
    return await operation();
  }
}

function buildFallbackResult(params: {
  message: string;
  context: AiAssistantContext;
  provider: AiProviderId;
  mode: AiConnectionMode;
  model: string;
  reason: AiFallbackReason;
  detail?: string;
  secrets?: readonly (string | undefined | null)[];
}): AiChatSendResult {
  const lang: AiLanguage = params.context.language === 'en' ? 'en' : 'pt';
  const reply = runLocalAssistantTurn(params.message, params.context);
  const redactedDetail = params.detail
    ? redactAiSecret(params.detail, params.secrets)
    : undefined;
  return {
    reply,
    provider: params.provider,
    mode: params.mode,
    model: params.model,
    usedFallback: true,
    fallbackReason: params.reason,
    fallbackNotice: formatFallbackNotice(params.reason, lang, redactedDetail),
  };
}

export interface RawAiJsonTurnParams {
  systemPrompt: string;
  message: string;
  history?: readonly AiChatHistoryItem[];
  language?: AiLanguage;
  config?: Partial<AiProviderConfig>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retryDelayMs?: number;
  accessToken?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

export type RawAiJsonTurnResult =
  | {
      ok: true;
      rawText: string;
      provider: AiProviderId;
      mode: AiConnectionMode;
      model: string;
    }
  | {
      ok: false;
      provider: AiProviderId;
      mode: AiConnectionMode;
      model: string;
      fallbackReason: AiFallbackReason;
      fallbackNotice: string;
    };

/**
 * Low-level JSON turn runner reusing the exact transport, auth-refresh, retry,
 * timeout, and secret-redaction pipeline for both single-turn chat and the ReAct agent loop.
 */
async function resolveEffectiveRequestConfig(
  params: Pick<RawAiJsonTurnParams, 'config' | 'accessToken' | 'supabaseUrl'>,
): Promise<AiProviderConfig> {
  const { config: storedConfig, hasStoredConfig } = await loadStoredAiProviderConfigState();
  const effectiveProvider =
    params.config?.provider && VALID_PROVIDERS.has(params.config.provider)
      ? params.config.provider
      : storedConfig.provider;
  const providerOverridden =
    params.config?.provider !== undefined && params.config.provider !== storedConfig.provider;

  const baseConfig = params.config
    ? sanitizeConfig({
        ...storedConfig,
        ...params.config,
        apiKey:
          params.config.apiKey !== undefined
            ? params.config.apiKey
            : providerOverridden
              ? ''
              : storedConfig.apiKey,
        model:
          params.config.model !== undefined
            ? params.config.model
            : providerOverridden
              ? getDefaultModelForProvider(effectiveProvider)
              : storedConfig.model,
      })
    : storedConfig;

  if (params.config?.mode !== undefined || providerOverridden) {
    return baseConfig;
  }

  const supabaseUrl = (
    params.supabaseUrl ??
    process.env.EXPO_PUBLIC_SUPABASE_URL ??
    ''
  )
    .trim()
    .replace(/\/+$/, '');
  const cloudProxyAvailable = isValidSupabaseProxyUrl(supabaseUrl);

  let isAuthenticated = Boolean(params.accessToken?.trim());
  if (!isAuthenticated && cloudProxyAvailable && supabase) {
    try {
      const sessionRes = await supabase.auth.getSession();
      isAuthenticated = Boolean(sessionRes.data?.session?.access_token?.trim());
    } catch {
      isAuthenticated = false;
    }
  }

  return resolveEffectiveAiProviderConfig(baseConfig, {
    hasStoredConfig,
    isAuthenticated,
    cloudProxyAvailable,
  });
}

export async function requestRawAiJsonTurn(
  params: RawAiJsonTurnParams,
): Promise<RawAiJsonTurnResult> {
  const baseConfig = await resolveEffectiveRequestConfig(params);

  const lang: AiLanguage = params.language === 'en' ? 'en' : 'pt';
  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs =
    typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
      ? params.timeoutMs
      : AI_REQUEST_TIMEOUT_MS;
  const retryDelayMs =
    typeof params.retryDelayMs === 'number' &&
    Number.isFinite(params.retryDelayMs) &&
    params.retryDelayMs >= 0
      ? Math.min(MAX_RETRY_DELAY_MS, params.retryDelayMs)
      : AI_RETRY_DELAY_MS;

  const { mode, provider, model, apiKey, customEndpoint } = baseConfig;

  const fail = (
    reason: AiFallbackReason,
    failProvider: AiProviderId,
    failMode: AiConnectionMode,
    failModel: string,
    detail?: string,
    secrets?: readonly (string | undefined | null)[],
  ): RawAiJsonTurnResult => {
    const redactedDetail = detail ? redactAiSecret(detail, secrets) : undefined;
    return {
      ok: false,
      provider: failProvider,
      mode: failMode,
      model: failModel,
      fallbackReason: reason,
      fallbackNotice: formatFallbackNotice(reason, lang, redactedDetail),
    };
  };

  if (mode === 'offline' || provider === 'offline') {
    return fail('offline_mode', provider, 'offline', getDefaultModelForProvider('offline'));
  }

  const systemPrompt = params.systemPrompt;
  const history = normalizeHistory(params.history);

  if (mode === 'cloud_proxy') {
    let accessToken = params.accessToken?.trim() || '';
    if (!accessToken && supabase) {
      try {
        const sessionRes = await supabase.auth.getSession();
        accessToken = sessionRes.data.session?.access_token?.trim() || '';
      } catch {
        accessToken = '';
      }
    }

    const supabaseUrl = (
      params.supabaseUrl ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    const supabaseAnonKey = (
      params.supabaseAnonKey ??
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??
      ''
    ).trim();

    if (!accessToken || !supabaseUrl) {
      return fail('missing_session', provider, mode, model, undefined, [
        accessToken,
        supabaseAnonKey,
      ]);
    }

    if (!isValidSupabaseProxyUrl(supabaseUrl)) {
      return fail('invalid_endpoint', provider, mode, model, undefined, [
        accessToken,
        supabaseAnonKey,
      ]);
    }

    const secrets = [accessToken, supabaseAnonKey, apiKey];
    const proxyProvider =
      provider === 'google' || provider === 'openai' || provider === 'anthropic'
        ? provider
        : 'google';

    const postProxy = async (token: string): Promise<Response> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      if (supabaseAnonKey) {
        headers.apikey = supabaseAnonKey;
      }

      return fetchWithTimeout(
        fetchImpl,
        `${supabaseUrl}/functions/v1/prumo-ai-chat`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            message: params.message,
            systemPrompt,
            history,
            provider: proxyProvider,
            model,
          }),
        },
        timeoutMs,
      );
    };

    const readProxyErrorDetail = async (res: Response): Promise<string | undefined> => {
      try {
        const errJson = (await res.clone().json()) as {
          error?: unknown;
          detail?: unknown;
          message?: unknown;
        } | null;
        if (!errJson || typeof errJson !== 'object') return undefined;
        const parts: string[] = [];
        if (typeof errJson.detail === 'string' && errJson.detail.trim()) {
          parts.push(errJson.detail.trim());
        } else if (typeof errJson.error === 'string' && errJson.error.trim()) {
          parts.push(errJson.error.trim());
        } else if (typeof errJson.message === 'string' && errJson.message.trim()) {
          parts.push(errJson.message.trim());
        }
        return parts.length > 0 ? redactAiSecret(parts.join(' '), secrets) : undefined;
      } catch {
        return undefined;
      }
    };

    try {
      let refreshedOnce = false;
      const res = await executeWithSingleRetry(async () => {
        let currentRes = await postProxy(accessToken);
        if (
          currentRes.status === 401 &&
          !refreshedOnce &&
          !params.accessToken &&
          supabase
        ) {
          refreshedOnce = true;
          try {
            const refreshed = await supabase.auth.refreshSession();
            const nextToken = refreshed.data.session?.access_token?.trim() || '';
            if (nextToken) {
              accessToken = nextToken;
              secrets.push(nextToken);
              currentRes = await postProxy(nextToken);
            }
          } catch {
            // Keep original 401 response
          }
        }
        if (!currentRes.ok) {
          const detail = await readProxyErrorDetail(currentRes);
          throw new HttpStatusError(currentRes.status, detail);
        }
        return currentRes;
      }, retryDelayMs);

      const json = await parseJsonOrThrow<{
        rawText?: string;
        provider?: AiProviderId;
        model?: string;
      }>(res, 'proxy');
      if (typeof json?.rawText !== 'string' || !json.rawText.trim()) {
        throw new InvalidAiResponseError('Empty proxy response');
      }

      const responseProvider =
        json.provider && VALID_PROVIDERS.has(json.provider) ? json.provider : proxyProvider;
      const responseModel =
        typeof json.model === 'string' && isValidModelName(json.model.trim())
          ? json.model.trim()
          : model;

      return {
        ok: true,
        rawText: json.rawText,
        provider: responseProvider,
        mode: 'cloud_proxy',
        model: responseModel,
      };
    } catch (err) {
      if (err instanceof HttpStatusError) {
        return fail(
          'http_error',
          proxyProvider,
          'cloud_proxy',
          model,
          err.detail ? `HTTP ${err.status}: ${err.detail}` : `HTTP ${err.status}`,
          secrets,
        );
      }
      if (err instanceof InvalidAiResponseError) {
        return fail('invalid_response', proxyProvider, 'cloud_proxy', model, err.message, secrets);
      }
      if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
        return fail('timeout', proxyProvider, 'cloud_proxy', model, undefined, secrets);
      }
      const msg = err instanceof Error ? err.message : String(err ?? 'Network error');
      return fail('network_error', proxyProvider, 'cloud_proxy', model, msg, secrets);
    }
  }

  if (!apiKey && provider !== 'custom') {
    return fail('missing_api_key', provider, mode, model);
  }

  const secrets = [apiKey];
  try {
    let customUrl: string | null = null;
    if (provider === 'custom') {
      const check = validateCustomEndpointUrl(customEndpoint);
      if (!check.valid || !check.normalizedUrl) {
        return fail('invalid_endpoint', provider, mode, model, check.reason, secrets);
      }
      customUrl = check.normalizedUrl;
    }

    const rawText = await executeWithSingleRetry(async () => {
      if (provider === 'google') {
        return callGoogleGemini({
          model,
          apiKey,
          systemPrompt,
          history,
          message: params.message,
          fetchImpl,
          timeoutMs,
        });
      }
      if (provider === 'openai') {
        return callOpenAiCompatible({
          endpoint: 'https://api.openai.com/v1/chat/completions',
          model,
          apiKey,
          systemPrompt,
          history,
          message: params.message,
          fetchImpl,
          timeoutMs,
        });
      }
      if (provider === 'anthropic') {
        return callAnthropic({
          model,
          apiKey,
          systemPrompt,
          history,
          message: params.message,
          fetchImpl,
          timeoutMs,
        });
      }
      return callOpenAiCompatible({
        endpoint: customUrl as string,
        model,
        apiKey,
        systemPrompt,
        history,
        message: params.message,
        fetchImpl,
        timeoutMs,
      });
    }, retryDelayMs);

    return {
      ok: true,
      rawText,
      provider,
      mode: 'direct',
      model,
    };
  } catch (err) {
    if (err instanceof HttpStatusError) {
      return fail(
        'http_error',
        provider,
        'direct',
        model,
        err.detail ? `HTTP ${err.status}: ${err.detail}` : `HTTP ${err.status}`,
        secrets,
      );
    }
    if (err instanceof InvalidAiResponseError) {
      return fail('invalid_response', provider, 'direct', model, err.message, secrets);
    }
    if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
      return fail('timeout', provider, 'direct', model, undefined, secrets);
    }
    const msg = err instanceof Error ? err.message : String(err ?? 'Network error');
    return fail('network_error', provider, 'direct', model, msg, secrets);
  }
}

/**
 * Send a chat turn through the configured AI provider (Google Gemini default, OpenAI,
 * Anthropic, Custom OpenAI-compatible, Supabase Edge Proxy, or Offline Local Engine),
 * with automatic secret redaction and seamless offline fallback.
 */
export async function sendAiChatMessage(
  params: SendAiChatMessageParams,
): Promise<AiChatSendResult> {
  const baseConfig = await resolveEffectiveRequestConfig(params);

  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs =
    typeof params.timeoutMs === 'number' && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0
      ? params.timeoutMs
      : AI_REQUEST_TIMEOUT_MS;

  const { mode, provider, model, apiKey, customEndpoint } = baseConfig;

  // 1. Offline mode
  if (mode === 'offline' || provider === 'offline') {
    return buildFallbackResult({
      message: params.message,
      context: params.context,
      provider,
      mode: 'offline',
      model: getDefaultModelForProvider('offline'),
      reason: 'offline_mode',
    });
  }

  const systemPrompt = buildAiChatSystemPrompt(params.context);
  const history = normalizeHistory(params.history);
  const retryDelayMs =
    typeof params.retryDelayMs === 'number' &&
    Number.isFinite(params.retryDelayMs) &&
    params.retryDelayMs >= 0
      ? Math.min(MAX_RETRY_DELAY_MS, params.retryDelayMs)
      : AI_RETRY_DELAY_MS;

  // 2. Cloud Proxy mode (Supabase Edge Function prumo-ai-chat)
  if (mode === 'cloud_proxy') {
    let accessToken = params.accessToken?.trim() || '';
    if (!accessToken && supabase) {
      try {
        const sessionRes = await supabase.auth.getSession();
        accessToken = sessionRes.data.session?.access_token?.trim() || '';
      } catch {
        accessToken = '';
      }
    }

    const supabaseUrl = (
      params.supabaseUrl ??
      process.env.EXPO_PUBLIC_SUPABASE_URL ??
      ''
    )
      .trim()
      .replace(/\/+$/, '');
    const supabaseAnonKey = (
      params.supabaseAnonKey ??
      process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??
      ''
    ).trim();

    if (!accessToken || !supabaseUrl) {
      return buildFallbackResult({
        message: params.message,
        context: params.context,
        provider,
        mode,
        model,
        reason: 'missing_session',
        secrets: [accessToken, supabaseAnonKey],
      });
    }

    if (!isValidSupabaseProxyUrl(supabaseUrl)) {
      return buildFallbackResult({
        message: params.message,
        context: params.context,
        provider,
        mode,
        model,
        reason: 'invalid_endpoint',
        secrets: [accessToken, supabaseAnonKey],
      });
    }

    const secrets = [accessToken, supabaseAnonKey, apiKey];
    const proxyProvider =
      provider === 'google' || provider === 'openai' || provider === 'anthropic'
        ? provider
        : 'google';

    const postProxy = async (token: string): Promise<Response> => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      };
      if (supabaseAnonKey) {
        headers.apikey = supabaseAnonKey;
      }

      return fetchWithTimeout(
        fetchImpl,
        `${supabaseUrl}/functions/v1/prumo-ai-chat`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            message: params.message,
            systemPrompt,
            history,
            provider: proxyProvider,
            model,
          }),
        },
        timeoutMs,
      );
    };

    const readProxyErrorDetail = async (res: Response): Promise<string | undefined> => {
      try {
        const errJson = (await res.clone().json()) as {
          error?: unknown;
          detail?: unknown;
          message?: unknown;
        } | null;
        if (!errJson || typeof errJson !== 'object') return undefined;
        const parts: string[] = [];
        if (typeof errJson.detail === 'string' && errJson.detail.trim()) {
          parts.push(errJson.detail.trim());
        } else if (typeof errJson.error === 'string' && errJson.error.trim()) {
          parts.push(errJson.error.trim());
        } else if (typeof errJson.message === 'string' && errJson.message.trim()) {
          parts.push(errJson.message.trim());
        }
        return parts.length > 0 ? redactAiSecret(parts.join(' '), secrets) : undefined;
      } catch {
        return undefined;
      }
    };

    try {
      let refreshedOnce = false;
      const res = await executeWithSingleRetry(async () => {
        let currentRes = await postProxy(accessToken);
        if (
          currentRes.status === 401 &&
          !refreshedOnce &&
          !params.accessToken &&
          supabase
        ) {
          refreshedOnce = true;
          try {
            const refreshed = await supabase.auth.refreshSession();
            const nextToken = refreshed.data.session?.access_token?.trim() || '';
            if (nextToken) {
              accessToken = nextToken;
              secrets.push(nextToken);
              currentRes = await postProxy(nextToken);
            }
          } catch {
            // Keep original 401 response
          }
        }
        if (!currentRes.ok) {
          const detail = await readProxyErrorDetail(currentRes);
          throw new HttpStatusError(currentRes.status, detail);
        }
        return currentRes;
      }, retryDelayMs);

      const json = await parseJsonOrThrow<{
        rawText?: string;
        provider?: AiProviderId;
        model?: string;
      }>(res, 'proxy');
      if (typeof json?.rawText !== 'string' || !json.rawText.trim()) {
        throw new InvalidAiResponseError('Empty proxy response');
      }

      const responseProvider =
        json.provider && VALID_PROVIDERS.has(json.provider) ? json.provider : proxyProvider;
      const responseModel =
        typeof json.model === 'string' && isValidModelName(json.model.trim())
          ? json.model.trim()
          : model;

      const reply = parseAiChatStructuredResponse(json.rawText, params.context);
      return {
        reply,
        provider: responseProvider,
        mode: 'cloud_proxy',
        model: responseModel,
        usedFallback: false,
      };
    } catch (err) {
      return handleProviderError(err, {
        message: params.message,
        context: params.context,
        provider: proxyProvider,
        mode: 'cloud_proxy',
        model,
        secrets,
      });
    }
  }

  // 3. Direct BYOK mode
  if (!apiKey && provider !== 'custom') {
    return buildFallbackResult({
      message: params.message,
      context: params.context,
      provider,
      mode,
      model,
      reason: 'missing_api_key',
    });
  }

  const secrets = [apiKey];

  try {
    let customUrl: string | null = null;
    if (provider === 'custom') {
      const check = validateCustomEndpointUrl(customEndpoint);
      if (!check.valid || !check.normalizedUrl) {
        return buildFallbackResult({
          message: params.message,
          context: params.context,
          provider,
          mode,
          model,
          reason: 'invalid_endpoint',
          detail: check.reason,
          secrets,
        });
      }
      customUrl = check.normalizedUrl;
    }

    const rawText = await executeWithSingleRetry(async () => {
      if (provider === 'google') {
        return callGoogleGemini({
          model,
          apiKey,
          systemPrompt,
          history,
          message: params.message,
          fetchImpl,
          timeoutMs,
        });
      }
      if (provider === 'openai') {
        return callOpenAiCompatible({
          endpoint: 'https://api.openai.com/v1/chat/completions',
          model,
          apiKey,
          systemPrompt,
          history,
          message: params.message,
          fetchImpl,
          timeoutMs,
        });
      }
      if (provider === 'anthropic') {
        return callAnthropic({
          model,
          apiKey,
          systemPrompt,
          history,
          message: params.message,
          fetchImpl,
          timeoutMs,
        });
      }
      return callOpenAiCompatible({
        endpoint: customUrl as string,
        model,
        apiKey,
        systemPrompt,
        history,
        message: params.message,
        fetchImpl,
        timeoutMs,
      });
    }, retryDelayMs);

    const reply = parseAiChatStructuredResponse(rawText, params.context);
    return {
      reply,
      provider,
      mode: 'direct',
      model,
      usedFallback: false,
    };
  } catch (err) {
    return handleProviderError(err, {
      message: params.message,
      context: params.context,
      provider,
      mode: 'direct',
      model,
      secrets,
    });
  }
}

function handleProviderError(
  err: unknown,
  meta: {
    message: string;
    context: AiAssistantContext;
    provider: AiProviderId;
    mode: AiConnectionMode;
    model: string;
    secrets: readonly (string | undefined | null)[];
  },
): AiChatSendResult {
  if (err instanceof HttpStatusError) {
    return buildFallbackResult({
      ...meta,
      reason: 'http_error',
      detail: err.detail ? `HTTP ${err.status}: ${err.detail}` : `HTTP ${err.status}`,
    });
  }
  if (err instanceof InvalidAiResponseError) {
    return buildFallbackResult({
      ...meta,
      reason: 'invalid_response',
      detail: err.message,
    });
  }
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return buildFallbackResult({
      ...meta,
      reason: 'timeout',
    });
  }
  const msg = err instanceof Error ? err.message : String(err ?? 'Network error');
  return buildFallbackResult({
    ...meta,
    reason: 'network_error',
    detail: msg,
  });
}
