import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import { format } from 'date-fns';
import { useRouter } from 'expo-router';
import {
  Check,
  CreditCard as CardIcon,
  Download,
  ExternalLink,
  RefreshCw,
} from 'lucide-react-native';
import {
  db,
  nowIso,
  setConfigValue,
  useConfigValue,
} from '../../db/db';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import {
  loadStoredPluggyItems,
  syncPluggyItems,
} from '../../services/pluggyPassport';
import { useAppTheme } from '../../styles/theme';
import { compositeHex, ensureBadgeTextTone, hexToRgba } from '../../utils/color';
import {
  CREDIT_CARD_LIMITS_CONFIG_KEY,
  parseCardLimitsConfig,
  serializeCardLimitsConfig,
  type CreditCardStatementBreakdown,
} from '../../utils/creditCardCycle';
import { parseDateKey } from '../../utils/dateKey';
import { getDateLocale } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import { isPluggyPassportOwner } from '../../utils/pluggyAccess';
import {
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  buildCardReconciliationRows,
  buildCardSyncPayload,
  buildRefreshedAccountsSnapshot,
  parsePluggyAccountsSnapshot,
  type CardReconciliationRow,
} from '../../utils/pluggyCardReconcile';
import { showToast } from '../ui/ToastHost';

export interface PluggyCardReconcilePanelProps {
  cardBreakdowns: readonly CreditCardStatementBreakdown[];
  limitsByCardId: Record<string, number>;
}

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

function formatShortYmd(ymd: string, language: Language): string {
  const parsed = parseDateKey(ymd);
  if (Number.isNaN(parsed.getTime())) return ymd;
  if (language === 'pt') {
    return format(parsed, 'dd/MM');
  }
  return format(parsed, 'MMM d', { locale: getDateLocale(language) });
}

function formatSyncTimestamp(iso: string, language: Language): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat(language === 'pt' ? 'pt-BR' : 'en-US', {
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(dt);
  } catch {
    return iso.slice(0, 16);
  }
}

interface PluggyCardReconcilePanelInnerProps extends PluggyCardReconcilePanelProps {
  userId: string | null;
}

const PluggyCardReconcilePanelInner: React.FC<PluggyCardReconcilePanelInnerProps> = ({
  cardBreakdowns,
  limitsByCardId,
  userId,
}) => {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isUltraNarrow = width < 350;
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();

  const rawSnapshot = useConfigValue(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY, '');
  const snapshot = useMemo(
    () => parsePluggyAccountsSnapshot(rawSnapshot),
    [rawSnapshot],
  );

  const rows = useMemo(
    () =>
      buildCardReconciliationRows({
        snapshot,
        cardBreakdowns,
        limitsByCardId,
      }),
    [snapshot, cardBreakdowns, limitsByCardId],
  );

  const [isRefreshing, setIsRefreshing] = useState(false);
  const [syncingCardId, setSyncingCardId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const refreshInFlightRef = useRef(false);
  const syncingInFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const pillAlpha = isDark ? 0.18 : 0.12;
  const healthyColor = isDark ? colors.greenDark : colors.green;
  const warningColor = colors.amber;
  const dangerColor = isDark ? colors.redDark : colors.red;

  const badgePalettes = useMemo(() => {
    const okBg = hexToRgba(healthyColor, pillAlpha);
    const okText = ensureBadgeTextTone(
      healthyColor,
      compositeHex(healthyColor, colors.cardBg, pillAlpha),
      isDark,
    );
    const warnBg = hexToRgba(warningColor, pillAlpha);
    const warnText = ensureBadgeTextTone(
      warningColor,
      compositeHex(warningColor, colors.cardBg, pillAlpha),
      isDark,
    );
    const dangerBg = hexToRgba(dangerColor, pillAlpha);
    const dangerText = ensureBadgeTextTone(
      dangerColor,
      compositeHex(dangerColor, colors.cardBg, pillAlpha),
      isDark,
    );
    const neutralBg = colors.surface;
    const neutralText = ensureBadgeTextTone(
      colors.textSecondary,
      colors.surface,
      isDark,
    );
    return { okBg, okText, warnBg, warnText, dangerBg, dangerText, neutralBg, neutralText };
  }, [colors.cardBg, colors.surface, colors.textSecondary, dangerColor, healthyColor, isDark, pillAlpha, warningColor]);

  const handleOpenPluggy = useCallback(() => {
    router.push('/pluggy');
  }, [router]);

  const handlePullTransactions = useCallback(
    (accountId: string) => {
      router.push(`/pluggy?accountId=${encodeURIComponent(accountId)}`);
    },
    [router],
  );

  const handleRefresh = useCallback(async () => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    setIsRefreshing(true);
    try {
      const storedItems = await loadStoredPluggyItems();
      if (!mountedRef.current) return;
      const itemIds =
        storedItems.length > 0
          ? storedItems.map((entry) => entry.itemId)
          : snapshot?.items.map((entry) => entry.id) ?? [];

      if (itemIds.length === 0) {
        if (mountedRef.current) {
          showToast({ message: t('pluggy_card.refresh_no_items') });
        }
        return;
      }

      const response = await syncPluggyItems(itemIds);
      if (!mountedRef.current) return;
      const refreshed = buildRefreshedAccountsSnapshot(response, snapshot);
      await setConfigValue(
        PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
        JSON.stringify(refreshed),
        userId,
      );
      if (mountedRef.current) {
        showToast({ message: t('pluggy_card.refresh_success') });
      }
    } catch {
      if (mountedRef.current) {
        showToast({ message: t('pluggy_card.refresh_error') });
      }
    } finally {
      refreshInFlightRef.current = false;
      if (mountedRef.current) {
        setIsRefreshing(false);
      }
    }
  }, [snapshot, t, userId]);

  const handleSyncCard = useCallback(
    async (row: CardReconciliationRow) => {
      if (!row.matchedCard || syncingInFlightRef.current) return;
      const initialPayload = buildCardSyncPayload(row, limitsByCardId);
      if (!initialPayload.changed || !initialPayload.cardId) return;

      syncingInFlightRef.current = true;
      setSyncingCardId(initialPayload.cardId);
      try {
        const now = nowIso();
        await db.withTransactionAsync(async () => {
          const activeRows = await db.query<{ id: string }>(
            'SELECT id FROM credit_cards WHERE id = ? AND deleted_at IS NULL',
            [initialPayload.cardId],
          );
          if (activeRows.length === 0) {
            throw new Error('Card not found or deleted');
          }
          const limitRows = await db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [CREDIT_CARD_LIMITS_CONFIG_KEY],
          );
          const freshLimits = parseCardLimitsConfig(limitRows[0]?.value);
          const freshPayload = buildCardSyncPayload(row, freshLimits);
          const serializedLimits = serializeCardLimitsConfig(freshPayload.nextLimitsMap);
          await db.exec(
            'UPDATE credit_cards SET closing_day = ?, due_day = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
            [freshPayload.nextClosingDay, freshPayload.nextDueDay, now, freshPayload.cardId],
          );
          await setConfigValue(CREDIT_CARD_LIMITS_CONFIG_KEY, serializedLimits, userId);
        });
        if (mountedRef.current) {
          showToast({
            message: interpolate(t('pluggy_card.sync_success'), {
              name: row.matchedCard.name,
            }),
          });
        }
      } catch {
        if (mountedRef.current) {
          showToast({ message: t('pluggy_card.sync_error') });
        }
      } finally {
        syncingInFlightRef.current = false;
        if (mountedRef.current) {
          setSyncingCardId(null);
        }
      }
    },
    [limitsByCardId, t, userId],
  );

  const renderRow = (row: CardReconciliationRow, index: number) => {
    const displayName = row.account.marketingName || row.account.name;
    const isMatched = Boolean(row.matchedCard);
    const isSyncingThis = Boolean(
      row.matchedCard && syncingCardId === row.matchedCard.id,
    );

    const formattedPluggyBalance = formatMoney(row.pluggyBalance, language);
    const formattedPrumoBalance =
      row.prumoBalance !== null ? formatMoney(row.prumoBalance, language) : null;

    let badgeLabel: string;
    let badgeBg: string;
    let badgeText: string;

    if (!isMatched || row.drift === null) {
      badgeLabel = t('pluggy_card.drift_unmatched');
      badgeBg = badgePalettes.neutralBg;
      badgeText = badgePalettes.neutralText;
    } else if (hideBalances) {
      badgeLabel = formatMoney(0, language);
      badgeBg = badgePalettes.neutralBg;
      badgeText = badgePalettes.neutralText;
    } else if (!row.hasDrift) {
      badgeLabel = t('pluggy_card.drift_ok');
      badgeBg = badgePalettes.okBg;
      badgeText = badgePalettes.okText;
    } else {
      const absDrift = Math.abs(row.drift);
      const signedPrefix = row.drift > 0 ? '+' : '-';
      badgeLabel = interpolate(t('pluggy_card.drift_diff'), {
        amount: `${signedPrefix}${formatMoney(absDrift, language)}`,
      });
      if (absDrift > 100) {
        badgeBg = badgePalettes.dangerBg;
        badgeText = badgePalettes.dangerText;
      } else {
        badgeBg = badgePalettes.warnBg;
        badgeText = badgePalettes.warnText;
      }
    }

    const rowA11yLabel =
      isMatched && formattedPrumoBalance !== null
        ? interpolate(t('pluggy_card.a11y_card_row'), {
            card: displayName,
            pluggy: formattedPluggyBalance,
            prumo: formattedPrumoBalance,
            status: badgeLabel,
          })
        : interpolate(t('pluggy_card.a11y_unmatched_row'), {
            card: displayName,
            pluggy: formattedPluggyBalance,
          });

    const barPercent =
      row.utilizationPercent !== null
        ? Math.max(0, Math.min(100, row.utilizationPercent))
        : null;
    const barColor =
      barPercent !== null && barPercent >= 90
        ? dangerColor
        : barPercent !== null && barPercent >= 70
          ? warningColor
          : healthyColor;

    const metaParts: string[] = [];
    if (row.pluggyCloseDateYmd) {
      metaParts.push(
        interpolate(t('pluggy_card.close_date'), {
          date: formatShortYmd(row.pluggyCloseDateYmd, language),
        }),
      );
    }
    if (row.pluggyDueDateYmd) {
      metaParts.push(
        interpolate(t('pluggy_card.due_date'), {
          date: formatShortYmd(row.pluggyDueDateYmd, language),
        }),
      );
    }
    if (row.pluggyMinimumPayment !== null) {
      metaParts.push(
        interpolate(t('pluggy_card.min_payment'), {
          amount: formatMoney(row.pluggyMinimumPayment, language),
        }),
      );
    }

    return (
      <View
        key={`${row.account.itemId}:${row.account.id}`}
        style={[
          styles.rowBlock,
          index > 0 && {
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.cellBorder,
          },
        ]}
      >
        <View accessible accessibilityLabel={rowA11yLabel} style={styles.rowSummaryGroup}>
        <View style={styles.rowHeader}>
          <View style={styles.rowTitleCol}>
            <Text
              style={[styles.rowTitle, { color: colors.textPrimary }]}
              numberOfLines={1}
            >
              {displayName}
            </Text>
            <Text
              style={[styles.rowSubtitle, { color: colors.textSecondary }]}
              numberOfLines={1}
            >
              {[row.account.inferredBankName, row.brandLevelLabel]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </View>

          <View style={[styles.badge, { backgroundColor: badgeBg }]}>
            <Text
              style={[styles.badgeText, { color: badgeText }]}
              numberOfLines={1}
            >
              {badgeLabel}
            </Text>
          </View>
        </View>

        <View
          style={[
            styles.balanceGrid,
            isUltraNarrow && styles.balanceGridStacked,
          ]}
        >
          <View style={styles.balanceCell}>
            <Text style={[styles.balanceLabel, { color: colors.textMuted }]}>
              {!hideBalances && row.isOverpaid
                ? t('pluggy_card.label_overpaid')
                : t('pluggy_card.label_pluggy_balance')}
            </Text>
            <Text
              style={[styles.balanceValue, { color: colors.textPrimary }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.8}
            >
              {formattedPluggyBalance}
            </Text>
          </View>

          {formattedPrumoBalance !== null && (
            <View style={styles.balanceCell}>
              <Text style={[styles.balanceLabel, { color: colors.textMuted }]}>
                {t('pluggy_card.label_prumo_balance')}
              </Text>
              <Text
                style={[styles.balanceValue, { color: colors.textPrimary }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.8}
              >
                {formattedPrumoBalance}
              </Text>
            </View>
          )}
        </View>
        </View>

        {row.pluggyCreditLimit !== null && row.pluggyAvailableLimit !== null && (
          <View
            accessible
            style={styles.limitBlock}
            accessibilityLabel={interpolate(t('pluggy_card.a11y_limit_bar'), {
              available: formatMoney(row.pluggyAvailableLimit, language),
              total: formatMoney(row.pluggyCreditLimit, language),
            })}
          >
            <Text style={[styles.limitLabel, { color: colors.textSecondary }]}>
              {interpolate(t('pluggy_card.limit_summary'), {
                available: formatMoney(row.pluggyAvailableLimit, language),
                total: formatMoney(row.pluggyCreditLimit, language),
              })}
            </Text>
            <View style={[styles.limitTrack, { backgroundColor: colors.surface }]}>
              {!hideBalances && (
                <View
                  style={[
                    styles.limitFill,
                    {
                      width: `${barPercent ?? 0}%`,
                      backgroundColor: barColor,
                    },
                  ]}
                />
              )}
            </View>
          </View>
        )}

        {metaParts.length > 0 && (
          <View style={styles.metaRow}>
            <Text style={[styles.metaText, { color: colors.textMuted }]}>
              {metaParts.join(' · ')}
            </Text>
          </View>
        )}

        {row.matchedCard ? (
          row.canSyncConfig ? (
            <View
              style={[
                styles.rowActions,
                isUltraNarrow && styles.rowActionsStacked,
              ]}
            >
              <Pressable
                onPress={() => handleSyncCard(row)}
                disabled={isSyncingThis}
                accessibilityRole="button"
                accessibilityLabel={interpolate(t('pluggy_card.a11y_sync_card'), {
                  card: row.matchedCard.name,
                })}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.syncBtn,
                  !isUltraNarrow && styles.rowActionFlex,
                  {
                    backgroundColor: colors.brandSoft,
                    opacity: isSyncingThis ? 0.65 : pressed ? 0.78 : hovered ? 0.92 : 1,
                  },
                ]}
              >
                {isSyncingThis ? (
                  <ActivityIndicator size="small" color={colors.brandText} />
                ) : (
                  <RefreshCw size={14} color={colors.brandText} />
                )}
                <Text
                  style={[styles.syncBtnText, { color: colors.brandText }]}
                  numberOfLines={2}
                >
                  {isSyncingThis
                    ? t('pluggy_card.syncing_cta')
                    : t('pluggy_card.sync_cta')}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => handlePullTransactions(row.account.id)}
                accessibilityRole="button"
                accessibilityLabel={interpolate(t('pluggy_drift.a11y_pull_transactions'), {
                  card: displayName,
                })}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.pullBtn,
                  !isUltraNarrow && styles.rowActionFlex,
                  {
                    backgroundColor: colors.surface,
                    opacity: pressed ? 0.76 : hovered ? 0.92 : 1,
                  },
                ]}
              >
                <Download size={14} color={colors.textSecondary} />
                <Text
                  style={[styles.pullBtnText, { color: colors.textPrimary }]}
                  numberOfLines={2}
                >
                  {t('pluggy_drift.pull_transactions')}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.alignedFooter}>
              <View style={styles.alignedRow}>
                <Check size={14} color={healthyColor} />
                <Text style={[styles.alignedText, { color: colors.textMuted }]}>
                  {t('pluggy_card.config_synced')}
                </Text>
              </View>
              <Pressable
                onPress={() => handlePullTransactions(row.account.id)}
                accessibilityRole="button"
                accessibilityLabel={interpolate(t('pluggy_drift.a11y_pull_transactions'), {
                  card: displayName,
                })}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.pullBtn,
                  {
                    backgroundColor: colors.surface,
                    opacity: pressed ? 0.76 : hovered ? 0.92 : 1,
                  },
                ]}
              >
                <Download size={14} color={colors.textSecondary} />
                <Text
                  style={[styles.pullBtnText, { color: colors.textPrimary }]}
                  numberOfLines={2}
                >
                  {t('pluggy_drift.pull_transactions')}
                </Text>
              </Pressable>
            </View>
          )
        ) : (
          <View style={styles.unmatchedFooter}>
            <Text style={[styles.unmatchedHint, { color: colors.textMuted }]}>
              {t('pluggy_card.unmatched_hint')}
            </Text>
            <View
              style={[
                styles.rowActions,
                isUltraNarrow && styles.rowActionsStacked,
              ]}
            >
              <Pressable
                onPress={() => handlePullTransactions(row.account.id)}
                accessibilityRole="button"
                accessibilityLabel={interpolate(t('pluggy_drift.a11y_pull_transactions'), {
                  card: displayName,
                })}
                style={({ pressed, hovered }: WebPressableState) => [
                  styles.pullBtn,
                  {
                    backgroundColor: colors.surface,
                    opacity: pressed ? 0.76 : hovered ? 0.92 : 1,
                  },
                ]}
              >
                <Download size={14} color={colors.textSecondary} />
                <Text
                  style={[styles.pullBtnText, { color: colors.textPrimary }]}
                  numberOfLines={2}
                >
                  {t('pluggy_drift.pull_transactions')}
                </Text>
              </Pressable>
              <Pressable
                onPress={handleOpenPluggy}
                accessibilityRole="link"
                accessibilityLabel={t('pluggy_card.a11y_open_pluggy')}
                style={({ pressed }: WebPressableState) => [
                  styles.inlineLinkBtn,
                  { opacity: pressed ? 0.7 : 1 },
                ]}
              >
                <Text style={[styles.inlineLinkText, { color: colors.brandText }]}>
                  {t('pluggy_card.open_pluggy')}
                </Text>
                <ExternalLink size={13} color={colors.brandText} />
              </Pressable>
            </View>
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.cardBg }]}>
      <View
        style={[
          styles.header,
          isUltraNarrow && styles.headerNarrow,
          { borderBottomColor: colors.cellBorder },
        ]}
      >
        <View style={styles.headerLeft}>
          <CardIcon size={17} color={colors.brandText} />
          <View style={styles.headerTitleCol}>
            <Text
              style={[styles.title, { color: colors.textPrimary }]}
              numberOfLines={1}
            >
              {t('pluggy_card.title')}
            </Text>
            {snapshot && (
              <Text
                style={[styles.timestamp, { color: colors.textMuted }]}
                numberOfLines={1}
              >
                {interpolate(t('pluggy_card.synced_at'), {
                  time: formatSyncTimestamp(snapshot.syncedAt, language),
                })}
              </Text>
            )}
          </View>
        </View>

        <View style={styles.headerActions}>
          <Pressable
            onPress={handleRefresh}
            disabled={isRefreshing}
            accessibilityRole="button"
            accessibilityLabel={t('pluggy_card.a11y_refresh')}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.iconActionBtn,
              {
                backgroundColor:
                  hovered || pressed ? colors.surface : 'transparent',
                opacity: isRefreshing ? 0.6 : 1,
              },
            ]}
          >
            {isRefreshing ? (
              <ActivityIndicator size="small" color={colors.brandText} />
            ) : (
              <RefreshCw size={17} color={colors.textSecondary} />
            )}
          </Pressable>
          <Pressable
            onPress={handleOpenPluggy}
            accessibilityRole="link"
            accessibilityLabel={t('pluggy_card.a11y_open_pluggy')}
            style={({ pressed, hovered }: WebPressableState) => [
              styles.iconActionBtn,
              {
                backgroundColor:
                  hovered || pressed ? colors.surface : 'transparent',
              },
            ]}
          >
            <ExternalLink size={17} color={colors.textSecondary} />
          </Pressable>
        </View>
      </View>

      <View style={[styles.body, isUltraNarrow && styles.bodyNarrow]}>
        {!snapshot ? (
          <View style={styles.emptyBlock}>
            <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
              {t('pluggy_card.empty_title')}
            </Text>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('pluggy_card.empty_body')}
            </Text>
            <Pressable
              onPress={handleOpenPluggy}
              accessibilityRole="link"
              accessibilityLabel={t('pluggy_card.a11y_open_pluggy')}
              style={({ pressed, hovered }: WebPressableState) => [
                styles.emptyBtn,
                {
                  backgroundColor: colors.brandSoft,
                  opacity: pressed ? 0.78 : hovered ? 0.92 : 1,
                },
              ]}
            >
              <Text style={[styles.emptyBtnText, { color: colors.brandText }]}>
                {t('pluggy_card.open_pluggy')}
              </Text>
              <ExternalLink size={14} color={colors.brandText} />
            </Pressable>
          </View>
        ) : rows.length === 0 ? (
          <View style={styles.emptyBlock}>
            <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
              {t('pluggy_card.no_credit_accounts')}
            </Text>
          </View>
        ) : (
          rows.map((row, index) => renderRow(row, index))
        )}
      </View>
    </View>
  );
};

/**
 * Owner-only Pluggy Passport credit card reconciler panel.
 * Returns `null` before reading SQLite when signed-in user is not the owner.
 */
export const PluggyCardReconcilePanel: React.FC<PluggyCardReconcilePanelProps> = (
  props,
) => {
  const { user } = useAuth();
  if (!isPluggyPassportOwner(user)) {
    return null;
  }
  return <PluggyCardReconcilePanelInner {...props} userId={user?.id ?? null} />;
};

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    overflow: 'hidden',
    marginTop: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingLeft: 15,
    paddingRight: 6,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerNarrow: {
    paddingLeft: 12,
    paddingRight: 4,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  headerTitleCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  title: {
    fontSize: 14,
    fontWeight: '700',
  },
  timestamp: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
  },
  iconActionBtn: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    paddingHorizontal: 15,
    paddingBottom: 6,
  },
  bodyNarrow: {
    paddingHorizontal: 12,
  },
  emptyBlock: {
    paddingVertical: 14,
    gap: 6,
    alignItems: 'flex-start',
  },
  emptyTitle: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  emptyBody: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  emptyBtn: {
    marginTop: 6,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  emptyBtnText: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
  rowBlock: {
    paddingVertical: 12,
    gap: 9,
  },
  rowSummaryGroup: {
    gap: 9,
  },
  rowHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    flexWrap: 'wrap',
  },
  rowTitleCol: {
    flex: 1,
    minWidth: 120,
    gap: 2,
  },
  rowTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  rowSubtitle: {
    fontSize: 11.5,
    fontWeight: '500',
  },
  badge: {
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    alignSelf: 'flex-start',
    maxWidth: '100%',
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  balanceGrid: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 14,
  },
  balanceGridStacked: {
    flexDirection: 'column',
    gap: 6,
  },
  balanceCell: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  balanceLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  balanceValue: {
    fontSize: 16,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  limitBlock: {
    gap: 5,
  },
  limitLabel: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  limitTrack: {
    height: 5,
    borderRadius: 3,
    overflow: 'hidden',
  },
  limitFill: {
    height: '100%',
    borderRadius: 3,
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  metaText: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  rowActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  rowActionsStacked: {
    flexDirection: 'column',
    alignItems: 'stretch',
  },
  rowActionFlex: {
    flexGrow: 1,
    flexBasis: 140,
  },
  syncBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  syncBtnText: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
    textAlign: 'center',
  },
  pullBtn: {
    minHeight: 44,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
  },
  pullBtnText: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
    textAlign: 'center',
  },
  alignedFooter: {
    gap: 8,
  },
  alignedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingTop: 2,
  },
  alignedText: {
    fontSize: 12,
    fontWeight: '500',
  },
  unmatchedFooter: {
    gap: 6,
  },
  unmatchedHint: {
    fontSize: 11.5,
    lineHeight: 16,
  },
  inlineLinkBtn: {
    minHeight: 44,
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  inlineLinkText: {
    fontSize: 12.5,
    fontWeight: '700',
    flexShrink: 1,
  },
});
