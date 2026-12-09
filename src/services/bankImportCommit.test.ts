import { beforeEach, describe, expect, it, vi } from 'vitest';

const memoryStorage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => memoryStorage.get(key) ?? null,
    setItem: (key: string, val: string) => {
      memoryStorage.set(key, val);
    },
    removeItem: (key: string) => {
      memoryStorage.delete(key);
    },
    clear: () => {
      memoryStorage.clear();
    },
  },
  configurable: true,
});

let uuidCounter = 0;

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
}));

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn().mockRejectedValue(new Error('force WebStorageSQLFallback')),
}));

vi.mock('expo-crypto', () => ({
  randomUUID: () => {
    uuidCounter += 1;
    const suffix = String(uuidCounter).padStart(12, '0');
    return `11111111-2222-4333-8444-${suffix}`;
  },
}));

vi.mock('../lib/supabase', () => ({
  supabase: null,
}));

import { db, setConfigValue, type ConfigRow, type Tag, type Transaction } from '../db/db';
import { softDeleteTransactions } from '../hooks/useTransaction';
import { buildBankImportPreview, parseBankStatement } from '../utils/bankImport';
import { parseBackup, serializeBackup } from '../utils/dataExport';
import {
  IMPORTED_STATEMENT_REFS_KEY,
  commitBankImport,
  loadImportedStatementRefs,
} from './bankImportCommit';

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('bankImportCommit', () => {
  beforeEach(async () => {
    uuidCounter = 0;
    await db.clearAllLocalData();
  });

  it('atomically inserts rows with valid UUIDs, local-noon ISO dates, effectiveUserId, and FK sanitization', async () => {
    await setConfigValue('last_signed_in_user_id', 'user-offline-owner');

    await db.exec(
      `INSERT INTO tags (id, name, color, calc_saldos, calc_performance, calc_economizado, calc_custo_vida, calc_diario_medio, updated_at, deleted_at)
       VALUES (?, ?, ?, 1, 1, 1, 1, 1, ?, NULL)`,
      ['tag-food', 'Alimentação', '#FFB74D', '2026-05-01T00:00:00.000Z']
    );
    await db.exec(
      `INSERT INTO credit_cards (id, name, closing_day, due_day, color, updated_at, deleted_at)
       VALUES (?, ?, 3, 10, ?, ?, NULL)`,
      ['card-nu', 'Nubank', '#8A05BE', '2026-05-01T00:00:00.000Z']
    );

    const result = await commitBankImport([
      {
        dateYmd: '2026-05-10',
        amount: 42.5,
        type: 'credit',
        description: 'Padaria Central',
        tagId: 'tag-food',
        cardId: 'card-nu',
        externalId: 'fit-100',
      },
      {
        dateYmd: '2026-05-11',
        amount: 120,
        type: 'daily',
        description: 'Mercado',
        tagId: 'tag-stale-does-not-exist',
        cardId: 'card-nu', // must be stripped on non-credit rows
        externalId: 'fit-101',
      },
      {
        dateYmd: '2026-05-12',
        amount: 0, // invalid zero row should be skipped safely
        type: 'expense',
        description: 'Zero',
      },
    ]);

    expect(result.insertedCount).toBe(2);
    expect(result.insertedIds).toHaveLength(2);
    expect(result.insertedIds.every((id) => UUID_V4_REGEX.test(id))).toBe(true);

    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
    );
    expect(rows).toHaveLength(2);

    expect(rows[0]).toMatchObject({
      id: result.insertedIds[0],
      userId: 'user-offline-owner',
      amount: 42.5,
      type: 'credit',
      date: '2026-05-10T12:00:00.000Z',
      description: 'Padaria Central',
      tagId: 'tag-food',
      cardId: 'card-nu',
      isRecurring: false,
    });

    expect(rows[1]).toMatchObject({
      id: result.insertedIds[1],
      userId: 'user-offline-owner',
      amount: 120,
      type: 'daily',
      date: '2026-05-11T12:00:00.000Z',
      tagId: null, // sanitized stale FK
      cardId: null, // stripped for non-credit row
    });

    const refs = await loadImportedStatementRefs();
    expect(refs).toEqual({
      'fit-100': result.insertedIds[0],
      'fit-101': result.insertedIds[1],
    });
  });

  it('excludes imported_statement_refs from serializeBackup via LOCAL_ONLY_CONFIG_KEYS', async () => {
    await commitBankImport(
      [
        {
          dateYmd: '2026-05-15',
          amount: 88,
          type: 'daily',
          description: 'Lanche',
          externalId: 'ext-backup-test',
        },
      ],
      { userId: 'user-1' }
    );
    await setConfigValue('daily_divisor', '30', 'user-1');

    const configRows = await db.query<ConfigRow>('SELECT * FROM config WHERE deleted_at IS NULL');
    expect(configRows.some((c) => c.key === IMPORTED_STATEMENT_REFS_KEY)).toBe(true);

    const backupRaw = serializeBackup({
      transactions: [],
      budgetCategories: [],
      tags: [],
      tagKeywords: [],
      dailyStatus: [],
      config: configRows,
      creditCards: [],
    });
    const parsedBackup = parseBackup(backupRaw);
    expect(parsedBackup.config.some((c) => c.key === IMPORTED_STATEMENT_REFS_KEY)).toBe(false);
    expect(parsedBackup.config.some((c) => c.key === 'daily_divisor')).toBe(true);
  });

  it('round-trips commit -> 100% duplicate detection on re-parse -> Undo via softDeleteTransactions -> 0 duplicates', async () => {
    const sampleCsv = [
      'Data,Valor,Identificador,Descrição',
      '05/05/2026,4500.00,nu-1,Salário Mensal',
      '06/05/2026,-58.90,nu-2,Padaria Pão Quente',
    ].join('\n');

    const parsed = parseBankStatement(sampleCsv);
    const initialPreview = buildBankImportPreview(parsed, {
      existingTransactions: [],
      tags: [] as Tag[],
      tagKeywords: [],
      knownExternalIdToTxId: await loadImportedStatementRefs(),
    });
    expect(initialPreview.items.every((i) => !i.isDuplicate && i.selected)).toBe(true);

    const { insertedIds } = await commitBankImport(
      initialPreview.items.map((item) => ({
        dateYmd: item.dateYmd,
        amount: item.amount,
        type: item.type,
        description: item.description,
        tagId: item.tagId,
        cardId: item.cardId,
        externalId: item.externalId,
      }))
    );
    expect(insertedIds).toHaveLength(2);

    // Re-parse immediately -> 100% flagged as duplicates via Layer 1 external_id
    const activeAfterCommit = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    const secondPreview = buildBankImportPreview(parsed, {
      existingTransactions: activeAfterCommit,
      tags: [],
      tagKeywords: [],
      knownExternalIdToTxId: await loadImportedStatementRefs(),
    });
    expect(secondPreview.items.every((i) => i.isDuplicate && !i.selected)).toBe(true);
    expect(secondPreview.items.every((i) => i.duplicateReason === 'external_id')).toBe(true);

    // Undo via softDeleteTransactions -> rows are soft-deleted and re-importable with 0 duplicates!
    await softDeleteTransactions(insertedIds);

    const activeAfterUndo = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(activeAfterUndo).toHaveLength(0);

    const thirdPreview = buildBankImportPreview(parsed, {
      existingTransactions: activeAfterUndo,
      tags: [],
      tagKeywords: [],
      knownExternalIdToTxId: await loadImportedStatementRefs(),
    });
    expect(thirdPreview.items.every((i) => !i.isDuplicate && i.selected)).toBe(true);
  });
});
