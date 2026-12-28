import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type PressableStateCallbackType,
  type ViewStyle,
} from 'react-native';
import { addDays, endOfDay, endOfMonth, format, isAfter, startOfDay, startOfMonth } from 'date-fns';
import { ChevronLeft, ChevronRight, CreditCard as CardIcon, Plus, RotateCw, X } from 'lucide-react-native';
import { useSQL, type CreditCard, type Tag, type Transaction } from '../../db/db';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { TypeIcon, type TransactionType } from './TypeIcon';
import { TagTrapezoid } from './TagTrapezoid';
import { AppIcon } from '../AppIcon';
import { formatMonthLong } from '../../utils/format';
import { toDateKey, toLocalNoonDate } from '../../utils/dateKey';
import { expandRecurringTransactions } from '../../utils/recurrence';
import { isTopWebModalOverlay, registerWebModalOverlay } from '../ui/ResponsiveModal';

export type DrawerFilterType = 'all' | TransactionType;

const IS_WEB = Platform.OS === 'web';
let nextDrawerOverlayId = 1;

type WebTransitionViewStyle = ViewStyle & {
  transition?: string;
};

interface BalanceMovementsDrawerProps {
  visible: boolean;
  onClose: () => void;
  date: Date;
  mode?: 'day' | 'month';
  initialFilter?: DrawerFilterType;
  dailyPredictionValue: number;
  onAddMovement: (type: TransactionType, dateKey: string) => void;
  onEditMovement: (sourceId: string) => void;
}

const FILTERS: { key: DrawerFilterType; pt: string; en: string }[] = [
  { key: 'all', pt: 'Todas', en: 'All' },
  { key: 'income', pt: 'Entradas', en: 'Income' },
  { key: 'expense', pt: 'Saídas', en: 'Expenses' },
  { key: 'daily', pt: 'Diários', en: 'Daily' },
  { key: 'savings', pt: 'Economias', en: 'Savings' },
  { key: 'credit', pt: 'Cartão', en: 'Card' },
];

export const BalanceMovementsDrawer: React.FC<BalanceMovementsDrawerProps> = ({
  visible,
  onClose,
  date,
  mode = 'day',
  initialFilter = 'all',
  dailyPredictionValue,
  onAddMovement,
  onEditMovement,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language } = useLanguage();
  const { formatMoney } = usePrivacy();
  const isPt = language === 'pt';

  const [prevVisible, setPrevVisible] = useState(visible);
  const [prevDateMs, setPrevDateMs] = useState(() => date.getTime());
  const [prevInitialFilter, setPrevInitialFilter] = useState<DrawerFilterType>(initialFilter);
  const [currentDate, setCurrentDate] = useState<Date>(date);
  const [filter, setFilter] = useState<DrawerFilterType>(initialFilter);
  const [rendered, setRendered] = useState(visible);
  const [entered, setEntered] = useState(() => (IS_WEB ? false : visible));
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wasVisibleRef = useRef(visible);
  const dialogRef = useRef<View>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [overlayId] = useState(() => `balance-drawer-${nextDrawerOverlayId++}`);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const dateMs = date.getTime();
  if (visible !== prevVisible || dateMs !== prevDateMs || initialFilter !== prevInitialFilter) {
    setPrevVisible(visible);
    setPrevDateMs(dateMs);
    setPrevInitialFilter(initialFilter);
    if (visible) {
      setCurrentDate(date);
      setFilter(initialFilter);
    }
    if (visible !== prevVisible) {
      if (visible) {
        setRendered(true);
        setEntered(!IS_WEB);
      } else {
        setEntered(false);
        if (!IS_WEB) {
          setRendered(false);
        }
      }
    }
  }

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    let raf1: number | undefined;
    let raf2: number | undefined;

    if (visible) {
      wasVisibleRef.current = true;
      if (IS_WEB && typeof requestAnimationFrame !== 'undefined') {
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => {
            setEntered(true);
          });
        });
      }
    } else if (wasVisibleRef.current) {
      wasVisibleRef.current = false;
      if (IS_WEB) {
        timerRef.current = setTimeout(() => {
          setRendered(false);
        }, 200);
      }
    }

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (raf1 !== undefined && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(raf1);
      }
      if (raf2 !== undefined && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(raf2);
      }
    };
  }, [visible]);

  useEffect(() => {
    if (!IS_WEB || typeof document === 'undefined' || typeof window === 'undefined') return;
    if (!visible) {
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected && typeof prev.focus === 'function') {
        prev.focus();
      }
      return;
    }

    const focusableSelector =
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const unregister = registerWebModalOverlay(overlayId);
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const focusRaf = requestAnimationFrame(() => {
      if (!isTopWebModalOverlay(overlayId)) return;
      const dialogEl = dialogRef.current as unknown as HTMLElement | null;
      if (!dialogEl || dialogEl.contains(document.activeElement)) return;
      const focusables = Array.from(
        dialogEl.querySelectorAll<HTMLElement>(focusableSelector),
      ).filter((el) => el.getAttribute('aria-hidden') !== 'true');
      if (focusables.length > 0) {
        focusables[0].focus();
      } else {
        dialogEl.focus();
      }
    });

    const onKey = (e: KeyboardEvent) => {
      if (!isTopWebModalOverlay(overlayId)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (e.key === 'Tab') {
        const dialogEl = dialogRef.current as unknown as HTMLElement | null;
        if (!dialogEl) return;
        const focusables = Array.from(
          dialogEl.querySelectorAll<HTMLElement>(focusableSelector),
        ).filter((el) => el.getAttribute('aria-hidden') !== 'true');
        if (focusables.length === 0) {
          e.preventDefault();
          dialogEl.focus();
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !dialogEl.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !dialogEl.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(focusRaf);
      window.removeEventListener('keydown', onKey);
      unregister();
    };
  }, [visible, overlayId]);

  const allTransactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC',
  );
  const tags = useSQL<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL');
  const cards = useSQL<CreditCard>('SELECT * FROM credit_cards WHERE deleted_at IS NULL');

  const tagMap = useMemo(() => new Map(tags.map((tg) => [tg.id, tg])), [tags]);
  const cardMap = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  const expanded = useMemo(() => {
    if (!visible && !rendered) return [];
    const start = mode === 'month' ? startOfMonth(currentDate) : startOfDay(currentDate);
    const end = mode === 'month' ? endOfMonth(currentDate) : endOfDay(currentDate);
    return expandRecurringTransactions(allTransactions, start, end);
  }, [visible, rendered, allTransactions, currentDate, mode]);

  const filtered = useMemo(
    () => (filter === 'all' ? expanded : expanded.filter((tx) => tx.type === filter)),
    [expanded, filter],
  );

  const showVirtualDailyBanner = useMemo(() => {
    if (mode !== 'day') return false;
    if (filter !== 'all' && filter !== 'daily') return false;
    if (dailyPredictionValue <= 0) return false;
    const isFuture = isAfter(startOfDay(currentDate), startOfDay(new Date()));
    const hasRealDaily = expanded.some((tx) => tx.type === 'daily');
    return isFuture && !hasRealDaily;
  }, [mode, filter, dailyPredictionValue, currentDate, expanded]);

  if (!rendered) return null;

  const dateKey = toDateKey(currentDate);
  const addType: TransactionType = filter === 'all' ? 'expense' : filter;

  return (
    <Modal visible={rendered} transparent animationType="none" onRequestClose={onClose}>
      <View
        style={[
          styles.backdrop,
          IS_WEB
            ? ({
                opacity: entered ? 1 : 0,
                transition: 'opacity 180ms ease-out',
              } as WebTransitionViewStyle)
            : undefined,
        ]}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View
          ref={dialogRef}
          accessibilityViewIsModal
          {...(IS_WEB
            ? {
                role: 'dialog',
                'aria-modal': true,
                tabIndex: -1,
              }
            : {})}
          style={[
            styles.drawer,
            {
              backgroundColor: colors.bg,
              borderLeftColor: colors.border,
            },
            IS_WEB
              ? ({
                  transform: [{ translateX: entered ? 0 : 384 }],
                  transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                } as WebTransitionViewStyle)
              : undefined,
          ]}
        >
          {/* Drawer Header */}
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={isPt ? 'Fechar' : 'Close'}
              style={styles.iconBtn}
            >
              <X size={20} color={colors.textPrimary} />
            </Pressable>

            {mode === 'day' ? (
              <View style={styles.dayStepper}>
                <Pressable
                  onPress={() => setCurrentDate((d) => addDays(d, -1))}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={isPt ? 'Dia anterior' : 'Previous day'}
                  style={styles.iconBtn}
                >
                  <ChevronLeft size={18} color={colors.textPrimary} />
                </Pressable>
                <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
                  {format(currentDate, 'dd/MM/yyyy')}
                </Text>
                <Pressable
                  onPress={() => setCurrentDate((d) => addDays(d, 1))}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={isPt ? 'Próximo dia' : 'Next day'}
                  style={styles.iconBtn}
                >
                  <ChevronRight size={18} color={colors.textPrimary} />
                </Pressable>
              </View>
            ) : (
              <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
                {formatMonthLong(currentDate, language)}/{currentDate.getFullYear()}
              </Text>
            )}

            <Pressable
              onPress={() => onAddMovement(addType, dateKey)}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel={isPt ? 'Adicionar movimentação' : 'Add movement'}
              style={[styles.addCircle, { backgroundColor: colors.textPrimary }]}
            >
              <Plus size={16} color={colors.bg} />
            </Pressable>
          </View>

          {/* Filter Pills */}
          <View style={[styles.filterBar, { borderBottomColor: colors.border }]}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterScroll}>
              {FILTERS.map((f) => {
                const active = filter === f.key;
                return (
                  <Pressable
                    key={f.key}
                    onPress={() => setFilter(f.key)}
                    hitSlop={{ top: 8, bottom: 8 }}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    style={[
                      styles.filterPill,
                      {
                        backgroundColor: active ? colors.textPrimary : colors.surface,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.filterPillText,
                        { color: active ? colors.bg : colors.textSecondary },
                      ]}
                    >
                      {isPt ? f.pt : f.en}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>

          {/* Body */}
          <ScrollView contentContainerStyle={styles.listContent}>
            {showVirtualDailyBanner && (
              <View
                style={[
                  styles.forecastCard,
                  { backgroundColor: colors.surface },
                ]}
              >
                <View style={styles.forecastHeader}>
                  <AppIcon
                    name="previsao_diario"
                    size={18}
                    color={isDark ? colors.pinkDark : colors.pink}
                  />
                  <Text style={[styles.forecastTitle, { color: colors.textPrimary }]}>
                    {isPt ? 'Meta diária' : 'Daily target'}
                  </Text>
                  <Text
                    style={[
                      styles.forecastAmount,
                      { color: isDark ? colors.pinkDark : colors.pink },
                    ]}
                  >
                    {formatMoney(dailyPredictionValue, language)}
                  </Text>
                </View>
                <Text style={[styles.forecastDesc, { color: colors.textSecondary }]}>
                  {isPt
                    ? 'Valor projetado automaticamente enquanto não houver gasto diário lançado neste dia.'
                    : 'Automatically projected until a real daily expense is recorded on this day.'}
                </Text>
              </View>
            )}

            {filtered.length === 0 ? (
              <View style={styles.emptyWrap}>
                <Text style={[styles.emptyText, { color: colors.textMuted }]}>
                  {isPt ? 'nenhuma movimentação registrada.' : 'no movements recorded.'}
                </Text>
              </View>
            ) : (
              filtered.map((tx, idx) => {
                const tag = tx.tagId ? tagMap.get(tx.tagId) : undefined;
                const card = tx.cardId ? cardMap.get(tx.cardId) : undefined;
                return (
                  <Pressable
                    key={tx.id}
                    onPress={() => onEditMovement(tx.sourceId)}
                    accessibilityRole="button"
                    style={({
                      pressed,
                      hovered,
                    }: PressableStateCallbackType & { hovered?: boolean }) => [
                      styles.txCard,
                      {
                        backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                        borderBottomColor: colors.border,
                        borderBottomWidth:
                          idx < filtered.length - 1 ? StyleSheet.hairlineWidth : 0,
                      },
                    ]}
                  >
                    <View style={styles.txLeft}>
                      <TypeIcon type={tx.type as TransactionType} size={18} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          style={[styles.txDesc, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {tx.description || (isPt ? 'sem descrição' : 'no description')}
                        </Text>
                        <View style={styles.metaRow}>
                          {mode === 'month' && (
                            <Text style={[styles.metaText, { color: colors.textMuted }]}>
                              {format(toLocalNoonDate(tx.date), 'dd/MM')}
                            </Text>
                          )}
                          {tag && (
                            <View style={styles.metaBadge}>
                              <TagTrapezoid
                                color={tag.color || (isDark ? colors.greenDark : colors.green)}
                                size={11}
                              />
                              <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                                {tag.name}
                              </Text>
                            </View>
                          )}
                          {card && (
                            <View style={styles.metaBadge}>
                              <CardIcon
                                size={11}
                                color={card.color || (isDark ? colors.purpleDark : colors.purple)}
                              />
                              <Text style={[styles.metaText, { color: colors.textSecondary }]}>
                                {card.name}
                              </Text>
                            </View>
                          )}
                          {tx.isRecurring && <RotateCw size={11} color={colors.textMuted} />}
                        </View>
                      </View>
                    </View>

                    <Text
                      style={[
                        styles.txAmount,
                        {
                          color:
                            tx.type === 'income'
                              ? isDark
                                ? colors.greenDark
                                : colors.green
                              : colors.textPrimary,
                        },
                      ]}
                    >
                      {formatMoney(Number(tx.amount), language)}
                    </Text>
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(29, 31, 35, 0.36)',
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  drawer: {
    width: 384,
    maxWidth: '100%',
    height: '100%',
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  header: {
    height: 56,
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  iconBtn: { padding: 4 },
  dayStepper: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerTitle: {
    fontSize: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  addCircle: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterBar: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
  },
  filterScroll: {
    paddingHorizontal: 14,
    gap: 6,
  },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  filterPillText: { fontSize: 12, fontWeight: '700' },
  listContent: { paddingVertical: 12, paddingBottom: 40 },
  forecastCard: {
    borderRadius: 12,
    padding: 12,
    gap: 6,
    marginHorizontal: 14,
    marginBottom: 8,
  },
  forecastHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  forecastTitle: { flex: 1, fontSize: 13, fontWeight: '700' },
  forecastAmount: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  forecastDesc: { fontSize: 12, lineHeight: 17 },
  emptyWrap: { paddingVertical: 48, alignItems: 'center' },
  emptyText: { fontSize: 13 },
  txCard: {
    paddingHorizontal: 14,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  txLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10 },
  txDesc: { fontSize: 14, fontWeight: '600' },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 3, flexWrap: 'wrap' },
  metaBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  metaText: {
    fontSize: 12,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  txAmount: {
    flexShrink: 0,
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
