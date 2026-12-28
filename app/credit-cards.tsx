import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { format } from 'date-fns';
import { useLocalSearchParams, useRouter } from 'expo-router';
import {
  ArrowLeft,
  ChevronRight,
  CreditCard as CardIcon,
  Edit2,
  Plus,
  Trash2,
  X,
} from 'lucide-react-native';
import * as Crypto from 'expo-crypto';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  db,
  nowIso,
  setConfigValue,
  useConfigValue,
  useSQL,
  type CreditCard,
} from '../src/db/db';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import type { Language, TranslationKey } from '../src/context/translations';
import { ResponsiveModal } from '../src/components/ui/ResponsiveModal';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { AnimatedProgressBar } from '../src/components/ui/Motion';
import { MOTION } from '../src/utils/motionConfig';
import { MovementModal } from '../src/components/Forms/MovementModal';
import { StatementTransactionsDrawer } from '../src/components/CreditCards/StatementTransactionsDrawer';
import { InstallmentPayoffSection } from '../src/components/CreditCards/InstallmentPayoffSection';
import { getDateLocale } from '../src/utils/format';
import { parseDateKey, toDateKey } from '../src/utils/dateKey';
import { interpolate } from '../src/utils/interpolate';
import {
  CREDIT_CARD_LIMITS_CONFIG_KEY,
  buildCreditCardsOverview,
  parseCardLimitsConfig,
  parseCreditLimitInput,
  serializeCardLimitsConfig,
  type CountdownUrgency,
  type StatementKind,
  type UtilizationStatus,
} from '../src/utils/creditCardCycle';

const CARD_COLORS = ['#F59E0B', '#9333EA', '#E11D48', '#16A34A', '#EA580C', '#57534E'];

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return `rgba(128, 128, 128, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function relativeLuminance(r: number, g: number, b: number): number {
  const ch = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function ensureBadgeTextTone(hex: string, isDark: boolean): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const target = isDark ? 255 : 0;
  const amt = 0.2;
  const toHex = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, '0');
  return `#${toHex(r + (target - r) * amt)}${toHex(g + (target - g) * amt)}${toHex(b + (target - b) * amt)}`;
}

function getSwatchIconColor(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#FFFFFF';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const lum = relativeLuminance(r, g, b);
  const darkContrast = (lum + 0.05) / (0.008 + 0.05);
  const whiteContrast = (1.0 + 0.05) / (lum + 0.05);
  return darkContrast > whiteContrast ? '#1C1612' : '#FFFFFF';
}

function formatShortDate(dateKey: string, language: Language): string {
  const parsed = parseDateKey(dateKey);
  if (Number.isNaN(parsed.getTime())) return dateKey;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function formatLimitForInput(value: number, language: Language): string {
  const isWhole = Math.abs(value - Math.round(value)) < 1e-6;
  if (isWhole) {
    return String(Math.round(value));
  }
  const fixed = value.toFixed(2);
  return language === 'pt' ? fixed.replace('.', ',') : fixed;
}

function formatClosingCountdown(
  daysUntil: number,
  dateKey: string,
  language: Language,
  t: (key: TranslationKey) => string,
): string {
  if (daysUntil <= 0) return t('cards.closes_today');
  const shortDate = formatShortDate(dateKey, language);
  if (daysUntil === 1) return `${t('cards.closes_tomorrow')} · ${shortDate}`;
  return `${interpolate(t('cards.closes_in_days'), { days: String(daysUntil) })} · ${shortDate}`;
}

function formatDueCountdown(
  daysUntil: number,
  dateKey: string,
  language: Language,
  t: (key: TranslationKey) => string,
): string {
  if (daysUntil <= 0) return t('cards.due_today');
  const shortDate = formatShortDate(dateKey, language);
  if (daysUntil === 1) return `${t('cards.due_tomorrow')} · ${shortDate}`;
  return `${interpolate(t('cards.due_in_days'), { days: String(daysUntil) })} · ${shortDate}`;
}

function formatChargeCount(
  count: number,
  t: (key: TranslationKey) => string,
): string {
  if (count <= 0) return t('cards.no_charges');
  if (count === 1) return t('cards.charges_one');
  return interpolate(t('cards.charges_many'), { count: String(count) });
}

export default function CreditCardsScreen() {
  const router = useRouter();
  const { cardId: rawCardId } = useLocalSearchParams<{ cardId?: string | string[] }>();
  const focusedCardId = Array.isArray(rawCardId) ? rawCardId[0] : rawCardId;
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const isUltraNarrow = width < 340;
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();

  const { saldosTransactions, tags } = useFinanceData();
  const cards = useSQL<CreditCard>(
    'SELECT * FROM credit_cards WHERE deleted_at IS NULL ORDER BY name ASC',
  );
  const rawLimitsConfig = useConfigValue(CREDIT_CARD_LIMITS_CONFIG_KEY, '{}');
  const limitsByCardId = useMemo(
    () => parseCardLimitsConfig(rawLimitsConfig),
    [rawLimitsConfig],
  );

  const todayKey = useMemo(() => toDateKey(new Date()), []);
  const overview = useMemo(
    () =>
      buildCreditCardsOverview({
        creditCards: cards,
        transactions: saldosTransactions,
        today: todayKey,
        limitsByCardId,
      }),
    [cards, saldosTransactions, todayKey, limitsByCardId],
  );

  const cardsWithActiveSpendCount = useMemo(
    () => overview.cards.filter((c) => c.utilization.activeBalance > 0).length,
    [overview.cards],
  );

  // Create / Edit Card modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<CreditCard | null>(null);
  const [name, setName] = useState('');
  const [closingDay, setClosingDay] = useState('');
  const [dueDay, setDueDay] = useState('');
  const [limitInput, setLimitInput] = useState('');
  const [color, setColor] = useState(CARD_COLORS[0]);

  // 1-tap Statement Transactions Drawer state
  const [selectedStatement, setSelectedStatement] = useState<{
    cardId: string;
    kind: StatementKind;
  } | null>(null);
  const [editingTxId, setEditingTxId] = useState<string | null>(null);
  const [isIosModalHandoff, setIsIosModalHandoff] = useState(false);
  const modalHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (modalHandoffTimerRef.current) {
        clearTimeout(modalHandoffTimerRef.current);
      }
    };
  }, []);

  const handleEditStatementTransaction = useCallback((sourceId: string) => {
    if (Platform.OS === 'ios') {
      // Avoid iOS simultaneous <Modal> presentation issues (matching DesktopLedgerGrid)
      setIsIosModalHandoff(true);
      if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
      modalHandoffTimerRef.current = setTimeout(() => {
        setEditingTxId(sourceId);
      }, 80);
      return;
    }
    setEditingTxId(sourceId);
  }, []);

  const handleCloseMovementModal = useCallback(() => {
    if (modalHandoffTimerRef.current) {
      clearTimeout(modalHandoffTimerRef.current);
    }
    setEditingTxId(null);
    if (Platform.OS === 'ios') {
      modalHandoffTimerRef.current = setTimeout(() => {
        setIsIosModalHandoff(false);
      }, MOTION.modalExit + 80);
      return;
    }
    setIsIosModalHandoff(false);
  }, []);

  const activeDrawerBreakdown = useMemo(() => {
    if (!selectedStatement) return null;
    return (
      overview.cards.find((item) => item.card.id === selectedStatement.cardId) ?? null
    );
  }, [overview.cards, selectedStatement]);

  const openCreate = useCallback(() => {
    setEditingCard(null);
    setName('');
    setClosingDay('');
    setDueDay('');
    setLimitInput('');
    setColor(CARD_COLORS[0]);
    setIsModalOpen(true);
  }, []);

  const openEdit = useCallback(
    (card: CreditCard) => {
      setEditingCard(card);
      setName(card.name);
      setClosingDay(card.closingDay ? String(card.closingDay) : '');
      setDueDay(card.dueDay ? String(card.dueDay) : '');
      const existingLimit = limitsByCardId[card.id];
      setLimitInput(
        existingLimit != null ? formatLimitForInput(existingLimit, language) : '',
      );
      setColor(card.color || CARD_COLORS[0]);
      setIsModalOpen(true);
    },
    [language, limitsByCardId],
  );

  const clampDay = (raw: string): number | null => {
    const n = parseInt(raw.replace(/\D/g, ''), 10);
    if (!Number.isFinite(n) || n < 1) return null;
    return Math.min(31, n);
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    if (!cleanName) {
      appAlert(t('cards.error_title'), t('cards.error_name_required'));
      return;
    }
    const cDay = clampDay(closingDay);
    const dDay = clampDay(dueDay);
    const trimmedLimit = limitInput.trim();
    const parsedLimit = trimmedLimit ? parseCreditLimitInput(trimmedLimit) : null;
    if (trimmedLimit && parsedLimit === null) {
      appAlert(t('cards.error_title'), t('cards.error_limit_invalid'));
      return;
    }
    const targetId = editingCard ? editingCard.id : Crypto.randomUUID();
    const now = nowIso();

    const nextLimits: Record<string, number> = { ...limitsByCardId };
    if (parsedLimit != null) {
      nextLimits[targetId] = parsedLimit;
    } else {
      delete nextLimits[targetId];
    }
    const serializedLimits = serializeCardLimitsConfig(nextLimits);

    await db.withTransactionAsync(async () => {
      if (editingCard) {
        await db.exec(
          'UPDATE credit_cards SET name = ?, closing_day = ?, due_day = ?, color = ?, updated_at = ?, deleted_at = NULL WHERE id = ?',
          [cleanName, cDay, dDay, color, now, targetId],
        );
      } else {
        await db.exec(
          'INSERT INTO credit_cards (id, name, closing_day, due_day, color, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, NULL)',
          [targetId, cleanName, cDay, dDay, color, now],
        );
      }
      await setConfigValue(CREDIT_CARD_LIMITS_CONFIG_KEY, serializedLimits);
    });

    setIsModalOpen(false);
  };

  const handleDelete = (card: CreditCard) => {
    appAlert(
      t('cards.delete_title'),
      interpolate(t('cards.delete_message'), { name: card.name }),
      [
        { text: t('cards.cancel'), style: 'cancel' },
        {
          text: t('cards.delete'),
          style: 'destructive',
          onPress: async () => {
            const now = nowIso();
            const hasSavedLimit = card.id in limitsByCardId;
            const nextLimits = { ...limitsByCardId };
            delete nextLimits[card.id];

            await db.withTransactionAsync(async () => {
              await db.exec(
                'UPDATE transactions SET card_id = NULL, updated_at = ? WHERE card_id = ?',
                [now, card.id],
              );
              await db.exec(
                'UPDATE credit_cards SET deleted_at = ?, updated_at = ? WHERE id = ?',
                [now, now, card.id],
              );
              if (hasSavedLimit) {
                await setConfigValue(
                  CREDIT_CARD_LIMITS_CONFIG_KEY,
                  serializeCardLimitsConfig(nextLimits),
                );
              }
            });

            setSelectedStatement((prev) =>
              prev && prev.cardId === card.id ? null : prev,
            );
          },
        },
      ],
    );
  };

  const dangerColor = isDark ? colors.redDark : colors.red;
  const healthyColor = isDark ? colors.greenDark : colors.green;
  const highColor = isDark ? colors.pinkDark : colors.pink;
  const cardFallbackColor = isDark ? colors.purpleDark : colors.purple;
  const pillAlpha = isDark ? 0.18 : 0.12;
  const dangerBadgeText = ensureBadgeTextTone(dangerColor, isDark);
  const healthyBadgeText = ensureBadgeTextTone(healthyColor, isDark);
  const highBadgeText = ensureBadgeTextTone(highColor, isDark);

  const getUrgencyPalette = (urgency: CountdownUrgency) => {
    if (urgency === 'today') {
      return {
        bg: hexToRgba(dangerColor, pillAlpha),
        text: dangerBadgeText,
      };
    }
    if (urgency === 'soon') {
      return {
        bg: hexToRgba(colors.amber, pillAlpha),
        text: colors.brandText,
      };
    }
    return {
      bg: colors.surface,
      text: colors.textSecondary,
    };
  };

  const getUtilizationPalette = (status: UtilizationStatus) => {
    switch (status) {
      case 'healthy':
        return {
          bar: healthyColor,
          badgeBg: hexToRgba(healthyColor, pillAlpha),
          badgeText: healthyBadgeText,
          label: t('cards.utilization_status_healthy'),
        };
      case 'moderate':
        return {
          bar: colors.amber,
          badgeBg: hexToRgba(colors.amber, pillAlpha),
          badgeText: colors.brandText,
          label: t('cards.utilization_status_moderate'),
        };
      case 'high':
        return {
          bar: highColor,
          badgeBg: hexToRgba(highColor, pillAlpha),
          badgeText: highBadgeText,
          label: t('cards.utilization_status_high'),
        };
      case 'over':
        return {
          bar: dangerColor,
          badgeBg: hexToRgba(dangerColor, pillAlpha),
          badgeText: dangerBadgeText,
          label: t('cards.utilization_status_over'),
        };
      default:
        return {
          bar: colors.brand,
          badgeBg: colors.surface,
          badgeText: colors.textSecondary,
          label: null,
        };
    }
  };

  const overallPalette = getUtilizationPalette(overview.overallUtilizationStatus);

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {/* Top Bar */}
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/menu'))}
            style={styles.iconBtn}
            hitSlop={10}
          >
            <ArrowLeft size={22} color={colors.textPrimary} />
          </Pressable>
          <Text
            style={[styles.title, { color: colors.textPrimary }]}
            numberOfLines={1}
          >
            {t('cards.title')}
          </Text>
        </View>
        <Pressable
          onPress={openCreate}
          accessibilityRole="button"
          accessibilityLabel={t('cards.add_card')}
          style={styles.iconBtn}
          hitSlop={10}
        >
          <Plus size={24} color={colors.textPrimary} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          !isDesktop && styles.contentMobile,
          isDesktop && { maxWidth: 760, width: '100%', alignSelf: 'center' },
        ]}
      >
        {overview.cards.length === 0 ? (
          <View
            style={[
              styles.emptyCard,
              { backgroundColor: colors.surface },
            ]}
          >
            <CardIcon size={30} color={colors.brandText} />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('cards.empty_title')}
            </Text>
            <Text style={[styles.emptySub, { color: colors.textSecondary }]}>
              {t('cards.empty_sub')}
            </Text>
            <Pressable
              onPress={openCreate}
              style={[styles.primaryBtn, { backgroundColor: colors.brand }]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {t('cards.add_card')}
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.cardsStack}>
            {/* Unboxed Portfolio Summary */}
            <View style={styles.summaryCard}>
              <View style={styles.summaryHeaderRow}>
                <Text style={[styles.summaryTitle, { color: colors.textMuted }]}>
                  {t('cards.summary_title')}
                </Text>
                {overview.totalClosedUnpaid > 0 && (
                  <View
                    style={[
                      styles.closedSummaryPill,
                      { backgroundColor: colors.brandSoft },
                    ]}
                  >
                    <Text
                      style={[styles.closedSummaryPillText, { color: colors.brandText }]}
                      numberOfLines={1}
                    >
                      {interpolate(t('cards.summary_closed_badge'), {
                        amount: formatMoney(overview.totalClosedUnpaid, language),
                      })}
                    </Text>
                  </View>
                )}
              </View>

              <View
                style={[
                  styles.summaryKpiRow,
                  isUltraNarrow && styles.summaryKpiRowWrap,
                ]}
              >
                <View
                  style={[
                    styles.summaryKpiBox,
                    isUltraNarrow && styles.summaryKpiBoxStacked,
                  ]}
                >
                  <Text style={[styles.summaryKpiLabel, { color: colors.textMuted }]}>
                    {t('cards.summary_open')}
                  </Text>
                  <Text
                    style={[styles.summaryKpiAmount, { color: colors.textPrimary }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.75}
                  >
                    {formatMoney(overview.totalOpen, language)}
                  </Text>
                </View>

                <View
                  style={[
                    styles.summaryKpiBox,
                    isUltraNarrow && styles.summaryKpiBoxStacked,
                  ]}
                >
                  <Text style={[styles.summaryKpiLabel, { color: colors.textMuted }]}>
                    {t('cards.summary_next')}
                  </Text>
                  <Text
                    style={[styles.summaryKpiAmount, { color: colors.textPrimary }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.75}
                  >
                    {formatMoney(overview.totalNext, language)}
                  </Text>
                </View>
              </View>

              {overview.configuredLimitCardCount > 0 &&
                overview.overallUtilizationPercent != null && (
                  <View style={styles.summaryUtilBlock}>
                    <View style={styles.utilHeaderRow}>
                      <Text style={[styles.utilLabel, { color: colors.textSecondary }]}>
                        {interpolate(t('cards.summary_utilization'), {
                          percent: String(overview.overallUtilizationPercent),
                        })}
                      </Text>
                      <Text
                        style={[styles.utilAmounts, { color: colors.textPrimary }]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.8}
                      >
                        {formatMoney(overview.configuredLimitActiveBalance, language)} /{' '}
                        {formatMoney(overview.totalConfiguredLimit, language)}
                      </Text>
                    </View>
                    <View
                      style={[styles.progressTrack, { backgroundColor: colors.surface }]}
                    >
                      <AnimatedProgressBar
                        percent={overview.overallUtilizationPercent}
                        color={overview.overallUtilizationPercent >= 70 ? overallPalette.bar : colors.brand}
                      />
                    </View>
                  </View>
                )}
            </View>

            {/* Per-Card Statement Breakdown Cards */}
            {overview.cards.map((breakdown) => {
              const {
                card,
                hasCycleConfig,
                closedStatement,
                openStatement,
                nextStatement,
                closingCountdown,
                dueCountdown,
                cycleProgress,
                utilization,
              } = breakdown;

              const isFocused = Boolean(focusedCardId && card.id === focusedCardId);
              const cardSwatchColor = card.color || cardFallbackColor;
              const utilPalette = getUtilizationPalette(utilization.status);

              const cycleMetaLabel =
                card.closingDay && card.dueDay
                  ? interpolate(t('cards.cycle_meta_both'), {
                      closing: String(card.closingDay),
                      due: String(card.dueDay),
                    })
                  : card.closingDay
                    ? interpolate(t('cards.cycle_meta_closing'), {
                        closing: String(card.closingDay),
                      })
                    : card.dueDay
                      ? interpolate(t('cards.cycle_meta_due'), {
                          due: String(card.dueDay),
                        })
                      : null;

              const closedPalette = closedStatement?.dueUrgency
                ? getUrgencyPalette(closedStatement.dueUrgency)
                : getUrgencyPalette('soon');

              return (
                <View
                  key={card.id}
                  style={[
                    styles.cardBlock,
                    {
                      backgroundColor: colors.cardBg,
                      borderColor: isFocused ? colors.brand : 'transparent',
                      borderWidth: isFocused ? 1.5 : 0,
                    },
                  ]}
                >
                  {/* Card Header */}
                  <View style={styles.cardHeader}>
                    <View style={styles.cardHeaderLeft}>
                      <View
                        style={[
                          styles.cardSwatch,
                          { backgroundColor: cardSwatchColor },
                        ]}
                      >
                        <CardIcon size={17} color={getSwatchIconColor(cardSwatchColor)} />
                      </View>
                      <View style={styles.cardTitleCol}>
                        <View style={styles.cardNameRow}>
                          <Text
                            style={[styles.cardName, { color: colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {card.name}
                          </Text>
                          {isFocused && (
                            <View
                              style={[
                                styles.focusedDot,
                                { backgroundColor: colors.brand },
                              ]}
                            />
                          )}
                        </View>
                        {hasCycleConfig && cycleMetaLabel ? (
                          <Text
                            style={[styles.cardMeta, { color: colors.textSecondary }]}
                            numberOfLines={1}
                          >
                            {cycleMetaLabel}
                          </Text>
                        ) : (
                          <Pressable
                            onPress={() => openEdit(card)}
                            hitSlop={{ top: 12, bottom: 12, left: 6, right: 6 }}
                            style={({ pressed }) => [
                              styles.inlineSetupBtn,
                              { opacity: pressed ? 0.7 : 1 },
                            ]}
                          >
                            <Text
                              style={[styles.inlineSetupText, { color: colors.brandText }]}
                              numberOfLines={1}
                            >
                              {cycleMetaLabel
                                ? `${cycleMetaLabel} · ${t('cards.setup_cycle_prompt')}`
                                : t('cards.setup_cycle_prompt')}
                            </Text>
                          </Pressable>
                        )}
                      </View>
                    </View>

                    <View style={styles.rowActions}>
                      <Pressable
                        onPress={() => openEdit(card)}
                        accessibilityRole="button"
                        accessibilityLabel={interpolate(t('cards.a11y_edit_card'), {
                          card: card.name,
                        })}
                        style={({ pressed, hovered }: WebPressableState) => [
                          styles.actionBtn,
                          {
                            backgroundColor:
                              hovered || pressed ? colors.surface : 'transparent',
                          },
                        ]}
                        hitSlop={8}
                      >
                        <Edit2 size={16} color={colors.textSecondary} />
                      </Pressable>
                      <Pressable
                        onPress={() => handleDelete(card)}
                        accessibilityRole="button"
                        accessibilityLabel={interpolate(t('cards.a11y_delete_card'), {
                          card: card.name,
                        })}
                        style={({ pressed, hovered }: WebPressableState) => [
                          styles.actionBtn,
                          {
                            backgroundColor:
                              hovered || pressed ? colors.surface : 'transparent',
                          },
                        ]}
                        hitSlop={8}
                      >
                        <Trash2 size={16} color={dangerColor} />
                      </Pressable>
                    </View>
                  </View>

                  {/* Quiet Cycle Dates (only highlight urgent due countdowns) */}
                  {(closingCountdown || dueCountdown) && (
                    <View style={styles.countdownRow}>
                      {closingCountdown && (
                        <Text
                          style={[styles.countdownPillText, { color: colors.textMuted }]}
                          numberOfLines={1}
                        >
                          {formatClosingCountdown(
                            closingCountdown.daysUntil,
                            closingCountdown.dateKey,
                            language,
                            t,
                          )}
                        </Text>
                      )}
                      {closingCountdown && dueCountdown && (
                        <Text
                          style={[styles.countdownPillText, { color: colors.textMuted }]}
                        >
                          ·
                        </Text>
                      )}
                      {dueCountdown && (
                        <Text
                          style={[
                            styles.countdownPillText,
                            {
                              color:
                                dueCountdown.urgency === 'today' ||
                                dueCountdown.urgency === 'soon'
                                  ? getUrgencyPalette(dueCountdown.urgency).text
                                  : colors.textMuted,
                              fontWeight:
                                dueCountdown.urgency === 'today' ||
                                dueCountdown.urgency === 'soon'
                                  ? '700'
                                  : '500',
                            },
                          ]}
                          numberOfLines={1}
                        >
                          {formatDueCountdown(
                            dueCountdown.daysUntil,
                            dueCountdown.dateKey,
                            language,
                            t,
                          )}
                        </Text>
                      )}
                    </View>
                  )}

                  {/* Utilization / Cycle Progress Block */}
                  {utilization.mode === 'limit' &&
                  utilization.creditLimit != null &&
                  utilization.utilizationPercent != null ? (
                    <View style={styles.utilSection}>
                      <View style={styles.utilHeaderRow}>
                        <View style={styles.utilLabelGroup}>
                          <Text style={[styles.utilLabel, { color: colors.textSecondary }]}>
                            {interpolate(t('cards.utilization_used'), {
                              percent: String(utilization.utilizationPercent),
                            })}
                          </Text>
                          {utilPalette.label && utilization.status !== 'healthy' && (
                            <View
                              style={[
                                styles.statusBadge,
                                { backgroundColor: utilPalette.badgeBg },
                              ]}
                            >
                              <Text
                                style={[
                                  styles.statusBadgeText,
                                  { color: utilPalette.badgeText },
                                ]}
                              >
                                {utilPalette.label}
                              </Text>
                            </View>
                          )}
                        </View>

                        <Text
                          style={[styles.utilAmounts, { color: colors.textPrimary }]}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.8}
                        >
                          {formatMoney(utilization.activeBalance, language)} /{' '}
                          {formatMoney(utilization.creditLimit, language)}
                        </Text>
                      </View>

                      <View
                        style={[styles.progressTrack, { backgroundColor: colors.surface }]}
                      >
                        <AnimatedProgressBar
                          percent={utilization.utilizationPercent}
                          color={utilization.status === 'healthy' ? cardSwatchColor : utilPalette.bar}
                        />
                      </View>

                      <View style={styles.utilFooterRow}>
                        {utilization.availableAmount != null &&
                        utilization.availableAmount < 0 ? (
                          <Text
                            style={[styles.utilFooterText, { color: dangerColor }]}
                            numberOfLines={1}
                          >
                            {interpolate(t('cards.utilization_over'), {
                              amount: formatMoney(
                                Math.abs(utilization.availableAmount),
                                language,
                              ),
                            })}
                          </Text>
                        ) : utilization.status === 'idle' ? (
                          <Text
                            style={[styles.utilFooterText, { color: colors.textMuted }]}
                            numberOfLines={1}
                          >
                            {t('cards.utilization_idle')} ·{' '}
                            {interpolate(t('cards.utilization_available'), {
                              amount: formatMoney(
                                utilization.availableAmount ?? utilization.creditLimit,
                                language,
                              ),
                            })}
                          </Text>
                        ) : (
                          <Text
                            style={[styles.utilFooterText, { color: colors.textSecondary }]}
                            numberOfLines={1}
                          >
                            {interpolate(t('cards.utilization_available'), {
                              amount: formatMoney(
                                utilization.availableAmount ?? 0,
                                language,
                              ),
                            })}
                          </Text>
                        )}
                      </View>
                    </View>
                  ) : (
                    <View style={styles.utilSection}>
                      <View style={styles.utilHeaderRow}>
                        <View style={styles.utilLabelGroup}>
                          {cycleProgress ? (
                            <Text
                              style={[styles.utilLabel, { color: colors.textSecondary }]}
                              numberOfLines={1}
                            >
                              {interpolate(t('cards.cycle_progress'), {
                                elapsed: String(cycleProgress.elapsedDays),
                                total: String(cycleProgress.totalDays),
                              })}
                            </Text>
                          ) : cardsWithActiveSpendCount >= 2 &&
                            utilization.portfolioSharePercent > 0 ? (
                            <Text
                              style={[styles.utilLabel, { color: colors.textSecondary }]}
                              numberOfLines={1}
                            >
                              {interpolate(t('cards.portfolio_share'), {
                                percent: String(utilization.portfolioSharePercent),
                              })}
                            </Text>
                          ) : (
                            <Text
                              style={[styles.utilLabel, { color: colors.textMuted }]}
                              numberOfLines={1}
                            >
                              {t('cards.utilization_idle')}
                            </Text>
                          )}
                        </View>

                        <Pressable
                          onPress={() => openEdit(card)}
                          hitSlop={{ top: 10, bottom: 10, left: 6, right: 6 }}
                          style={({ pressed, hovered }: WebPressableState) => [
                            styles.setLimitChip,
                            {
                              backgroundColor:
                                hovered || pressed ? colors.brandSoft : colors.surface,
                            },
                          ]}
                        >
                          <Text
                            style={[styles.setLimitText, { color: colors.brandText }]}
                          >
                            {t('cards.set_limit')}
                          </Text>
                        </Pressable>
                      </View>

                      {cycleProgress && (
                        <View
                          style={[
                            styles.progressTrackThin,
                            { backgroundColor: colors.surface },
                          ]}
                        >
                          <AnimatedProgressBar
                            percent={cycleProgress.percent}
                            color={cardSwatchColor}
                          />
                        </View>
                      )}

                      {cycleProgress &&
                        cardsWithActiveSpendCount >= 2 &&
                        utilization.portfolioSharePercent > 0 && (
                          <Text
                            style={[styles.utilFooterText, { color: colors.textMuted }]}
                            numberOfLines={1}
                          >
                            {interpolate(t('cards.portfolio_share'), {
                              percent: String(utilization.portfolioSharePercent),
                            })}
                          </Text>
                        )}
                    </View>
                  )}

                  {/* Optional Closed Statement Awaiting Payment Banner */}
                  {closedStatement && (
                    <Pressable
                      onPress={() =>
                        setSelectedStatement({ cardId: card.id, kind: 'closed' })
                      }
                      accessibilityRole="button"
                      accessibilityLabel={interpolate(t('cards.a11y_open_statement'), {
                        statement: t('cards.statement_closed'),
                        card: card.name,
                        amount: formatMoney(closedStatement.total, language),
                      })}
                      style={({ pressed, hovered }: WebPressableState) => [
                        styles.closedBanner,
                        {
                          backgroundColor: closedPalette.bg,
                          opacity: pressed ? 0.8 : hovered ? 0.94 : 1,
                        },
                      ]}
                    >
                      <View style={styles.closedBannerLeft}>
                        <Text
                          style={[styles.closedBannerTitle, { color: closedPalette.text }]}
                          numberOfLines={1}
                        >
                          {t('cards.statement_closed')}
                          {closedStatement.dueDateKey
                            ? ` · ${interpolate(t('cards.due_short'), {
                                date: formatShortDate(closedStatement.dueDateKey, language),
                              })}`
                            : ''}
                        </Text>
                        <Text
                          style={[styles.closedBannerMeta, { color: colors.textSecondary }]}
                          numberOfLines={1}
                        >
                          {formatChargeCount(closedStatement.transactionCount, t)}
                        </Text>
                      </View>
                      <View style={styles.closedBannerRight}>
                        <Text
                          style={[styles.closedBannerAmount, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {formatMoney(closedStatement.total, language)}
                        </Text>
                        <ChevronRight size={15} color={closedPalette.text} />
                      </View>
                    </Pressable>
                  )}

                  {/* 1-Tap Open & Next Statement Tiles */}
                  <View
                    style={[
                      styles.statementTilesRow,
                      { borderTopColor: colors.cellBorder },
                      isUltraNarrow && styles.statementTilesRowWrap,
                    ]}
                  >
                    {[
                      {
                        kind: 'open' as const,
                        label: t('cards.statement_open'),
                        summary: openStatement,
                      },
                      {
                        kind: 'next' as const,
                        label: t('cards.statement_next'),
                        summary: nextStatement,
                      },
                    ].map(({ kind, label, summary }) => (
                      <Pressable
                        key={kind}
                        onPress={() => setSelectedStatement({ cardId: card.id, kind })}
                        accessibilityRole="button"
                        accessibilityLabel={interpolate(t('cards.a11y_open_statement'), {
                          statement: label,
                          card: card.name,
                          amount: formatMoney(summary.total, language),
                        })}
                        style={({ pressed, hovered }: WebPressableState) => [
                          styles.statementTile,
                          {
                            backgroundColor:
                              hovered || pressed ? colors.surface : 'transparent',
                            opacity: pressed ? 0.78 : 1,
                          },
                        ]}
                      >
                        <View style={styles.tileTopRow}>
                          <Text
                            style={[styles.tileLabel, { color: colors.textSecondary }]}
                            numberOfLines={1}
                          >
                            {label}
                          </Text>
                          <ChevronRight size={14} color={colors.textMuted} />
                        </View>

                        <Text
                          style={[
                            styles.tileAmount,
                            {
                              color:
                                summary.total > 0
                                  ? colors.textPrimary
                                  : colors.textMuted,
                            },
                          ]}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.8}
                        >
                          {formatMoney(summary.total, language)}
                        </Text>

                        <Text
                          style={[styles.tileMeta, { color: colors.textSecondary }]}
                          numberOfLines={1}
                        >
                          {formatChargeCount(summary.transactionCount, t)}
                          {summary.dueDateKey
                            ? ` · ${interpolate(t('cards.due_short'), {
                                date: formatShortDate(summary.dueDateKey, language),
                              })}`
                            : ''}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              );
            })}
          </View>
        )}

        <InstallmentPayoffSection
          transactions={saldosTransactions}
          creditCards={cards}
          todayKey={todayKey}
        />
      </ScrollView>

      {/* Create / Edit Card Modal */}
      <ResponsiveModal
        visible={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        maxWidth={416}
      >
        <ScrollView
          contentContainerStyle={styles.modalBody}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.modalHeader}>
            <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
              {editingCard ? t('cards.edit_card') : t('cards.new_card')}
            </Text>
            <Pressable onPress={() => setIsModalOpen(false)} hitSlop={12}>
              <X size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('cards.name_label')}
          </Text>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={t('cards.name_placeholder')}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              {
                color: colors.textPrimary,
                borderColor: colors.border,
                backgroundColor: colors.surface,
              },
            ]}
          />

          <View style={styles.daysRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {t('cards.closing_day_label')}
              </Text>
              <TextInput
                value={closingDay}
                onChangeText={setClosingDay}
                keyboardType="numeric"
                maxLength={2}
                placeholder="1–31"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    color: colors.textPrimary,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                  },
                ]}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {t('cards.due_day_label')}
              </Text>
              <TextInput
                value={dueDay}
                onChangeText={setDueDay}
                keyboardType="numeric"
                maxLength={2}
                placeholder="1–31"
                placeholderTextColor={colors.textMuted}
                style={[
                  styles.input,
                  {
                    color: colors.textPrimary,
                    borderColor: colors.border,
                    backgroundColor: colors.surface,
                  },
                ]}
              />
            </View>
          </View>

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('cards.limit_label')}
          </Text>
          <TextInput
            value={limitInput}
            onChangeText={setLimitInput}
            keyboardType="decimal-pad"
            placeholder={t('cards.limit_placeholder')}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              {
                color: colors.textPrimary,
                borderColor: colors.border,
                backgroundColor: colors.surface,
              },
            ]}
          />

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('cards.color_label')}
          </Text>
          <View style={styles.colorRow}>
            {CARD_COLORS.map((c) => (
              <Pressable
                key={c}
                onPress={() => setColor(c)}
                hitSlop={8}
                style={[
                  styles.colorDot,
                  {
                    backgroundColor: c,
                    borderWidth: color === c ? 2.5 : 0,
                    borderColor: colors.textPrimary,
                  },
                ]}
              />
            ))}
          </View>

          <Pressable
            onPress={handleSave}
            style={[styles.submitBtn, { backgroundColor: colors.brand }]}
          >
            <Text style={[styles.submitBtnText, { color: colors.brandOn }]}>
              {editingCard ? t('cards.save') : t('cards.create')}
            </Text>
          </Pressable>
        </ScrollView>
      </ResponsiveModal>

      {/* 1-Tap Statement Transactions Drawer */}
      <StatementTransactionsDrawer
        visible={
          selectedStatement !== null &&
          activeDrawerBreakdown !== null &&
          !(Platform.OS === 'ios' && (isIosModalHandoff || editingTxId !== null))
        }
        breakdown={activeDrawerBreakdown}
        kind={selectedStatement?.kind ?? 'open'}
        onChangeKind={(nextKind) =>
          setSelectedStatement((prev) => (prev ? { ...prev, kind: nextKind } : null))
        }
        onClose={() => setSelectedStatement(null)}
        onEditTransaction={handleEditStatementTransaction}
        tags={tags}
      />

      {/* Tap-to-Edit Movement Modal */}
      <MovementModal
        visible={editingTxId !== null}
        editId={editingTxId ?? undefined}
        onClose={handleCloseMovementModal}
        onOpenEdit={(nextId) => setEditingTxId(nextId)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  iconBtn: {
    padding: 4,
    flexShrink: 0,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    flexShrink: 1,
  },
  content: { padding: 20, paddingBottom: 80 },
  contentMobile: { paddingHorizontal: 16, paddingTop: 16 },
  emptyCard: {
    borderRadius: 16,
    padding: 32,
    alignItems: 'center',
    gap: 10,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', marginTop: 4 },
  emptySub: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  primaryBtn: {
    marginTop: 10,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  primaryBtnText: { fontWeight: '700', fontSize: 14 },
  cardsStack: {
    gap: 14,
  },
  summaryCard: {
    paddingHorizontal: 4,
    paddingVertical: 6,
    gap: 12,
  },
  summaryHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  summaryTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  closedSummaryPill: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 6,
  },
  closedSummaryPillText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  summaryKpiRow: {
    flexDirection: 'row',
    gap: 10,
  },
  summaryKpiRowWrap: {
    flexDirection: 'column',
    gap: 4,
  },
  summaryKpiBox: {
    flex: 1,
    minWidth: 132,
    paddingVertical: 10,
    gap: 3,
  },
  summaryKpiBoxStacked: {
    flex: 0,
    minWidth: 0,
    width: '100%',
  },
  summaryKpiLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  summaryKpiAmount: {
    fontSize: 24,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  summaryUtilBlock: {
    gap: 6,
  },
  cardBlock: {
    borderRadius: 16,
    padding: 15,
    gap: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  cardHeaderLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  cardSwatch: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  cardTitleCol: {
    flex: 1,
    minWidth: 0,
  },
  cardNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cardName: {
    fontSize: 16,
    fontWeight: '700',
    flexShrink: 1,
  },
  focusedDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  cardMeta: {
    fontSize: 12,
    marginTop: 2,
  },
  inlineSetupBtn: {
    marginTop: 2,
    alignSelf: 'flex-start',
  },
  inlineSetupText: {
    fontSize: 12,
    fontWeight: '600',
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  actionBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countdownRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  countdownPillText: {
    fontSize: 11,
    fontWeight: '500',
  },
  utilSection: {
    gap: 6,
  },
  utilHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  utilLabelGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  utilLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  utilAmounts: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  progressTrack: {
    height: 7,
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressTrackThin: {
    height: 5,
    borderRadius: 3,
    overflow: 'hidden',
  },
  utilFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  utilFooterText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  setLimitChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  setLimitText: {
    fontSize: 11,
    fontWeight: '700',
  },
  closedBanner: {
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  closedBannerLeft: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  closedBannerTitle: {
    fontSize: 12,
    fontWeight: '700',
  },
  closedBannerMeta: {
    fontSize: 11,
    fontWeight: '600',
  },
  closedBannerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  closedBannerAmount: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  statementTilesRow: {
    flexDirection: 'row',
    gap: 14,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  statementTilesRowWrap: {
    flexWrap: 'wrap',
  },
  statementTile: {
    flex: 1,
    minWidth: 132,
    borderRadius: 10,
    paddingHorizontal: 4,
    paddingVertical: 6,
    gap: 4,
  },
  tileTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  tileLabel: {
    fontSize: 12,
    fontWeight: '600',
    flexShrink: 1,
  },
  tileAmount: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  tileMeta: {
    fontSize: 11,
    fontWeight: '500',
  },
  modalBody: { padding: 22, gap: 12 },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 4,
  },
  modalTitle: { fontSize: 18, fontWeight: '700' },
  label: { fontSize: 13, fontWeight: '600' },
  input: {
    height: 44,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 15,
  },
  daysRow: { flexDirection: 'row', gap: 12 },
  colorRow: { flexDirection: 'row', gap: 10, paddingVertical: 4 },
  colorDot: { width: 28, height: 28, borderRadius: 14 },
  submitBtn: {
    marginTop: 8,
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  submitBtnText: { fontSize: 15, fontWeight: '700' },
});
