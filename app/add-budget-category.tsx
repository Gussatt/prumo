import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { db, nowIso, type BudgetCategory } from '../src/db/db';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { X, Pencil } from 'lucide-react-native';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { formatAmountDigits } from '../src/utils/format';
import * as Crypto from 'expo-crypto';

export default function AddBudgetCategoryScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id?: string }>();
  const { colors } = useAppTheme();
  const { language, t } = useLanguage();
  const insets = useSafeAreaInsets();
  const [amount, setAmount] = useState(0);
  const [description, setDescription] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const busyRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    if (id) {
      db.query<BudgetCategory>('SELECT * FROM budget_categories WHERE id = ?', [id]).then(
        (rows) => {
          if (!cancelled && rows.length > 0) {
            setAmount(Number(rows[0].monthlyAmount) || 0);
            setDescription(rows[0].name || '');
          }
        }
      );
    }
    return () => {
      cancelled = true;
    };
  }, [id]);

  const safeBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace('/daily-calculation');
  };

  const handleSave = async () => {
    if (busyRef.current) return;
    const cleanDesc = description.trim();
    if (amount <= 0 || !cleanDesc) return;

    busyRef.current = true;
    setIsSaving(true);
    try {
      const now = nowIso();
      if (id) {
        await db.exec(
          'UPDATE budget_categories SET name = ?, monthly_amount = ?, updated_at = ?, deleted_at = NULL WHERE id = ?',
          [cleanDesc, amount, now, id]
        );
      } else {
        const newId = Crypto.randomUUID();
        await db.exec(
          'INSERT INTO budget_categories (id, name, monthly_amount, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
          [newId, cleanDesc, amount, now]
        );
      }
      safeBack();
    } catch (error) {
      console.error('Failed to save budget category:', error);
      appAlert(t('common.error'), t('tx.save_error'));
    } finally {
      busyRef.current = false;
      setIsSaving(false);
    }
  };

  const handleAmountChange = (text: string) => {
    const cleanValue = text.replace(/\D/g, '');
    const numericValue = parseInt(cleanValue || '0', 10) / 100;
    setAmount(numericValue);
  };

  const isComplete = amount > 0 && description.trim().length > 0;
  const submitLabel = id ? t('daily_calc.edit_cta') : t('daily_calc.add_cta');

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <View style={styles.header}>
        <View style={styles.amountRow}>
          <Text style={[styles.currency, { color: colors.textPrimary }]}>R$</Text>
          <TextInput
            autoFocus={!id}
            keyboardType="numeric"
            value={formatAmountDigits(amount, language)}
            onChangeText={handleAmountChange}
            accessibilityLabel={t('daily_calc.monthly_total')}
            style={[
              styles.amountInput,
              { color: amount === 0 ? colors.textSecondary : colors.textPrimary },
              Platform.OS === 'web'
                ? ({ outlineStyle: 'none' } as unknown as Record<string, unknown>)
                : null,
            ]}
          />
        </View>
        <Pressable
          onPress={safeBack}
          style={styles.closeBtn}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        >
          <X size={32} color={colors.textPrimary} />
        </Pressable>
      </View>

      <View style={styles.descContainer}>
        <View style={[styles.descRow, { borderBottomColor: colors.border }]}>
          <Pencil size={24} color={colors.textSecondary} />
          <TextInput
            placeholder={t('form.description')}
            placeholderTextColor={colors.textSecondary}
            value={description}
            onChangeText={setDescription}
            accessibilityLabel={t('form.description')}
            style={[styles.descInput, { color: colors.textPrimary }]}
          />
        </View>
      </View>

      <View style={{ flex: 1 }} />

      <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom + 16, 36) }]}>
        <Pressable
          onPress={() => {
            void handleSave();
          }}
          disabled={!isComplete || isSaving}
          accessibilityRole="button"
          accessibilityLabel={submitLabel}
          accessibilityState={{ disabled: !isComplete || isSaving }}
          style={({ pressed }) => [
            styles.submitBtn,
            {
              backgroundColor: isComplete ? colors.textPrimary : colors.surface,
              opacity: pressed && isComplete && !isSaving ? 0.85 : 1,
            },
          ]}
        >
          <Text
            style={[
              styles.submitText,
              { color: isComplete ? colors.bg : colors.textSecondary },
            ]}
          >
            {submitLabel}
          </Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 28,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  amountRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, flex: 1, minWidth: 0 },
  currency: { fontSize: 30, fontWeight: 'bold' },
  amountInput: {
    fontSize: 44,
    fontWeight: 'bold',
    fontVariant: ['tabular-nums'],
    padding: 0,
    flex: 1,
    minWidth: 0,
  },
  closeBtn: { padding: 4 },
  descContainer: {
    paddingHorizontal: 24,
    paddingBottom: 32,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  descRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    paddingVertical: 18,
    borderBottomWidth: 1,
  },
  descInput: { fontSize: 20, fontWeight: '500', flex: 1, padding: 0 },
  footer: {
    padding: 24,
    maxWidth: 680,
    width: '100%',
    alignSelf: 'center',
  },
  submitBtn: { width: '100%', padding: 18, borderRadius: 40, alignItems: 'center' },
  submitText: { fontSize: 18, fontWeight: 'bold' },
});
