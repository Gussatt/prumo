import type { Transaction, BudgetCategory, Tag, CreditCard } from '../db/db';
import { LOCAL_ONLY_CONFIG_KEYS } from '../services/sync';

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

function stripSyncMeta<T extends Record<string, unknown>>(items: T[]): T[] {
  return items.map((item) => {
    const { userId: _u, deletedAt: _d, ...rest } = item;
    return rest as T;
  });
}

export function serializeBackup(data: Omit<SheetingBackup, 'version' | 'exportedAt'>): string {
  const payload: SheetingBackup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    transactions: stripSyncMeta(data.transactions as unknown as Record<string, unknown>[]) as unknown as Transaction[],
    budgetCategories: stripSyncMeta(data.budgetCategories as unknown as Record<string, unknown>[]) as unknown as BudgetCategory[],
    tags: stripSyncMeta(data.tags as unknown as Record<string, unknown>[]) as unknown as Tag[],
    tagKeywords: stripSyncMeta(data.tagKeywords as unknown as Record<string, unknown>[]) as unknown as SheetingBackup['tagKeywords'],
    dailyStatus: stripSyncMeta(data.dailyStatus as unknown as Record<string, unknown>[]) as unknown as SheetingBackup['dailyStatus'],
    config: stripSyncMeta(
      data.config.filter((c) => !LOCAL_ONLY_CONFIG_KEYS.has(c.key)) as unknown as Record<string, unknown>[]
    ) as unknown as SheetingBackup['config'],
    ...(data.creditCards
      ? {
          creditCards: stripSyncMeta(
            data.creditCards as unknown as Record<string, unknown>[]
          ) as unknown as CreditCard[],
        }
      : {}),
  };
  return JSON.stringify(payload, null, 2);
}

function validateCreditCards(raw: unknown): CreditCard[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw new Error('Backup creditCards must be an array.');
  }
  for (const item of raw) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof (item as Record<string, unknown>).id !== 'string' ||
      !(item as Record<string, unknown>).id ||
      typeof (item as Record<string, unknown>).name !== 'string'
    ) {
      throw new Error('Backup contains an invalid creditCard entry.');
    }
  }
  return raw as CreditCard[];
}

export function parseBackup(raw: string): SheetingBackup {
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON backup format.');
  }

  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
    throw new Error('Unsupported or invalid Prumo backup version.');
  }
  if (!Array.isArray(parsed.transactions)) {
    throw new Error('Backup is missing transactions array.');
  }

  const creditCards = validateCreditCards(parsed.creditCards);

  return {
    version: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    transactions: parsed.transactions,
    budgetCategories: Array.isArray(parsed.budgetCategories) ? parsed.budgetCategories : [],
    tags: Array.isArray(parsed.tags) ? parsed.tags : [],
    tagKeywords: Array.isArray(parsed.tagKeywords) ? parsed.tagKeywords : [],
    dailyStatus: Array.isArray(parsed.dailyStatus) ? parsed.dailyStatus : [],
    config: Array.isArray(parsed.config) ? parsed.config : [],
    ...(creditCards !== undefined ? { creditCards } : {}),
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
  const tagMap = new Map(tags.map(t => [t.id, t.name]));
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
  const rows = transactions.map(tx => {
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
