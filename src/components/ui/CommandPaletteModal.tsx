import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import { usePathname, useRouter } from 'expo-router';
import { format } from 'date-fns';
import {
  Bot,
  Calendar,
  CalendarRange,
  CreditCard as CreditCardIcon,
  Eye,
  EyeOff,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  Target,
  TrendingUp,
  X,
} from 'lucide-react-native';
import type { Tag, Transaction } from '../../db/db';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { createQuickTransaction, softDeleteTransactions } from '../../hooks/useTransaction';
import { useAppTheme } from '../../styles/theme';
import {
  formatQuickAddToastMessage,
  parseCommandPaletteQuickAdd,
  type QuickAddPreview,
} from '../../utils/commandPaletteQuickAdd';
import { toDateKey, toLocalNoonDate } from '../../utils/dateKey';
import { formatCurrency } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import { emitJumpToToday } from '../../utils/jumpTodayBus';
import {
  formatTagFilterToken,
  getTrailingTagQuery,
  parseSearchFilters,
  removeFilterToken,
  shouldSuppressQuickAdd,
  type SearchFilterChip,
} from '../../utils/searchFilterParser';
import {
  normalizeSearchText,
  searchTransactions,
  type TransactionSearchHit,
} from '../../utils/transactionSearch';
import { TypeIcon } from '../Ledger/TypeIcon';
import { appAlert } from './AppAlertHost';
import { ResponsiveModal, isAnyWebModalOpen } from './ResponsiveModal';
import { showToast } from './ToastHost';


function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return hex;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

type OpenListener = () => void;
const openListeners = new Set<OpenListener>();
const toggleListeners = new Set<OpenListener>();

export function emitOpenCommandPalette(): void {
  for (const listener of openListeners) {
    listener();
  }
}

export function emitToggleCommandPalette(): void {
  for (const listener of toggleListeners) {
    listener();
  }
}

function subscribeOpenCommandPalette(listener: OpenListener): () => void {
  openListeners.add(listener);
  return () => {
    openListeners.delete(listener);
  };
}

function subscribeToggleCommandPalette(listener: OpenListener): () => void {
  toggleListeners.add(listener);
  return () => {
    toggleListeners.delete(listener);
  };
}

type WebPressableState = PressableStateCallbackType & { hovered?: boolean };

interface QuickActionItem {
  id: string;
  label: string;
  keywords: string;
  shortcut?: string;
  renderIcon: (color: string) => React.ReactNode;
  run: () => void;
}

type PaletteEntry =
  | { kind: 'quick_add'; key: string; preview: QuickAddPreview }
  | { kind: 'tx'; key: string; hit: TransactionSearchHit }
  | { kind: 'action'; key: string; action: QuickActionItem };

interface CommandPaletteModalProps {
  onOpenTransaction: (tx: Transaction) => void;
  onNewTransaction: () => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  onOpenTransaction,
  onNewTransaction,
}) => {
  const { colors, isDark, toggleTheme } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, togglePrivacy, formatMoney } = usePrivacy();
  const router = useRouter();
  const pathname = usePathname();
  const { transactions, tags, tagKeywords, creditCards } = useFinanceData();

  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<TextInput>(null);
  const visibleRef = useRef(visible);
  const savingRef = useRef(false);

  useEffect(() => {
    visibleRef.current = visible;
  }, [visible]);

  const handleClose = useCallback(() => {
    setVisible(false);
    setQuery('');
    setSelectedIndex(0);
  }, []);

  useEffect(() => {
    return subscribeOpenCommandPalette(() => {
      setQuery('');
      setSelectedIndex(0);
      setVisible(true);
    });
  }, []);

  useEffect(() => {
    return subscribeToggleCommandPalette(() => {
      if (visibleRef.current) {
        handleClose();
      } else if (!isAnyWebModalOpen()) {
        setQuery('');
        setSelectedIndex(0);
        setVisible(true);
      }
    });
  }, [handleClose]);

  useEffect(() => {
    if (!visible) return;
    savingRef.current = false;
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => clearTimeout(timer);
  }, [visible]);

  const handleQueryChange = useCallback((next: string) => {
    setQuery(next);
    setSelectedIndex(0);
  }, []);

  const quickActions = useMemo<QuickActionItem[]>(
    () => [
      {
        id: 'new-tx',
        label: t('search.action_new_tx'),
        keywords: 'novo lancamento movimentacao adicionar new entry transaction add',
        shortcut: 'N',
        renderIcon: (color) => <Plus size={17} color={color} strokeWidth={2.2} />,
        run: () => {
          handleClose();
          onNewTransaction();
        },
      },
      {
        id: 'today',
        label: t('search.action_today'),
        keywords: 'hoje today ir saldos ledger',
        shortcut: 'T',
        renderIcon: (color) => <Calendar size={17} color={color} strokeWidth={2} />,
        run: () => {
          handleClose();
          emitJumpToToday();
          if (pathname !== '/' && pathname !== '/index') {
            router.navigate('/');
          }
        },
      },
      {
        id: 'projection',
        label: t('search.action_projection'),
        keywords: 'horizonte projecao futuro projection horizon forecast',
        renderIcon: (color) => <TrendingUp size={17} color={color} strokeWidth={2} />,
        run: () => {
          handleClose();
          router.push('/horizonte');
        },
      },
      {
        id: 'daily-target',
        label: t('search.action_daily_target'),
        keywords: 'meta diaria previsao diario orcamento daily target budget',
        renderIcon: (color) => <Target size={17} color={color} strokeWidth={2} />,
        run: () => {
          handleClose();
          router.push('/daily-calculation');
        },
      },
      {
        id: 'cards',
        label: t('search.action_cards'),
        keywords: 'cartoes cartao credito credit cards fatura',
        renderIcon: (color) => <CreditCardIcon size={17} color={color} strokeWidth={2} />,
        run: () => {
          handleClose();
          router.push('/credit-cards');
        },
      },
      {
        id: 'telegram',
        label: t('search.action_telegram'),
        keywords: 'telegram bot ia ai print screenshot comprovante recibo foto',
        renderIcon: (color) => <Bot size={17} color={color} strokeWidth={2} />,
        run: () => {
          handleClose();
          router.push('/telegram');
        },
      },
      {
        id: 'annual-report',
        label: t('search.action_annual_report'),
        keywords: 'anual ano resumo relatorio wrap annual report year summary',
        renderIcon: (color) => <CalendarRange size={17} color={color} strokeWidth={2} />,
        run: () => {
          handleClose();
          router.push('/annual-report');
        },
      },
      {
        id: 'privacy',
        label: t('search.action_privacy'),
        shortcut: 'H',
        keywords: 'privacidade discreto ocultar esconder saldo valores privacy hide mask',
        renderIcon: (color) =>
          hideBalances ? (
            <Eye size={17} color={color} strokeWidth={2} />
          ) : (
            <EyeOff size={17} color={color} strokeWidth={2} />
          ),
        run: () => {
          handleClose();
          const nextHidden = !hideBalances;
          togglePrivacy();
          showToast({
            message: nextHidden ? t('privacy.enabled_toast') : t('privacy.disabled_toast'),
          });
        },
      },
      {
        id: 'toggle-theme',
        label: t('search.action_toggle_theme'),
        keywords: 'tema claro escuro dark light theme mode',
        renderIcon: (color) =>
          isDark ? (
            <Sun size={17} color={color} strokeWidth={2} />
          ) : (
            <Moon size={17} color={color} strokeWidth={2} />
          ),
        run: () => {
          handleClose();
          toggleTheme();
        },
      },
      {
        id: 'menu',
        label: t('search.action_menu'),
        keywords: 'menu configuracoes backup exportar importar settings',
        renderIcon: (color) => <Settings size={17} color={color} strokeWidth={2} />,
        run: () => {
          handleClose();
          router.push('/menu');
        },
      },
    ],
    [t, isDark, hideBalances, togglePrivacy, handleClose, onNewTransaction, pathname, router, toggleTheme],
  );

  const trimmedQuery = query.trim();
  const normalizedQuery = useMemo(() => normalizeSearchText(query), [query]);
  const parsedQuery = useMemo(() => parseSearchFilters(query), [query]);
  const trailingTag = useMemo(() => (visible ? getTrailingTagQuery(query) : null), [visible, query]);
  const currentMonthKey = toDateKey(new Date()).slice(0, 7);

  const tagSuggestions = useMemo(() => {
    if (!visible || !trailingTag) return [];
    const partial = trailingTag.partial;
    const activeTags = tags.filter((tag) => !tag.deletedAt && tag.name.trim().length > 0);
    const filtered = partial
      ? activeTags
          .filter((tag) => normalizeSearchText(tag.name).includes(partial))
          .sort((a, b) => {
            const aStarts = normalizeSearchText(a.name).startsWith(partial) ? 0 : 1;
            const bStarts = normalizeSearchText(b.name).startsWith(partial) ? 0 : 1;
            if (aStarts !== bStarts) return aStarts - bStarts;
            return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
          })
      : activeTags;
    return filtered.slice(0, 10);
  }, [visible, trailingTag, tags]);

  const suppressQuickAdd = useMemo(() => shouldSuppressQuickAdd(parsedQuery), [parsedQuery]);

  const quickAddPreview = useMemo<QuickAddPreview | null>(() => {
    if (!visible || !trimmedQuery || suppressQuickAdd) return null;
    return parseCommandPaletteQuickAdd({
      query: trimmedQuery,
      todayYmd: toDateKey(new Date()),
      tags,
      tagKeywords,
      creditCards,
    });
  }, [visible, trimmedQuery, suppressQuickAdd, tags, tagKeywords, creditCards]);

  const txHits = useMemo(() => {
    if (!visible || !trimmedQuery) return [];
    return searchTransactions({
      query: trimmedQuery,
      transactions,
      tags,
      creditCards,
      limit: 25,
    });
  }, [visible, trimmedQuery, transactions, tags, creditCards]);

  const filteredActions = useMemo(() => {
    if (suppressQuickAdd) return [];
    if (!trimmedQuery) return quickActions;
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return quickActions;
    return quickActions.filter((action) => {
      const haystack = `${normalizeSearchText(action.label)} ${action.keywords}`;
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [suppressQuickAdd, trimmedQuery, normalizedQuery, quickActions]);

  const hintChips = useMemo(() => {
    if (!visible || quickAddPreview) return [];
    const typeHint = t('search_filter.hint_type');
    const untaggedHint = t('search_filter.hint_untagged');
    const monthHint = `month:${currentMonthKey}`;
    const allHints = [
      { id: 'amount', label: '>100', snippet: '>100', active: parsedQuery.amountFilters.length > 0 },
      { id: 'type', label: typeHint, snippet: typeHint, active: parsedQuery.typeFilters.length > 0 },
      { id: 'tag', label: 'tag:', snippet: 'tag:', active: Boolean(trailingTag) },
      { id: 'untagged', label: untaggedHint, snippet: untaggedHint, active: parsedQuery.untagged },
      {
        id: 'month',
        label: monthHint,
        snippet: monthHint,
        active: parsedQuery.monthFilters.includes(currentMonthKey),
      },
    ];
    if (!trimmedQuery) {
      return allHints;
    }
    return allHints.filter((hint) => !hint.active);
  }, [visible, quickAddPreview, parsedQuery, t, currentMonthKey, trimmedQuery, trailingTag]);

  const handleInsertFilterHint = useCallback(
    (snippet: string) => {
      const base = query.trimEnd();
      const next = base.length > 0 ? `${base} ${snippet}` : snippet;
      handleQueryChange(next);
      inputRef.current?.focus();
    },
    [query, handleQueryChange],
  );

  const handleSelectTagSuggestion = useCallback(
    (tag: Tag) => {
      if (!trailingTag) return;
      const prefix = query.slice(0, trailingTag.start);
      const token = formatTagFilterToken(tag.name);
      handleQueryChange(`${prefix}${token} `);
      inputRef.current?.focus();
    },
    [trailingTag, query, handleQueryChange],
  );

  const handleRemoveFilterChip = useCallback(
    (chip: SearchFilterChip) => {
      handleQueryChange(removeFilterToken(query, chip));
      inputRef.current?.focus();
    },
    [query, handleQueryChange],
  );

  const flatEntries = useMemo<PaletteEntry[]>(() => {
    if (!trimmedQuery) {
      return filteredActions.map((action) => ({
        kind: 'action' as const,
        key: `action-${action.id}`,
        action,
      }));
    }
    const items: PaletteEntry[] = [];
    if (quickAddPreview) {
      items.push({ kind: 'quick_add', key: 'quick-add', preview: quickAddPreview });
    }
    for (const hit of txHits) {
      items.push({ kind: 'tx', key: `tx-${hit.transaction.id}`, hit });
    }
    for (const action of filteredActions) {
      items.push({ kind: 'action', key: `action-${action.id}`, action });
    }
    return items;
  }, [trimmedQuery, quickAddPreview, txHits, filteredActions]);

  const activeIndex =
    flatEntries.length === 0 ? -1 : Math.min(selectedIndex, flatEntries.length - 1);

  const handleQuickAdd = useCallback(
    async (preview: QuickAddPreview) => {
      if (savingRef.current) return;
      savingRef.current = true;
      try {
        const createdIds = await createQuickTransaction({
          amount: preview.amount,
          description: preview.description,
          dateYmd: preview.dateYmd,
          type: preview.type,
          tagId: preview.tagId,
          cardId: preview.cardId,
          installments: preview.installments,
        });
        handleClose();
        showToast({
          message: formatQuickAddToastMessage({
            templateSingle: t('toast.quick_added'),
            templateInstallments: t('toast.quick_added_installments'),
            description: preview.description,
            formattedAmount: formatCurrency(preview.amount, language),
            installments: preview.installments,
            tagName: preview.tagName,
          }),
          actionLabel: t('toast.undo'),
          onAction: () => {
            void softDeleteTransactions(createdIds).catch(() => {
              appAlert(t('common.error'), t('tx.delete_error'));
            });
          },
        });
      } catch {
        appAlert(t('common.error'), t('tx.save_error'));
      } finally {
        savingRef.current = false;
      }
    },
    [handleClose, language, t],
  );

  const executeEntry = useCallback(
    (entry: PaletteEntry) => {
      if (entry.kind === 'quick_add') {
        void handleQuickAdd(entry.preview);
      } else if (entry.kind === 'action') {
        entry.action.run();
      } else {
        handleClose();
        onOpenTransaction(entry.hit.transaction);
      }
    },
    [handleClose, handleQuickAdd, onOpenTransaction],
  );

  useEffect(() => {
    if (Platform.OS !== 'web' || !visible || typeof window === 'undefined') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        if (flatEntries.length === 0) return;
        e.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % flatEntries.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        if (flatEntries.length === 0) return;
        e.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
        return;
      }
      if (e.key === 'Enter') {
        if (e.isComposing) return;
        const target = e.target;
        if (
          typeof HTMLElement !== 'undefined' &&
          target instanceof HTMLElement &&
          (target.tagName === 'INPUT' || Boolean(target.closest('button, [role="button"]')))
        ) {
          return;
        }
        if (activeIndex < 0 || activeIndex >= flatEntries.length) return;
        e.preventDefault();
        executeEntry(flatEntries[activeIndex]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, flatEntries, activeIndex, executeEntry]);

  const getTypeFallbackLabel = (type: Transaction['type']): string => {
    switch (type) {
      case 'income':
        return t('filter.income');
      case 'expense':
        return t('filter.expense');
      case 'daily':
        return t('filter.daily');
      case 'savings':
        return t('filter.savings');
      case 'credit':
        return t('filter.credit');
    }
  };

  const getAmountColor = (type: Transaction['type']): string => {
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

  const formatTxDate = (date: Date | string): string => {
    const parsed = toLocalNoonDate(date);
    if (Number.isNaN(parsed.getTime())) return '';
    return format(parsed, 'dd/MM/yyyy');
  };

  const txStartIndex = quickAddPreview ? 1 : 0;
  const actionStartIndex = trimmedQuery ? txStartIndex + txHits.length : 0;
  const isQuickAddActive = activeIndex >= 0 && flatEntries[activeIndex]?.kind === 'quick_add';

  return (
    <ResponsiveModal
      visible={visible}
      onClose={handleClose}
      maxWidth={560}
      maxHeight="80%"
      sheetStyle={{ padding: 0 }}
    >
      <View style={styles.container}>
        {/* Search Input Header */}
        <View style={[styles.searchBar, { borderBottomColor: colors.border }]}>
          <Search size={18} color={colors.textSecondary} />
          <TextInput
            ref={inputRef}
            value={query}
            onChangeText={handleQueryChange}
            placeholder={t('search.placeholder')}
            placeholderTextColor={colors.textMuted}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="go"
            onSubmitEditing={() => {
              if (activeIndex >= 0 && activeIndex < flatEntries.length) {
                executeEntry(flatEntries[activeIndex]);
              }
            }}
            accessibilityLabel={t('search.trigger')}
            style={[
              styles.searchInput,
              { color: colors.textPrimary },
              Platform.OS === 'web'
                ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                : null,
            ]}
          />
          {query.length > 0 && (
            <Pressable
              onPress={() => handleQueryChange('')}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={t('search.clear')}
              style={({ pressed }) => [
                styles.clearBtn,
                { backgroundColor: colors.surface, opacity: pressed ? 0.7 : 1 },
              ]}
            >
              <X size={14} color={colors.textSecondary} />
            </Pressable>
          )}
        </View>

        {/* Active Filter Pills, Tag Autocomplete & Syntax Hint Chips */}
        {(parsedQuery.chips.length > 0 || hintChips.length > 0 || tagSuggestions.length > 0) && (
          <View style={[styles.filterBar, { borderBottomColor: colors.border }]}>
            {tagSuggestions.length > 0 && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={[
                  styles.filterChipsContent,
                  (parsedQuery.chips.length > 0 || hintChips.length > 0) && styles.tagSuggestionsRow,
                ]}
              >
                {tagSuggestions.map((tag) => (
                  <Pressable
                    key={tag.id}
                    onPress={() => handleSelectTagSuggestion(tag)}
                    hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('sd_v2.tag_autocomplete_a11y'), {
                      tag: tag.name,
                    })}
                    style={({ pressed }) => [
                      styles.filterChip,
                      styles.tagSuggestionChip,
                      {
                        backgroundColor: colors.surface,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.tagDot,
                        { backgroundColor: tag.color || colors.brand },
                      ]}
                    />
                    <Text
                      numberOfLines={1}
                      style={[styles.filterChipText, { color: colors.textPrimary }]}
                    >
                      {tag.name}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            {(parsedQuery.chips.length > 0 || hintChips.length > 0) && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={styles.filterChipsContent}
              >
                {parsedQuery.chips.map((chip, idx) => {
                  const invalidColor = isDark ? colors.redDark : colors.red;
                  const isInvalid = !chip.isValid;
                  const validBorderColor = isDark ? colors.brand : colors.brandText;
                  return (
                    <Pressable
                      key={`${chip.kind}-${chip.start}-${chip.end}-${idx}`}
                      onPress={() => handleRemoveFilterChip(chip)}
                      hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                      accessibilityRole="button"
                      accessibilityLabel={interpolate(
                        t(
                          isInvalid
                            ? 'search_filter.remove_invalid_a11y'
                            : 'search_filter.remove_a11y',
                        ),
                        { filter: chip.raw },
                      )}
                      style={({ pressed }) => [
                        styles.filterChip,
                        {
                          backgroundColor: isInvalid
                            ? hexToRgba(invalidColor, isDark ? 0.16 : 0.1)
                            : colors.brandSoft,
                          borderColor: isInvalid ? invalidColor : validBorderColor,
                          opacity: pressed ? 0.72 : 1,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[styles.filterChipText, { color: colors.textPrimary }]}
                      >
                        {chip.raw}
                      </Text>
                      <X
                        size={12}
                        color={isInvalid ? invalidColor : colors.textPrimary}
                        strokeWidth={2.4}
                      />
                    </Pressable>
                  );
                })}
                {hintChips.map((hint) => (
                  <Pressable
                    key={hint.id}
                    onPress={() => handleInsertFilterHint(hint.snippet)}
                    hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('search_filter.insert_a11y'), {
                      filter: hint.label,
                    })}
                    style={({ pressed }) => [
                      styles.filterChip,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.filterChipText, { color: colors.textSecondary }]}
                    >
                      {hint.label}
                    </Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        )}

        {/* Results Body */}
        <ScrollView
          style={styles.resultsScroll}
          contentContainerStyle={styles.resultsContent}
          keyboardShouldPersistTaps="handled"
        >
          {quickAddPreview && (
            <View style={styles.section}>
              <Text style={[styles.sectionTitle, { color: colors.brandText }]}>
                {t('search.quick_add_section')}
              </Text>
              {(() => {
                const isSelected = activeIndex === 0;
                const formattedTotal = formatCurrency(quickAddPreview.amount, language);
                const typeLabel = getTypeFallbackLabel(quickAddPreview.type);
                const a11yLabel = interpolate(t('search.quick_add_a11y'), {
                  description: quickAddPreview.description,
                  amount: formattedTotal,
                  type: typeLabel,
                });

                return (
                  <Pressable
                    onPress={() => {
                      void handleQuickAdd(quickAddPreview);
                    }}
                    onHoverIn={Platform.OS === 'web' ? () => setSelectedIndex(0) : undefined}
                    accessibilityRole="button"
                    accessibilityLabel={a11yLabel}
                    style={({ pressed, hovered }: WebPressableState) => [
                      styles.row,
                      {
                        backgroundColor: isSelected
                          ? colors.brandSoft
                          : hovered
                            ? colors.surface
                            : 'transparent',
                        borderColor: isSelected ? colors.brand : colors.border,
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <View style={styles.txLeft}>
                      <View
                        style={[
                          styles.quickAddBadge,
                          {
                            backgroundColor: isSelected ? colors.brand : colors.brandSoft,
                          },
                        ]}
                      >
                        <Plus
                          size={16}
                          color={isSelected ? colors.brandOn : colors.brandText}
                          strokeWidth={2.4}
                        />
                      </View>
                      <View style={styles.txInfo}>
                        <Text
                          numberOfLines={1}
                          style={[styles.rowTitle, { color: colors.textPrimary }]}
                        >
                          {quickAddPreview.description}
                        </Text>
                        <View style={styles.txMetaRow}>
                          <View style={styles.quickAddTypeMeta}>
                            <TypeIcon type={quickAddPreview.type} size={13} />
                            <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                              {typeLabel}
                            </Text>
                          </View>
                          {quickAddPreview.tagName ? (
                            <View
                              style={[
                                styles.tagPill,
                                {
                                  backgroundColor: colors.surface,
                                  borderColor: colors.border,
                                },
                              ]}
                            >
                              {quickAddPreview.tagColor ? (
                                <View
                                  style={[
                                    styles.tagDot,
                                    { backgroundColor: quickAddPreview.tagColor },
                                  ]}
                                />
                              ) : null}
                              <Text
                                numberOfLines={1}
                                style={[styles.tagText, { color: colors.textSecondary }]}
                              >
                                {quickAddPreview.tagName}
                              </Text>
                            </View>
                          ) : null}
                          {quickAddPreview.cardName ? (
                            <Text
                              numberOfLines={1}
                              style={[styles.metaText, { color: colors.textSecondary }]}
                            >
                              · {quickAddPreview.cardName}
                            </Text>
                          ) : null}
                          {quickAddPreview.installments &&
                          quickAddPreview.perInstallmentAmount !== null ? (
                            <View
                              style={[
                                styles.tagPill,
                                {
                                  backgroundColor: colors.surface,
                                  borderColor: colors.border,
                                },
                              ]}
                            >
                              <Text
                                numberOfLines={1}
                                style={[styles.tagText, { color: colors.textSecondary }]}
                              >
                                {quickAddPreview.installments}x ·{' '}
                                {formatCurrency(quickAddPreview.perInstallmentAmount, language)}
                              </Text>
                            </View>
                          ) : null}
                          <Text style={[styles.metaText, { color: colors.textMuted }]}>
                            · {t('search.quick_add_today')}
                          </Text>
                        </View>
                      </View>
                    </View>
                    <View style={styles.quickAddRight}>
                      <Text
                        style={[
                          styles.txAmount,
                          { color: getAmountColor(quickAddPreview.type) },
                        ]}
                      >
                        {formattedTotal}
                      </Text>
                      {Platform.OS === 'web' && (
                        <View
                          style={[
                            styles.kbdBadge,
                            {
                              backgroundColor: isSelected ? colors.brand : colors.surface,
                              borderColor: isSelected ? colors.brand : colors.border,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.kbdText,
                              { color: isSelected ? colors.brandOn : colors.textSecondary },
                            ]}
                          >
                            ↵
                          </Text>
                        </View>
                      )}
                    </View>
                  </Pressable>
                );
              })()}
            </View>
          )}

          {trimmedQuery.length > 0 && txHits.length > 0 && (
            <View style={styles.section}>
              <Text style={[styles.sectionTitle, { color: colors.textMuted }]}>
                {t('search.transactions')} ({txHits.length})
              </Text>
              {txHits.map((hit, idx) => {
                const flatIdx = txStartIndex + idx;
                const isSelected = activeIndex === flatIdx;
                const label = hit.transaction.description?.trim()
                  ? hit.transaction.description
                  : getTypeFallbackLabel(hit.transaction.type);
                const dateStr = formatTxDate(hit.transaction.date);

                return (
                  <Pressable
                    key={hit.transaction.id}
                    onPress={() => {
                      handleClose();
                      onOpenTransaction(hit.transaction);
                    }}
                    onHoverIn={Platform.OS === 'web' ? () => setSelectedIndex(flatIdx) : undefined}
                    accessibilityRole="button"
                    accessibilityLabel={`${label} ${formatCurrency(hit.transaction.amount, language)}`}
                    style={({ pressed, hovered }: WebPressableState) => [
                      styles.row,
                      {
                        backgroundColor: isSelected
                          ? colors.brandSoft
                          : hovered
                            ? colors.surface
                            : 'transparent',
                        borderColor: isSelected ? colors.brand : 'transparent',
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <View style={styles.txLeft}>
                      <View style={styles.iconSlot}>
                        <TypeIcon type={hit.transaction.type} size={20} />
                      </View>
                      <View style={styles.txInfo}>
                        <Text
                          numberOfLines={1}
                          style={[styles.rowTitle, { color: colors.textPrimary }]}
                        >
                          {label}
                        </Text>
                        <View style={styles.txMetaRow}>
                          {dateStr ? (
                            <Text style={[styles.metaText, { color: colors.textMuted }]}>
                              {dateStr}
                            </Text>
                          ) : null}
                          {hit.tagName ? (
                            <View
                              style={[
                                styles.tagPill,
                                {
                                  backgroundColor: colors.surface,
                                  borderColor: colors.border,
                                },
                              ]}
                            >
                              {hit.tagColor ? (
                                <View
                                  style={[styles.tagDot, { backgroundColor: hit.tagColor }]}
                                />
                              ) : null}
                              <Text
                                numberOfLines={1}
                                style={[styles.tagText, { color: colors.textSecondary }]}
                              >
                                {hit.tagName}
                              </Text>
                            </View>
                          ) : null}
                          {hit.cardName ? (
                            <Text
                              numberOfLines={1}
                              style={[styles.metaText, { color: colors.textSecondary }]}
                            >
                              · {hit.cardName}
                            </Text>
                          ) : null}
                        </View>
                      </View>
                    </View>
                    <Text
                      style={[
                        styles.txAmount,
                        { color: getAmountColor(hit.transaction.type) },
                      ]}
                    >
                      {formatMoney(hit.transaction.amount, language)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          )}

          {filteredActions.length > 0 && (
            <View style={styles.section}>
              <Text style={[styles.sectionTitle, { color: colors.textMuted }]}>
                {t('search.quick_actions')}
              </Text>
              {filteredActions.map((action, idx) => {
                const flatIdx = actionStartIndex + idx;
                const isSelected = activeIndex === flatIdx;
                return (
                  <Pressable
                    key={action.id}
                    onPress={action.run}
                    onHoverIn={Platform.OS === 'web' ? () => setSelectedIndex(flatIdx) : undefined}
                    accessibilityRole="button"
                    accessibilityLabel={action.label}
                    style={({ pressed, hovered }: WebPressableState) => [
                      styles.row,
                      {
                        backgroundColor: isSelected
                          ? colors.brandSoft
                          : hovered
                            ? colors.surface
                            : 'transparent',
                        borderColor: isSelected ? colors.brand : 'transparent',
                        opacity: pressed ? 0.78 : 1,
                      },
                    ]}
                  >
                    <View style={styles.actionLeft}>
                      <View
                        style={[
                          styles.actionIconBadge,
                          {
                            backgroundColor: isSelected ? colors.bg : colors.surface,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        {action.renderIcon(isSelected ? colors.brandText : colors.textSecondary)}
                      </View>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.rowTitle,
                          { color: isSelected ? colors.brandText : colors.textPrimary },
                        ]}
                      >
                        {action.label}
                      </Text>
                    </View>
                    {Platform.OS === 'web' && action.shortcut ? (
                      <View
                        style={[
                          styles.kbdBadge,
                          {
                            backgroundColor: colors.surface,
                            borderColor: colors.border,
                          },
                        ]}
                      >
                        <Text style={[styles.kbdText, { color: colors.textSecondary }]}>
                          {action.shortcut}
                        </Text>
                      </View>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          )}

          {flatEntries.length === 0 && (
            <View style={styles.emptyState}>
              <Search size={28} color={colors.textMuted} />
              <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                {t('search.no_results')}
              </Text>
              <Text style={[styles.emptyHint, { color: colors.textMuted }]}>
                {parsedQuery.hasInvalidFilter
                  ? t('search_filter.invalid_hint')
                  : t('search.no_results_hint')}
              </Text>
            </View>
          )}
        </ScrollView>

        {/* Web Keyboard Hints Footer */}
        {Platform.OS === 'web' && (
          <View
            style={[
              styles.footer,
              { backgroundColor: colors.surface, borderTopColor: colors.border },
            ]}
          >
            <Text style={[styles.footerHint, { color: colors.textMuted }]}>
              {t('shortcuts.hint_navigate')}
            </Text>
            <Text style={[styles.footerDot, { color: colors.textGhost }]}>·</Text>
            <Text style={[styles.footerHint, { color: colors.textMuted }]}>
              {isQuickAddActive ? t('shortcuts.hint_quick_add') : t('shortcuts.hint_select')}
            </Text>
            <Text style={[styles.footerDot, { color: colors.textGhost }]}>·</Text>
            <Text style={[styles.footerHint, { color: colors.textMuted }]}>
              {t('shortcuts.hint_close')}
            </Text>
          </View>
        )}
      </View>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  container: {
    flexShrink: 1,
    width: '100%',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  filterBar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  filterChipsContent: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  tagSuggestionsRow: {
    paddingBottom: 2,
  },
  tagSuggestionChip: {
    borderWidth: 0,
  },
  filterChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    borderWidth: 1,
    maxWidth: 220,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    fontWeight: '500',
    paddingVertical: 2,
  },
  clearBtn: {
    width: 24,
    height: 24,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resultsScroll: {
    maxHeight: 420,
  },
  resultsContent: {
    padding: 10,
    gap: 12,
  },
  section: {
    gap: 4,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
  },
  txLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconSlot: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickAddBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickAddTypeMeta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  quickAddRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  txInfo: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  txMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
  },
  metaText: {
    fontSize: 12,
    fontWeight: '500',
  },
  tagPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    maxWidth: 140,
  },
  tagDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  tagText: {
    fontSize: 11,
    fontWeight: '600',
  },
  txAmount: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  actionLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  actionIconBadge: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kbdBadge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kbdText: {
    fontSize: 11,
    fontWeight: '700',
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 36,
    paddingHorizontal: 20,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyHint: {
    fontSize: 13,
    textAlign: 'center',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 14,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerHint: {
    fontSize: 11,
    fontWeight: '600',
  },
  footerDot: {
    fontSize: 11,
  },
});
