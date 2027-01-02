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
  rollbackBankImportRollovers,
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

  it('inserts installment parent + projectedFutureRows with a real RFC-4122 UUID groupId and supports atomic Undo', async () => {
    await db.exec(
      `INSERT INTO credit_cards (id, name, closing_day, due_day, color, updated_at, deleted_at)
       VALUES (?, ?, 3, 10, ?, ?, NULL)`,
      ['card-nu', 'Nubank', '#8A05BE', '2026-05-01T00:00:00.000Z']
    );

    const result = await commitBankImport(
      [
        {
          dateYmd: '2026-01-31',
          amount: 100,
          type: 'credit',
          description: 'Notebook Store (1/3)',
          cardId: 'card-nu',
          externalId: 'pluggy:tx-inst-1',
          installmentGroupId: 'pluggy_grp:cc-1:notebook-store:2026-01-31:3', // non-UUID must be replaced with real UUID
          installmentIndex: 1,
          installmentTotal: 3,
          projectedFutureRows: [
            {
              dateYmd: '2026-02-28',
              amount: 100,
              description: 'Notebook Store (2/3)',
              installmentIndex: 2,
              installmentTotal: 3,
            },
            {
              dateYmd: '2026-03-31',
              amount: 100,
              description: 'Notebook Store (3/3)',
              installmentIndex: 3,
              installmentTotal: 3,
            },
          ],
        },
      ],
      { userId: 'user-1' }
    );

    expect(result.insertedCount).toBe(3);
    expect(result.updatedCount).toBe(0);
    expect(result.insertedIds).toHaveLength(3);

    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY installment_index ASC'
    );
    expect(rows).toHaveLength(3);
    const sharedGroupId = rows[0].installmentGroupId;
    expect(sharedGroupId).toBeTruthy();
    expect(UUID_V4_REGEX.test(sharedGroupId!)).toBe(true);
    expect(rows.every((r) => r.installmentGroupId === sharedGroupId)).toBe(true);
    expect(rows.map((r) => r.installmentIndex)).toEqual([1, 2, 3]);

    // Undo cleanly removes parent + projected siblings
    await softDeleteTransactions(result.insertedIds);
    const remaining = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(remaining).toHaveLength(0);
  });

  it('reconciles a projected installment slot in-place without adding it to insertedIds', async () => {
    const groupUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const existingSlotId = '99999999-8888-4777-8666-555555555555';

    await db.exec(
      `INSERT INTO credit_cards (id, name, closing_day, due_day, color, updated_at, deleted_at)
       VALUES (?, ?, 3, 10, ?, ?, NULL)`,
      ['card-nu', 'Nubank', '#8A05BE', '2026-05-01T00:00:00.000Z']
    );

    await db.exec(
      `INSERT INTO transactions (
         id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
         recurring_frequency, recurring_indefinite, recurring_count,
         installment_group_id, installment_index, installment_total,
         updated_at, deleted_at
       ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 0, NULL, 1, NULL, ?, ?, ?, ?, NULL)`,
      [
        existingSlotId,
        'user-1',
        199.9,
        'credit',
        '2026-02-28T12:00:00.000Z',
        'Loja Exemplo (2/6)',
        'card-nu',
        groupUuid,
        2,
        6,
        '2026-01-31T12:00:00.000Z',
      ]
    );

    const result = await commitBankImport(
      [
        {
          dateYmd: '2026-03-01',
          amount: 199.92,
          type: 'credit',
          description: 'Loja Exemplo (2/6)',
          cardId: 'card-nu',
          externalId: 'pluggy:real-inst-2',
          installmentGroupId: groupUuid,
          installmentIndex: 2,
          installmentTotal: 6,
          reconcileTargetId: existingSlotId,
        },
      ],
      { userId: 'user-1' }
    );

    expect(result.insertedIds).toEqual([]);
    expect(result.insertedCount).toBe(0);
    expect(result.updatedIds).toEqual([existingSlotId]);
    expect(result.updatedCount).toBe(1);

    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: existingSlotId,
      amount: 199.92,
      date: '2026-03-01T12:00:00.000Z',
      description: 'Loja Exemplo (2/6)',
      installmentGroupId: groupUuid,
    });

    const refs = await loadImportedStatementRefs();
    expect(refs['pluggy:real-inst-2']).toBe(existingSlotId);
  });

  it('runs full 2-month lifecycle: import 1/4 + projections, then reconcile real 2/4 in-place with zero duplicates', async () => {
    const { mapPluggyTransactionsToStatementResult } = await import('../utils/pluggyPassport');
    const { buildRemainingInstallmentProjections, stripPluggyInstallmentCues } = await import(
      '../utils/pluggyInstallments'
    );

    await db.exec(
      `INSERT INTO credit_cards (id, name, closing_day, due_day, color, updated_at, deleted_at)
       VALUES (?, ?, 3, 10, ?, ?, NULL)`,
      ['card-nu', 'Nubank', '#8A05BE', '2026-01-01T00:00:00.000Z']
    );

    // Month 1: 1/4 arrives
    const month1Mapped = mapPluggyTransactionsToStatementResult(
      { id: 'cc-1', type: 'CREDIT', name: 'Nu', marketingName: 'Nubank' },
      [
        {
          id: 'tx-m1',
          accountId: 'cc-1',
          description: 'Notebook Store',
          amount: 250,
          date: '2026-01-31T00:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
          providerId: 'prov-1-of-4',
          creditCardMetadata: {
            installmentNumber: 1,
            totalInstallments: 4,
            purchaseDate: '2026-01-31T00:00:00.000Z',
          },
        },
      ],
      { creditCardId: 'card-nu' }
    );

    const m1Preview = buildBankImportPreview(month1Mapped.result, {
      existingTransactions: [],
      tags: [],
      tagKeywords: [],
      creditCards: [{ id: 'card-nu', name: 'Nubank', color: '#8A05BE' }],
      knownExternalIdToTxId: await loadImportedStatementRefs(),
    });
    expect(m1Preview.items).toHaveLength(1);
    const m1Item = m1Preview.items[0];

    const m1Commit = await commitBankImport(
      [
        {
          dateYmd: m1Item.dateYmd,
          amount: m1Item.amount,
          type: m1Item.type,
          description: m1Item.description,
          cardId: m1Item.cardId,
          externalId: m1Item.externalId,
          installmentGroupKey: m1Item.installmentGroupKey,
          installmentIndex: m1Item.installmentNumber,
          installmentTotal: m1Item.totalInstallments,
          projectedFutureRows: buildRemainingInstallmentProjections({
            info: {
              installmentNumber: m1Item.installmentNumber!,
              totalInstallments: m1Item.totalInstallments!,
              baseDescription: stripPluggyInstallmentCues(m1Item.description),
            },
            currentDateYmd: m1Item.dateYmd,
            perInstallmentAmount: m1Item.amount,
            groupId: '',
            existingTransactions: [],
          }),
        },
      ],
      { userId: 'user-1' }
    );

    expect(m1Commit.insertedCount).toBe(4);
    const afterM1 = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY installment_index ASC'
    );
    expect(afterM1).toHaveLength(4);
    const groupUuid = afterM1[0].installmentGroupId!;
    const projectedSlot2Id = afterM1[1].id;
    expect(UUID_V4_REGEX.test(groupUuid)).toBe(true);
    expect(afterM1.every((r) => r.installmentGroupId === groupUuid)).toBe(true);

    // Month 2: Real 2/4 arrives (+2 cents rounding diff, 1 day later)
    const month2Mapped = mapPluggyTransactionsToStatementResult(
      { id: 'cc-1', type: 'CREDIT', name: 'Nu', marketingName: 'Nubank' },
      [
        {
          id: 'tx-m2',
          accountId: 'cc-1',
          description: 'Notebook Store',
          amount: 250.02,
          date: '2026-03-01T00:00:00.000Z',
          type: 'DEBIT',
          status: 'POSTED',
          providerId: 'prov-2-of-4',
          creditCardMetadata: {
            installmentNumber: 2,
            totalInstallments: 4,
            purchaseDate: '2026-01-31T00:00:00.000Z',
          },
        },
      ],
      { creditCardId: 'card-nu' }
    );

    const m2Preview = buildBankImportPreview(month2Mapped.result, {
      existingTransactions: afterM1,
      tags: [],
      tagKeywords: [],
      creditCards: [{ id: 'card-nu', name: 'Nubank', color: '#8A05BE' }],
      knownExternalIdToTxId: await loadImportedStatementRefs(),
    });
    expect(m2Preview.items[0]).toMatchObject({
      isDuplicate: false,
      selected: true,
      reconcileTargetId: projectedSlot2Id,
      reconcileGroupId: groupUuid,
    });

    const m2Item = m2Preview.items[0];
    const m2Commit = await commitBankImport(
      [
        {
          dateYmd: m2Item.dateYmd,
          amount: m2Item.amount,
          type: m2Item.type,
          description: m2Item.description,
          cardId: m2Item.cardId,
          externalId: m2Item.externalId,
          installmentGroupId: m2Item.reconcileGroupId,
          installmentGroupKey: m2Item.installmentGroupKey,
          installmentIndex: m2Item.installmentNumber,
          installmentTotal: m2Item.totalInstallments,
          reconcileTargetId: m2Item.reconcileTargetId,
          // Even if caller passes projections for 3/4..4/4, commitBankImport must skip them
          projectedFutureRows: [
            {
              dateYmd: '2026-04-01',
              amount: 250.02,
              description: 'Notebook Store (3/4)',
              installmentIndex: 3,
              installmentTotal: 4,
            },
            {
              dateYmd: '2026-05-01',
              amount: 250.02,
              description: 'Notebook Store (4/4)',
              installmentIndex: 4,
              installmentTotal: 4,
            },
          ],
        },
      ],
      { userId: 'user-1' }
    );

    // Must update in-place ONLY — zero new rows, reconcileTargetId NEVER in insertedIds
    expect(m2Commit.insertedIds).toEqual([]);
    expect(m2Commit.insertedCount).toBe(0);
    expect(m2Commit.updatedIds).toEqual([projectedSlot2Id]);
    expect(m2Commit.updatedCount).toBe(1);

    const afterM2 = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY installment_index ASC'
    );
    expect(afterM2).toHaveLength(4);
    expect(afterM2[1]).toMatchObject({
      id: projectedSlot2Id,
      amount: 250.02,
      date: '2026-03-01T12:00:00.000Z',
      installmentGroupId: groupUuid,
    });

    const refs = await loadImportedStatementRefs();
    expect(refs['pluggy:prov-2-of-4']).toBe(projectedSlot2Id);

    // Re-pulling 2/4 is now flagged as duplicate
    const m2Repull = buildBankImportPreview(month2Mapped.result, {
      existingTransactions: afterM2,
      tags: [],
      tagKeywords: [],
      creditCards: [{ id: 'card-nu', name: 'Nubank', color: '#8A05BE' }],
      knownExternalIdToTxId: refs,
    });
    expect(m2Repull.items[0].isDuplicate).toBe(true);
    expect(m2Repull.items[0].selected).toBe(false);
  });

  it('shares one RFC-4122 group UUID and avoids duplicate projections when 1/6 and 2/6 arrive in the same pull', async () => {
    await db.exec(
      `INSERT INTO credit_cards (id, name, closing_day, due_day, color, updated_at, deleted_at)
       VALUES (?, ?, 3, 10, ?, ?, NULL)`,
      ['card-nu', 'Nubank', '#8A05BE', '2026-01-01T00:00:00.000Z']
    );

    const sharedKey = 'pluggy_grp:cc-1:amazon-brasil:2026-01-15:6';

    // Simulate newest-first preview order: 2/6 first, 1/6 second, both with expandFutureInstallments=true
    const result = await commitBankImport(
      [
        {
          dateYmd: '2026-02-15',
          amount: 100,
          type: 'credit',
          description: 'Amazon Brasil (2/6)',
          cardId: 'card-nu',
          externalId: 'pluggy:amz-2',
          installmentGroupKey: sharedKey,
          installmentIndex: 2,
          installmentTotal: 6,
          projectedFutureRows: [
            { dateYmd: '2026-03-15', amount: 100, description: 'Amazon Brasil (3/6)', installmentIndex: 3, installmentTotal: 6 },
            { dateYmd: '2026-04-15', amount: 100, description: 'Amazon Brasil (4/6)', installmentIndex: 4, installmentTotal: 6 },
            { dateYmd: '2026-05-15', amount: 100, description: 'Amazon Brasil (5/6)', installmentIndex: 5, installmentTotal: 6 },
            { dateYmd: '2026-06-15', amount: 100, description: 'Amazon Brasil (6/6)', installmentIndex: 6, installmentTotal: 6 },
          ],
        },
        {
          dateYmd: '2026-01-15',
          amount: 100,
          type: 'credit',
          description: 'Amazon Brasil (1/6)',
          cardId: 'card-nu',
          externalId: 'pluggy:amz-1',
          installmentGroupKey: sharedKey,
          installmentIndex: 1,
          installmentTotal: 6,
          projectedFutureRows: [
            { dateYmd: '2026-02-15', amount: 100, description: 'Amazon Brasil (2/6)', installmentIndex: 2, installmentTotal: 6 },
            { dateYmd: '2026-03-15', amount: 100, description: 'Amazon Brasil (3/6)', installmentIndex: 3, installmentTotal: 6 },
            { dateYmd: '2026-04-15', amount: 100, description: 'Amazon Brasil (4/6)', installmentIndex: 4, installmentTotal: 6 },
            { dateYmd: '2026-05-15', amount: 100, description: 'Amazon Brasil (5/6)', installmentIndex: 5, installmentTotal: 6 },
            { dateYmd: '2026-06-15', amount: 100, description: 'Amazon Brasil (6/6)', installmentIndex: 6, installmentTotal: 6 },
          ],
        },
      ],
      { userId: 'user-1' }
    );

    expect(result.insertedCount).toBe(6);
    expect(result.updatedCount).toBe(0);
    expect(result.insertedIds).toHaveLength(6);

    const rows = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY installment_index ASC'
    );
    expect(rows).toHaveLength(6);
    expect(rows.map((r) => r.installmentIndex)).toEqual([1, 2, 3, 4, 5, 6]);

    const sharedGroupUuid = rows[0].installmentGroupId;
    expect(sharedGroupUuid).toBeTruthy();
    expect(UUID_V4_REGEX.test(sharedGroupUuid!)).toBe(true);
    expect(rows.every((r) => r.installmentGroupId === sharedGroupUuid)).toBe(true);

    // Atomic Undo removes all 6 cleanly
    await softDeleteTransactions(result.insertedIds);
    const remaining = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(remaining).toHaveLength(0);
  });

  it('persists recurring flags, caps rolled-over rules cleanly, and restores on rollback', async () => {
    const oldRuleId = 'aaaaaaaa-bbbb-4ccc-8ddd-000000000001';
    await db.exec(
      `INSERT INTO transactions (
         id, user_id, amount, type, date, description, tag_id, card_id, is_recurring,
         recurring_frequency, recurring_indefinite, recurring_count,
         installment_group_id, installment_index, installment_total,
         updated_at, deleted_at
       ) VALUES (?, ?, 150, 'expense', '2026-09-12T12:00:00.000Z', 'Enel SP', NULL, NULL, 1, 'monthly', 1, NULL, NULL, NULL, NULL, '2026-09-12T12:00:00.000Z', NULL)`,
      [oldRuleId, 'user-1']
    );

    const result = await commitBankImport(
      [
        {
          dateYmd: '2026-11-12',
          amount: 198.4,
          type: 'expense',
          description: 'DEB AUT ENEL SP 11/2026',
          externalId: 'enel-nov-2026',
          isRecurring: true,
          recurringFrequency: 'monthly',
          recurringIndefinite: true,
          rolloverRecurringSourceId: oldRuleId,
          rolloverRecurringCapCount: 2,
        },
      ],
      { userId: 'user-1' }
    );

    expect(result.insertedCount).toBe(1);
    expect(result.rolledOverRules).toEqual([
      {
        id: oldRuleId,
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
        recurringCount: null,
      },
    ]);

    const oldAfter = await db.query<Transaction>('SELECT * FROM transactions WHERE id = ?', [oldRuleId]);
    expect(oldAfter[0]).toMatchObject({
      isRecurring: true,
      recurringFrequency: 'monthly',
      recurringIndefinite: false,
      recurringCount: 2,
    });

    const newAfter = await db.query<Transaction>('SELECT * FROM transactions WHERE id = ?', [
      result.insertedIds[0],
    ]);
    expect(newAfter[0]).toMatchObject({
      isRecurring: true,
      recurringFrequency: 'monthly',
      recurringIndefinite: true,
      amount: 198.4,
    });

    // Undo deletes new row and restores old rule losslessly
    await softDeleteTransactions(result.insertedIds);
    await rollbackBankImportRollovers(result.rolledOverRules);

    const oldRestored = await db.query<Transaction>('SELECT * FROM transactions WHERE id = ?', [oldRuleId]);
    expect(oldRestored[0]).toMatchObject({
      isRecurring: true,
      recurringFrequency: 'monthly',
      recurringIndefinite: true,
      recurringCount: null,
    });
  });
});
