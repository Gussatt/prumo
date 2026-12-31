import React, { useState, useEffect, useMemo, useRef } from 'react';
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
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  Mail,
  User,
} from 'lucide-react-native';
import { useAppTheme, type AppColors } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { useAuth } from '../../src/context/AuthContext';
import { showToast } from '../../src/components/ui/ToastHost';
import { getBalanceSemaphore } from '../../src/utils/balanceStatus';
import {
  SIGNUP_RATE_LIMIT_STORAGE_KEY,
  getSharedAuthRateLimiter,
  validatePassword,
} from '../../src/utils/authValidation';

const SHOW_OAUTH = process.env.EXPO_PUBLIC_ENABLE_OAUTH === 'true';

export default function SignUpScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark, colorScheme } = useAppTheme();
  const { t } = useLanguage();
  const { signUpWithEmail, signInWithOAuth, resendConfirmationEmail, isConfigured } = useAuth();

  const rateLimiter = useMemo(() => getSharedAuthRateLimiter(SIGNUP_RATE_LIMIT_STORAGE_KEY), []);
  const emailRef = useRef<TextInput>(null);
  const passwordRef = useRef<TextInput>(null);
  const confirmRef = useRef<TextInput>(null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [pendingVerification, setPendingVerification] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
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

  const errorColor = isDark ? colors.redDark : colors.red;
  const greenColor = isDark ? colors.greenDark : colors.green;
  const errorSem = getBalanceSemaphore(-1000, isDark, colorScheme);
  const warningSem = getBalanceSemaphore(500, isDark, colorScheme);
  const warningColor = isDark ? warningSem.accent : warningSem.text;

  const pwCheck = useMemo(() => validatePassword(password), [password]);
  const strengthColor =
    pwCheck.score <= 1 ? errorColor : pwCheck.score <= 2 ? warningColor : greenColor;
  const confirmMatches = confirmPassword.length > 0 && confirmPassword === password;
  const confirmMismatch = confirmPassword.length > 0 && confirmPassword !== password;

  const resolveError = (code?: string | null) => {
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

  const handleSignUp = async () => {
    if (submitting) return;
    setErrorCode(null);
    setSubmitting(true);
    await rateLimiter.hydrateFromAsyncStorage();
    const currentLockout = rateLimiter.getRemainingLockoutSeconds();
    if (currentLockout > 0) {
      setSubmitting(false);
      setLockoutSecs(currentLockout);
      return;
    }
    if (password !== confirmPassword) {
      setSubmitting(false);
      setErrorCode('auth.password_mismatch');
      return;
    }

    const res = await signUpWithEmail(email, password, fullName);
    setSubmitting(false);
    const nextLockout = rateLimiter.getRemainingLockoutSeconds();
    setLockoutSecs(nextLockout);

    if (!res.ok) {
      if (!res.error?.startsWith('rate_limit:')) {
        setErrorCode(res.error ?? 'auth.generic_error');
      }
      return;
    }

    if (res.needsEmailVerification) {
      setPendingVerification(true);
      return;
    }

    showToast({ message: t('auth.signup_ready_instant') });
    router.replace('/');
  };

  const handleResend = async () => {
    if (resending) return;
    setResending(true);
    setErrorCode(null);
    const res = await resendConfirmationEmail(email);
    setResending(false);
    if (!res.ok) {
      setErrorCode(res.error ?? 'auth.generic_error');
      return;
    }
    showToast({ message: t('auth.confirmation_resent') });
  };

  const handleOAuth = async (provider: 'google' | 'apple') => {
    setErrorCode(null);
    setSubmitting(true);
    const res = await signInWithOAuth(provider);
    setSubmitting(false);
    if (!res.ok) {
      setErrorCode(res.error ?? 'auth.generic_error');
    }
  };

  const activeErrorMsg =
    lockoutSecs > 0
      ? resolveError(`rate_limit:${lockoutSecs}`)
      : errorCode
        ? resolveError(errorCode)
        : null;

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
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 40 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View
          style={[styles.segmentTrack, { backgroundColor: colors.surface }]}
          accessibilityRole="tablist"
        >
          <Pressable
            onPress={() => router.replace('/auth/login')}
            style={styles.segmentTab}
            accessibilityRole="tab"
            accessibilityState={{ selected: false }}
          >
            <Text
              style={[styles.segmentText, { color: colors.textSecondary, fontWeight: '600' }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
            >
              {t('auth.tab_signin')}
            </Text>
          </Pressable>
          <View
            style={[
              styles.segmentTab,
              styles.segmentActive,
              { backgroundColor: colors.cardBg, borderColor: colors.border },
            ]}
            accessibilityRole="tab"
            accessibilityState={{ selected: true }}
          >
            <Text
              style={[styles.segmentText, { color: colors.textPrimary, fontWeight: '700' }]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
            >
              {t('auth.tab_signup')}
            </Text>
          </View>
        </View>

        {pendingVerification ? (
          <View style={[styles.pendingCard, { backgroundColor: colors.surface, borderColor: colors.border }]}>
            <CheckCircle2 size={32} color={greenColor} />
            <Text style={[styles.pendingTitle, { color: colors.textPrimary }]}>
              {t('auth.verify_pending_title')}
            </Text>
            <Text style={[styles.pendingBody, { color: colors.textSecondary }]}>
              {t('auth.verify_email_sent')}
            </Text>
            {activeErrorMsg && (
              <View
                accessibilityLiveRegion="polite"
                style={[
                  styles.errorBox,
                  { backgroundColor: errorSem.bg, borderLeftColor: errorSem.accent, width: '100%' },
                ]}
              >
                <Text style={[styles.errorText, { color: errorSem.text }]}>{activeErrorMsg}</Text>
              </View>
            )}
            <Pressable
              onPress={() => router.replace({ pathname: '/auth/login', params: { email } })}
              accessibilityRole="button"
              style={[styles.primaryBtn, { backgroundColor: colors.primary, width: '100%' }]}
            >
              <Text
                style={[styles.primaryBtnText, { color: colors.bg }]}
                maxFontSizeMultiplier={1.3}
              >
                {t('auth.sign_in_instead')}
              </Text>
            </Pressable>
            <Pressable
              onPress={handleResend}
              disabled={resending}
              accessibilityRole="button"
              style={[styles.secondaryBtn, { borderColor: colors.border, width: '100%' }]}
            >
              <Text
                style={[styles.secondaryBtnText, { color: colors.textPrimary }]}
                maxFontSizeMultiplier={1.3}
              >
                {resending ? '...' : t('auth.resend_confirmation_cta')}
              </Text>
            </Pressable>
          </View>
        ) : (
          <>
            <Text style={[styles.title, { color: colors.textPrimary }]}>
              {t('auth.signup_title')}
            </Text>
            <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
              {t('auth.signup_subtitle')}
            </Text>

            {!isConfigured && (
              <View style={[styles.banner, { backgroundColor: colors.surface }]}>
                <Text style={[styles.bannerText, { color: colors.textSecondary }]}>
                  {t('auth.not_configured')}
                </Text>
              </View>
            )}

            {activeErrorMsg && (
              <View
                accessibilityLiveRegion="polite"
                style={[
                  styles.errorBox,
                  { backgroundColor: errorSem.bg, borderLeftColor: errorSem.accent },
                ]}
              >
                <Text style={[styles.errorText, { color: errorSem.text }]}>{activeErrorMsg}</Text>
                {errorCode === 'auth.email_already_registered' && (
                  <View style={styles.inlineLinksRow}>
                    <Pressable
                      onPress={() => router.replace({ pathname: '/auth/login', params: { email } })}
                      accessibilityRole="button"
                      style={styles.inlineActionBtn}
                    >
                      <Text
                        style={[styles.inlineActionText, { color: errorSem.text }]}
                        maxFontSizeMultiplier={1.3}
                      >
                        {t('auth.sign_in_instead')}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() =>
                        router.replace({
                          pathname: '/auth/login',
                          params: { mode: 'recovery', email },
                        })
                      }
                      accessibilityRole="button"
                      style={styles.inlineActionBtn}
                    >
                      <Text
                        style={[styles.inlineActionText, { color: errorSem.text }]}
                        maxFontSizeMultiplier={1.3}
                      >
                        {t('auth.reset_password_link')}
                      </Text>
                    </Pressable>
                  </View>
                )}
              </View>
            )}

            <View style={styles.form}>
              <View style={styles.fieldGroup}>
                <Text
                  style={[styles.fieldLabel, { color: colors.textPrimary }]}
                  maxFontSizeMultiplier={1.3}
                >
                  {t('auth.label_name')}
                </Text>
                <View
                  style={[
                    styles.inputGroup,
                    { borderColor: colors.border, backgroundColor: colors.surface },
                  ]}
                >
                  <User size={18} color={colors.textSecondary} />
                  <TextInput
                    value={fullName}
                    onChangeText={setFullName}
                    placeholder={t('menu.profile_name')}
                    placeholderTextColor={colors.textSecondary}
                    autoComplete="name"
                    textContentType="name"
                    returnKeyType="next"
                    onSubmitEditing={() => emailRef.current?.focus()}
                    style={[styles.input, { color: colors.textPrimary }]}
                  />
                </View>
              </View>

              <View style={styles.fieldGroup}>
                <Text
                  style={[styles.fieldLabel, { color: colors.textPrimary }]}
                  maxFontSizeMultiplier={1.3}
                >
                  {t('auth.label_email')}
                </Text>
                <View
                  style={[
                    styles.inputGroup,
                    { borderColor: colors.border, backgroundColor: colors.surface },
                  ]}
                >
                  <Mail size={18} color={colors.textSecondary} />
                  <TextInput
                    ref={emailRef}
                    value={email}
                    onChangeText={setEmail}
                    placeholder={t('auth.email_placeholder')}
                    placeholderTextColor={colors.textSecondary}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="email"
                    textContentType="emailAddress"
                    returnKeyType="next"
                    onSubmitEditing={() => passwordRef.current?.focus()}
                    style={[styles.input, { color: colors.textPrimary }]}
                  />
                </View>
              </View>

              <View style={styles.fieldGroup}>
                <Text
                  style={[styles.fieldLabel, { color: colors.textPrimary }]}
                  maxFontSizeMultiplier={1.3}
                >
                  {t('auth.label_password')}
                </Text>
                <View
                  style={[
                    styles.inputGroup,
                    { borderColor: colors.border, backgroundColor: colors.surface },
                  ]}
                >
                  <Lock size={18} color={colors.textSecondary} />
                  <TextInput
                    ref={passwordRef}
                    value={password}
                    onChangeText={setPassword}
                    placeholder={t('auth.password_placeholder')}
                    placeholderTextColor={colors.textSecondary}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="new-password"
                    textContentType="newPassword"
                    returnKeyType="next"
                    onSubmitEditing={() => confirmRef.current?.focus()}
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

                <View style={styles.strengthBox}>
                  {password.length > 0 && (
                    <View style={styles.strengthBars}>
                      {[1, 2, 3, 4].map((level) => (
                        <View
                          key={level}
                          style={[
                            styles.strengthBar,
                            {
                              backgroundColor:
                                pwCheck.score >= level ? strengthColor : colors.border,
                            },
                          ]}
                        />
                      ))}
                    </View>
                  )}
                  <View style={styles.rulesRow}>
                    <RulePill ok={pwCheck.hasMinLength} label="8+" colors={colors} isDark={isDark} />
                    <RulePill ok={pwCheck.hasUpper} label="A-Z" colors={colors} isDark={isDark} />
                    <RulePill ok={pwCheck.hasLower} label="a-z" colors={colors} isDark={isDark} />
                    <RulePill ok={pwCheck.hasNumber} label="0-9" colors={colors} isDark={isDark} />
                  </View>
                </View>
              </View>

              <View style={styles.fieldGroup}>
                <Text
                  style={[styles.fieldLabel, { color: colors.textPrimary }]}
                  maxFontSizeMultiplier={1.3}
                >
                  {t('auth.label_confirm_password')}
                </Text>
                <View
                  style={[
                    styles.inputGroup,
                    {
                      borderColor: confirmMismatch
                        ? errorColor
                        : confirmMatches
                          ? greenColor
                          : colors.border,
                      backgroundColor: colors.surface,
                    },
                  ]}
                >
                  <Lock size={18} color={colors.textSecondary} />
                  <TextInput
                    ref={confirmRef}
                    value={confirmPassword}
                    onChangeText={setConfirmPassword}
                    placeholder={t('auth.confirm_password_placeholder')}
                    placeholderTextColor={colors.textSecondary}
                    secureTextEntry={!showPassword}
                    autoCapitalize="none"
                    autoCorrect={false}
                    textContentType="newPassword"
                    returnKeyType="done"
                    onSubmitEditing={handleSignUp}
                    style={[styles.input, { color: colors.textPrimary }]}
                  />
                </View>
                {confirmMatches && (
                  <Text style={[styles.matchHint, { color: greenColor }]}>
                    {t('auth.passwords_match')}
                  </Text>
                )}
                {confirmMismatch && (
                  <Text style={[styles.matchHint, { color: errorColor }]}>
                    {t('auth.password_mismatch')}
                  </Text>
                )}
              </View>

              <Pressable
                onPress={handleSignUp}
                disabled={submitting || lockoutSecs > 0}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: colors.primary,
                    opacity: pressed || submitting || lockoutSecs > 0 ? 0.78 : 1,
                  },
                ]}
              >
                {submitting ? (
                  <ActivityIndicator color={colors.bg} />
                ) : (
                  <Text
                    style={[styles.primaryBtnText, { color: colors.bg }]}
                    maxFontSizeMultiplier={1.3}
                  >
                    {t('auth.signup_cta')}
                  </Text>
                )}
              </Pressable>
            </View>

            {SHOW_OAUTH && (
              <>
                <View style={styles.dividerRow}>
                  <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
                  <Text style={[styles.dividerText, { color: colors.textSecondary }]}>
                    {t('auth.or')}
                  </Text>
                  <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
                </View>

                <View style={styles.oauthGroup}>
                  <Pressable
                    onPress={() => handleOAuth('apple')}
                    disabled={submitting}
                    accessibilityRole="button"
                    style={[
                      styles.oauthBtn,
                      { borderColor: colors.border, backgroundColor: colors.surface },
                    ]}
                  >
                    <Text
                      style={[styles.oauthText, { color: colors.textPrimary }]}
                      maxFontSizeMultiplier={1.3}
                    >
                      {t('auth.continue_apple')}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => handleOAuth('google')}
                    disabled={submitting}
                    accessibilityRole="button"
                    style={[
                      styles.oauthBtn,
                      { borderColor: colors.border, backgroundColor: colors.surface },
                    ]}
                  >
                    <Text
                      style={[styles.oauthText, { color: colors.textPrimary }]}
                      maxFontSizeMultiplier={1.3}
                    >
                      {t('auth.continue_google')}
                    </Text>
                  </Pressable>
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const RulePill = ({
  ok,
  label,
  colors,
  isDark,
}: {
  ok: boolean;
  label: string;
  colors: AppColors;
  isDark: boolean;
}) => {
  const greenColor = isDark ? colors.greenDark : colors.green;
  return (
    <View
      style={[
        styles.rulePill,
        { borderColor: ok ? greenColor : colors.border },
      ]}
    >
      {ok && <Check size={11} color={greenColor} />}
      <Text
        style={{
          fontSize: 11,
          fontWeight: '600',
          color: ok ? greenColor : colors.textSecondary,
        }}
        maxFontSizeMultiplier={1.3}
      >
        {label}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: { paddingHorizontal: 16, paddingVertical: 10 },
  backBtn: { minWidth: 44, minHeight: 44, justifyContent: 'center', alignItems: 'flex-start' },
  scrollContent: {
    paddingHorizontal: 20,
    maxWidth: 460,
    width: '100%',
    alignSelf: 'center',
  },
  segmentTrack: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 12,
    marginBottom: 20,
    gap: 4,
  },
  segmentTab: {
    flex: 1,
    minHeight: 44,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
  },
  segmentActive: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  segmentText: { fontSize: 14 },
  title: { fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
  subtitle: { fontSize: 15, marginTop: 6, marginBottom: 22, lineHeight: 21 },
  banner: { padding: 12, borderRadius: 12, marginBottom: 16 },
  bannerText: { fontSize: 13, lineHeight: 18 },
  errorBox: { padding: 12, borderRadius: 10, borderLeftWidth: 3, marginBottom: 16, gap: 8 },
  errorText: { fontSize: 14, fontWeight: '500', lineHeight: 20, fontVariant: ['tabular-nums'] },
  inlineLinksRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  inlineActionBtn: { minHeight: 36, justifyContent: 'center' },
  inlineActionText: { fontSize: 13, fontWeight: '700', textDecorationLine: 'underline' },
  pendingCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 22,
    alignItems: 'center',
    gap: 12,
    marginTop: 12,
  },
  pendingTitle: { fontSize: 20, fontWeight: '700', textAlign: 'center' },
  pendingBody: { fontSize: 14, lineHeight: 20, textAlign: 'center' },
  form: { gap: 16 },
  fieldGroup: { gap: 6 },
  fieldLabel: { fontSize: 13, fontWeight: '600' },
  inputGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    minHeight: 52,
  },
  input: { flex: 1, fontSize: 16, paddingVertical: 12 },
  strengthBox: { gap: 8, marginTop: 2 },
  strengthBars: { flexDirection: 'row', gap: 6 },
  strengthBar: { flex: 1, height: 4, borderRadius: 2 },
  rulesRow: { flexDirection: 'row', gap: 6, flexWrap: 'wrap' },
  rulePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  matchHint: { fontSize: 12.5, fontWeight: '600', marginTop: 2 },
  primaryBtn: {
    minHeight: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    paddingHorizontal: 16,
  },
  primaryBtnText: { fontSize: 16, fontWeight: '700' },
  secondaryBtn: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  secondaryBtnText: { fontSize: 15, fontWeight: '600' },
  dividerRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 22 },
  dividerLine: { flex: 1, height: StyleSheet.hairlineWidth },
  dividerText: { fontSize: 13, fontWeight: '600' },
  oauthGroup: { gap: 12 },
  oauthBtn: {
    minHeight: 50,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  oauthText: { fontSize: 15, fontWeight: '600' },
});
