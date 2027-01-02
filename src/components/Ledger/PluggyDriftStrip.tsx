import React, { useCallback, useMemo } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type PressableStateCallbackType,
} from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronRight, Landmark } from 'lucide-react-native';
import { useConfigValue } from '../../db/db';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { useAppTheme } from '../../styles/theme';
import { compositeHex, ensureBadgeTextTone, hexToRgba } from '../../utils/color';
import { interpolate } from '../../utils/interpolate';
import { isPluggyPassportOwner } from '../../utils/pluggyAccess';
import { computePluggyLedgerDrift } from '../../utils/pluggyDrift';
import {
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  parsePluggyAccountsSnapshot,
} from '../../utils/pluggySmart';

export interface PluggyDriftStripProps {
  ledgerTodayBalance: number;
  isDesktop?: boolean;
}

type WebPressableState = PressableStateCallbackType & {
  hovered?: boolean;
};

const DANGER_DRIFT_THRESHOLD_CENTS = 10_000; // R$ 100,00

const PluggyDriftStripInner: React.FC<PluggyDriftStripProps> = ({
  ledgerTodayBalance,
  isDesktop = false,
}) => {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isCompact = !isDesktop && width < 360;
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();

  const rawSnapshot = useConfigValue(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY, '');
  const snapshot = useMemo(
    () => parsePluggyAccountsSnapshot(rawSnapshot),
    [rawSnapshot],
  );

  const drift = useMemo(() => {
    if (!snapshot) return null;
    return computePluggyLedgerDrift(
      snapshot.accounts,
      ledgerTodayBalance,
      snapshot.syncedAt,
      snapshot.duplicateItemIds,
    );
  }, [snapshot, ledgerTodayBalance]);

  const pillAlpha = isDark ? 0.18 : 0.12;
  const healthyColor = isDark ? colors.greenDark : colors.green;
  const warningColor = colors.amber;
  const dangerColor = isDark ? colors.redDark : colors.red;

  const badgePalettes = useMemo(() => {
    const okBg = hexToRgba(healthyColor, pillAlpha);
    const okText = ensureBadgeTextTone(
      healthyColor,
      compositeHex(healthyColor, colors.surface, pillAlpha),
      isDark,
    );
    const warnBg = hexToRgba(warningColor, pillAlpha);
    const warnText = ensureBadgeTextTone(
      warningColor,
      compositeHex(warningColor, colors.surface, pillAlpha),
      isDark,
    );
    const dangerBg = hexToRgba(dangerColor, pillAlpha);
    const dangerText = ensureBadgeTextTone(
      dangerColor,
      compositeHex(dangerColor, colors.surface, pillAlpha),
      isDark,
    );
    const neutralBg = hexToRgba(colors.textSecondary, pillAlpha);
    const neutralText = ensureBadgeTextTone(
      colors.textSecondary,
      compositeHex(colors.textSecondary, colors.surface, pillAlpha),
      isDark,
    );
    return { okBg, okText, warnBg, warnText, dangerBg, dangerText, neutralBg, neutralText };
  }, [
    colors.surface,
    colors.textSecondary,
    dangerColor,
    healthyColor,
    isDark,
    pillAlpha,
    warningColor,
  ]);

  const handleOpenPluggy = useCallback(() => {
    router.push('/pluggy');
  }, [router]);

  if (!drift) {
    return null;
  }

  const banksLabel =
    drift.accountCount === 1
      ? t('pluggy_drift.banks_one')
      : interpolate(t('pluggy_drift.banks_many'), {
          count: String(drift.accountCount),
        });
  const bankTotalSub = interpolate(t('pluggy_drift.bank_total_sub'), {
    total: formatMoney(drift.bankTotalCents / 100, language),
    banks: banksLabel,
  });

  let badgeLabel: string;
  let badgeBg: string;
  let badgeText: string;
  let a11yLabel: string;

  if (hideBalances) {
    badgeLabel = formatMoney(0, language);
    badgeBg = badgePalettes.neutralBg;
    badgeText = badgePalettes.neutralText;
    a11yLabel = interpolate(t('pluggy_drift.a11y_hidden'), {
      banks: banksLabel,
    });
  } else if (drift.isAligned) {
    badgeLabel = t('pluggy_drift.aligned');
    badgeBg = badgePalettes.okBg;
    badgeText = badgePalettes.okText;
    a11yLabel = interpolate(t('pluggy_drift.a11y_aligned'), {
      banks: banksLabel,
    });
  } else {
    const absDriftAmount = Math.abs(drift.driftCents) / 100;
    const signPrefix = drift.driftCents > 0 ? '+' : '−';
    const signedAmount = `${signPrefix}${formatMoney(absDriftAmount, language)}`;
    badgeLabel = signedAmount;
    const isDanger = Math.abs(drift.driftCents) > DANGER_DRIFT_THRESHOLD_CENTS;
    badgeBg = isDanger ? badgePalettes.dangerBg : badgePalettes.warnBg;
    badgeText = isDanger ? badgePalettes.dangerText : badgePalettes.warnText;
    a11yLabel = interpolate(t('pluggy_drift.a11y_drifted'), {
      banks: banksLabel,
      amount: signedAmount,
      bankTotal: formatMoney(drift.bankTotalCents / 100, language),
    });
  }

  return (
    <View
      style={[
        styles.wrapper,
        isDesktop && styles.wrapperDesktop,
        isCompact && styles.wrapperCompact,
        { backgroundColor: colors.bg },
      ]}
    >
      <Pressable
        onPress={handleOpenPluggy}
        accessibilityRole="button"
        accessibilityLabel={a11yLabel}
        style={({ pressed, hovered }: WebPressableState) => [
          styles.card,
          isCompact && styles.cardCompact,
          {
            backgroundColor: colors.surface,
            opacity: pressed ? 0.76 : hovered ? 0.92 : 1,
          },
        ]}
      >
        <View style={styles.leftGroup}>
          <Landmark size={15} color={colors.textSecondary} />
          {isDesktop ? (
            <View style={styles.inlineTextRow}>
              <Text
                style={[styles.label, { color: colors.textPrimary }]}
                numberOfLines={1}
              >
                {t('pluggy_drift.label')}
              </Text>
              <Text
                style={[styles.dotSeparator, { color: colors.textMuted }]}
                accessible={false}
              >
                ·
              </Text>
              <Text
                style={[styles.bankCount, { color: colors.textMuted, fontVariant: ['tabular-nums'] }]}
                numberOfLines={1}
              >
                {bankTotalSub}
              </Text>
            </View>
          ) : (
            <View style={styles.stackedTextCol}>
              <Text
                style={[styles.label, { color: colors.textPrimary }]}
                numberOfLines={1}
              >
                {t('pluggy_drift.label')}
              </Text>
              <Text
                style={[styles.bankCount, { color: colors.textMuted, fontVariant: ['tabular-nums'] }]}
                numberOfLines={1}
              >
                {bankTotalSub}
              </Text>
            </View>
          )}
        </View>

        <View style={styles.rightGroup}>
          <View style={[styles.badge, { backgroundColor: badgeBg }]}>
            <Text
              style={[styles.badgeText, { color: badgeText }]}
              numberOfLines={1}
            >
              {badgeLabel}
            </Text>
          </View>
          <ChevronRight size={15} color={colors.textMuted} />
        </View>
      </Pressable>
    </View>
  );
};

/**
 * Owner-only live "Bancos vs Prumo" balance drift strip for Home.
 * Returns `null` before reading SQLite when signed-in user is not the owner.
 */
export const PluggyDriftStrip: React.FC<PluggyDriftStripProps> = (props) => {
  const { user } = useAuth();
  if (!isPluggyPassportOwner(user)) {
    return null;
  }
  return <PluggyDriftStripInner {...props} />;
};

const styles = StyleSheet.create({
  wrapper: {
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  wrapperDesktop: {
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  wrapperCompact: {
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  card: {
    minHeight: 44,
    borderRadius: 14,
    paddingHorizontal: 13,
    paddingVertical: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  cardCompact: {
    paddingHorizontal: 11,
    gap: 8,
  },
  leftGroup: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inlineTextRow: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stackedTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  label: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
  dotSeparator: {
    fontSize: 12,
    fontWeight: '500',
  },
  bankCount: {
    fontSize: 11.5,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  rightGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    flexShrink: 0,
  },
  badge: {
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  badgeText: {
    fontSize: 11.5,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
});
