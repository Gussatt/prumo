import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  ChevronDown,
  RotateCcw,
} from 'lucide-react-native';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { TranslationKey } from '../../context/translations';
import { useAppTheme } from '../../styles/theme';
import { resolveAgentCardTone } from '../../utils/agentCardDisplay';
import {
  isValidAgentNavRoute,
  OWNER_ONLY_AGENT_TOOLS,
  type AgentNavRoute,
  type AgentPendingConfirmation,
  type AgentTurnSummary,
} from '../../utils/aiAgentTools';
import { maskChatMoneyText } from '../../utils/aiChatHistoryUi';
import { interpolate } from '../../utils/interpolate';
import { AnimatedChevron } from '../ui/Motion';

export interface AgentActionsCardProps {
  summary?: AgentTurnSummary;
  pendingConfirmations?: readonly AgentPendingConfirmation[];
  isOwner: boolean;
  canUndo: boolean;
  isUndone: boolean;
  isBusy: boolean;
  onUndo: () => void;
  onConfirm: (confirmation: AgentPendingConfirmation) => void;
  onCancelConfirmation: (confirmationId: string) => void;
  onNavigate: (route: AgentNavRoute) => void;
}

function getRouteLabelKey(route: AgentNavRoute): TranslationKey {
  switch (route) {
    case '/pluggy':
      return 'aiAgent.route_pluggy';
    case '/pluggy-portfolio':
      return 'aiAgent.route_pluggy_portfolio';
    case '/recurring':
      return 'aiAgent.route_recurring';
    case '/credit-cards':
      return 'aiAgent.route_cards';
    case '/transactions':
      return 'aiAgent.route_transactions';
    case '/tags':
      return 'aiAgent.route_tags';
    case '/performance':
      return 'aiAgent.route_performance';
    case '/horizonte':
      return 'aiAgent.route_horizonte';
    case '/annual-report':
      return 'aiAgent.route_annual';
    case '/menu':
      return 'aiAgent.route_menu';
    case '/add':
      return 'aiAgent.route_add';
    default:
      return 'aiAgent.route_home';
  }
}

export function AgentActionsCard({
  summary,
  pendingConfirmations = [],
  isOwner,
  canUndo,
  isUndone,
  isBusy,
  onUndo,
  onConfirm,
  onCancelConfirmation,
  onNavigate,
}: AgentActionsCardProps) {
  const { colors, isDark } = useAppTheme();
  const { t } = useLanguage();
  const { hideBalances } = usePrivacy();
  const [expanded, setExpanded] = useState(false);

  const visibleReceipts = useMemo(
    () =>
      (summary?.receipts ?? []).filter(
        (r) => isOwner || !OWNER_ONLY_AGENT_TOOLS.has(r.tool),
      ),
    [summary?.receipts, isOwner],
  );

  const visibleConfirmations = useMemo(
    () =>
      pendingConfirmations.filter(
        (c) => isOwner || !OWNER_ONLY_AGENT_TOOLS.has(c.tool),
      ),
    [pendingConfirmations, isOwner],
  );

  const safeRoute =
    summary?.navigateRoute && isValidAgentNavRoute(summary.navigateRoute, isOwner)
      ? summary.navigateRoute
      : undefined;

  if (visibleReceipts.length === 0 && visibleConfirmations.length === 0 && !safeRoute) {
    return null;
  }

  const mask = (raw: string) => maskChatMoneyText(raw, hideBalances);
  const hasError = visibleReceipts.some((r) => r.status === 'error');
  const tone = resolveAgentCardTone(colors, isDark, {
    isUndone,
    hasPendingConfirmations: visibleConfirmations.length > 0,
    hasError,
  });

  const {
    accentOk,
    accentWarn,
    confirmText,
    dotColor,
    confirmBg,
    cardSurface,
    confirmSurface,
    cancelSurface,
    secondaryBtnSurface,
    headerPressedBg,
  } = tone;

  const borderCol = colors.border;
  const textPrimary = colors.textPrimary;
  const textMuted = colors.textMuted;
  const btnBg = colors.brand;
  const btnText = colors.brandOn;

  const headerTitle = isUndone
    ? t('aiAgent.status_undone')
    : visibleConfirmations.length > 0
      ? t('aiAgent.confirm_required')
      : interpolate(
          visibleReceipts.length === 1
            ? t('aiAgent.actions_count_one')
            : t('aiAgent.actions_count'),
          { count: visibleReceipts.length },
        );

  return (
    <View style={[styles.card, { backgroundColor: cardSurface }]}>
      {visibleReceipts.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={mask(headerTitle)}
          accessibilityState={{ expanded }}
          onPress={() => setExpanded((prev) => !prev)}
          style={({ pressed }) => [
            styles.headerBtn,
            pressed ? { backgroundColor: headerPressedBg } : null,
          ]}
        >
          <View style={styles.headerLeft}>
            <View style={[styles.dot, { backgroundColor: dotColor }]} />
            <Text style={[styles.headerText, { color: textPrimary }]} numberOfLines={2}>
              {mask(headerTitle)}
            </Text>
          </View>
          <AnimatedChevron expanded={expanded}>
            <ChevronDown size={16} color={textMuted} />
          </AnimatedChevron>
        </Pressable>
      ) : null}

      {visibleReceipts.length > 0 && (expanded || visibleReceipts.length <= 3) ? (
        <View style={styles.receiptList}>
          {visibleReceipts.map((rcpt) => {
            const isRcptErr = rcpt.status === 'error';
            const isPending = rcpt.status === 'awaiting_confirmation';
            return (
              <View key={rcpt.id} style={styles.receiptRow}>
                {isRcptErr || isPending ? (
                  <AlertTriangle
                    size={14}
                    color={isRcptErr ? accentWarn : textMuted}
                  />
                ) : (
                  <Check size={14} color={isUndone ? textMuted : accentOk} />
                )}
                <View style={styles.receiptCopy}>
                  <Text
                    style={[
                      styles.receiptLabel,
                      {
                        color: isUndone ? textMuted : textPrimary,
                        textDecorationLine: isUndone && rcpt.mutated ? 'line-through' : 'none',
                      },
                    ]}
                  >
                    {mask(rcpt.label)}
                  </Text>
                  {expanded && rcpt.detail ? (
                    <Text style={[styles.receiptDetail, { color: textMuted }]}>
                      {mask(rcpt.detail)}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : null}

      {visibleConfirmations.map((conf) => (
        <View
          key={conf.id}
          style={[styles.confirmBox, { backgroundColor: confirmSurface }]}
        >
          <Text style={[styles.confirmTitle, { color: textPrimary }]}>
            {mask(conf.title)}
          </Text>
          {conf.summary ? (
            <Text style={[styles.confirmSummary, { color: textMuted }]}>
              {mask(conf.summary)}
            </Text>
          ) : null}
          {conf.items.slice(0, 6).map((item) => (
            <View key={item.id} style={styles.confirmItemRow}>
              <Text style={[styles.confirmItemTitle, { color: textPrimary }]} numberOfLines={1}>
                • {mask(item.title)}
              </Text>
              {item.subtitle ? (
                <Text style={[styles.confirmItemSub, { color: textMuted }]}>
                  {mask(item.subtitle)}
                </Text>
              ) : null}
            </View>
          ))}
          <View style={styles.confirmActions}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={mask(`${t('aiAgent.confirm_btn')} ${conf.title}`)}
              accessibilityState={{ disabled: isBusy }}
              disabled={isBusy}
              onPress={() => onConfirm(conf)}
              style={({ pressed }) => [
                styles.confirmPrimaryBtn,
                {
                  backgroundColor: confirmBg,
                  opacity: isBusy ? 0.6 : pressed ? 0.85 : 1,
                },
              ]}
            >
              {isBusy ? (
                <ActivityIndicator size="small" color={confirmText} />
              ) : (
                <Text style={[styles.confirmPrimaryText, { color: confirmText }]}>
                  {t('aiAgent.confirm_btn')}
                </Text>
              )}
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('aiAgent.cancel_btn')}
              accessibilityState={{ disabled: isBusy }}
              disabled={isBusy}
              onPress={() => onCancelConfirmation(conf.id)}
              style={({ pressed }) => [
                styles.confirmCancelBtn,
                {
                  backgroundColor: cancelSurface,
                  opacity: isBusy ? 0.6 : pressed ? 0.8 : 1,
                },
              ]}
            >
              <Text style={[styles.confirmCancelText, { color: textPrimary }]}>
                {t('aiAgent.cancel_btn')}
              </Text>
            </Pressable>
          </View>
        </View>
      ))}

      {(canUndo && !isUndone) || safeRoute ? (
        <View style={[styles.footerRow, { borderTopColor: borderCol }]}>
          {canUndo && !isUndone ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('aiAgent.undo_all')}
              accessibilityState={{ disabled: isBusy }}
              disabled={isBusy}
              onPress={onUndo}
              style={({ pressed }) => [
                styles.footerBtn,
                {
                  backgroundColor: secondaryBtnSurface,
                  opacity: isBusy ? 0.6 : pressed ? 0.8 : 1,
                },
              ]}
            >
              {isBusy ? (
                <ActivityIndicator size="small" color={textPrimary} />
              ) : (
                <>
                  <RotateCcw size={14} color={textPrimary} />
                  <Text style={[styles.footerBtnText, { color: textPrimary }]}>
                    {t('aiAgent.undo_all')}
                  </Text>
                </>
              )}
            </Pressable>
          ) : null}

          {safeRoute ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t(getRouteLabelKey(safeRoute))}
              onPress={() => onNavigate(safeRoute)}
              style={({ pressed }) => [
                styles.footerBtn,
                {
                  backgroundColor: btnBg,
                  opacity: pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text style={[styles.footerBtnText, { color: btnText }]}>
                {t(getRouteLabelKey(safeRoute))}
              </Text>
              <ArrowUpRight size={14} color={btnText} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginTop: 8,
    gap: 8,
  },
  headerBtn: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 4,
    marginHorizontal: -4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  headerText: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
    fontVariant: ['tabular-nums'],
  },
  receiptList: {
    gap: 6,
    paddingBottom: 2,
  },
  receiptRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  receiptCopy: {
    flex: 1,
    gap: 2,
  },
  receiptLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontVariant: ['tabular-nums'],
  },
  receiptDetail: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  confirmBox: {
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  confirmTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  confirmSummary: {
    fontSize: 12,
    lineHeight: 17,
  },
  confirmItemRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  confirmItemTitle: {
    fontSize: 13,
    flex: 1,
  },
  confirmItemSub: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 6,
  },
  confirmPrimaryBtn: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
  },
  confirmPrimaryText: {
    fontSize: 13,
    fontWeight: '700',
  },
  confirmCancelBtn: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmCancelText: {
    fontSize: 13,
    fontWeight: '600',
  },
  footerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerBtn: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  footerBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
});
