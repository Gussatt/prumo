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
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react-native';
import { useAppTheme } from '../../src/styles/theme';
import { useLanguage } from '../../src/context/LanguageContext';
import { useAuth } from '../../src/context/AuthContext';
import { showToast } from '../../src/components/ui/ToastHost';
import { getBalanceSemaphore } from '../../src/utils/balanceStatus';
import { interpolate } from '../../src/utils/interpolate';
import {
  AUTH_RATE_LIMIT_STORAGE_KEY,
  getSharedAuthRateLimiter,
  isValidRecoveryCode,
  normalizeRecoveryCode,
  validateEmail,
} from '../../src/utils/authValidation';

const SHOW_OAUTH = process.env.EXPO_PUBLIC_ENABLE_OAUTH === 'true';
const RESEND_COOLDOWN_SECONDS = 60;

type LoginMode = 'signin' | 'recovery';

export default function LoginScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ mode?: string; email?: string }>();
  const insets = useSafeAreaInsets();
  const { colors, isDark, colorScheme } = useAppTheme();
  const { t } = useLanguage();
  const {
    user,
    loading: authLoading,
    rememberMe,
    rememberedEmail,
    signInWithEmail,
    signInWithOAuth,
    sendPasswordReset,
    verifyRecoveryCode,
    resendConfirmationEmail,
    isConfigured,
  } = useAuth();

  const rateLimiter = useMemo(() => getSharedAuthRateLimiter(AUTH_RATE_LIMIT_STORAGE_KEY), []);
  const passwordInputRef = useRef<TextInput>(null);
  const codeInputRef = useRef<TextInput>(null);
  const submittingRef = useRef<boolean>(false);
  const emailTouchedRef = useRef<boolean>(typeof params.email === 'string' && params.email.length > 0);
  const rememberTouchedRef = useRef<boolean>(false);

  const [mode, setMode] = useState<LoginMode>(() =>
    params.mode === 'recovery' ? 'recovery' : 'signin'
  );
  const [email, setEmail] = useState(() =>
    typeof params.email === 'string' && params.email.length > 0
      ? params.email
      : rememberedEmail || ''
  );
  const [rememberMeChoice, setRememberMeChoice] = useState<boolean>(rememberMe);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoverySent, setRecoverySent] = useState(false);
  const [showCodeField, setShowCodeField] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [resendingConfirm, setResendingConfirm] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [lockoutSecs, setLockoutSecs] = useState<number>(() =>
    rateLimiter.getRemainingLockoutSeconds()
  );

  useEffect(() => {
    if (!rememberTouchedRef.current) {
      setRememberMeChoice(rememberMe);
    }
  }, [rememberMe]);

  useEffect(() => {
    if (!emailTouchedRef.current && rememberedEmail) {
      setEmail(rememberedEmail);
    }
  }, [rememberedEmail]);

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

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const timer = setInterval(() => {
      setResendCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendCooldown]);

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

  const switchMode = (nextMode: LoginMode) => {
    setErrorCode(null);
    setInfoMsg(null);
    setMode(nextMode);
  };

  const handleLogin = async () => {
    if (submittingRef.current || submitting) return;
    submittingRef.current = true;
    setErrorCode(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      await rateLimiter.hydrateFromAsyncStorage();
      const currentLockout = rateLimiter.getRemainingLockoutSeconds();
      if (currentLockout > 0) {
        setLockoutSecs(currentLockout);
        return;
      }
      const res = await signInWithEmail(email, password, { rememberMe: rememberMeChoice });
      const nextLockout = rateLimiter.getRemainingLockoutSeconds();
      setLockoutSecs(nextLockout);
      if (!res.ok) {
        if (!res.error?.startsWith('rate_limit:')) {
          setErrorCode(res.error ?? 'auth.generic_error');
        }
        return;
      }
      router.replace('/');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleResendConfirmation = async () => {
    if (resendingConfirm) return;
    setErrorCode(null);
    setInfoMsg(null);
    if (!validateEmail(email)) {
      setErrorCode('auth.invalid_email');
      return;
    }
    setResendingConfirm(true);
    const res = await resendConfirmationEmail(email);
    setResendingConfirm(false);
    if (!res.ok) {
      setErrorCode(res.error ?? 'auth.generic_error');
      return;
    }
    setInfoMsg(t('auth.confirmation_resent'));
    showToast({ message: t('auth.confirmation_resent') });
  };

  const handleSendRecovery = async () => {
    if (submitting || resendCooldown > 0) return;
    setErrorCode(null);
    setInfoMsg(null);
    if (!validateEmail(email)) {
      setErrorCode('auth.invalid_email');
      return;
    }
    setSubmitting(true);
    const res = await sendPasswordReset(email);
    setSubmitting(false);
    if (!res.ok) {
      setErrorCode(res.error ?? 'auth.generic_error');
      return;
    }
    setRecoverySent(true);
    setShowCodeField(true);
    setResendCooldown(RESEND_COOLDOWN_SECONDS);
    setInfoMsg(t('auth.recovery_sent_banner'));
    showToast({ message: t('auth.recovery_sent_banner') });
  };

  const handleVerifyCode = async () => {
    if (submitting) return;
    setErrorCode(null);
    setInfoMsg(null);
    if (!validateEmail(email)) {
      setErrorCode('auth.invalid_email');
      return;
    }
    if (!isValidRecoveryCode(recoveryCode)) {
      setErrorCode('auth.invalid_or_expired_code');
      return;
    }
    setSubmitting(true);
    const res = await verifyRecoveryCode(email, recoveryCode);
    setSubmitting(false);
    if (!res.ok) {
      setErrorCode(res.error ?? 'auth.generic_error');
      return;
    }
    setLockoutSecs(0);
    showToast({ message: t('auth.recovery_success_toast') });
    setMode('signin');
    setRecoveryCode('');
  };

  const handleOAuth = async (provider: 'google' | 'apple') => {
    setErrorCode(null);
    setInfoMsg(null);
    setSubmitting(true);
    const res = await signInWithOAuth(provider, { rememberMe: rememberMeChoice });
    setSubmitting(false);
    if (!res.ok) {
      setErrorCode(res.error ?? 'auth.generic_error');
    }
  };

  const errorSem = getBalanceSemaphore(-1000, isDark, colorScheme);
  const greenColor = isDark ? colors.greenDark : colors.green;
  const activeErrorMsg =
    mode === 'signin' && lockoutSecs > 0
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
          onPress={() => {
            if (mode === 'recovery') {
              switchMode('signin');
              return;
            }
            if (router.canGoBack()) {
              router.back();
            } else {
              router.replace('/menu');
            }
          }}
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
        {mode === 'signin' && (
          <View
            style={[styles.segmentTrack, { backgroundColor: colors.surface }]}
            accessibilityRole="tablist"
          >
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
                {t('auth.tab_signin')}
              </Text>
            </View>
            <Pressable
              onPress={() => router.replace('/auth/signup')}
              style={styles.segmentTab}
              accessibilityRole="tab"
              accessibilityState={{ selected: false }}
            >
              <Text
                style={[styles.segmentText, { color: colors.textSecondary, fontWeight: '600' }]}
                numberOfLines={1}
                maxFontSizeMultiplier={1.3}
              >
                {t('auth.tab_signup')}
              </Text>
            </Pressable>
          </View>
        )}

        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {mode === 'recovery' ? t('auth.recovery_title') : t('auth.login_title')}
        </Text>
        <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
          {mode === 'recovery' ? t('auth.recovery_subtitle') : t('auth.login_subtitle')}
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
            {errorCode === 'auth.email_not_confirmed' && (
              <Pressable
                onPress={handleResendConfirmation}
                disabled={resendingConfirm}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.inlineActionBtn,
                  { opacity: pressed || resendingConfirm ? 0.7 : 1 },
                ]}
              >
                <Text
                  style={[styles.inlineActionText, { color: errorSem.text }]}
                  maxFontSizeMultiplier={1.3}
                >
                  {resendingConfirm ? '...' : t('auth.resend_confirmation_cta')}
                </Text>
              </Pressable>
            )}
          </View>
        )}

        {infoMsg && (
          <View
            accessibilityLiveRegion="polite"
            style={[
              styles.infoBox,
              { backgroundColor: colors.surface, borderLeftColor: greenColor },
            ]}
          >
            <CheckCircle2 size={18} color={greenColor} style={{ marginTop: 1 }} />
            <Text style={[styles.infoText, { color: colors.textPrimary }]}>{infoMsg}</Text>
          </View>
        )}

        {user && !authLoading && mode === 'signin' && (
          <View
            style={[
              styles.activeSessionCard,
              { backgroundColor: colors.surface, borderColor: colors.border },
            ]}
          >
            <View style={styles.activeSessionLeft}>
              <CheckCircle2 size={18} color={greenColor} />
              <Text
                style={[styles.activeSessionText, { color: colors.textPrimary }]}
                numberOfLines={2}
                maxFontSizeMultiplier={1.3}
              >
                {interpolate(t('auth.already_signed_in'), { email: user.email ?? '' })}
              </Text>
            </View>
            <Pressable
              onPress={() => router.replace('/')}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.activeSessionBtn,
                { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
              ]}
            >
              <Text
                style={[styles.activeSessionBtnText, { color: colors.brandOn }]}
                maxFontSizeMultiplier={1.3}
              >
                {t('auth.continue_to_app')}
              </Text>
            </Pressable>
          </View>
        )}

        {mode === 'signin' ? (
          <>
            {(() => {
              const formFields = (
                <>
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
                        value={email}
                        onChangeText={(next) => {
                          emailTouchedRef.current = true;
                          setEmail(next);
                        }}
                        placeholder={t('auth.email_placeholder')}
                        placeholderTextColor={colors.textSecondary}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="username"
                        textContentType="username"
                        returnKeyType="next"
                        onSubmitEditing={() => passwordInputRef.current?.focus()}
                        style={[styles.input, { color: colors.textPrimary }]}
                      />
                    </View>
                  </View>

                  <View style={styles.fieldGroup}>
                    <View style={styles.labelRow}>
                      <Text
                        style={[styles.fieldLabel, { color: colors.textPrimary }]}
                        maxFontSizeMultiplier={1.3}
                      >
                        {t('auth.label_password')}
                      </Text>
                      <Pressable
                        onPress={() => switchMode('recovery')}
                        hitSlop={10}
                        accessibilityRole="button"
                        style={styles.forgotBtn}
                      >
                        <Text
                          style={[styles.forgotText, { color: colors.brandText }]}
                          maxFontSizeMultiplier={1.3}
                        >
                          {t('auth.forgot_password')}
                        </Text>
                      </Pressable>
                    </View>
                    <View
                      style={[
                        styles.inputGroup,
                        { borderColor: colors.border, backgroundColor: colors.surface },
                      ]}
                    >
                      <Lock size={18} color={colors.textSecondary} />
                      <TextInput
                        ref={passwordInputRef}
                        value={password}
                        onChangeText={setPassword}
                        placeholder={t('auth.password_placeholder')}
                        placeholderTextColor={colors.textSecondary}
                        secureTextEntry={!showPassword}
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="current-password"
                        textContentType="password"
                        returnKeyType="done"
                        onSubmitEditing={handleLogin}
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
                  </View>

                  <Pressable
                    onPress={() => {
                      rememberTouchedRef.current = true;
                      setRememberMeChoice((prev) => !prev);
                    }}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: rememberMeChoice }}
                    aria-checked={rememberMeChoice}
                    accessibilityLabel={`${t('auth.remember_me')}. ${
                      rememberMeChoice
                        ? t('auth.remember_me_hint_on')
                        : t('auth.remember_me_hint_off')
                    }`}
                    style={({ pressed }) => [
                      styles.rememberRow,
                      { opacity: pressed ? 0.72 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.checkboxBox,
                        {
                          backgroundColor: rememberMeChoice ? colors.brand : colors.surface,
                          borderColor: rememberMeChoice ? colors.brand : colors.textSecondary,
                        },
                      ]}
                    >
                      {rememberMeChoice ? (
                        <Check size={14} strokeWidth={3} color={colors.brandOn} />
                      ) : null}
                    </View>
                    <View style={styles.rememberCopy}>
                      <Text
                        style={[styles.rememberLabel, { color: colors.textPrimary }]}
                        maxFontSizeMultiplier={1.3}
                      >
                        {t('auth.remember_me')}
                      </Text>
                      <Text
                        style={[styles.rememberHint, { color: colors.textSecondary }]}
                        maxFontSizeMultiplier={1.3}
                      >
                        {rememberMeChoice
                          ? t('auth.remember_me_hint_on')
                          : t('auth.remember_me_hint_off')}
                      </Text>
                    </View>
                  </Pressable>

                  <Pressable
                    onPress={handleLogin}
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
                        {t('auth.login_cta')}
                      </Text>
                    )}
                  </Pressable>
                </>
              );

              if (Platform.OS === 'web') {
                return React.createElement(
                  'form',
                  {
                    onSubmit: (event: { preventDefault?: () => void }) => {
                      event?.preventDefault?.();
                      void handleLogin();
                    },
                    style: { display: 'flex', flexDirection: 'column', gap: 16 },
                  },
                  formFields,
                );
              }
              return <View style={styles.form}>{formFields}</View>;
            })()}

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

            <Pressable
              onPress={() => router.replace('/')}
              hitSlop={4}
              accessibilityRole="button"
              style={styles.offlineBtn}
            >
              <ShieldCheck size={16} color={greenColor} />
              <Text
                style={[styles.offlineText, { color: colors.textSecondary }]}
                maxFontSizeMultiplier={1.3}
              >
                {t('auth.continue_local')}
              </Text>
            </Pressable>
          </>
        ) : (
          <View style={styles.form}>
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
                  value={email}
                  onChangeText={setEmail}
                  placeholder={t('auth.email_placeholder')}
                  placeholderTextColor={colors.textSecondary}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="email"
                  textContentType="emailAddress"
                  returnKeyType={showCodeField ? 'next' : 'send'}
                  onSubmitEditing={() => {
                    if (showCodeField) {
                      codeInputRef.current?.focus();
                    } else {
                      void handleSendRecovery();
                    }
                  }}
                  style={[styles.input, { color: colors.textPrimary }]}
                />
              </View>
            </View>

            <Pressable
              onPress={handleSendRecovery}
              disabled={submitting || resendCooldown > 0}
              accessibilityRole="button"
              style={({ pressed }) => [
                showCodeField ? styles.secondaryBtn : styles.primaryBtn,
                showCodeField
                  ? { borderColor: colors.border, backgroundColor: colors.surface }
                  : { backgroundColor: colors.primary },
                { opacity: pressed || submitting || resendCooldown > 0 ? 0.72 : 1 },
              ]}
            >
              {submitting && !showCodeField ? (
                <ActivityIndicator color={colors.bg} />
              ) : (
                <Text
                  style={[
                    showCodeField ? styles.secondaryBtnText : styles.primaryBtnText,
                    { color: showCodeField ? colors.textPrimary : colors.bg },
                  ]}
                  maxFontSizeMultiplier={1.3}
                >
                  {resendCooldown > 0
                    ? interpolate(t('auth.recovery_resend_in'), { secs: String(resendCooldown) })
                    : recoverySent
                      ? t('auth.recovery_resend_cta')
                      : t('auth.recovery_send_cta')}
                </Text>
              )}
            </Pressable>

            {showCodeField ? (
              <View style={styles.codeSection}>
                <View style={styles.fieldGroup}>
                  <Text
                    style={[styles.fieldLabel, { color: colors.textPrimary }]}
                    maxFontSizeMultiplier={1.3}
                  >
                    {t('auth.label_recovery_code')}
                  </Text>
                  <View
                    style={[
                      styles.inputGroup,
                      { borderColor: colors.border, backgroundColor: colors.surface },
                    ]}
                  >
                    <KeyRound size={18} color={colors.textSecondary} />
                    <TextInput
                      ref={codeInputRef}
                      value={recoveryCode}
                      onChangeText={(txt) => setRecoveryCode(normalizeRecoveryCode(txt))}
                      placeholder={t('auth.recovery_code_placeholder')}
                      placeholderTextColor={colors.textSecondary}
                      keyboardType="number-pad"
                      autoComplete="one-time-code"
                      textContentType="oneTimeCode"
                      maxLength={8}
                      returnKeyType="done"
                      onSubmitEditing={handleVerifyCode}
                      style={[styles.input, styles.codeInput, { color: colors.textPrimary }]}
                    />
                  </View>
                  <Text style={[styles.hintText, { color: colors.textSecondary }]}>
                    {t('auth.recovery_code_hint')}
                  </Text>
                </View>

                <Pressable
                  onPress={handleVerifyCode}
                  disabled={submitting || !isValidRecoveryCode(recoveryCode)}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    {
                      backgroundColor: colors.primary,
                      opacity:
                        pressed || submitting || !isValidRecoveryCode(recoveryCode) ? 0.65 : 1,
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
                      {t('auth.recovery_verify_cta')}
                    </Text>
                  )}
                </Pressable>
              </View>
            ) : (
              <Pressable
                onPress={() => {
                  setShowCodeField(true);
                  setErrorCode(null);
                }}
                accessibilityRole="button"
                style={styles.textLinkBtn}
              >
                <Text
                  style={[styles.textLinkLabel, { color: colors.brandText }]}
                  maxFontSizeMultiplier={1.3}
                >
                  {t('auth.recovery_have_code')}
                </Text>
              </Pressable>
            )}

            <Pressable
              onPress={() => switchMode('signin')}
              accessibilityRole="button"
              style={styles.textLinkBtn}
            >
              <Text
                style={[styles.textLinkLabel, { color: colors.textSecondary }]}
                maxFontSizeMultiplier={1.3}
              >
                {t('auth.recovery_back_to_login')}
              </Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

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
  segmentText: {
    fontSize: 14,
  },
  title: { fontSize: 28, fontWeight: '700', letterSpacing: -0.4 },
  subtitle: { fontSize: 15, marginTop: 6, marginBottom: 22, lineHeight: 21 },
  banner: { padding: 12, borderRadius: 12, marginBottom: 16 },
  bannerText: { fontSize: 13, lineHeight: 18 },
  errorBox: { padding: 12, borderRadius: 10, borderLeftWidth: 3, marginBottom: 16, gap: 8 },
  errorText: { fontSize: 14, fontWeight: '500', lineHeight: 20, fontVariant: ['tabular-nums'] },
  inlineActionBtn: { alignSelf: 'flex-start', minHeight: 36, justifyContent: 'center' },
  inlineActionText: { fontSize: 13, fontWeight: '700', textDecorationLine: 'underline' },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 12,
    borderRadius: 10,
    borderLeftWidth: 3,
    marginBottom: 16,
  },
  infoText: { flex: 1, fontSize: 13.5, lineHeight: 19, fontWeight: '500' },
  form: { gap: 16 },
  fieldGroup: { gap: 6 },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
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
  codeInput: {
    fontVariant: ['tabular-nums'],
    letterSpacing: 6,
    fontWeight: '700',
    fontSize: 20,
  },
  hintText: { fontSize: 12.5, lineHeight: 17, marginTop: 2 },
  forgotBtn: { minHeight: 28, justifyContent: 'center' },
  forgotText: { fontSize: 13, fontWeight: '600' },
  codeSection: { gap: 14, marginTop: 6 },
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
  textLinkBtn: {
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textLinkLabel: { fontSize: 14, fontWeight: '600' },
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
  offlineBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 20,
    minHeight: 44,
    paddingVertical: 10,
  },
  offlineText: { fontSize: 13, fontWeight: '500', flexShrink: 1, textAlign: 'center' },
  activeSessionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 16,
  },
  activeSessionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 180,
  },
  activeSessionText: {
    fontSize: 13.5,
    fontWeight: '600',
    flex: 1,
    lineHeight: 18,
  },
  activeSessionBtn: {
    minHeight: 44,
    borderRadius: 10,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  activeSessionBtnText: {
    fontSize: 13.5,
    fontWeight: '700',
  },
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    minHeight: 44,
    paddingVertical: 6,
    paddingHorizontal: 2,
  },
  checkboxBox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  rememberCopy: {
    flex: 1,
    gap: 2,
  },
  rememberLabel: {
    fontSize: 14.5,
    fontWeight: '600',
    lineHeight: 20,
  },
  rememberHint: {
    fontSize: 12.5,
    lineHeight: 17,
  },
});
