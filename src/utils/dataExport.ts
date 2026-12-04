import type { Transaction, BudgetCategory, Tag, CreditCard } from '../db/db';
import { LOCAL_ONLY_CONFIG_KEYS } from '../services/sync';
import { toLocalNoonDate } from './dateKey';

export interface SheetingBackup {
  version: 1;
  exportedAt: string;
  transactions: Transaction[];
  budgetCategories: BudgetCategory[];
  tags: Tag[];
  tagKeywords: { id: string; tagId: string; keyword: string }[];
  dailyStatus: { date: string; isChecked: boolean }[];
  config: { key: string; value: string }[];
  creditCards?: CreditCard[];
}

export interface BackupSummary {
  exportedAt: string;
  transactions: number;
  budgetCategories: number;
  tags: number;
  creditCards: number;
  dailyStatus: number;
}

const VALID_TX_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

function isRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function stripSyncMeta<T>(items: T[]): T[] {
  return items.map((item) => {
    if (!isRecord(item)) return item;
    const { userId: _u, deletedAt: _d, ...rest } = item;
    return rest as T;
  });
}

export function serializeBackup(data: Omit<SheetingBackup, 'version' | 'exportedAt'>): string {
  const payload: SheetingBackup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    transactions: stripSyncMeta(data.transactions),
    budgetCategories: stripSyncMeta(data.budgetCategories),
    tags: stripSyncMeta(data.tags),
    tagKeywords: stripSyncMeta(data.tagKeywords),
    dailyStatus: stripSyncMeta(data.dailyStatus),
    config: stripSyncMeta(data.config.filter((c) => !LOCAL_ONLY_CONFIG_KEYS.has(c.key))),
    ...(data.creditCards ? { creditCards: stripSyncMeta(data.creditCards) } : {}),
  };
  return JSON.stringify(payload, null, 2);
}

function parseStrictNonNegativeNumber(val: unknown): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }
  return null;
}

function parseCardDay(val: unknown): number | null | 'invalid' {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return Number.isInteger(val) && val >= 1 && val <= 31 ? val : 'invalid';
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return 'invalid';
    const parsed = Number(trimmed);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= 31 ? parsed : 'invalid';
  }
  return 'invalid';
}

function validateTransactions(raw: unknown): Transaction[] {
  if (!Array.isArray(raw)) {
    throw new Error('Backup is missing transactions array.');
  }
  return raw.map((item) => {
    if (!isRecord(item)) {
      throw new Error('Backup contains an invalid transaction entry.');
    }
    const id = item.id;
    const amount = parseStrictNonNegativeNumber(item.amount);
    const type = item.type;
    const dateVal = item.date;
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('Backup transaction is missing a valid id.');
    }
    if (amount === null) {
      throw new Error(`Backup transaction "${id}" has an invalid amount.`);
    }
    if (typeof type !== 'string' || !VALID_TX_TYPES.has(type as Transaction['type'])) {
      throw new Error(`Backup transaction "${id}" has an unsupported type.`);
    }
    if (
      (typeof dateVal !== 'string' && !(dateVal instanceof Date)) ||
      Number.isNaN(toLocalNoonDate(dateVal).getTime())
    ) {
      throw new Error(`Backup transaction "${id}" has an invalid date.`);
    }
    return {
      ...(item as unknown as Transaction),
      amount,
    };
  });
}

function validateBudgetCategories(raw: unknown): BudgetCategory[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error('Backup budgetCategories must be an array.');
  }
  return raw.map((item) => {
    if (!isRecord(item)) {
      throw new Error('Backup contains an invalid budgetCategory entry.');
    }
    const monthlyAmount = parseStrictNonNegativeNumber(item.monthlyAmount);
    if (
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.name !== 'string' ||
      monthlyAmount === null
    ) {
      throw new Error('Backup contains an invalid budgetCategory entry.');
    }
    return {
      ...(item as unknown as BudgetCategory),
      monthlyAmount,
    };
  });
}

function validateTags(raw: unknown): Tag[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw new Error('Backup tags must be an array.');
  }
  for (const item of raw) {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.name !== 'string'
    ) {
      throw new Error('Backup contains an invalid tag entry.');
    }
  }
  return raw as Tag[];
}

function validateCreditCards(raw: unknown): CreditCard[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('Backup creditCards must be an array.');
  }
  return raw.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.id !== 'string' ||
      !item.id.trim() ||
      typeof item.name !== 'string'
    ) {
      throw new Error('Backup contains an invalid creditCard entry.');
    }
    const closingDay = parseCardDay(item.closingDay);
    const dueDay = parseCardDay(item.dueDay);
    if (closingDay === 'invalid' || dueDay === 'invalid') {
      throw new Error('Backup contains an invalid creditCard entry.');
    }
    return {
      ...(item as unknown as CreditCard),
      closingDay,
      dueDay,
    };
  });
}

export function parseBackup(raw: string): SheetingBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON backup format.');
  }

  if (!isRecord(parsed) || parsed.version !== 1) {
    throw new Error('Unsupported or invalid Prumo backup version.');
  }

  const transactions = validateTransactions(parsed.transactions);
  const budgetCategories = validateBudgetCategories(parsed.budgetCategories);
  const tags = validateTags(parsed.tags);
  const creditCards = validateCreditCards(parsed.creditCards);

  const tagKeywords = Array.isArray(parsed.tagKeywords)
    ? parsed.tagKeywords
        .filter(
          (kw): kw is { id: string; tagId: string; keyword: string } =>
            isRecord(kw) &&
            typeof kw.id === 'string' &&
            Boolean(kw.id.trim()) &&
            typeof kw.tagId === 'string' &&
            Boolean(kw.tagId.trim()) &&
            typeof kw.keyword === 'string' &&
            Boolean(kw.keyword.trim())
        )
        .map((kw) => ({
          id: kw.id.trim(),
          tagId: kw.tagId.trim(),
          keyword: kw.keyword.trim(),
        }))
    : [];

  const dailyStatus = Array.isArray(parsed.dailyStatus)
    ? parsed.dailyStatus.filter(
        (ds): ds is { date: string; isChecked: boolean } =>
          isRecord(ds) && typeof ds.date === 'string' && Boolean(ds.date.trim())
      )
    : [];

  const config = Array.isArray(parsed.config)
    ? parsed.config
        .filter(
          (c): c is { key: string; value: string } =>
            isRecord(c) &&
            typeof c.key === 'string' &&
            !LOCAL_ONLY_CONFIG_KEYS.has(c.key) &&
            typeof c.value === 'string'
        )
    : [];

  return {
    version: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    transactions,
    budgetCategories,
    tags,
    tagKeywords,
    dailyStatus,
    config,
    ...(creditCards !== undefined ? { creditCards } : {}),
  };
}

export function summarizeBackup(backup: SheetingBackup): BackupSummary {
  return {
    exportedAt: backup.exportedAt,
    transactions: backup.transactions.length,
    budgetCategories: backup.budgetCategories.length,
    tags: backup.tags.length,
    creditCards: backup.creditCards?.length ?? 0,
    dailyStatus: backup.dailyStatus.length,
  };
}

function escapeCsvField(value: string | number | boolean | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function transactionsToCsv(transactions: Transaction[], tags: Tag[]): string {
  const tagMap = new Map(tags.map((t) => [t.id, t.name]));
  const headers = [
    'id',
    'date',
    'type',
    'amount',
    'description',
    'tag',
    'isRecurring',
    'recurringFrequency',
    'cardId',
    'installmentIndex',
    'installmentTotal',
    'installmentGroupId',
  ];
  const rows = transactions.map((tx) => {
    const num = Number(tx.amount);
    const formattedAmount = Number.isFinite(num) ? num.toFixed(2) : '0.00';
    return [
      escapeCsvField(tx.id),
      escapeCsvField(typeof tx.date === 'string' ? tx.date : tx.date.toISOString()),
      escapeCsvField(tx.type),
      escapeCsvField(formattedAmount),
      escapeCsvField(tx.description || ''),
      escapeCsvField(tx.tagId ? (tagMap.get(tx.tagId) ?? '') : ''),
      escapeCsvField(tx.isRecurring ? 'true' : 'false'),
      escapeCsvField(tx.recurringFrequency || ''),
      escapeCsvField(tx.cardId ?? ''),
      escapeCsvField(tx.installmentIndex ?? ''),
      escapeCsvField(tx.installmentTotal ?? ''),
      escapeCsvField(tx.installmentGroupId ?? ''),
    ].join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}
