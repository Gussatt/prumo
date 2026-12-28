import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { ArrowRight, X } from 'lucide-react-native';
import { useLanguage } from '../../context/LanguageContext';
import { useAppTheme } from '../../styles/theme';
import {
  getNudgeTargetStep,
  type OnboardingNudgeKind,
  type OnboardingStep,
} from '../../utils/onboardingSchedule';

export interface OnboardingNudgeBannerProps {
  kind: Exclude<OnboardingNudgeKind, null>;
  onAction: (step: OnboardingStep) => void;
  onDismiss: () => void;
}

export function OnboardingNudgeBanner({
  kind,
  onAction,
  onDismiss,
}: OnboardingNudgeBannerProps) {
  const { colors } = useAppTheme();
  const { t } = useLanguage();

  const messageKey =
    kind === 'both'
      ? 'onboarding.nudge_both'
      : kind === 'transactions'
        ? 'onboarding.nudge_tx'
        : 'onboarding.nudge_daily';

  const targetStep = getNudgeTargetStep(kind);

  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: colors.surface },
      ]}
    >
      <Text style={[styles.message, { color: colors.textPrimary }]}>
        {t(messageKey)}
      </Text>

      <View style={styles.actionsRow}>
        <Pressable
          onPress={() => onAction(targetStep)}
          hitSlop={6}
          accessibilityRole="button"
          style={({ pressed }) => [
            styles.ctaBtn,
            { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
          ]}
        >
          <Text style={[styles.ctaText, { color: colors.brandOn }]}>
            {t('onboarding.nudge_cta')}
          </Text>
          <ArrowRight size={14} color={colors.brandOn} />
        </Pressable>

        <Pressable
          onPress={onDismiss}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
          style={styles.dismissBtn}
        >
          <X size={16} color={colors.textSecondary} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    marginHorizontal: 16,
    marginTop: 10,
    marginBottom: 6,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  message: {
    flex: 1,
    minWidth: 210,
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  ctaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 10,
  },
  ctaText: {
    fontSize: 13,
    fontWeight: '700',
  },
  dismissBtn: {
    padding: 4,
  },
});
