import type { BudgetCategory, CreditCard, Tag, Transaction } from '../db/db';
import type { SheetingBackup } from './dataExport';
import { toLocalNoonDate } from './dateKey';
import type {
  McpContextSnapshot,
  McpInsertResult,
  McpMutationMeta,
  McpSoftDeleteResult,
  McpUpdateResult,
  PrumoMcpStorageAdapter,
} from './mcpProtocol';
import type { McpTransactionDraft } from './mcpTransactions';
import { draftToTransaction } from './mcpProtocol';

export type { SheetingBackup };

export interface McpAuditEntry {
  id: string;
  action: 'insert' | 'update' | 'soft_delete';
  toolName: string;
  timestamp: string;
  affectedIds: string[];
  idempotencyKey?: string;
  undone?: boolean;
}

export type InMemoryMcpStore = PrumoMcpStorageAdapter & {
  exportBackup(): SheetingBackup;
  getAuditLog(): McpAuditEntry[];
};

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TX_TYPES = new Set<Transaction['type']>([
  'income',
  'expense',
  'daily',
  'savings',
  'credit',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasForbiddenKeysDeep(value: unknown, seen = new Set<object>()): boolean {
  if (value === null || typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasForbiddenKeysDeep(item, seen)) return true;
    }
    return false;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    const child = (value as Record<string, unknown>)[key];
    if (hasForbiddenKeysDeep(child, seen)) return true;
  }
  return false;
}

function cloneSafeValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime()) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => cloneSafeValue(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    const val = (value as Record<string, unknown>)[key];
    if (val === undefined) continue;
    out[key] = cloneSafeValue(val);
  }
  return out as T;
}

function parseCardDay(val: unknown): number | null | 'invalid' {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return Number.isInteger(val) && val >= 1 && val <= 31 ? val : 'invalid';
  }
  return 'invalid';
}

function validateBackupShape(raw: unknown): SheetingBackup {
  if (!isPlainObject(raw) || hasForbiddenKeysDeep(raw)) {
    throw new Error('Invalid backup object or forbidden prototype key.');
  }
  if (!Object.hasOwn(raw, 'version') || raw.version !== 1) {
    throw new Error('Unsupported or invalid Prumo backup version (expected version: 1).');
  }

  if (!Object.hasOwn(raw, 'transactions') || !Array.isArray(raw.transactions)) {
    throw new Error('Backup is missing transactions array.');
  }

  const transactions: Transaction[] = raw.transactions.map((entry, idx) => {
    if (!isPlainObject(entry)) {
      throw new Error(`Backup transaction at index ${idx} must be an object.`);
    }
    const id = entry.id;
    if (typeof id !== 'string' || !id.trim() || FORBIDDEN_KEYS.has(id.trim())) {
      throw new Error(`Backup transaction at index ${idx} is missing a valid id.`);
    }
    const amount = entry.amount;
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      throw new Error(`Backup transaction "${id}" has an invalid amount.`);
    }
    const type = entry.type;
    if (typeof type !== 'string' || !VALID_TX_TYPES.has(type as Transaction['type'])) {
      throw new Error(`Backup transaction "${id}" has an unsupported type.`);
    }
    const dateVal = entry.date;
    if (
      (typeof dateVal !== 'string' && !(dateVal instanceof Date)) ||
      Number.isNaN(toLocalNoonDate(dateVal).getTime())
    ) {
      throw new Error(`Backup transaction "${id}" has an invalid date.`);
    }
    const cloned = cloneSafeValue(entry) as unknown as Transaction;
    cloned.id = id.trim();
    cloned.tagId = typeof cloned.tagId === 'string' ? cloned.tagId : '';
    cloned.isRecurring = Boolean(cloned.isRecurring);
    cloned.description = typeof cloned.description === 'string' ? cloned.description : '';
    return cloned;
  });

  const rawBudgetCategories = Object.hasOwn(raw, 'budgetCategories')
    ? raw.budgetCategories
    : [];
  if (!Array.isArray(rawBudgetCategories)) {
    throw new Error('Backup budgetCategories must be an array.');
  }
  const budgetCategories: BudgetCategory[] = rawBudgetCategories.map((entry, idx) => {
    if (
      !isPlainObject(entry) ||
      typeof entry.id !== 'string' ||
      !entry.id.trim() ||
      FORBIDDEN_KEYS.has(entry.id.trim()) ||
      typeof entry.name !== 'string' ||
      typeof entry.monthlyAmount !== 'number' ||
      !Number.isFinite(entry.monthlyAmount) ||
      entry.monthlyAmount < 0
    ) {
      throw new Error(`Backup budgetCategory at index ${idx} is invalid.`);
    }
    return cloneSafeValue(entry) as unknown as BudgetCategory;
  });

  const rawTags = Object.hasOwn(raw, 'tags') ? raw.tags : [];
  if (!Array.isArray(rawTags)) {
    throw new Error('Backup tags must be an array.');
  }
  const tags: Tag[] = rawTags.map((entry, idx) => {
    if (
      !isPlainObject(entry) ||
      typeof entry.id !== 'string' ||
      !entry.id.trim() ||
      FORBIDDEN_KEYS.has(entry.id.trim()) ||
      typeof entry.name !== 'string'
    ) {
      throw new Error(`Backup tag at index ${idx} is invalid.`);
    }
    return cloneSafeValue(entry) as unknown as Tag;
  });

  const rawTagKeywords = Object.hasOwn(raw, 'tagKeywords') ? raw.tagKeywords : [];
  if (!Array.isArray(rawTagKeywords)) {
    throw new Error('Backup tagKeywords must be an array.');
  }
  const tagKeywords = rawTagKeywords.map((entry, idx) => {
    if (
      !isPlainObject(entry) ||
      typeof entry.id !== 'string' ||
      !entry.id.trim() ||
      FORBIDDEN_KEYS.has(entry.id.trim()) ||
      typeof entry.tagId !== 'string' ||
      !entry.tagId.trim() ||
      FORBIDDEN_KEYS.has(entry.tagId.trim()) ||
      typeof entry.keyword !== 'string'
    ) {
      throw new Error(`Backup tagKeyword at index ${idx} is invalid.`);
    }
    return {
      id: entry.id.trim(),
      tagId: entry.tagId.trim(),
      keyword: entry.keyword.trim(),
    };
  });

  const rawDailyStatus = Object.hasOwn(raw, 'dailyStatus') ? raw.dailyStatus : [];
  if (!Array.isArray(rawDailyStatus)) {
    throw new Error('Backup dailyStatus must be an array.');
  }
  const dailyStatus = rawDailyStatus.map((entry, idx) => {
    if (
      !isPlainObject(entry) ||
      typeof entry.date !== 'string' ||
      !entry.date.trim() ||
      typeof entry.isChecked !== 'boolean'
    ) {
      throw new Error(`Backup dailyStatus at index ${idx} is invalid.`);
    }
    return {
      date: entry.date.trim(),
      isChecked: entry.isChecked,
    };
  });

  const rawConfig = Object.hasOwn(raw, 'config') ? raw.config : [];
  if (!Array.isArray(rawConfig)) {
    throw new Error('Backup config must be an array.');
  }
  const config = rawConfig.map((entry, idx) => {
    if (
      !isPlainObject(entry) ||
      typeof entry.key !== 'string' ||
      typeof entry.value !== 'string'
    ) {
      throw new Error(`Backup config at index ${idx} is invalid.`);
    }
    return {
      key: entry.key,
      value: entry.value,
    };
  });

  let creditCards: CreditCard[] | undefined;
  if (Object.hasOwn(raw, 'creditCards') && raw.creditCards !== undefined) {
    if (!Array.isArray(raw.creditCards)) {
      throw new Error('Backup creditCards must be an array.');
    }
    creditCards = raw.creditCards.map((entry, idx) => {
      if (
        !isPlainObject(entry) ||
        typeof entry.id !== 'string' ||
        !entry.id.trim() ||
        FORBIDDEN_KEYS.has(entry.id.trim()) ||
        typeof entry.name !== 'string'
      ) {
        throw new Error(`Backup creditCard at index ${idx} is invalid.`);
      }
      const closingDay = parseCardDay(entry.closingDay);
      const dueDay = parseCardDay(entry.dueDay);
      if (closingDay === 'invalid' || dueDay === 'invalid') {
        throw new Error(`Backup creditCard "${entry.id}" has invalid closingDay or dueDay.`);
      }
      const cloned = cloneSafeValue(entry) as unknown as CreditCard;
      cloned.closingDay = closingDay;
      cloned.dueDay = dueDay;
      return cloned;
    });
  }

  return {
    version: 1,
    exportedAt:
      typeof raw.exportedAt === 'string' && raw.exportedAt.trim()
        ? raw.exportedAt
        : new Date().toISOString(),
    transactions,
    budgetCategories,
    tags,
    tagKeywords,
    dailyStatus,
    config,
    ...(creditCards !== undefined ? { creditCards } : {}),
  };
}

export function parseBackupJson(raw: string): SheetingBackup {
  if (typeof raw !== 'string') {
    throw new Error('Backup input must be a JSON string.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Invalid JSON backup format.');
  }
  return validateBackupShape(parsed);
}

export function serializeBackupJson(backup: SheetingBackup): string {
  const validated = validateBackupShape(backup);
  return JSON.stringify(validated, null, 2);
}

function computeMonotonicIso(prevIso: string | undefined, requestedIso: string): string {
  const reqMs = Date.parse(requestedIso);
  const baseMs = Number.isFinite(reqMs) ? reqMs : Date.now();
  const prevMs = prevIso ? Date.parse(prevIso) : NaN;
  if (Number.isFinite(prevMs) && baseMs <= prevMs) {
    return new Date(prevMs + 1).toISOString();
  }
  return new Date(baseMs).toISOString();
}

function applyPatchToTransaction(
  existing: Transaction,
  patch: Partial<Transaction>,
  nowIso: string,
): Transaction {
  const next = cloneSafeValue(existing);
  const immutableKeys = new Set(['id', 'userId', 'deletedAt', 'installmentGroupId', 'installmentIndex', 'installmentTotal', 'debtId']);

  for (const key of Object.getOwnPropertyNames(patch)) {
    if (FORBIDDEN_KEYS.has(key) || immutableKeys.has(key) || key === 'updatedAt') {
      continue;
    }
    const val = (patch as Record<string, unknown>)[key];
    if (val === undefined) {
      delete (next as unknown as Record<string, unknown>)[key];
    } else {
      (next as unknown as Record<string, unknown>)[key] = cloneSafeValue(val);
    }
  }

  if (
    (Object.hasOwn(patch, 'recurringFrequency') &&
      (patch.recurringFrequency === undefined || patch.recurringFrequency === null)) ||
    patch.isRecurring === false
  ) {
    delete next.recurringFrequency;
  }

  if (
    (Object.hasOwn(patch, 'recurringCount') &&
      (patch.recurringCount === undefined || patch.recurringCount === null)) ||
    patch.isRecurring === false ||
    patch.recurringIndefinite === true
  ) {
    delete next.recurringCount;
  }

  next.tagId = typeof next.tagId === 'string' ? next.tagId : '';
  next.updatedAt = computeMonotonicIso(existing.updatedAt, nowIso);
  return next;
}

export function createInMemoryMcpStore(
  initial?: Partial<SheetingBackup>,
): InMemoryMcpStore {
  const seeded = validateBackupShape({
    version: 1,
    exportedAt: initial?.exportedAt ?? new Date().toISOString(),
    transactions: initial?.transactions ?? [],
    budgetCategories: initial?.budgetCategories ?? [],
    tags: initial?.tags ?? [],
    tagKeywords: initial?.tagKeywords ?? [],
    dailyStatus: initial?.dailyStatus ?? [],
    config: initial?.config ?? [],
    ...(initial?.creditCards !== undefined ? { creditCards: initial.creditCards } : {}),
  });

  const transactions: Transaction[] = seeded.transactions;
  const budgetCategories: BudgetCategory[] = seeded.budgetCategories;
  const tags: Tag[] = seeded.tags;
  const tagKeywords: { id: string; tagId: string; keyword: string }[] = seeded.tagKeywords;
  const dailyStatus: { date: string; isChecked: boolean }[] = seeded.dailyStatus;
  const config: { key: string; value: string }[] = seeded.config;
  const creditCards: CreditCard[] = seeded.creditCards ?? [];

  const importedRefs = new Set<string>();
  const refsConfigEntry = config.find((c) => c.key === 'imported_statement_refs');
  if (refsConfigEntry) {
    try {
      const parsedRefs: unknown = JSON.parse(refsConfigEntry.value);
      if (Array.isArray(parsedRefs)) {
        for (const ref of parsedRefs) {
          if (typeof ref === 'string' && ref.trim() && !FORBIDDEN_KEYS.has(ref.trim())) {
            importedRefs.add(ref.trim());
          }
        }
      }
    } catch {
      // Ignore malformed legacy config entry
    }
  }

  const idempotencyCache = new Map<string, unknown>();
  const auditLog: McpAuditEntry[] = [];
  let auditSeq = 0;

  function syncImportedRefsConfig(): void {
    const serialized = JSON.stringify(Array.from(importedRefs));
    const idx = config.findIndex((c) => c.key === 'imported_statement_refs');
    if (idx >= 0) {
      config[idx] = { key: 'imported_statement_refs', value: serialized };
    } else {
      config.push({ key: 'imported_statement_refs', value: serialized });
    }
  }

  function nextAuditId(): string {
    auditSeq += 1;
    return `mcp-audit-${auditSeq}`;
  }

  return {
    async getContext(): Promise<McpContextSnapshot> {
      return {
        tags: cloneSafeValue(tags),
        tagKeywords: cloneSafeValue(tagKeywords),
        creditCards: cloneSafeValue(creditCards),
        existingTransactions: cloneSafeValue(transactions),
        budgetCategories: cloneSafeValue(budgetCategories),
        config: cloneSafeValue(config),
        importedRefs: new Set(importedRefs),
      };
    },

    async insertTransactions(
      drafts: ReadonlyArray<McpTransactionDraft>,
      meta: McpMutationMeta,
    ): Promise<McpInsertResult> {
      const existingIds = new Set(transactions.map((t) => t.id));
      const inserted: Transaction[] = [];
      const skippedIds: string[] = [];

      for (const draft of drafts) {
        if (existingIds.has(draft.id)) {
          skippedIds.push(draft.id);
          continue;
        }
        const tx = draftToTransaction(draft, meta.nowIso);
        transactions.push(tx);
        existingIds.add(tx.id);
        inserted.push(cloneSafeValue(tx));
      }

      if (meta.externalRefs && meta.externalRefs.length > 0) {
        let addedRef = false;
        for (const ref of meta.externalRefs) {
          if (typeof ref === 'string' && ref.trim() && !FORBIDDEN_KEYS.has(ref.trim())) {
            importedRefs.add(ref.trim());
            addedRef = true;
          }
        }
        if (addedRef) {
          syncImportedRefsConfig();
        }
      }

      let auditLogId: string | undefined;
      if (inserted.length > 0) {
        auditLogId = nextAuditId();
        auditLog.push({
          id: auditLogId,
          action: 'insert',
          toolName: meta.toolName,
          timestamp: meta.nowIso,
          affectedIds: inserted.map((t) => t.id),
          ...(meta.idempotencyKey ? { idempotencyKey: meta.idempotencyKey } : {}),
        });
      }

      return {
        inserted,
        ...(skippedIds.length > 0 ? { skippedIds } : {}),
        ...(auditLogId ? { auditLogId } : {}),
      };
    },

    async updateTransaction(
      id: string,
      patch: Partial<Transaction>,
      meta: McpMutationMeta,
    ): Promise<McpUpdateResult> {
      const index = transactions.findIndex((tx) => tx.id === id && tx.deletedAt == null);
      if (index < 0) {
        return { updated: null, notFound: true };
      }

      const updated = applyPatchToTransaction(transactions[index], patch, meta.nowIso);
      transactions[index] = updated;

      auditLog.push({
        id: nextAuditId(),
        action: 'update',
        toolName: meta.toolName,
        timestamp: updated.updatedAt ?? meta.nowIso,
        affectedIds: [id],
        ...(meta.idempotencyKey ? { idempotencyKey: meta.idempotencyKey } : {}),
      });

      return { updated: cloneSafeValue(updated) };
    },

    async softDeleteTransactions(
      ids: ReadonlyArray<string>,
      meta: McpMutationMeta,
    ): Promise<McpSoftDeleteResult> {
      const deletedIds: string[] = [];
      const notFoundIds: string[] = [];

      for (const id of ids) {
        const index = transactions.findIndex((tx) => tx.id === id && tx.deletedAt == null);
        if (index < 0) {
          notFoundIds.push(id);
          continue;
        }
        const prev = transactions[index];
        const nextUpdatedAt = computeMonotonicIso(prev.updatedAt, meta.nowIso);
        transactions[index] = {
          ...cloneSafeValue(prev),
          deletedAt: nextUpdatedAt,
          updatedAt: nextUpdatedAt,
        };
        deletedIds.push(id);
      }

      if (deletedIds.length > 0) {
        const activeIds = new Set(
          transactions.filter((tx) => tx.deletedAt == null).map((tx) => tx.id),
        );
        for (const entry of auditLog) {
          if (entry.action === 'insert' && !entry.undone) {
            const hasRemainingActive = entry.affectedIds.some((txId) => activeIds.has(txId));
            if (!hasRemainingActive) {
              entry.undone = true;
            }
          }
        }

        auditLog.push({
          id: nextAuditId(),
          action: 'soft_delete',
          toolName: meta.toolName,
          timestamp: meta.nowIso,
          affectedIds: [...deletedIds],
          ...(meta.idempotencyKey ? { idempotencyKey: meta.idempotencyKey } : {}),
        });
      }

      return { deletedIds, notFoundIds };
    },

    async getLastUndoableIds(): Promise<string[]> {
      const activeIds = new Set(
        transactions.filter((tx) => tx.deletedAt == null).map((tx) => tx.id),
      );
      for (let i = auditLog.length - 1; i >= 0; i -= 1) {
        const entry = auditLog[i];
        if (entry.action !== 'insert' || entry.undone) continue;
        const undoable = entry.affectedIds.filter((id) => activeIds.has(id));
        if (undoable.length > 0) {
          return [...undoable];
        }
      }
      return [];
    },

    async getIdsByAuditLogId(auditLogId: string) {
      const entry = auditLog.find((item) => item.id === auditLogId && item.action === 'insert');
      if (!entry) {
        return { found: false, alreadyUndone: false, ids: [] };
      }
      if (entry.undone) {
        return { found: true, alreadyUndone: true, ids: [...entry.affectedIds] };
      }
      const activeIds = new Set(
        transactions.filter((tx) => tx.deletedAt == null).map((tx) => tx.id),
      );
      const undoable = entry.affectedIds.filter((id) => activeIds.has(id));
      return {
        found: true,
        alreadyUndone: undoable.length === 0,
        ids: undoable,
      };
    },

    async checkIdempotency(key: string): Promise<unknown | null> {
      if (!key || FORBIDDEN_KEYS.has(key)) return null;
      if (!idempotencyCache.has(key)) return null;
      return cloneSafeValue(idempotencyCache.get(key));
    },

    async saveIdempotency(key: string, result: unknown): Promise<void> {
      if (!key || FORBIDDEN_KEYS.has(key)) return;
      idempotencyCache.set(key, cloneSafeValue(result));
    },

    exportBackup(): SheetingBackup {
      return {
        version: 1,
        exportedAt: new Date().toISOString(),
        transactions: cloneSafeValue(transactions),
        budgetCategories: cloneSafeValue(budgetCategories),
        tags: cloneSafeValue(tags),
        tagKeywords: cloneSafeValue(tagKeywords),
        dailyStatus: cloneSafeValue(dailyStatus),
        config: cloneSafeValue(config),
        creditCards: cloneSafeValue(creditCards),
      };
    },

    getAuditLog(): McpAuditEntry[] {
      return cloneSafeValue(auditLog);
    },
  };
}
