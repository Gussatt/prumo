import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Check, Eye, EyeOff, Lock, X } from 'lucide-react-native';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { appAlert } from '../ui/AppAlertHost';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useAppTheme, type AppColors } from '../../styles/theme';
import { getBalanceSemaphore } from '../../utils/balanceStatus';
import { validatePassword } from '../../utils/authValidation';
import { MOTION } from '../../utils/motionConfig';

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
      <Text style={{ fontSize: 11, fontWeight: '600', color: ok ? greenColor : colors.textSecondary }}>
        {label}
      </Text>
    </View>
  );
};

export const ResetPasswordModal: React.FC = () => {
  const { isPasswordRecovery, updatePassword, dismissPasswordRecovery } = useAuth();
  const { t } = useLanguage();
  const { colors, isDark, colorScheme } = useAppTheme();

  const [prevVisible, setPrevVisible] = useState(isPasswordRecovery);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const alertHandoffTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  if (isPasswordRecovery !== prevVisible) {
    setPrevVisible(isPasswordRecovery);
    if (isPasswordRecovery) {
      setNewPassword('');
      setConfirmPassword('');
      setShowPassword(false);
      setSubmitting(false);
      setErrorMsg(null);
    }
  }

  useEffect(() => {
    if (isPasswordRecovery && alertHandoffTimerRef.current) {
      clearTimeout(alertHandoffTimerRef.current);
      alertHandoffTimerRef.current = null;
    }
  }, [isPasswordRecovery]);

  useEffect(() => {
    return () => {
      if (alertHandoffTimerRef.current) {
        clearTimeout(alertHandoffTimerRef.current);
      }
    };
  }, []);

  const errorColor = isDark ? colors.redDark : colors.red;
  const greenColor = isDark ? colors.greenDark : colors.green;
  const errorSem = getBalanceSemaphore(-1000, isDark, colorScheme);
  const warningSem = getBalanceSemaphore(500, isDark, colorScheme);
  const warningColor = isDark ? warningSem.accent : warningSem.text;

  const pwCheck = useMemo(() => validatePassword(newPassword), [newPassword]);
  const strengthColor =
    pwCheck.score <= 1 ? errorColor : pwCheck.score <= 2 ? warningColor : greenColor;

  const resolveError = (code?: string): string => {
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

  const handleClose = () => {
    if (submitting) return;
    dismissPasswordRecovery();
  };

  const handleSave = async () => {
    if (submitting) return;
    setErrorMsg(null);

    if (!pwCheck.valid) {
      setErrorMsg(t('auth.weak_password'));
      return;
    }

    if (newPassword !== confirmPassword) {
      setErrorMsg(t('auth.password_mismatch'));
      return;
    }

    setSubmitting(true);
    const res = await updatePassword(newPassword);
    setSubmitting(false);

    if (!res.ok) {
      setErrorMsg(resolveError(res.error));
      return;
    }

    const showSuccessAlert = () => {
      appAlert(t('common.success'), t('auth.password_updated'));
    };

    if (Platform.OS === 'ios') {
      if (alertHandoffTimerRef.current) {
        clearTimeout(alertHandoffTimerRef.current);
      }
      alertHandoffTimerRef.current = setTimeout(showSuccessAlert, MOTION.modalExit + 80);
    } else {
      showSuccessAlert();
    }
  };

  return (
    <ResponsiveModal visible={isPasswordRecovery} onClose={handleClose} maxWidth={440}>
      <View style={styles.body}>
        <View style={styles.headerRow}>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {t('auth.reset_password_title')}
          </Text>
          <Pressable
            onPress={handleClose}
            disabled={submitting}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            style={({ pressed }) => [styles.closeBtn, { opacity: pressed ? 0.7 : 1 }]}
          >
            <X size={20} color={colors.textSecondary} />
          </Pressable>
        </View>

        <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
          {t('auth.reset_password_subtitle')}
        </Text>

        {Boolean(errorMsg) && (
          <View
            style={[
              styles.errorBox,
              { backgroundColor: errorSem.bg, borderLeftColor: errorSem.accent },
            ]}
          >
            <Text style={[styles.errorText, { color: errorSem.text }]}>{errorMsg}</Text>
          </View>
        )}

        <View style={styles.form}>
          <View
            style={[
              styles.inputGroup,
              { borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          >
            <Lock size={18} color={colors.textSecondary} />
            <TextInput
              value={newPassword}
              onChangeText={setNewPassword}
              placeholder={t('auth.new_password_placeholder')}
              placeholderTextColor={colors.textSecondary}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoComplete="new-password"
              textContentType="newPassword"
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

          {newPassword.length > 0 && (
            <View style={styles.strengthBox}>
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
              <View style={styles.rulesRow}>
                <RulePill ok={pwCheck.hasMinLength} label="8+" colors={colors} isDark={isDark} />
                <RulePill ok={pwCheck.hasUpper} label="A-Z" colors={colors} isDark={isDark} />
                <RulePill ok={pwCheck.hasLower} label="a-z" colors={colors} isDark={isDark} />
                <RulePill ok={pwCheck.hasNumber} label="0-9" colors={colors} isDark={isDark} />
              </View>
            </View>
          )}

          <View
            style={[
              styles.inputGroup,
              { borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          >
            <Lock size={18} color={colors.textSecondary} />
            <TextInput
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              placeholder={t('auth.confirm_password_placeholder')}
              placeholderTextColor={colors.textSecondary}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoComplete="new-password"
              textContentType="newPassword"
              onSubmitEditing={handleSave}
              style={[styles.input, { color: colors.textPrimary }]}
            />
          </View>

          <Pressable
            onPress={handleSave}
            disabled={submitting}
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.primaryBtn,
              {
                backgroundColor: colors.primary,
                opacity: pressed || submitting ? 0.8 : 1,
              },
            ]}
          >
            {submitting ? (
              <ActivityIndicator color={colors.bg} />
            ) : (
              <Text style={[styles.primaryBtnText, { color: colors.bg }]}>
                {t('auth.update_password_cta')}
              </Text>
            )}
          </Pressable>
        </View>
      </View>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  body: {
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 22,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  title: {
    fontSize: 22,
    fontWeight: '700',
    flex: 1,
  },
  closeBtn: {
    padding: 4,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 6,
    marginBottom: 18,
  },
  errorBox: {
    padding: 12,
    borderRadius: 10,
    borderLeftWidth: 3,
    marginBottom: 14,
  },
  errorText: {
    fontSize: 14,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  form: {
    gap: 14,
  },
  inputGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 52,
  },
  input: {
    flex: 1,
    fontSize: 16,
  },
  strengthBox: {
    gap: 8,
  },
  strengthBars: {
    flexDirection: 'row',
    gap: 6,
  },
  strengthBar: {
    flex: 1,
    height: 4,
    borderRadius: 2,
  },
  rulesRow: {
    flexDirection: 'row',
    gap: 6,
    flexWrap: 'wrap',
  },
  rulePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: 1,
  },
  primaryBtn: {
    height: 52,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  primaryBtnText: {
    fontSize: 16,
    fontWeight: '600',
  },
});
