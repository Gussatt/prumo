import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type PressableStateCallbackType,
  type ViewStyle,
} from 'react-native';
import { format } from 'date-fns';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ChevronRight,
  CreditCard as CardIcon,
  Layers,
  RotateCw,
  X,
} from 'lucide-react-native';
import type { Tag } from '../../db/db';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import type { Language, TranslationKey } from '../../context/translations';
import { formatCurrency, getDateLocale } from '../../utils/format';
import { parseDateKey } from '../../utils/dateKey';
import { interpolate } from '../../utils/interpolate';
import type {
  CountdownUrgency,
  CreditCardStatementBreakdown,
  StatementCycleSummary,
  StatementKind,
} from '../../utils/creditCardCycle';
import { TagTrapezoid } from '../Ledger/TagTrapezoid';
import { isTopWebModalOverlay, registerWebModalOverlay } from '../ui/ResponsiveModal';

const IS_WEB = Platform.OS === 'web';
const DESKTOP_BREAKPOINT = 900;
let nextStatementDrawerId = 1;

type WebTransitionViewStyle = ViewStyle & {
  transition?: string;
};

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

export interface StatementTransactionsDrawerProps {
  visible: boolean;
  breakdown: CreditCardStatementBreakdown | null;
  kind: StatementKind;
  onChangeKind: (kind: StatementKind) => void;
  onClose: () => void;
  onEditTransaction: (sourceId: string) => void;
  tags: Tag[];
}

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

function formatDueCountdownText(
  daysUntil: number,
  t: (key: TranslationKey) => string,
): string {
  if (daysUntil <= 0) return t('cards.due_today');
  if (daysUntil === 1) return t('cards.due_tomorrow');
  return interpolate(t('cards.due_in_days'), { days: String(daysUntil) });
}

function formatCloseCountdownText(
  daysUntil: number,
  t: (key: TranslationKey) => string,
): string {
  if (daysUntil <= 0) return t('cards.closes_today');
  if (daysUntil === 1) return t('cards.closes_tomorrow');
  return interpolate(t('cards.closes_in_days'), { days: String(daysUntil) });
}

function resolveStatementByKind(
  breakdown: CreditCardStatementBreakdown,
  kind: StatementKind,
): StatementCycleSummary {
  if (kind === 'closed' && breakdown.closedStatement) {
    return breakdown.closedStatement;
  }
  if (kind === 'next') {
    return breakdown.nextStatement;
  }
  return breakdown.openStatement;
}

export const StatementTransactionsDrawer: React.FC<StatementTransactionsDrawerProps> = ({
  visible,
  breakdown,
  kind,
  onChangeKind,
  onClose,
  onEditTransaction,
  tags,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= DESKTOP_BREAKPOINT;

  const isOpen = visible && breakdown !== null;
  const [prevOpen, setPrevOpen] = useState(isOpen);
  const [rendered, setRendered] = useState(isOpen);
  const [entered, setEntered] = useState(() => (IS_WEB ? false : isOpen));
  const [lastBreakdown, setLastBreakdown] = useState<CreditCardStatementBreakdown | null>(
    breakdown,
  );
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wasOpenRef = useRef(isOpen);
  const dialogRef = useRef<View>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  const [overlayId] = useState(() => `statement-drawer-${nextStatementDrawerId++}`);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  if (breakdown && breakdown !== lastBreakdown) {
    setLastBreakdown(breakdown);
  }

  if (isOpen !== prevOpen) {
    setPrevOpen(isOpen);
    if (isOpen) {
      setRendered(true);
      setEntered(!IS_WEB);
    } else {
      setEntered(false);
      if (!IS_WEB) {
        setRendered(false);
      }
    }
  }

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    let raf1: number | undefined;
    let raf2: number | undefined;

    if (isOpen) {
      wasOpenRef.current = true;
      if (IS_WEB && typeof requestAnimationFrame !== 'undefined') {
        raf1 = requestAnimationFrame(() => {
          raf2 = requestAnimationFrame(() => {
            setEntered(true);
          });
        });
      }
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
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
  }, [isOpen]);

  useEffect(() => {
    if (!IS_WEB || typeof document === 'undefined' || typeof window === 'undefined') return;
    if (!isOpen) {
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
  }, [isOpen, overlayId]);

  const tagMap = useMemo(() => new Map(tags.map((tg) => [tg.id, tg])), [tags]);

  const activeBreakdown = breakdown ?? lastBreakdown;
  if (!rendered || !activeBreakdown) {
    return null;
  }

  const statement = resolveStatementByKind(activeBreakdown, kind);
  const activeKind: StatementKind = statement.kind;

  const availableTabs: { key: StatementKind; label: string; count: number }[] = [];
  if (activeBreakdown.closedStatement) {
    availableTabs.push({
      key: 'closed',
      label: t('cards.tab_closed'),
      count: activeBreakdown.closedStatement.transactionCount,
    });
  }
  availableTabs.push(
    {
      key: 'open',
      label: t('cards.tab_open'),
      count: activeBreakdown.openStatement.transactionCount,
    },
    {
      key: 'next',
      label: t('cards.tab_next'),
      count: activeBreakdown.nextStatement.transactionCount,
    },
  );

  const dangerColor = isDark ? colors.redDark : colors.red;
  const dangerBadgeText = ensureBadgeTextTone(dangerColor, isDark);
  const cardFallbackColor = isDark ? colors.purpleDark : colors.purple;
  const pillAlpha = isDark ? 0.18 : 0.12;

  const getUrgencyStyle = (urgency: CountdownUrgency | null) => {
    if (urgency === 'today') {
      return { bg: hexToRgba(dangerColor, pillAlpha), text: dangerBadgeText };
    }
    if (urgency === 'soon') {
      return { bg: hexToRgba(colors.amber, pillAlpha), text: colors.brandText };
    }
    return { bg: colors.cardBg, text: colors.textSecondary };
  };

  const countLabel =
    statement.transactionCount === 0
      ? t('cards.no_charges')
      : statement.transactionCount === 1
        ? t('cards.charges_one')
        : interpolate(t('cards.charges_many'), {
            count: String(statement.transactionCount),
          });

  const periodLabel = interpolate(t('cards.period_range'), {
    start: formatShortDate(statement.periodStartKey, language),
    end: formatShortDate(statement.periodEndKey, language),
  });

  const cardSwatchColor = activeBreakdown.card.color || cardFallbackColor;

  return (
    <Modal visible={rendered} transparent animationType="none" onRequestClose={onClose}>
      <View
        style={[
          styles.backdrop,
          isDesktop ? styles.backdropDesktop : styles.backdropMobile,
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
            isDesktop ? styles.drawerDesktop : styles.sheetMobile,
            {
              backgroundColor: colors.bg,
              borderColor: colors.border,
              paddingBottom: isDesktop ? 0 : Math.max(insets.bottom, 12),
            },
            IS_WEB
              ? ({
                  transform: isDesktop
                    ? [{ translateX: entered ? 0 : 420 }]
                    : [{ translateY: entered ? 0 : 320 }],
                  transition: 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                } as WebTransitionViewStyle)
              : undefined,
          ]}
        >
          {!isDesktop && (
            <View style={styles.grabberWrap}>
              <View style={[styles.grabber, { backgroundColor: colors.border }]} />
            </View>
          )}

          {/* Header */}
          <View style={[styles.header, { borderBottomColor: colors.border }]}>
            <View style={styles.headerLeft}>
              <View style={[styles.cardSwatch, { backgroundColor: cardSwatchColor }]}>
                <CardIcon size={15} color={getSwatchIconColor(cardSwatchColor)} />
              </View>
              <View style={styles.headerTitleWrap}>
                <Text
                  style={[styles.cardTitle, { color: colors.textPrimary }]}
                  numberOfLines={1}
                >
                  {activeBreakdown.card.name}
                </Text>
                <Text
                  style={[styles.periodSubtitle, { color: colors.textSecondary }]}
                  numberOfLines={1}
                >
                  {periodLabel}
                </Text>
              </View>
            </View>

            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={t('cards.a11y_close_drawer')}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.closeBtn,
                {
                  backgroundColor: hovered || pressed ? colors.surface : 'transparent',
                },
              ]}
            >
              <X size={20} color={colors.textPrimary} />
            </Pressable>
          </View>

          {/* Statement Switcher Tabs */}
          <View style={[styles.switcherBar, { borderBottomColor: colors.border }]}>
            <View
              style={[
                styles.segmentedWrap,
                { backgroundColor: colors.surface },
              ]}
            >
              {availableTabs.map((tab) => {
                const isActive = activeKind === tab.key;
                return (
                  <Pressable
                    key={tab.key}
                    onPress={() => onChangeKind(tab.key)}
                    hitSlop={{ top: 3, bottom: 3, left: 0, right: 0 }}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: isActive }}
                    style={({ pressed }: WebPressableState) => [
                      styles.segmentTab,
                      isActive && { backgroundColor: colors.textPrimary },
                      { opacity: pressed ? 0.8 : 1 },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentTabText,
                        { color: isActive ? colors.bg : colors.textSecondary },
                      ]}
                      numberOfLines={1}
                    >
                      {tab.label}
                      {tab.count > 0 ? ` (${tab.count})` : ''}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {/* Summary Strip */}
          <View
            style={[
              styles.summaryBanner,
              { backgroundColor: colors.surface, borderBottomColor: colors.border },
            ]}
          >
            <View style={styles.summaryTopRow}>
              <View style={styles.summaryAmountCol}>
                <Text style={[styles.summaryKindLabel, { color: colors.textSecondary }]}>
                  {activeKind === 'closed'
                    ? t('cards.statement_closed')
                    : activeKind === 'open'
                      ? t('cards.statement_open')
                      : t('cards.statement_next')}
                </Text>
                <Text
                  style={[styles.summaryTotal, { color: colors.textPrimary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.75}
                >
                  {formatCurrency(statement.total, language)}
                </Text>
              </View>

              <View
                style={[
                  styles.countPill,
                  { backgroundColor: colors.cardBg },
                ]}
              >
                <Text style={[styles.countPillText, { color: colors.textSecondary }]}>
                  {countLabel}
                </Text>
              </View>
            </View>

            {(statement.closingDateKey || statement.dueDateKey) && (
              <View style={styles.summaryDatesRow}>
                {statement.closingDateKey && (
                  <View
                    style={[
                      styles.datePill,
                      {
                        backgroundColor:
                          statement.daysUntilClose != null && statement.daysUntilClose >= 0
                            ? getUrgencyStyle(statement.closeUrgency).bg
                            : colors.cardBg,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.datePillText,
                        {
                          color:
                            statement.daysUntilClose != null && statement.daysUntilClose >= 0
                              ? getUrgencyStyle(statement.closeUrgency).text
                              : colors.textSecondary,
                        },
                      ]}
                      numberOfLines={1}
                    >
                      {statement.daysUntilClose != null && statement.daysUntilClose >= 0
                        ? `${formatCloseCountdownText(statement.daysUntilClose, t)} · ${formatShortDate(statement.closingDateKey, language)}`
                        : interpolate(t('cards.closes_short'), {
                            date: formatShortDate(statement.closingDateKey, language),
                          })}
                    </Text>
                  </View>
                )}

                {statement.dueDateKey && (
                  <View
                    style={[
                      styles.datePill,
                      {
                        backgroundColor: getUrgencyStyle(statement.dueUrgency).bg,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.datePillText,
                        { color: getUrgencyStyle(statement.dueUrgency).text },
                      ]}
                      numberOfLines={1}
                    >
                      {statement.daysUntilDue != null && statement.daysUntilDue >= 0
                        ? `${formatDueCountdownText(statement.daysUntilDue, t)} · ${formatShortDate(statement.dueDateKey, language)}`
                        : interpolate(t('cards.due_short'), {
                            date: formatShortDate(statement.dueDateKey, language),
                          })}
                    </Text>
                  </View>
                )}
              </View>
            )}
          </View>

          {/* Transactions List */}
          <ScrollView contentContainerStyle={styles.listContent}>
            {statement.transactions.length === 0 ? (
              <View style={styles.emptyWrap}>
                <CardIcon size={24} color={colors.textMuted} />
                <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
                  {t('cards.drawer_empty')}
                </Text>
                <Text style={[styles.emptySub, { color: colors.textMuted }]}>
                  {periodLabel}
                </Text>
              </View>
            ) : (
              <>
                {statement.transactions.map((item) => {
                  const tag = item.tagId ? tagMap.get(item.tagId) : undefined;
                  const hasInstallment =
                    item.installmentIndex != null && item.installmentTotal != null;
                  const displayDesc = item.description || t('cards.no_description');

                  return (
                    <Pressable
                      key={item.id}
                      onPress={() => onEditTransaction(item.sourceId)}
                      accessibilityRole="button"
                      accessibilityLabel={`${displayDesc}, ${formatCurrency(item.amount, language)}`}
                      style={({ pressed, hovered }: WebPressableState) => [
                        styles.txRow,
                        {
                          backgroundColor:
                            hovered || pressed ? colors.surface : 'transparent',
                          borderBottomColor: colors.border,
                        },
                      ]}
                    >
                      <View style={styles.txLeft}>
                        <Text
                          style={[styles.txDesc, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {displayDesc}
                        </Text>

                        <View style={styles.metaRow}>
                          <Text style={[styles.metaText, { color: colors.textMuted }]}>
                            {formatShortDate(item.purchaseDateKey, language)}
                          </Text>

                          {tag && (
                            <View style={styles.metaBadge}>
                              <TagTrapezoid color={tag.color || '#ADE695'} size={11} />
                              <Text
                                style={[styles.metaText, { color: colors.textSecondary }]}
                                numberOfLines={1}
                              >
                                {tag.name}
                              </Text>
                            </View>
                          )}

                          {hasInstallment && (
                            <View
                              style={[
                                styles.installmentPill,
                                { backgroundColor: colors.brandSoft },
                              ]}
                            >
                              <Layers size={10} color={colors.brandText} />
                              <Text
                                style={[
                                  styles.installmentText,
                                  { color: colors.brandText },
                                ]}
                              >
                                {interpolate(t('cards.installment_badge'), {
                                  index: String(item.installmentIndex),
                                  total: String(item.installmentTotal),
                                })}
                              </Text>
                            </View>
                          )}

                          {item.isRecurring && (
                            <RotateCw size={11} color={colors.textMuted} />
                          )}
                        </View>
                      </View>

                      <View style={styles.txRight}>
                        <Text
                          style={[styles.txAmount, { color: colors.textPrimary }]}
                          numberOfLines={1}
                        >
                          {formatCurrency(item.amount, language)}
                        </Text>
                        <ChevronRight size={14} color={colors.textMuted} />
                      </View>
                    </Pressable>
                  );
                })}

                <Text style={[styles.tapHint, { color: colors.textMuted }]}>
                  {t('cards.drawer_tap_hint')}
                </Text>
              </>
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
    backgroundColor: 'rgba(20, 22, 26, 0.42)',
  },
  backdropDesktop: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  backdropMobile: {
    justifyContent: 'flex-end',
  },
  drawerDesktop: {
    width: 420,
    maxWidth: '100%',
    height: '100%',
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  sheetMobile: {
    width: '100%',
    maxHeight: '86%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  grabberWrap: {
    alignItems: 'center',
    paddingTop: 10,
    paddingBottom: 2,
  },
  grabber: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  header: {
    minHeight: 58,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  cardSwatch: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  periodSubtitle: {
    fontSize: 12,
    marginTop: 1,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switcherBar: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  segmentedWrap: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 10,
    gap: 4,
  },
  segmentTab: {
    flex: 1,
    minWidth: 0,
    minHeight: 38,
    paddingVertical: 7,
    paddingHorizontal: 4,
    borderRadius: 7,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentTabText: {
    fontSize: 12,
    fontWeight: '700',
  },
  summaryBanner: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  summaryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  summaryAmountCol: {
    flex: 1,
    minWidth: 0,
  },
  summaryKindLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  summaryTotal: {
    fontSize: 22,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    marginTop: 2,
  },
  countPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  countPillText: {
    fontSize: 12,
    fontWeight: '600',
  },
  summaryDatesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  datePill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 6,
  },
  datePillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  listContent: {
    paddingVertical: 4,
    paddingBottom: 32,
  },
  emptyWrap: {
    paddingVertical: 42,
    paddingHorizontal: 16,
    alignItems: 'center',
    gap: 8,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: '700',
    textAlign: 'center',
    marginTop: 4,
  },
  emptySub: {
    fontSize: 12,
    textAlign: 'center',
  },
  txRow: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  txLeft: {
    flex: 1,
    minWidth: 0,
  },
  txDesc: {
    fontSize: 14,
    fontWeight: '600',
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    marginTop: 4,
    flexWrap: 'wrap',
  },
  metaBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    maxWidth: 140,
  },
  metaText: {
    fontSize: 11,
    fontWeight: '600',
  },
  installmentPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
  },
  installmentText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  txRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    flexShrink: 0,
  },
  txAmount: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  tapHint: {
    fontSize: 11,
    textAlign: 'center',
    marginTop: 12,
    paddingHorizontal: 16,
  },
});
