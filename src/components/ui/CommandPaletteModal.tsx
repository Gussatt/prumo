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
  CreditCard as CreditCardIcon,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  Target,
  TrendingUp,
  X,
} from 'lucide-react-native';
import type { Transaction } from '../../db/db';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useAppTheme } from '../../styles/theme';
import { toLocalNoonDate } from '../../utils/dateKey';
import { formatCurrency } from '../../utils/format';
import { emitJumpToToday } from '../../utils/jumpTodayBus';
import {
  normalizeSearchText,
  searchTransactions,
  type TransactionSearchHit,
} from '../../utils/transactionSearch';
import { TypeIcon } from '../Ledger/TypeIcon';
import { ResponsiveModal, isAnyWebModalOpen } from './ResponsiveModal';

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
  const router = useRouter();
  const pathname = usePathname();
  const { transactions, tags, creditCards } = useFinanceData();

  const [visible, setVisible] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<TextInput>(null);
  const visibleRef = useRef(visible);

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
    [t, isDark, handleClose, onNewTransaction, pathname, router, toggleTheme],
  );

  const trimmedQuery = query.trim();
  const normalizedQuery = useMemo(() => normalizeSearchText(query), [query]);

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
    if (!trimmedQuery) return quickActions;
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return quickActions;
    return quickActions.filter((action) => {
      const haystack = `${normalizeSearchText(action.label)} ${action.keywords}`;
      return tokens.every((tok) => haystack.includes(tok));
    });
  }, [trimmedQuery, normalizedQuery, quickActions]);

  const flatEntries = useMemo<PaletteEntry[]>(() => {
    if (!trimmedQuery) {
      return filteredActions.map((action) => ({
        kind: 'action' as const,
        key: `action-${action.id}`,
        action,
      }));
    }
    const items: PaletteEntry[] = [];
    for (const hit of txHits) {
      items.push({ kind: 'tx', key: `tx-${hit.transaction.id}`, hit });
    }
    for (const action of filteredActions) {
      items.push({ kind: 'action', key: `action-${action.id}`, action });
    }
    return items;
  }, [trimmedQuery, txHits, filteredActions]);

  const activeIndex =
    flatEntries.length === 0 ? -1 : Math.min(selectedIndex, flatEntries.length - 1);

  const executeEntry = useCallback(
    (entry: PaletteEntry) => {
      if (entry.kind === 'action') {
        entry.action.run();
      } else {
        handleClose();
        onOpenTransaction(entry.hit.transaction);
      }
    },
    [handleClose, onOpenTransaction],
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

  const actionStartIndex = trimmedQuery ? txHits.length : 0;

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

        {/* Results Body */}
        <ScrollView
          style={styles.resultsScroll}
          contentContainerStyle={styles.resultsContent}
          keyboardShouldPersistTaps="handled"
        >
          {trimmedQuery.length > 0 && txHits.length > 0 && (
            <View style={styles.section}>
              <Text style={[styles.sectionTitle, { color: colors.textMuted }]}>
                {t('search.transactions')} ({txHits.length})
              </Text>
              {txHits.map((hit, idx) => {
                const isSelected = activeIndex === idx;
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
                    onHoverIn={Platform.OS === 'web' ? () => setSelectedIndex(idx) : undefined}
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
                      {formatCurrency(hit.transaction.amount, language)}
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
                {t('search.no_results_hint')}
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
              {t('shortcuts.hint_select')}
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
  searchInput: {
    flex: 1,
    fontSize: 15,
    fontWeight: '500',
    paddingVertical: 2,
  },
  clearBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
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
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.6,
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
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: 999,
    borderWidth: 1,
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
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kbdBadge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 6,
    borderWidth: 1,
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
    borderTopWidth: 1,
  },
  footerHint: {
    fontSize: 11,
    fontWeight: '600',
  },
  footerDot: {
    fontSize: 11,
  },
});
