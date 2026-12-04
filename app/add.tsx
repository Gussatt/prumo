import React from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useSQL } from '../src/db/db';
import type { Tag, Transaction } from '../src/db/db';
import { ArrowLeft } from 'lucide-react-native';
import { TransactionForm } from '../src/components/Forms/TransactionForm';
import { useTransaction, type InstallmentSubmission } from '../src/hooks/useTransaction';
import type { InstallmentEditScope } from '../src/utils/installments';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function AddTransactionScreen() {
  const router = useRouter();
  const { id, type, date } = useLocalSearchParams();
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();

  const tags = useSQL<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY name ASC');

  const { initialData, loading, saveTransaction, deleteTransaction } = useTransaction(
    id as string,
    type as string,
    date as string
  );

  const safeBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const handleSubmit = async (
    data: Partial<Transaction>,
    installments?: InstallmentSubmission,
    editScope?: InstallmentEditScope
  ) => {
    try {
      await saveTransaction(data, installments, editScope);
      safeBack();
    } catch (error) {
      console.error('Failed to save transaction:', error);
      appAlert(t('common.error'), t('tx.save_error'));
    }
  };

  const runDelete = async (scope: 'single' | 'all') => {
    try {
      await deleteTransaction(scope);
      safeBack();
    } catch (error) {
      console.error('Failed to delete transaction:', error);
      appAlert(t('common.error'), t('tx.delete_error'));
    }
  };

  const handleDelete = () => {
    if (!id) return;
    if (initialData?.installmentGroupId) {
      appAlert(t('common.confirm'), t('installment.delete_prompt'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('installment.delete_single'),
          onPress: () => runDelete('single'),
        },
        {
          text: t('installment.delete_all'),
          style: 'destructive',
          onPress: () => runDelete('all'),
        },
      ]);
      return;
    }

    appAlert(t('common.confirm'), t('tx.delete_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => runDelete('single'),
      },
    ]);
  };

  if (loading) {
    return (
      <View
        style={[
          styles.container,
          { backgroundColor: colors.bg, justifyContent: 'center', alignItems: 'center' },
        ]}
      >
        <ActivityIndicator size="large" color={colors.textPrimary} />
      </View>
    );
  }

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={safeBack} style={styles.backBtn} hitSlop={10}>
          <ArrowLeft size={24} color={colors.textPrimary} />
        </Pressable>
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {id ? t('tx.edit') : t('tx.new')}
        </Text>
      </View>

      <TransactionForm
        initialData={initialData}
        tags={tags}
        onSubmit={handleSubmit}
        onDelete={id ? handleDelete : undefined}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    gap: 16,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  backBtn: { padding: 4 },
  title: {
    fontSize: 22,
    fontWeight: 'bold',
  },
});
