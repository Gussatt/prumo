import React, { useState } from 'react';
import { View, Text, StyleSheet, Pressable, ScrollView } from 'react-native';
import { appAlert } from '../src/components/ui/AppAlertHost';
import { useRouter } from 'expo-router';
import { db, useSQL, useConfigValue, setConfigValue, nowIso } from '../src/db/db';
import type { BudgetCategory } from '../src/db/db';
import { calculateDailyBudget } from '../src/utils/budgetCalc';
import { Plus, ArrowLeft, ChevronDown, Trash2, Check } from 'lucide-react-native';
import { useAppTheme } from '../src/styles/theme';
import { useLanguage } from '../src/context/LanguageContext';
import { usePrivacy } from '../src/context/PrivacyContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ResponsiveModal } from '../src/components/ui/ResponsiveModal';

const DIVISOR_OPTIONS = [28, 30, 31] as const;

export default function DailyCalculationScreen() {
  const router = useRouter();
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { formatMoney } = usePrivacy();
  const insets = useSafeAreaInsets();
  const [isDivisorOpen, setIsDivisorOpen] = useState(false);

  const divisorStr = useConfigValue('daily_divisor', '30');
  const days = Math.max(1, Number(divisorStr) || 30);
  const categories = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL ORDER BY name ASC'
  );

  const { total, daily } = calculateDailyBudget(categories, days);

  const handleDelete = (cat: BudgetCategory) => {
    appAlert(t('common.confirm'), `${t('daily_calc.delete_confirm')}\n\n"${cat.name}"`, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          const now = nowIso();
          await db.exec(
            'UPDATE budget_categories SET deleted_at = ?, updated_at = ? WHERE id = ?',
            [now, now, cat.id]
          );
        },
      },
    ]);
  };

  const handleSelectDivisor = async (val: number) => {
    await setConfigValue('daily_divisor', String(val));
    setIsDivisorOpen(false);
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <View style={styles.headerLeft}>
          <Pressable
            onPress={() => (router.canGoBack() ? router.back() : router.replace('/menu'))}
            style={styles.iconBtn}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel={t('onboarding.back')}
          >
            <ArrowLeft size={22} color={colors.textPrimary} />
          </Pressable>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            {t('daily_calc.title')}
          </Text>
        </View>
        <Pressable
          onPress={() => router.push('/add-budget-category')}
          style={styles.iconBtn}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('daily_calc.add_cta')}
        >
          <Plus size={24} color={colors.textPrimary} />
        </Pressable>
      </View>

      <ScrollView style={styles.content} contentContainerStyle={{ paddingBottom: 200 }}>
        {categories.length === 0 ? (
          <View style={styles.emptyState}>
            <View
              style={[
                styles.emptyCard,
                { backgroundColor: colors.surface, borderColor: colors.border },
              ]}
            >
              <Pressable
                onPress={() => router.push('/add-budget-category')}
                style={[styles.emptyAddBtn, { borderColor: colors.brand, backgroundColor: colors.bg }]}
                accessibilityRole="button"
                accessibilityLabel={t('daily_calc.add_cta')}
              >
                <Plus size={36} color={colors.brandText} />
              </Pressable>
              <Text style={[styles.emptyText, { color: colors.textSecondary }]}>
                {t('daily_calc.empty')}
              </Text>
              <Pressable
                onPress={() => router.push('/add-budget-category')}
                accessibilityRole="button"
                accessibilityLabel={t('daily_calc.add_cta')}
                style={({ pressed }) => [
                  styles.emptyCtaBtn,
                  { backgroundColor: colors.brand, opacity: pressed ? 0.85 : 1 },
                ]}
              >
                <Plus size={16} color={colors.brandOn} />
                <Text style={[styles.emptyCtaText, { color: colors.brandOn }]}>
                  {t('daily_calc.add_cta')}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : (
          categories.map((cat) => (
            <View key={cat.id} style={[styles.categoryItem, { borderBottomColor: colors.border }]}>
              <Pressable
                onPress={() => router.push(`/add-budget-category?id=${cat.id}`)}
                style={styles.categoryItemContent}
                accessibilityRole="button"
                accessibilityLabel={`${cat.name}, ${formatMoney(Number(cat.monthlyAmount || 0), language)}`}
              >
                <Text style={[styles.categoryName, { color: colors.textPrimary }]}>{cat.name}</Text>
                <Text style={[styles.categoryAmount, { color: colors.textPrimary }]}>
                  {formatMoney(Number(cat.monthlyAmount || 0), language)}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => handleDelete(cat)}
                style={styles.deleteIconBtn}
                hitSlop={8}
                accessibilityRole="button"
                accessibilityLabel={`${t('common.delete')} ${cat.name}`}
              >
                <Trash2 size={20} color={isDark ? colors.redDark : colors.red} />
              </Pressable>
            </View>
          ))
        )}
      </ScrollView>

      <View
        style={[
          styles.footer,
          {
            backgroundColor: colors.bg,
            borderTopColor: colors.border,
            paddingBottom: Math.max(insets.bottom + 16, 32),
          },
        ]}
      >
        <View style={styles.footerInner}>
          <View style={styles.footerRow}>
            <Text style={[styles.footerLabel, { color: colors.textPrimary }]}>
              {t('daily_calc.monthly_total')}
            </Text>
            <Text style={[styles.footerLabel, { color: colors.textPrimary }]}>
              {formatMoney(total, language)}
            </Text>
          </View>

          <View style={[styles.footerRow, { marginBottom: 16 }]}>
            <Text style={[styles.footerLabel, { color: colors.textPrimary }]}>
              {t('daily_calc.divided_by')}
            </Text>
            <Pressable
              onPress={() => setIsDivisorOpen(true)}
              style={[styles.daysSelector, { borderColor: colors.border }]}
              accessibilityRole="button"
              accessibilityLabel={`${t('daily_calc.divided_by')} ${days} ${t('daily_calc.days')}`}
            >
              <Text style={[styles.daysText, { color: colors.textPrimary }]}>
                {days} {t('daily_calc.days')}
              </Text>
              <ChevronDown size={18} color={colors.textPrimary} />
            </Pressable>
          </View>

          <View style={styles.footerResult}>
            <Text style={[styles.dailyText, { color: colors.textPrimary }]}>
              {formatMoney(daily, language)}
            </Text>
          </View>
        </View>
      </View>

      <ResponsiveModal
        visible={isDivisorOpen}
        onClose={() => setIsDivisorOpen(false)}
        maxWidth={400}
      >
        <View style={styles.sheetBody}>
          <Text style={[styles.sheetTitle, { color: colors.textPrimary }]}>
            {t('daily_calc.divisor_title')}
          </Text>
          {DIVISOR_OPTIONS.map((opt, idx) => {
            const selected = days === opt;
            return (
              <Pressable
                key={opt}
                onPress={() => handleSelectDivisor(opt)}
                accessibilityRole="button"
                accessibilityLabel={`${opt} ${t('daily_calc.days')}`}
                accessibilityState={{ selected }}
                style={[
                  styles.sheetOption,
                  {
                    borderBottomColor: colors.border,
                    borderBottomWidth: idx < DIVISOR_OPTIONS.length - 1 ? 1 : 0,
                  },
                ]}
              >
                <Text style={[styles.sheetOptionText, { color: colors.textPrimary }]}>
                  {opt} {t('daily_calc.days')}
                </Text>
                {selected && <Check size={20} color={colors.brandText} />}
              </Pressable>
            );
          })}
        </View>
      </ResponsiveModal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    borderBottomWidth: 1,
    width: '100%',
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  iconBtn: { padding: 4 },
  title: { fontSize: 18, fontWeight: '700' },
  content: { flex: 1, paddingHorizontal: 20, maxWidth: 640, width: '100%', alignSelf: 'center' },
  emptyState: { alignItems: 'center', justifyContent: 'center', paddingTop: 48 },
  emptyCard: {
    width: '100%',
    borderRadius: 20,
    padding: 32,
    alignItems: 'center',
    gap: 18,
  },
  emptyAddBtn: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyText: { fontSize: 15, textAlign: 'center', maxWidth: 320, lineHeight: 22 },
  emptyCtaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 18,
    paddingVertical: 11,
    borderRadius: 24,
  },
  emptyCtaText: { fontSize: 14, fontWeight: '700' },
  categoryItem: {
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  categoryItemContent: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 20,
    paddingRight: 12,
  },
  categoryName: { fontSize: 16, fontWeight: '600', flex: 1, marginRight: 12 },
  categoryAmount: { fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'] },
  deleteIconBtn: { padding: 8 },
  footer: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    paddingTop: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerInner: {
    paddingHorizontal: 20,
    maxWidth: 640,
    width: '100%',
    alignSelf: 'center',
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  footerLabel: { fontSize: 16, fontWeight: '600' },
  daysSelector: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
  },
  daysText: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  footerResult: { alignItems: 'flex-end', marginTop: 4 },
  dailyText: { fontSize: 34, fontWeight: '800', fontVariant: ['tabular-nums'] },
  sheetBody: { padding: 24, paddingBottom: 32 },
  sheetTitle: { fontSize: 19, fontWeight: '700', marginBottom: 16 },
  sheetOption: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  sheetOptionText: { fontSize: 17, fontWeight: '500' },
});
