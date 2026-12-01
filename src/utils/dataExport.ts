import type { Transaction, BudgetCategory, Tag } from '../db/db';

export interface SheetingBackup {
  version: 1;
  exportedAt: string;
  transactions: Transaction[];
  budgetCategories: BudgetCategory[];
  tags: Tag[];
  tagKeywords: { id: string; tagId: string; keyword: string }[];
  dailyStatus: { date: string; isChecked: boolean }[];
  config: { key: string; value: string }[];
}

export function serializeBackup(data: Omit<SheetingBackup, 'version' | 'exportedAt'>): string {
  const payload: SheetingBackup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    ...data,
  };
  return JSON.stringify(payload, null, 2);
}

export function parseBackup(raw: string): SheetingBackup {
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON backup format.');
  }

  if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
    throw new Error('Unsupported or invalid Sheeting backup version.');
  }
  if (!Array.isArray(parsed.transactions)) {
    throw new Error('Backup is missing transactions array.');
  }

  return {
    version: 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    transactions: parsed.transactions,
    budgetCategories: Array.isArray(parsed.budgetCategories) ? parsed.budgetCategories : [],
    tags: Array.isArray(parsed.tags) ? parsed.tags : [],
    tagKeywords: Array.isArray(parsed.tagKeywords) ? parsed.tagKeywords : [],
    dailyStatus: Array.isArray(parsed.dailyStatus) ? parsed.dailyStatus : [],
    config: Array.isArray(parsed.config) ? parsed.config : [],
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
  const headers = ['id', 'date', 'type', 'amount', 'description', 'tag', 'isRecurring', 'recurringFrequency'];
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
    ].join(',');
  });

  return [headers.join(','), ...rows].join('\n');
}
