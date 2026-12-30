import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { format } from 'date-fns';
import {
  ArrowLeft,
  Check,
  Copy,
  KeyRound,
  Plug,
  Plus,
  RefreshCw,
  RotateCcw,
  Terminal,
  Trash2,
  X,
} from 'lucide-react-native';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import type { TranslationKey } from '../src/context/translations';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { showToast } from '../src/components/ui/ToastHost';
import { ResponsiveModal } from '../src/components/ui/ResponsiveModal';
import { ensureBadgeTextTone, getContrastOnHex } from '../src/utils/color';
import { toDateKey } from '../src/utils/dateKey';
import { getDateLocale } from '../src/utils/format';
import { interpolate } from '../src/utils/interpolate';
import {
  ALL_MCP_SCOPES,
  buildClientConfigSnippet,
  buildMcpEndpointUrl,
  DEFAULT_MCP_TOKEN_PLACEHOLDER,
  maskMcpToken,
  normalizeMcpScopes,
  validateMcpExpiryDays,
  validateMcpTokenLabel,
  type McpClientId,
  type McpScope,
  type McpTransportMode,
} from '../src/utils/mcpConfig';
import {
  createMcpToken,
  fetchMcpStatus,
  revokeMcpToken,
  undoMcpAuditTransactions,
  type CreatedMcpToken,
  type McpAuditLogItem,
  type McpTokenInfo,
  type McpTransactionType,
} from '../src/services/mcpTokens';
import { parseQuickTextPurchase, resolveTagAndCard } from '../src/utils/telegramReceipt';
import { parsePastedReceiptText } from '../src/utils/receiptTextParser';
import {
  BankImportError,
  buildBankImportPreview,
  parseBankStatement,
} from '../src/utils/bankImport';

type PlaygroundMode = 'quick' | 'receipt' | 'statement';
type ExpiryOption = 30 | 90 | null;

const MONO_FONT = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

const CLIENT_OPTIONS: { id: McpClientId; labelKey: TranslationKey }[] = [
  { id: 'claude_desktop', labelKey: 'mcp.client_claude' },
  { id: 'cursor', labelKey: 'mcp.client_cursor' },
  { id: 'antigravity', labelKey: 'mcp.client_antigravity' },
];

const EXPIRY_OPTIONS: { value: ExpiryOption; labelKey: TranslationKey }[] = [
  { value: 30, labelKey: 'mcp.expiry_30d' },
  { value: 90, labelKey: 'mcp.expiry_90d' },
  { value: null, labelKey: 'mcp.expiry_never' },
];

const TYPE_OPTIONS: { type: McpTransactionType; labelKey: TranslationKey }[] = [
  { type: 'daily', labelKey: 'type.daily' },
  { type: 'credit', labelKey: 'filter.credit' },
  { type: 'expense', labelKey: 'type.expense' },
  { type: 'income', labelKey: 'type.income' },
  { type: 'savings', labelKey: 'type.savings' },
];

function getDeviceTimezone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof tz === 'string' && tz.trim() ? tz.trim() : 'America/Sao_Paulo';
  } catch {
    return 'America/Sao_Paulo';
  }
}

function formatShortTimestamp(iso: string | null, language: 'pt' | 'en'): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  const pattern = language === 'pt' ? 'dd/MM/yy HH:mm' : 'MMM d, HH:mm';
  return format(dt, pattern, { locale: getDateLocale(language) });
}

function formatShortDateOnly(iso: string | null, language: 'pt' | 'en'): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  const pattern = language === 'pt' ? 'dd/MM/yy' : 'MMM d, yyyy';
  return format(dt, pattern, { locale: getDateLocale(language) });
}

async function copyTextWithShareFallback(
  text: string,
  successToast: string,
  failureToast: string,
): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast({ message: successToast });
        return;
      }
      showToast({ message: failureToast });
      return;
    }
    await Share.share({ message: text });
  } catch {
    showToast({ message: failureToast });
  }
}

export default function McpConnectScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { user, syncState } = useAuth();
  const { transactions, tags, tagKeywords, creditCards } = useFinanceData();

  const userId = user?.id ?? null;
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const revokingInFlightRef = useRef(false);
  const undoingInFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [loading, setLoading] = useState(Boolean(userId));
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [tokens, setTokens] = useState<McpTokenInfo[]>([]);
  const [auditLogs, setAuditLogs] = useState<McpAuditLogItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [createdToken, setCreatedToken] = useState<CreatedMcpToken | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Create Token modal state
  const [createModalVisible, setCreateModalVisible] = useState(false);
  const [labelInput, setLabelInput] = useState('');
  const [selectedScopes, setSelectedScopes] = useState<McpScope[]>([
    'transactions:read',
    'transactions:write',
  ]);
  const [expiryDays, setExpiryDays] = useState<ExpiryOption>(90);
  const [defaultType, setDefaultType] = useState<McpTransactionType>('daily');
  const [modalError, setModalError] = useState<string | null>(null);
  const [submittingToken, setSubmittingToken] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [undoingAuditId, setUndoingAuditId] = useState<string | null>(null);

  // Client setup state (works logged-in or logged-out)
  const [transportMode, setTransportMode] = useState<McpTransportMode>('remote_http');
  const [selectedClient, setSelectedClient] = useState<McpClientId>('claude_desktop');

  // Offline AI Parser Playground state
  const [playgroundMode, setPlaygroundMode] = useState<PlaygroundMode>('quick');
  const [playgroundInput, setPlaygroundInput] = useState('');

  const successColor = isDark ? colors.greenDark : colors.green;
  const dangerColor = isDark ? colors.redDark : colors.red;

  const endpointUrl = useMemo(
    () => buildMcpEndpointUrl(process.env.EXPO_PUBLIC_SUPABASE_URL),
    [],
  );

  const clientSnippet = useMemo(
    () =>
      buildClientConfigSnippet({
        client: selectedClient,
        mode: transportMode,
        endpointUrl,
        tokenPlaceholder: DEFAULT_MCP_TOKEN_PLACEHOLDER,
      }),
    [selectedClient, transportMode, endpointUrl],
  );

  const loadStatus = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!userId) {
      if (!mountedRef.current) return;
      setLoading(false);
      setSchemaMissing(false);
      setTokens([]);
      setAuditLogs([]);
      setError(null);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchMcpStatus(userId);
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      setNowMs(Date.now());
      setSchemaMissing(res.schemaMissing);
      setTokens(res.tokens);
      setAuditLogs(res.auditLogs);
      setError(res.error);
    } catch (e) {
      if (!mountedRef.current || reqId !== requestIdRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current && reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    const reqId = ++requestIdRef.current;

    Promise.resolve().then(() => {
      if (cancelled || !mountedRef.current) return;
      setSchemaMissing(false);
      setTokens([]);
      setAuditLogs([]);
      setError(null);
      setCreatedToken(null);
      setCreateModalVisible(false);
      setModalError(null);
      setRevokingId(null);
      setUndoingAuditId(null);
      revokingInFlightRef.current = false;
      undoingInFlightRef.current = false;
      setLoading(Boolean(userId));
    });

    if (!userId) {
      return () => {
        cancelled = true;
      };
    }

    fetchMcpStatus(userId)
      .then((res) => {
        if (cancelled || !mountedRef.current || reqId !== requestIdRef.current) return;
        setNowMs(Date.now());
        setSchemaMissing(res.schemaMissing);
        setTokens(res.tokens);
        setAuditLogs(res.auditLogs);
        setError(res.error);
      })
      .catch((e) => {
        if (cancelled || !mountedRef.current || reqId !== requestIdRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled && mountedRef.current && reqId === requestIdRef.current) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  const handleBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/menu');
    }
  };

  const handleRefresh = async () => {
    if (loading || !userId) return;
    await loadStatus();
    if (mountedRef.current) {
      showToast({ message: t('mcp.synced') });
    }
  };

  const openCreateModal = () => {
    setLabelInput('');
    setSelectedScopes(['transactions:read', 'transactions:write']);
    setExpiryDays(90);
    setDefaultType('daily');
    setModalError(null);
    setCreateModalVisible(true);
  };

  const closeCreateModal = () => {
    if (submittingToken) return;
    Keyboard.dismiss();
    setCreateModalVisible(false);
  };

  const toggleScope = (scope: McpScope) => {
    setModalError(null);
    setSelectedScopes((prev) => {
      const exists = prev.includes(scope);
      const next = exists ? prev.filter((item) => item !== scope) : [...prev, scope];
      return normalizeMcpScopes(next);
    });
  };

  const handleCreateToken = async () => {
    if (submittingToken) return;
    Keyboard.dismiss();
    const labelCheck = validateMcpTokenLabel(labelInput);
    if (!labelCheck.ok) {
      setModalError(
        labelCheck.error === 'empty' ? t('mcp.modal_err_empty') : t('mcp.modal_err_too_long'),
      );
      return;
    }

    const scopes = normalizeMcpScopes(selectedScopes);
    if (scopes.length === 0) {
      setModalError(t('mcp.modal_err_scopes'));
      return;
    }

    const validExpiry = validateMcpExpiryDays(expiryDays);
    if (validExpiry === 'invalid') return;

    setSubmittingToken(true);
    setModalError(null);
    try {
      const created = await createMcpToken({
        label: labelCheck.label,
        scopes,
        expiresInDays: validExpiry,
        defaultType,
        timezone: getDeviceTimezone(),
      });
      if (!mountedRef.current) return;
      setCreatedToken(created);
      setLabelInput('');
      setCreateModalVisible(false);
      await loadStatus();
    } catch (e) {
      if (!mountedRef.current) return;
      setModalError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mountedRef.current) {
        setSubmittingToken(false);
      }
    }
  };

  const handleRevokeToken = (token: McpTokenInfo) => {
    if (revokingInFlightRef.current) return;
    appAlert(
      t('mcp.revoke_title'),
      interpolate(t('mcp.revoke_confirm'), { label: token.label }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('mcp.revoke_btn'),
          style: 'destructive',
          onPress: async () => {
            if (revokingInFlightRef.current) return;
            revokingInFlightRef.current = true;
            setRevokingId(token.id);
            try {
              const revoked = await revokeMcpToken(token.id);
              if (!mountedRef.current) return;
              if (!revoked) {
                await loadStatus();
                if (mountedRef.current) {
                  setCreatedToken((curr) => (curr?.id === token.id ? null : curr));
                  showToast({ message: t('mcp.revoke_not_found') });
                }
                return;
              }
              const revokedAt = new Date().toISOString();
              setTokens((prev) =>
                prev.map((item) => (item.id === token.id ? { ...item, revokedAt } : item)),
              );
              setCreatedToken((curr) => (curr?.id === token.id ? null : curr));
              showToast({ message: t('mcp.revoked_toast') });
            } catch (e) {
              if (mountedRef.current) {
                showToast({ message: e instanceof Error ? e.message : String(e) });
              }
            } finally {
              revokingInFlightRef.current = false;
              if (mountedRef.current) {
                setRevokingId(null);
              }
            }
          },
        },
      ],
    );
  };

  const handleUndoAudit = (item: McpAuditLogItem) => {
    if (undoingInFlightRef.current || item.transactionIds.length === 0) return;
    appAlert(
      t('mcp.audit_undo_title'),
      interpolate(t('mcp.audit_undo_confirm'), {
        count: item.transactionIds.length,
        tool: item.toolName,
      }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('mcp.audit_undo'),
          style: 'destructive',
          onPress: async () => {
            if (undoingInFlightRef.current) return;
            undoingInFlightRef.current = true;
            setUndoingAuditId(item.id);
            try {
              const deleted = await undoMcpAuditTransactions(item.transactionIds);
              if (!mountedRef.current) return;
              if (deleted.length === 0) {
                showToast({ message: t('mcp.audit_none_active') });
              } else {
                setAuditLogs((prev) =>
                  prev.map((row) => (row.id === item.id ? { ...row, status: 'undone' } : row)),
                );
                showToast({
                  message: interpolate(t('mcp.audit_undone_toast'), { count: deleted.length }),
                });
              }
            } catch (e) {
              if (mountedRef.current) {
                showToast({ message: e instanceof Error ? e.message : String(e) });
              }
            } finally {
              undoingInFlightRef.current = false;
              if (mountedRef.current) {
                setUndoingAuditId(null);
              }
            }
          },
        },
      ],
    );
  };

  // Offline AI Parser Playground evaluation
  const playgroundResult = useMemo(() => {
    const trimmed = playgroundInput.trim();
    if (!trimmed) {
      return { kind: 'empty' as const };
    }
    const todayYmd = toDateKey(new Date());

    if (playgroundMode === 'quick') {
      const parsed = parseQuickTextPurchase(trimmed, { todayYmd, defaultType: 'daily' });
      if (!parsed) return { kind: 'no_match' as const };
      const resolved = resolveTagAndCard(parsed, { tags, tagKeywords, creditCards });
      return {
        kind: 'single' as const,
        item: {
          amount: parsed.amount,
          description: parsed.description,
          dateYmd: parsed.date,
          type: resolved.resolvedType,
          tagName: resolved.tagName,
          cardName: resolved.cardName,
          installments: parsed.installments ?? null,
        },
      };
    }

    if (playgroundMode === 'receipt') {
      const parsed = parsePastedReceiptText(trimmed, {
        todayYmd,
        defaultType: 'daily',
        tags,
        tagKeywords,
        creditCards,
      });
      if (!parsed) return { kind: 'no_match' as const };
      return {
        kind: 'single' as const,
        item: {
          amount: parsed.amount,
          description: parsed.description,
          dateYmd: parsed.dateYmd,
          type: parsed.type,
          tagName: parsed.tagName,
          cardName: parsed.cardName,
          installments: parsed.installments,
        },
      };
    }

    try {
      const parsed = parseBankStatement(trimmed);
      if (parsed.rows.length === 0) {
        return { kind: 'no_match' as const };
      }
      const preview = buildBankImportPreview(parsed, {
        existingTransactions: transactions,
        tags,
        tagKeywords,
        creditCards,
        defaultOutflowType: parsed.statementKind === 'credit_card' ? 'credit' : 'daily',
      });
      const dupes = preview.items.filter((row) => row.isDuplicate).length;
      const tagged = preview.items.filter((row) => row.tagId !== null).length;
      return {
        kind: 'statement' as const,
        statementKind: parsed.statementKind,
        totalRows: preview.items.length,
        duplicatesCount: dupes,
        autoTaggedCount: tagged,
        items: preview.items.slice(0, 5),
      };
    } catch (err) {
      if (err instanceof BankImportError) {
        return { kind: 'error' as const, message: t(`bank_import.err_${err.code}`) };
      }
      return { kind: 'no_match' as const };
    }
  }, [playgroundInput, playgroundMode, tags, tagKeywords, creditCards, transactions, t]);

  const getTypeLabel = (type: McpTransactionType): string => {
    switch (type) {
      case 'income':
        return t('type.income');
      case 'expense':
        return t('type.expense');
      case 'daily':
        return t('type.daily');
      case 'savings':
        return t('type.savings');
      case 'credit':
        return t('filter.credit');
    }
  };

  const renderSoftChip = (label: string, accentHex: string, chipBg: string = colors.surface) => {
    const fg = ensureBadgeTextTone(accentHex, chipBg, isDark);
    return (
      <View style={[styles.chip, { backgroundColor: chipBg }]}>
        <Text style={[styles.chipText, { color: fg }]}>{label}</Text>
      </View>
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {/* Header */}
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel={t('mcp.back')}
          style={({ pressed }) => [styles.headerBtn, { opacity: pressed ? 0.65 : 1 }]}
        >
          <ArrowLeft size={20} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.headerTitleWrap}>
          <Plug size={18} color={colors.textSecondary} />
          <Text
            accessibilityRole="header"
            style={[styles.headerTitle, { color: colors.textPrimary }]}
            numberOfLines={1}
          >
            {t('mcp.title')}
          </Text>
        </View>
        {user ? (
          <Pressable
            onPress={() => void handleRefresh()}
            disabled={loading || syncState === 'syncing'}
            accessibilityRole="button"
            accessibilityLabel={t('mcp.refresh')}
            style={({ pressed }) => [
              styles.headerBtn,
              styles.headerBtnRight,
              { opacity: pressed || loading ? 0.5 : 1 },
            ]}
          >
            <RefreshCw size={18} color={colors.textSecondary} />
          </Pressable>
        ) : (
          <View style={styles.headerBtn} />
        )}
      </View>

      <ScrollView
        keyboardDismissMode="on-drag"
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(32, insets.bottom + 24) },
        ]}
      >
        {/* 1. Status & Tokens Card */}
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <View style={styles.cardHeaderRow}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('mcp.status_title')}
            </Text>
            {user && !loading && !schemaMissing && (
              <Pressable
                onPress={openCreateModal}
                accessibilityRole="button"
                accessibilityLabel={t('mcp.create_token_btn')}
                style={({ pressed }) => [
                  styles.smallPrimaryBtn,
                  { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Plus size={15} color={colors.brandOn} />
                <Text style={[styles.smallPrimaryBtnText, { color: colors.brandOn }]}>
                  {t('mcp.create_token_btn')}
                </Text>
              </Pressable>
            )}
          </View>

          {!user ? (
            <View style={styles.sectionBody}>
              <Text style={[styles.bodyHeading, { color: colors.textPrimary }]}>
                {t('mcp.local_mode_title')}
              </Text>
              <Text style={[styles.bodyText, { color: colors.textSecondary }]}>
                {t('mcp.local_mode_desc')}
              </Text>
              <Pressable
                onPress={() => router.push('/auth/login')}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                  {t('mcp.sign_in_cta')}
                </Text>
              </Pressable>
            </View>
          ) : loading ? (
            <View style={styles.loadingWrap}>
              <ActivityIndicator size="small" color={colors.brandText} />
            </View>
          ) : schemaMissing ? (
            <View style={styles.sectionBody}>
              <Text style={[styles.bodyHeading, { color: colors.textPrimary }]}>
                {t('mcp.schema_missing_title')}
              </Text>
              <Text style={[styles.bodyText, { color: colors.textSecondary }]}>
                {t('mcp.schema_missing_desc')}
              </Text>
            </View>
          ) : (
            <View style={styles.sectionBody}>
              {/* 1-Time Raw Token Banner */}
              {createdToken && (
                <View style={[styles.tokenBanner, { backgroundColor: colors.surface }]}>
                  <View style={styles.tokenBannerHeader}>
                    <View style={styles.tokenBannerTitleWrap}>
                      <KeyRound size={16} color={colors.brandText} />
                      <Text style={[styles.bodyHeading, { color: colors.textPrimary }]}>
                        {t('mcp.token_once_title')}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => setCreatedToken(null)}
                      accessibilityRole="button"
                      accessibilityLabel={t('mcp.dismiss')}
                      style={({ pressed }) => [styles.iconTouchTarget, { opacity: pressed ? 0.6 : 1 }]}
                    >
                      <X size={16} color={colors.textSecondary} />
                    </Pressable>
                  </View>
                  <Text style={[styles.captionText, { color: colors.textSecondary }]}>
                    {t('mcp.token_once_warning')}
                  </Text>
                  <View
                    style={[
                      styles.codeBox,
                      { backgroundColor: colors.cardBg, borderColor: colors.border },
                    ]}
                  >
                    <Text
                      selectable
                      style={[
                        styles.monoText,
                        styles.rawTokenWrap,
                        { color: colors.textPrimary },
                      ]}
                    >
                      {createdToken.rawToken}
                    </Text>
                  </View>
                  <Pressable
                    onPress={() =>
                      void copyTextWithShareFallback(
                        createdToken.rawToken,
                        t('mcp.token_copied'),
                        t('mcp.copy_failed'),
                      )
                    }
                    accessibilityRole="button"
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                    ]}
                  >
                    <Copy size={15} color={colors.brandOn} />
                    <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                      {t('mcp.copy_token')}
                    </Text>
                  </Pressable>
                </View>
              )}

              {Boolean(error) && (
                <Text style={[styles.errorText, { color: dangerColor }]}>{error}</Text>
              )}

              {tokens.length === 0 ? (
                <Text style={[styles.bodyText, { color: colors.textMuted }]}>
                  {t('mcp.no_tokens')}
                </Text>
              ) : (
                <View style={styles.listWrap}>
                  {tokens.map((tok, index) => {
                    const isRevoked = Boolean(tok.revokedAt);
                    const isExpired =
                      !isRevoked &&
                      Boolean(tok.expiresAt) &&
                      new Date(tok.expiresAt as string).getTime() <= nowMs;
                    const statusLabel = isRevoked
                      ? t('mcp.status_revoked')
                      : isExpired
                        ? t('mcp.status_expired')
                        : t('mcp.status_active');
                    const statusAccent = isRevoked
                      ? dangerColor
                      : isExpired
                        ? colors.textSecondary
                        : successColor;

                    return (
                      <View
                        key={tok.id}
                        style={[
                          styles.listRow,
                          {
                            borderTopColor: colors.border,
                            borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                          },
                        ]}
                      >
                        <View style={styles.listRowTop}>
                          <View style={styles.listRowMain}>
                            <View style={styles.titleChipRow}>
                              <Text
                                style={[styles.rowTitle, { color: colors.textPrimary }]}
                                numberOfLines={1}
                              >
                                {tok.label}
                              </Text>
                              {renderSoftChip(statusLabel, statusAccent)}
                            </View>
                            <Text
                              style={[styles.monoMuted, { color: colors.textSecondary }]}
                              numberOfLines={1}
                            >
                              {maskMcpToken(tok.tokenPrefix)}
                            </Text>
                          </View>

                          {!isRevoked && (
                            <Pressable
                              onPress={() => handleRevokeToken(tok)}
                              disabled={revokingId === tok.id}
                              accessibilityRole="button"
                              accessibilityLabel={`${t('mcp.revoke_btn')} ${tok.label}`}
                              style={({ pressed }) => [
                                styles.outlineBtn,
                                {
                                  borderColor: colors.border,
                                  opacity: pressed || revokingId === tok.id ? 0.6 : 1,
                                },
                              ]}
                            >
                              <Trash2 size={14} color={dangerColor} />
                              <Text style={[styles.outlineBtnText, { color: dangerColor }]}>
                                {t('mcp.revoke_btn')}
                              </Text>
                            </Pressable>
                          )}
                        </View>

                        <View style={styles.chipRow}>
                          {tok.scopes.map((scope) => (
                            <View
                              key={scope}
                              style={[styles.chip, { backgroundColor: colors.surface }]}
                            >
                              <Text style={[styles.chipText, { color: colors.textSecondary }]}>
                                {scope === 'transactions:read'
                                  ? t('mcp.scope_read')
                                  : t('mcp.scope_write')}
                              </Text>
                            </View>
                          ))}
                          <View style={[styles.chip, { backgroundColor: colors.surface }]}>
                            <Text style={[styles.chipText, { color: colors.textSecondary }]}>
                              {getTypeLabel(tok.defaultType)}
                            </Text>
                          </View>
                        </View>

                        <Text style={[styles.metaLine, { color: colors.textMuted }]}>
                          {tok.lastUsedAt
                            ? interpolate(t('mcp.last_used'), {
                                when: formatShortTimestamp(tok.lastUsedAt, language),
                              })
                            : t('mcp.never_used')}
                          {' · '}
                          {tok.expiresAt
                            ? interpolate(t('mcp.expires_on'), {
                                date: formatShortDateOnly(tok.expiresAt, language),
                              })
                            : t('mcp.never_expires')}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              )}
            </View>
          )}
        </View>

        {/* 2. Client Setup Configs (Offline + Online) */}
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
            {t('mcp.clients_title')}
          </Text>
          <Text style={[styles.bodyText, { color: colors.textSecondary, marginTop: 4 }]}>
            {t('mcp.clients_subtitle')}
          </Text>

          {/* Transport Mode Toggle */}
          <View style={styles.segmentRow}>
            {(['remote_http', 'local_stdio'] as const).map((mode) => {
              const active = transportMode === mode;
              return (
                <Pressable
                  key={mode}
                  onPress={() => setTransportMode(mode)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.segmentBtn,
                    {
                      backgroundColor: active ? colors.brand : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentBtnText,
                      { color: active ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {mode === 'remote_http' ? t('mcp.mode_remote') : t('mcp.mode_stdio')}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* Client Selector */}
          <View style={styles.chipRow}>
            {CLIENT_OPTIONS.map((client) => {
              const active = selectedClient === client.id;
              return (
                <Pressable
                  key={client.id}
                  onPress={() => setSelectedClient(client.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.selectorChip,
                    {
                      backgroundColor: active ? colors.primary : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.selectorChipText,
                      { color: active ? getContrastOnHex(colors.primary) : colors.textPrimary },
                    ]}
                  >
                    {t(client.labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {transportMode === 'local_stdio' && (
            <Text style={[styles.captionText, { color: colors.textSecondary, marginTop: 8 }]}>
              {t('mcp.stdio_hint')}
            </Text>
          )}

          <View
            style={[
              styles.codeBoxScrollWrap,
              { backgroundColor: colors.surface, borderColor: colors.border, marginTop: 12 },
            ]}
          >
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator
              contentContainerStyle={styles.codeScrollContent}
            >
              <Text selectable style={[styles.monoText, { color: colors.textPrimary }]}>
                {clientSnippet}
              </Text>
            </ScrollView>
          </View>

          <Pressable
            onPress={() =>
              void copyTextWithShareFallback(
                clientSnippet,
                t('mcp.config_copied'),
                t('mcp.copy_failed'),
              )
            }
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.secondaryBtn,
              { borderColor: colors.border, backgroundColor: colors.surface, opacity: pressed ? 0.8 : 1 },
            ]}
          >
            <Copy size={15} color={colors.textPrimary} />
            <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
              {t('mcp.copy_config')}
            </Text>
          </Pressable>
        </View>

        {/* 3. AI Parser Playground (100% offline) */}
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <View style={styles.titleChipRow}>
            <Terminal size={17} color={colors.textSecondary} />
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('mcp.playground_title')}
            </Text>
          </View>
          <Text style={[styles.bodyText, { color: colors.textSecondary, marginTop: 4 }]}>
            {t('mcp.playground_subtitle')}
          </Text>

          <View style={[styles.segmentRow, { marginTop: 12 }]}>
            {(
              [
                { id: 'quick', labelKey: 'mcp.tab_quick' },
                { id: 'receipt', labelKey: 'mcp.tab_receipt' },
                { id: 'statement', labelKey: 'mcp.tab_statement' },
              ] as const
            ).map((tab) => {
              const active = playgroundMode === tab.id;
              return (
                <Pressable
                  key={tab.id}
                  onPress={() => setPlaygroundMode(tab.id)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.segmentBtn,
                    {
                      backgroundColor: active ? colors.brand : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentBtnText,
                      { color: active ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {t(tab.labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <TextInput
            value={playgroundInput}
            onChangeText={setPlaygroundInput}
            accessibilityLabel={t('mcp.playground_title')}
            multiline
            numberOfLines={playgroundMode === 'statement' ? 4 : 3}
            placeholder={
              playgroundMode === 'quick'
                ? t('mcp.placeholder_quick')
                : playgroundMode === 'receipt'
                  ? t('mcp.placeholder_receipt')
                  : t('mcp.placeholder_statement')
            }
            placeholderTextColor={colors.textMuted}
            style={[
              styles.playgroundInput,
              {
                color: colors.textPrimary,
                backgroundColor: colors.surface,
                borderColor: colors.border,
              },
            ]}
          />

          <View style={[styles.previewBox, { backgroundColor: colors.surface }]}>
            {playgroundResult.kind === 'empty' ? (
              <Text style={[styles.captionText, { color: colors.textMuted }]}>
                {t('mcp.playground_empty')}
              </Text>
            ) : playgroundResult.kind === 'no_match' ? (
              <Text style={[styles.captionText, { color: colors.textSecondary }]}>
                {t('mcp.playground_no_match')}
              </Text>
            ) : playgroundResult.kind === 'error' ? (
              <Text style={[styles.captionText, { color: dangerColor }]}>
                {playgroundResult.message}
              </Text>
            ) : playgroundResult.kind === 'single' ? (
              <View style={styles.previewContent}>
                <View style={styles.previewTopRow}>
                  <Text
                    style={[styles.rowTitle, { color: colors.textPrimary, flex: 1 }]}
                    numberOfLines={2}
                  >
                    {playgroundResult.item.description}
                  </Text>
                  <Text style={[styles.previewAmount, { color: colors.textPrimary }]}>
                    {formatMoney(playgroundResult.item.amount, language)}
                  </Text>
                </View>

                <View style={[styles.divider, { backgroundColor: colors.border }]} />

                <View style={styles.previewGrid}>
                  <View style={styles.previewCell}>
                    <Text style={[styles.metaLabel, { color: colors.textMuted }]}>
                      {t('mcp.playground_field_type')}
                    </Text>
                    <Text style={[styles.metaValue, { color: colors.textPrimary }]}>
                      {getTypeLabel(playgroundResult.item.type)}
                    </Text>
                  </View>
                  <View style={styles.previewCell}>
                    <Text style={[styles.metaLabel, { color: colors.textMuted }]}>
                      {t('mcp.playground_field_date')}
                    </Text>
                    <Text style={[styles.metaValue, styles.tabularText, { color: colors.textPrimary }]}>
                      {playgroundResult.item.dateYmd}
                    </Text>
                  </View>
                  <View style={styles.previewCell}>
                    <Text style={[styles.metaLabel, { color: colors.textMuted }]}>
                      {t('mcp.playground_field_tag')}
                    </Text>
                    <Text style={[styles.metaValue, { color: colors.textPrimary }]}>
                      {playgroundResult.item.tagName || t('mcp.playground_untagged')}
                    </Text>
                  </View>
                  {Boolean(playgroundResult.item.cardName) && (
                    <View style={styles.previewCell}>
                      <Text style={[styles.metaLabel, { color: colors.textMuted }]}>
                        {t('mcp.playground_field_card')}
                      </Text>
                      <Text style={[styles.metaValue, { color: colors.textPrimary }]}>
                        {playgroundResult.item.cardName}
                      </Text>
                    </View>
                  )}
                  {playgroundResult.item.installments != null &&
                    playgroundResult.item.installments >= 2 && (
                      <View style={styles.previewCell}>
                        <Text style={[styles.metaLabel, { color: colors.textMuted }]}>
                          {t('mcp.playground_field_installments')}
                        </Text>
                        <Text
                          style={[styles.metaValue, styles.tabularText, { color: colors.textPrimary }]}
                        >
                          {playgroundResult.item.installments}x
                        </Text>
                      </View>
                    )}
                </View>
              </View>
            ) : (
              <View style={styles.previewContent}>
                <View style={styles.titleChipRow}>
                  {renderSoftChip(
                    t(`bank_import.kind_${playgroundResult.statementKind}`),
                    colors.brandText,
                    colors.cardBg,
                  )}
                  <Text style={[styles.captionText, styles.tabularText, { color: colors.textSecondary }]}>
                    {interpolate(t('mcp.playground_stmt_summary'), {
                      rows: playgroundResult.totalRows,
                      dupes: playgroundResult.duplicatesCount,
                      tagged: playgroundResult.autoTaggedCount,
                    })}
                  </Text>
                </View>

                <View style={styles.stmtList}>
                  {playgroundResult.items.map((row, idx) => (
                    <View
                      key={row.key}
                      style={[
                        styles.stmtRow,
                        {
                          borderTopColor: colors.border,
                          borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                        },
                      ]}
                    >
                      <View style={styles.listRowMain}>
                        <Text
                          style={[styles.metaValue, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {row.description}
                        </Text>
                        <Text style={[styles.metaLine, styles.tabularText, { color: colors.textMuted }]}>
                          {row.dateYmd} · {getTypeLabel(row.type)}
                          {row.tagName ? ` · ${row.tagName}` : ''}
                        </Text>
                      </View>
                      <Text style={[styles.stmtAmount, { color: colors.textPrimary }]}>
                        {formatMoney(row.amount, language)}
                      </Text>
                    </View>
                  ))}
                  {playgroundResult.totalRows > playgroundResult.items.length && (
                    <Text style={[styles.metaLine, { color: colors.textMuted, marginTop: 4 }]}>
                      {interpolate(t('mcp.playground_stmt_more'), {
                        count: playgroundResult.totalRows - playgroundResult.items.length,
                      })}
                    </Text>
                  )}
                </View>
              </View>
            )}
          </View>
        </View>

        {/* 4. Recent AI Activity */}
        {user && !schemaMissing && auditLogs.length > 0 && (
          <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('mcp.audit_title')}
            </Text>

            <View style={[styles.listWrap, { marginTop: 8 }]}>
              {auditLogs.map((row, idx) => {
                const statusLabel =
                  row.status === 'undone'
                    ? t('mcp.audit_status_undone')
                    : row.status === 'processing'
                      ? t('mcp.audit_status_processing')
                      : row.status === 'error'
                        ? t('mcp.audit_status_error')
                        : t('mcp.audit_status_ok');
                const statusAccent =
                  row.status === 'error'
                    ? dangerColor
                    : row.status === 'processing'
                      ? colors.brandText
                      : row.status === 'undone'
                        ? colors.textSecondary
                        : successColor;
                const canUndo =
                  row.transactionIds.length > 0 &&
                  row.status !== 'undone' &&
                  row.status !== 'processing';

                return (
                  <View
                    key={row.id}
                    style={[
                      styles.auditRow,
                      {
                        borderTopColor: colors.border,
                        borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                      },
                    ]}
                  >
                    <View style={styles.listRowMain}>
                      <View style={styles.titleChipRow}>
                        <Text
                          style={[styles.rowTitle, { color: colors.textPrimary }]}
                          numberOfLines={2}
                        >
                          {row.toolName}
                        </Text>
                        {renderSoftChip(statusLabel, statusAccent)}
                      </View>
                      <Text style={[styles.metaLine, styles.tabularText, { color: colors.textSecondary }]}>
                        {formatShortTimestamp(row.createdAt, language)}
                        {' · '}
                        {row.txCount === 1
                          ? t('mcp.audit_tx_one')
                          : interpolate(t('mcp.audit_tx_many'), { count: row.txCount })}
                      </Text>
                      {row.errorMessage ? (
                        <Text
                          style={[styles.metaLine, { color: dangerColor }]}
                          numberOfLines={2}
                        >
                          {row.errorMessage}
                        </Text>
                      ) : null}
                    </View>

                    {canUndo && (
                      <Pressable
                        onPress={() => handleUndoAudit(row)}
                        disabled={undoingAuditId === row.id}
                        accessibilityRole="button"
                        accessibilityLabel={`${t('mcp.audit_undo')} ${row.toolName}`}
                        style={({ pressed }) => [
                          styles.outlineBtn,
                          {
                            borderColor: colors.border,
                            opacity: pressed || undoingAuditId === row.id ? 0.6 : 1,
                          },
                        ]}
                      >
                        <RotateCcw size={14} color={colors.textPrimary} />
                        <Text style={[styles.outlineBtnText, { color: colors.textPrimary }]}>
                          {t('mcp.audit_undo')}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </View>
          </View>
        )}
      </ScrollView>

      {/* Create Token Modal */}
      <ResponsiveModal
        visible={createModalVisible}
        onClose={closeCreateModal}
        maxWidth={460}
      >
        <ScrollView
          contentContainerStyle={styles.modalBody}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.modalHeader}>
            <Text
              accessibilityRole="header"
              style={[styles.modalTitle, { color: colors.textPrimary }]}
            >
              {t('mcp.modal_title')}
            </Text>
            <Pressable
              onPress={closeCreateModal}
              disabled={submittingToken}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
              accessibilityState={{ disabled: submittingToken }}
              style={({ pressed }) => [
                styles.iconTouchTarget,
                { opacity: submittingToken ? 0.4 : pressed ? 0.6 : 1 },
              ]}
            >
              <X size={20} color={colors.textSecondary} />
            </Pressable>
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>
            {t('mcp.modal_label')}
          </Text>
          <TextInput
            value={labelInput}
            onChangeText={(next) => {
              setLabelInput(next);
              if (modalError) setModalError(null);
            }}
            accessibilityLabel={t('mcp.modal_label')}
            maxLength={80}
            returnKeyType="done"
            onSubmitEditing={() => Keyboard.dismiss()}
            placeholder={t('mcp.modal_label_placeholder')}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.modalInput,
              {
                color: colors.textPrimary,
                backgroundColor: colors.surface,
                borderColor: colors.border,
              },
            ]}
          />

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            {t('mcp.modal_scopes')}
          </Text>
          <View style={styles.chipRow}>
            {ALL_MCP_SCOPES.map((scope) => {
              const active = selectedScopes.includes(scope);
              return (
                <Pressable
                  key={scope}
                  onPress={() => toggleScope(scope)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.selectorChip,
                    {
                      backgroundColor: active ? colors.brand : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  {active && <Check size={14} color={colors.brandOn} />}
                  <Text
                    style={[
                      styles.selectorChipText,
                      { color: active ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {scope === 'transactions:read' ? t('mcp.scope_read') : t('mcp.scope_write')}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            {t('mcp.modal_expiry')}
          </Text>
          <View style={styles.chipRow}>
            {EXPIRY_OPTIONS.map((opt) => {
              const active = expiryDays === opt.value;
              return (
                <Pressable
                  key={String(opt.value)}
                  onPress={() => setExpiryDays(opt.value)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.selectorChip,
                    {
                      backgroundColor: active ? colors.primary : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.selectorChipText,
                      { color: active ? getContrastOnHex(colors.primary) : colors.textPrimary },
                    ]}
                  >
                    {t(opt.labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.fieldLabel, { color: colors.textSecondary, marginTop: 14 }]}>
            {t('mcp.modal_default_type')}
          </Text>
          <View style={styles.chipRow}>
            {TYPE_OPTIONS.map((opt) => {
              const active = defaultType === opt.type;
              return (
                <Pressable
                  key={opt.type}
                  onPress={() => setDefaultType(opt.type)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                  style={({ pressed }) => [
                    styles.selectorChip,
                    {
                      backgroundColor: active ? colors.primary : colors.surface,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.selectorChipText,
                      { color: active ? getContrastOnHex(colors.primary) : colors.textPrimary },
                    ]}
                  >
                    {t(opt.labelKey)}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {Boolean(modalError) && (
            <Text style={[styles.errorText, { color: dangerColor, marginTop: 12 }]}>
              {modalError}
            </Text>
          )}

          <Pressable
            onPress={() => void handleCreateToken()}
            disabled={submittingToken}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.primaryBtn,
              {
                backgroundColor: colors.brand,
                marginTop: 18,
                opacity: pressed || submittingToken ? 0.7 : 1,
              },
            ]}
          >
            {submittingToken && <ActivityIndicator size="small" color={colors.brandOn} />}
            <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
              {submittingToken ? t('mcp.modal_creating') : t('mcp.modal_submit')}
            </Text>
          </Pressable>
        </ScrollView>
      </ResponsiveModal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerBtnRight: {
    alignItems: 'center',
  },
  headerTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  scrollContent: {
    padding: 16,
    gap: 14,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  card: {
    borderRadius: 16,
    padding: 16,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 10,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  sectionBody: {
    marginTop: 10,
    gap: 10,
  },
  loadingWrap: {
    paddingVertical: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bodyHeading: {
    fontSize: 14,
    fontWeight: '700',
  },
  bodyText: {
    fontSize: 13,
    lineHeight: 19,
  },
  captionText: {
    fontSize: 12,
    lineHeight: 18,
  },
  errorText: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '600',
  },
  smallPrimaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
  },
  smallPrimaryBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: 8,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    marginTop: 12,
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  outlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  outlineBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  iconTouchTarget: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tokenBanner: {
    padding: 12,
    borderRadius: 12,
    gap: 8,
  },
  tokenBannerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tokenBannerTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  codeBox: {
    padding: 12,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    minWidth: 0,
  },
  codeBoxScrollWrap: {
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    minWidth: 0,
  },
  codeScrollContent: {
    padding: 12,
  },
  rawTokenWrap: {
    flexShrink: 1,
    ...(Platform.OS === 'web'
      ? ({ wordBreak: 'break-all', overflowWrap: 'anywhere' } as Record<string, unknown>)
      : {}),
  },
  monoText: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    lineHeight: 18,
  },
  monoMuted: {
    fontFamily: MONO_FONT,
    fontSize: 12,
    marginTop: 2,
  },
  listWrap: {
    marginTop: 4,
  },
  listRow: {
    paddingVertical: 12,
    gap: 8,
  },
  listRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  listRowMain: {
    flex: 1,
    minWidth: 0,
  },
  titleChipRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '700',
    flexShrink: 1,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  chip: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  chipText: {
    fontSize: 11,
    fontWeight: '700',
  },
  metaLine: {
    fontSize: 12,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  segmentRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 12,
  },
  segmentBtn: {
    flexGrow: 1,
    flexBasis: 90,
    minHeight: 44,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentBtnText: {
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'center',
  },
  selectorChip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
  },
  selectorChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  playgroundInput: {
    marginTop: 12,
    minHeight: 84,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    textAlignVertical: 'top',
  },
  previewBox: {
    marginTop: 10,
    padding: 12,
    borderRadius: 8,
  },
  previewContent: {
    gap: 10,
  },
  previewTopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  previewAmount: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
  },
  previewGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 14,
  },
  previewCell: {
    minWidth: 88,
    gap: 2,
  },
  metaLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  metaValue: {
    fontSize: 13,
    fontWeight: '600',
  },
  tabularText: {
    fontVariant: ['tabular-nums'],
  },
  stmtList: {
    marginTop: 4,
  },
  stmtRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 8,
  },
  stmtAmount: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  auditRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 12,
  },
  modalBody: {
    padding: 20,
    paddingBottom: 28,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 6,
  },
  modalInput: {
    minHeight: 44,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
});
