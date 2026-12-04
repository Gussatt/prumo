import React, { useEffect, useRef } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../src/context/AuthContext';
import { useLanguage } from '../../src/context/LanguageContext';
import { useAppTheme } from '../../src/styles/theme';

export default function AuthCallbackScreen() {
  const router = useRouter();
  const { loading } = useAuth();
  const { t } = useLanguage();
  const { colors } = useAppTheme();
  const redirectedRef = useRef(false);

  useEffect(() => {
    if (loading || redirectedRef.current) return;
    redirectedRef.current = true;
    router.replace('/');
  }, [loading, router]);

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      <ActivityIndicator size="large" color={colors.primary} />
      <Text style={[styles.label, { color: colors.textSecondary }]}>{t('tx.loading')}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  label: {
    fontSize: 14,
    fontWeight: '500',
  },
});
