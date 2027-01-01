import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Image,
  ScrollView,
  TextInput,
  Share,
  Switch,
  Platform,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { appAlert } from '../../src/components/ui/AppAlertHost';
import { useRouter } from 'expo-router';
import {
  User,
  Upload,
  Check,
  ChevronDown,
  ChevronRight,
  AlertTriangle,
  ShieldCheck,
  Eye,
  EyeOff,
  X,
} from 'lucide-react-native';
import { ThemeSchemePicker } from '../../src/components/ui/ThemeSchemePicker';
import { emitOpenOnboarding, emitResetOnboarding } from '../../src/utils/onboardingSchedule';
import Constants from 'expo-constants';
import {
  useSQL,
  useConfigValue,
  db,
  setConfigValue,
  type Transaction,
  type BudgetCategory,
  type Tag,
  type CreditCard,
} from '../../src/db/db';
import { useAppTheme } from '../../src/styles/theme';
import { useTheme } from '../../src/context/ThemeContext';
import { useLanguage } from '../../src/context/LanguageContext';
import { usePrivacy } from '../../src/context/PrivacyContext';
import { useAuth } from '../../src/context/AuthContext';
import { useFinanceData } from '../../src/context/FinanceDataContext';
import {
  VividFeatureIcon,
  type VividFeatureIconName,
} from '../../src/components/ui/VividFeatureIcon';
import { ResponsiveModal } from '../../src/components/ui/ResponsiveModal';
import { FadeSlideIn, SpinningView } from '../../src/components/ui/Motion';
import { showToast } from '../../src/components/ui/ToastHost';
import { MOTION } from '../../src/utils/motionConfig';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  parseBackup,
  serializeBackup,
  summarizeBackup,
  transactionsToCsv,
  type SheetingBackup,
} from '../../src/utils/dataExport';
import { interpolate } from '../../src/utils/interpolate';
import { isPluggyPassportOwner } from '../../src/utils/pluggyAccess';
import {
  detectDuplicateTransactions,
  IGNORED_DUPLICATES_CONFIG_KEY,
  parseIgnoredDuplicatesConfig,
} from '../../src/utils/duplicateDetector';
import { restoreBackup, type BackupRestoreMode } from '../../src/services/backupRestore';
import { BankImportModal } from '../../src/components/Import/BankImportModal';
import { DuplicateCleanupModal } from '../../src/components/Menu/DuplicateCleanupModal';
import {
  MonthlyDigestModal,
  type DigestExportMode,
  type DigestExportResult,
  type DigestFormat,
} from '../../src/components/Menu/MonthlyDigestModal';
import { toDateKey } from '../../src/utils/dateKey';

type SettingIconProps = { size?: number; color?: string };

interface SettingItemProps {
  icon?: React.ComponentType<SettingIconProps>;
  vividIcon?: VividFeatureIconName;
  spinning?: boolean;
  label: string;
  value?: string;
  onClick?: () => void;
  color?: string;
  badgeCount?: number;
  isLast?: boolean;
  disabled?: boolean;
  accessibilityLabel?: string;
}

const SettingItem = ({
  icon: Icon,
  vividIcon,
  spinning = false,
  label,
  value,
  onClick,
  color,
  isLast,
  disabled,
  accessibilityLabel,
  badgeCount,
}: SettingItemProps) => {
  const { colors } = useAppTheme();
  return (
    <Pressable
      onPress={onClick}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? (value ? `${label}. ${value}` : label)}
      accessibilityState={{ disabled: Boolean(disabled) }}
      style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
        styles.settingRow,
        {
          borderBottomColor: colors.border,
          borderBottomWidth: isLast ? 0 : StyleSheet.hairlineWidth,
          opacity: disabled ? 0.55 : pressed ? 0.7 : 1,
          backgroundColor: hovered && !disabled ? colors.surface : 'transparent',
        },
      ]}
    >
      <View style={styles.settingLeft}>
        {vividIcon ? (
          spinning ? (
            <SpinningView spinning>
              <VividFeatureIcon name={vividIcon} size={36} />
            </SpinningView>
          ) : (
            <VividFeatureIcon name={vividIcon} size={36} />
          )
        ) : Icon ? (
          <Icon size={21} color={color || colors.textSecondary} />
        ) : null}
        <View style={{ flexDirection: 'column', flex: 1 }}>
          <Text style={{ fontWeight: '600', fontSize: 15, color: colors.textPrimary }}>
            {label}
          </Text>
          {value ? (
            <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2, fontVariant: ['tabular-nums'] }}>
              {value}
            </Text>
          ) : null}
        </View>
      </View>
      <View style={styles.settingRight}>
        {badgeCount != null && badgeCount > 0 ? (
          <View style={[styles.badgePill, { backgroundColor: colors.brand }]}>
            <Text style={[styles.badgeText, { color: colors.brandOn }]}>{badgeCount}</Text>
          </View>
        ) : null}
        <ChevronRight size={18} color={colors.textSecondary} />
      </View>
    </Pressable>
  );
};

export default function MenuScreen() {
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const dangerColor = isDark ? colors.redDark : colors.red;
  const successColor = isDark ? colors.greenDark : colors.green;
  const { toggleTheme } = useTheme();
  const { language, setLanguage, t } = useLanguage();
  const { hideBalances, setHideBalances } = usePrivacy();
  const {
    user,
    rememberMe,
    setRememberMe,
    syncState,
    lastSyncedAt,
    syncNow,
    signOut,
    deleteAccountAndData,
  } = useAuth();
  const handleToggleRememberMe = async (next: boolean) => {
    await setRememberMe(next);
    showToast({
      message: next
        ? t('auth.remember_me_enabled_toast')
        : t('auth.remember_me_disabled_toast'),
    });
  };
  const { transactions } = useFinanceData();
  const rawIgnoredDuplicates = useConfigValue(IGNORED_DUPLICATES_CONFIG_KEY, '[]');
  const ignoredPairKeys = useMemo(
    () => parseIgnoredDuplicatesConfig(rawIgnoredDuplicates),
    [rawIgnoredDuplicates]
  );
  const duplicateCount = useMemo(
    () => detectDuplicateTransactions(transactions, { ignoredPairKeys }).duplicateCount,
    [transactions, ignoredPairKeys]
  );
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;
  const [isAdvancedExpanded, setIsAdvancedExpanded] = useState<boolean>(isDesktop);
  const prevIsDesktopRef = useRef<boolean>(isDesktop);
  useEffect(() => {
    if (prevIsDesktopRef.current !== isDesktop) {
      prevIsDesktopRef.current = isDesktop;
      setIsAdvancedExpanded(isDesktop);
    }
  }, [isDesktop]);

  const config = useSQL<{ key: string; value: string }>(
    'SELECT * FROM config WHERE deleted_at IS NULL'
  );
  const userName =
    config.find((c) => c.key === 'user_name')?.value ||
    (user?.user_metadata?.full_name as string) ||
    t('menu.user_default');
  const userEmail = user?.email || config.find((c) => c.key === 'user_email')?.value || '';
  const userPhoto = config.find((c) => c.key === 'user_photo')?.value;

  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [emailInput, setEmailInput] = useState('');

  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isStatementImportOpen, setIsStatementImportOpen] = useState(false);
  const [isDuplicateCleanupOpen, setIsDuplicateCleanupOpen] = useState(false);
  const [isMonthlyDigestOpen, setIsMonthlyDigestOpen] = useState(false);
  const [importJsonInput, setImportJsonInput] = useState('');
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [parsedBackup, setParsedBackup] = useState<SheetingBackup | null>(null);
  const [importMode, setImportMode] = useState<BackupRestoreMode>('merge');
  const [importError, setImportError] = useState<string | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [isExportingDigest, setIsExportingDigest] = useState(false);
  const digestExportInFlightRef = useRef(false);

  const openImportModal = () => {
    setImportJsonInput('');
    setSelectedFileName(null);
    setParsedBackup(null);
    setImportMode('merge');
    setImportError(null);
    setIsRestoring(false);
    setIsImportOpen(true);
  };

  const closeImportModal = () => {
    if (isRestoring) return;
    setIsImportOpen(false);
  };

  const handleValidateBackupRaw = (raw: string, fileName: string | null = null) => {
    try {
      const parsed = parseBackup(raw);
      setParsedBackup(parsed);
      setSelectedFileName(fileName);
      setImportError(null);
    } catch (err) {
      setParsedBackup(null);
      setImportError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleChooseJsonFileOnWeb = () => {
    if (typeof document === 'undefined') return;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        setImportJsonInput(text);
        handleValidateBackupRaw(text, file.name);
      } catch (err) {
        setImportError(err instanceof Error ? err.message : String(err));
      }
    };
    input.click();
  };

  const handleConfirmRestore = async () => {
    if (!parsedBackup || isRestoring) return;
    setIsRestoring(true);
    setImportError(null);
    try {
      await restoreBackup(parsedBackup, {
        mode: importMode,
        userId: user?.id ?? null,
      });
      if (user) {
        void syncNow();
      }
      setIsImportOpen(false);
      appAlert(t('common.success'), t('backup.restore_success'));
    } catch (err) {
      console.error('Backup restore failed:', err);
      setImportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsRestoring(false);
    }
  };

  const openProfileModal = () => {
    setNameInput(config.find((c) => c.key === 'user_name')?.value || userName);
    setEmailInput(userEmail);
    setIsProfileOpen(true);
  };

  const handleSaveProfile = async () => {
    await db.withTransactionAsync(async () => {
      await setConfigValue('user_name', nameInput.trim() || t('menu.user_default'), user?.id);
      await setConfigValue('user_email', emailInput.trim(), user?.id);
    });
    setIsProfileOpen(false);
  };

  const downloadTextFileOnWeb = (filename: string, content: string, mimeType: string): boolean => {
    if (
      typeof document === 'undefined' ||
      typeof URL === 'undefined' ||
      typeof URL.createObjectURL !== 'function' ||
      typeof Blob === 'undefined'
    ) {
      return false;
    }
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  };

  const handleExportJson = async () => {
    try {
      const [
        transactions,
        budgetCategories,
        tags,
        tagKeywords,
        dailyStatus,
        cfg,
        creditCards,
      ] = await Promise.all([
        db.query<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'),
        db.query<BudgetCategory>('SELECT * FROM budget_categories WHERE deleted_at IS NULL'),
        db.query<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL'),
        db.query<{ id: string; tagId: string; keyword: string }>(
          'SELECT * FROM tag_keywords WHERE deleted_at IS NULL'
        ),
        db.query<{ date: string; isChecked: boolean }>(
          'SELECT * FROM daily_status WHERE deleted_at IS NULL'
        ),
        db.query<{ key: string; value: string }>('SELECT * FROM config WHERE deleted_at IS NULL'),
        db.query<CreditCard>('SELECT * FROM credit_cards WHERE deleted_at IS NULL'),
      ]);

      const json = serializeBackup({
        transactions,
        budgetCategories,
        tags,
        tagKeywords,
        dailyStatus,
        config: cfg,
        creditCards,
      });

      if (Platform.OS === 'web') {
        const filename = `prumo-backup-${toDateKey(new Date())}.json`;
        downloadTextFileOnWeb(filename, json, 'application/json;charset=utf-8');
        appAlert(t('common.success'), filename);
      } else {
        await Share.share({
          title: 'Prumo Backup (JSON)',
          message: json,
        });
      }
    } catch (err) {
      console.error('JSON export failed:', err);
      appAlert(t('common.error'), String(err));
    }
  };

  const handleExportCsv = async () => {
    try {
      const [transactions, tags] = await Promise.all([
        db.query<Transaction>('SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'),
        db.query<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL'),
      ]);
      const csv = transactionsToCsv(transactions, tags);
      if (Platform.OS === 'web') {
        const filename = `prumo-transactions-${toDateKey(new Date())}.csv`;
        downloadTextFileOnWeb(filename, csv, 'text/csv;charset=utf-8');
        appAlert(t('common.success'), filename);
      } else {
        await Share.share({
          title: 'Prumo Transactions (CSV)',
          message: csv,
        });
      }
    } catch (err) {
      console.error('CSV export failed:', err);
      appAlert(t('common.error'), String(err));
    }
  };

  const isShareCancelledError = (err: unknown): boolean => {
    const message = err instanceof Error ? err.message : String(err ?? '');
    return /cancel|dismiss|did not share/i.test(message);
  };

  const performExportMonthlyDigest = async ({
    monthKey,
    format,
    content,
    mode,
  }: {
    monthKey: string;
    format: DigestFormat;
    content: string;
    mode: DigestExportMode;
  }): Promise<DigestExportResult> => {
    if (digestExportInFlightRef.current) {
      return { status: 'cancelled' };
    }
    digestExportInFlightRef.current = true;
    setIsExportingDigest(true);
    try {
      const ext = format === 'markdown' ? 'md' : 'txt';
      const mimeType =
        format === 'markdown'
          ? 'text/markdown;charset=utf-8'
          : 'text/plain;charset=utf-8';
      const filename = `prumo-digest-${monthKey}.${ext}`;

      if (Platform.OS === 'web') {
        if (mode === 'copy') {
          let copied = false;
          if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            try {
              await navigator.clipboard.writeText(content);
              copied = true;
            } catch {
              copied = false;
            }
          }

          if (copied) {
            return { status: 'copied', message: t('digest.copied_toast') };
          }
        }

        if (downloadTextFileOnWeb(filename, content, mimeType)) {
          return {
            status: 'downloaded',
            message: interpolate(t('digest.downloaded_toast'), { filename }),
          };
        }
        throw new Error('Clipboard and file download are unavailable in this browser.');
      }

      try {
        const result = await Share.share({
          title: interpolate(t('digest.share_title'), { month: monthKey }),
          message: content,
        });
        if (result.action === Share.sharedAction) {
          setIsMonthlyDigestOpen(false);
          showToast({ message: t('sd_v2.shared_toast') });
          return { status: 'shared', message: t('sd_v2.shared_toast') };
        }
        return { status: 'cancelled' };
      } catch (err) {
        if (!isShareCancelledError(err)) {
          console.error('Monthly digest share failed:', err);
          appAlert(t('common.error'), String(err));
          return { status: 'error' };
        }
        return { status: 'cancelled' };
      }
    } catch (err) {
      console.error('Monthly digest export failed:', err);
      appAlert(t('common.error'), String(err));
      return { status: 'error' };
    } finally {
      digestExportInFlightRef.current = false;
      setIsExportingDigest(false);
    }
  };

  const handleReset = () => {
    appAlert(t('menu.reset_title'), t('menu.reset_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          await db.clearAllLocalData();
          appAlert(t('common.success'), t('menu.reset_success'), [
            {
              text: 'OK',
              onPress: () => {
                emitResetOnboarding();
                router.replace('/');
              },
            },
          ]);
        },
      },
    ]);
  };

  const handleDeleteCloudAccount = () => {
    appAlert(t('cloud.delete_account'), t('cloud.delete_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          const res = await deleteAccountAndData();
          if (!res.ok) {
            appAlert(t('common.error'), res.error ? t(res.error) : t('auth.generic_error'));
            return;
          }
          appAlert(t('common.success'), t('cloud.delete_success'), [
            {
              text: 'OK',
              onPress: () => {
                emitResetOnboarding();
                router.replace('/');
              },
            },
          ]);
        },
      },
    ]);
  };

  const syncSubtitle =
    syncState === 'syncing'
      ? t('cloud.syncing')
      : syncState === 'error'
        ? t('cloud.sync_error')
        : lastSyncedAt
          ? `${t('cloud.synced')} · ${new Date(lastSyncedAt).toLocaleTimeString()}`
          : t('cloud.synced');

  const appVersion = Constants.expoConfig?.version ?? '1.0.0';

  return (
    <View style={[styles.container, { backgroundColor: isDark ? colors.bg : colors.surface, paddingTop: insets.top }]}>
      {isDesktop && (
        <View style={[styles.desktopTopBar, { backgroundColor: colors.bg, borderBottomColor: colors.border }]}>
          <Text style={[styles.desktopPageTitle, { color: colors.textPrimary }]}>
            {t('menu.title')}
          </Text>
        </View>
      )}

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: isDesktop ? 24 : 12 },
        ]}
      >
        {!isDesktop && (
          <View style={{ paddingVertical: 12 }}>
            <Text style={[styles.headerTitle, { color: colors.textPrimary }]}>
              {t('menu.title')}
            </Text>
          </View>
        )}

        <FadeSlideIn delay={0}>
          <Pressable
            onPress={openProfileModal}
            style={[
              styles.profileCard,
              { backgroundColor: colors.cardBg },
            ]}
          >
            {userPhoto ? (
              <Image source={{ uri: userPhoto }} style={styles.profileImage} />
            ) : (
              <View style={[styles.profileInitials, { backgroundColor: colors.primary }]}>
                <User color={colors.bg} size={26} />
              </View>
            )}
            <View style={{ flexDirection: 'column', flex: 1, minWidth: 0 }}>
              <Text
                numberOfLines={1}
                style={{ fontWeight: '700', fontSize: 18, color: colors.textPrimary }}
              >
                {userName}
              </Text>
              {userEmail ? (
                <Text
                  numberOfLines={1}
                  style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}
                >
                  {userEmail}
                </Text>
              ) : (
                <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>
                  {t('menu.edit_profile_sub')}
                </Text>
              )}
            </View>
            <ChevronRight size={20} color={colors.textSecondary} />
          </Pressable>
        </FadeSlideIn>

        <FadeSlideIn delay={MOTION.staggerStep}>
          <View style={styles.settingsGroup}>
          <Text style={[styles.sectionTitle, { color: colors.textSecondary }]}>
            {t('cloud.section')}
          </Text>
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: colors.cardBg },
            ]}
          >
            {!user ? (
              <SettingItem
                vividIcon="cloud"
                label={t('cloud.sign_in')}
                value={t('cloud.sign_in_sub')}
                onClick={() => router.push('/auth/login')}
                isLast
              />
            ) : (
              <>
                <SettingItem
                  vividIcon="sync"
                  spinning={syncState === 'syncing'}
                  label={t('cloud.sync_now')}
                  value={syncSubtitle}
                  onClick={() => syncNow()}
                />
                <Pressable
                  onPress={() => void handleToggleRememberMe(!rememberMe)}
                  accessibilityRole="switch"
                  accessibilityState={{ checked: rememberMe }}
                  aria-checked={rememberMe}
                  accessibilityLabel={`${t('auth.remember_me')}. ${
                    rememberMe
                      ? t('auth.remember_me_active_sub')
                      : t('auth.remember_me_session_sub')
                  }`}
                  style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                    styles.settingRow,
                    {
                      borderBottomColor: colors.border,
                      borderBottomWidth: StyleSheet.hairlineWidth,
                      opacity: pressed ? 0.78 : 1,
                      backgroundColor: hovered ? colors.surface : 'transparent',
                    },
                  ]}
                >
                  <View style={styles.settingLeft}>
                    <VividFeatureIcon name="cloud" size={36} />
                    <View style={{ flexDirection: 'column', flex: 1 }}>
                      <Text style={{ fontWeight: '600', fontSize: 15, color: colors.textPrimary }}>
                        {t('auth.remember_me')}
                      </Text>
                      <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>
                        {rememberMe
                          ? t('auth.remember_me_active_sub')
                          : t('auth.remember_me_session_sub')}
                      </Text>
                    </View>
                  </View>
                  <View style={styles.settingRight}>
                    <Switch
                      value={rememberMe}
                      onValueChange={(next) => void handleToggleRememberMe(next)}
                      trackColor={{ false: colors.border, true: colors.brand }}
                      thumbColor={colors.cardBg}
                      accessibilityElementsHidden
                      importantForAccessibility="no-hide-descendants"
                    />
                  </View>
                </Pressable>
                <SettingItem
                  vividIcon="sign_out"
                  label={t('cloud.sign_out')}
                  value={t('cloud.sign_out_sub')}
                  onClick={signOut}
                />
                <SettingItem
                  vividIcon="trash"
                  label={t('cloud.delete_account')}
                  value={t('cloud.delete_account_sub')}
                  color={dangerColor}
                  onClick={handleDeleteCloudAccount}
                  isLast
                />
              </>
            )}
          </View>

          {/* Tier 1: Dia a dia (Daily Finance) */}
          <Text style={[styles.sectionTitle, { color: colors.textSecondary, marginTop: 24 }]}>
            {t('menu_ia.tier_daily')}
          </Text>
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: colors.cardBg },
            ]}
          >
            {isPluggyPassportOwner(user) ? (
              <SettingItem
                vividIcon="pluggy"
                label={t('pluggy.menu_label')}
                value={t('pluggy.menu_sub')}
                onClick={() => router.push('/pluggy')}
              />
            ) : null}
            <SettingItem
              vividIcon="credit_cards"
              label={t('menu.credit_cards')}
              value={t('menu.credit_cards_sub')}
              onClick={() => router.push('/credit-cards')}
            />
            <SettingItem
              vividIcon="recurring"
              label={t('bills_cal.menu_label')}
              value={t('bills_cal.menu_sub')}
              color={colors.brandText}
              onClick={() => router.push('/recurring')}
            />
            <SettingItem
              vividIcon="bill_check"
              label={t('menu_ia.transactions_label')}
              value={t('menu_ia.transactions_sub')}
              onClick={() => router.push('/transactions')}
            />
            <SettingItem
              vividIcon="ai_chat"
              label={t('aiChat.menu_label')}
              value={t('aiChat.menu_sub')}
              onClick={() => router.push('/ai-chat')}
              isLast
            />
          </View>

          {/* Tier 2: Planejamento & Relatórios (Insights & Planning) */}
          <Text style={[styles.sectionTitle, { color: colors.textSecondary, marginTop: 24 }]}>
            {t('menu_ia.tier_insights')}
          </Text>
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: colors.cardBg },
            ]}
          >
            <SettingItem
              vividIcon="safe_spend"
              label={t('horizonte.title')}
              value={t('menu_ia.horizonte_sub')}
              onClick={() => router.push('/horizonte')}
            />
            <SettingItem
              vividIcon="annual_report"
              label={t('menu.annual_report')}
              value={t('menu.annual_report_sub')}
              onClick={() => router.push('/annual-report')}
            />
            <SettingItem
              vividIcon="breakdown"
              label={t('diario_medio.title')}
              value={t('menu_ia.daily_avg_sub')}
              onClick={() => router.push('/diario-medio')}
            />
            <SettingItem
              vividIcon="monthly_digest"
              label={t('digest.menu_label')}
              value={t('digest.menu_sub')}
              onClick={() => setIsMonthlyDigestOpen(true)}
              accessibilityLabel={`${t('digest.menu_label')}. ${t('digest.menu_sub')}`}
            />
            <SettingItem
              vividIcon="daily_prediction"
              label={t('menu.daily_prediction')}
              onClick={() => router.push('/daily-calculation')}
              isLast
            />
          </View>

          {/* Appearance & Preferences */}
          <Text style={[styles.sectionTitle, { color: colors.textSecondary, marginTop: 24 }]}>
            {t('menu_ia.section_preferences')}
          </Text>
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: colors.cardBg },
            ]}
          >
            <SettingItem
              vividIcon={isDark ? 'theme_dark' : 'theme_light'}
              label={t('menu.theme')}
              value={isDark ? t('menu.theme_dark') : t('menu.theme_light')}
              onClick={toggleTheme}
            />
            <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 12 }}>
                <VividFeatureIcon name="palette" size={36} />
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.textPrimary }}>
                  {t('menu.color_palette')}
                </Text>
              </View>
              <ThemeSchemePicker compact />
            </View>
            <SettingItem
              vividIcon="language"
              label={t('menu.language')}
              value={language === 'pt' ? t('menu.language.pt') : t('menu.language.en')}
              onClick={() => setLanguage(language === 'pt' ? 'en' : 'pt')}
            />
            <Pressable
              onPress={() => setHideBalances(!hideBalances)}
              accessibilityRole="switch"
              accessibilityState={{ checked: hideBalances }}
              aria-checked={hideBalances}
              accessibilityLabel={`${t('menu_ia.privacy_label')}. ${
                hideBalances
                  ? t('menu_ia.privacy_on_sub')
                  : t('menu_ia.privacy_off_sub')
              }`}
              style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.settingRow,
                {
                  borderBottomWidth: 0,
                  opacity: pressed ? 0.78 : 1,
                  backgroundColor: hovered ? colors.surface : 'transparent',
                },
              ]}
            >
              <View style={styles.settingLeft}>
                <View
                  style={[
                    styles.privacyIconBox,
                    { backgroundColor: colors.surface },
                  ]}
                >
                  {hideBalances ? (
                    <EyeOff size={20} color={colors.brandText} />
                  ) : (
                    <Eye size={20} color={colors.textSecondary} />
                  )}
                </View>
                <View style={{ flexDirection: 'column', flex: 1 }}>
                  <Text style={{ fontWeight: '600', fontSize: 15, color: colors.textPrimary }}>
                    {t('menu_ia.privacy_label')}
                  </Text>
                  <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>
                    {hideBalances
                      ? t('menu_ia.privacy_on_sub')
                      : t('menu_ia.privacy_off_sub')}
                  </Text>
                </View>
              </View>
              <View style={styles.settingRight}>
                <Switch
                  value={hideBalances}
                  onValueChange={setHideBalances}
                  trackColor={{ false: colors.border, true: colors.brand }}
                  thumbColor={colors.cardBg}
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                />
              </View>
            </Pressable>
          </View>

          {/* Tier 3: Integrações & Avançado (Power Tools & Integrations — collapsible accordion) */}
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: colors.cardBg, marginTop: 24 },
            ]}
          >
            <Pressable
              onPress={() => setIsAdvancedExpanded((prev) => !prev)}
              accessibilityRole="button"
              accessibilityState={{ expanded: isAdvancedExpanded }}
              accessibilityLabel={
                !isAdvancedExpanded && duplicateCount > 0
                  ? `${t('menu_ia.tier_advanced')}. ${t('menu_ia.tier_advanced_sub')}. ${duplicateCount}`
                  : `${t('menu_ia.tier_advanced')}. ${t('menu_ia.tier_advanced_sub')}`
              }
              style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
                styles.accordionHeader,
                {
                  borderBottomColor: colors.border,
                  borderBottomWidth: isAdvancedExpanded ? StyleSheet.hairlineWidth : 0,
                  opacity: pressed ? 0.78 : 1,
                  backgroundColor: hovered ? colors.surface : 'transparent',
                },
              ]}
            >
              <View style={{ flex: 1, marginRight: 12 }}>
                <Text style={{ fontWeight: '700', fontSize: 15, color: colors.textPrimary }}>
                  {t('menu_ia.tier_advanced')}
                </Text>
                <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>
                  {t('menu_ia.tier_advanced_sub')}
                </Text>
              </View>
              <View style={styles.settingRight}>
                {!isAdvancedExpanded && duplicateCount > 0 ? (
                  <View style={[styles.badgePill, { backgroundColor: colors.brand }]}>
                    <Text style={[styles.badgeText, { color: colors.brandOn }]}>
                      {duplicateCount}
                    </Text>
                  </View>
                ) : null}
                <View
                  style={{
                    transform: [{ rotate: isAdvancedExpanded ? '180deg' : '0deg' }],
                  }}
                >
                  <ChevronDown size={20} color={colors.textSecondary} />
                </View>
              </View>
            </Pressable>

            {isAdvancedExpanded ? (
              <>
                <SettingItem
                  vividIcon="mcp"
                  label={t('mcp.menu_label')}
                  value={t('mcp.menu_sub')}
                  onClick={() => router.push('/mcp')}
                />
                <SettingItem
                  vividIcon="telegram"
                  label={t('menu.telegram')}
                  value={t('menu.telegram_sub')}
                  onClick={() => router.push('/telegram')}
                />
                <SettingItem
                  vividIcon="import_statement"
                  label={t('menu.import_statement')}
                  value={t('menu.import_statement_sub')}
                  onClick={() => setIsStatementImportOpen(true)}
                />
                <SettingItem
                  vividIcon="duplicates"
                  label={t('dupes.menu_title')}
                  value={
                    duplicateCount > 0
                      ? t('dupes.menu_sub_found').replace('{count}', String(duplicateCount))
                      : t('dupes.menu_sub_clean')
                  }
                  badgeCount={duplicateCount}
                  onClick={() => setIsDuplicateCleanupOpen(true)}
                />
                <SettingItem
                  vividIcon="export_json"
                  label={t('menu.export_json')}
                  value={t('menu.export_json_sub')}
                  onClick={handleExportJson}
                />
                <SettingItem
                  vividIcon="import_json"
                  label={t('menu.import_json')}
                  value={t('menu.import_json_sub')}
                  onClick={openImportModal}
                />
                <SettingItem
                  vividIcon="export_csv"
                  label={t('menu.export_csv')}
                  value={t('menu.export_csv_sub')}
                  onClick={handleExportCsv}
                />
                {isPluggyPassportOwner(user) ? (
                  <SettingItem
                    vividIcon="safe_spend"
                    label={t('pluggy_port.menu_label')}
                    value={t('pluggy_port.menu_sub')}
                    onClick={() => router.push('/pluggy-portfolio')}
                  />
                ) : null}
                <SettingItem
                  vividIcon="onboarding"
                  label={t('menu.onboarding')}
                  value={t('menu.onboarding_sub')}
                  onClick={() => {
                    emitOpenOnboarding(1);
                    router.navigate('/');
                  }}
                />
                <SettingItem
                  vividIcon="whats_new"
                  label={t('menu.whats_new')}
                  onClick={() => appAlert(t('menu.whats_new'), t('menu.whats_new_body'))}
                />
                <SettingItem
                  vividIcon="trash"
                  label={t('menu.reset_account')}
                  value={t('menu.reset_account_sub')}
                  color={dangerColor}
                  onClick={handleReset}
                  isLast
                />
              </>
            ) : null}
          </View>
        </View>
        </FadeSlideIn>

        <View style={styles.privacyFooter}>
          <ShieldCheck size={18} color={user ? successColor : colors.brandText} />
          <Text style={[styles.privacyText, { color: colors.textSecondary }]}>
            {user ? t('menu.cloud_sync_note') : t('menu.local_first_note')}
          </Text>
        </View>
        <Text style={[styles.versionText, { color: colors.textSecondary }]}>
          Prumo v{appVersion}
        </Text>
      </ScrollView>

      <ResponsiveModal
        visible={isProfileOpen}
        onClose={() => setIsProfileOpen(false)}
        maxWidth={460}
      >
        <View style={styles.modalBody}>
          <View style={styles.sheetHeader}>
            <Text style={[styles.sheetTitle, { color: colors.textPrimary }]}>
              {t('menu.edit_profile')}
            </Text>
            <Pressable onPress={() => setIsProfileOpen(false)} hitSlop={11}>
              <X size={22} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
            {t('menu.profile_name')}
          </Text>
          <TextInput
            value={nameInput}
            onChangeText={setNameInput}
            placeholder={t('menu.user_default')}
            placeholderTextColor={colors.textSecondary}
            style={[
              styles.input,
              { color: colors.textPrimary, borderBottomColor: colors.border },
            ]}
          />

          <Text style={[styles.inputLabel, { color: colors.textSecondary, marginTop: 20 }]}>
            {t('menu.profile_email')}
          </Text>
          <TextInput
            value={emailInput}
            onChangeText={setEmailInput}
            keyboardType="email-address"
            autoCapitalize="none"
            placeholder="email@example.com"
            placeholderTextColor={colors.textSecondary}
            style={[
              styles.input,
              { color: colors.textPrimary, borderBottomColor: colors.border },
            ]}
          />

          <Pressable
            onPress={handleSaveProfile}
            style={[styles.saveBtn, { backgroundColor: colors.primary }]}
          >
            <Text style={[styles.saveBtnText, { color: colors.bg }]}>
              {t('common.save')}
            </Text>
          </Pressable>
        </View>
      </ResponsiveModal>

      <ResponsiveModal
        visible={isImportOpen}
        onClose={closeImportModal}
        maxWidth={500}
      >
        <ScrollView contentContainerStyle={styles.modalBody} keyboardShouldPersistTaps="handled">
          <View style={styles.sheetHeader}>
            <Text style={[styles.sheetTitle, { color: colors.textPrimary }]}>
              {t('backup.modal_title')}
            </Text>
            <Pressable onPress={closeImportModal} hitSlop={11} disabled={isRestoring}>
              <X size={22} color={colors.textPrimary} />
            </Pressable>
          </View>

          <Text style={[styles.importSub, { color: colors.textSecondary }]}>
            {t('backup.modal_subtitle')}
          </Text>

          {!parsedBackup ? (
            <View style={{ gap: 14 }}>
              {Platform.OS === 'web' && (
                <Pressable
                  onPress={handleChooseJsonFileOnWeb}
                  style={({ pressed }) => [
                    styles.filePickerBtn,
                    {
                      borderColor: colors.primary,
                      backgroundColor: colors.bg,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <Upload size={18} color={colors.textPrimary} />
                  <Text style={[styles.filePickerBtnText, { color: colors.textPrimary }]}>
                    {t('backup.choose_file')}
                  </Text>
                </Pressable>
              )}

              <View>
                <Text style={[styles.inputLabel, { color: colors.textSecondary }]}>
                  {t('backup.paste_label')}
                </Text>
                <TextInput
                  value={importJsonInput}
                  onChangeText={(val) => {
                    setImportJsonInput(val);
                    if (importError) setImportError(null);
                  }}
                  multiline
                  numberOfLines={5}
                  placeholder={t('backup.paste_placeholder')}
                  placeholderTextColor={colors.textSecondary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.jsonTextarea,
                    {
                      color: colors.textPrimary,
                      backgroundColor: colors.surface,
                    },
                  ]}
                />
              </View>

              {Boolean(importError) && (
                <View
                  style={[
                    styles.errorBanner,
                    { backgroundColor: colors.surface },
                  ]}
                >
                  <AlertTriangle size={16} color={dangerColor} />
                  <Text style={[styles.errorBannerText, { color: dangerColor }]}>
                    {importError}
                  </Text>
                </View>
              )}

              <Pressable
                onPress={() => handleValidateBackupRaw(importJsonInput.trim(), null)}
                disabled={!importJsonInput.trim()}
                style={[
                  styles.saveBtn,
                  {
                    marginTop: 6,
                    backgroundColor: colors.primary,
                    opacity: importJsonInput.trim() ? 1 : 0.45,
                  },
                ]}
              >
                <Text style={[styles.saveBtnText, { color: colors.bg }]}>
                  {t('backup.parse_btn')}
                </Text>
              </Pressable>
            </View>
          ) : (
            (() => {
              const summary = summarizeBackup(parsedBackup);
              const exportedLabel = (() => {
                const d = new Date(summary.exportedAt);
                return Number.isNaN(d.getTime()) ? summary.exportedAt : d.toLocaleString();
              })();

              return (
                <View style={{ gap: 16 }}>
                  <View
                    style={[
                      styles.summaryBox,
                      { backgroundColor: colors.surface },
                    ]}
                  >
                    <View style={styles.summaryHeaderRow}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text
                          numberOfLines={1}
                          style={[styles.summaryTitle, { color: colors.textPrimary }]}
                        >
                          {selectedFileName || t('backup.preview_title')}
                        </Text>
                        <Text
                          style={{
                            fontSize: 12,
                            color: colors.textSecondary,
                            marginTop: 2,
                            fontVariant: ['tabular-nums'],
                          }}
                        >
                          {t('backup.exported_at')}: {exportedLabel}
                        </Text>
                      </View>
                      <Pressable
                        hitSlop={12}
                        onPress={() => {
                          setParsedBackup(null);
                          setSelectedFileName(null);
                          setImportError(null);
                        }}
                        disabled={isRestoring}
                      >
                        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.brandText }}>
                          {t('backup.change_source')}
                        </Text>
                      </Pressable>
                    </View>

                    <View style={[styles.summaryCountsGrid, { borderTopColor: colors.border }]}>
                      {[
                        { label: t('backup.count_transactions'), count: summary.transactions },
                        { label: t('backup.count_categories'), count: summary.budgetCategories },
                        { label: t('backup.count_tags'), count: summary.tags },
                        { label: t('backup.count_cards'), count: summary.creditCards },
                        { label: t('backup.count_checkins'), count: summary.dailyStatus },
                      ].map((row) => (
                        <View key={row.label} style={styles.summaryCountRow}>
                          <Text style={{ fontSize: 13, color: colors.textSecondary }}>
                            {row.label}
                          </Text>
                          <Text
                            style={[styles.summaryCountValue, { color: colors.textPrimary }]}
                          >
                            {row.count}
                          </Text>
                        </View>
                      ))}
                    </View>
                  </View>

                  <View style={{ gap: 8 }}>
                    <Text style={[styles.inputLabel, { color: colors.textSecondary, marginBottom: 2 }]}>
                      {t('backup.mode_label')}
                    </Text>

                    {(['merge', 'replace'] as const).map((modeOption) => {
                      const selected = importMode === modeOption;
                      const isReplace = modeOption === 'replace';
                      const activeAccent = isReplace ? dangerColor : colors.primary;
                      return (
                        <Pressable
                          key={modeOption}
                          onPress={() => setImportMode(modeOption)}
                          disabled={isRestoring}
                          style={[
                            styles.modeCard,
                            {
                              backgroundColor: selected ? colors.cardBg : colors.surface,
                              ...(selected
                                ? { borderWidth: StyleSheet.hairlineWidth, borderColor: activeAccent }
                                : undefined),
                            },
                          ]}
                        >
                          <View
                            style={[
                              styles.modeRadio,
                              {
                                borderColor: selected ? activeAccent : colors.textSecondary,
                                backgroundColor: selected
                                  ? isReplace
                                    ? colors.red
                                    : colors.primary
                                  : 'transparent',
                              },
                            ]}
                          >
                            {selected && (
                              <Check
                                size={12}
                                color={isReplace ? '#FFFFFF' : colors.bg}
                              />
                            )}
                          </View>
                          <View style={{ flex: 1 }}>
                            <Text
                              style={{
                                fontSize: 15,
                                fontWeight: '700',
                                color: selected && isReplace ? dangerColor : colors.textPrimary,
                              }}
                            >
                              {isReplace ? t('backup.mode_replace') : t('backup.mode_merge')}
                            </Text>
                            <Text
                              style={{
                                fontSize: 13,
                                color: colors.textSecondary,
                                marginTop: 3,
                                lineHeight: 18,
                              }}
                            >
                              {isReplace
                                ? t('backup.mode_replace_desc')
                                : t('backup.mode_merge_desc')}
                            </Text>
                          </View>
                        </Pressable>
                      );
                    })}
                  </View>

                  {Boolean(importError) && (
                    <View
                      style={[
                        styles.errorBanner,
                        { backgroundColor: colors.surface },
                      ]}
                    >
                      <AlertTriangle size={16} color={dangerColor} />
                      <Text style={[styles.errorBannerText, { color: dangerColor }]}>
                        {importError}
                      </Text>
                    </View>
                  )}

                  <View style={styles.importActionsRow}>
                    <Pressable
                      onPress={closeImportModal}
                      disabled={isRestoring}
                      style={[
                        styles.cancelImportBtn,
                        { backgroundColor: colors.surface },
                      ]}
                    >
                      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.textPrimary }}>
                        {t('common.cancel')}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={handleConfirmRestore}
                      disabled={isRestoring}
                      style={[
                        styles.confirmImportBtn,
                        {
                          backgroundColor: importMode === 'replace' ? colors.red : colors.primary,
                          opacity: isRestoring ? 0.6 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={{
                          fontSize: 15,
                          fontWeight: '700',
                          color: importMode === 'replace' ? '#FFFFFF' : colors.bg,
                        }}
                      >
                        {isRestoring
                          ? t('backup.restoring')
                          : importMode === 'replace'
                            ? t('backup.restore_replace_cta')
                            : t('backup.restore_merge_cta')}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              );
            })()
          )}
        </ScrollView>
      </ResponsiveModal>

      <BankImportModal
        visible={isStatementImportOpen}
        onClose={() => setIsStatementImportOpen(false)}
      />

      <DuplicateCleanupModal
        visible={isDuplicateCleanupOpen}
        onClose={() => setIsDuplicateCleanupOpen(false)}
      />

      <MonthlyDigestModal
        visible={isMonthlyDigestOpen}
        onClose={() => setIsMonthlyDigestOpen(false)}
        isExporting={isExportingDigest}
        onExportDigest={performExportMonthlyDigest}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  desktopTopBar: {
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  desktopPageTitle: { fontSize: 22, fontWeight: '700' },
  scrollContent: {
    paddingHorizontal: 18,
    paddingBottom: 100,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
  },
  headerTitle: { fontSize: 24, fontWeight: '700' },
  profileCard: {
    borderRadius: 16,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginBottom: 24,
  },
  profileImage: { width: 48, height: 48, borderRadius: 24 },
  profileInitials: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingsGroup: { marginBottom: 16 },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '700',
    marginBottom: 8,
    marginLeft: 4,
  },
  sectionCard: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 15,
    paddingHorizontal: 16,
  },
  accordionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  privacyIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  settingLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    flex: 1,
    marginRight: 12,
  },
  settingRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  badgePill: {
    minWidth: 24,
    height: 22,
    paddingHorizontal: 7,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  privacyFooter: {
    marginTop: 20,
    padding: 14,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  privacyText: { fontSize: 12, flexShrink: 1 },
  versionText: { textAlign: 'center', fontSize: 12, marginTop: 12 },
  modalBody: { padding: 24, paddingBottom: 32 },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 24,
  },
  sheetTitle: { fontSize: 20, fontWeight: '700' },
  inputLabel: { fontSize: 13, marginBottom: 6 },
  input: { fontSize: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  saveBtn: { marginTop: 28, padding: 16, borderRadius: 8, alignItems: 'center' },
  saveBtnText: { fontSize: 17, fontWeight: '700' },
  importSub: { fontSize: 14, lineHeight: 20, marginBottom: 16 },
  filePickerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderStyle: 'dashed',
  },
  filePickerBtnText: { fontSize: 15, fontWeight: '700' },
  jsonTextarea: {
    minHeight: 110,
    borderRadius: 8,
    padding: 12,
    fontSize: 13,
    textAlignVertical: 'top',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: 12,
    borderRadius: 8,
  },
  errorBannerText: { fontSize: 13, flex: 1 },
  summaryBox: {
    borderRadius: 16,
    padding: 14,
    gap: 12,
  },
  summaryHeaderRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 10,
  },
  summaryTitle: { fontSize: 15, fontWeight: '700' },
  summaryCountsGrid: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 6,
  },
  summaryCountRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  summaryCountValue: {
    fontSize: 14,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  modeCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 14,
    borderRadius: 8,
  },
  modeRadio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  importActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  cancelImportBtn: {
    flex: 1,
    paddingVertical: 14,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  confirmImportBtn: {
    flex: 1.4,
    paddingVertical: 14,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
