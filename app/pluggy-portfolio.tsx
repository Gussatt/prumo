import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  AlertCircle,
  ArrowLeft,
  Building2,
  Check,
  ChevronDown,
  ChevronUp,
  Landmark,
  Lock,
  Plus,
  RefreshCw,
  Target,
  TrendingUp,
} from 'lucide-react-native';
import { db, setConfigValue, useConfigValue } from '../src/db/db';
import { useAppTheme } from '../src/styles/theme';
import { useAuth } from '../src/context/AuthContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { ResponsiveModal } from '../src/components/ui/ResponsiveModal';
import { showToast } from '../src/components/ui/ToastHost';
import {
  PluggyServiceError,
  fetchPluggyPortfolio,
  loadStoredPluggyItems,
} from '../src/services/pluggyPassport';
import { compositeHex, ensureBadgeTextTone, hexToRgba } from '../src/utils/color';
import { interpolate } from '../src/utils/interpolate';
import { isPluggyPassportOwner } from '../src/utils/pluggyAccess';
import type { StoredPluggyItem } from '../src/utils/pluggyPassport';
import {
  DEFAULT_INVESTMENTS_GOAL_NAME,
  PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY,
  applyInvestedTotalToSavingsGoal,
  buildPluggyPortfolioSnapshot,
  computeLoanProgressRatio,
  countLinkedSavingsTransactions,
  formatInvestmentYieldLabel,
  formatIsoYmdDisplay,
  groupInvestmentsByInstitution,
  groupInvestmentsByType,
  parsePluggyPortfolioSnapshot,
  serializePluggyPortfolioSnapshot,
  type PluggyPortfolioSnapshotV1,
} from '../src/utils/pluggyPortfolio';
import {
  SAVINGS_GOALS_CONFIG_KEY,
  parseSavingsGoals,
  serializeSavingsGoals,
} from '../src/utils/savingsGoals';

type GroupMode = 'institution' | 'type';

const CREATE_NEW_GOAL_KEY = '__create_new__';

function formatSyncTimestamp(iso: string | null, language: 'pt' | 'en'): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat(language === 'pt' ? 'pt-BR' : 'en-US', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(dt);
  } catch {
    return iso.slice(0, 16);
  }
}

export default function PluggyPortfolioScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useAppTheme();
  const { user, loading: authLoading, syncNow } = useAuth();
  const { language, t } = useLanguage();
  const { formatMoney, hideBalances } = usePrivacy();
  const { transactions } = useFinanceData();

  const isOwner = useMemo(() => isPluggyPassportOwner(user), [user]);

  const rawGoalsConfig = useConfigValue(SAVINGS_GOALS_CONFIG_KEY, '[]');
  const savingsGoals = useMemo(() => parseSavingsGoals(rawGoalsConfig), [rawGoalsConfig]);

  const [storedItems, setStoredItems] = useState<StoredPluggyItem[]>([]);
  const [snapshot, setSnapshot] = useState<PluggyPortfolioSnapshotV1 | null>(null);
  const [hydrating, setHydrating] = useState(true);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [groupMode, setGroupMode] = useState<GroupMode>('institution');
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});

  const [isGoalModalOpen, setIsGoalModalOpen] = useState(false);
  const [selectedGoalKey, setSelectedGoalKey] = useState<string>(CREATE_NEW_GOAL_KEY);
  const [isSavingGoal, setIsSavingGoal] = useState(false);

  const isMountedRef = useRef(true);
  const syncInFlightRef = useRef(false);
  const saveGoalInFlightRef = useRef(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const rawPositiveColor = isDark ? colors.greenDark : colors.green;
  const rawDangerColor = isDark ? colors.redDark : colors.red;
  const positiveColor = useMemo(
    () => ensureBadgeTextTone(rawPositiveColor, colors.surface, isDark),
    [colors.surface, isDark, rawPositiveColor],
  );
  const positiveBadgeInk = useMemo(() => {
    const pillBg = compositeHex(rawPositiveColor, colors.cardBg, 0.12);
    return ensureBadgeTextTone(rawPositiveColor, pillBg, isDark);
  }, [colors.cardBg, isDark, rawPositiveColor]);
  const dangerColor = useMemo(
    () => ensureBadgeTextTone(rawDangerColor, colors.cardBg, isDark),
    [colors.cardBg, isDark, rawDangerColor],
  );
  const dangerOnSurface = useMemo(
    () => ensureBadgeTextTone(rawDangerColor, colors.surface, isDark),
    [colors.surface, isDark, rawDangerColor],
  );
  const dangerOnBrandSoft = useMemo(() => {
    const brandSoftBg = compositeHex(colors.brand, colors.cardBg, isDark ? 0.17 : 0.14);
    return ensureBadgeTextTone(rawDangerColor, brandSoftBg, isDark);
  }, [colors.brand, colors.cardBg, isDark, rawDangerColor]);
  const dangerBannerInk = useMemo(() => {
    const pillBg = compositeHex(rawDangerColor, colors.cardBg, 0.1);
    return ensureBadgeTextTone(rawDangerColor, pillBg, isDark);
  }, [colors.cardBg, isDark, rawDangerColor]);

  const formatServiceError = useCallback(
    (err: unknown): string => {
      if (err instanceof PluggyServiceError) {
        if (err.code === 'missing_session') return t('pluggy_port.err_missing_session');
        if (err.code === 'forbidden') return t('pluggy_port.err_forbidden');
        if (err.code === 'not_configured') return t('pluggy_port.err_not_configured');
        return err.message || t('pluggy_port.err_generic');
      }
      return t('pluggy_port.err_generic');
    },
    [t],
  );

  // Hydrate offline snapshot and stored Pluggy item IDs strictly for the owner.
  useEffect(() => {
    if (authLoading || !isOwner) return;
    let cancelled = false;
    (async () => {
      try {
        const [items, snapRows] = await Promise.all([
          loadStoredPluggyItems(),
          db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY],
          ),
        ]);
        if (!cancelled && isMountedRef.current) {
          setStoredItems(items);
          setSnapshot(parsePluggyPortfolioSnapshot(snapRows[0]?.value));
        }
      } catch {
        // Keep empty offline state cleanly on read error.
      } finally {
        if (!cancelled && isMountedRef.current) {
          setHydrating(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authLoading, isOwner]);

  const handleSyncPortfolio = useCallback(async () => {
    if (!isOwner || syncInFlightRef.current) return;
    const itemIds = storedItems.map((entry) => entry.itemId);
    if (itemIds.length === 0) return;

    syncInFlightRef.current = true;
    setIsSyncing(true);
    setSyncError(null);
    try {
      const res = await fetchPluggyPortfolio(itemIds);
      const institutionNamesByItemId: Record<string, string> = {};
      for (const entry of storedItems) {
        if (entry.nickname) {
          institutionNamesByItemId[entry.itemId.toLowerCase()] = entry.nickname;
        }
      }
      const nextSnapshot = buildPluggyPortfolioSnapshot({
        investments: res.investments ?? [],
        loans: res.loans ?? [],
        syncedItemCount: itemIds.length,
        failedItemIds: res.failedItemIds ?? [],
        syncedAt: res.syncedAt,
        institutionNamesByItemId,
      });
      if (isMountedRef.current) {
        setSnapshot(nextSnapshot);
      }
      await setConfigValue(
        PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY,
        serializePluggyPortfolioSnapshot(nextSnapshot),
        user?.id ?? null,
      );
      if (user) void syncNow();
    } catch (err) {
      if (isMountedRef.current) {
        setSyncError(formatServiceError(err));
      }
    } finally {
      syncInFlightRef.current = false;
      if (isMountedRef.current) {
        setIsSyncing(false);
      }
    }
  }, [formatServiceError, isOwner, storedItems, syncNow, user]);

  const investmentGroups = useMemo(() => {
    if (!snapshot) return [];
    return groupMode === 'institution'
      ? groupInvestmentsByInstitution(snapshot.investments)
      : groupInvestmentsByType(snapshot.investments);
  }, [groupMode, snapshot]);

  const toggleGroupCollapsed = useCallback((groupKey: string) => {
    setCollapsedGroups((prev) => ({
      ...prev,
      [groupKey]: !prev[groupKey],
    }));
  }, []);

  const openGoalSyncModal = useCallback(() => {
    if (!snapshot) return;
    const matchingExisting = savingsGoals.find(
      (g) => g.name.trim().toLowerCase() === DEFAULT_INVESTMENTS_GOAL_NAME.toLowerCase(),
    );
    setSelectedGoalKey(matchingExisting ? matchingExisting.id : CREATE_NEW_GOAL_KEY);
    setIsGoalModalOpen(true);
  }, [savingsGoals, snapshot]);

  const handleConfirmGoalSync = useCallback(async () => {
    if (!snapshot || saveGoalInFlightRef.current) return;
    saveGoalInFlightRef.current = true;
    setIsSavingGoal(true);
    try {
      const targetId = selectedGoalKey === CREATE_NEW_GOAL_KEY ? null : selectedGoalKey;
      const result = applyInvestedTotalToSavingsGoal(
        savingsGoals,
        targetId,
        snapshot.totalInvestedBalance,
        {
          defaultName: DEFAULT_INVESTMENTS_GOAL_NAME,
        },
      );
      await setConfigValue(
        SAVINGS_GOALS_CONFIG_KEY,
        serializeSavingsGoals(result.goals),
        user?.id ?? null,
      );
      if (user) void syncNow();
      if (isMountedRef.current) {
        setIsGoalModalOpen(false);
        showToast({
          message: interpolate(
            result.created ? t('pluggy_port.goal_created_toast') : t('pluggy_port.goal_synced_toast'),
            { name: result.updatedGoal.name },
          ),
        });
      }
    } catch {
      if (isMountedRef.current) {
        showToast({ message: t('pluggy_port.err_generic') });
      }
    } finally {
      saveGoalInFlightRef.current = false;
      if (isMountedRef.current) {
        setIsSavingGoal(false);
      }
    }
  }, [savingsGoals, selectedGoalKey, snapshot, syncNow, t, user]);

  // Strict owner gate before rendering any private UI or triggering network calls.
  if (authLoading) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.bg }]}>
        <ActivityIndicator color={colors.brand} />
      </View>
    );
  }

  if (!isOwner) {
    return (
      <View style={[styles.centered, { backgroundColor: colors.bg, padding: 24 }]}>
        <View
          style={[
            styles.restrictedCard,
            { backgroundColor: colors.cardBg, borderColor: colors.border },
          ]}
        >
          <Lock size={28} color={colors.textSecondary} />
          <Text style={[styles.restrictedTitle, { color: colors.textPrimary }]}>
            {t('pluggy_port.restricted_title')}
          </Text>
          <Text style={[styles.restrictedBody, { color: colors.textSecondary }]}>
            {t('pluggy_port.restricted_body')}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.replace('/')}
            style={[styles.primaryBtn, { backgroundColor: colors.brand }]}
          >
            <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
              {t('pluggy_port.back_home')}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const headerTopPad = Platform.OS === 'web' ? 16 : Math.max(insets.top, 12);
  const investedReais = snapshot?.totalInvestedBalance ?? 0;
  const loansReais = snapshot?.totalLoanOutstanding ?? 0;
  const netWorthReais = snapshot?.netWorthDelta ?? 0;
  const dupesSkipped =
    (snapshot?.duplicateInvestmentsSkipped ?? 0) + (snapshot?.duplicateLoansSkipped ?? 0);
  const failedCount = snapshot?.failedItemIds.length ?? 0;
  const formattedInvested = formatMoney(investedReais, language);
  const formattedLoans = formatMoney(loansReais, language);
  const formattedNetWorth = formatMoney(netWorthReais, language);

  const selectedGoalObj =
    selectedGoalKey === CREATE_NEW_GOAL_KEY
      ? null
      : savingsGoals.find((g) => g.id === selectedGoalKey) ?? null;
  const linkedTxCountForSelected = selectedGoalObj
    ? countLinkedSavingsTransactions(selectedGoalObj, transactions)
    : 0;

  return (
    <View style={[styles.container, { backgroundColor: colors.surface }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: headerTopPad,
            backgroundColor: colors.bg,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/menu'))}
          style={styles.iconBtn}
        >
          <ArrowLeft size={22} color={colors.textPrimary} />
        </Pressable>
        <View style={styles.headerTitleWrap}>
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]} numberOfLines={1}>
            {t('pluggy_port.title')}
          </Text>
          <Text style={[styles.headerSub, { color: colors.brandText }]} numberOfLines={1}>
            {t('pluggy_port.private_badge')}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('pluggy_port.sync_now')}
          disabled={isSyncing || storedItems.length === 0}
          onPress={() => void handleSyncPortfolio()}
          style={[styles.iconBtn, { opacity: storedItems.length === 0 ? 0.4 : 1 }]}
        >
          {isSyncing ? (
            <ActivityIndicator size="small" color={colors.brandText} />
          ) : (
            <RefreshCw size={20} color={colors.textPrimary} />
          )}
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: Math.max(insets.bottom, 24) + 72 },
        ]}
      >
        {hydrating ? (
          <View style={styles.hydratingWrap}>
            <ActivityIndicator color={colors.brand} />
          </View>
        ) : null}

        {!hydrating && storedItems.length === 0 ? (
          <View
            style={[
              styles.card,
              { backgroundColor: colors.cardBg, borderColor: colors.border, alignItems: 'center' },
            ]}
          >
            <Landmark size={28} color={colors.textSecondary} />
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('pluggy_port.no_items_title')}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('pluggy_port.no_items_body')}
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push('/pluggy')}
              style={[styles.primaryBtn, { backgroundColor: colors.brand, marginTop: 8 }]}
            >
              <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                {t('pluggy_port.open_pluggy')}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {syncError ? (
          <View
            style={[
              styles.banner,
              {
                backgroundColor: hexToRgba(rawDangerColor, 0.1),
                borderColor: hexToRgba(rawDangerColor, 0.28),
              },
            ]}
          >
            <AlertCircle size={18} color={dangerBannerInk} />
            <Text style={[styles.bannerText, { color: dangerBannerInk }]}>{syncError}</Text>
          </View>
        ) : null}

        {/* Summary Header */}
        <View
          accessible
          accessibilityLabel={interpolate(t('pluggy_port.a11y_summary_card'), {
            invested: formattedInvested,
            loans: formattedLoans,
            net: formattedNetWorth,
          })}
          style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}
        >
          <View style={styles.summaryMetaRow}>
            <Text style={[styles.summaryMetaText, { color: colors.textSecondary }]}>
              {snapshot
                ? interpolate(t('pluggy_port.last_synced'), {
                    time: formatSyncTimestamp(snapshot.syncedAt, language),
                  })
                : t('pluggy_port.never_synced')}
            </Text>
            {snapshot && storedItems.length > 0 ? (
              <Text style={[styles.summaryMetaHint, { color: colors.textMuted }]}>
                {t('pluggy_port.offline_cached_note')}
              </Text>
            ) : null}
          </View>

          <View style={styles.metricsGrid}>
            <View style={[styles.metricTile, { backgroundColor: colors.surface }]}>
              <Text style={[styles.metricLabel, { color: colors.textSecondary }]} numberOfLines={1}>
                {t('pluggy_port.summary_invested')}
              </Text>
              <Text
                style={[
                  styles.metricValue,
                  { color: hideBalances ? colors.textPrimary : positiveColor },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {formattedInvested}
              </Text>
            </View>
            <View style={[styles.metricTile, { backgroundColor: colors.surface }]}>
              <Text style={[styles.metricLabel, { color: colors.textSecondary }]} numberOfLines={1}>
                {t('pluggy_port.summary_loans')}
              </Text>
              <Text
                style={[
                  styles.metricValue,
                  {
                    color: hideBalances
                      ? colors.textPrimary
                      : loansReais > 0
                        ? dangerOnSurface
                        : colors.textPrimary,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {formattedLoans}
              </Text>
            </View>
            <View
              style={[
                styles.metricTileFull,
                { backgroundColor: colors.brandSoft, borderColor: hexToRgba(colors.brand, 0.25) },
              ]}
            >
              <Text style={[styles.metricLabel, { color: colors.brandText }]} numberOfLines={1}>
                {t('pluggy_port.summary_net')}
              </Text>
              <Text
                style={[
                  styles.netWorthValue,
                  {
                    color: hideBalances
                      ? colors.textPrimary
                      : netWorthReais < 0
                        ? dangerOnBrandSoft
                        : colors.textPrimary,
                  },
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {formattedNetWorth}
              </Text>
            </View>
          </View>

          {dupesSkipped > 0 ? (
            <Text style={[styles.subtleNote, { color: colors.textSecondary }]}>
              {dupesSkipped === 1
                ? t('pluggy_port.dupes_skipped_one')
                : interpolate(t('pluggy_port.dupes_skipped_many'), { count: dupesSkipped })}
            </Text>
          ) : null}

          {failedCount > 0 ? (
            <Text style={[styles.subtleNote, { color: colors.brandText }]}>
              {interpolate(t('pluggy_port.failed_items_note'), { count: failedCount })}
            </Text>
          ) : null}

          <View style={styles.summaryActions}>
            {storedItems.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                disabled={isSyncing}
                onPress={() => void handleSyncPortfolio()}
                style={[
                  styles.actionBtn,
                  { backgroundColor: colors.brand, opacity: isSyncing ? 0.65 : 1 },
                ]}
              >
                {isSyncing ? (
                  <ActivityIndicator size="small" color={colors.brandOn} />
                ) : (
                  <RefreshCw size={16} color={colors.brandOn} />
                )}
                <Text style={[styles.actionBtnText, { color: colors.brandOn }]}>
                  {isSyncing ? t('pluggy_port.syncing') : t('pluggy_port.sync_now')}
                </Text>
              </Pressable>
            ) : null}

            {snapshot ? (
              <Pressable
                accessibilityRole="button"
                onPress={openGoalSyncModal}
                style={[
                  styles.actionBtn,
                  {
                    backgroundColor: colors.surface,
                    borderWidth: StyleSheet.hairlineWidth,
                    borderColor: colors.border,
                  },
                ]}
              >
                <Target size={16} color={colors.brandText} />
                <Text style={[styles.actionBtnText, { color: colors.textPrimary }]}>
                  {t('pluggy_port.sync_goal_btn')}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>

        {/* Investments Section */}
        {snapshot ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
            <View style={styles.sectionHeaderRow}>
              <View style={styles.sectionTitleWrap}>
                <TrendingUp size={18} color={colors.brandText} />
                <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                  {t('pluggy_port.section_investments')}
                </Text>
              </View>
              <Text style={[styles.countBadge, { color: colors.textSecondary }]}>
                {snapshot.investments.length === 1
                  ? t('pluggy_port.asset_count_one')
                  : interpolate(t('pluggy_port.asset_count_many'), {
                      count: snapshot.investments.length,
                    })}
              </Text>
            </View>

            <View
              accessibilityRole="tablist"
              style={[styles.segmentedTrack, { backgroundColor: colors.surface, borderColor: colors.border }]}
            >
              {(['institution', 'type'] as GroupMode[]).map((mode) => {
                const selected = groupMode === mode;
                const label =
                  mode === 'institution'
                    ? t('pluggy_port.group_institution')
                    : t('pluggy_port.group_type');
                return (
                  <Pressable
                    key={mode}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    accessibilityLabel={interpolate(t('pluggy_port.a11y_group_toggle'), {
                      mode: label.toLowerCase(),
                    })}
                    onPress={() => setGroupMode(mode)}
                    style={[
                      styles.segmentedOption,
                      selected
                        ? { backgroundColor: colors.cardBg, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth }
                        : null,
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      style={[
                        styles.segmentedLabel,
                        { color: selected ? colors.textPrimary : colors.textSecondary },
                      ]}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {investmentGroups.length === 0 ? (
              <Text style={[styles.emptyInline, { color: colors.textSecondary }]}>
                {t('pluggy_port.empty_investments')}
              </Text>
            ) : (
              investmentGroups.map((group) => {
                const collapsed = Boolean(collapsedGroups[`${groupMode}:${group.key}`]);
                const groupTotalText = formatMoney(group.subtotal, language);
                return (
                  <View
                    key={`${groupMode}:${group.key}`}
                    style={[styles.groupBlock, { borderColor: colors.border }]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{ expanded: !collapsed }}
                      accessibilityLabel={interpolate(t('pluggy_port.a11y_group_header'), {
                        label: group.label,
                        count: group.items.length,
                        amount: groupTotalText,
                      })}
                      onPress={() => toggleGroupCollapsed(`${groupMode}:${group.key}`)}
                      style={[styles.groupHeader, { backgroundColor: colors.surface }]}
                    >
                      <View style={styles.groupHeaderLeft}>
                        <Building2 size={15} color={colors.textSecondary} />
                        <Text
                          numberOfLines={1}
                          style={[styles.groupTitle, { color: colors.textPrimary }]}
                        >
                          {group.label}
                        </Text>
                        <Text style={[styles.groupCount, { color: colors.textMuted }]}>
                          ({group.items.length})
                        </Text>
                      </View>
                      <View style={styles.groupHeaderRight}>
                        <Text style={[styles.groupSubtotal, { color: colors.textPrimary }]}>
                          {groupTotalText}
                        </Text>
                        {collapsed ? (
                          <ChevronDown size={16} color={colors.textSecondary} />
                        ) : (
                          <ChevronUp size={16} color={colors.textSecondary} />
                        )}
                      </View>
                    </Pressable>

                    {!collapsed
                      ? group.items.map((inv, idx) => {
                          const balanceText = formatMoney(inv.balance, language);
                          const yieldLabel = formatInvestmentYieldLabel(inv, language);
                          const dueText = inv.dueDate
                            ? interpolate(t('pluggy_port.maturity_label'), {
                                date: formatIsoYmdDisplay(inv.dueDate),
                              })
                            : t('pluggy_port.no_maturity');
                          const withdrawalText =
                            inv.amountWithdrawal != null && inv.amountWithdrawal > 0
                              ? interpolate(t('pluggy_port.net_withdrawal'), {
                                  amount: formatMoney(inv.amountWithdrawal, language),
                                })
                              : null;

                          return (
                            <View
                              key={inv.id}
                              accessible
                              accessibilityLabel={interpolate(
                                t('pluggy_port.a11y_investment_row'),
                                {
                                  name: inv.name,
                                  institution: inv.institutionName,
                                  amount: balanceText,
                                },
                              )}
                              style={[
                                styles.itemRow,
                                {
                                  borderTopColor: colors.border,
                                  borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                                },
                              ]}
                            >
                              <View style={styles.itemLeft}>
                                <Text
                                  style={[styles.itemName, { color: colors.textPrimary }]}
                                  numberOfLines={2}
                                >
                                  {inv.name}
                                </Text>
                                <View style={styles.chipRow}>
                                  <View style={[styles.tagChip, { backgroundColor: colors.surface }]}>
                                    <Text style={[styles.tagChipText, { color: colors.textSecondary }]}>
                                      {inv.subtype || inv.type}
                                    </Text>
                                  </View>
                                  {yieldLabel ? (
                                    <View
                                      style={[
                                        styles.tagChip,
                                        { backgroundColor: hexToRgba(rawPositiveColor, 0.12) },
                                      ]}
                                    >
                                      <Text style={[styles.tagChipText, { color: positiveBadgeInk }]}>
                                        {yieldLabel}
                                      </Text>
                                    </View>
                                  ) : null}
                                </View>
                                <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                                  {dueText}
                                  {groupMode === 'type' ? ` · ${inv.institutionName}` : ''}
                                </Text>
                              </View>
                              <View style={styles.itemRight}>
                                <Text style={[styles.itemAmount, { color: colors.textPrimary }]}>
                                  {balanceText}
                                </Text>
                                {withdrawalText ? (
                                  <Text style={[styles.itemSubAmount, { color: colors.textMuted }]}>
                                    {withdrawalText}
                                  </Text>
                                ) : null}
                              </View>
                            </View>
                          );
                        })
                      : null}
                  </View>
                );
              })
            )}
          </View>
        ) : null}

        {/* Loans Monitor */}
        {snapshot ? (
          <View style={[styles.card, { backgroundColor: colors.cardBg, borderColor: colors.border }]}>
            <View style={styles.sectionHeaderRow}>
              <View style={styles.sectionTitleWrap}>
                <Landmark
                  size={18}
                  color={
                    hideBalances
                      ? colors.textSecondary
                      : loansReais > 0
                        ? dangerColor
                        : colors.textSecondary
                  }
                />
                <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>
                  {t('pluggy_port.section_loans')}
                </Text>
              </View>
              <Text style={[styles.countBadge, { color: colors.textSecondary }]}>
                {snapshot.loans.length}
              </Text>
            </View>

            {snapshot.loans.length === 0 ? (
              <Text style={[styles.emptyInline, { color: colors.textSecondary }]}>
                {t('pluggy_port.empty_loans')}
              </Text>
            ) : (
              snapshot.loans.map((loan, idx) => {
                const outstandingText = formatMoney(loan.outstandingBalance, language);
                const ratio = computeLoanProgressRatio(loan);
                const nextDueText = loan.nextDueDate
                  ? interpolate(t('pluggy_port.next_due'), {
                      date: formatIsoYmdDisplay(loan.nextDueDate),
                    })
                  : null;
                const nextInstText =
                  loan.nextInstallmentAmount != null && loan.nextInstallmentAmount > 0
                    ? interpolate(t('pluggy_port.next_installment'), {
                        amount: formatMoney(loan.nextInstallmentAmount, language),
                      })
                    : null;

                return (
                  <View
                    key={loan.id}
                    accessible
                    accessibilityLabel={interpolate(t('pluggy_port.a11y_loan_row'), {
                      name: loan.contractName,
                      institution: loan.institutionName,
                      amount: outstandingText,
                    })}
                    style={[
                      styles.loanItem,
                      {
                        borderTopColor: colors.border,
                        borderTopWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                      },
                    ]}
                  >
                    <View style={styles.loanTopRow}>
                      <View style={styles.itemLeft}>
                        <Text style={[styles.itemName, { color: colors.textPrimary }]} numberOfLines={2}>
                          {loan.contractName}
                        </Text>
                        <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
                          {loan.institutionName}
                          {loan.interestRatePercent != null
                            ? ` · ${interpolate(t('pluggy_port.contract_rate'), {
                                rate: loan.interestRatePercent.toFixed(2).replace(/\.?0+$/, ''),
                              })}`
                            : ''}
                        </Text>
                      </View>
                      <Text
                        style={[
                          styles.itemAmount,
                          { color: hideBalances ? colors.textPrimary : dangerColor },
                        ]}
                      >
                        {outstandingText}
                      </Text>
                    </View>

                    {ratio !== null && loan.totalInstallments != null ? (
                      <View style={styles.progressBlock}>
                        <View style={[styles.progressTrack, { backgroundColor: colors.surface }]}>
                          <View
                            style={[
                              styles.progressFill,
                              {
                                width: `${Math.round(ratio * 100)}%`,
                                backgroundColor: colors.brand,
                              },
                            ]}
                          />
                        </View>
                        <Text style={[styles.progressLabel, { color: colors.textSecondary }]}>
                          {interpolate(t('pluggy_port.installments_progress'), {
                            paid: loan.paidInstallments ?? 0,
                            total: loan.totalInstallments,
                          })}
                        </Text>
                      </View>
                    ) : null}

                    {nextDueText || nextInstText ? (
                      <View style={styles.loanMetaRow}>
                        {nextDueText ? (
                          <Text style={[styles.itemMeta, { color: colors.textMuted }]}>
                            {nextDueText}
                          </Text>
                        ) : null}
                        {nextInstText ? (
                          <Text style={[styles.itemMeta, { color: colors.textSecondary }]}>
                            {nextInstText}
                          </Text>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                );
              })
            )}
          </View>
        ) : null}
      </ScrollView>

      {/* Savings Goal Picker Modal */}
      <ResponsiveModal
        visible={isGoalModalOpen}
        onClose={() => {
          if (!isSavingGoal) setIsGoalModalOpen(false);
        }}
        maxWidth={460}
      >
        <View style={styles.modalBody}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('pluggy_port.goal_modal_title')}
          </Text>
          <Text style={[styles.modalSub, { color: colors.textSecondary }]}>
            {interpolate(t('pluggy_port.goal_modal_sub'), { amount: formattedInvested })}
          </Text>

          <ScrollView style={styles.modalList} showsVerticalScrollIndicator={false}>
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: selectedGoalKey === CREATE_NEW_GOAL_KEY }}
              onPress={() => setSelectedGoalKey(CREATE_NEW_GOAL_KEY)}
              style={[
                styles.goalOption,
                {
                  borderColor:
                    selectedGoalKey === CREATE_NEW_GOAL_KEY ? colors.brand : colors.border,
                  backgroundColor:
                    selectedGoalKey === CREATE_NEW_GOAL_KEY ? colors.brandSoft : colors.cardBg,
                },
              ]}
            >
              <View style={styles.goalOptionLeft}>
                <Plus size={18} color={colors.brandText} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.goalOptionTitle, { color: colors.textPrimary }]}>
                    {t('pluggy_port.goal_create_new')}
                  </Text>
                  <Text style={[styles.goalOptionSub, { color: colors.textSecondary }]}>
                    {interpolate(t('pluggy_port.goal_create_new_sub'), {
                      amount: formattedInvested,
                    })}
                  </Text>
                </View>
              </View>
              {selectedGoalKey === CREATE_NEW_GOAL_KEY ? (
                <Check size={18} color={colors.brandText} />
              ) : null}
            </Pressable>

            {savingsGoals.map((goal) => {
              const selected = selectedGoalKey === goal.id;
              const currentInitText = formatMoney(goal.initialSaved ?? 0, language);
              return (
                <Pressable
                  key={goal.id}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  onPress={() => setSelectedGoalKey(goal.id)}
                  style={[
                    styles.goalOption,
                    {
                      borderColor: selected ? colors.brand : colors.border,
                      backgroundColor: selected ? colors.brandSoft : colors.cardBg,
                    },
                  ]}
                >
                  <View style={styles.goalOptionLeft}>
                    <Target size={18} color={selected ? colors.brandText : colors.textSecondary} />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.goalOptionTitle, { color: colors.textPrimary }]}>
                        {goal.name}
                      </Text>
                      <Text style={[styles.goalOptionSub, { color: colors.textSecondary }]}>
                        {interpolate(t('pluggy_port.goal_current_initial'), {
                          amount: currentInitText,
                        })}
                      </Text>
                    </View>
                  </View>
                  {selected ? <Check size={18} color={colors.brandText} /> : null}
                </Pressable>
              );
            })}
          </ScrollView>

          {linkedTxCountForSelected > 0 ? (
            <View
              style={[
                styles.banner,
                {
                  backgroundColor: colors.brandSoft,
                  borderColor: hexToRgba(colors.brand, 0.35),
                },
              ]}
            >
              <AlertCircle size={16} color={colors.brandText} />
              <Text style={[styles.bannerText, { color: colors.brandText }]}>
                {linkedTxCountForSelected === 1
                  ? t('pluggy_port.goal_linked_tx_warn_one')
                  : interpolate(t('pluggy_port.goal_linked_tx_warn_many'), {
                      count: linkedTxCountForSelected,
                    })}
              </Text>
            </View>
          ) : null}

          <View style={styles.modalActions}>
            <Pressable
              accessibilityRole="button"
              disabled={isSavingGoal}
              onPress={() => setIsGoalModalOpen(false)}
              style={[styles.secondaryBtn, { borderColor: colors.border }]}
            >
              <Text style={[styles.secondaryBtnText, { color: colors.textPrimary }]}>
                {t('pluggy_port.cancel')}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={isSavingGoal}
              onPress={() => void handleConfirmGoalSync()}
              style={[
                styles.primaryBtn,
                { flex: 1, backgroundColor: colors.brand, opacity: isSavingGoal ? 0.65 : 1 },
              ]}
            >
              {isSavingGoal ? (
                <ActivityIndicator size="small" color={colors.brandOn} />
              ) : (
                <Text style={[styles.primaryBtnText, { color: colors.brandOn }]}>
                  {t('pluggy_port.goal_apply_btn')}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </ResponsiveModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  restrictedCard: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 24,
    alignItems: 'center',
    gap: 12,
  },
  restrictedTitle: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  restrictedBody: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  iconBtn: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: { flex: 1, minWidth: 0 },
  headerTitle: { fontSize: 17, fontWeight: '700' },
  headerSub: { fontSize: 12, fontWeight: '600', marginTop: 1 },
  scrollContent: {
    padding: 16,
    gap: 14,
    width: '100%',
    maxWidth: 780,
    alignSelf: 'center',
  },
  hydratingWrap: { paddingVertical: 16, alignItems: 'center' },
  card: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 16,
    gap: 12,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', textAlign: 'center', marginTop: 4 },
  emptyBody: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  emptyInline: { fontSize: 14, lineHeight: 20, paddingVertical: 8 },
  banner: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  bannerText: { flex: 1, fontSize: 13, lineHeight: 18 },
  summaryMetaRow: { gap: 2 },
  summaryMetaText: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  summaryMetaHint: { fontSize: 12 },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  metricTile: {
    flexGrow: 1,
    flexBasis: 130,
    minWidth: 0,
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  metricTileFull: {
    width: '100%',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 12,
    gap: 4,
  },
  metricLabel: { fontSize: 12, fontWeight: '600' },
  metricValue: { fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] },
  netWorthValue: { fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  subtleNote: { fontSize: 12, lineHeight: 17, fontVariant: ['tabular-nums'] },
  summaryActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  actionBtn: {
    flexGrow: 1,
    flexBasis: 180,
    minHeight: 44,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  actionBtnText: { fontSize: 14, fontWeight: '700', textAlign: 'center' },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  sectionTitleWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  countBadge: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  segmentedTrack: {
    flexDirection: 'row',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 3,
    gap: 4,
  },
  segmentedOption: {
    flex: 1,
    minHeight: 44,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  segmentedLabel: { fontSize: 13, fontWeight: '700' },
  groupBlock: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  groupHeader: {
    minHeight: 48,
    paddingHorizontal: 12,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  groupHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  groupTitle: { fontSize: 14, fontWeight: '700', flexShrink: 1 },
  groupCount: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  groupHeaderRight: { flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 },
  groupSubtotal: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  itemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 12,
    gap: 10,
  },
  itemLeft: { flex: 1, minWidth: 0, gap: 4 },
  itemName: { fontSize: 14, fontWeight: '600', lineHeight: 19 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tagChip: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  tagChipText: { fontSize: 11, fontWeight: '700', fontVariant: ['tabular-nums'] },
  itemMeta: { fontSize: 12, fontVariant: ['tabular-nums'] },
  itemRight: { alignItems: 'flex-end', gap: 2, flexShrink: 0 },
  itemAmount: { fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] },
  itemSubAmount: { fontSize: 11, fontVariant: ['tabular-nums'] },
  loanItem: { paddingVertical: 12, gap: 8 },
  loanTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 10,
  },
  progressBlock: { gap: 4 },
  progressTrack: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
    width: '100%',
  },
  progressFill: { height: '100%', borderRadius: 4 },
  progressLabel: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  loanMetaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 6,
  },
  modalBody: { padding: 20, gap: 12 },
  modalTitle: { fontSize: 18, fontWeight: '700' },
  modalSub: { fontSize: 14, lineHeight: 20 },
  modalList: { maxHeight: 280 },
  goalOption: {
    minHeight: 56,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  goalOptionLeft: { flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1, minWidth: 0 },
  goalOptionTitle: { fontSize: 14, fontWeight: '700' },
  goalOptionSub: { fontSize: 12, marginTop: 2, fontVariant: ['tabular-nums'] },
  modalActions: { flexDirection: 'row', gap: 10, marginTop: 4 },
  primaryBtn: {
    minHeight: 46,
    borderRadius: 12,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: { fontSize: 14, fontWeight: '700' },
  secondaryBtn: {
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '600' },
});
