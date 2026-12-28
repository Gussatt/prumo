import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  AlertTriangle,
  Check,
  CreditCard as CardIcon,
  FileUp,
  Sparkles,
  Tag as TagIcon,
  X,
} from 'lucide-react-native';
import type { Transaction } from '../../db/db';
import { useAuth } from '../../context/AuthContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { softDeleteTransactions } from '../../hooks/useTransaction';
import { commitBankImport, loadImportedStatementRefs } from '../../services/bankImportCommit';
import { useAppTheme } from '../../styles/theme';
import {
  BankImportError,
  buildBankImportPreview,
  decodeBankStatementBytes,
  parseBankStatement,
  summarizeBankImportPreview,
  type BankImportPreviewItem,
  type BankStatementParseResult,
} from '../../utils/bankImport';
import { hexToRgba } from '../../utils/color';
import { interpolate } from '../../utils/interpolate';
import { AppIcon, type AppIconName } from '../AppIcon';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { showToast } from '../ui/ToastHost';

interface BankImportModalProps {
  visible: boolean;
  onClose: () => void;
}

type PreviewFilter = 'all' | 'new' | 'duplicates';
type ExpandedRowControl = { key: string; mode: 'type' | 'tag' } | null;

const ALL_TX_TYPES: Transaction['type'][] = ['income', 'expense', 'daily', 'savings', 'credit'];
const BATCH_OUTFLOW_TYPES: Transaction['type'][] = ['daily', 'expense', 'credit'];

const TYPE_TO_ICON: Record<Transaction['type'], AppIconName> = {
  income: 'entradas',
  expense: 'saidas',
  daily: 'diario',
  savings: 'economia',
  credit: 'cartao',
};

const TYPE_LABEL_KEY: Record<Transaction['type'], string> = {
  income: 'type.income',
  expense: 'type.expense',
  daily: 'type.daily',
  savings: 'type.savings',
  credit: 'type.credit',
};

function formatDisplayDate(dateYmd: string, language: 'pt' | 'en'): string {
  const parts = dateYmd.split('-');
  if (parts.length !== 3) return dateYmd;
  const [y, m, d] = parts;
  return language === 'en' ? `${m}/${d}/${y}` : `${d}/${m}/${y}`;
}

export const BankImportModal: React.FC<BankImportModalProps> = ({ visible, onClose }) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const { user, syncNow } = useAuth();
  const { transactions, tags, tagKeywords, creditCards } = useFinanceData();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;

  const [rawInput, setRawInput] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [parsedResult, setParsedResult] = useState<BankStatementParseResult | null>(null);
  const [previewItems, setPreviewItems] = useState<BankImportPreviewItem[]>([]);
  const [manualTypeKeys, setManualTypeKeys] = useState<Set<string>>(() => new Set());
  const [defaultOutflowType, setDefaultOutflowType] = useState<Transaction['type']>('daily');
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [filter, setFilter] = useState<PreviewFilter>('all');
  const [expandedControl, setExpandedControl] = useState<ExpandedRowControl>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isImporting, setIsImporting] = useState(false);

  const importingRef = useRef(false);

  const resetModalState = useCallback(() => {
    setRawInput('');
    setFileName(null);
    setParsedResult(null);
    setPreviewItems([]);
    setManualTypeKeys(new Set());
    setDefaultOutflowType('daily');
    setSelectedCardId(null);
    setFilter('all');
    setExpandedControl(null);
    setErrorMessage(null);
    setIsParsing(false);
    setIsImporting(false);
    importingRef.current = false;
  }, []);

  const handleClose = useCallback(() => {
    if (importingRef.current) return;
    resetModalState();
    onClose();
  }, [onClose, resetModalState]);

  const handleChangeSource = useCallback(() => {
    if (importingRef.current) return;
    setParsedResult(null);
    setPreviewItems([]);
    setManualTypeKeys(new Set());
    setExpandedControl(null);
    setFilter('all');
    setErrorMessage(null);
  }, []);

  const resolveErrorText = useCallback(
    (err: unknown): string => {
      if (err instanceof BankImportError) {
        return t(`bank_import.err_${err.code}`);
      }
      return t('bank_import.err_no_transactions');
    },
    [t]
  );

  const handleParseText = useCallback(
    async (text: string, sourceFileName: string | null) => {
      setErrorMessage(null);
      setIsParsing(true);
      try {
        const parsed = parseBankStatement(text);
        if (parsed.rows.length === 0) {
          setErrorMessage(t('bank_import.err_no_transactions'));
          return;
        }

        const knownRefs = await loadImportedStatementRefs();
        const initialOutflowType: Transaction['type'] =
          parsed.statementKind === 'credit_card' ? 'credit' : 'daily';

        const { items, suggestedCardId } = buildBankImportPreview(parsed, {
          existingTransactions: transactions,
          tags,
          tagKeywords,
          creditCards,
          defaultOutflowType: initialOutflowType,
          knownExternalIdToTxId: knownRefs,
        });

        setFileName(sourceFileName);
        setParsedResult(parsed);
        setPreviewItems(items);
        setManualTypeKeys(new Set());
        setDefaultOutflowType(initialOutflowType);
        setSelectedCardId(suggestedCardId);
        setFilter('all');
        setExpandedControl(null);
      } catch (err) {
        setErrorMessage(resolveErrorText(err));
      } finally {
        setIsParsing(false);
      }
    },
    [creditCards, resolveErrorText, t, tagKeywords, tags, transactions]
  );

  const handleChooseFileOnWeb = useCallback(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,.ofx,.qfx,.txt,text/csv,application/x-ofx,text/plain';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const buffer = await file.arrayBuffer();
        const decoded = decodeBankStatementBytes(buffer);
        setRawInput(decoded);
        await handleParseText(decoded, file.name);
      } catch {
        setErrorMessage(t('bank_import.err_read_failed'));
      }
    };
    input.click();
  }, [handleParseText, t]);

  const handleBatchOutflowTypeChange = useCallback(
    (nextType: Transaction['type']) => {
      setDefaultOutflowType(nextType);
      setPreviewItems((prev) =>
        prev.map((item) => {
          if (item.direction !== 'outflow' || manualTypeKeys.has(item.key)) {
            return item;
          }
          return {
            ...item,
            type: nextType,
            cardId: nextType === 'credit' ? selectedCardId : null,
          };
        })
      );
    },
    [manualTypeKeys, selectedCardId]
  );

  const handleSelectCard = useCallback((nextCardId: string | null) => {
    setSelectedCardId(nextCardId);
    setPreviewItems((prev) =>
      prev.map((item) =>
        item.type === 'credit'
          ? {
              ...item,
              cardId: nextCardId,
            }
          : item
      )
    );
  }, []);

  const handleToggleRow = useCallback((key: string) => {
    setPreviewItems((prev) =>
      prev.map((item) => (item.key === key ? { ...item, selected: !item.selected } : item))
    );
  }, []);

  const handleRowTypeChange = useCallback(
    (key: string, nextType: Transaction['type']) => {
      setManualTypeKeys((prev) => {
        const next = new Set(prev);
        next.add(key);
        return next;
      });
      setPreviewItems((prev) =>
        prev.map((item) =>
          item.key === key
            ? {
                ...item,
                type: nextType,
                cardId: nextType === 'credit' ? selectedCardId : null,
              }
            : item
        )
      );
      setExpandedControl(null);
    },
    [selectedCardId]
  );

  const handleRowTagChange = useCallback(
    (key: string, nextTagId: string | null) => {
      const tagObj = nextTagId ? tags.find((tg) => tg.id === nextTagId) ?? null : null;
      setPreviewItems((prev) =>
        prev.map((item) =>
          item.key === key
            ? {
                ...item,
                tagId: tagObj?.id ?? null,
                tagName: tagObj?.name ?? null,
                tagColor: tagObj?.color ?? null,
                autoTagSource: 'none',
              }
            : item
        )
      );
      setExpandedControl(null);
    },
    [tags]
  );

  const summary = useMemo(
    () => summarizeBankImportPreview(previewItems, parsedResult?.skipped.length ?? 0),
    [parsedResult?.skipped.length, previewItems]
  );

  const filteredItems = useMemo(() => {
    if (filter === 'new') return previewItems.filter((item) => !item.isDuplicate);
    if (filter === 'duplicates') return previewItems.filter((item) => item.isDuplicate);
    return previewItems;
  }, [filter, previewItems]);

  const showCardSelector = useMemo(() => {
    if (creditCards.length === 0) return false;
    if (parsedResult?.statementKind === 'credit_card') return true;
    if (defaultOutflowType === 'credit') return true;
    return previewItems.some((item) => item.type === 'credit');
  }, [creditCards.length, defaultOutflowType, parsedResult?.statementKind, previewItems]);

  const handleSelectNewOrClear = useCallback(() => {
    if (summary.selectedCount > 0) {
      setPreviewItems((prev) => prev.map((item) => ({ ...item, selected: false })));
    } else {
      setPreviewItems((prev) =>
        prev.map((item) => ({
          ...item,
          selected: !item.isDuplicate && !item.isBillPayment,
        }))
      );
    }
  }, [summary.selectedCount]);

  const handleUndoImport = useCallback(
    async (ids: string[]) => {
      try {
        await softDeleteTransactions(ids);
        if (user) {
          void syncNow();
        }
        showToast({ message: t('bank_import.toast_undone') });
      } catch {
        showToast({ message: t('common.error') });
      }
    },
    [syncNow, t, user]
  );

  const handleCommit = useCallback(async () => {
    if (importingRef.current) return;
    const selectedRows = previewItems.filter((item) => item.selected);
    if (selectedRows.length === 0) return;

    importingRef.current = true;
    setIsImporting(true);
    setErrorMessage(null);

    try {
      const result = await commitBankImport(
        selectedRows.map((item) => ({
          dateYmd: item.dateYmd,
          amount: item.amount,
          type: item.type,
          description: item.description,
          tagId: item.tagId,
          cardId: item.type === 'credit' ? item.cardId : null,
          externalId: item.externalId,
        })),
        { userId: user?.id ?? null }
      );

      if (user) {
        void syncNow();
      }

      const toastMsg =
        result.insertedCount === 1
          ? t('bank_import.toast_imported_one')
          : interpolate(t('bank_import.toast_imported'), { count: result.insertedCount });

      resetModalState();
      onClose();

      if (result.insertedIds.length > 0) {
        showToast({
          message: toastMsg,
          actionLabel: t('toast.undo'),
          durationMs: 7000,
          onAction: () => {
            void handleUndoImport(result.insertedIds);
          },
        });
      }
    } catch {
      importingRef.current = false;
      setIsImporting(false);
      setErrorMessage(t('bank_import.err_commit_failed'));
    }
  }, [handleUndoImport, onClose, previewItems, resetModalState, syncNow, t, user]);

  const renderPreviewRow = useCallback(
    ({ item }: { item: BankImportPreviewItem }) => {
      const isIncome = item.type === 'income';
      const amountColor = isIncome
        ? isDark
          ? colors.greenDark
          : colors.green
        : isDark
          ? colors.redDark
          : colors.red;
      const isTypeExpanded =
        expandedControl?.key === item.key && expandedControl.mode === 'type';
      const isTagExpanded =
        expandedControl?.key === item.key && expandedControl.mode === 'tag';

      const dupBadgeText =
        item.duplicateReason === 'intra_file'
          ? t('bank_import.badge_duplicate_intra')
          : t('bank_import.badge_duplicate_existing');

      return (
        <View
          style={[
            styles.rowCard,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              opacity: item.selected ? 1 : 0.68,
            },
          ]}
        >
          <View style={styles.rowTop}>
            <Pressable
              onPress={() => handleToggleRow(item.key)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: item.selected }}
              accessibilityLabel={interpolate(t('bank_import.a11y_toggle_row'), {
                description: item.description,
              })}
              hitSlop={8}
              style={({ pressed }) => [
                styles.checkbox,
                {
                  borderColor: item.selected ? colors.primary : colors.textSecondary,
                  backgroundColor: item.selected ? colors.primary : 'transparent',
                  opacity: pressed ? 0.75 : 1,
                },
              ]}
            >
              {item.selected && <Check size={13} color={colors.bg} strokeWidth={3} />}
            </Pressable>

            <View style={styles.rowMain}>
              <View style={styles.rowHeaderLine}>
                <Text
                  numberOfLines={2}
                  style={[styles.rowDescription, { color: colors.textPrimary }]}
                >
                  {item.description}
                </Text>
                <Text style={[styles.rowAmount, { color: amountColor }]}>
                  {isIncome ? '+' : '-'}
                  {formatMoney(item.amount, language)}
                </Text>
              </View>

              <View style={styles.rowMetaLine}>
                <Text style={[styles.rowDate, { color: colors.textSecondary }]}>
                  {formatDisplayDate(item.dateYmd, language)}
                </Text>

                {item.isDuplicate && (
                  <View
                    style={[
                      styles.statusBadge,
                      {
                        backgroundColor: hexToRgba(colors.amber, 0.13),
                        borderColor: hexToRgba(colors.amber, 0.4),
                      },
                    ]}
                  >
                    <Text style={[styles.statusBadgeText, { color: colors.brandText }]}>
                      {dupBadgeText}
                    </Text>
                  </View>
                )}

                {item.isBillPayment && (
                  <View
                    style={[
                      styles.statusBadge,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                      },
                    ]}
                  >
                    <Text style={[styles.statusBadgeText, { color: colors.textSecondary }]}>
                      {t('bank_import.badge_bill_payment')}
                    </Text>
                  </View>
                )}
              </View>

              <View style={styles.rowPillsLine}>
                <Pressable
                  onPress={() =>
                    setExpandedControl((curr) =>
                      curr?.key === item.key && curr.mode === 'type'
                        ? null
                        : { key: item.key, mode: 'type' }
                    )
                  }
                  accessibilityRole="button"
                  accessibilityLabel={interpolate(t('bank_import.a11y_change_type'), {
                    description: item.description,
                  })}
                  style={({ pressed }) => [
                    styles.controlPill,
                    {
                      backgroundColor: isTypeExpanded ? colors.brandSoft : colors.surface,
                      borderColor: isTypeExpanded ? colors.brand : colors.border,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <AppIcon name={TYPE_TO_ICON[item.type]} size={16} />
                  <Text style={[styles.controlPillText, { color: colors.textPrimary }]}>
                    {t(TYPE_LABEL_KEY[item.type])}
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() =>
                    setExpandedControl((curr) =>
                      curr?.key === item.key && curr.mode === 'tag'
                        ? null
                        : { key: item.key, mode: 'tag' }
                    )
                  }
                  accessibilityRole="button"
                  accessibilityLabel={interpolate(t('bank_import.a11y_change_tag'), {
                    description: item.description,
                  })}
                  style={({ pressed }) => [
                    styles.controlPill,
                    {
                      backgroundColor: isTagExpanded
                        ? colors.brandSoft
                        : item.tagColor
                          ? hexToRgba(item.tagColor, 0.14)
                          : colors.surface,
                      borderColor: isTagExpanded
                        ? colors.brand
                        : item.tagColor
                          ? hexToRgba(item.tagColor, 0.4)
                          : colors.border,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  {item.tagColor ? (
                    <View style={[styles.colorDot, { backgroundColor: item.tagColor }]} />
                  ) : (
                    <TagIcon size={12} color={colors.textSecondary} />
                  )}
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.controlPillText,
                      {
                        color: item.tagName ? colors.textPrimary : colors.textSecondary,
                        maxWidth: 120,
                      },
                    ]}
                  >
                    {item.tagName || t('form.no_tag')}
                  </Text>
                  {item.autoTagSource !== 'none' && item.tagId && (
                    <View style={[styles.autoBadge, { backgroundColor: colors.brandSoft }]}>
                      <Sparkles size={10} color={colors.brandText} />
                      <Text style={[styles.autoBadgeText, { color: colors.brandText }]}>
                        {t('bank_import.badge_auto')}
                      </Text>
                    </View>
                  )}
                </Pressable>
              </View>

              {isTypeExpanded && (
                <View style={[styles.inlinePickerWrap, { borderTopColor: colors.border }]}>
                  {ALL_TX_TYPES.map((typeOption) => {
                    const active = item.type === typeOption;
                    return (
                      <Pressable
                        key={typeOption}
                        onPress={() => handleRowTypeChange(item.key, typeOption)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => [
                          styles.inlineChoiceChip,
                          {
                            backgroundColor: active ? colors.primary : colors.surface,
                            borderColor: active ? colors.primary : colors.border,
                            opacity: pressed ? 0.8 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.inlineChoiceText,
                            { color: active ? colors.bg : colors.textPrimary },
                          ]}
                        >
                          {t(TYPE_LABEL_KEY[typeOption])}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}

              {isTagExpanded && (
                <View style={[styles.inlinePickerWrap, { borderTopColor: colors.border }]}>
                  <Pressable
                    onPress={() => handleRowTagChange(item.key, null)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: item.tagId === null }}
                    style={({ pressed }) => [
                      styles.inlineChoiceChip,
                      {
                        backgroundColor: item.tagId === null ? colors.primary : colors.surface,
                        borderColor: item.tagId === null ? colors.primary : colors.border,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.inlineChoiceText,
                        {
                          color: item.tagId === null ? colors.bg : colors.textSecondary,
                        },
                      ]}
                    >
                      {t('form.no_tag')}
                    </Text>
                  </Pressable>
                  {tags.map((tag) => {
                    const active = item.tagId === tag.id;
                    return (
                      <Pressable
                        key={tag.id}
                        onPress={() => handleRowTagChange(item.key, tag.id)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => [
                          styles.inlineChoiceChip,
                          {
                            backgroundColor: active
                              ? colors.primary
                              : hexToRgba(tag.color, 0.13),
                            borderColor: active
                              ? colors.primary
                              : hexToRgba(tag.color, 0.44),
                            opacity: pressed ? 0.8 : 1,
                          },
                        ]}
                      >
                        <View style={[styles.colorDot, { backgroundColor: tag.color }]} />
                        <Text
                          style={[
                            styles.inlineChoiceText,
                            { color: active ? colors.bg : colors.textPrimary },
                          ]}
                        >
                          {tag.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </View>
          </View>
        </View>
      );
    },
    [
      colors.amber,
      colors.bg,
      colors.border,
      colors.brand,
      colors.brandSoft,
      colors.brandText,
      colors.green,
      colors.greenDark,
      colors.primary,
      colors.red,
      colors.redDark,
      colors.surface,
      colors.textPrimary,
      colors.textSecondary,
      expandedControl,
      formatMoney,
      handleRowTagChange,
      handleRowTypeChange,
      handleToggleRow,
      isDark,
      language,
      t,
      tags,
    ]
  );

  const kindLabel =
    parsedResult?.statementKind === 'credit_card'
      ? t('bank_import.kind_credit_card')
      : parsedResult?.statementKind === 'prumo_csv'
        ? t('bank_import.kind_prumo_csv')
        : t('bank_import.kind_bank');

  const importCtaLabel = isImporting
    ? t('bank_import.importing')
    : summary.selectedCount === 1
      ? t('bank_import.import_cta_one')
      : interpolate(t('bank_import.import_cta'), { count: summary.selectedCount });

  const dangerColor = isDark ? colors.redDark : colors.red;

  return (
    <ResponsiveModal visible={visible} onClose={handleClose} maxWidth={680} maxHeight="88%">
      <View style={styles.modalContainer}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
            {t('bank_import.modal_title')}
          </Text>
          <Pressable
            onPress={handleClose}
            disabled={isImporting}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            style={({ pressed }) => [
              styles.closeBtn,
              { backgroundColor: colors.surface, opacity: pressed ? 0.75 : 1 },
            ]}
          >
            <X size={20} color={colors.textPrimary} />
          </Pressable>
        </View>

        {!parsedResult ? (
          /* Step 1 — Source Selection */
          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.stepOneContent}
          >
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              {t('bank_import.modal_subtitle')}
            </Text>

            {Platform.OS === 'web' && (
              <Pressable
                onPress={handleChooseFileOnWeb}
                disabled={isParsing}
                accessibilityRole="button"
                accessibilityLabel={t('bank_import.choose_file')}
                style={({ pressed }) => [
                  styles.filePickerBtn,
                  {
                    borderColor: colors.primary,
                    backgroundColor: colors.bg,
                    opacity: pressed || isParsing ? 0.75 : 1,
                  },
                ]}
              >
                <FileUp size={19} color={colors.textPrimary} />
                <Text style={[styles.filePickerText, { color: colors.textPrimary }]}>
                  {t('bank_import.choose_file')}
                </Text>
              </Pressable>
            )}

            <View style={{ gap: 6 }}>
              <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
                {t('bank_import.paste_label')}
              </Text>
              <TextInput
                value={rawInput}
                onChangeText={(val) => {
                  setRawInput(val);
                  if (errorMessage) setErrorMessage(null);
                }}
                multiline
                numberOfLines={6}
                placeholder={t('bank_import.paste_placeholder')}
                placeholderTextColor={colors.textSecondary}
                accessibilityLabel={t('bank_import.paste_label')}
                autoCapitalize="none"
                autoCorrect={false}
                style={[
                  styles.pasteTextarea,
                  {
                    color: colors.textPrimary,
                    backgroundColor: colors.bg,
                    borderColor: colors.border,
                  },
                ]}
              />
            </View>

            {Boolean(errorMessage) && (
              <View
                style={[
                  styles.errorBanner,
                  { backgroundColor: hexToRgba(dangerColor, 0.08), borderColor: dangerColor },
                ]}
              >
                <AlertTriangle size={16} color={dangerColor} />
                <Text style={[styles.errorText, { color: dangerColor }]}>{errorMessage}</Text>
              </View>
            )}

            <Pressable
              onPress={() => {
                void handleParseText(rawInput, null);
              }}
              disabled={!rawInput.trim() || isParsing}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.primaryCta,
                {
                  backgroundColor: colors.primary,
                  opacity: rawInput.trim() && !isParsing ? (pressed ? 0.85 : 1) : 0.45,
                },
              ]}
            >
              <Text style={[styles.primaryCtaText, { color: colors.bg }]}>
                {t('bank_import.parse_btn')}
              </Text>
            </Pressable>
          </ScrollView>
        ) : (
          /* Step 2 — Review & Auto-Tag Preview */
          <View style={styles.stepTwoWrap}>
            {/* Source + Bank Badge */}
            <View style={styles.sourceHeader}>
              <View style={styles.sourceBadgeRow}>
                <View style={[styles.sourcePill, { backgroundColor: colors.brandSoft }]}>
                  <Text style={[styles.sourcePillText, { color: colors.brandText }]}>
                    {parsedResult.format.toUpperCase()} · {parsedResult.bankHint} · {kindLabel}
                  </Text>
                </View>
                {fileName && (
                  <Text
                    numberOfLines={1}
                    style={[styles.fileNameText, { color: colors.textSecondary }]}
                  >
                    {fileName}
                  </Text>
                )}
              </View>
              <Pressable
                onPress={handleChangeSource}
                disabled={isImporting}
                hitSlop={8}
                accessibilityRole="button"
                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
              >
                <Text style={[styles.changeSourceLink, { color: colors.brandText }]}>
                  {t('bank_import.change_source')}
                </Text>
              </Pressable>
            </View>

            {/* Summary Strip */}
            <View
              style={[
                styles.summaryCard,
                { backgroundColor: colors.bg, borderColor: colors.border },
              ]}
            >
              <View style={styles.summaryMetricsRow}>
                <Text style={[styles.metricHighlight, { color: colors.textPrimary }]}>
                  {interpolate(t('bank_import.selected_count'), { count: summary.selectedCount })}
                </Text>
                {summary.duplicateCount > 0 && (
                  <Text style={[styles.metricMuted, { color: colors.brandText }]}>
                    ·{' '}
                    {interpolate(t('bank_import.duplicate_count'), {
                      count: summary.duplicateCount,
                    })}
                  </Text>
                )}
                {summary.autoTaggedCount > 0 && (
                  <Text style={[styles.metricMuted, { color: colors.textSecondary }]}>
                    ·{' '}
                    {interpolate(t('bank_import.autotag_count'), {
                      count: summary.autoTaggedCount,
                    })}
                  </Text>
                )}
                {summary.skippedCount > 0 && (
                  <Text style={[styles.metricMuted, { color: colors.textSecondary }]}>
                    ·{' '}
                    {interpolate(t('bank_import.skipped_count'), {
                      count: summary.skippedCount,
                    })}
                  </Text>
                )}
              </View>

              <View style={styles.totalsRow}>
                <Text
                  style={[
                    styles.totalAmount,
                    { color: isDark ? colors.greenDark : colors.green },
                  ]}
                >
                  +{formatMoney(summary.selectedInflowTotal, language)}
                </Text>
                <Text
                  style={[
                    styles.totalAmount,
                    { color: isDark ? colors.redDark : colors.red },
                  ]}
                >
                  -{formatMoney(summary.selectedOutflowTotal, language)}
                </Text>
              </View>

              {parsedResult.warnings.includes('truncated_max_rows') && (
                <Text style={[styles.warningNote, { color: colors.brandText }]}>
                  {t('bank_import.truncated_warning')}
                </Text>
              )}
            </View>

            {/* Batch Outflow Type Selector (Bank Accounts) */}
            {parsedResult.statementKind === 'bank' && (
              <View style={styles.batchControlRow}>
                <Text style={[styles.batchControlLabel, { color: colors.textSecondary }]}>
                  {t('bank_import.default_outflow_label')}
                </Text>
                <View style={styles.segmentedRow}>
                  {BATCH_OUTFLOW_TYPES.map((typeOpt) => {
                    const active = defaultOutflowType === typeOpt;
                    return (
                      <Pressable
                        key={typeOpt}
                        onPress={() => handleBatchOutflowTypeChange(typeOpt)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => [
                          styles.segmentBtn,
                          {
                            backgroundColor: active ? colors.primary : colors.bg,
                            borderColor: active ? colors.primary : colors.border,
                            opacity: pressed ? 0.8 : 1,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.segmentBtnText,
                            { color: active ? colors.bg : colors.textPrimary },
                          ]}
                        >
                          {t(TYPE_LABEL_KEY[typeOpt])}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            )}

            {/* Credit Card Selector */}
            {showCardSelector && (
              <View style={styles.cardSelectorWrap}>
                <View style={styles.cardSelectorLabelRow}>
                  <CardIcon size={13} color={colors.textSecondary} />
                  <Text style={[styles.batchControlLabel, { color: colors.textSecondary }]}>
                    {t('bank_import.card_selector_label')}
                  </Text>
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.cardChipsRow}
                >
                  <Pressable
                    onPress={() => handleSelectCard(null)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: selectedCardId === null }}
                    style={({ pressed }) => [
                      styles.cardChip,
                      {
                        backgroundColor: selectedCardId === null ? colors.primary : colors.bg,
                        borderColor: selectedCardId === null ? colors.primary : colors.border,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.cardChipText,
                        {
                          color:
                            selectedCardId === null ? colors.bg : colors.textSecondary,
                        },
                      ]}
                    >
                      {t('bank_import.no_card')}
                    </Text>
                  </Pressable>

                  {creditCards.map((card) => {
                    const active = selectedCardId === card.id;
                    return (
                      <Pressable
                        key={card.id}
                        onPress={() => handleSelectCard(card.id)}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        style={({ pressed }) => [
                          styles.cardChip,
                          {
                            backgroundColor: active ? colors.primary : colors.bg,
                            borderColor: active ? colors.primary : colors.border,
                            opacity: pressed ? 0.8 : 1,
                          },
                        ]}
                      >
                        {card.color ? (
                          <View style={[styles.colorDot, { backgroundColor: card.color }]} />
                        ) : null}
                        <Text
                          style={[
                            styles.cardChipText,
                            { color: active ? colors.bg : colors.textPrimary },
                          ]}
                        >
                          {card.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>
            )}

            {/* Filter & Quick-Select Bar */}
            <View style={styles.filterBar}>
              <View style={styles.filterPillsRow}>
                {(
                  [
                    {
                      id: 'all' as const,
                      label: interpolate(t('bank_import.filter_all'), {
                        count: summary.totalParsed,
                      }),
                    },
                    {
                      id: 'new' as const,
                      label: interpolate(t('bank_import.filter_new'), {
                        count: summary.newCount,
                      }),
                    },
                    ...(summary.duplicateCount > 0
                      ? [
                          {
                            id: 'duplicates' as const,
                            label: interpolate(t('bank_import.filter_duplicates'), {
                              count: summary.duplicateCount,
                            }),
                          },
                        ]
                      : []),
                  ] as const
                ).map((pill) => {
                  const active = filter === pill.id;
                  return (
                    <Pressable
                      key={pill.id}
                      onPress={() => setFilter(pill.id)}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      style={({ pressed }) => [
                        styles.filterPill,
                        {
                          backgroundColor: active ? colors.brandSoft : colors.surface,
                          borderColor: active ? colors.brand : colors.border,
                          opacity: pressed ? 0.8 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.filterPillText,
                          { color: active ? colors.brandText : colors.textSecondary },
                        ]}
                      >
                        {pill.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Pressable
                onPress={handleSelectNewOrClear}
                hitSlop={8}
                accessibilityRole="button"
                style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
              >
                <Text style={[styles.quickSelectText, { color: colors.brandText }]}>
                  {summary.selectedCount > 0
                    ? t('bank_import.clear_selection')
                    : t('bank_import.select_new')}
                </Text>
              </Pressable>
            </View>

            {/* Preview FlatList */}
            <FlatList
              data={filteredItems}
              keyExtractor={(item) => item.key}
              renderItem={renderPreviewRow}
              initialNumToRender={25}
              maxToRenderPerBatch={25}
              windowSize={7}
              style={[styles.listContainer, { maxHeight: isDesktop ? 420 : 320 }]}
              contentContainerStyle={styles.listContent}
              ListEmptyComponent={
                <Text style={[styles.emptyListText, { color: colors.textSecondary }]}>
                  {t('bank_import.empty_filter')}
                </Text>
              }
            />

            {Boolean(errorMessage) && (
              <View
                style={[
                  styles.errorBanner,
                  { backgroundColor: hexToRgba(dangerColor, 0.08), borderColor: dangerColor },
                ]}
              >
                <AlertTriangle size={16} color={dangerColor} />
                <Text style={[styles.errorText, { color: dangerColor }]}>{errorMessage}</Text>
              </View>
            )}

            {/* Sticky Footer */}
            <View style={[styles.footerRow, { borderTopColor: colors.border }]}>
              <Pressable
                onPress={handleClose}
                disabled={isImporting}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.cancelBtn,
                  {
                    borderColor: colors.border,
                    backgroundColor: colors.bg,
                    opacity: pressed ? 0.8 : 1,
                  },
                ]}
              >
                <Text style={[styles.cancelBtnText, { color: colors.textPrimary }]}>
                  {t('common.cancel')}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  void handleCommit();
                }}
                disabled={summary.selectedCount === 0 || isImporting}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.confirmBtn,
                  {
                    backgroundColor: colors.primary,
                    opacity:
                      summary.selectedCount > 0 && !isImporting ? (pressed ? 0.85 : 1) : 0.45,
                  },
                ]}
              >
                <Text style={[styles.confirmBtnText, { color: colors.bg }]}>
                  {importCtaLabel}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </View>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  modalContainer: {
    padding: 20,
    gap: 12,
    flexShrink: 1,
    width: '100%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerTitle: {
    fontSize: 19,
    fontWeight: '700',
    flex: 1,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepOneContent: {
    gap: 14,
    paddingBottom: 6,
  },
  subtitle: {
    fontSize: 13.5,
    lineHeight: 19,
  },
  filePickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 15,
    paddingHorizontal: 16,
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: 'dashed',
  },
  filePickerText: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  inputLabel: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  pasteTextarea: {
    minHeight: 132,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    fontSize: 12.5,
    textAlignVertical: 'top',
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
  },
  primaryCta: {
    paddingVertical: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryCtaText: {
    fontSize: 15,
    fontWeight: '700',
  },
  stepTwoWrap: {
    gap: 10,
    flexShrink: 1,
    minHeight: 0,
  },
  sourceHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  sourceBadgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 160,
  },
  sourcePill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  sourcePillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  fileNameText: {
    fontSize: 12,
    flexShrink: 1,
  },
  changeSourceLink: {
    fontSize: 13,
    fontWeight: '600',
  },
  summaryCard: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  summaryMetricsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  metricHighlight: {
    fontSize: 13,
    fontWeight: '700',
  },
  metricMuted: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  totalsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  totalAmount: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  warningNote: {
    fontSize: 12,
    fontWeight: '600',
  },
  batchControlRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  batchControlLabel: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  segmentedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  segmentBtn: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    borderWidth: 1,
  },
  segmentBtnText: {
    fontSize: 12,
    fontWeight: '600',
  },
  cardSelectorWrap: {
    gap: 6,
  },
  cardSelectorLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  cardChipsRow: {
    gap: 6,
    paddingRight: 4,
  },
  cardChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  cardChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  filterBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  filterPillsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexWrap: 'wrap',
  },
  filterPill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  filterPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  quickSelectText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  listContainer: {
    flexGrow: 0,
    flexShrink: 1,
  },
  listContent: {
    gap: 8,
    paddingBottom: 4,
  },
  emptyListText: {
    textAlign: 'center',
    paddingVertical: 24,
    fontSize: 13.5,
  },
  rowCard: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 10,
  },
  rowTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  checkbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  rowMain: {
    flex: 1,
    minWidth: 0,
    gap: 5,
  },
  rowHeaderLine: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  rowDescription: {
    fontSize: 13.5,
    fontWeight: '600',
    flex: 1,
    minWidth: 0,
    lineHeight: 18,
  },
  rowAmount: {
    fontSize: 13.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  rowMetaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  rowDate: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusBadgeText: {
    fontSize: 11,
    fontWeight: '600',
  },
  rowPillsLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 2,
  },
  controlPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
  },
  controlPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  colorDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  autoBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 999,
    marginLeft: 2,
  },
  autoBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  inlinePickerWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: 6,
    paddingTop: 8,
    borderTopWidth: 1,
  },
  inlineChoiceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
  },
  inlineChoiceText: {
    fontSize: 12,
    fontWeight: '600',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  cancelBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelBtnText: {
    fontSize: 14.5,
    fontWeight: '600',
  },
  confirmBtn: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmBtnText: {
    fontSize: 14.5,
    fontWeight: '700',
  },
});
