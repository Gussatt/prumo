import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import * as Crypto from 'expo-crypto';
import { format } from 'date-fns';
import { Check, Plus, Trash2, X } from 'lucide-react-native';
import { setConfigValue, useConfigValue } from '../../db/db';
import { useFinanceData } from '../../context/FinanceDataContext';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { usePrivacy } from '../../context/PrivacyContext';
import { createQuickTransaction, softDeleteActiveTransactions } from '../../hooks/useTransaction';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { AnimatedProgressBar } from '../ui/Motion';
import { appAlert } from '../ui/AppAlertHost';
import { showToast } from '../ui/ToastHost';
import { parseDateKey, toDateKey } from '../../utils/dateKey';
import { getDateLocale, MASKED_CURRENCY } from '../../utils/format';
import { interpolate } from '../../utils/interpolate';
import { parseFlexibleAmount } from '../../utils/telegramReceipt';
import {
  SAVINGS_GOALS_CONFIG_KEY,
  computeSavingsGoalsProgress,
  normalizeSavingsGoalTargetDate,
  parseSavingsGoals,
  serializeSavingsGoals,
  type SavingsGoal,
  type SavingsGoalProgress,
} from '../../utils/savingsGoals';
import {
  compositeHex,
  ensureBadgeTextTone,
  getContrastOnHex,
  getContrastRatio,
  hexToRgba,
} from '../../utils/color';

const MILESTONE_TICKS = [25, 50, 75] as const;
const BASE_DEPOSIT_PRESETS = [50, 100, 250, 500] as const;
const MAX_DEPOSIT_AMOUNT = 9_999_999_999.99;

interface DepositPresetOption {
  cents: number;
  amount: number;
  hint?: string;
}

function parseOptionalInitialAmount(
  raw: string,
): { ok: true; value: number } | { ok: false } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: 0 };
  const stripped = trimmed.replace(/R\$/gi, '').replace(/\s+/g, '');
  if (/^0+(?:[.,]0+)?$/.test(stripped)) {
    return { ok: true, value: 0 };
  }
  const parsed = parseFlexibleAmount(trimmed);
  if (parsed === null || parsed <= 0) {
    return { ok: false };
  }
  return { ok: true, value: parsed };
}

export const SavingsGoalsSection: React.FC = () => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { hideBalances, formatMoney } = usePrivacy();
  const { transactions, tags } = useFinanceData();
  const rawGoals = useConfigValue(SAVINGS_GOALS_CONFIG_KEY, '');

  const goals = useMemo(() => parseSavingsGoals(rawGoals), [rawGoals]);
  const todayYmd = toDateKey(new Date());

  const progressList = useMemo(
    () => computeSavingsGoalsProgress({ goals, transactions, todayYmd }),
    [goals, transactions, todayYmd],
  );

  const untaggedGoalsCount = useMemo(
    () => goals.filter((goal) => !goal.tagId).length,
    [goals],
  );

  const [modalOpen, setModalOpen] = useState(false);
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [targetInput, setTargetInput] = useState('');
  const [initialInput, setInitialInput] = useState('');
  const [targetDateInput, setTargetDateInput] = useState('');
  const [selectedTagId, setSelectedTagId] = useState<string>('');
  const [goalSaving, setGoalSaving] = useState(false);

  const [depositModalOpen, setDepositModalOpen] = useState(false);
  const [depositGoalId, setDepositGoalId] = useState<string | null>(null);
  const [depositAmountInput, setDepositAmountInput] = useState('');
  const [depositSubmitting, setDepositSubmitting] = useState(false);

  const busyRef = useRef(false);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const depositItem = useMemo(
    () => (depositGoalId ? progressList.find((item) => item.goal.id === depositGoalId) ?? null : null),
    [depositGoalId, progressList],
  );

  const depositPresets = useMemo<DepositPresetOption[]>(() => {
    if (!depositItem) return [];
    const byCents = new Map<number, DepositPresetOption>();
    for (const amount of BASE_DEPOSIT_PRESETS) {
      const cents = Math.round(amount * 100);
      byCents.set(cents, { cents, amount });
    }
    if (
      depositItem.requiredMonthlyPace &&
      depositItem.requiredMonthlyPace > 0 &&
      depositItem.requiredMonthlyPace <= MAX_DEPOSIT_AMOUNT
    ) {
      const cents = Math.round(depositItem.requiredMonthlyPace * 100);
      if (Number.isSafeInteger(cents) && cents > 0) {
        const existing = byCents.get(cents);
        byCents.set(cents, {
          cents,
          amount: cents / 100,
          hint: existing?.hint ?? t('goals_qc.deposit_pace_chip_hint'),
        });
      }
    }
    if (
      depositItem.remainingAmount > 0 &&
      depositItem.remainingAmount <= MAX_DEPOSIT_AMOUNT
    ) {
      const cents = Math.round(depositItem.remainingAmount * 100);
      if (Number.isSafeInteger(cents) && cents > 0) {
        const existing = byCents.get(cents);
        if (!existing) {
          byCents.set(cents, {
            cents,
            amount: cents / 100,
            hint: t('goals_qc.deposit_remaining_chip_hint'),
          });
        }
      }
    }
    return Array.from(byCents.values());
  }, [depositItem, t]);

  const parsedDepositCents = useMemo(() => {
    const parsed = parseFlexibleAmount(depositAmountInput);
    return parsed && parsed > 0 ? Math.round(parsed * 100) : null;
  }, [depositAmountInput]);

  const accentColor = isDark ? colors.lightGreenDark : colors.lightGreen;
  const dangerColor = isDark ? colors.redDark : colors.red;
  const overdueTextColor = ensureBadgeTextTone(dangerColor, colors.bg, isDark, 4.5);
  const unfilledTickColor = hexToRgba(colors.textMuted, 0.75);

  const formatAmountForInput = (amount: number): string => {
    const raw = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
    return language === 'pt' ? raw.replace('.', ',') : raw;
  };

  const openCreate = () => {
    if (busyRef.current) return;
    setEditingGoal(null);
    setNameInput('');
    setTargetInput('');
    setInitialInput('');
    setTargetDateInput('');
    setSelectedTagId('');
    setModalOpen(true);
  };

  const openEdit = (goal: SavingsGoal) => {
    if (busyRef.current) return;
    setEditingGoal(goal);
    setNameInput(goal.name);
    setTargetInput(formatAmountForInput(goal.targetAmount));
    setInitialInput(goal.initialSaved ? formatAmountForInput(goal.initialSaved) : '');
    setTargetDateInput(goal.targetDate ?? '');
    setSelectedTagId(goal.tagId ?? '');
    setModalOpen(true);
  };

  const closeGoalModal = () => {
    if (busyRef.current) return;
    setModalOpen(false);
  };

  const openDeposit = (item: SavingsGoalProgress) => {
    if (busyRef.current) return;
    setDepositGoalId(item.goal.id);
    setDepositAmountInput('');
    setDepositModalOpen(true);
  };

  const closeDepositModal = () => {
    if (busyRef.current) return;
    setDepositModalOpen(false);
  };

  const handleSave = async () => {
    if (busyRef.current) return;
    const cleanName = nameInput.trim();
    const targetAmount = parseFlexibleAmount(targetInput);
    const initialParsed = parseOptionalInitialAmount(initialInput);
    const rawTargetDate = targetDateInput.trim();
    const normalizedTargetDate = rawTargetDate ? normalizeSavingsGoalTargetDate(rawTargetDate) : null;

    if (!cleanName || !targetAmount || targetAmount <= 0 || !initialParsed.ok) {
      appAlert(
        editingGoal ? t('goals.modal_title_edit') : t('goals.modal_title_new'),
        t('goals.validation_error'),
      );
      return;
    }

    if (rawTargetDate && !normalizedTargetDate) {
      appAlert(
        editingGoal ? t('goals.modal_title_edit') : t('goals.modal_title_new'),
        t('goals_qc.target_date_invalid'),
      );
      return;
    }

    let nextGoal: SavingsGoal;
    if (editingGoal) {
      const { targetDate: _prevTargetDate, ...restEditing } = editingGoal;
      nextGoal = {
        ...restEditing,
        name: cleanName.slice(0, 60),
        targetAmount,
        initialSaved: initialParsed.value,
        tagId: selectedTagId || null,
        ...(normalizedTargetDate ? { targetDate: normalizedTargetDate } : {}),
      };
    } else {
      nextGoal = {
        id: Crypto.randomUUID(),
        name: cleanName.slice(0, 60),
        targetAmount,
        initialSaved: initialParsed.value,
        tagId: selectedTagId || null,
        createdAt: new Date().toISOString(),
        ...(normalizedTargetDate ? { targetDate: normalizedTargetDate } : {}),
      };
    }

    const nextList = editingGoal
      ? goals.map((g) => (g.id === editingGoal.id ? nextGoal : g))
      : [...goals, nextGoal];

    busyRef.current = true;
    setGoalSaving(true);
    try {
      await setConfigValue(SAVINGS_GOALS_CONFIG_KEY, serializeSavingsGoals(nextList));
      if (isMountedRef.current) {
        setModalOpen(false);
      }
    } catch {
      if (isMountedRef.current) {
        appAlert(t('common.error'), t('tx.save_error'));
      }
    } finally {
      busyRef.current = false;
      if (isMountedRef.current) {
        setGoalSaving(false);
      }
    }
  };

  const handleDelete = (goal: SavingsGoal) => {
    if (busyRef.current) return;
    appAlert(t('goals.delete_title'), t('goals.delete_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          if (busyRef.current) return;
          busyRef.current = true;
          setGoalSaving(true);
          try {
            const nextList = goals.filter((g) => g.id !== goal.id);
            await setConfigValue(SAVINGS_GOALS_CONFIG_KEY, serializeSavingsGoals(nextList));
            if (isMountedRef.current) {
              setModalOpen(false);
            }
          } catch {
            if (isMountedRef.current) {
              appAlert(t('common.error'), t('tx.delete_error'));
            }
          } finally {
            busyRef.current = false;
            if (isMountedRef.current) {
              setGoalSaving(false);
            }
          }
        },
      },
    ]);
  };

  const handleDepositSubmit = async () => {
    if (!depositItem || busyRef.current) return;
    const amount = parseFlexibleAmount(depositAmountInput);
    if (!amount || amount <= 0) {
      appAlert(
        interpolate(t('goals_qc.deposit_modal_title'), { name: depositItem.goal.name }),
        t('goals_qc.deposit_amount_error'),
      );
      return;
    }

    busyRef.current = true;
    setDepositSubmitting(true);
    try {
      const goalName = depositItem.goal.name;
      const depositDateYmd = toDateKey(new Date());
      const createdIds = await createQuickTransaction({
        amount,
        type: 'savings',
        description: goalName,
        dateYmd: depositDateYmd,
        tagId: depositItem.goal.tagId ?? null,
      });

      if (isMountedRef.current) {
        setDepositModalOpen(false);
        setDepositAmountInput('');
      }

      let undoStarted = false;
      showToast({
        message: interpolate(t('goals_qc.deposit_toast'), {
          name: goalName,
          amount: formatMoney(amount, language),
        }),
        actionLabel: t('toast.undo'),
        durationMs: 5000,
        onAction: () => {
          if (undoStarted) return;
          undoStarted = true;
          void softDeleteActiveTransactions(createdIds)
            .then((deletedIds) => {
              if (deletedIds.length > 0) {
                showToast({
                  message: interpolate(t('goals_qc.deposit_undone_toast'), {
                    name: goalName,
                  }),
                });
              }
            })
            .catch(() => {
              showToast({ message: t('tx.delete_error') });
            });
        },
      });
    } catch {
      if (isMountedRef.current) {
        appAlert(t('common.error'), t('tx.save_error'));
      }
    } finally {
      busyRef.current = false;
      if (isMountedRef.current) {
        setDepositSubmitting(false);
      }
    }
  };

  const formatProjectedMonth = (ym: string): string => {
    const [y, m] = ym.split('-');
    return y && m ? `${m}/${y}` : ym;
  };

  const formatTargetDate = (ymd: string): string => {
    const parsed = parseDateKey(ymd);
    if (Number.isNaN(parsed.getTime())) return ymd;
    return format(parsed, language === 'en' ? 'MMM d, yyyy' : 'dd/MM/yyyy', {
      locale: getDateLocale(language),
    });
  };

  return (
    <View style={styles.sectionWrapper}>
      <View style={styles.sectionHeaderRow}>
        <Text
          numberOfLines={1}
          style={[styles.sectionHeader, { color: colors.textSecondary }]}
        >
          {t('goals.section_title')}
        </Text>
        <Pressable
          onPress={openCreate}
          hitSlop={{ top: 4, bottom: 4, left: 6, right: 6 }}
          accessibilityRole="button"
          accessibilityLabel={t('goals.add_cta')}
          style={({ pressed }) => [
            styles.addBtn,
            { backgroundColor: colors.brandSoft, opacity: pressed ? 0.78 : 1 },
          ]}
        >
          <Plus size={14} color={colors.brandText} />
          <Text style={[styles.addBtnText, { color: colors.brandText }]}>{t('goals.add_cta')}</Text>
        </Pressable>
      </View>

      {progressList.length === 0 ? (
        <View style={[styles.emptyCard, { backgroundColor: colors.cardBg }]}>
          <Text style={[styles.emptyTitle, { color: colors.textPrimary }]}>
            {t('goals.empty_title')}
          </Text>
          <Text style={[styles.emptyBody, { color: colors.textSecondary }]}>
            {t('goals.empty_body')}
          </Text>
        </View>
      ) : (
        <View style={styles.goalsList}>
          {progressList.map((item, idx) => {
            const linkedTag = item.goal.tagId
              ? tags.find((tg) => tg.id === item.goal.tagId)
              : undefined;
            const barColor =
              item.goal.color ||
              (idx % 2 === 0
                ? isDark
                  ? colors.brand
                  : colors.brandText
                : isDark
                  ? colors.pinkDark
                  : colors.pink);
            const fallbackTextColor =
              idx % 2 === 0 ? colors.brandText : isDark ? colors.pinkDark : colors.pink;
            const percentTextColor = item.completed
              ? accentColor
              : item.goal.color
                ? getContrastRatio(item.goal.color, colors.bg) >= 4.5
                  ? item.goal.color
                  : colors.brandText
                : fallbackTextColor;

            const displayPercent =
              !item.completed && item.progressPercent >= 100 ? 99 : item.progressPercent;
            const showPlainPercent =
              item.reachedMilestone < 25 || displayPercent !== item.reachedMilestone;

            const badgeBaseColor = item.completed ? accentColor : barColor;
            const badgeBg = compositeHex(badgeBaseColor, colors.bg, 0.12);
            const badgeTextColor = ensureBadgeTextTone(badgeBaseColor, badgeBg, isDark, 4.5);
            const filledTickColor = hexToRgba(getContrastOnHex(barColor), 0.75);

            const validTargetDate = normalizeSavingsGoalTargetDate(item.goal.targetDate);
            const formattedTargetDate = validTargetDate ? formatTargetDate(validTargetDate) : null;

            const editGoalBaseA11y = interpolate(t('goals_qc.edit_goal_a11y'), {
              name: item.goal.name,
            });
            const editGoalA11y =
              item.reachedMilestone >= 25
                ? `${editGoalBaseA11y} · ${interpolate(t('goals_qc.milestone_reached_a11y'), {
                    percent: item.reachedMilestone,
                  })}`
                : editGoalBaseA11y;

            return (
              <View
                key={item.goal.id}
                style={[
                  styles.goalCard,
                  {
                    borderBottomColor: colors.cellBorder,
                    borderBottomWidth: idx < progressList.length - 1 ? StyleSheet.hairlineWidth : 0,
                  },
                ]}
              >
                <Pressable
                  onPress={() => openEdit(item.goal)}
                  accessibilityRole="button"
                  accessibilityLabel={editGoalA11y}
                  style={({ pressed }) => [
                    styles.goalMainPressable,
                    { opacity: pressed ? 0.78 : 1 },
                  ]}
                >
                  <View style={styles.goalTopRow}>
                    <View style={styles.goalTitleBlock}>
                      <Text numberOfLines={1} style={[styles.goalName, { color: colors.textPrimary }]}>
                        {item.goal.name}
                      </Text>
                      <Text style={[styles.goalAmounts, { color: colors.textSecondary }]}>
                        {formatMoney(item.savedAmount, language)} /{' '}
                        {formatMoney(item.goal.targetAmount, language)}
                        {linkedTag ? ` • ${linkedTag.name}` : ''}
                      </Text>
                    </View>
                    <View style={styles.percentCluster}>
                      {item.reachedMilestone >= 25 && (
                        <View style={[styles.milestoneBadge, { backgroundColor: badgeBg }]}>
                          <Check size={10} strokeWidth={2.5} color={badgeTextColor} />
                          <Text style={[styles.milestoneBadgeText, { color: badgeTextColor }]}>
                            {interpolate(t('goals_qc.milestone_badge'), {
                              percent: item.reachedMilestone,
                            })}
                          </Text>
                        </View>
                      )}
                      {showPlainPercent && (
                        <Text style={[styles.percentText, { color: percentTextColor }]}>
                          {displayPercent}%
                        </Text>
                      )}
                    </View>
                  </View>

                  <View style={[styles.track, { backgroundColor: colors.surface }]}>
                    <AnimatedProgressBar
                      percent={displayPercent}
                      color={barColor}
                      style={styles.fill}
                    />
                    {MILESTONE_TICKS.map((tick) => {
                      const isOverFill = displayPercent >= tick;
                      return (
                        <View
                          key={tick}
                          pointerEvents="none"
                          style={[
                            styles.milestoneTick,
                            {
                              left: `${tick}%`,
                              backgroundColor: isOverFill ? filledTickColor : unfilledTickColor,
                            },
                          ]}
                        />
                      );
                    })}
                  </View>
                </Pressable>

                <View style={styles.goalBottomRow}>
                  <Pressable
                    onPress={() => openEdit(item.goal)}
                    accessibilityRole="button"
                    accessibilityLabel={editGoalBaseA11y}
                    style={({ pressed }) => [
                      styles.goalMetaPressable,
                      { opacity: pressed ? 0.78 : 1 },
                    ]}
                  >
                    <Text style={[styles.goalMetaText, { color: colors.textMuted }]}>
                      {item.completed
                        ? t('goals.completed_label')
                        : item.projectedCompletionMonth
                          ? `${t('goals.pace_label')}: ${formatMoney(item.monthlyPace, language)}${t('goals_qc.per_month')} • ${t('goals.eta_label')} ${formatProjectedMonth(item.projectedCompletionMonth)}`
                          : t('goals.no_pace_label')}
                    </Text>

                    {!item.completed && formattedTargetDate && item.isTargetOverdue && (
                      <Text style={[styles.goalTargetMetaText, { color: overdueTextColor }]}>
                        {interpolate(t('goals_qc.overdue_label'), {
                          date: formattedTargetDate,
                        })}
                      </Text>
                    )}

                    {!item.completed &&
                      formattedTargetDate &&
                      !item.isTargetOverdue &&
                      item.requiredMonthlyPace !== null && (
                        <Text style={[styles.goalTargetMetaText, { color: colors.textSecondary }]}>
                          {interpolate(t('goals_qc.required_pace_line'), {
                            amount: formatMoney(item.requiredMonthlyPace, language),
                            perMonth: t('goals_qc.per_month'),
                            date: formattedTargetDate,
                          })}
                        </Text>
                      )}
                  </Pressable>

                  <Pressable
                    onPress={() => openDeposit(item)}
                    hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
                    accessibilityRole="button"
                    accessibilityLabel={interpolate(t('goals_qc.deposit_a11y'), {
                      name: item.goal.name,
                    })}
                    style={({ pressed }) => [
                      styles.depositBtn,
                      {
                        backgroundColor: colors.surface,
                        borderColor: colors.border,
                        opacity: pressed ? 0.75 : 1,
                      },
                    ]}
                  >
                    <Plus size={13} color={colors.textPrimary} />
                    <Text
                      numberOfLines={1}
                      style={[styles.depositBtnText, { color: colors.textPrimary }]}
                    >
                      {t('goals_qc.deposit_cta')}
                    </Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      )}

      <ResponsiveModal visible={modalOpen} onClose={closeGoalModal} maxWidth={440}>
        <ScrollView
          style={styles.modalScroll}
          contentContainerStyle={styles.modalBody}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        >
          <View style={styles.modalHeader}>
            <Text numberOfLines={1} style={[styles.modalTitle, styles.modalTitleFlex, { color: colors.textPrimary }]}>
              {editingGoal ? t('goals.modal_title_edit') : t('goals.modal_title_new')}
            </Text>
            <View style={styles.modalHeaderActions}>
              {editingGoal && (
                <Pressable
                  disabled={goalSaving}
                  onPress={() => handleDelete(editingGoal)}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: goalSaving }}
                  accessibilityLabel={t('common.delete')}
                  style={styles.modalIconBtn}
                >
                  <Trash2 size={18} color={dangerColor} />
                </Pressable>
              )}
              <Pressable
                onPress={closeGoalModal}
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
                style={styles.modalIconBtn}
              >
                <X size={20} color={colors.textPrimary} />
              </Pressable>
            </View>
          </View>

          <Text style={[styles.label, { color: colors.textSecondary }]}>{t('goals.field_name')}</Text>
          <TextInput
            value={nameInput}
            onChangeText={setNameInput}
            editable={!goalSaving}
            maxLength={60}
            accessibilityLabel={t('goals.field_name')}
            placeholder={t('goals.field_name_placeholder')}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('goals.field_target')}
          </Text>
          <TextInput
            value={targetInput}
            onChangeText={setTargetInput}
            editable={!goalSaving}
            secureTextEntry={hideBalances}
            keyboardType="decimal-pad"
            accessibilityLabel={t('goals.field_target')}
            placeholder={hideBalances ? MASKED_CURRENCY : language === 'pt' ? '15000,00' : '15000.00'}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              styles.depositInput,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('goals.field_initial')}
          </Text>
          <TextInput
            value={initialInput}
            onChangeText={setInitialInput}
            editable={!goalSaving}
            secureTextEntry={hideBalances}
            keyboardType="decimal-pad"
            accessibilityLabel={t('goals.field_initial')}
            placeholder={hideBalances ? MASKED_CURRENCY : language === 'pt' ? '0,00' : '0.00'}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              styles.depositInput,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          <Text style={[styles.label, { color: colors.textSecondary }]}>
            {t('goals_qc.field_target_date')}
          </Text>
          <TextInput
            value={targetDateInput}
            onChangeText={setTargetDateInput}
            editable={!goalSaving}
            maxLength={10}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={t('goals_qc.field_target_date')}
            placeholder={t('goals_qc.field_target_date_placeholder')}
            placeholderTextColor={colors.textMuted}
            style={[
              styles.input,
              { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          />

          {tags.length > 0 && (
            <>
              <Text style={[styles.label, { color: colors.textSecondary }]}>
                {t('goals.field_tag_optional')}
              </Text>
              <View style={styles.tagChipsRow}>
                <Pressable
                  disabled={goalSaving}
                  onPress={() => setSelectedTagId('')}
                  hitSlop={{ top: 3, bottom: 3 }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: !selectedTagId, disabled: goalSaving }}
                  style={[
                    styles.tagChip,
                    {
                      backgroundColor: !selectedTagId ? colors.brand : colors.surface,
                      borderColor: !selectedTagId ? colors.brand : colors.border,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.tagChipText,
                      { color: !selectedTagId ? colors.brandOn : colors.textPrimary },
                    ]}
                  >
                    {t('goals.all_savings')}
                  </Text>
                </Pressable>
                {tags.map((tg) => {
                  const active = selectedTagId === tg.id;
                  return (
                    <Pressable
                      key={tg.id}
                      disabled={goalSaving}
                      onPress={() => setSelectedTagId(tg.id)}
                      hitSlop={{ top: 3, bottom: 3 }}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active, disabled: goalSaving }}
                      style={[
                        styles.tagChip,
                        {
                          backgroundColor: active ? colors.brand : colors.surface,
                          borderColor: active ? colors.brand : colors.border,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.tagChipText,
                          { color: active ? colors.brandOn : colors.textPrimary },
                        ]}
                      >
                        {tg.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </>
          )}

          <Pressable
            disabled={goalSaving}
            onPress={() => void handleSave()}
            accessibilityRole="button"
            accessibilityState={{ disabled: goalSaving, busy: goalSaving }}
            style={({ pressed }) => [
              styles.saveBtn,
              {
                backgroundColor: colors.brand,
                opacity: goalSaving ? 0.6 : pressed ? 0.85 : 1,
              },
            ]}
          >
            <Text style={[styles.saveBtnText, { color: colors.brandOn }]}>{t('common.save')}</Text>
          </Pressable>
        </ScrollView>
      </ResponsiveModal>

      <ResponsiveModal
        visible={depositModalOpen && Boolean(depositItem)}
        onClose={closeDepositModal}
        maxWidth={420}
      >
        {depositItem && (
          <ScrollView
            style={styles.modalScroll}
            contentContainerStyle={styles.modalBody}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
          >
            <View style={styles.modalHeader}>
              <View style={styles.depositModalTitleBlock}>
                <Text numberOfLines={1} style={[styles.modalTitle, { color: colors.textPrimary }]}>
                  {interpolate(t('goals_qc.deposit_modal_title'), {
                    name: depositItem.goal.name,
                  })}
                </Text>
                <Text style={[styles.depositProgressSub, { color: colors.textSecondary }]}>
                  {interpolate(t('goals_qc.deposit_progress_sub'), {
                    saved: formatMoney(depositItem.savedAmount, language),
                    target: formatMoney(depositItem.goal.targetAmount, language),
                  })}
                </Text>
              </View>
              <Pressable
                onPress={closeDepositModal}
                accessibilityRole="button"
                accessibilityLabel={t('common.close')}
                style={styles.modalIconBtn}
              >
                <X size={20} color={colors.textPrimary} />
              </Pressable>
            </View>

            <Text style={[styles.label, { color: colors.textSecondary }]}>
              {t('goals_qc.deposit_presets_label')}
            </Text>
            <View style={styles.presetChipsRow}>
              {depositPresets.map((preset) => {
                const selected = parsedDepositCents === preset.cents;
                const displayAmount = formatMoney(preset.amount, language);
                const chipA11yLabel = preset.hint
                  ? `${displayAmount} · ${preset.hint}`
                  : displayAmount;
                return (
                  <Pressable
                    key={preset.cents}
                    disabled={depositSubmitting}
                    onPress={() => setDepositAmountInput(formatAmountForInput(preset.amount))}
                    accessibilityRole="button"
                    accessibilityLabel={chipA11yLabel}
                    accessibilityState={{ selected, disabled: depositSubmitting }}
                    style={({ pressed }) => [
                      styles.presetChip,
                      {
                        backgroundColor: selected ? colors.brand : colors.surface,
                        borderColor: selected ? colors.brand : colors.border,
                        opacity: depositSubmitting ? 0.6 : pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.presetChipAmount,
                        { color: selected ? colors.brandOn : colors.textPrimary },
                      ]}
                    >
                      {displayAmount}
                    </Text>
                    {preset.hint && (
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.presetChipHint,
                          { color: selected ? colors.brandOn : colors.textSecondary },
                        ]}
                      >
                        {preset.hint}
                      </Text>
                    )}
                  </Pressable>
                );
              })}
            </View>

            <Text style={[styles.label, { color: colors.textSecondary }]}>
              {t('goals_qc.deposit_custom_label')}
            </Text>
            <TextInput
              value={depositAmountInput}
              onChangeText={setDepositAmountInput}
              editable={!depositSubmitting}
              secureTextEntry={hideBalances}
              keyboardType="decimal-pad"
              returnKeyType="done"
              onSubmitEditing={() => void handleDepositSubmit()}
              accessibilityLabel={t('goals_qc.deposit_custom_label')}
              placeholder={hideBalances ? MASKED_CURRENCY : t('goals_qc.deposit_custom_placeholder')}
              placeholderTextColor={colors.textMuted}
              style={[
                styles.input,
                styles.depositInput,
                { color: colors.textPrimary, borderColor: colors.border, backgroundColor: colors.surface },
              ]}
            />

            {!depositItem.goal.tagId && untaggedGoalsCount > 1 && (
              <View
                style={[
                  styles.sharedNoteBox,
                  { backgroundColor: colors.surface, borderColor: colors.border },
                ]}
              >
                <Text style={[styles.sharedNoteText, { color: colors.textSecondary }]}>
                  {interpolate(t('goals_qc.untagged_shared_note'), {
                    count: untaggedGoalsCount,
                  })}
                </Text>
              </View>
            )}

            <Pressable
              disabled={depositSubmitting}
              onPress={() => void handleDepositSubmit()}
              accessibilityRole="button"
              accessibilityState={{ disabled: depositSubmitting, busy: depositSubmitting }}
              style={({ pressed }) => [
                styles.saveBtn,
                {
                  backgroundColor: colors.brand,
                  opacity: depositSubmitting ? 0.6 : pressed ? 0.85 : 1,
                },
              ]}
            >
              <Text style={[styles.saveBtnText, { color: colors.brandOn }]}>
                {t('goals_qc.deposit_confirm_cta')}
              </Text>
            </Pressable>
          </ScrollView>
        )}
      </ResponsiveModal>
    </View>
  );
};

const styles = StyleSheet.create({
  sectionWrapper: { marginTop: 22 },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  sectionHeader: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 8,
    flexShrink: 0,
  },
  addBtnText: { fontSize: 12, fontWeight: '700' },
  emptyCard: {
    padding: 16,
    borderRadius: 16,
    gap: 2,
  },
  emptyTitle: { fontSize: 14, fontWeight: '700' },
  emptyBody: { fontSize: 12.5, lineHeight: 18 },
  goalsList: { gap: 0 },
  goalCard: {
    paddingVertical: 14,
    paddingHorizontal: 4,
    gap: 8,
  },
  goalMainPressable: {
    gap: 8,
  },
  goalTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  goalTitleBlock: {
    flex: 1,
    minWidth: 0,
  },
  goalName: { fontSize: 15, fontWeight: '700' },
  goalAmounts: { fontSize: 12.5, marginTop: 2, fontVariant: ['tabular-nums'] },
  percentCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 0,
  },
  milestoneBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  milestoneBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  percentText: { fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] },
  track: {
    position: 'relative',
    height: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  fill: { height: '100%', borderRadius: 999 },
  milestoneTick: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: 1.5,
    marginLeft: -0.75,
  },
  goalBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  goalMetaPressable: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  goalMetaText: { fontSize: 12, fontVariant: ['tabular-nums'] },
  goalTargetMetaText: { fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] },
  depositBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    minHeight: 36,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    flexShrink: 0,
  },
  depositBtnText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  modalScroll: {
    flexShrink: 1,
  },
  modalBody: {
    padding: 20,
    paddingBottom: 24,
    gap: 10,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
    gap: 8,
  },
  modalHeaderActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    flexShrink: 0,
  },
  modalIconBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  modalTitle: { fontSize: 17, fontWeight: '700' },
  modalTitleFlex: { flex: 1, minWidth: 0 },
  depositModalTitleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  depositProgressSub: {
    fontSize: 12.5,
    fontVariant: ['tabular-nums'],
  },
  label: { fontSize: 12, fontWeight: '700', marginTop: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  depositInput: {
    fontVariant: ['tabular-nums'],
  },
  presetChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  presetChip: {
    minHeight: 44,
    maxWidth: '100%',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  presetChipAmount: {
    fontSize: 13,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  presetChipHint: {
    fontSize: 11,
    fontWeight: '600',
    flexShrink: 0,
  },
  sharedNoteBox: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    marginTop: 2,
  },
  sharedNoteText: {
    fontSize: 12,
    lineHeight: 17,
  },
  tagChipsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 2,
  },
  tagChip: {
    minHeight: 38,
    justifyContent: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
  },
  tagChipText: { fontSize: 12, fontWeight: '600' },
  saveBtn: {
    marginTop: 12,
    minHeight: 46,
    paddingVertical: 13,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveBtnText: { fontSize: 15, fontWeight: '700' },
});
