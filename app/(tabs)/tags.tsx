import React, { useState, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  useWindowDimensions,
} from 'react-native';
import { appAlert } from '../../src/components/ui/AppAlertHost';
import { useSQL, db, nowIso } from '../../src/db/db';
import type { Tag, Transaction } from '../../src/db/db';
import { Search, ChevronLeft, ChevronRight, Edit2, Plus, Trash2, Tag as TagIcon } from 'lucide-react-native';
import { startOfMonth, endOfMonth } from 'date-fns';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { TagTrapezoid } from '../../src/components/Ledger/TagTrapezoid';
import { TodayCalendarIcon } from '../../src/components/Ledger/TodayCalendarIcon';
import { HorizonteGridButton } from '../../src/components/Ledger/HorizonteGridButton';
import { TagEditorModal } from '../../src/components/Forms/TagEditorModal';
import { formatCurrency, formatMonthShort } from '../../src/utils/format';
import { expandRecurringTransactions } from '../../src/utils/recurrence';
import { AnimatedProgressBar, FadeSlideIn } from '../../src/components/ui/Motion';
import { getDirectionOffset } from '../../src/utils/motionConfig';

const DESKTOP_BREAKPOINT = 900;

export default function TagsScreen() {
  const router = useRouter();
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;

  const [currentDate, setCurrentDate] = useState(() => new Date());
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [selectedTag, setSelectedTag] = useState<Tag | undefined>(undefined);
  const [isEditing, setIsEditing] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const monthStart = useMemo(() => startOfMonth(currentDate), [currentDate]);
  const monthEnd = useMemo(() => endOfMonth(currentDate), [currentDate]);

  const tags = useSQL<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY name ASC');
  const transactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL'
  );

  const effectiveEditing = isEditing && tags.length > 0;

  const currentMonthTransactions = useMemo(
    () => expandRecurringTransactions(transactions, monthStart, monthEnd),
    [transactions, monthStart, monthEnd]
  );

  const tagStats = useMemo(() => {
    const map = new Map<string, { total: number; count: number }>();
    for (const tx of currentMonthTransactions) {
      if (!tx.tagId) continue;
      const existing = map.get(tx.tagId) ?? { total: 0, count: 0 };
      existing.total += Number(tx.amount) || 0;
      existing.count += 1;
      map.set(tx.tagId, existing);
    }
    return map;
  }, [currentMonthTransactions]);

  const totalTagged = useMemo(() => {
    let sum = 0;
    for (const entry of tagStats.values()) sum += entry.total;
    return sum;
  }, [tagStats]);

  const topTags = useMemo(() => {
    return tags
      .map((tag) => ({
        tag,
        ...(tagStats.get(tag.id) ?? { total: 0, count: 0 }),
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 5);
  }, [tags, tagStats]);

  const [monthDir, setMonthDir] = useState<-1 | 0 | 1>(0);
  const monthKey = `${currentDate.getFullYear()}-${currentDate.getMonth()}`;

  const changeMonth = (offset: number) => {
    setMonthDir(offset > 0 ? 1 : -1);
    setCurrentDate((prev) => new Date(prev.getFullYear(), prev.getMonth() + offset, 1));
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
              [now, tagId]
            );
            await db.exec(
              'UPDATE tag_keywords SET deleted_at = ?, updated_at = ? WHERE tag_id = ?',
              [now, now, tagId]
            );
            await db.exec(
              'UPDATE tags SET deleted_at = ?, updated_at = ? WHERE id = ?',
              [now, now, tagId]
            );
          });
        },
      },
    ]);
  };

  const filteredTags = useMemo(
    () => tags.filter((tag) => tag.name.toLowerCase().includes(searchQuery.trim().toLowerCase())),
    [tags, searchQuery]
  );

  const tagListCard = (
    <View
      style={
        isDesktop
          ? [
              styles.bentoCard,
              { backgroundColor: colors.surface, borderColor: colors.border, flex: 1.5 },
            ]
          : undefined
      }
    >
      <View style={styles.subheader}>
        <Text style={[styles.subheaderTitle, { color: colors.textPrimary }]}>
          {t('tags.title')}
        </Text>
        <View style={styles.actionButtons}>
          <Pressable
            onPress={() => tags.length > 0 && setIsEditing((prev) => !prev)}
            style={{ opacity: tags.length > 0 ? 1 : 0.45, marginRight: isDesktop ? 0 : 16 }}
            hitSlop={8}
          >
            <Edit2
              size={20}
              color={effectiveEditing ? colors.brand : colors.textPrimary}
            />
          </Pressable>
          {!isDesktop && (
            <Pressable
              onPress={() => {
                setSelectedTag(undefined);
                setIsModalOpen(true);
              }}
              hitSlop={8}
            >
              <Plus size={22} color={colors.textPrimary} />
            </Pressable>
          )}
        </View>
      </View>

      <View
        style={[
          styles.searchContainer,
          {
            backgroundColor: isDesktop ? colors.bg : colors.surface,
            borderColor: colors.border,
          },
        ]}
      >
        <Search size={18} color={colors.textSecondary} style={styles.searchIcon} />
        <TextInput
          style={[styles.searchInput, { color: colors.textPrimary }]}
          placeholder={t('tags.search')}
          placeholderTextColor={colors.textSecondary}
          value={searchQuery}
          onChangeText={setSearchQuery}
        />
      </View>

      <View style={styles.tagsList}>
        {tags.length === 0 ? (
          <View style={styles.emptyCardState}>
            <View style={[styles.emptyIconCircle, { backgroundColor: colors.bg, borderColor: colors.border }]}>
              <TagIcon size={24} color={colors.brand} />
            </View>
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
              <Plus size={16} color="#FFFFFF" />
              <Text style={styles.createPillText}>{t('tags.create')}</Text>
            </Pressable>
          </View>
        ) : filteredTags.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
            {t('tags.empty')}
          </Text>
        ) : null}
        {filteredTags.map((tag, idx) => {
          const stats = tagStats.get(tag.id) ?? { total: 0, count: 0 };
          return (
            <Pressable
              key={tag.id}
              onPress={() => {
                if (!effectiveEditing) {
                  setSelectedTag(tag);
                  setIsModalOpen(true);
                }
              }}
              style={({ pressed, hovered }: any) => [
                styles.tagRow,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth: idx < filteredTags.length - 1 ? 1 : 0,
                  opacity: pressed ? 0.7 : 1,
                  backgroundColor: hovered ? colors.bg : 'transparent',
                },
              ]}
            >
              <View style={styles.tagInfo}>
                <TagTrapezoid color={tag.color || '#E0E0E0'} size={18} />
                <View>
                  <Text style={[styles.tagName, { color: colors.textPrimary }]}>{tag.name}</Text>
                  <Text style={[styles.tagCount, { color: colors.textSecondary }]}>
                    {stats.count} {t('tags.tx_count')}
                  </Text>
                </View>
              </View>
              <View style={styles.tagActions}>
                {!effectiveEditing ? (
                  <Text style={[styles.tagAmount, { color: colors.textPrimary }]}>
                    {formatCurrency(stats.total, language)}
                  </Text>
                ) : (
                  <View style={styles.editActions}>
                    <Pressable
                      onPress={() => {
                        setSelectedTag(tag);
                        setIsModalOpen(true);
                      }}
                      style={styles.actionBtn}
                      hitSlop={8}
                    >
                      <Edit2 size={19} color={colors.textSecondary} />
                    </Pressable>
                    <Pressable
                      onPress={() => handleDeleteTag(tag.id)}
                      style={styles.actionBtn}
                      hitSlop={8}
                    >
                      <Trash2 size={19} color={colors.red} />
                    </Pressable>
                  </View>
                )}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  const summaryCard = (
    <View
      style={[
        styles.bentoCard,
        { backgroundColor: colors.surface, borderColor: colors.border, flex: 1 },
      ]}
    >
      <Text style={[styles.summaryHeader, { color: colors.textSecondary }]}>
        {t('tags.summary_title')}
      </Text>

      <View style={styles.summaryTopRow}>
        <View>
          <Text style={[styles.summaryLabel, { color: colors.textSecondary }]}>
            {t('tags.total_tagged')}
          </Text>
          <Text style={[styles.summaryTotal, { color: colors.textPrimary }]}>
            {formatCurrency(totalTagged, language)}
          </Text>
        </View>
        <View
          style={[
            styles.activeBadge,
            { backgroundColor: colors.bg, borderColor: colors.border },
          ]}
        >
          <Text style={[styles.activeBadgeText, { color: colors.textPrimary }]}>
            {tags.length} {t('tags.active_count').toLowerCase()}
          </Text>
        </View>
      </View>

      <View style={[styles.summaryDivider, { backgroundColor: colors.border }]} />

      <Text style={[styles.summarySubheader, { color: colors.textSecondary }]}>
        {t('tags.top_spending')}
      </Text>

      {topTags.length === 0 ? (
        <Text style={[styles.emptySummaryText, { color: colors.textSecondary }]}>
          {t('tags.summary_empty')}
        </Text>
      ) : (
        <View style={{ gap: 14, marginTop: 10 }}>
          {topTags.map(({ tag, total }) => {
            const ratio = totalTagged > 0 ? Math.max(0.04, total / totalTagged) : 0;
            return (
              <View key={tag.id} style={{ gap: 6 }}>
                <View style={styles.barHeaderRow}>
                  <View style={styles.barTagLeft}>
                    <TagTrapezoid color={tag.color || '#E0E0E0'} size={13} />
                    <Text style={[styles.barTagName, { color: colors.textPrimary }]}>
                      {tag.name}
                    </Text>
                  </View>
                  <Text style={[styles.barTagValue, { color: colors.textPrimary }]}>
                    {formatCurrency(total, language)}
                  </Text>
                </View>
                <View style={[styles.barTrack, { backgroundColor: colors.bg }]}>
                  <AnimatedProgressBar
                    percent={Math.round(ratio * 100)}
                    color={tag.color || colors.brand}
                    style={styles.barFill}
                  />
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {isDesktop ? (
        <View style={[styles.desktopTopBar, { borderBottomColor: colors.border }]}>
          <Text style={[styles.desktopPageTitle, { color: colors.textPrimary }]}>
            {t('tags.title').toLowerCase()}
          </Text>

          <View style={styles.monthSelector}>
            <Pressable onPress={() => changeMonth(-1)} hitSlop={10}>
              <ChevronLeft size={20} color={colors.textPrimary} />
            </Pressable>
            <View
              style={[
                styles.monthPill,
                { borderColor: colors.border, backgroundColor: colors.surface, overflow: 'hidden' },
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
                  {formatMonthShort(currentDate, language)}
                </Text>
              </FadeSlideIn>
            </View>
            <Pressable onPress={() => changeMonth(1)} hitSlop={10}>
              <ChevronRight size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Pressable
            onPress={() => {
              setSelectedTag(undefined);
              setIsModalOpen(true);
            }}
            style={({ pressed }) => [
              styles.createPillBtn,
              { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
            ]}
          >
            <Plus size={16} color="#FFFFFF" />
            <Text style={styles.createPillText}>{t('tags.create')}</Text>
          </Pressable>
        </View>
      ) : (
        <View
          style={[
            styles.header,
            { backgroundColor: colors.bg, borderBottomColor: colors.border },
          ]}
        >
          <Pressable onPress={() => setCurrentDate(new Date())} style={styles.todayContainer}>
            <TodayCalendarIcon />
          </Pressable>

          <View style={styles.monthSelector}>
            <Pressable onPress={() => changeMonth(-1)} hitSlop={10}>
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
            <Pressable onPress={() => changeMonth(1)} hitSlop={10}>
              <ChevronRight size={24} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Pressable onPress={() => router.push('/horizonte')} style={{ padding: 4 }} hitSlop={8}>
            <HorizonteGridButton
              balances={[-600, 2500, 1500, -100, 2500, 500, 2500, 1500, 500]}
            />
          </Pressable>
        </View>
      )}

      <ScrollView
        style={{ overflow: 'hidden' }}
        contentContainerStyle={isDesktop ? styles.bentoContainer : styles.content}
        keyboardShouldPersistTaps="handled"
      >
        <FadeSlideIn
          triggerKey={monthKey}
          offsetX={getDirectionOffset(monthDir)}
          offsetY={0}
          variant="scroll"
        >
          {isDesktop ? (
            <View style={styles.bentoGrid}>
              {tagListCard}
              {summaryCard}
            </View>
          ) : (
            tagListCard
          )}
        </FadeSlideIn>
      </ScrollView>

      <TagEditorModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSave={() => {}}
        tag={selectedTag}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  desktopTopBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  desktopPageTitle: { fontSize: 22, fontWeight: '700', minWidth: 110 },
  monthPill: {
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  monthPillText: { fontSize: 14, fontWeight: '600', minWidth: 64, textAlign: 'center' },
  createPillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
  },
  createPillText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  todayContainer: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  monthSelector: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  monthText: { fontSize: 21, fontWeight: '700', minWidth: 88, textAlign: 'center' },
  bentoContainer: {
    padding: 24,
    paddingBottom: 64,
    maxWidth: 1080,
    width: '100%',
    alignSelf: 'center',
  },
  bentoGrid: {
    flexDirection: 'row',
    gap: 24,
    alignItems: 'flex-start',
  },
  bentoCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 20,
  },
  subheader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingBottom: 14,
  },
  subheaderTitle: { fontSize: 20, fontWeight: 'bold' },
  actionButtons: { flexDirection: 'row', alignItems: 'center' },
  content: { padding: 20, paddingBottom: 100 },
  searchContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    marginBottom: 14,
  },
  searchIcon: { marginRight: 8 },
  searchInput: { flex: 1, paddingVertical: 11, fontSize: 15 },
  tagsList: { flexDirection: 'column' },
  emptyText: { textAlign: 'center', marginVertical: 28, fontSize: 15 },
  emptyCardState: {
    alignItems: 'center',
    paddingVertical: 28,
    paddingHorizontal: 16,
    gap: 10,
  },
  emptyIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 16, fontWeight: '700', textAlign: 'center' },
  emptyDesc: { fontSize: 13, textAlign: 'center', maxWidth: 280, lineHeight: 19 },
  tagRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 16,
    paddingHorizontal: 8,
    borderRadius: 8,
  },
  tagInfo: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  tagName: { fontSize: 16, fontWeight: '600' },
  tagCount: { fontSize: 12, marginTop: 2 },
  tagActions: { flexDirection: 'row', alignItems: 'center' },
  tagAmount: { fontSize: 16, fontWeight: 'bold' },
  editActions: { flexDirection: 'row', alignItems: 'center', gap: 12, marginLeft: 8 },
  actionBtn: { padding: 4 },
  summaryHeader: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 14,
  },
  summaryTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  summaryLabel: { fontSize: 13, marginBottom: 4 },
  summaryTotal: { fontSize: 26, fontWeight: '800' },
  activeBadge: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    borderWidth: 1,
  },
  activeBadgeText: { fontSize: 12, fontWeight: '600' },
  summaryDivider: { height: 1, marginVertical: 18 },
  summarySubheader: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  emptySummaryText: { fontSize: 14, marginTop: 12 },
  barHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  barTagLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  barTagName: { fontSize: 14, fontWeight: '600' },
  barTagValue: { fontSize: 14, fontWeight: '700' },
  barTrack: { height: 8, borderRadius: 4, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 4 },
});
