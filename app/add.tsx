import React, { useRef, useState } from 'react';
import { View, Text, StyleSheet, Pressable, ActivityIndicator } from 'react-native';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { showToast } from '../src/components/ui/ToastHost';
import { useRouter, useLocalSearchParams } from 'expo-router';
import type { Transaction } from '../src/db/db';
import { ArrowLeft } from 'lucide-react-native';
import { TransactionForm } from '../src/components/Forms/TransactionForm';
import { getLastUsedTransactionType } from '../src/components/Forms/useTransactionFormState';
import { useTransaction, type InstallmentSubmission } from '../src/hooks/useTransaction';
import type { InstallmentEditScope } from '../src/utils/installments';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { useFinanceData } from '../src/context/FinanceDataContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export default function AddTransactionScreen() {
  const router = useRouter();
  const { id, type, date } = useLocalSearchParams();
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  const insets = useSafeAreaInsets();

  const { tags } = useFinanceData();

  const [defaultType] = useState(() => getLastUsedTransactionType());
  const busyRef = useRef(false);

  const rawId = Array.isArray(id) ? id[0] : id;
  const rawType = Array.isArray(type) ? type[0] : type;
  const rawDate = Array.isArray(date) ? date[0] : date;
  const effectiveType = rawType ?? (!rawId ? defaultType : undefined);

  const {
    initialData,
    loading,
    saveTransaction,
    deleteTransaction,
    restoreTransactions,
    duplicateTransaction,
  } = useTransaction(rawId, effectiveType, rawDate);

  const safeBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  };

  const handleSubmit = async (
    data: Partial<Transaction>,
    installments?: InstallmentSubmission,
    editScope?: InstallmentEditScope
  ) => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      await saveTransaction(data, installments, editScope);
      safeBack();
    } catch (error) {
      console.error('Failed to save transaction:', error);
      appAlert(t('common.error'), t('tx.save_error'));
    } finally {
      busyRef.current = false;
    }
  };

  const runDelete = async (scope: 'single' | 'all') => {
    if (busyRef.current) return;
    busyRef.current = true;
    try {
      const deletedIds = await deleteTransaction(scope);
      safeBack();
      if (deletedIds.length > 0) {
        showToast({
          message: t('toast.deleted'),
          actionLabel: t('toast.undo'),
          onAction: () => {
            void restoreTransactions(deletedIds);
          },
        });
      }
    } catch (error) {
      console.error('Failed to delete transaction:', error);
      appAlert(t('common.error'), t('tx.delete_error'));
    } finally {
      busyRef.current = false;
    }
  };

  const handleDelete = () => {
    if (!rawId || busyRef.current) return;
    if (initialData?.installmentGroupId) {
      appAlert(t('common.confirm'), t('installment.delete_prompt'), [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('installment.delete_single'),
          onPress: () => {
            void runDelete('single');
          },
        },
        {
          text: t('installment.delete_all'),
          style: 'destructive',
          onPress: () => {
            void runDelete('all');
          },
        },
      ]);
      return;
    }

    void runDelete('single');
  };

  const handleDuplicate = () => {
    if (!rawId || !initialData || busyRef.current) return;
    busyRef.current = true;
    void (async () => {
      try {
        const newId = await duplicateTransaction(initialData);
        safeBack();
        showToast({
          message: t('toast.duplicated'),
          actionLabel: t('toast.edit'),
          onAction: () => router.push(`/add?id=${newId}`),
        });
      } catch (error) {
        console.error('Failed to duplicate transaction:', error);
        appAlert(t('common.error'), t('tx.save_error'));
      } finally {
        busyRef.current = false;
      }
    })();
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
        <Pressable
          onPress={safeBack}
          style={styles.backBtn}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('onboarding.back')}
        >
          <ArrowLeft size={24} color={colors.textPrimary} />
        </Pressable>
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {rawId ? t('tx.edit') : t('tx.new')}
        </Text>
      </View>

      <TransactionForm
        initialData={initialData}
        tags={tags}
        onSubmit={handleSubmit}
        onDelete={rawId ? handleDelete : undefined}
        onDuplicate={rawId && initialData ? handleDuplicate : undefined}
        onQuickLogged={safeBack}
        parentBusyRef={busyRef}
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
