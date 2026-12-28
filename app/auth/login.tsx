import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  ActivityIndicator,
} from 'react-native';
import { appAlert } from '../../src/components/ui/AppAlertHost';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Eye, EyeOff, Lock, Mail, ShieldCheck } from 'lucide-react-native';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { useAuth } from '../../src/context/AuthContext';
import { getBalanceSemaphore } from '../../src/utils/balanceStatus';
import {
  AUTH_RATE_LIMIT_STORAGE_KEY,
  getSharedAuthRateLimiter,
} from '../../src/utils/authValidation';

const SHOW_OAUTH = process.env.EXPO_PUBLIC_ENABLE_OAUTH === 'true';

export default function LoginScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark, colorScheme } = useAppTheme();
  const { t } = useLanguage();
  const { signInWithEmail, signInWithOAuth, sendPasswordReset, isConfigured } = useAuth();

  const rateLimiter = useMemo(() => getSharedAuthRateLimiter(AUTH_RATE_LIMIT_STORAGE_KEY), []);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lockoutSecs, setLockoutSecs] = useState<number>(() =>
    rateLimiter.getRemainingLockoutSeconds()
  );

  useEffect(() => {
    let active = true;
    void rateLimiter.hydrateFromAsyncStorage().then(() => {
      if (!active) return;
      setLockoutSecs(rateLimiter.getRemainingLockoutSeconds());
    });
    return () => {
      active = false;
    };
  }, [rateLimiter]);

  useEffect(() => {
    if (lockoutSecs <= 0) return;
    const timer = setInterval(() => {
      setLockoutSecs(rateLimiter.getRemainingLockoutSeconds());
    }, 1000);
    return () => clearInterval(timer);
  }, [lockoutSecs, rateLimiter]);

  const resolveError = (code?: string) => {
    if (!code) return t('auth.generic_error');
    if (code.startsWith('rate_limit:')) {
      const secs = code.split(':')[1];
      return `${t('auth.rate_limited')} (${secs}s)`;
    }
    if (code.startsWith('auth.')) {
      return t(code);
    }
    return t('auth.generic_error');
  };

  const handleLogin = async () => {
    if (submitting) return;
    setErrorMsg(null);
    setSubmitting(true);
    await rateLimiter.hydrateFromAsyncStorage();
    const currentLockout = rateLimiter.getRemainingLockoutSeconds();
    if (currentLockout > 0) {
      setSubmitting(false);
      setLockoutSecs(currentLockout);
      return;
    }
    const res = await signInWithEmail(email, password);
    setSubmitting(false);
    const nextLockout = rateLimiter.getRemainingLockoutSeconds();
    setLockoutSecs(nextLockout);
    if (!res.ok) {
      if (!res.error?.startsWith('rate_limit:')) {
        setErrorMsg(resolveError(res.error));
      }
      return;
    }
    router.replace('/');
  };

  const handleOAuth = async (provider: 'google' | 'apple') => {
    setErrorMsg(null);
    setSubmitting(true);
    const res = await signInWithOAuth(provider);
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(resolveError(res.error));
    }
  };

  const handleForgotPassword = async () => {
    setErrorMsg(null);
    const res = await sendPasswordReset(email);
    if (!res.ok) {
      setErrorMsg(resolveError(res.error));
      return;
    }
    appAlert(t('common.success'), t('auth.reset_sent'));
  };

  const errorSem = getBalanceSemaphore(-1000, isDark, colorScheme);
  const greenColor = isDark ? colors.greenDark : colors.green;

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <View style={styles.topBar}>
        <Pressable
          onPress={() => (router.canGoBack() ? router.back() : router.replace('/menu'))}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('onboarding.back')}
          style={styles.backBtn}
        >
          <ArrowLeft size={24} color={colors.textPrimary} />
        </Pressable>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={[styles.title, { color: colors.textPrimary }]}>{t('auth.login_title')}</Text>
        <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
          {t('auth.login_subtitle')}
        </Text>

        {!isConfigured && (
          <View style={[styles.banner, { backgroundColor: colors.surface }]}>
            <Text style={[styles.bannerText, { color: colors.textSecondary }]}>
              {t('auth.not_configured')}
            </Text>
          </View>
        )}

        {(lockoutSecs > 0 || errorMsg) && (
          <View
            style={[
              styles.errorBox,
              { backgroundColor: errorSem.bg, borderLeftColor: errorSem.accent },
            ]}
          >
            <Text style={[styles.errorText, { color: errorSem.text }]}>
              {lockoutSecs > 0 ? resolveError(`rate_limit:${lockoutSecs}`) : errorMsg}
            </Text>
          </View>
        )}

        <View style={styles.form}>
          <View style={[styles.inputGroup, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <Mail size={18} color={colors.textSecondary} />
            <TextInput
              value={email}
              onChangeText={setEmail}
              placeholder={t('auth.email_placeholder')}
              placeholderTextColor={colors.textSecondary}
              keyboardType="email-address"
              autoCapitalize="none"
              autoComplete="email"
              textContentType="emailAddress"
              style={[styles.input, { color: colors.textPrimary }]}
            />
          </View>

          <View style={[styles.inputGroup, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <Lock size={18} color={colors.textSecondary} />
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder={t('auth.password_placeholder')}
              placeholderTextColor={colors.textSecondary}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoComplete="password"
              textContentType="password"
              style={[styles.input, { color: colors.textPrimary }]}
            />
            <Pressable
              onPress={() => setShowPassword((prev) => !prev)}
              hitSlop={13}
              accessibilityRole="button"
              accessibilityLabel={t('auth.a11y_toggle_password')}
            >
              {showPassword ? (
                <EyeOff size={18} color={colors.textSecondary} />
              ) : (
                <Eye size={18} color={colors.textSecondary} />
              )}
            </Pressable>
          </View>

          <Pressable
            onPress={handleForgotPassword}
            hitSlop={10}
            accessibilityRole="button"
            style={styles.forgotBtn}
          >
            <Text style={[styles.forgotText, { color: colors.textSecondary }]}>
              {t('auth.forgot_password')}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleLogin}
            disabled={submitting || lockoutSecs > 0}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.primaryBtn,
              {
                backgroundColor: colors.primary,
                opacity: pressed || submitting || lockoutSecs > 0 ? 0.8 : 1,
              },
            ]}
          >
            {submitting ? (
              <ActivityIndicator color={colors.bg} />
            ) : (
              <Text style={[styles.primaryBtnText, { color: colors.bg }]}>
                {t('auth.login_cta')}
              </Text>
            )}
          </Pressable>
        </View>

        {SHOW_OAUTH && (
          <>
            <View style={styles.dividerRow}>
              <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
              <Text style={[styles.dividerText, { color: colors.textSecondary }]}>{t('auth.or')}</Text>
              <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
            </View>

            {/* App Store Rule: Sign in with Apple alongside Google Sign-In */}
            <View style={styles.oauthGroup}>
              <Pressable
                onPress={() => handleOAuth('apple')}
                disabled={submitting}
                style={[styles.oauthBtn, { borderColor: colors.border, backgroundColor: colors.surface }]}
              >
                <Text style={[styles.oauthText, { color: colors.textPrimary }]}>
                  {t('auth.continue_apple')}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => handleOAuth('google')}
                disabled={submitting}
                style={[styles.oauthBtn, { borderColor: colors.border, backgroundColor: colors.surface }]}
              >
                <Text style={[styles.oauthText, { color: colors.textPrimary }]}>
                  {t('auth.continue_google')}
                </Text>
              </Pressable>
            </View>
          </>
        )}

        <View style={styles.footerLink}>
          <Text style={{ color: colors.textSecondary }}>{t('auth.no_account')} </Text>
          <Pressable
            onPress={() => router.replace('/auth/signup')}
            hitSlop={{ top: 12, bottom: 12, left: 8, right: 8 }}
            accessibilityRole="button"
          >
            <Text style={{ color: colors.textPrimary, fontWeight: '700' }}>
              {t('auth.signup_cta')}
            </Text>
          </Pressable>
        </View>

        <Pressable
          onPress={() => router.replace('/')}
          hitSlop={4}
          accessibilityRole="button"
          style={styles.offlineBtn}
        >
          <ShieldCheck size={16} color={greenColor} />
          <Text style={[styles.offlineText, { color: colors.textSecondary }]}>
            {t('auth.continue_local')}
          </Text>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: { paddingHorizontal: 16, paddingVertical: 12 },
  backBtn: { padding: 4, alignSelf: 'flex-start' },
  scrollContent: { paddingHorizontal: 24, paddingBottom: 48, maxWidth: 460, width: '100%', alignSelf: 'center' },
  title: { fontSize: 30, fontWeight: '700', marginTop: 8 },
  subtitle: { fontSize: 15, marginTop: 8, marginBottom: 24, lineHeight: 22 },
  banner: { padding: 12, borderRadius: 12, marginBottom: 16 },
  bannerText: { fontSize: 13, lineHeight: 18 },
  errorBox: { padding: 12, borderRadius: 10, borderLeftWidth: 3, marginBottom: 16 },
  errorText: { fontSize: 14, fontWeight: '500', fontVariant: ['tabular-nums'] },
  form: { gap: 14 },
  inputGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 54,
  },
  input: { flex: 1, fontSize: 16 },
  forgotBtn: { alignSelf: 'flex-end', paddingVertical: 4 },
  forgotText: { fontSize: 13, fontWeight: '600' },
  primaryBtn: {
    height: 54,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 8,
  },
  primaryBtnText: { fontSize: 17, fontWeight: '600' },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 24 },
  dividerLine: { flex: 1, height: StyleSheet.hairlineWidth },
  dividerText: { fontSize: 13, fontWeight: '600' },
  oauthGroup: { gap: 12 },
  oauthBtn: {
    height: 50,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  oauthText: { fontSize: 15, fontWeight: '600' },
  footerLink: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 28,
  },
  offlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 20,
    paddingVertical: 10,
  },
  offlineText: { fontSize: 13, fontWeight: '500', flexShrink: 1, textAlign: 'center' },
});
