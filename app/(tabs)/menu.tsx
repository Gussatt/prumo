import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  Image,
  ScrollView,
  TextInput,
  Share,
  Platform,
  useWindowDimensions,
  type PressableStateCallbackType,
} from 'react-native';
import { appAlert } from '../../src/components/ui/AppAlertHost';
import { useRouter } from 'expo-router';
import {
  User,
  Database,
  FileSpreadsheet,
  ChevronRight,
  AlertTriangle,
  Moon,
  Sun,
  Globe,
  ShieldCheck,
  X,
  Cloud,
  RefreshCw,
  LogOut,
  Trash2,
  CreditCard as CardIcon,
  Compass,
  Sparkles,
  Palette,
} from 'lucide-react-native';
import { ThemeSchemePicker } from '../../src/components/ui/ThemeSchemePicker';
import { emitOpenOnboarding } from '../../src/utils/onboardingSchedule';
import Constants from 'expo-constants';
import {
  useSQL,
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
import { useAuth } from '../../src/context/AuthContext';
import { AppIcon } from '../../src/components/AppIcon';
import { ResponsiveModal } from '../../src/components/ui/ResponsiveModal';
import { FadeSlideIn, SpinningView } from '../../src/components/ui/Motion';
import { MOTION } from '../../src/utils/motionConfig';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { serializeBackup, transactionsToCsv } from '../../src/utils/dataExport';

type SettingIconProps = { size?: number; color?: string };

interface SettingItemProps {
  icon: React.ComponentType<SettingIconProps>;
  label: string;
  value?: string;
  onClick?: () => void;
  color?: string;
  isLast?: boolean;
}

const SettingItem = ({ icon: Icon, label, value, onClick, color, isLast }: SettingItemProps) => {
  const { colors } = useAppTheme();
  return (
    <Pressable
      onPress={onClick}
      style={({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
        styles.settingRow,
        {
          borderBottomColor: colors.border,
          borderBottomWidth: isLast ? 0 : 1,
          opacity: pressed ? 0.7 : 1,
          backgroundColor: hovered ? colors.bg : 'transparent',
        },
      ]}
    >
      <View style={styles.settingLeft}>
        <Icon size={21} color={color || colors.textSecondary} />
        <View style={{ flexDirection: 'column', flex: 1 }}>
          <Text style={{ fontWeight: '600', fontSize: 15, color: colors.textPrimary }}>
            {label}
          </Text>
          {value ? (
            <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>{value}</Text>
          ) : null}
        </View>
      </View>
      <ChevronRight size={18} color={colors.textSecondary} />
    </Pressable>
  );
};

export default function MenuScreen() {
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const { toggleTheme } = useTheme();
  const { language, setLanguage, t } = useLanguage();
  const {
    user,
    syncState,
    lastSyncedAt,
    syncNow,
    signOut,
    deleteAccountAndData,
  } = useAuth();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const isDesktop = width >= 900;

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

  const downloadTextFileOnWeb = (filename: string, content: string, mimeType: string) => {
    if (typeof document === 'undefined' || typeof URL === 'undefined') return;
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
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
        const filename = `prumo-backup-${new Date().toISOString().slice(0, 10)}.json`;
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
        const filename = `prumo-transactions-${new Date().toISOString().slice(0, 10)}.csv`;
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

  const handleReset = () => {
    appAlert(t('menu.reset_title'), t('menu.reset_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          await db.clearAllLocalData();
          appAlert(t('common.success'), t('menu.reset_success'));
          router.replace('/');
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
          appAlert(t('common.success'), t('cloud.delete_success'));
          router.replace('/');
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
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      {isDesktop && (
        <View style={[styles.desktopTopBar, { borderBottomColor: colors.border }]}>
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
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            {userPhoto ? (
              <Image source={{ uri: userPhoto }} style={styles.profileImage} />
            ) : (
              <View style={[styles.profileInitials, { backgroundColor: colors.primary }]}>
                <User color={isDark ? '#000' : '#fff'} size={26} />
              </View>
            )}
            <View style={{ flexDirection: 'column', flex: 1 }}>
              <Text style={{ fontWeight: 'bold', fontSize: 18, color: colors.textPrimary }}>
                {userName}
              </Text>
              {userEmail ? (
                <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>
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
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            {!user ? (
              <SettingItem
                icon={Cloud}
                label={t('cloud.sign_in')}
                value={t('cloud.sign_in_sub')}
                onClick={() => router.push('/auth/login')}
                isLast
              />
            ) : (
              <>
                <SettingItem
                  icon={(props: SettingIconProps) => (
                    <SpinningView spinning={syncState === 'syncing'}>
                      <RefreshCw {...props} />
                    </SpinningView>
                  )}
                  label={t('cloud.sync_now')}
                  value={syncSubtitle}
                  onClick={() => syncNow()}
                />
                <SettingItem
                  icon={LogOut}
                  label={t('cloud.sign_out')}
                  value={t('cloud.sign_out_sub')}
                  onClick={signOut}
                />
                <SettingItem
                  icon={Trash2}
                  label={t('cloud.delete_account')}
                  value={t('cloud.delete_account_sub')}
                  color={colors.red}
                  onClick={handleDeleteCloudAccount}
                  isLast
                />
              </>
            )}
          </View>

          <Text style={[styles.sectionTitle, { color: colors.textSecondary, marginTop: 24 }]}>
            {t('menu.settings_section')}
          </Text>
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <SettingItem
              icon={Compass}
              label={t('menu.onboarding')}
              value={t('menu.onboarding_sub')}
              onClick={() => {
                emitOpenOnboarding(1);
                router.navigate('/');
              }}
            />
            <SettingItem
              icon={(props: SettingIconProps) => <AppIcon name="previsao_diario" {...props} />}
              label={t('menu.daily_prediction')}
              onClick={() => router.push('/daily-calculation')}
            />
            <SettingItem
              icon={CardIcon}
              label={language === 'pt' ? 'Cartões de crédito' : 'Credit cards'}
              value={
                language === 'pt'
                  ? 'Gerenciar cartões e vencimentos'
                  : 'Manage cards and due dates'
              }
              onClick={() => router.push('/credit-cards')}
            />
            <SettingItem
              icon={isDark ? Moon : Sun}
              label={t('menu.theme')}
              value={isDark ? t('menu.theme_dark') : t('menu.theme_light')}
              onClick={toggleTheme}
            />
            <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 12 }}>
                <Palette size={18} color={colors.brandText} />
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.textPrimary }}>
                  {language === 'pt' ? 'Paleta de cores' : 'Color palette'}
                </Text>
              </View>
              <ThemeSchemePicker compact />
            </View>
            <SettingItem
              icon={Globe}
              label={t('menu.language')}
              value={language === 'pt' ? t('menu.language.pt') : t('menu.language.en')}
              onClick={() => setLanguage(language === 'pt' ? 'en' : 'pt')}
            />
            <SettingItem
              icon={Sparkles}
              label={language === 'pt' ? 'O que há de novo' : "What's new"}
              onClick={() =>
                appAlert(
                  language === 'pt' ? 'O que há de novo' : "What's new",
                  language === 'pt'
                    ? '• Grade multi-mês com colunas retráteis e gaveta lateral\n• Cartões de crédito e compras parceladas\n• Projeção de 12 meses e semáforo de saldos claro/escuro\n• Sincronização em nuvem e modo PWA instalável'
                    : '• Multi-month ledger with collapsible columns & side drawer\n• Credit cards & installment purchases\n• 12-month forecast & light/dark balance semaphore\n• Cloud sync & installable PWA',
                )
              }
              isLast
            />
          </View>

          <Text style={[styles.sectionTitle, { color: colors.textSecondary, marginTop: 24 }]}>
            {t('menu.data_section')}
          </Text>
          <View
            style={[
              styles.sectionCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <SettingItem
              icon={Database}
              label={t('menu.export_json')}
              value={t('menu.export_json_sub')}
              onClick={handleExportJson}
            />
            <SettingItem
              icon={FileSpreadsheet}
              label={t('menu.export_csv')}
              value={t('menu.export_csv_sub')}
              onClick={handleExportCsv}
            />
            <SettingItem
              icon={AlertTriangle}
              label={t('menu.reset_account')}
              value={t('menu.reset_account_sub')}
              color={colors.red}
              onClick={handleReset}
              isLast
            />
          </View>
        </View>
        </FadeSlideIn>

        <View style={[styles.privacyFooter, { borderColor: colors.border }]}>
          <ShieldCheck size={18} color={user ? colors.green : colors.brand} />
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
            <Pressable onPress={() => setIsProfileOpen(false)} hitSlop={8}>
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
            <Text style={[styles.saveBtnText, { color: isDark ? '#000' : '#fff' }]}>
              {t('common.save')}
            </Text>
          </Pressable>
        </View>
      </ResponsiveModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  desktopTopBar: {
    paddingHorizontal: 24,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  desktopPageTitle: { fontSize: 22, fontWeight: '700' },
  scrollContent: {
    paddingHorizontal: 18,
    paddingBottom: 100,
    maxWidth: 720,
    width: '100%',
    alignSelf: 'center',
  },
  headerTitle: { fontSize: 24, fontWeight: 'bold' },
  profileCard: {
    borderRadius: 16,
    borderWidth: 1,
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
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 8,
    marginLeft: 4,
  },
  sectionCard: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 15,
    paddingHorizontal: 16,
  },
  settingLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    flex: 1,
    marginRight: 12,
  },
  privacyFooter: {
    marginTop: 20,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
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
  sheetTitle: { fontSize: 20, fontWeight: 'bold' },
  inputLabel: { fontSize: 13, marginBottom: 6 },
  input: { fontSize: 17, paddingVertical: 10, borderBottomWidth: 1 },
  saveBtn: { marginTop: 28, padding: 16, borderRadius: 30, alignItems: 'center' },
  saveBtnText: { fontSize: 17, fontWeight: 'bold' },
});
