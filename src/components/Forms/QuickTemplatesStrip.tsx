import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpLeft,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react-native';
import { setConfigValue, useConfigValue, type Transaction } from '../../db/db';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { createQuickTransaction, softDeleteActiveTransactions } from '../../hooks/useTransaction';
import { useAppTheme } from '../../styles/theme';
import { interpolate } from '../../utils/interpolate';
import {
  QUICK_TEMPLATES_CONFIG_KEY,
  moveQuickTemplate,
  parseQuickTemplatesConfig,
  removeQuickTemplate,
  resolveTemplateForInsert,
  serializeQuickTemplatesConfig,
  type QuickTemplate,
} from '../../utils/quickTemplates';
import { AppIcon, type AppIconName } from '../AppIcon';
import { appAlert } from '../ui/AppAlertHost';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { showToast } from '../ui/ToastHost';

const TYPE_ICON_MAP: Record<Transaction['type'], AppIconName> = {
  income: 'entradas',
  expense: 'saidas',
  daily: 'diario',
  savings: 'economia',
  credit: 'cartao',
};

export interface QuickTemplatesManagePanelProps {
  focusedTemplateId?: string | null;
  onClose: () => void;
  onPrefillTemplate: (template: QuickTemplate) => void;
}

export const QuickTemplatesManagePanel: React.FC<QuickTemplatesManagePanelProps> = ({
  focusedTemplateId = null,
  onClose,
  onPrefillTemplate,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { tags, creditCards } = useFinanceData();

  const rawConfig = useConfigValue(QUICK_TEMPLATES_CONFIG_KEY, '');
  const templates = useMemo(() => parseQuickTemplatesConfig(rawConfig), [rawConfig]);

  const templatesRef = useRef<QuickTemplate[]>(templates);
  useEffect(() => {
    templatesRef.current = templates;
  }, [templates]);

  const tagNameById = useMemo(() => new Map(tags.map((tg) => [tg.id, tg.name])), [tags]);
  const cardNameById = useMemo(() => new Map(creditCards.map((c) => [c.id, c.name])), [creditCards]);

  const mutatingRef = useRef(false);

  const persistTemplates = useCallback(
    async (nextList: QuickTemplate[]): Promise<boolean> => {
      if (mutatingRef.current) return false;
      mutatingRef.current = true;
      const prev = templatesRef.current;
      templatesRef.current = nextList;
      try {
        await setConfigValue(QUICK_TEMPLATES_CONFIG_KEY, serializeQuickTemplatesConfig(nextList));
        return true;
      } catch (err) {
        templatesRef.current = prev;
        appAlert(t('common.error'), err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        mutatingRef.current = false;
      }
    },
    [t],
  );

  const handleMove = useCallback(
    async (id: string, direction: 'up' | 'down') => {
      if (mutatingRef.current) return;
      const current = templatesRef.current;
      const next = moveQuickTemplate(current, id, direction);
      if (next === current) return;
      await persistTemplates(next);
    },
    [persistTemplates],
  );

  const handleRemove = useCallback(
    async (id: string) => {
      if (mutatingRef.current) return;
      const next = removeQuickTemplate(templatesRef.current, id);
      const ok = await persistTemplates(next);
      if (!ok) return;
      showToast({ message: t('quick_tpl.toast_removed') });
      if (next.length === 0) {
        onClose();
      }
    },
    [persistTemplates, t, onClose],
  );

  const handlePrefill = useCallback(
    (tpl: QuickTemplate) => {
      onClose();
      onPrefillTemplate(tpl);
    },
    [onClose, onPrefillTemplate],
  );

  const dangerColor = isDark ? colors.redDark : colors.red;

  return (
    <>
      <View style={[styles.modalHeader, { borderBottomColor: colors.border }]}>
        <View style={styles.modalHeaderText}>
          <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
            {t('quick_tpl.manage_title')}
          </Text>
          <Text style={[styles.modalSubtitle, { color: colors.textMuted }]}>
            {t('quick_tpl.manage_subtitle')}
          </Text>
        </View>
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={({ pressed }) => [styles.modalCloseBtn, { opacity: pressed ? 0.7 : 1 }]}
        >
          <X size={20} color={colors.textPrimary} />
        </Pressable>
      </View>

      <ScrollView
        style={styles.modalScroll}
        contentContainerStyle={styles.modalBody}
        keyboardShouldPersistTaps="handled"
      >
        {templates.length === 0 ? (
          <Text style={[styles.emptyText, { color: colors.textMuted }]}>
            {t('quick_tpl.empty')}
          </Text>
        ) : (
          templates.map((tpl, index) => {
            const isFirst = index === 0;
            const isLast = index === templates.length - 1;
            const isFocused = focusedTemplateId === tpl.id;
            const tagName = tpl.tagId ? tagNameById.get(tpl.tagId) : undefined;
            const cardName =
              tpl.type === 'credit' && tpl.cardId ? cardNameById.get(tpl.cardId) : undefined;
            const metaParts = [formatMoney(tpl.amount, language), tagName, cardName].filter(
              Boolean,
            );

            return (
              <View
                key={tpl.id}
                style={[
                  styles.manageRow,
                  {
                    backgroundColor: isFocused ? colors.brandSoft : colors.surface,
                    borderColor: isFocused ? colors.brandText : colors.border,
                  },
                ]}
              >
                <View style={styles.manageRowInfo}>
                  <AppIcon name={TYPE_ICON_MAP[tpl.type]} size={18} />
                  <View style={styles.manageRowLabels}>
                    <Text
                      numberOfLines={1}
                      style={[styles.manageRowTitle, { color: colors.textPrimary }]}
                    >
                      {tpl.description}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[styles.manageRowMeta, { color: colors.textSecondary }]}
                    >
                      {metaParts.join(' · ')}
                    </Text>
                  </View>
                </View>

                <View style={styles.manageActions}>
                  <Pressable
                    onPress={() => handlePrefill(tpl)}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('quick_tpl.prefill_a11y'), {
                      description: tpl.description,
                    })}
                    style={({ pressed }) => [
                      styles.prefillBtn,
                      {
                        backgroundColor: colors.cardBg,
                        borderColor: colors.border,
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <ArrowUpLeft size={14} color={colors.textPrimary} />
                    <Text
                      numberOfLines={1}
                      style={[styles.prefillText, { color: colors.textPrimary }]}
                    >
                      {t('quick_tpl.prefill')}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      void handleMove(tpl.id, 'up');
                    }}
                    disabled={isFirst}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: isFirst }}
                    accessibilityLabel={interpolate(t('quick_tpl.move_up_a11y'), {
                      description: tpl.description,
                    })}
                    style={({ pressed }) => [
                      styles.actionIconBtn,
                      {
                        borderColor: colors.border,
                        backgroundColor: colors.cardBg,
                        opacity: isFirst ? 0.35 : pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <ArrowUp size={15} color={colors.textPrimary} />
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      void handleMove(tpl.id, 'down');
                    }}
                    disabled={isLast}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: isLast }}
                    accessibilityLabel={interpolate(t('quick_tpl.move_down_a11y'), {
                      description: tpl.description,
                    })}
                    style={({ pressed }) => [
                      styles.actionIconBtn,
                      {
                        borderColor: colors.border,
                        backgroundColor: colors.cardBg,
                        opacity: isLast ? 0.35 : pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <ArrowDown size={15} color={colors.textPrimary} />
                  </Pressable>

                  <Pressable
                    onPress={() => {
                      void handleRemove(tpl.id);
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('quick_tpl.remove_a11y'), {
                      description: tpl.description,
                    })}
                    style={({ pressed }) => [
                      styles.actionIconBtn,
                      {
                        borderColor: colors.border,
                        backgroundColor: colors.cardBg,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Trash2 size={15} color={dangerColor} />
                  </Pressable>
                </View>
              </View>
            );
          })
        )}
      </ScrollView>
    </>
  );
};

export interface QuickTemplatesStripProps {
  dateYmd: string;
  active?: boolean;
  parentBusyRef?: React.MutableRefObject<boolean>;
  onQuickLogged?: () => void;
  onPrefillTemplate: (template: QuickTemplate) => void;
  onOpenManage?: (focusId?: string) => void;
}

export const QuickTemplatesStrip: React.FC<QuickTemplatesStripProps> = ({
  dateYmd,
  active = true,
  parentBusyRef,
  onQuickLogged,
  onPrefillTemplate,
  onOpenManage,
}) => {
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { tags, creditCards } = useFinanceData();

  const rawConfig = useConfigValue(QUICK_TEMPLATES_CONFIG_KEY, '');
  const templates = useMemo(() => parseQuickTemplatesConfig(rawConfig), [rawConfig]);

  const validTagIds = useMemo(() => new Set(tags.map((tg) => tg.id)), [tags]);
  const validCardIds = useMemo(() => new Set(creditCards.map((c) => c.id)), [creditCards]);

  const busyRef = useRef(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [focusedTemplateId, setFocusedTemplateId] = useState<string | null>(null);

  const openManageModal = useCallback(
    (focusId?: string) => {
      if (!active) return;
      if (onOpenManage) {
        onOpenManage(focusId);
        return;
      }
      setFocusedTemplateId(focusId ?? null);
      setManageOpen(true);
    },
    [active, onOpenManage],
  );

  const closeManageModal = useCallback(() => {
    setManageOpen(false);
    setFocusedTemplateId(null);
  }, []);

  const handleChipPress = useCallback(
    async (tpl: QuickTemplate) => {
      if (!active || busyRef.current || parentBusyRef?.current) return;
      const input = resolveTemplateForInsert(tpl, validTagIds, validCardIds, dateYmd);
      if (!input) {
        appAlert(t('common.error'), t('tx.save_error'));
        return;
      }

      busyRef.current = true;
      if (parentBusyRef) {
        parentBusyRef.current = true;
      }
      try {
        const createdIds = await createQuickTransaction(input);
        onQuickLogged?.();
        const formattedAmount = formatMoney(input.amount, language);
        showToast({
          message: interpolate(t('toast.quick_added'), {
            description: input.description,
            amount: formattedAmount,
          }),
          durationMs: 5000,
          ...(createdIds.length > 0
            ? {
                actionLabel: t('toast.undo'),
                onAction: () => {
                  void softDeleteActiveTransactions(createdIds).catch((err) => {
                    console.error('Failed to undo quick template entry:', err);
                    appAlert(t('common.error'), t('tx.delete_error'));
                  });
                },
              }
            : {}),
        });
      } catch (err) {
        appAlert(t('common.error'), err instanceof Error ? err.message : t('tx.save_error'));
      } finally {
        busyRef.current = false;
        if (parentBusyRef) {
          parentBusyRef.current = false;
        }
      }
    },
    [active, parentBusyRef, validTagIds, validCardIds, dateYmd, onQuickLogged, formatMoney, language, t],
  );

  if (templates.length === 0 && (Boolean(onOpenManage) || !manageOpen)) {
    return onOpenManage ? null : (
      <ResponsiveModal
        visible={manageOpen}
        onClose={closeManageModal}
        maxWidth={460}
        maxHeight="78%"
      >
        <QuickTemplatesManagePanel
          focusedTemplateId={focusedTemplateId}
          onClose={closeManageModal}
          onPrefillTemplate={onPrefillTemplate}
        />
      </ResponsiveModal>
    );
  }

  return (
    <>
      {templates.length > 0 && (
        <View style={styles.section}>
          <Text style={[styles.sectionLabel, { color: colors.textMuted }]}>
            {t('quick_tpl.section_title')}
          </Text>
          <View style={styles.stripRow}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.scrollContent}
              style={styles.scroll}
              keyboardShouldPersistTaps="handled"
            >
              {templates.map((tpl) => {
                const formattedAmount = formatMoney(tpl.amount, language);
                return (
                  <Pressable
                    key={tpl.id}
                    onPress={() => {
                      void handleChipPress(tpl);
                    }}
                    onLongPress={() => openManageModal(tpl.id)}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('quick_tpl.chip_a11y'), {
                      description: tpl.description,
                      amount: formattedAmount,
                    })}
                    style={({ pressed }) => [
                      styles.chip,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <AppIcon name={TYPE_ICON_MAP[tpl.type]} size={15} />
                    <Text
                      numberOfLines={1}
                      style={[styles.chipDesc, { color: colors.textPrimary }]}
                    >
                      {tpl.description}
                    </Text>
                    <Text
                      numberOfLines={1}
                      style={[styles.chipAmount, { color: colors.textSecondary }]}
                    >
                      {formattedAmount}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>

            <Pressable
              onPress={() => openManageModal()}
              accessibilityRole="button"
              accessibilityLabel={t('quick_tpl.manage_btn_a11y')}
              style={({ pressed }) => [
                styles.manageBtn,
                {
                  backgroundColor: colors.surface,
                  borderColor: colors.border,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <SlidersHorizontal size={16} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
      )}

      {!onOpenManage && (
        <ResponsiveModal
          visible={manageOpen}
          onClose={closeManageModal}
          maxWidth={460}
          maxHeight="78%"
        >
          <QuickTemplatesManagePanel
            focusedTemplateId={focusedTemplateId}
            onClose={closeManageModal}
            onPrefillTemplate={onPrefillTemplate}
          />
        </ResponsiveModal>
      )}
    </>
  );
};

const styles = StyleSheet.create({
  section: {
    gap: 6,
    marginBottom: 10,
    width: '100%',
    minWidth: 0,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  stripRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    minWidth: 0,
  },
  scroll: {
    flex: 1,
    minWidth: 0,
  },
  scrollContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    maxWidth: 220,
  },
  chipDesc: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  chipAmount: {
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 0,
    fontVariant: ['tabular-nums'],
  },
  manageBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    flexShrink: 0,
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  modalHeaderText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  modalSubtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  modalCloseBtn: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -8,
    marginTop: -6,
  },
  modalScroll: {
    flexShrink: 1,
    minHeight: 0,
  },
  modalBody: {
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 10,
  },
  emptyText: {
    fontSize: 14,
    textAlign: 'center',
    paddingVertical: 20,
  },
  manageRow: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
    gap: 10,
  },
  manageRowInfo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  manageRowLabels: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  manageRowTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  manageRowMeta: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  manageActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  prefillBtn: {
    flex: 1,
    minWidth: 96,
    minHeight: 44,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  prefillText: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  actionIconBtn: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
