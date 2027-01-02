import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeSyntheticEvent,
  type TextInputKeyPressEventData,
} from 'react-native';
import { Check, MessageSquare, Pencil, Plus, Search, Trash2, X } from 'lucide-react-native';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { useAppTheme } from '../../styles/theme';
import { usePrivacy } from '../../context/PrivacyContext';
import { useLanguage } from '../../context/LanguageContext';
import { interpolate } from '../../utils/interpolate';
import { compositeHex, ensureBadgeTextTone, getContrastRatio } from '../../utils/color';
import {
  buildChatHistoryRowSummary,
  filterChatHistoryRows,
  groupChatHistoryByRecency,
  maskChatMoneyText,
  resolveChatHistoryRename,
  type ChatConversationSummaryInput,
  type ChatRecencyBucket,
} from '../../utils/aiChatHistoryUi';

export interface AiChatHistorySheetProps {
  visible: boolean;
  onClose: () => void;
  conversations: readonly ChatConversationSummaryInput[];
  activeConversationId: string | null;
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onRenameConversation: (id: string, nextTitle: string) => void;
  onDeleteConversation: (id: string) => void;
}

const BUCKET_LABEL_KEYS: Record<ChatRecencyBucket, string> = {
  today: 'aiChatHist.bucket_today',
  yesterday: 'aiChatHist.bucket_yesterday',
  last7d: 'aiChatHist.bucket_last7d',
  older: 'aiChatHist.bucket_older',
};

export const AiChatHistorySheet: React.FC<AiChatHistorySheetProps> = ({
  visible,
  onClose,
  conversations,
  activeConversationId,
  onSelectConversation,
  onNewConversation,
  onRenameConversation,
  onDeleteConversation,
}) => {
  const { colors, isDark } = useAppTheme();
  const { hideBalances } = usePrivacy();
  const { t } = useLanguage();

  const [prevVisible, setPrevVisible] = useState(visible);
  const [prevHideBalances, setPrevHideBalances] = useState(hideBalances);
  const [searchQuery, setSearchQuery] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [renameStartedMasked, setRenameStartedMasked] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const renameSubmittedIdRef = useRef<string | null>(null);
  const deleteSubmittedIdRef = useRef<string | null>(null);

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (!visible) {
      setSearchQuery('');
      setRenamingId(null);
      setRenameDraft('');
      setRenameStartedMasked(false);
      setConfirmDeleteId(null);
    }
  }

  if (hideBalances !== prevHideBalances) {
    setPrevHideBalances(hideBalances);
    if (renamingId !== null) {
      setRenamingId(null);
      setRenameDraft('');
      setRenameStartedMasked(false);
    }
  }

  const fallbackTitle = t('aiChatHist.untitled');

  const rawById = useMemo(() => {
    const map = new Map<string, ChatConversationSummaryInput>();
    for (const conv of conversations) {
      if (!conv.deletedAt) {
        map.set(conv.id, conv);
      }
    }
    return map;
  }, [conversations]);

  if (renamingId !== null && !rawById.has(renamingId)) {
    setRenamingId(null);
    setRenameDraft('');
    setRenameStartedMasked(false);
  }

  if (confirmDeleteId !== null && !rawById.has(confirmDeleteId)) {
    setConfirmDeleteId(null);
  }

  useEffect(() => {
    if (!visible || renamingId === null) {
      renameSubmittedIdRef.current = null;
    }
  }, [visible, renamingId]);

  useEffect(() => {
    if (!visible || confirmDeleteId === null) {
      deleteSubmittedIdRef.current = null;
    }
  }, [visible, confirmDeleteId]);

  useEffect(() => {
    if (Platform.OS !== 'web' || !visible) return;
    if (renamingId === null && confirmDeleteId === null) return;
    if (typeof window === 'undefined') return;

    const onCaptureKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (renamingId !== null) {
        setRenamingId(null);
        setRenameDraft('');
        setRenameStartedMasked(false);
      } else if (confirmDeleteId !== null) {
        setConfirmDeleteId(null);
      }
    };

    window.addEventListener('keydown', onCaptureKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onCaptureKeyDown, true);
    };
  }, [visible, renamingId, confirmDeleteId]);

  const allRows = useMemo(() => {
    const activeConvs = conversations.filter((conv) => !conv.deletedAt);
    return activeConvs.map((conv) =>
      buildChatHistoryRowSummary(conv, { hideBalances, fallbackTitle }),
    );
  }, [conversations, hideBalances, fallbackTitle]);

  const groupedSections = useMemo(() => {
    const filtered = filterChatHistoryRows(allRows, searchQuery, { hideBalances });
    return groupChatHistoryByRecency(filtered);
  }, [allRows, searchQuery, hideBalances]);

  const tokens = useMemo(() => {
    const newChatBg = compositeHex(colors.brand, colors.bg, isDark ? 0.18 : 0.12);
    const newChatText = ensureBadgeTextTone(colors.brandText, newChatBg, isDark);
    const activeRowBg = compositeHex(colors.brand, colors.bg, isDark ? 0.12 : 0.06);
    const activeBadgeBg = compositeHex(colors.brand, colors.bg, isDark ? 0.22 : 0.14);
    const activeBadgeText = ensureBadgeTextTone(colors.brandText, activeBadgeBg, isDark);
    const dangerBase = isDark ? colors.redDark : colors.red;
    const dangerBg = compositeHex(dangerBase, colors.bg, isDark ? 0.18 : 0.09);
    const dangerFill = dangerBase;
    const dangerOnFillLighten =
      getContrastRatio('#000000', dangerFill) < getContrastRatio('#FFFFFF', dangerFill);
    const dangerOnFill = ensureBadgeTextTone(
      dangerOnFillLighten ? '#FFFFFF' : '#181012',
      dangerFill,
      dangerOnFillLighten,
    );
    const saveOnFillLighten =
      getContrastRatio('#000000', colors.brand) < getContrastRatio('#FFFFFF', colors.brand);
    const saveOnFill = ensureBadgeTextTone(colors.brandOn, colors.brand, saveOnFillLighten);

    return {
      newChatBg,
      newChatText,
      activeRowBg,
      activeBadgeBg,
      activeBadgeText,
      dangerBase,
      dangerBg,
      dangerFill,
      dangerOnFill,
      saveOnFill,
    };
  }, [colors, isDark]);

  const handleStartRename = (id: string, displayTitle: string) => {
    setConfirmDeleteId(null);
    deleteSubmittedIdRef.current = null;
    renameSubmittedIdRef.current = null;
    setRenamingId(id);
    // Keep rename input masked when Privacy Mode is active so hidden values never leak.
    const maskedDraft = maskChatMoneyText(displayTitle, hideBalances);
    setRenameDraft(maskedDraft);
    const original = rawById.get(id);
    const originalDisplay = original ? original.title.trim() || fallbackTitle : displayTitle;
    setRenameStartedMasked(hideBalances && maskChatMoneyText(originalDisplay, true) !== originalDisplay);
  };

  const handleCancelRename = () => {
    setRenamingId(null);
    setRenameDraft('');
    setRenameStartedMasked(false);
  };

  const handleSaveRename = (id: string) => {
    if (renamingId !== id || renameSubmittedIdRef.current === id) return;
    const original = rawById.get(id);
    if (!original) {
      handleCancelRename();
      return;
    }
    const resolution = resolveChatHistoryRename({
      draft: renameDraft,
      originalTitle: original.title,
      fallbackTitle,
      hideBalances,
      startedMasked: renameStartedMasked,
    });
    if (resolution.kind === 'ignore') return;
    if (resolution.kind === 'cancel') {
      handleCancelRename();
      return;
    }
    renameSubmittedIdRef.current = id;
    setRenamingId(null);
    setRenameDraft('');
    setRenameStartedMasked(false);
    onRenameConversation(id, resolution.title);
  };

  const handleRenameKeyPress = (
    id: string,
    event: NativeSyntheticEvent<TextInputKeyPressEventData>,
  ) => {
    if (Platform.OS === 'web' && event.nativeEvent.key === 'Escape') {
      event.preventDefault?.();
      event.stopPropagation?.();
      handleCancelRename();
    } else if (event.nativeEvent.key === 'Escape') {
      handleCancelRename();
    } else if (Platform.OS === 'web' && event.nativeEvent.key === 'Enter') {
      event.preventDefault?.();
      handleSaveRename(id);
    }
  };

  const handleRequestDelete = (id: string) => {
    setRenamingId(null);
    setRenameDraft('');
    setRenameStartedMasked(false);
    deleteSubmittedIdRef.current = null;
    setConfirmDeleteId(id);
  };

  const handleCancelDelete = () => {
    setConfirmDeleteId(null);
  };

  const handleConfirmDelete = (id: string) => {
    if (confirmDeleteId !== id || deleteSubmittedIdRef.current === id) return;
    deleteSubmittedIdRef.current = id;
    setConfirmDeleteId(null);
    onDeleteConversation(id);
  };

  const handleNewChat = () => {
    setRenamingId(null);
    setRenameDraft('');
    setRenameStartedMasked(false);
    setConfirmDeleteId(null);
    onNewConversation();
  };

  const renderMessageCount = (count: number) =>
    count === 1
      ? t('aiChatHist.msg_count_one')
      : interpolate(t('aiChatHist.msg_count_many'), { count });

  return (
    <ResponsiveModal
      visible={visible}
      onClose={onClose}
      maxWidth={520}
      maxHeight="86%"
      sheetStyle={[styles.sheet, { backgroundColor: colors.bg }]}
    >
      <View style={styles.header}>
        <Text
          style={[styles.title, { color: colors.textPrimary }]}
          numberOfLines={1}
          accessibilityRole="header"
        >
          {t('aiChatHist.title')}
        </Text>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={({ pressed }) => [
            styles.iconButton,
            { backgroundColor: pressed ? colors.surface : 'transparent' },
          ]}
        >
          <X size={20} color={colors.textSecondary} />
        </Pressable>
      </View>

      <View style={styles.controls}>
        <Pressable
          onPress={handleNewChat}
          accessibilityRole="button"
          accessibilityLabel={t('aiChatHist.new_chat')}
          style={({ pressed }) => [
            styles.newChatButton,
            {
              backgroundColor: tokens.newChatBg,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <Plus size={18} color={tokens.newChatText} />
          <Text style={[styles.newChatLabel, { color: tokens.newChatText }]} numberOfLines={1}>
            {t('aiChatHist.new_chat')}
          </Text>
        </Pressable>

        {allRows.length > 0 && (
          <View style={[styles.searchBox, { backgroundColor: colors.surface }]}>
            <Search size={17} color={colors.textMuted} style={styles.searchIcon} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={t('aiChatHist.search_placeholder')}
              placeholderTextColor={colors.textMuted}
              returnKeyType="search"
              autoCorrect={false}
              accessibilityLabel={t('aiChatHist.search_placeholder')}
              style={[styles.searchInput, { color: colors.textPrimary }]}
            />
            {searchQuery.length > 0 && (
              <Pressable
                onPress={() => setSearchQuery('')}
                accessibilityRole="button"
                accessibilityLabel={t('search.clear')}
                style={({ pressed }) => [
                  styles.clearSearchButton,
                  { opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <X size={16} color={colors.textSecondary} />
              </Pressable>
            )}
          </View>
        )}
      </View>

      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {allRows.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={[styles.emptyIconWrap, { backgroundColor: colors.surface }]}>
              <MessageSquare size={24} color={colors.textMuted} />
            </View>
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('aiChatHist.empty_title')}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('aiChatHist.empty_body')}
            </Text>
          </View>
        ) : groupedSections.length === 0 ? (
          <View style={styles.emptyState}>
            <View style={[styles.emptyIconWrap, { backgroundColor: colors.surface }]}>
              <Search size={22} color={colors.textMuted} />
            </View>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('aiChatHist.no_results')}
            </Text>
          </View>
        ) : (
          groupedSections.map((section) => {
            const bucketLabel = t(BUCKET_LABEL_KEYS[section.bucket]);
            return (
              <View key={section.bucket} style={styles.section}>
                <Text style={[styles.sectionHeader, { color: colors.textMuted }]}>
                  {bucketLabel}
                </Text>
                <View style={[styles.sectionList, { borderColor: colors.border }]}>
                  {section.items.map((row, index) => {
                    const isActive = row.id === activeConversationId;
                    const isRenaming = renamingId === row.id;
                    const isConfirmingDelete = confirmDeleteId === row.id;
                    const isLast = index === section.items.length - 1;
                    const safeTitle = maskChatMoneyText(row.title || fallbackTitle, hideBalances);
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

                    return (
                      <View
                        key={row.id}
                        style={[
                          styles.rowWrap,
                          !isLast && {
                            borderBottomWidth: StyleSheet.hairlineWidth,
                            borderBottomColor: colors.border,
                          },
                          isActive && !isConfirmingDelete && { backgroundColor: tokens.activeRowBg },
                        ]}
                      >
                        {isConfirmingDelete ? (
                          <View
                            style={[styles.confirmBox, { backgroundColor: tokens.dangerBg }]}
                            accessibilityRole="alert"
                          >
                            <Text style={[styles.confirmLabel, { color: colors.textPrimary }]}>
                              {interpolate(t('aiChatHist.delete_confirm_label'), {
                                title: safeTitle,
                              })}
                            </Text>
                            <View style={styles.inlineActions}>
                              <Pressable
                                onPress={handleCancelDelete}
                                accessibilityRole="button"
                                accessibilityLabel={t('aiChatHist.delete_cancel_cta')}
                                style={({ pressed }) => [
                                  styles.inlineButton,
                                  {
                                    backgroundColor: colors.surface,
                                    opacity: pressed ? 0.8 : 1,
                                  },
                                ]}
                              >
                                <Text style={[styles.inlineButtonText, { color: colors.textPrimary }]}>
                                  {t('aiChatHist.delete_cancel_cta')}
                                </Text>
                              </Pressable>
                              <Pressable
                                onPress={() => handleConfirmDelete(row.id)}
                                accessibilityRole="button"
                                accessibilityLabel={interpolate(t('aiChatHist.delete_a11y'), {
                                  title: safeTitle,
                                })}
                                style={({ pressed }) => [
                                  styles.inlineButton,
                                  {
                                    backgroundColor: tokens.dangerFill,
                                    opacity: pressed ? 0.85 : 1,
                                  },
                                ]}
                              >
                                <Trash2 size={15} color={tokens.dangerOnFill} />
                                <Text style={[styles.inlineButtonText, { color: tokens.dangerOnFill }]}>
                                  {t('aiChatHist.delete_confirm_cta')}
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : isRenaming ? (
                          <View style={styles.renameBox}>
                            <TextInput
                              value={renameDraft}
                              onChangeText={setRenameDraft}
                              placeholder={t('aiChatHist.rename_placeholder')}
                              placeholderTextColor={colors.textMuted}
                              autoFocus
                              returnKeyType="done"
                              onSubmitEditing={() => handleSaveRename(row.id)}
                              onKeyPress={(event) => handleRenameKeyPress(row.id, event)}
                              accessibilityLabel={t('aiChatHist.rename_placeholder')}
                              style={[
                                styles.renameInput,
                                {
                                  backgroundColor: colors.surface,
                                  color: colors.textPrimary,
                                  borderColor: colors.border,
                                },
                              ]}
                            />
                            <View style={styles.inlineActions}>
                              <Pressable
                                onPress={handleCancelRename}
                                accessibilityRole="button"
                                accessibilityLabel={t('aiChatHist.rename_cancel')}
                                style={({ pressed }) => [
                                  styles.inlineButton,
                                  {
                                    backgroundColor: colors.surface,
                                    opacity: pressed ? 0.8 : 1,
                                  },
                                ]}
                              >
                                <X size={15} color={colors.textSecondary} />
                                <Text style={[styles.inlineButtonText, { color: colors.textPrimary }]}>
                                  {t('aiChatHist.rename_cancel')}
                                </Text>
                              </Pressable>
                              <Pressable
                                onPress={() => handleSaveRename(row.id)}
                                disabled={!renameDraft.trim()}
                                accessibilityRole="button"
                                accessibilityState={{ disabled: !renameDraft.trim() }}
                                accessibilityLabel={t('aiChatHist.rename_save')}
                                style={({ pressed }) => [
                                  styles.inlineButton,
                                  {
                                    backgroundColor: colors.brand,
                                    opacity: !renameDraft.trim() ? 0.45 : pressed ? 0.85 : 1,
                                  },
                                ]}
                              >
                                <Check size={15} color={tokens.saveOnFill} />
                                <Text style={[styles.inlineButtonText, { color: tokens.saveOnFill }]}>
                                  {t('aiChatHist.rename_save')}
                                </Text>
                              </Pressable>
                            </View>
                          </View>
                        ) : (
                          <View style={styles.rowContent}>
                            <Pressable
                              onPress={() => onSelectConversation(row.id)}
                              accessibilityRole="button"
                              accessibilityState={{ selected: isActive }}
                              accessibilityLabel={rowA11yLabel}
                              style={({ pressed }) => [
                                styles.rowMain,
                                { opacity: pressed ? 0.72 : 1 },
                              ]}
                            >
                              <View style={styles.rowTitleLine}>
                                <Text
                                  style={[
                                    styles.rowTitle,
                                    {
                                      color: colors.textPrimary,
                                      fontWeight: isActive ? '700' : '600',
                                    },
                                  ]}
                                  numberOfLines={1}
                                >
                                  {safeTitle}
                                </Text>
                                {isActive && (
                                  <View
                                    style={[
                                      styles.activeBadge,
                                      { backgroundColor: tokens.activeBadgeBg },
                                    ]}
                                  >
                                    <Text
                                      style={[
                                        styles.activeBadgeText,
                                        { color: tokens.activeBadgeText },
                                      ]}
                                      numberOfLines={1}
                                    >
                                      {t('aiChatHist.active_badge')}
                                    </Text>
                                  </View>
                                )}
                              </View>
                              {safePreview.length > 0 && (
                                <Text
                                  style={[styles.rowPreview, { color: colors.textSecondary }]}
                                  numberOfLines={1}
                                >
                                  {safePreview}
                                </Text>
                              )}
                              <Text style={[styles.rowMeta, { color: colors.textMuted }]}>
                                {renderMessageCount(row.messageCount)}
                              </Text>
                            </Pressable>

                            <View style={styles.rowActions}>
                              <Pressable
                                onPress={() => handleStartRename(row.id, safeTitle)}
                                accessibilityRole="button"
                                accessibilityLabel={interpolate(t('aiChatHist.rename_a11y'), {
                                  title: safeTitle,
                                })}
                                style={({ pressed }) => [
                                  styles.actionButton,
                                  { backgroundColor: pressed ? colors.surface : 'transparent' },
                                ]}
                              >
                                <Pencil size={16} color={colors.textSecondary} />
                              </Pressable>
                              <Pressable
                                onPress={() => handleRequestDelete(row.id)}
                                accessibilityRole="button"
                                accessibilityLabel={interpolate(t('aiChatHist.delete_a11y'), {
                                  title: safeTitle,
                                })}
                                style={({ pressed }) => [
                                  styles.actionButton,
                                  { backgroundColor: pressed ? tokens.dangerBg : 'transparent' },
                                ]}
                              >
                                <Trash2 size={16} color={tokens.dangerBase} />
                              </Pressable>
                            </View>
                          </View>
                        )}
                      </View>
                    );
                  })}
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  sheet: {
    paddingHorizontal: 16,
    paddingTop: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 44,
    paddingBottom: 6,
  },
  title: {
    flex: 1,
    minWidth: 0,
    fontSize: 18,
    fontWeight: '700',
  },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  controls: {
    gap: 10,
    paddingBottom: 12,
  },
  newChatButton: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  newChatLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  searchBox: {
    minHeight: 44,
    borderRadius: 10,
    paddingLeft: 12,
    paddingRight: 4,
    flexDirection: 'row',
    alignItems: 'center',
  },
  searchIcon: {
    marginRight: 8,
    flexShrink: 0,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    fontSize: 14,
    paddingVertical: 8,
  },
  clearSearchButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  list: {
    flexShrink: 1,
  },
  listContent: {
    paddingBottom: 12,
    gap: 14,
  },
  section: {
    gap: 6,
  },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 4,
  },
  sectionList: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  rowWrap: {
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  rowContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 6,
    gap: 2,
  },
  rowTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minWidth: 0,
  },
  rowTitle: {
    flexShrink: 1,
    fontSize: 15,
    lineHeight: 20,
  },
  activeBadge: {
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 0,
  },
  activeBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  rowPreview: {
    fontSize: 13,
    lineHeight: 18,
  },
  rowMeta: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  rowActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
  },
  actionButton: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  renameBox: {
    paddingVertical: 6,
    gap: 8,
  },
  renameInput: {
    minHeight: 44,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 14,
  },
  confirmBox: {
    borderRadius: 10,
    padding: 12,
    marginVertical: 4,
    gap: 10,
  },
  confirmLabel: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  inlineActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 8,
  },
  inlineButton: {
    minHeight: 44,
    minWidth: 44,
    borderRadius: 8,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  inlineButtonText: {
    fontSize: 13,
    fontWeight: '600',
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
    paddingHorizontal: 16,
    gap: 8,
  },
  emptyIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyBody: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
  },
});
