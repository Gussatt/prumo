import { useCallback, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import type { CreditCard, Tag, Transaction } from '../../db/db';
import type { InstallmentSubmission } from '../../hooks/useTransaction';
import { findMatchingTagId } from '../../utils/autoTag';
import { parseDateKey, toLocalNoonDate } from '../../utils/dateKey';
import {
  calculateInstallmentPreview,
  type InstallmentAmountMode,
  type InstallmentEditScope,
  type InstallmentPreview,
} from '../../utils/installments';
import { interpolate } from '../../utils/interpolate';
import type { TransactionPreset } from '../../utils/recentPresets';
import { appAlert } from '../ui/AppAlertHost';

export type TransactionType = Transaction['type'];
export type RecurringFrequency = NonNullable<Transaction['recurringFrequency']>;
export type RepeatKind = 'none' | 'installment' | RecurringFrequency;
export type InstallmentEligibility = 'all_types' | 'expense_or_credit';

const LAST_TX_TYPE_STORAGE_KEY = '@prumo_last_tx_type';
let lastUsedTransactionTypeMemory: TransactionType = 'daily';

function isTransactionType(value: unknown): value is TransactionType {
  return (
    value === 'income' ||
    value === 'expense' ||
    value === 'daily' ||
    value === 'savings' ||
    value === 'credit'
  );
}

export function getLastUsedTransactionType(): TransactionType {
  if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      const stored = globalThis.localStorage.getItem(LAST_TX_TYPE_STORAGE_KEY);
      if (isTransactionType(stored)) {
        lastUsedTransactionTypeMemory = stored;
        return stored;
      }
    } catch {
      // ignore storage errors
    }
  }
  return lastUsedTransactionTypeMemory;
}

export function saveLastUsedTransactionType(type: TransactionType): void {
  lastUsedTransactionTypeMemory = type;
  if (Platform.OS === 'web' && typeof globalThis !== 'undefined' && 'localStorage' in globalThis) {
    try {
      globalThis.localStorage.setItem(LAST_TX_TYPE_STORAGE_KEY, type);
    } catch {
      // ignore storage errors
    }
  }
}

export function parseAmountDigits(raw: string): number {
  const digits = raw.replace(/\D/g, '');
  return parseInt(digits || '0', 10) / 100;
}

export function normalizeRecurringFrequency(
  freq?: Transaction['recurringFrequency'],
): RecurringFrequency {
  if (freq === 'yearly' || freq === 'weekly' || freq === 'daily') {
    return freq;
  }
  return 'monthly';
}

export function promptInstallmentEditScope(params: {
  initialData: Partial<Transaction>;
  t: (key: string) => string;
  onSelectScope: (scope: InstallmentEditScope) => void;
}): void {
  const { initialData, t, onSelectScope } = params;
  const promptMsg = interpolate(t('installment.edit_prompt'), {
    index: initialData.installmentIndex ?? 1,
    total: initialData.installmentTotal ?? 1,
  });

  appAlert(t('installment.edit_title'), promptMsg, [
    {
      text: t('installment.edit_single'),
      onPress: () => onSelectScope('single'),
    },
    {
      text: t('installment.edit_future'),
      onPress: () => onSelectScope('future'),
    },
    {
      text: t('installment.edit_all'),
      onPress: () => onSelectScope('all'),
    },
    { text: t('common.cancel'), style: 'cancel' },
  ]);
}

interface DerivedFormSnapshot {
  amount: number;
  type: TransactionType;
  description: string;
  pickerDate: Date;
  tagId: string;
  cardId: string;
  isRecurring: boolean;
  recurringFrequency: RecurringFrequency;
  recurringIndefinite: boolean;
  recurringCount: number;
  isInstallment: boolean;
  installmentCount: number;
  installmentMode: InstallmentAmountMode;
}

function deriveFormSnapshot(params: {
  resolvedEditId?: string;
  matchingEditData?: Partial<Transaction>;
  initialData?: Partial<Transaction>;
  defaultType?: TransactionType;
  defaultDateKey?: string;
}): DerivedFormSnapshot {
  const { resolvedEditId, matchingEditData, initialData, defaultType, defaultDateKey } = params;

  if (resolvedEditId && matchingEditData) {
    return {
      amount: Number(matchingEditData.amount) || 0,
      type: (matchingEditData.type as TransactionType) || 'expense',
      description: matchingEditData.description || '',
      pickerDate: matchingEditData.date
        ? toLocalNoonDate(matchingEditData.date)
        : toLocalNoonDate(new Date()),
      tagId: matchingEditData.tagId || '',
      cardId: matchingEditData.cardId || '',
      isRecurring: Boolean(matchingEditData.isRecurring),
      recurringFrequency: normalizeRecurringFrequency(matchingEditData.recurringFrequency),
      recurringIndefinite: matchingEditData.recurringIndefinite !== false,
      recurringCount: matchingEditData.recurringCount || 2,
      isInstallment: false,
      installmentCount: 2,
      installmentMode: 'total',
    };
  }

  const seed = resolvedEditId ? undefined : initialData;
  const fallbackDate = defaultDateKey
    ? parseDateKey(defaultDateKey)
    : seed?.date
      ? toLocalNoonDate(seed.date)
      : toLocalNoonDate(new Date());

  return {
    amount: Number(seed?.amount) || 0,
    type: defaultType ?? (seed?.type as TransactionType) ?? 'expense',
    description: seed?.description ?? '',
    pickerDate: fallbackDate,
    tagId: seed?.tagId ?? '',
    cardId: seed?.cardId || '',
    isRecurring: Boolean(seed?.isRecurring),
    recurringFrequency: normalizeRecurringFrequency(seed?.recurringFrequency),
    recurringIndefinite: seed?.recurringIndefinite !== false,
    recurringCount: seed?.recurringCount || 2,
    isInstallment: false,
    installmentCount: 2,
    installmentMode: 'total',
  };
}

export interface UseTransactionFormStateOptions {
  active?: boolean;
  editId?: string;
  initialData?: Partial<Transaction>;
  defaultType?: TransactionType;
  defaultDateKey?: string;
  installmentEligibility?: InstallmentEligibility;
  trimDescription?: boolean;
  tags: Tag[];
  tagKeywords?: { tagId: string; keyword: string }[];
  cards: CreditCard[];
  t: (key: string) => string;
}

export interface UseTransactionFormStateReturn {
  isEditing: boolean;
  amount: number;
  setAmount: React.Dispatch<React.SetStateAction<number>>;
  isAmountValid: boolean;
  handleAmountChange: (raw: string) => void;
  type: TransactionType;
  setType: React.Dispatch<React.SetStateAction<TransactionType>>;
  description: string;
  setDescription: React.Dispatch<React.SetStateAction<string>>;
  pickerDate: Date;
  setPickerDate: React.Dispatch<React.SetStateAction<Date>>;
  tagId: string;
  setTagId: React.Dispatch<React.SetStateAction<string>>;
  selectedTag: Tag | undefined;
  autoMatchedTag: Tag | undefined;
  cardId: string;
  setCardId: React.Dispatch<React.SetStateAction<string>>;
  selectedCard: CreditCard | undefined;
  isRecurring: boolean;
  setIsRecurring: React.Dispatch<React.SetStateAction<boolean>>;
  recurringFrequency: RecurringFrequency;
  setRecurringFrequency: React.Dispatch<React.SetStateAction<RecurringFrequency>>;
  recurringIndefinite: boolean;
  setRecurringIndefinite: React.Dispatch<React.SetStateAction<boolean>>;
  recurringCount: number;
  setRecurringCount: React.Dispatch<React.SetStateAction<number>>;
  canUseInstallments: boolean;
  isInstallment: boolean;
  setIsInstallment: React.Dispatch<React.SetStateAction<boolean>>;
  installmentCount: number;
  setInstallmentCount: React.Dispatch<React.SetStateAction<number>>;
  installmentMode: InstallmentAmountMode;
  setInstallmentMode: React.Dispatch<React.SetStateAction<InstallmentAmountMode>>;
  installmentPreview: InstallmentPreview;
  repeatKind: RepeatKind;
  setRepeatKind: (kind: RepeatKind) => void;
  applyPreset: (preset: TransactionPreset) => void;
  submitForm: (
    onValidSubmit: (
      payload: Partial<Transaction>,
      installments?: InstallmentSubmission,
      editScope?: InstallmentEditScope,
    ) => void | Promise<void>,
  ) => void;
}

export function useTransactionFormState(
  options: UseTransactionFormStateOptions,
): UseTransactionFormStateReturn {
  const {
    active = true,
    editId,
    initialData,
    defaultType,
    defaultDateKey,
    installmentEligibility = 'expense_or_credit',
    trimDescription = false,
    tags,
    tagKeywords,
    cards,
    t,
  } = options;

  const resolvedEditId = editId ?? initialData?.id;
  const isEditing = Boolean(resolvedEditId);
  const matchingEditData =
    resolvedEditId && initialData && (!initialData.id || initialData.id === resolvedEditId)
      ? initialData
      : undefined;
  const seedData = resolvedEditId ? undefined : initialData;

  const initialSnapshot = deriveFormSnapshot({
    resolvedEditId,
    matchingEditData,
    initialData,
    defaultType,
    defaultDateKey,
  });

  const [amount, setAmount] = useState<number>(initialSnapshot.amount);
  const [type, setType] = useState<TransactionType>(initialSnapshot.type);
  const [description, setDescription] = useState<string>(initialSnapshot.description);
  const [pickerDate, setPickerDate] = useState<Date>(initialSnapshot.pickerDate);
  const [tagId, setTagId] = useState<string>(initialSnapshot.tagId);
  const [cardId, setCardId] = useState<string>(initialSnapshot.cardId);

  const [isRecurring, setIsRecurring] = useState<boolean>(initialSnapshot.isRecurring);
  const [recurringFrequency, setRecurringFrequency] = useState<RecurringFrequency>(
    initialSnapshot.recurringFrequency,
  );
  const [recurringIndefinite, setRecurringIndefinite] = useState<boolean>(
    initialSnapshot.recurringIndefinite,
  );
  const [recurringCount, setRecurringCount] = useState<number>(initialSnapshot.recurringCount);

  const [isInstallment, setIsInstallment] = useState<boolean>(initialSnapshot.isInstallment);
  const [installmentCount, setInstallmentCount] = useState<number>(
    initialSnapshot.installmentCount,
  );
  const [installmentMode, setInstallmentMode] = useState<InstallmentAmountMode>(
    initialSnapshot.installmentMode,
  );

  const [prevSync, setPrevSync] = useState({
    active,
    resolvedEditId,
    matchingEditData,
    seedData,
    defaultType,
    defaultDateKey,
  });

  if (
    active !== prevSync.active ||
    resolvedEditId !== prevSync.resolvedEditId ||
    matchingEditData !== prevSync.matchingEditData ||
    seedData !== prevSync.seedData ||
    defaultType !== prevSync.defaultType ||
    defaultDateKey !== prevSync.defaultDateKey
  ) {
    setPrevSync({
      active,
      resolvedEditId,
      matchingEditData,
      seedData,
      defaultType,
      defaultDateKey,
    });

    if (active && (!resolvedEditId || matchingEditData)) {
      const next = deriveFormSnapshot({
        resolvedEditId,
        matchingEditData,
        initialData,
        defaultType,
        defaultDateKey,
      });
      setAmount(next.amount);
      setType(next.type);
      setDescription(next.description);
      setPickerDate(next.pickerDate);
      setTagId(next.tagId);
      setCardId(next.cardId);
      setIsRecurring(next.isRecurring);
      setRecurringFrequency(next.recurringFrequency);
      setRecurringIndefinite(next.recurringIndefinite);
      setRecurringCount(next.recurringCount);
      setIsInstallment(next.isInstallment);
      setInstallmentCount(next.installmentCount);
      setInstallmentMode(next.installmentMode);
    }
  }

  const canUseInstallments =
    !isEditing &&
    (installmentEligibility === 'all_types' || type === 'credit' || type === 'expense');

  if (!canUseInstallments && isInstallment) {
    setIsInstallment(false);
  }

  const installmentPreview = useMemo(
    () => calculateInstallmentPreview(amount, installmentCount, installmentMode),
    [amount, installmentCount, installmentMode],
  );

  const selectedTag = useMemo(
    () => (tagId ? tags.find((tg) => tg.id === tagId) : undefined),
    [tags, tagId],
  );

  const autoMatchedTag = useMemo(() => {
    if (isEditing || tagId || !description.trim() || !tagKeywords || tagKeywords.length === 0) {
      return undefined;
    }
    const matchedId = findMatchingTagId(description, tagKeywords);
    if (!matchedId) return undefined;
    return tags.find((tg) => tg.id === matchedId);
  }, [isEditing, tagId, description, tagKeywords, tags]);

  const selectedCard = useMemo(
    () => (cardId ? cards.find((c) => c.id === cardId) : undefined),
    [cards, cardId],
  );

  const repeatKind: RepeatKind =
    canUseInstallments && isInstallment
      ? 'installment'
      : isRecurring
        ? recurringFrequency
        : 'none';

  const setRepeatKind = useCallback(
    (kind: RepeatKind) => {
      if (kind === 'none') {
        setIsInstallment(false);
        setIsRecurring(false);
        return;
      }
      if (kind === 'installment') {
        if (!canUseInstallments) return;
        setIsInstallment(true);
        setIsRecurring(false);
        return;
      }
      setIsInstallment(false);
      setIsRecurring(true);
      setRecurringFrequency(kind);
    },
    [canUseInstallments],
  );

  const handleAmountChange = useCallback((raw: string) => {
    setAmount(parseAmountDigits(raw));
  }, []);

  const applyPreset = useCallback((preset: TransactionPreset) => {
    setAmount(preset.amount);
    setType(preset.type);
    setDescription(preset.description);
    setTagId(preset.tagId || '');
    setCardId(preset.type === 'credit' ? preset.cardId || '' : '');
  }, []);

  const submitForm = useCallback(
    (
      onValidSubmit: (
        payload: Partial<Transaction>,
        installments?: InstallmentSubmission,
        editScope?: InstallmentEditScope,
      ) => void | Promise<void>,
    ) => {
      if (!amount || amount <= 0) {
        appAlert(t('common.error'), t('tx.amount_required'));
        return;
      }

      const effectiveInstallments: InstallmentSubmission | undefined =
        canUseInstallments && isInstallment
          ? { count: installmentCount, mode: installmentMode }
          : undefined;

      const effectiveIsRecurring =
        !initialData?.installmentGroupId && !effectiveInstallments && isRecurring;

      const payload: Partial<Transaction> = {
        ...(initialData?.id ? initialData : undefined),
        amount,
        type,
        description: trimDescription ? description.trim() : description,
        date: pickerDate.toISOString(),
        tagId: tagId || '',
        cardId: type === 'credit' ? cardId || null : null,
        isRecurring: effectiveIsRecurring,
        recurringFrequency: effectiveIsRecurring ? recurringFrequency : undefined,
        recurringIndefinite: effectiveIsRecurring ? recurringIndefinite : true,
        recurringCount:
          effectiveIsRecurring && !recurringIndefinite ? recurringCount : undefined,
      };

      if (isEditing && initialData?.installmentGroupId) {
        promptInstallmentEditScope({
          initialData,
          t,
          onSelectScope: (scope) => {
            void onValidSubmit(payload, undefined, scope);
          },
        });
        return;
      }

      if (!resolvedEditId) {
        saveLastUsedTransactionType(type);
      }

      void onValidSubmit(payload, effectiveInstallments);
    },
    [
      amount,
      t,
      canUseInstallments,
      isInstallment,
      installmentCount,
      installmentMode,
      initialData,
      isRecurring,
      trimDescription,
      description,
      type,
      pickerDate,
      tagId,
      cardId,
      recurringFrequency,
      recurringIndefinite,
      recurringCount,
      isEditing,
      resolvedEditId,
    ],
  );

  return {
    isEditing,
    amount,
    setAmount,
    isAmountValid: amount > 0,
    handleAmountChange,
    type,
    setType,
    description,
    setDescription,
    pickerDate,
    setPickerDate,
    tagId,
    setTagId,
    selectedTag,
    autoMatchedTag,
    cardId,
    setCardId,
    selectedCard,
    isRecurring,
    setIsRecurring,
    recurringFrequency,
    setRecurringFrequency,
    recurringIndefinite,
    setRecurringIndefinite,
    recurringCount,
    setRecurringCount,
    canUseInstallments,
    isInstallment,
    setIsInstallment,
    installmentCount,
    setInstallmentCount,
    installmentMode,
    setInstallmentMode,
    installmentPreview,
    repeatKind,
    setRepeatKind,
    applyPreset,
    submitForm,
  };
}
