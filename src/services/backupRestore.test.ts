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

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
}));

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: vi.fn().mockRejectedValue(new Error('force WebStorageSQLFallback')),
}));

import {
  db,
  setConfigValue,
  type BudgetCategory,
  type ConfigRow,
  type CreditCard,
  type Tag,
  type Transaction,
} from '../db/db';
import { parseBackup, serializeBackup } from '../utils/dataExport';
import { restoreBackup } from './backupRestore';

describe('restoreBackup', () => {
  beforeEach(async () => {
    await db.clearAllLocalData();
  });

  const sampleBackupRaw = serializeBackup({
    transactions: [
      {
        id: 'tx-backup-1',
        amount: 250,
        type: 'expense',
        date: '2026-06-10T12:00:00.000Z',
        tagId: 'tag-backup-1',
        cardId: 'card-backup-1',
        isRecurring: false,
        description: 'Jantar',
      },
    ],
    budgetCategories: [{ id: 'cat-backup-1', name: 'Mercado', monthlyAmount: 1200 }],
    tags: [
      {
        id: 'tag-backup-1',
        name: 'Lazer',
        color: '#FFB74D',
        calcSaldos: true,
        calcPerformance: true,
        calcEconomizado: true,
        calcCustoVida: true,
        calcDiarioMedio: true,
      },
    ],
    tagKeywords: [{ id: 'kw-backup-1', tagId: 'tag-backup-1', keyword: 'jantar' }],
    dailyStatus: [{ date: '2026-06-10', isChecked: true }],
    config: [{ key: 'daily_divisor', value: '31' }],
    creditCards: [{ id: 'card-backup-1', name: 'Itaú', closingDay: 5, dueDay: 12, color: '#EC7000' }],
  });

  it('merges backup rows with existing local data without deleting non-overlapping entries', async () => {
    await db.exec(
      `INSERT INTO transactions (id, amount, type, date, description, is_recurring, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, NULL)`,
      ['tx-existing', 5000, 'income', '2026-06-05T12:00:00.000Z', 'Salário', '2026-06-05T12:00:00.000Z']
    );
    await setConfigValue('last_synced_at', '2026-06-01T00:00:00.000Z');

    const backup = parseBackup(sampleBackupRaw);
    await restoreBackup(backup, { mode: 'merge', userId: 'user-1' });

    const txs = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY id ASC'
    );
    expect(txs.map((t) => t.id)).toEqual(['tx-backup-1', 'tx-existing']);
    expect(txs[0].userId).toBe('user-1');

    const tags = await db.query<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL');
    expect(tags).toHaveLength(1);
    expect(tags[0].name).toBe('Lazer');

    const cards = await db.query<CreditCard>('SELECT * FROM credit_cards WHERE deleted_at IS NULL');
    expect(cards).toHaveLength(1);
    expect(cards[0].name).toBe('Itaú');

    const cats = await db.query<BudgetCategory>(
      'SELECT * FROM budget_categories WHERE deleted_at IS NULL'
    );
    expect(cats).toHaveLength(1);
    expect(cats[0].monthlyAmount).toBe(1200);

    const cfg = await db.query<{ key: string; value: string }>(
      'SELECT key, value FROM config WHERE deleted_at IS NULL'
    );
    const cfgMap = new Map(cfg.map((c) => [c.key, c.value]));
    expect(cfgMap.get('daily_divisor')).toBe('31');
    expect(cfgMap.get('last_synced_at')).toBe('2026-06-01T00:00:00.000Z');
    expect(cfgMap.get('onboarding_seen')).toBe('1');
  });

  it('replaces existing active rows (tombstoning removed rows when signed in) while restoring all backup tables', async () => {
    await db.exec(
      `INSERT INTO transactions (id, user_id, amount, type, date, description, is_recurring, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
      ['tx-old', 'user-1', 999, 'expense', '2026-06-01T12:00:00.000Z', 'Antigo', '2026-06-01T12:00:00.000Z']
    );

    const backup = parseBackup(sampleBackupRaw);
    await restoreBackup(backup, { mode: 'replace', userId: 'user-1' });

    const activeTxs = await db.query<Transaction>(
      'SELECT * FROM transactions WHERE deleted_at IS NULL'
    );
    expect(activeTxs.map((t) => t.id)).toEqual(['tx-backup-1']);

    // Old row should carry a deleted_at tombstone so Cloud Sync deletes it remotely too
    const allTxs = await db.query<Transaction>('SELECT * FROM transactions');
    const oldRow = allTxs.find((t) => t.id === 'tx-old');
    expect(oldRow?.deletedAt).toBeTruthy();
  });

  it('tombstones prior rows & non-local config and stamps effectiveUserId when replacing while signed out on a previously synced device', async () => {
    await setConfigValue('last_signed_in_user_id', 'user-a');
    await setConfigValue('cloud_migrated_user_id', 'user-a');
    await setConfigValue('last_synced_at', '2026-06-01T00:00:00.000Z');
    await setConfigValue('user_name', 'Antigo Nome', 'user-a');
    await setConfigValue('user_email', 'old@example.com', 'user-a');

    await db.exec(
      `INSERT INTO transactions (id, user_id, amount, type, date, description, is_recurring, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL)`,
      ['tx-cloud-old', 'user-a', 420, 'expense', '2026-06-02T12:00:00.000Z', 'Cloud Antigo', '2026-06-02T12:00:00.000Z']
    );

    const backup = parseBackup(sampleBackupRaw);
    // Simulate signed-out replace restore (userId = null)
    await restoreBackup(backup, { mode: 'replace', userId: null });

    const allTxs = await db.query<Transaction>('SELECT * FROM transactions');
    const oldCloudTx = allTxs.find((t) => t.id === 'tx-cloud-old');
    expect(oldCloudTx?.deletedAt).toBeTruthy();
    expect(oldCloudTx?.userId).toBe('user-a');

    const restoredTx = allTxs.find((t) => t.id === 'tx-backup-1');
    expect(restoredTx?.deletedAt).toBeNull();
    expect(restoredTx?.userId).toBe('user-a');

    const allConfig = await db.query<ConfigRow>('SELECT * FROM config');
    const cfgByKey = new Map(allConfig.map((c) => [c.key, c]));

    // Stale non-local config keys missing from backup are tombstoned with user-a
    expect(cfgByKey.get('user_name')?.deletedAt).toBeTruthy();
    expect(cfgByKey.get('user_name')?.userId).toBe('user-a');
    expect(cfgByKey.get('user_email')?.deletedAt).toBeTruthy();

    // Backup config key is active and stamped with user-a
    expect(cfgByKey.get('daily_divisor')?.deletedAt).toBeNull();
    expect(cfgByKey.get('daily_divisor')?.value).toBe('31');
    expect(cfgByKey.get('daily_divisor')?.userId).toBe('user-a');

    // Local-only sync checkpoints stay active
    expect(cfgByKey.get('last_signed_in_user_id')?.deletedAt).toBeNull();
    expect(cfgByKey.get('last_signed_in_user_id')?.value).toBe('user-a');
    expect(cfgByKey.get('cloud_migrated_user_id')?.deletedAt).toBeNull();
    expect(cfgByKey.get('last_synced_at')?.deletedAt).toBeNull();
    expect(cfgByKey.get('onboarding_seen')?.value).toBe('1');
  });

  it('hard-deletes stale non-local config keys in local-only replace mode while keeping local-only keys', async () => {
    await setConfigValue('user_name', 'Local User');
    await setConfigValue('onboarding_nudge_dismissed', '1');

    const backup = parseBackup(sampleBackupRaw);
    await restoreBackup(backup, { mode: 'replace', userId: null });

    const allConfig = await db.query<ConfigRow>('SELECT * FROM config');
    const keys = new Set(allConfig.map((c) => c.key));
    expect(keys.has('user_name')).toBe(false);
    expect(keys.has('daily_divisor')).toBe(true);
    expect(keys.has('onboarding_nudge_dismissed')).toBe(true);
    expect(keys.has('onboarding_seen')).toBe(true);
  });
});
