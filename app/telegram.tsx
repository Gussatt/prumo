import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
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
import {
  ArrowLeft,
  Bot,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardPaste,
  Copy,
  ExternalLink,
  KeyRound,
  MessageSquareText,
  RefreshCw,
  Send,
  Tag,
  Unlink,
} from 'lucide-react-native';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { AppIcon, type AppIconName } from '../src/components/AppIcon';
import { ReceiptImageUploadButton } from '../src/components/Forms/ReceiptImageUploadButton';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { showToast } from '../src/components/ui/ToastHost';
import type { ReceiptVisionSuccess } from '../src/services/receiptVision';
import { getContrastOnHex } from '../src/utils/color';
import { toDateKey } from '../src/utils/dateKey';
import { interpolate } from '../src/utils/interpolate';
import { parsePastedReceiptText } from '../src/utils/receiptTextParser';
import { createQuickTransaction, softDeleteTransactions } from '../src/hooks/useTransaction';
import {
  disconnectTelegram,
  fetchTelegramStatus,
  generateTelegramPairingCode,
  updateTelegramDefaultType,
  type PairingCodeResult,
  type TelegramImportItem,
  type TelegramLinkInfo,
} from '../src/services/telegramLink';
import {
  resolveTagAndCard,
  type TelegramTransactionType,
} from '../src/utils/telegramReceipt';

interface VisionReviewItem {
  key: string;
  selected: boolean;
  amount: number;
  description: string;
  dateYmd: string;
  type: TelegramTransactionType;
  tagId: string | null;
  tagName: string | null;
  cardId: string | null;
  cardName: string | null;
  installments: number | null;
}

const TYPE_OPTIONS: {
  type: TelegramTransactionType;
  icon: AppIconName;
  shortPt: string;
  shortEn: string;
}[] = [
  { type: 'daily', icon: 'diario', shortPt: 'Diário', shortEn: 'Daily' },
  { type: 'credit', icon: 'cartao', shortPt: 'Cartão', shortEn: 'Card' },
  { type: 'expense', icon: 'saidas', shortPt: 'Saída', shortEn: 'Expense' },
  { type: 'income', icon: 'entradas', shortPt: 'Entrada', shortEn: 'Income' },
  { type: 'savings', icon: 'economia', shortPt: 'Economia', shortEn: 'Savings' },
];

export default function TelegramIntegrationScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { user, syncNow, syncState } = useAuth();
  const { tags, tagKeywords, creditCards } = useFinanceData();
  const isPt = language === 'pt';

  const userId = user?.id ?? null;
  const requestIdRef = useRef(0);
  const openingTxRef = useRef(false);
  const savingPasteRef = useRef(false);
  const savingVisionRef = useRef(false);

  const [pasteInput, setPasteInput] = useState('');
  const [savingPaste, setSavingPaste] = useState(false);
  const [visionItems, setVisionItems] = useState<VisionReviewItem[]>([]);
  const [visionNotes, setVisionNotes] = useState<string | null>(null);
  const [savingVision, setSavingVision] = useState(false);

  const [loading, setLoading] = useState(Boolean(userId));
  const [schemaMissing, setSchemaMissing] = useState(false);
  const [link, setLink] = useState<TelegramLinkInfo | null>(null);
  const [imports, setImports] = useState<TelegramImportItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const [pairing, setPairing] = useState<PairingCodeResult | null>(null);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [updatingType, setUpdatingType] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  const getTypeColor = (type: TelegramTransactionType): string => {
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
  };

  const loadStatus = useCallback(async () => {
    const reqId = ++requestIdRef.current;
    if (!userId) {
      setLoading(false);
      setLink(null);
      setImports([]);
      setPairing(null);
      setSchemaMissing(false);
      setError(null);
      return;
    }
    setLoading(true);
    try {
      const res = await fetchTelegramStatus(userId);
      if (reqId !== requestIdRef.current) return;
      setSchemaMissing(res.schemaMissing);
      setLink(res.link);
      setImports(res.imports);
      setError(res.error);
      if (res.link) {
        setPairing(null);
      }
    } catch (e) {
      if (reqId !== requestIdRef.current) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (reqId === requestIdRef.current) {
        setLoading(false);
      }
    }
  }, [userId]);

  useEffect(() => {
    let cancelled = false;
    const reqId = ++requestIdRef.current;
    if (!userId) {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setLoading(false);
        setLink(null);
        setImports([]);
        setPairing(null);
        setSchemaMissing(false);
        setError(null);
      });
      return () => {
        cancelled = true;
      };
    }

    Promise.resolve().then(() => {
      if (!cancelled) setLoading(true);
    });

    fetchTelegramStatus(userId)
      .then((res) => {
        if (cancelled || reqId !== requestIdRef.current) return;
        setSchemaMissing(res.schemaMissing);
        setLink(res.link);
        setImports(res.imports);
        setError(res.error);
        if (res.link) {
          setPairing(null);
        }
      })
      .catch((e) => {
        if (cancelled || reqId !== requestIdRef.current) return;
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!cancelled && reqId === requestIdRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  const handleGenerateCode = async () => {
    if (generatingCode) return;
    setGeneratingCode(true);
    setError(null);
    try {
      const res = await generateTelegramPairingCode();
      setPairing(res);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      showToast({ message: msg });
    } finally {
      setGeneratingCode(false);
    }
  };

  const handleCopyCommand = async (command: string) => {
    try {
      if (Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(command);
        showToast({ message: t('telegram.copied') });
        return;
      }
      await Share.share({ message: command });
    } catch {
      showToast({ message: command });
    }
  };

  const handleOpenDeepLink = async (url: string) => {
    try {
      await Linking.openURL(url);
    } catch {
      showToast({ message: t('telegram.open_failed') });
    }
  };

  const handleChangeDefaultType = async (nextType: TelegramTransactionType) => {
    if (!user?.id || !link || updatingType || link.defaultType === nextType) return;
    setUpdatingType(true);
    try {
      await updateTelegramDefaultType(user.id, nextType);
      setLink({ ...link, defaultType: nextType });
      showToast({ message: t('telegram.default_type_saved') });
    } catch (e) {
      showToast({ message: e instanceof Error ? e.message : String(e) });
    } finally {
      setUpdatingType(false);
    }
  };

  const handleDisconnect = () => {
    if (!user?.id) return;
    appAlert(t('telegram.disconnect_title'), t('telegram.disconnect_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('telegram.disconnect_btn'),
        style: 'destructive',
        onPress: async () => {
          try {
            await disconnectTelegram(user.id);
            setLink(null);
            setPairing(null);
            showToast({ message: t('telegram.disconnected') });
          } catch (e) {
            showToast({ message: e instanceof Error ? e.message : String(e) });
          }
        },
      },
    ]);
  };

  const handleSyncAndRefresh = async () => {
    if (syncState === 'syncing' || loading) return;
    const syncRes = await syncNow();
    await loadStatus();
    if (syncRes) {
      showToast({ message: t('telegram.synced') });
    } else {
      showToast({ message: t('cloud.sync_error') });
    }
  };

  const handleOpenImportedTx = async (txId: string) => {
    if (openingTxRef.current) return;
    openingTxRef.current = true;
    try {
      // Ensure latest cloud transactions are pulled into local SQLite before opening edit screen
      await syncNow();
      router.push(`/add?id=${txId}`);
    } finally {
      openingTxRef.current = false;
    }
  };

  const successColor = isDark ? colors.greenDark : colors.green;
  const dangerColor = isDark ? colors.redDark : colors.red;

  const parsedPaste = useMemo(() => {
    if (!pasteInput.trim()) return null;
    return parsePastedReceiptText(pasteInput, {
      todayYmd: toDateKey(new Date()),
      defaultType: link?.defaultType ?? 'daily',
      tags,
      tagKeywords,
      creditCards,
    });
  }, [pasteInput, link?.defaultType, tags, tagKeywords, creditCards]);

  const handleSavePastedReceipt = async () => {
    if (!parsedPaste || savingPasteRef.current) return;
    savingPasteRef.current = true;
    setSavingPaste(true);
    try {
      const createdIds = await createQuickTransaction({
        amount: parsedPaste.amount,
        type: parsedPaste.type,
        dateYmd: parsedPaste.dateYmd,
        description: parsedPaste.description,
        tagId: parsedPaste.tagId,
        cardId: parsedPaste.cardId,
        installments: parsedPaste.installments,
      });
      setPasteInput('');
      showToast({
        message: `${parsedPaste.description} · ${formatMoney(parsedPaste.amount, language)}`,
        actionLabel: t('toast.undo'),
        onAction: () => {
          void softDeleteTransactions(createdIds);
        },
      });
    } catch {
      showToast({ message: t('tx.save_error') });
    } finally {
      savingPasteRef.current = false;
      setSavingPaste(false);
    }
  };

  const handleVisionExtracted = useCallback(
    (result: ReceiptVisionSuccess) => {
      const mapped: VisionReviewItem[] = result.items.map((item, idx) => {
        const resolved = resolveTagAndCard(item, { tags, tagKeywords, creditCards });
        return {
          key: `${Date.now()}-${idx}-${item.amount}`,
          selected: true,
          amount: item.amount,
          description: item.description,
          dateYmd: item.date,
          type: resolved.resolvedType,
          tagId: resolved.tagId,
          tagName: resolved.tagName,
          cardId: resolved.cardId,
          cardName: resolved.cardName,
          installments: item.installments ?? null,
        };
      });
      setVisionItems(mapped);
      setVisionNotes(result.notes ?? null);
    },
    [creditCards, tagKeywords, tags],
  );

  const handleToggleVisionItem = useCallback((key: string) => {
    setVisionItems((prev) =>
      prev.map((item) => (item.key === key ? { ...item, selected: !item.selected } : item)),
    );
  }, []);

  const handleDiscardVision = useCallback(() => {
    if (savingVisionRef.current) return;
    setVisionItems([]);
    setVisionNotes(null);
  }, []);

  const selectedVisionCount = useMemo(
    () => visionItems.filter((item) => item.selected).length,
    [visionItems],
  );

  const handleSaveVisionItems = useCallback(async () => {
    if (savingVisionRef.current) return;
    const chosen = visionItems.filter((item) => item.selected);
    if (chosen.length === 0) return;

    savingVisionRef.current = true;
    setSavingVision(true);
    const createdIds: string[] = [];
    try {
      for (const item of chosen) {
        const ids = await createQuickTransaction({
          amount: item.amount,
          type: item.type,
          dateYmd: item.dateYmd,
          description: item.description,
          tagId: item.tagId,
          cardId: item.cardId,
          installments: item.installments,
        });
        createdIds.push(...ids);
      }

      if (user) {
        void syncNow();
      }

      setVisionItems([]);
      setVisionNotes(null);

      const message =
        chosen.length === 1
          ? t('import_vis_saved_one')
          : interpolate(t('import_vis_saved_many'), { count: chosen.length });

      showToast({
        message,
        actionLabel: t('toast.undo'),
        durationMs: 7000,
        onAction: () => {
          void softDeleteTransactions(createdIds).then(() => {
            if (user) void syncNow();
          });
        },
      });
    } catch {
      if (createdIds.length > 0) {
        await softDeleteTransactions(createdIds).catch(() => {});
      }
      showToast({ message: t('tx.save_error') });
    } finally {
      savingVisionRef.current = false;
      setSavingVision(false);
    }
  }, [syncNow, t, user, visionItems]);

  const renderStatusPill = (status: TelegramImportItem['status']) => {
    const bg =
      status === 'imported'
        ? successColor
        : status === 'undone' || status === 'processing'
          ? colors.surface
          : dangerColor;
    const fg =
      status === 'imported'
        ? getContrastOnHex(successColor)
        : status === 'undone' || status === 'processing'
          ? colors.textSecondary
          : getContrastOnHex(dangerColor);
    const label =
      status === 'imported'
        ? t('telegram.status_imported')
        : status === 'undone'
          ? t('telegram.status_undone')
          : status === 'processing'
            ? '...'
            : t('telegram.status_failed');
    return (
      <View style={[styles.statusPill, { backgroundColor: bg }]}>
        <Text style={[styles.statusPillText, { color: fg }]}>{label}</Text>
      </View>
    );
  };

  return (
    <View style={[styles.root, { backgroundColor: isDark ? colors.bg : colors.surface, paddingTop: insets.top }]}>
      {/* Header */}
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Pressable
          onPress={() => {
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace('/menu');
            }
          }}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('telegram.back')}
          style={({ pressed }) => [styles.backBtn, { opacity: pressed ? 0.7 : 1 }]}
        >
          <ArrowLeft size={22} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.headerTitleWrap}>
          <Bot size={20} color={colors.brandText} />
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
            {t('telegram.title')}
          </Text>
        </View>
        {user ? (
          <Pressable
            onPress={() => void handleSyncAndRefresh()}
            disabled={syncState === 'syncing' || loading}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('telegram.sync_now')}
            style={({ pressed }) => [
              styles.iconBtn,
              { opacity: pressed || syncState === 'syncing' || loading ? 0.5 : 1 },
            ]}
          >
            <RefreshCw size={18} color={colors.textSecondary} />
          </Pressable>
        ) : (
          <View style={styles.iconBtn} />
        )}
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(32, insets.bottom + 24) },
        ]}
      >
        {/* Hero Overview Card */}
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <View style={styles.heroHeader}>
            <Bot size={20} color={colors.textSecondary} style={{ marginTop: 2 }} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                {t('telegram.hero_title')}
              </Text>
              <Text style={[styles.cardSubtitle, { color: colors.textSecondary }]}>
                {t('telegram.hero_subtitle')}
              </Text>
            </View>
          </View>

          <View style={styles.featureRow}>
            <View style={[styles.featureChip, { backgroundColor: colors.surface }]}>
              <Camera size={14} color={colors.textSecondary} />
              <Text style={[styles.featureChipText, { color: colors.textPrimary }]}>
                {t('telegram.feature_screenshots')}
              </Text>
            </View>
            <View style={[styles.featureChip, { backgroundColor: colors.surface }]}>
              <MessageSquareText size={14} color={colors.textSecondary} />
              <Text style={[styles.featureChipText, { color: colors.textPrimary }]}>
                {t('telegram.feature_text')}
              </Text>
            </View>
            <View style={[styles.featureChip, { backgroundColor: colors.surface }]}>
              <Tag size={14} color={colors.textSecondary} />
              <Text style={[styles.featureChipText, { color: colors.textPrimary }]}>
                {t('telegram.feature_autotag')}
              </Text>
            </View>
          </View>
        </View>

        {/* Auth / Connection State Card */}
        {!user ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('telegram.login_required_title')}
            </Text>
            <Text style={[styles.cardSubtitle, { color: colors.textSecondary, marginTop: 4 }]}>
              {t('telegram.login_required_desc')}
            </Text>
            <Pressable
              onPress={() => router.push('/auth/login')}
              style={({ pressed }) => [
                styles.primaryBtn,
                { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {t('telegram.login_cta')}
              </Text>
            </Pressable>
          </View>
        ) : loading ? (
          <View style={[styles.card, styles.centerCard, { backgroundColor: colors.cardBg }]}>
            <ActivityIndicator size="small" color={colors.brandText} />
          </View>
        ) : schemaMissing ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('telegram.schema_missing_title')}
            </Text>
            <Text style={[styles.cardSubtitle, { color: colors.textSecondary, marginTop: 6 }]}>
              {t('telegram.schema_missing_desc')}
            </Text>
            <Pressable
              onPress={() => setShowGuide(true)}
              style={({ pressed }) => [
                styles.secondaryBtn,
                { backgroundColor: colors.surface, opacity: pressed ? 0.8 : 1 },
              ]}
            >
              <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                {t('telegram.view_setup_guide')}
              </Text>
            </Pressable>
          </View>
        ) : link ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
            <View style={styles.connectedRow}>
              <CheckCircle2 size={20} color={successColor} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[styles.cardTitle, { color: colors.textPrimary }]}>
                  {t('telegram.connected_title')}
                </Text>
                <Text numberOfLines={1} style={[styles.cardSubtitle, { color: colors.textSecondary }]}>
                  {link.telegramUsername
                    ? `@${link.telegramUsername}`
                    : link.telegramFirstName || `Chat #${link.telegramChatId}`}
                </Text>
              </View>
              <View style={[styles.statusPill, { backgroundColor: successColor }]}>
                <Text style={[styles.statusPillText, { color: getContrastOnHex(successColor) }]}>
                  {t('telegram.connected_badge')}
                </Text>
              </View>
            </View>

            <View style={[styles.divider, { backgroundColor: colors.border }]} />

            <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
              {t('telegram.default_type_label')}
            </Text>
            <View style={styles.typeBar}>
              {TYPE_OPTIONS.map((opt) => {
                const active = link.defaultType === opt.type;
                const pillColor = getTypeColor(opt.type);
                return (
                  <Pressable
                    key={opt.type}
                    disabled={updatingType}
                    hitSlop={4}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => void handleChangeDefaultType(opt.type)}
                    style={({ pressed }) => [
                      styles.typePill,
                      {
                        backgroundColor: active ? pillColor : colors.surface,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <AppIcon
                      name={opt.icon}
                      size={14}
                      color={active ? getContrastOnHex(pillColor) : undefined}
                    />
                    <Text
                      style={[
                        styles.typePillText,
                        { color: active ? getContrastOnHex(pillColor) : colors.textPrimary },
                      ]}
                    >
                      {isPt ? opt.shortPt : opt.shortEn}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            <View style={styles.actionRow}>
              <Pressable
                onPress={() => void handleSyncAndRefresh()}
                disabled={syncState === 'syncing'}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  styles.actionRowBtn,
                  { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <RefreshCw size={16} color={colors.brandOn} />
                <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                  {t('telegram.sync_now')}
                </Text>
              </Pressable>
              <Pressable
                onPress={handleDisconnect}
                style={({ pressed }) => [
                  styles.dangerBtn,
                  styles.actionRowSideBtn,
                  { backgroundColor: colors.surface, opacity: pressed ? 0.8 : 1 },
                ]}
              >
                <Unlink size={16} color={dangerColor} />
                <Text style={[styles.dangerBtnText, { color: dangerColor }]}>
                  {t('telegram.disconnect_btn')}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('telegram.connect_title')}
            </Text>
            <Text style={[styles.cardSubtitle, { color: colors.textSecondary, marginTop: 4 }]}>
              {t('telegram.connect_desc')}
            </Text>

            {pairing ? (
              <View style={[styles.codeBox, { backgroundColor: colors.surface }]}>
                <Text style={[styles.codeHint, { color: colors.textSecondary }]}>
                  {t('telegram.send_command_hint')}
                </Text>
                <Text selectable style={[styles.codeText, { color: colors.textPrimary }]}>
                  {pairing.command}
                </Text>
                <Text style={[styles.codeExpiry, { color: colors.textMuted }]}>
                  {t('telegram.code_ttl')}
                </Text>

                <View style={styles.actionRow}>
                  <Pressable
                    onPress={() => void handleCopyCommand(pairing.command)}
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      styles.actionRowBtn,
                      { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                    ]}
                  >
                    <Copy size={15} color={colors.brandOn} />
                    <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                      {t('telegram.copy_command')}
                    </Text>
                  </Pressable>
                  {pairing.deepLink && (
                    <Pressable
                      onPress={() => void handleOpenDeepLink(pairing.deepLink!)}
                      style={({ pressed }) => [
                        styles.secondaryBtn,
                        styles.actionRowSideBtn,
                        { backgroundColor: isDark ? colors.bg : colors.cardBg, opacity: pressed ? 0.8 : 1 },
                      ]}
                    >
                      <ExternalLink size={15} color={colors.textPrimary} />
                      <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                        {t('telegram.open_telegram')}
                      </Text>
                    </Pressable>
                  )}
                </View>

                <Pressable
                  onPress={() => void loadStatus()}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    {
                      marginTop: 8,
                      backgroundColor: isDark ? colors.bg : colors.cardBg,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <RefreshCw size={15} color={colors.textPrimary} />
                  <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                    {t('telegram.check_connection')}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <Pressable
                onPress={() => void handleGenerateCode()}
                disabled={generatingCode}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  { backgroundColor: colors.brand, opacity: pressed || generatingCode ? 0.8 : 1 },
                ]}
              >
                {generatingCode ? (
                  <ActivityIndicator size="small" color={colors.brandOn} />
                ) : (
                  <KeyRound size={16} color={colors.brandOn} />
                )}
                <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                  {t('telegram.generate_code')}
                </Text>
              </Pressable>
            )}

            {error && (
              <Text style={[styles.errorText, { color: dangerColor }]}>{error}</Text>
            )}
          </View>
        )}

        {/* Recent Telegram Imports */}
        {user && !schemaMissing && (
          <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
            <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
              {t('telegram.recent_imports')}
            </Text>
            {imports.length === 0 ? (
              <Text style={[styles.cardSubtitle, { color: colors.textMuted, marginTop: 6 }]}>
                {t('telegram.no_imports')}
              </Text>
            ) : (
              <View style={styles.importList}>
                {imports.map((imp, idx) => {
                  const firstItem = imp.extractedItems[0];
                  const firstTxId = imp.transactionIds[0];
                  const canOpen = imp.status === 'imported' && Boolean(firstTxId);
                  return (
                    <Pressable
                      key={imp.id}
                      disabled={!canOpen}
                      onPress={() => {
                        if (firstTxId) void handleOpenImportedTx(firstTxId);
                      }}
                      style={({ pressed }) => [
                        styles.importRow,
                        {
                          borderTopColor: colors.border,
                          borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                          opacity: pressed ? 0.75 : 1,
                        },
                      ]}
                    >
                      {imp.sourceKind === 'text' ? (
                        <MessageSquareText size={16} color={colors.textSecondary} />
                      ) : (
                        <Camera size={16} color={colors.textSecondary} />
                      )}
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          numberOfLines={1}
                          style={[styles.importDesc, { color: colors.textPrimary }]}
                        >
                          {firstItem
                            ? imp.extractedItems.length > 1
                              ? `${firstItem.description} (+${imp.extractedItems.length - 1})`
                              : firstItem.description
                            : imp.rawCaption || t('telegram.source_screenshot')}
                        </Text>
                        <View style={styles.importMetaRow}>
                          {firstItem && (
                            <Text style={[styles.importAmount, { color: colors.textSecondary }]}>
                              {formatMoney(firstItem.amount, language)}
                            </Text>
                          )}
                          {imp.aiProvider && (
                            <Text
                              numberOfLines={1}
                              style={[styles.importProvider, { color: colors.textMuted, flexShrink: 1 }]}
                            >
                              • {imp.aiProvider}
                            </Text>
                          )}
                        </View>
                      </View>
                      {renderStatusPill(imp.status)}
                    </Pressable>
                  );
                })}
              </View>
            )}
          </View>
        )}

        {/* In-App Receipt / SMS Quick-Paste Parser */}
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <View style={styles.heroHeader}>
            <ClipboardPaste size={18} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                {t('telegram.paste_title')}
              </Text>
              <Text style={[styles.cardSubtitle, { color: colors.textSecondary }]}>
                {t('telegram.paste_subtitle')}
              </Text>
            </View>
          </View>

          <TextInput
            value={pasteInput}
            onChangeText={setPasteInput}
            multiline
            numberOfLines={3}
            placeholder={t('telegram.paste_placeholder')}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.pasteInput,
              {
                color: colors.textPrimary,
                backgroundColor: colors.surface,
              },
            ]}
          />

          {parsedPaste && (
            <View style={[styles.pastePreview, { backgroundColor: colors.surface }]}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[styles.importDesc, { color: colors.textPrimary }]}>
                  {parsedPaste.description}
                </Text>
                <Text
                  numberOfLines={2}
                  style={[
                    styles.importProvider,
                    styles.pastePreviewMeta,
                    { color: colors.textSecondary },
                  ]}
                >
                  {formatMoney(parsedPaste.amount, language)}
                  {parsedPaste.tagName ? ` • ${parsedPaste.tagName}` : ''}
                  {parsedPaste.cardName ? ` • ${parsedPaste.cardName}` : ''}
                  {parsedPaste.installments ? ` • ${parsedPaste.installments}x` : ''}
                </Text>
              </View>
              <Pressable
                onPress={() => void handleSavePastedReceipt()}
                disabled={savingPaste}
                style={({ pressed }) => [
                  styles.pasteSaveBtn,
                  { backgroundColor: colors.brand, opacity: pressed || savingPaste ? 0.8 : 1 },
                ]}
              >
                <Text style={[styles.pasteSaveText, { color: colors.brandOn }]}>
                  {t('telegram.paste_save')}
                </Text>
              </Pressable>
            </View>
          )}
        </View>

        {/* In-App Receipt Screenshot / Photo Upload */}
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <View style={styles.heroHeader}>
            <Camera size={18} color={colors.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                {t('import_vis_section_title')}
              </Text>
              <Text style={[styles.cardSubtitle, { color: colors.textSecondary }]}>
                {t('import_vis_section_subtitle')}
              </Text>
            </View>
          </View>

          <View style={styles.visionUploaderWrap}>
            <ReceiptImageUploadButton
              defaultType={link?.defaultType ?? 'daily'}
              tags={tags}
              creditCards={creditCards}
              caption={pasteInput.trim() || undefined}
              disabled={savingVision}
              enableGlobalWebPaste
              onExtracted={handleVisionExtracted}
            />
          </View>

          {visionItems.length > 0 && (
            <View style={[styles.visionReviewWrap, { borderTopColor: colors.border }]}>
              <Text style={[styles.sectionLabel, { color: colors.textSecondary }]}>
                {visionItems.length === 1
                  ? t('import_vis_review_count_one')
                  : interpolate(t('import_vis_review_count'), { count: visionItems.length })}
              </Text>
              {visionNotes && (
                <Text style={[styles.importProvider, { color: colors.textMuted, marginBottom: 6 }]}>
                  {visionNotes}
                </Text>
              )}

              <View style={styles.visionItemsList}>
                {visionItems.map((item) => {
                  const typeMeta = TYPE_OPTIONS.find((opt) => opt.type === item.type);
                  const typeLabel = typeMeta
                    ? isPt
                      ? typeMeta.shortPt
                      : typeMeta.shortEn
                    : item.type;
                  const [yy, mm, dd] = item.dateYmd.split('-');
                  const displayDate =
                    yy && mm && dd
                      ? isPt
                        ? `${dd}/${mm}/${yy}`
                        : `${mm}/${dd}/${yy}`
                      : item.dateYmd;
                  const metaParts = [
                    formatMoney(item.amount, language),
                    typeLabel,
                    displayDate,
                  ];
                  if (item.tagName) metaParts.push(item.tagName);
                  if (item.cardName) metaParts.push(item.cardName);
                  if (item.installments && item.installments >= 2) {
                    metaParts.push(`${item.installments}x`);
                  }
                  return (
                    <Pressable
                      key={item.key}
                      onPress={() => handleToggleVisionItem(item.key)}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: item.selected }}
                      accessibilityLabel={interpolate(t('import_vis_a11y_toggle_item'), {
                        description: item.description,
                      })}
                      style={({ pressed }) => [
                        styles.visionItemRow,
                        {
                          backgroundColor: colors.surface,
                          opacity: pressed ? 0.8 : item.selected ? 1 : 0.65,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.visionCheckbox,
                          {
                            borderColor: item.selected ? colors.brand : colors.textSecondary,
                            backgroundColor: item.selected ? colors.brand : 'transparent',
                          },
                        ]}
                      >
                        {item.selected && (
                          <Check size={13} color={colors.brandOn} strokeWidth={3} />
                        )}
                      </View>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          numberOfLines={1}
                          style={[styles.importDesc, { color: colors.textPrimary }]}
                        >
                          {item.description}
                        </Text>
                        <Text
                          numberOfLines={2}
                          style={[
                            styles.importProvider,
                            styles.pastePreviewMeta,
                            { color: colors.textSecondary },
                          ]}
                        >
                          {metaParts.join(' · ')}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
              </View>

              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => void handleSaveVisionItems()}
                  disabled={selectedVisionCount === 0 || savingVision}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    styles.actionRowBtn,
                    {
                      backgroundColor: colors.brand,
                      opacity:
                        selectedVisionCount === 0 || savingVision ? 0.5 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  {savingVision ? (
                    <ActivityIndicator size="small" color={colors.brandOn} />
                  ) : (
                    <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                      {selectedVisionCount === 1
                        ? t('import_vis_save_selected_one')
                        : interpolate(t('import_vis_save_selected'), {
                            count: selectedVisionCount,
                          })}
                    </Text>
                  )}
                </Pressable>
                <Pressable
                  onPress={handleDiscardVision}
                  disabled={savingVision}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    styles.actionRowSideBtn,
                    {
                      backgroundColor: colors.surface,
                      opacity: savingVision ? 0.5 : pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                    {t('import_vis_discard')}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}
        </View>

        {/* Collapsible Setup & Usage Guide */}
        <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
          <Pressable
            onPress={() => setShowGuide((prev) => !prev)}
            accessibilityRole="button"
            style={styles.guideHeader}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 }}>
              <Send size={16} color={colors.textSecondary} />
              <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                {t('telegram.guide_title')}
              </Text>
            </View>
            {showGuide ? (
              <ChevronUp size={18} color={colors.textSecondary} />
            ) : (
              <ChevronDown size={18} color={colors.textSecondary} />
            )}
          </Pressable>

          {showGuide && (
            <View style={styles.guideBody}>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>
                1. {t('telegram.guide_step_1')}
              </Text>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>
                2. {t('telegram.guide_step_2')}
              </Text>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>
                3. {t('telegram.guide_step_3')}
              </Text>
              <Text style={[styles.guideStep, { color: colors.textSecondary }]}>
                4. {t('telegram.guide_step_4')}
              </Text>
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: { padding: 4, minWidth: 44, minHeight: 44, justifyContent: 'center' },
  headerTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    justifyContent: 'center',
  },
  headerTitle: { fontSize: 17, fontWeight: '700' },
  iconBtn: {
    padding: 4,
    minWidth: 44,
    minHeight: 44,
    alignItems: 'flex-end',
    justifyContent: 'center',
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
  centerCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 28,
  },
  heroHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  cardSubtitle: { fontSize: 13, lineHeight: 19, marginTop: 2 },
  featureRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 14,
  },
  featureChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
  },
  featureChipText: { fontSize: 12, fontWeight: '600' },
  connectedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  divider: { height: StyleSheet.hairlineWidth, marginVertical: 14 },
  sectionLabel: { fontSize: 12, fontWeight: '700', marginBottom: 8 },
  typeBar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 14,
  },
  typePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 38,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 8,
  },
  typePillText: { fontSize: 12, fontWeight: '700' },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 12,
  },
  actionRowBtn: {
    flexGrow: 1,
    flexBasis: 140,
    marginTop: 0,
  },
  actionRowSideBtn: {
    flexGrow: 1,
    flexBasis: 110,
    marginTop: 0,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minHeight: 44,
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 8,
    marginTop: 12,
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 8,
    marginTop: 12,
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '600' },
  dangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 8,
    marginTop: 12,
  },
  dangerBtnText: { fontSize: 13, fontWeight: '700' },
  codeBox: {
    marginTop: 14,
    padding: 14,
    borderRadius: 8,
  },
  codeHint: { fontSize: 12, fontWeight: '600', textAlign: 'center' },
  codeText: {
    fontSize: 19,
    fontWeight: '700',
    textAlign: 'center',
    letterSpacing: 0.2,
    fontVariant: ['tabular-nums'],
    marginTop: 6,
  },
  codeExpiry: { fontSize: 11, textAlign: 'center', marginTop: 4 },
  errorText: { fontSize: 12, marginTop: 10 },
  importList: { marginTop: 8 },
  importRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  importDesc: { fontSize: 14, fontWeight: '600' },
  importMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
  importAmount: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  importProvider: { fontSize: 11 },
  pastePreviewMeta: { marginTop: 2, fontVariant: ['tabular-nums'] },
  statusPill: {
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    flexShrink: 0,
  },
  statusPillText: { fontSize: 11, fontWeight: '700' },
  guideHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
  },
  guideBody: {
    marginTop: 12,
    gap: 8,
  },
  guideStep: { fontSize: 13, lineHeight: 19 },
  pasteInput: {
    marginTop: 12,
    minHeight: 74,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
    textAlignVertical: 'top',
  },
  pastePreview: {
    marginTop: 10,
    padding: 12,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  pasteSaveBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
  },
  pasteSaveText: { fontSize: 13, fontWeight: '700' },
  visionUploaderWrap: {
    marginTop: 12,
  },
  visionReviewWrap: {
    marginTop: 14,
    paddingTop: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  visionItemsList: {
    gap: 8,
  },
  visionItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  visionCheckbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
});
