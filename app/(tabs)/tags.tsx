import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  Platform,
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { db, nowIso, setConfigValue, useConfigValue } from '../../src/db/db';
import type { Tag } from '../../src/db/db';
import { useFinanceData } from '../../src/context/FinanceDataContext';
import { usePrivacy } from '../../src/context/PrivacyContext';
import { useAuth } from '../../src/context/AuthContext';
import {
  Search,
  ChevronLeft,
  ChevronRight,
  Edit2,
  MoreVertical,
  Plus,
  Trash2,
  Tag as TagIcon,
  X,
} from 'lucide-react-native';
import * as Crypto from 'expo-crypto';
import { startOfMonth, endOfMonth } from 'date-fns';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { TagTrapezoid } from '../../src/components/Ledger/TagTrapezoid';
import { TagIconBadge } from '../../src/components/Ledger/TagIconBadge';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TagEditorModal } from '../../src/components/Forms/TagEditorModal';
import { ResponsiveModal } from '../../src/components/ui/ResponsiveModal';
import { appAlert } from '../../src/components/ui/AppAlertHost';
import { showToast } from '../../src/components/ui/ToastHost';
import { formatMonthShort } from '../../src/utils/format';
import { expandRecurringTransactions } from '../../src/utils/recurrence';
import { toDateKey } from '../../src/utils/dateKey';
import { interpolate } from '../../src/utils/interpolate';
import { AnimatedProgressBar, FadeSlideIn } from '../../src/components/ui/Motion';
import { getDirectionOffset, MOTION } from '../../src/utils/motionConfig';
import {
  computeTagSpendingSparklines,
  formatSparklineA11yLabel,
  resolveSparklineStrokeColor,
} from '../../src/utils/spendingCharts';
import {
  TAG_BUDGETS_CONFIG_KEY,
  computeTagBudgetsProgress,
  parseTagBudgetsConfig,
  serializeTagBudgetsConfig,
} from '../../src/utils/tagBudgets';
import {
  TAG_ICONS_CONFIG_KEY,
  parseTagIconsConfig,
  resolveTagIconId,
  serializeTagIconsConfig,
} from '../../src/utils/tagIcons';
import { TagSparkline } from '../../src/components/Charts/TagSparkline';
import { findMatchingTagId } from '../../src/utils/autoTag';
import {
  buildRetroactiveTagUndoSnapshot,
  computeTagSuggestions,
  normalizeKeyword,
  type RetroactiveTagUndoSnapshot,
  type TagSuggestionCluster,
} from '../../src/utils/tagSuggestions';

const DESKTOP_BREAKPOINT = 900;

export default function TagsScreen() {
  const router = useRouter();
  const { colors, isDark, colorScheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const { user, syncNow } = useAuth();
  const isPt = language === 'pt';
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;
  const isNarrow = width < 360;

  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [searchQuery, setSearchQuery] = useState('');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedTag, setSelectedTag] = useState<Tag | undefined>();
  const [menuTag, setMenuTag] = useState<Tag | null>(null);
  const [dismissedKeywords, setDismissedKeywords] = useState<string[]>([]);
  const [pickerCluster, setPickerCluster] = useState<TagSuggestionCluster | null>(null);
  const [isApplyingSuggestion, setIsApplyingSuggestion] = useState(false);
  const applyingSuggestionRef = useRef(false);
  const modalHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
    };
  }, []);

  const { tags, tagKeywords, transactions, futureBalances9: futureBalances } = useFinanceData();
  const rawBudgetsConfig = useConfigValue(TAG_BUDGETS_CONFIG_KEY, '{}');
  const budgetsByTagId = useMemo(
    () => parseTagBudgetsConfig(rawBudgetsConfig),
    [rawBudgetsConfig],
  );
  const rawIconsConfig = useConfigValue(TAG_ICONS_CONFIG_KEY, '{}');
  const iconsByTagId = useMemo(
    () => parseTagIconsConfig(rawIconsConfig),
    [rawIconsConfig],
  );

  const start = useMemo(() => startOfMonth(currentDate), [currentDate]);
  const end = useMemo(() => endOfMonth(currentDate), [currentDate]);

  const tagStats = useMemo(() => {
    const expanded = expandRecurringTransactions(transactions, start, end);
    const map = new Map<string, { total: number; count: number }>();
    for (const tx of expanded) {
      if (!tx.tagId) continue;
      const entry = map.get(tx.tagId) ?? { total: 0, count: 0 };
      entry.total += Number(tx.amount);
      entry.count += 1;
      map.set(tx.tagId, entry);
    }
    return map;
  }, [transactions, start, end]);

  const budgetProgressByTagId = useMemo(
    () =>
      computeTagBudgetsProgress({
        budgetsByTagId,
        transactions,
        anchorMonth: currentDate,
      }),
    [budgetsByTagId, transactions, currentDate],
  );

  const tagSparklines = useMemo(
    () =>
      computeTagSpendingSparklines({
        transactions,
        tags,
        anchorMonth: currentDate,
      }),
    [transactions, tags, currentDate],
  );

  const sparklineWidth = isDesktop ? 76 : isNarrow ? 44 : 60;
  const overColor = isDark ? colors.redDark : colors.red;
  const overTextColor = overColor;
  // Use warm amber/brown tones for budget warnings across all schemes (avoiding green in matcha / red in berry / blue in cobalt).
  const warningColor =
    colorScheme === 'mango' ? colors.brandText : isDark ? colors.amber : colors.pink;

  const filteredTags = useMemo(
    () => tags.filter((tg) => tg.name.toLowerCase().includes(searchQuery.toLowerCase())),
    [tags, searchQuery],
  );

  const rawSuggestions = useMemo(
    () =>
      computeTagSuggestions({
        transactions,
        tags,
        tagKeywords,
      }),
    [transactions, tags, tagKeywords],
  );

  const suggestions = useMemo(() => {
    if (dismissedKeywords.length === 0) return rawSuggestions;
    const dismissedSet = new Set(dismissedKeywords);
    return rawSuggestions.filter((cluster) => !dismissedSet.has(cluster.keyword));
  }, [rawSuggestions, dismissedKeywords]);

  const tagsById = useMemo(() => {
    const map = new Map<string, Tag>();
    for (const tg of tags) {
      map.set(tg.id, tg);
    }
    return map;
  }, [tags]);

  const [monthDir, setMonthDir] = useState<-1 | 0 | 1>(0);
  const monthKey = `${currentDate.getFullYear()}-${currentDate.getMonth()}`;

  const changeMonth = (offset: number) => {
    setMonthDir(offset > 0 ? 1 : -1);
    setCurrentDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + offset, 1));
  };

  const handleUndoSuggestion = async (snapshot: RetroactiveTagUndoSnapshot) => {
    if (!snapshot.createdKeywordId && snapshot.entries.length === 0) return;
    if (applyingSuggestionRef.current) return;
    applyingSuggestionRef.current = true;
    setIsApplyingSuggestion(true);
    try {
      const now = nowIso();
      await db.withTransactionAsync(async () => {
        if (snapshot.createdKeywordId) {
          await db.exec(
            'UPDATE tag_keywords SET deleted_at = ?, updated_at = ? WHERE id = ?',
            [now, now, snapshot.createdKeywordId],
          );
        }
        for (const entry of snapshot.entries) {
          await db.exec(
            'UPDATE transactions SET tag_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
            [entry.tagId ?? null, now, entry.id],
          );
        }
      });
      if (user) void syncNow();
      showToast({ message: t('tag_suggest.undone_toast') });
    } catch (error) {
      console.error('Failed to undo smart tag suggestion:', error);
      showToast({ message: t('tx.save_error') });
    } finally {
      applyingSuggestionRef.current = false;
      setIsApplyingSuggestion(false);
    }
  };

  const handleApplySuggestion = async (
    cluster: TagSuggestionCluster,
    chosenTagId: string,
  ) => {
    if (applyingSuggestionRef.current) return;
    const kwLower = normalizeKeyword(cluster.keyword);
    if (!kwLower || cluster.transactionIds.length === 0) return;

    const chosenTag = tagsById.get(chosenTagId);
    if (!chosenTag) return;

    applyingSuggestionRef.current = true;
    setIsApplyingSuggestion(true);
    try {
      const now = nowIso();
      let createdKeywordId: string | null = null;
      const undoSnapshot = buildRetroactiveTagUndoSnapshot(
        transactions,
        cluster.transactionIds,
        null,
      );
      const rawDescById = new Map<string, string>();
      for (const tx of transactions) {
        if (!tx.deletedAt && typeof tx.id === 'string') {
          rawDescById.set(tx.id, typeof tx.description === 'string' ? tx.description.trim() : '');
        }
      }
      const targetDescriptions = undoSnapshot.entries
        .map((entry) => rawDescById.get(entry.id) ?? '')
        .filter((desc) => desc.length > 0);

      await db.withTransactionAsync(async () => {
        const existingKwRows = await db.query<{ id: string; keyword: string }>(
          'SELECT id, keyword FROM tag_keywords WHERE tag_id = ? AND deleted_at IS NULL',
          [chosenTagId],
        );
        const hasRule = existingKwRows.some(
          (row) => normalizeKeyword(row.keyword || '') === kwLower,
        );
        const existingKwEntries = existingKwRows.map((row) => ({
          tagId: chosenTagId,
          keyword: row.keyword,
        }));
        const allCoveredByExistingRules =
          cluster.matchedExistingTagId === chosenTagId &&
          targetDescriptions.length > 0 &&
          targetDescriptions.every((desc) => findMatchingTagId(desc, existingKwEntries) !== null);

        if (!hasRule && !allCoveredByExistingRules) {
          const newKeywordId = Crypto.randomUUID();
          await db.exec(
            'INSERT INTO tag_keywords (id, user_id, tag_id, keyword, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, NULL)',
            [newKeywordId, user?.id ?? null, chosenTagId, kwLower, now],
          );
          createdKeywordId = newKeywordId;
        }

        for (const entry of undoSnapshot.entries) {
          await db.exec(
            'UPDATE transactions SET tag_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
            [chosenTagId, now, entry.id],
          );
        }
      });

      const finalSnapshot: RetroactiveTagUndoSnapshot = {
        createdKeywordId,
        entries: undoSnapshot.entries,
      };

      setPickerCluster(null);
      if (user) void syncNow();

      const appliedCount = finalSnapshot.entries.length;
      const toastMessage =
        appliedCount === 1
          ? interpolate(t('tag_suggest.applied_toast_one'), { tag: chosenTag.name })
          : interpolate(t('tag_suggest.applied_toast'), {
              count: String(appliedCount),
              tag: chosenTag.name,
            });

      showToast({
        message: toastMessage,
        actionLabel: t('toast.undo'),
        durationMs: 5000,
        onAction: () => {
          void handleUndoSuggestion(finalSnapshot);
        },
      });
    } catch (error) {
      console.error('Failed to apply smart tag suggestion:', error);
      appAlert(t('common.error'), t('tx.save_error'));
    } finally {
      applyingSuggestionRef.current = false;
      setIsApplyingSuggestion(false);
    }
  };

  const handleDeleteTag = (tagId: string) => {
    appAlert(t('common.confirm'), t('tags.delete_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          const now = nowIso();
          await db.withTransactionAsync(async () => {
            await db.exec(
              'UPDATE transactions SET tag_id = NULL, updated_at = ? WHERE tag_id = ?',
              [now, tagId],
            );
            await db.exec(
              'UPDATE tag_keywords SET deleted_at = ?, updated_at = ? WHERE tag_id = ?',
              [now, now, tagId],
            );
            await db.exec(
              'UPDATE tags SET deleted_at = ?, updated_at = ? WHERE id = ?',
              [now, now, tagId],
            );
            const cfgRows = await db.query<{ value: string }>(
              'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
              [TAG_BUDGETS_CONFIG_KEY],
            );
            const currentBudgets = parseTagBudgetsConfig(cfgRows[0]?.value);
            if (Object.prototype.hasOwnProperty.call(currentBudgets, tagId)) {
              delete currentBudgets[tagId];
              await setConfigValue(
                TAG_BUDGETS_CONFIG_KEY,
                serializeTagBudgetsConfig(currentBudgets),
                user?.id ?? null,
              );
            }
            const iconRows = await db.query<{ value: string }>(
              'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
              [TAG_ICONS_CONFIG_KEY],
            );
            const currentIcons = parseTagIconsConfig(iconRows[0]?.value);
            if (Object.prototype.hasOwnProperty.call(currentIcons, tagId)) {
              delete currentIcons[tagId];
              await setConfigValue(
                TAG_ICONS_CONFIG_KEY,
                serializeTagIconsConfig(currentIcons),
                user?.id ?? null,
              );
            }
          });
        },
      },
    ]);
  };

  const monthHeaderLabel = useMemo(() => {
    const m = formatMonthShort(currentDate, language).split('/')[0];
    return `${m}/${currentDate.getFullYear()}`;
  }, [currentDate, language]);

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {isDesktop ? (
        <View style={[styles.desktopTopBar, { borderBottomColor: colors.border }]}>
          <Text style={[styles.desktopPageTitle, { color: colors.textPrimary }]}>
            {t('tags.title')}
          </Text>

          <View style={styles.monthSelector}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('calendar.prev_month')}
              onPress={() => changeMonth(-1)}
              hitSlop={10}
            >
              <ChevronLeft size={18} color={colors.textPrimary} />
            </Pressable>
            <View
              style={[
                styles.monthPill,
                { backgroundColor: colors.surface, overflow: 'hidden' },
              ]}
            >
              <FadeSlideIn
                triggerKey={monthKey}
                offsetX={getDirectionOffset(monthDir)}
                offsetY={0}
                variant="scroll"
                duration={220}
              >
                <Text style={[styles.monthPillText, { color: colors.textPrimary }]}>
                  {monthHeaderLabel}
                </Text>
              </FadeSlideIn>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('calendar.next_month')}
              onPress={() => changeMonth(1)}
              hitSlop={10}
            >
              <ChevronRight size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          <View style={{ width: 120 }} />
        </View>
      ) : (
        <View
          style={[
            styles.header,
            { backgroundColor: colors.bg, borderBottomColor: colors.border },
          ]}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('desktop.go_today')}
            onPress={() => setCurrentDate(new Date())}
            style={styles.todayContainer}
            hitSlop={6}
          >
            <TodayCalendarIcon />
          </Pressable>

          <View style={styles.monthSelector}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('calendar.prev_month')}
              onPress={() => changeMonth(-1)}
              hitSlop={10}
            >
              <ChevronLeft size={24} color={colors.textPrimary} />
            </Pressable>
            <View style={{ overflow: 'hidden' }}>
              <FadeSlideIn
                triggerKey={monthKey}
                offsetX={getDirectionOffset(monthDir)}
                offsetY={0}
                variant="scroll"
                duration={220}
              >
                <Text style={[styles.monthText, { color: colors.textPrimary }]}>
                  {formatMonthShort(currentDate, language)}
                </Text>
              </FadeSlideIn>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('calendar.next_month')}
              onPress={() => changeMonth(1)}
              hitSlop={10}
            >
              <ChevronRight size={24} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('horizonte.title')}
            onPress={() => router.push('/horizonte')}
            style={{ padding: 4 }}
            hitSlop={8}
          >
            <HorizonteGridButton balances={futureBalances} />
          </Pressable>
        </View>
      )}

      <ScrollView
        style={{ overflow: 'hidden', backgroundColor: isDark ? colors.bg : colors.surface }}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <FadeSlideIn
          style={[styles.centerCol, isDesktop && { maxWidth: 576 }]}
          triggerKey={monthKey}
          offsetX={getDirectionOffset(monthDir)}
          offsetY={0}
          variant="scroll"
        >
          {/* Search + New Tag Row */}
          <View style={styles.topControlsRow}>
            <View
              style={[
                styles.searchContainer,
                {
                  backgroundColor: isDark ? colors.surface : colors.cardBg,
                  borderColor: colors.border,
                  borderWidth: isDark ? 0 : StyleSheet.hairlineWidth,
                },
              ]}
            >
              <Search size={17} color={colors.textSecondary} style={styles.searchIcon} />
              <TextInput
                style={[styles.searchInput, { color: colors.textPrimary }]}
                placeholder={t('tags.search')}
                placeholderTextColor={colors.textMuted}
                value={searchQuery}
                onChangeText={setSearchQuery}
              />
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={isPt ? 'Nova tag' : t('tags.create')}
              hitSlop={4}
              onPress={() => {
                setSelectedTag(undefined);
                setIsModalOpen(true);
              }}
              style={({ pressed }) => [
                styles.addIconBtn,
                {
                  backgroundColor: isDark ? colors.surface : colors.cardBg,
                  borderColor: colors.border,
                  borderWidth: isDark ? 0 : StyleSheet.hairlineWidth,
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              <Plus size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          {/* Tag Rows */}
          {tags.length === 0 ? (
            <View
              style={[
                styles.emptyCardState,
                { backgroundColor: colors.cardBg },
              ]}
            >
              <TagIcon size={24} color={colors.textSecondary} style={{ marginBottom: 4 }} />
              <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                {t('tags.empty_title')}
              </Text>
              <Text style={[styles.emptyDesc, { color: colors.textSecondary }]}>
                {t('tags.empty_desc')}
              </Text>
              <Pressable
                onPress={() => {
                  setSelectedTag(undefined);
                  setIsModalOpen(true);
                }}
                style={({ pressed }) => [
                  styles.createPillBtn,
                  { backgroundColor: colors.brand, marginTop: 6, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Plus size={16} color={colors.brandOn} />
                <Text style={[styles.createPillText, { color: colors.brandOn }]}>
                  {t('tags.create')}
                </Text>
              </Pressable>
            </View>
          ) : filteredTags.length === 0 ? (
            <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
              {t('tags.empty')}
            </Text>
          ) : (
            <View
              style={[
                styles.listCard,
                { backgroundColor: colors.cardBg },
              ]}
            >
              <View style={[styles.listHeaderRow, { borderBottomColor: colors.border }]}>
                <View
                  style={[
                    styles.listHeaderInner,
                    isNarrow && styles.listHeaderInnerNarrow,
                  ]}
                >
                  <Text style={[styles.listHeaderTag, { color: colors.textMuted }]}>
                    {t('charts.tag_col')}
                  </Text>
                  <Text
                    style={[
                      styles.listHeaderSpark,
                      { color: colors.textMuted, width: sparklineWidth },
                    ]}
                    numberOfLines={1}
                  >
                    {t('charts.sparkline_col')}
                  </Text>
                  <Text
                    style={[
                      styles.listHeaderAmount,
                      { color: colors.textMuted },
                      isNarrow && styles.tagAmountNarrow,
                    ]}
                    numberOfLines={1}
                  >
                    {formatMonthShort(currentDate, language)}
                  </Text>
                </View>
                <View style={styles.listHeaderDotsSpacer} />
              </View>

              {filteredTags.map((tag, idx) => {
                const stats = tagStats.get(tag.id) ?? { total: 0, count: 0 };
                const sparkline = tagSparklines.byTagId[tag.id];
                const budgetProgress = budgetProgressByTagId[tag.id];
                const formattedAmount = formatMoney(stats.total, language);
                const sparkSummary =
                  !hideBalances && sparkline
                    ? formatSparklineA11yLabel({ tagName: tag.name, series: sparkline, language })
                    : '';
                const budgetA11ySummary =
                  !hideBalances && budgetProgress
                  ? budgetProgress.status === 'over'
                    ? interpolate(t('tag_budgets.a11y_over'), {
                        spent: formatMoney(budgetProgress.spentAmount, language),
                        cap: formatMoney(budgetProgress.monthlyCap, language),
                        percent: String(budgetProgress.percent),
                        over: formatMoney(budgetProgress.overAmount, language),
                      })
                    : interpolate(t('tag_budgets.a11y_summary'), {
                        spent: formatMoney(budgetProgress.spentAmount, language),
                        cap: formatMoney(budgetProgress.monthlyCap, language),
                        percent: String(budgetProgress.percent),
                      })
                  : '';
                const rowA11yLabel = [
                  `${tag.name}, ${formattedAmount}`,
                  sparkSummary,
                  budgetA11ySummary,
                ]
                  .filter(Boolean)
                  .join('. ');

                const budgetBarColor = budgetProgress
                  ? budgetProgress.status === 'over'
                    ? overColor
                    : budgetProgress.status === 'warning'
                      ? warningColor
                      : resolveSparklineStrokeColor(
                          tag.color,
                          isDark,
                          isDark ? colors.brand : colors.brandText,
                        )
                  : colors.brand;

                const rowMainContent = (
                  <>
                    <View style={[styles.tagInfo, isNarrow && styles.tagInfoNarrow]}>
                      <TagIconBadge
                        color={tag.color || '#ADE695'}
                        iconId={resolveTagIconId(iconsByTagId, tag.id)}
                        size={26}
                        fallbackSize={18}
                      />
                      <View style={styles.tagNameCol}>
                        <Text
                          style={[styles.tagName, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {tag.name}
                        </Text>
                        {stats.count > 0 && (
                          <Text
                            style={[styles.tagCount, { color: colors.textMuted }]}
                            numberOfLines={1}
                          >
                            {stats.count}{' '}
                            {stats.count === 1
                              ? t('ui_qa_tags_tx_count_one')
                              : t('tags.tx_count')}
                          </Text>
                        )}
                      </View>
                    </View>

                    {sparkline && (
                      <TagSparkline
                        series={sparkline}
                        tagName={tag.name}
                        color={tag.color || '#ADE695'}
                        width={sparklineWidth}
                        height={24}
                        accessible={false}
                      />
                    )}

                    <Text
                      style={[
                        styles.tagAmount,
                        { color: colors.textPrimary },
                        isNarrow && styles.tagAmountNarrow,
                      ]}
                      numberOfLines={1}
                    >
                      {formattedAmount}
                    </Text>
                  </>
                );

                return (
                  <View
                    key={tag.id}
                    style={[
                      styles.tagRow,
                      {
                        borderBottomColor: colors.border,
                        borderBottomWidth:
                          idx < filteredTags.length - 1 ? StyleSheet.hairlineWidth : 0,
                      },
                    ]}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={rowA11yLabel}
                      onPress={() =>
                        router.push(
                          `/transactions?tagId=${tag.id}&date=${toDateKey(start)}&month=1`,
                        )
                      }
                      style={({
                        pressed,
                        hovered,
                      }: PressableStateCallbackType & { hovered?: boolean }) => [
                        budgetProgress ? styles.tagMainPressWithBudget : styles.tagMainPress,
                        isNarrow && styles.tagMainPressNarrow,
                        {
                          opacity: pressed ? 0.75 : 1,
                          backgroundColor: hovered ? colors.surface : 'transparent',
                        },
                      ]}
                    >
                      {budgetProgress ? (
                        <View style={styles.tagMainCol}>
                          <View style={[styles.tagMainRow, isNarrow && styles.tagMainRowNarrow]}>
                            {rowMainContent}
                          </View>
                          <View style={styles.budgetSection}>
                            <View style={[styles.budgetTrack, { backgroundColor: colors.surface }]}>
                              <AnimatedProgressBar
                                percent={budgetProgress.clampedPercent}
                                color={budgetBarColor}
                                height={3}
                                borderRadius={2}
                              />
                            </View>
                            <View style={styles.budgetCaptionRow}>
                              <Text
                                style={[styles.budgetCaptionText, { color: colors.textMuted }]}
                                numberOfLines={1}
                              >
                                {formatMoney(budgetProgress.spentAmount, language)} /{' '}
                                {formatMoney(budgetProgress.monthlyCap, language)}
                              </Text>
                              <Text
                                style={[
                                  styles.budgetStatusText,
                                  {
                                    color:
                                      budgetProgress.status === 'over'
                                        ? overTextColor
                                        : budgetProgress.status === 'warning'
                                          ? warningColor
                                          : colors.textMuted,
                                  },
                                ]}
                                numberOfLines={1}
                              >
                                {budgetProgress.status === 'over'
                                  ? interpolate(t('tag_budgets.over_by'), {
                                      amount: formatMoney(budgetProgress.overAmount, language),
                                    })
                                  : `${budgetProgress.percent}%`}
                              </Text>
                            </View>
                          </View>
                        </View>
                      ) : (
                        rowMainContent
                      )}
                    </Pressable>

                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        isPt ? `Opções da tag ${tag.name}` : `Options for tag ${tag.name}`
                      }
                      onPress={() => setMenuTag(tag)}
                      style={styles.dotsBtn}
                      hitSlop={8}
                    >
                      <MoreVertical size={18} color={colors.textSecondary} />
                    </Pressable>
                  </View>
                );
              })}
            </View>
          )}

          {/* Smart Tag Rule Suggestions & Bulk Retroactive Auto-Tagging */}
          {suggestions.length > 0 && (
            <View
              style={[
                styles.listCard,
                { backgroundColor: colors.cardBg },
              ]}
            >
              <View
                style={[
                  styles.suggestHeaderRow,
                  { borderBottomColor: colors.border },
                ]}
              >
                <View style={styles.suggestHeaderTextCol}>
                  <Text style={[styles.suggestHeaderTitle, { color: colors.textPrimary }]}>
                    {t('tag_suggest.title')}
                  </Text>
                  <Text style={[styles.suggestHeaderSub, { color: colors.textMuted }]}>
                    {t('tag_suggest.subtitle')}
                  </Text>
                </View>
              </View>

              {suggestions.map((cluster, idx) => {
                const matchedTag = cluster.matchedExistingTagId
                  ? tagsById.get(cluster.matchedExistingTagId)
                  : undefined;
                const formattedTotal = formatMoney(cluster.totalAmount, language);
                const metaText = interpolate(t('tag_suggest.meta'), {
                  count: String(cluster.count),
                  amount: formattedTotal,
                });

                return (
                  <View
                    key={cluster.keyword}
                    style={[
                      styles.suggestRow,
                      {
                        borderBottomColor: colors.border,
                        borderBottomWidth:
                          idx < suggestions.length - 1 ? StyleSheet.hairlineWidth : 0,
                      },
                    ]}
                  >
                    <View style={styles.suggestTopLine}>
                      <Text
                        style={[styles.suggestMerchant, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {cluster.displayMerchant}
                      </Text>

                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={interpolate(t('tag_suggest.a11y_dismiss'), {
                          merchant: cluster.displayMerchant,
                        })}
                        onPress={() =>
                          setDismissedKeywords((prev) =>
                            prev.includes(cluster.keyword) ? prev : [...prev, cluster.keyword],
                          )
                        }
                        hitSlop={4}
                        style={({ pressed }) => [
                          styles.suggestDismissBtn,
                          { opacity: pressed ? 0.6 : 1 },
                        ]}
                      >
                        <X size={16} color={colors.textMuted} />
                      </Pressable>
                    </View>

                    <View style={styles.suggestBottomLine}>
                      <Text
                        style={[styles.suggestMeta, { color: colors.textMuted }]}
                        numberOfLines={1}
                      >
                        {metaText}
                      </Text>

                      {matchedTag ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={interpolate(
                            t('tag_suggest.a11y_apply_existing'),
                            {
                              tag: matchedTag.name,
                              count: String(cluster.count),
                              merchant: cluster.displayMerchant,
                              amount: formattedTotal,
                            },
                          )}
                          disabled={isApplyingSuggestion}
                          onPress={() => {
                            void handleApplySuggestion(cluster, matchedTag.id);
                          }}
                          hitSlop={5}
                          style={({ pressed }) => [
                            styles.suggestActionPill,
                            {
                              backgroundColor: colors.brandSoft,
                              opacity: pressed || isApplyingSuggestion ? 0.72 : 1,
                            },
                          ]}
                        >
                          <TagTrapezoid color={matchedTag.color || '#ADE695'} size={12} />
                          <Text
                            style={[styles.suggestApplyText, { color: colors.brandText }]}
                            numberOfLines={1}
                          >
                            {interpolate(t('tag_suggest.apply_existing'), {
                              tag: matchedTag.name,
                            })}
                          </Text>
                        </Pressable>
                      ) : (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={interpolate(t('tag_suggest.a11y_choose_tag'), {
                            count: String(cluster.count),
                            merchant: cluster.displayMerchant,
                            amount: formattedTotal,
                          })}
                          disabled={isApplyingSuggestion}
                          onPress={() => setPickerCluster(cluster)}
                          hitSlop={5}
                          style={({ pressed }) => [
                            styles.suggestActionPill,
                            {
                              backgroundColor: colors.surface,
                              opacity: pressed || isApplyingSuggestion ? 0.72 : 1,
                            },
                          ]}
                        >
                          <TagIcon size={12} color={colors.textPrimary} />
                          <Text
                            style={[styles.suggestChooseText, { color: colors.textPrimary }]}
                            numberOfLines={1}
                          >
                            {t('tag_suggest.choose_tag')}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </FadeSlideIn>
      </ScrollView>

      {/* 3-dot Tag Action Menu (`Editar` / `Apagar`) */}
      <ResponsiveModal
        visible={Boolean(menuTag)}
        onClose={() => setMenuTag(null)}
        maxWidth={280}
        sheetStyle={{ borderRadius: 16 }}
      >
        {menuTag && (
          <View style={styles.menuSheet}>
            <Text style={[styles.menuSheetTitle, { color: colors.textPrimary }]}>
              {menuTag.name}
            </Text>
            <Pressable
              onPress={() => {
                const target = menuTag;
                setMenuTag(null);
                setSelectedTag(target);
                if (Platform.OS === 'ios') {
                  if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
                  modalHandoffTimerRef.current = setTimeout(() => {
                    setIsModalOpen(true);
                  }, MOTION.modalExit + 80);
                } else {
                  setIsModalOpen(true);
                }
              }}
              style={styles.menuOption}
            >
              <Edit2 size={16} color={colors.textPrimary} />
              <Text style={[styles.menuOptionText, { color: colors.textPrimary }]}>
                {isPt ? 'Editar' : 'Edit'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                const targetId = menuTag.id;
                setMenuTag(null);
                if (Platform.OS === 'ios') {
                  if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
                  modalHandoffTimerRef.current = setTimeout(() => {
                    handleDeleteTag(targetId);
                  }, MOTION.modalExit + 80);
                } else {
                  handleDeleteTag(targetId);
                }
              }}
              style={styles.menuOption}
            >
              <Trash2 size={16} color={overColor} />
              <Text style={[styles.menuOptionText, { color: overColor }]}>
                {isPt ? 'Apagar' : 'Delete'}
              </Text>
            </Pressable>
          </View>
        )}
      </ResponsiveModal>

      {/* Smart Tag Suggestion Picker Modal */}
      <ResponsiveModal
        visible={Boolean(pickerCluster)}
        onClose={() => setPickerCluster(null)}
        maxWidth={380}
        sheetStyle={{ borderRadius: 18 }}
      >
        {pickerCluster && (
          <View style={styles.pickerSheet}>
            <View style={[styles.pickerHeader, { borderBottomColor: colors.border }]}>
              <View style={styles.pickerHeaderCol}>
                <Text style={[styles.pickerTitle, { color: colors.textPrimary }]} numberOfLines={2}>
                  {interpolate(t('tag_suggest.modal_title'), {
                    merchant: pickerCluster.displayMerchant,
                  })}
                </Text>
                <Text style={[styles.pickerSubtitle, { color: colors.textMuted }]}>
                  {interpolate(t('tag_suggest.modal_subtitle'), {
                    keyword: pickerCluster.keyword,
                    count: String(pickerCluster.count),
                    amount: formatMoney(pickerCluster.totalAmount, language),
                  })}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
                onPress={() => setPickerCluster(null)}
                hitSlop={4}
                style={styles.pickerCloseBtn}
              >
                <X size={20} color={colors.textSecondary} />
              </Pressable>
            </View>

            {tags.length === 0 ? (
              <View style={styles.pickerEmptyBox}>
                <Text style={[styles.pickerEmptyText, { color: colors.textSecondary }]}>
                  {t('tag_suggest.no_tags_hint')}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('tag_suggest.create_tag_cta')}
                  onPress={() => {
                    setPickerCluster(null);
                    setSelectedTag(undefined);
                    if (Platform.OS === 'ios') {
                      if (modalHandoffTimerRef.current) clearTimeout(modalHandoffTimerRef.current);
                      modalHandoffTimerRef.current = setTimeout(() => {
                        setIsModalOpen(true);
                      }, MOTION.modalExit + 80);
                    } else {
                      setIsModalOpen(true);
                    }
                  }}
                  style={({ pressed }) => [
                    styles.createPillBtn,
                    { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                  ]}
                >
                  <Plus size={16} color={colors.brandOn} />
                  <Text style={[styles.createPillText, { color: colors.brandOn }]}>
                    {t('tag_suggest.create_tag_cta')}
                  </Text>
                </Pressable>
              </View>
            ) : (
              <ScrollView style={styles.pickerList} keyboardShouldPersistTaps="handled">
                {tags.map((tg, idx) => (
                  <Pressable
                    key={tg.id}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('tag_suggest.a11y_pick_tag_option'), {
                      tag: tg.name,
                    })}
                    disabled={isApplyingSuggestion}
                    onPress={() => {
                      void handleApplySuggestion(pickerCluster, tg.id);
                    }}
                    style={({
                      pressed,
                      hovered,
                    }: PressableStateCallbackType & { hovered?: boolean }) => [
                      styles.pickerOptionRow,
                      {
                        borderBottomColor: colors.border,
                        borderBottomWidth:
                          idx < tags.length - 1 ? StyleSheet.hairlineWidth : 0,
                        backgroundColor: hovered ? colors.surface : 'transparent',
                        opacity: pressed || isApplyingSuggestion ? 0.72 : 1,
                      },
                    ]}
                  >
                    <View style={styles.pickerOptionLeft}>
                      <TagIconBadge
                        color={tg.color || '#ADE695'}
                        iconId={resolveTagIconId(iconsByTagId, tg.id)}
                        size={26}
                        fallbackSize={16}
                      />
                      <Text
                        style={[styles.pickerOptionName, { color: colors.textPrimary }]}
                        numberOfLines={1}
                      >
                        {tg.name}
                      </Text>
                    </View>
                    <ChevronRight size={16} color={colors.textMuted} />
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        )}
      </ResponsiveModal>

      <TagEditorModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={() => {}}
        tag={selectedTag}
        totalTagsCount={tags.length}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  desktopTopBar: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  desktopPageTitle: { fontSize: 20, fontWeight: '700', minWidth: 120 },
  monthPill: {
    height: 30,
    paddingHorizontal: 14,
    borderRadius: 8,
    justifyContent: 'center',
  },
  monthPillText: { fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  todayContainer: { width: 34, height: 34, justifyContent: 'center', alignItems: 'center' },
  monthSelector: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  monthText: { fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 20,
    paddingBottom: 100,
    alignItems: 'center',
  },
  centerCol: {
    width: '100%',
    gap: 14,
  },
  topControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  searchContainer: {
    flex: 1,
    height: 42,
    borderRadius: 12,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
  },
  searchIcon: { marginRight: 8 },
  searchInput: { flex: 1, fontSize: 14, height: '100%' },
  addIconBtn: {
    width: 42,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listCard: {
    borderRadius: 18,
    overflow: 'hidden',
  },
  listHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  listHeaderInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 8,
    gap: 10,
  },
  listHeaderInnerNarrow: {
    paddingLeft: 12,
    paddingRight: 6,
    gap: 6,
  },
  listHeaderTag: {
    flex: 1,
    fontSize: 11,
    fontWeight: '700',
  },
  listHeaderSpark: {
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'center',
  },
  listHeaderAmount: {
    minWidth: 78,
    fontSize: 11,
    fontWeight: '700',
    textAlign: 'right',
  },
  listHeaderDotsSpacer: {
    width: 38,
    flexShrink: 0,
  },
  tagRow: {
    minHeight: 57,
    flexDirection: 'row',
    alignItems: 'center',
  },
  tagMainPress: {
    flex: 1,
    minHeight: 57,
    paddingLeft: 16,
    paddingRight: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tagMainPressWithBudget: {
    flex: 1,
    paddingLeft: 16,
    paddingRight: 8,
    paddingTop: 10,
    paddingBottom: 10,
  },
  tagMainPressNarrow: {
    paddingLeft: 12,
    paddingRight: 6,
    gap: 6,
  },
  tagMainCol: {
    gap: 7,
  },
  tagMainRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    minHeight: 36,
  },
  tagMainRowNarrow: {
    gap: 6,
  },
  budgetSection: {
    gap: 4,
  },
  budgetTrack: {
    height: 3,
    borderRadius: 2,
    overflow: 'hidden',
  },
  budgetCaptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  budgetCaptionText: {
    flexShrink: 1,
    minWidth: 0,
    fontSize: 11.5,
    fontVariant: ['tabular-nums'],
  },
  budgetStatusText: {
    flexShrink: 1,
    maxWidth: '58%',
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  tagInfo: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  tagInfoNarrow: {
    gap: 8,
  },
  tagNameCol: {
    flex: 1,
    minWidth: 0,
  },
  tagName: { fontSize: 15, fontWeight: '700' },
  tagCount: { fontSize: 12, marginTop: 1, fontVariant: ['tabular-nums'] },
  tagAmount: {
    minWidth: 78,
    textAlign: 'right',
    flexShrink: 0,
    fontSize: 14.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  tagAmountNarrow: {
    minWidth: 66,
  },
  dotsBtn: {
    width: 38,
    height: 57,
    alignItems: 'center',
    justifyContent: 'center',
  },
  suggestHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  suggestHeaderTextCol: {
    flex: 1,
    minWidth: 0,
  },
  suggestHeaderTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  suggestHeaderSub: {
    fontSize: 12,
    marginTop: 1,
  },
  suggestRow: {
    paddingLeft: 16,
    paddingRight: 8,
    paddingTop: 8,
    paddingBottom: 12,
    gap: 6,
  },
  suggestTopLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minWidth: 0,
  },
  suggestBottomLine: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
    paddingRight: 8,
  },
  suggestMerchant: {
    flex: 1,
    minWidth: 0,
    fontSize: 15,
    fontWeight: '600',
  },
  suggestMeta: {
    fontSize: 12.5,
    flexShrink: 1,
    fontVariant: ['tabular-nums'],
  },
  suggestActionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 34,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    maxWidth: '100%',
  },
  suggestApplyText: {
    fontSize: 12.5,
    fontWeight: '600',
    flexShrink: 1,
    maxWidth: 180,
  },
  suggestChooseText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  suggestDismissBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  pickerSheet: {
    paddingBottom: 12,
  },
  pickerHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pickerHeaderCol: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  pickerTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  pickerSubtitle: {
    fontSize: 12.5,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  pickerCloseBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  pickerList: {
    maxHeight: 320,
  },
  pickerOptionRow: {
    minHeight: 48,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  pickerOptionLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  pickerOptionName: {
    fontSize: 15,
    fontWeight: '600',
    flex: 1,
  },
  pickerEmptyBox: {
    paddingHorizontal: 20,
    paddingVertical: 24,
    alignItems: 'center',
    gap: 14,
  },
  pickerEmptyText: {
    fontSize: 13.5,
    textAlign: 'center',
    lineHeight: 19,
  },
  emptyCardState: {
    borderRadius: 16,
    padding: 32,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700' },
  emptyDesc: { fontSize: 13, textAlign: 'center', lineHeight: 19 },
  createPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
  },
  createPillText: { fontWeight: '700', fontSize: 14 },
  emptyText: { textAlign: 'center', paddingVertical: 32, fontSize: 14 },
  menuSheet: { padding: 16, gap: 4 },
  menuSheetTitle: { fontSize: 15, fontWeight: '700', paddingHorizontal: 8, paddingBottom: 6 },
  menuOption: {
    minHeight: 44,
    paddingHorizontal: 8,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  menuOptionText: { fontSize: 14, fontWeight: '600' },
});
