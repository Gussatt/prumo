import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  TextInput,
  ScrollView,
  LayoutAnimation,
} from 'react-native';
import { appAlert } from '../ui/AppAlertHost';
import { X, ChevronDown, Check } from 'lucide-react-native';
import { AnimatedChevron } from '../ui/Motion';
import { db, nowIso, setConfigValue, useConfigValue } from '../../db/db';
import type { Tag } from '../../db/db';
import { useAppTheme } from '../../styles/theme';
import { useLanguage } from '../../context/LanguageContext';
import { useAuth } from '../../context/AuthContext';
import { useFinanceData } from '../../context/FinanceDataContext';
import { usePrivacy } from '../../context/PrivacyContext';
import type { Language } from '../../context/translations';
import { ResponsiveModal } from '../ui/ResponsiveModal';
import { parseCreditLimitInput } from '../../utils/creditCardCycle';
import { interpolate } from '../../utils/interpolate';
import {
  TAG_BUDGETS_CONFIG_KEY,
  computeSuggestedTagBudgetCap,
  parseTagBudgetsConfig,
  serializeTagBudgetsConfig,
} from '../../utils/tagBudgets';
import {
  TAG_ICONS_CONFIG_KEY,
  TAG_ICON_IDS,
  isValidTagId,
  parseTagIconsConfig,
  resolveTagIconId,
  serializeTagIconsConfig,
  type TagIconId,
} from '../../utils/tagIcons';
import { TAG_ICON_COMPONENTS, TagIconBadge } from '../Ledger/TagIconBadge';
import * as Crypto from 'expo-crypto';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onSave: () => void;
  tag?: Tag;
  totalTagsCount?: number;
}

const TAG_COLORS = [
  { name: 'Ardósia', color: '#CBD5E1', darkColor: '#475569' },
  { name: 'Céu', color: '#BAE6FD', darkColor: '#0369A1' },
  { name: 'Âmbar', color: '#FDE68A', darkColor: '#92400E' },
  { name: 'Esmeralda', color: '#A7F3D0', darkColor: '#065F46' },
  { name: 'Coral', color: '#FECDD3', darkColor: '#9F1239' },
  { name: 'Índigo', color: '#C7D2FE', darkColor: '#3730A3' },
  { name: 'Lavanda', color: '#E9D5FF', darkColor: '#6B21A8' },
  { name: 'Areia', color: '#E7E5E4', darkColor: '#57534E' },
];

function formatBudgetCapForInput(value: number | undefined, language: Language): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '';
  const isWhole = Math.abs(value - Math.round(value)) < 1e-6;
  if (isWhole) return String(Math.round(value));
  const fixed = value.toFixed(2);
  return language === 'pt' ? fixed.replace('.', ',') : fixed;
}

const Toggle = ({ active, onChange }: { active: boolean; onChange: (val: boolean) => void }) => {
  const { colors } = useAppTheme();
  const { t } = useLanguage();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: active }}
      hitSlop={4}
      onPress={() => onChange(!active)}
      style={[
        styles.toggleContainer,
        { backgroundColor: colors.surface },
      ]}
    >
      <View style={[styles.toggleBtn, !active && { backgroundColor: colors.bg }]}>
        <Text
          style={{
            color: !active ? colors.textPrimary : colors.textSecondary,
            fontWeight: !active ? '700' : '400',
            fontSize: 13,
          }}
        >
          {t('tags.ignore')}
        </Text>
      </View>
      <View style={[styles.toggleBtn, active && { backgroundColor: colors.primary }]}>
        <Text
          style={{
            color: active ? colors.bg : colors.textSecondary,
            fontWeight: active ? '700' : '400',
            fontSize: 13,
          }}
        >
          {t('tags.calculate')}
        </Text>
      </View>
    </Pressable>
  );
};

export const TagEditorModal: React.FC<Props> = ({
  isOpen,
  onClose,
  onSave,
  tag,
  totalTagsCount = 0,
}) => {
  const { colors, isDark } = useAppTheme();
  const { language, t } = useLanguage();
  const { user } = useAuth();
  const { transactions } = useFinanceData();
  const { formatMoney } = usePrivacy();
  const rawBudgetsConfig = useConfigValue(TAG_BUDGETS_CONFIG_KEY, '{}');
  const budgetsByTagId = useMemo(
    () => parseTagBudgetsConfig(rawBudgetsConfig),
    [rawBudgetsConfig]
  );
  const rawIconsConfig = useConfigValue(TAG_ICONS_CONFIG_KEY, '{}');
  const iconsByTagId = useMemo(
    () => parseTagIconsConfig(rawIconsConfig),
    [rawIconsConfig]
  );

  const [name, setName] = useState(() => tag?.name || '');
  const [selectedColor, setSelectedColor] = useState(
    () => tag?.color || TAG_COLORS[3].color
  );
  const [isAdvancedOpen, setIsAdvancedOpen] = useState(false);

  const [calcSaldos, setCalcSaldos] = useState(() => tag?.calcSaldos ?? true);
  const [calcPerformance, setCalcPerformance] = useState(
    () => tag?.calcPerformance ?? true
  );
  const [calcEconomizado, setCalcEconomizado] = useState(
    () => tag?.calcEconomizado ?? true
  );
  const [calcCustoVida, setCalcCustoVida] = useState(() => tag?.calcCustoVida ?? true);
  const [calcDiarioMedio, setCalcDiarioMedio] = useState(
    () => tag?.calcDiarioMedio ?? true
  );
  const [keywords, setKeywords] = useState<string[]>([]);
  const [keywordInput, setKeywordInput] = useState('');

  const tagId = tag?.id;
  const budgetSuggestion = useMemo(
    () => (isOpen && tagId ? computeSuggestedTagBudgetCap({ tagId, transactions }) : null),
    [isOpen, tagId, transactions]
  );
  const savedCap =
    tagId && Object.prototype.hasOwnProperty.call(budgetsByTagId, tagId)
      ? budgetsByTagId[tagId]
      : undefined;
  const [monthlyCapDraft, setMonthlyCapDraft] = useState<string | null>(null);
  const monthlyCapInput =
    monthlyCapDraft !== null ? monthlyCapDraft : formatBudgetCapForInput(savedCap, language);
  const savedIconId = tagId ? resolveTagIconId(iconsByTagId, tagId) : null;
  const [selectedIconDraft, setSelectedIconDraft] = useState<TagIconId | null | undefined>(
    undefined
  );
  const selectedIconId = selectedIconDraft !== undefined ? selectedIconDraft : savedIconId;
  const savingRef = useRef(false);
  const [prevSession, setPrevSession] = useState<{
    isOpen: boolean;
    tagId: string | undefined;
  }>({
    isOpen,
    tagId,
  });

  if (isOpen !== prevSession.isOpen || tagId !== prevSession.tagId) {
    setPrevSession({ isOpen, tagId });
    if (isOpen) {
      setName(tag?.name || '');
      setSelectedColor(tag?.color || TAG_COLORS[3].color);
      setIsAdvancedOpen(false);
      setCalcSaldos(tag?.calcSaldos ?? true);
      setCalcPerformance(tag?.calcPerformance ?? true);
      setCalcEconomizado(tag?.calcEconomizado ?? true);
      setCalcCustoVida(tag?.calcCustoVida ?? true);
      setCalcDiarioMedio(tag?.calcDiarioMedio ?? true);
      setKeywords([]);
      setKeywordInput('');
      setMonthlyCapDraft(null);
      setSelectedIconDraft(undefined);
    }
  }

  useEffect(() => {
    if (!isOpen || !tagId) return;
    let cancelled = false;
    db.query<{ keyword: string }>(
      'SELECT keyword FROM tag_keywords WHERE tag_id = ? AND deleted_at IS NULL',
      [tagId]
    ).then((rows) => {
      if (!cancelled) {
        setKeywords(rows.map((r) => r.keyword));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, tagId]);

  const addKeyword = (text: string) => {
    const trimmed = text.trim().toLowerCase();
    if (!trimmed || keywords.includes(trimmed)) return;
    setKeywords((prev) => [...prev, trimmed]);
  };

  const removeKeyword = (keyword: string) => {
    setKeywords((prev) => prev.filter((k) => k !== keyword));
  };

  const handleSave = async () => {
    const cleanName = name.trim();
    if (!cleanName || savingRef.current) return;

    const shouldUpdateCap = monthlyCapDraft !== null;
    let parsedCap: number | null = null;
    if (shouldUpdateCap) {
      const trimmedCap = monthlyCapDraft.trim();
      if (trimmedCap.length > 0) {
        parsedCap = parseCreditLimitInput(trimmedCap);
        if (parsedCap == null || !Number.isSafeInteger(Math.round(parsedCap * 100))) {
          appAlert(t('common.error'), t('tag_budgets.invalid_cap'));
          return;
        }
      }
    }

    savingRef.current = true;
    try {
      const targetTagId = tag?.id ?? Crypto.randomUUID();
      const now = nowIso();

      await db.withTransactionAsync(async () => {
        if (tag) {
          await db.exec(
            `UPDATE tags SET name = ?, color = ?, calc_saldos = ?, calc_performance = ?,
                    calc_economizado = ?, calc_custo_vida = ?, calc_diario_medio = ?,
                    updated_at = ?, deleted_at = NULL
             WHERE id = ?`,
            [
              cleanName,
              selectedColor,
              calcSaldos,
              calcPerformance,
              calcEconomizado,
              calcCustoVida,
              calcDiarioMedio,
              now,
              tag.id,
            ]
          );
        } else {
          await db.exec(
            `INSERT INTO tags (id, name, color, calc_saldos, calc_performance, calc_economizado,
                             calc_custo_vida, calc_diario_medio, updated_at, deleted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
            [
              targetTagId,
              cleanName,
              selectedColor,
              calcSaldos,
              calcPerformance,
              calcEconomizado,
              calcCustoVida,
              calcDiarioMedio,
              now,
            ]
          );
        }

        const existing = await db.query<{ keyword: string }>(
          'SELECT keyword FROM tag_keywords WHERE tag_id = ? AND deleted_at IS NULL',
          [targetTagId]
        );
        const existingKeywords = existing.map((r) => r.keyword);
        const toDelete = existingKeywords.filter((k) => !keywords.includes(k));
        const toAdd = keywords.filter((k) => !existingKeywords.includes(k));

        for (const kw of toDelete) {
          await db.exec(
            'UPDATE tag_keywords SET deleted_at = ?, updated_at = ? WHERE tag_id = ? AND keyword = ?',
            [now, now, targetTagId, kw]
          );
        }
        for (const kw of toAdd) {
          await db.exec(
            'INSERT INTO tag_keywords (id, tag_id, keyword, updated_at, deleted_at) VALUES (?, ?, ?, ?, NULL)',
            [Crypto.randomUUID(), targetTagId, kw, now]
          );
        }

        if (shouldUpdateCap) {
          const cfgRows = await db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [TAG_BUDGETS_CONFIG_KEY]
          );
          const currentBudgets = parseTagBudgetsConfig(cfgRows[0]?.value);
          const hadCap = Object.prototype.hasOwnProperty.call(currentBudgets, targetTagId);
          if (parsedCap != null) {
            currentBudgets[targetTagId] = parsedCap;
            await setConfigValue(
              TAG_BUDGETS_CONFIG_KEY,
              serializeTagBudgetsConfig(currentBudgets),
              user?.id ?? null
            );
          } else if (hadCap) {
            delete currentBudgets[targetTagId];
            await setConfigValue(
              TAG_BUDGETS_CONFIG_KEY,
              serializeTagBudgetsConfig(currentBudgets),
              user?.id ?? null
            );
          }
        }

        if (selectedIconDraft !== undefined && isValidTagId(targetTagId)) {
          const iconRows = await db.query<{ value: string }>(
            'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
            [TAG_ICONS_CONFIG_KEY]
          );
          const currentIcons = parseTagIconsConfig(iconRows[0]?.value);
          const hadIcon = Object.prototype.hasOwnProperty.call(currentIcons, targetTagId);
          if (selectedIconDraft !== null) {
            currentIcons[targetTagId] = selectedIconDraft;
            await setConfigValue(
              TAG_ICONS_CONFIG_KEY,
              serializeTagIconsConfig(currentIcons),
              user?.id ?? null
            );
          } else if (hadIcon) {
            delete currentIcons[targetTagId];
            await setConfigValue(
              TAG_ICONS_CONFIG_KEY,
              serializeTagIconsConfig(currentIcons),
              user?.id ?? null
            );
          }
        }
      });

      onSave();
      onClose();
    } catch (error) {
      console.error('Failed to save tag:', error);
      appAlert(t('common.error'), t('tx.save_error'));
    } finally {
      savingRef.current = false;
    }
  };

  const handleDelete = () => {
    if (!tag) return;
    appAlert(t('common.confirm'), t('tags.delete_confirm'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: async () => {
          try {
            const now = nowIso();
            await db.withTransactionAsync(async () => {
              await db.exec(
                'UPDATE transactions SET tag_id = NULL, updated_at = ? WHERE tag_id = ?',
                [now, tag.id]
              );
              await db.exec(
                'UPDATE tag_keywords SET deleted_at = ?, updated_at = ? WHERE tag_id = ?',
                [now, now, tag.id]
              );
              await db.exec(
                'UPDATE tags SET deleted_at = ?, updated_at = ? WHERE id = ?',
                [now, now, tag.id]
              );
              const cfgRows = await db.query<{ value: string }>(
                'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
                [TAG_BUDGETS_CONFIG_KEY]
              );
              const currentBudgets = parseTagBudgetsConfig(cfgRows[0]?.value);
              if (Object.prototype.hasOwnProperty.call(currentBudgets, tag.id)) {
                delete currentBudgets[tag.id];
                await setConfigValue(
                  TAG_BUDGETS_CONFIG_KEY,
                  serializeTagBudgetsConfig(currentBudgets),
                  user?.id ?? null
                );
              }
              const iconRows = await db.query<{ value: string }>(
                'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
                [TAG_ICONS_CONFIG_KEY]
              );
              const currentIcons = parseTagIconsConfig(iconRows[0]?.value);
              if (Object.prototype.hasOwnProperty.call(currentIcons, tag.id)) {
                delete currentIcons[tag.id];
                await setConfigValue(
                  TAG_ICONS_CONFIG_KEY,
                  serializeTagIconsConfig(currentIcons),
                  user?.id ?? null
                );
              }
            });
            onSave();
            onClose();
          } catch (error) {
            console.error('Failed to delete tag:', error);
            appAlert(t('common.error'), t('tx.delete_error'));
          }
        },
      },
    ]);
  };

  return (
    <ResponsiveModal visible={isOpen} onClose={onClose} maxWidth={540} maxHeight="88%">
      <View style={[styles.header, { borderBottomColor: colors.border }]}>
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          {tag ? t('tags.edit') : t('tags.create')}
        </Text>
        <Pressable
          onPress={onClose}
          style={styles.closeBtn}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        >
          <X size={24} color={colors.textPrimary} />
        </Pressable>
      </View>

            <ScrollView style={styles.content} keyboardShouldPersistTaps="handled">
              <View style={styles.section}>
                <Text style={[styles.label, { color: colors.textSecondary }]}>
                  {t('tags.name')}
                </Text>
                <TextInput
                  value={name}
                  onChangeText={setName}
                  placeholder={t('tags.name_placeholder')}
                  placeholderTextColor={colors.textSecondary}
                  style={[
                    styles.input,
                    { color: colors.textPrimary, borderBottomColor: colors.border },
                  ]}
                />
              </View>

              <View style={styles.section}>
                <Text style={[styles.label, { color: colors.textSecondary }]}>
                  {t('tag_budgets.cap_label')}
                </Text>
                <TextInput
                  value={monthlyCapInput}
                  onChangeText={setMonthlyCapDraft}
                  keyboardType="decimal-pad"
                  placeholder={t('tag_budgets.cap_placeholder')}
                  placeholderTextColor={colors.textSecondary}
                  accessibilityLabel={t('tag_budgets.cap_label')}
                  accessibilityHint={t('tag_budgets.cap_hint')}
                  style={[
                    styles.input,
                    {
                      color: colors.textPrimary,
                      borderBottomColor: colors.border,
                      fontVariant: ['tabular-nums'],
                    },
                  ]}
                />
                {budgetSuggestion && (
                  <View
                    style={[
                      styles.suggestionRow,
                      { backgroundColor: colors.surface },
                    ]}
                  >
                    <Text
                      style={[
                        styles.suggestionMeta,
                        { color: colors.textSecondary },
                      ]}
                    >
                      {interpolate(t('tag_budgets.suggested_meta'), {
                        avg: formatMoney(budgetSuggestion.monthlyAverage, language),
                        months: String(budgetSuggestion.monthsWithSpend),
                      })}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={interpolate(t('tag_budgets.use_suggested'), {
                        cap: formatMoney(budgetSuggestion.suggestedCap, language),
                      })}
                      hitSlop={4}
                      onPress={() =>
                        setMonthlyCapDraft(
                          formatBudgetCapForInput(budgetSuggestion.suggestedCap, language)
                        )
                      }
                      style={({ pressed }) => [
                        styles.suggestionBtn,
                        {
                          backgroundColor: colors.brandSoft,
                          opacity: pressed ? 0.72 : 1,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.suggestionBtnText,
                          { color: colors.brandText },
                        ]}
                      >
                        {interpolate(t('tag_budgets.use_suggested'), {
                          cap: formatMoney(budgetSuggestion.suggestedCap, language),
                        })}
                      </Text>
                    </Pressable>
                  </View>
                )}
                <Text style={[styles.capHint, { color: colors.textMuted }]}>
                  {t('tag_budgets.cap_hint')}
                </Text>
              </View>

              <View style={styles.section}>
                <Text style={[styles.labelBold, { color: colors.textPrimary }]}>
                  {t('tags.bg_color')}
                </Text>
                <View style={styles.colorGrid}>
                  {TAG_COLORS.map((c) => (
                    <Pressable
                      key={c.color}
                      onPress={() => setSelectedColor(c.color)}
                      style={[
                        styles.colorBtn,
                        {
                          backgroundColor: isDark ? c.darkColor : c.color,
                          borderWidth: 2,
                          borderColor: selectedColor === c.color ? colors.textPrimary : 'transparent',
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.colorName,
                          { color: colors.textPrimary },
                        ]}
                      >
                        {c.name}
                      </Text>
                      {selectedColor === c.color && (
                        <Check size={18} color={colors.textPrimary} />
                      )}
                    </Pressable>
                  ))}
                </View>
              </View>

              <View style={styles.section}>
                <View style={styles.iconHeaderRow}>
                  <View style={styles.iconHeaderLeft}>
                    <TagIconBadge color={selectedColor} iconId={selectedIconId} size={26} />
                    <Text style={[styles.iconSectionLabel, { color: colors.textPrimary }]}>
                      {t('tagIcon.section_label')}
                    </Text>
                  </View>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('tagIcon.none')}
                    accessibilityState={{ selected: selectedIconId === null }}
                    onPress={() => setSelectedIconDraft(null)}
                    hitSlop={4}
                    style={({ pressed }) => [
                      styles.iconClearBtn,
                      {
                        backgroundColor:
                          selectedIconId === null ? colors.brandSoft : colors.surface,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.iconClearText,
                        {
                          color:
                            selectedIconId === null ? colors.brandText : colors.textSecondary,
                        },
                      ]}
                    >
                      {t('tagIcon.none')}
                    </Text>
                  </Pressable>
                </View>

                <View style={styles.iconGrid}>
                  {TAG_ICON_IDS.map((iconId) => {
                    const IconComponent = TAG_ICON_COMPONENTS[iconId];
                    const isSelected = selectedIconId === iconId;
                    return (
                      <Pressable
                        key={iconId}
                        accessibilityRole="button"
                        accessibilityLabel={t(`tagIcon.${iconId}`)}
                        accessibilityState={{ selected: isSelected }}
                        onPress={() => setSelectedIconDraft(isSelected ? null : iconId)}
                        style={({ pressed }) => [
                          styles.iconCell,
                          {
                            backgroundColor: isSelected ? colors.brandSoft : colors.surface,
                            opacity: pressed ? 0.72 : 1,
                          },
                        ]}
                      >
                        <IconComponent
                          size={20}
                          color={isSelected ? colors.brandText : colors.textSecondary}
                          strokeWidth={isSelected ? 2.25 : 1.9}
                        />
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              <View style={styles.section}>
                <Text style={[styles.labelBold, { color: colors.textPrimary }]}>
                  {t('tags.keywords')}
                </Text>
                <Text style={[styles.label, { color: colors.textSecondary, marginBottom: 12 }]}>
                  {t('tags.keywords_desc')}
                </Text>
                <View style={styles.keywordInputRow}>
                  <TextInput
                    value={keywordInput}
                    onChangeText={setKeywordInput}
                    placeholder={t('tags.keywords_placeholder')}
                    placeholderTextColor={colors.textSecondary}
                    style={[
                      styles.input,
                      { color: colors.textPrimary, borderBottomColor: colors.border, flex: 1 },
                    ]}
                    onSubmitEditing={() => {
                      addKeyword(keywordInput);
                      setKeywordInput('');
                    }}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('tags.keywords')}
                    hitSlop={4}
                    onPress={() => {
                      addKeyword(keywordInput);
                      setKeywordInput('');
                    }}
                    style={[styles.addKeywordBtn, { backgroundColor: colors.surface }]}
                  >
                    <Text style={[styles.addKeywordText, { color: colors.textPrimary }]}>+</Text>
                  </Pressable>
                </View>
                {keywords.length > 0 && (
                  <View style={styles.chipsRow}>
                    {keywords.map((kw) => (
                      <View
                        key={kw}
                        style={[
                          styles.chip,
                          { backgroundColor: colors.surface },
                        ]}
                      >
                        <Text style={[styles.chipText, { color: colors.textPrimary }]}>{kw}</Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`${t('common.delete')} ${kw}`}
                          onPress={() => removeKeyword(kw)}
                          style={styles.chipX}
                          hitSlop={13}
                        >
                          <X size={14} color={colors.textSecondary} />
                        </Pressable>
                      </View>
                    ))}
                  </View>
                )}
              </View>

              <View style={[styles.advancedSection, { borderTopColor: colors.border }]}>
                <Pressable
                  onPress={() => {
                    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
                    setIsAdvancedOpen(!isAdvancedOpen);
                  }}
                  style={styles.advancedHeader}
                >
                  <View style={styles.advancedTextCol}>
                    <Text style={[styles.advancedTitle, { color: colors.textPrimary }]}>
                      {t('tags.advanced')}
                    </Text>
                    <Text style={[styles.advancedDesc, { color: colors.textSecondary }]}>
                      {t('tags.advanced_desc')}
                    </Text>
                  </View>
                  <AnimatedChevron expanded={isAdvancedOpen}>
                    <ChevronDown size={24} color={colors.textPrimary} />
                  </AnimatedChevron>
                </Pressable>

                {isAdvancedOpen && (
                  <View style={styles.togglesList}>
                    <View style={styles.toggleRow}>
                      <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
                        {t('tabs.ledger')}
                      </Text>
                      <Toggle active={calcSaldos} onChange={setCalcSaldos} />
                    </View>
                    <View style={styles.toggleRow}>
                      <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
                        {t('perf.performance')}
                      </Text>
                      <Toggle active={calcPerformance} onChange={setCalcPerformance} />
                    </View>
                    <View style={styles.toggleRow}>
                      <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
                        {t('perf.saved')}
                      </Text>
                      <Toggle active={calcEconomizado} onChange={setCalcEconomizado} />
                    </View>
                    <View style={styles.toggleRow}>
                      <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
                        {t('perf.cost_of_living')}
                      </Text>
                      <Toggle active={calcCustoVida} onChange={setCalcCustoVida} />
                    </View>
                    <View style={styles.toggleRow}>
                      <Text style={[styles.toggleLabel, { color: colors.textPrimary }]}>
                        {t('perf.avg_daily')}
                      </Text>
                      <Toggle active={calcDiarioMedio} onChange={setCalcDiarioMedio} />
                    </View>
                  </View>
                )}
              </View>
            </ScrollView>

            <View style={[styles.footer, { borderTopColor: colors.border }]}>
              <Pressable
                onPress={handleSave}
                disabled={!name.trim()}
                style={[
                  styles.saveBtn,
                  {
                    backgroundColor: name.trim() ? colors.textPrimary : colors.surface,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.saveText,
                    { color: name.trim() ? colors.bg : colors.textSecondary },
                  ]}
                >
                  {tag ? t('tags.save') : t('tags.create_btn')}
                </Text>
              </Pressable>
              {tag && (
                <Pressable
                  onPress={handleDelete}
                  style={[styles.deleteBtn, { backgroundColor: colors.surface }]}
                >
                  <Text style={[styles.deleteText, { color: isDark ? colors.redDark : colors.red }]}>
                    {t('common.delete')}
                  </Text>
                </Pressable>
              )}
              <Text
                style={{
                  textAlign: 'center',
                  fontSize: 12,
                  color: colors.textMuted,
                  marginTop: 10,
                  fontVariant: ['tabular-nums'],
                }}
              >
                {interpolate(t('tag_budgets.slots_available'), {
                  count: String(Math.max(0, 100 - totalTagsCount)),
                })}
              </Text>
            </View>
    </ResponsiveModal>
  );
};

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 20,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 18, fontWeight: '700' },
  closeBtn: {
    width: 44,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: { padding: 24 },
  section: { marginBottom: 24 },
  label: { fontSize: 14, marginBottom: 8 },
  input: { fontSize: 16, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  suggestionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginTop: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  suggestionMeta: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    flexShrink: 1,
  },
  suggestionBtn: {
    minHeight: 36,
    maxWidth: '100%',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  suggestionBtnText: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  capHint: { fontSize: 12, marginTop: 6, lineHeight: 17 },
  keywordInputRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  addKeywordBtn: {
    width: 44,
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addKeywordText: { fontSize: 22, fontWeight: '400' },
  chipsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 16 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  chipText: { fontSize: 14, fontWeight: '500' },
  chipX: { padding: 2 },
  labelBold: { fontWeight: '700', fontSize: 15, marginBottom: 16 },
  colorGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  colorBtn: {
    height: 48,
    flexBasis: '45%',
    flexGrow: 1,
    borderRadius: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
  },
  colorName: { fontSize: 15, fontWeight: '600' },
  iconHeaderRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginBottom: 14,
  },
  iconHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexShrink: 1,
    minWidth: 0,
  },
  iconSectionLabel: { fontWeight: '700', fontSize: 15, flexShrink: 1 },
  iconClearBtn: {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconClearText: { fontSize: 13, fontWeight: '600' },
  iconGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  iconCell: {
    width: 44,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  advancedSection: {
    marginTop: 20,
    paddingTop: 20,
    paddingBottom: 32,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  advancedHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  advancedTextCol: { flex: 1, gap: 4, paddingRight: 16 },
  advancedTitle: { fontWeight: '700', fontSize: 15 },
  advancedDesc: { fontSize: 14 },
  togglesList: { gap: 16, marginTop: 20 },
  toggleRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  toggleLabel: { flex: 1, minWidth: 0, fontWeight: '500', fontSize: 16 },
  toggleContainer: {
    flexDirection: 'row',
    borderRadius: 8,
    padding: 4,
    width: 148,
  },
  toggleBtn: { flex: 1, paddingVertical: 6, alignItems: 'center', borderRadius: 6 },
  footer: { padding: 20, borderTopWidth: StyleSheet.hairlineWidth },
  saveBtn: { width: '100%', padding: 16, borderRadius: 8, alignItems: 'center' },
  saveText: { fontSize: 15, fontWeight: '700' },
  deleteBtn: {
    width: '100%',
    padding: 14,
    marginTop: 12,
    borderRadius: 8,
    alignItems: 'center',
  },
  deleteText: { fontSize: 15, fontWeight: '700' },
});
