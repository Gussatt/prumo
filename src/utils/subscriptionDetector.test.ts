import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import {
  DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
  detectUnflaggedSubscriptions,
  normalizeSubscriptionDescription,
  parseDismissedSubscriptionsConfig,
  serializeDismissedSubscriptionsConfig,
} from './subscriptionDetector';

function makeTx(overrides: Partial<Transaction> & { id: string }): Transaction {
  return {
    amount: 55.9,
    type: 'credit',
    date: '2026-10-15T12:00:00.000Z',
    tagId: '',
    isRecurring: false,
    description: 'Netflix',
    ...overrides,
  };
}

describe('subscriptionDetector', () => {
  it('normalizes merchant descriptions across accents, punctuation, whitespace, and installment suffixes', () => {
    expect(normalizeSubscriptionDescription('  Café  São  Paulo! ')).toBe('cafe sao paulo');
    expect(normalizeSubscriptionDescription('Netflix.com (2/6)')).toBe('netflix');
    expect(normalizeSubscriptionDescription('SPOTIFY *BRASIL')).toBe('spotify brasil');
    expect(normalizeSubscriptionDescription('--- !!! ---')).toBe('');
  });

  it('detects unflagged monthly subscriptions and promotes the latest transaction', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'nf-sep',
        description: 'Netflix',
        amount: 55.9,
        date: '2026-09-15T12:00:00.000Z',
        tagId: 'tag-ent',
        cardId: 'card-1',
      }),
      makeTx({
        id: 'nf-nov',
        description: 'NETFLIX.COM',
        amount: 55.9,
        date: '2026-11-15T12:00:00.000Z',
        tagId: 'tag-ent',
        cardId: 'card-1',
      }),
      makeTx({
        id: 'nf-oct',
        description: 'Netflix ',
        amount: 55.9,
        date: '2026-10-15T12:00:00.000Z',
        tagId: 'tag-ent',
        cardId: 'card-1',
      }),
      makeTx({
        id: 'sp-1',
        description: 'Spotify',
        amount: 21.9,
        type: 'expense',
        date: '2026-10-05T12:00:00.000Z',
      }),
      makeTx({
        id: 'sp-2',
        description: 'Spotify',
        amount: 21.9,
        type: 'expense',
        date: '2026-11-05T12:00:00.000Z',
      }),
      makeTx({
        id: 'sp-3',
        description: 'Spotify',
        amount: 22.4,
        type: 'expense',
        date: '2026-12-05T12:00:00.000Z',
        recurringIndefinite: true,
      }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates[0]).toMatchObject({
      key: 'netflix',
      label: 'NETFLIX.COM',
      type: 'credit',
      tagId: 'tag-ent',
      cardId: 'card-1',
      monthlyAmount: 55.9,
      annualizedAmount: 670.8,
      averageAmount: 55.9,
      monthKeys: ['2026-09', '2026-10', '2026-11'],
      occurrenceCount: 3,
      latestTxId: 'nf-nov',
      latestDateKey: '2026-11-15',
      futureManualDuplicates: [],
    });
    expect(result.candidates[1]).toMatchObject({
      key: 'spotify',
      label: 'Spotify',
      type: 'expense',
      tagId: null,
      cardId: null,
      monthlyAmount: 22.4,
      annualizedAmount: 268.8,
      averageAmount: 22.07,
      monthKeys: ['2026-10', '2026-11', '2026-12'],
      occurrenceCount: 3,
      latestTxId: 'sp-3',
      latestDateKey: '2026-12-05',
      previousState: {
        isRecurring: false,
        recurringFrequency: null,
        recurringIndefinite: true,
        recurringCount: null,
      },
      futureManualDuplicates: [],
    });
    expect(result.totalMonthly).toBe(78.3);
    expect(result.totalAnnualized).toBe(939.6);
    expect(result.dismissedCount).toBe(0);
  });

  it('always promotes the latest transaction regardless of input array order', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'tx-dec',
        description: 'iCloud+',
        amount: 14.9,
        date: '2026-12-10T12:00:00.000Z',
        tagId: 'tag-cloud',
        cardId: 'card-nu',
      }),
      makeTx({
        id: 'tx-oct',
        description: 'iCloud',
        amount: 14.9,
        date: '2026-10-10T12:00:00.000Z',
      }),
      makeTx({
        id: 'tx-nov',
        description: 'ICLOUD!',
        amount: 14.9,
        date: '2026-11-10T12:00:00.000Z',
      }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      key: 'icloud',
      label: 'iCloud+',
      latestTxId: 'tx-dec',
      latestDateKey: '2026-12-10',
      tagId: 'tag-cloud',
      cardId: 'card-nu',
      monthKeys: ['2026-10', '2026-11', '2026-12'],
    });
  });

  it('respects minimum 100-cent tolerance floor and rejects variable amounts beyond tolerance', () => {
    const txs: Transaction[] = [
      // Small subscription with R$ 0.90 drift (within 100 cents floor even though > 5% of 10.00)
      makeTx({ id: 'small-1', description: 'Meli+', amount: 9.9, date: '2026-10-01T12:00:00.000Z' }),
      makeTx({ id: 'small-2', description: 'Meli+', amount: 10.5, date: '2026-11-01T12:00:00.000Z' }),
      makeTx({ id: 'small-3', description: 'Meli+', amount: 10.8, date: '2026-12-01T12:00:00.000Z' }),
      // Highly variable restaurant spending (rejected)
      makeTx({ id: 'var-1', description: 'Restaurante', amount: 45, date: '2026-10-04T12:00:00.000Z' }),
      makeTx({ id: 'var-2', description: 'Restaurante', amount: 120, date: '2026-11-04T12:00:00.000Z' }),
      makeTx({ id: 'var-3', description: 'Restaurante', amount: 65, date: '2026-12-04T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates.map((c) => c.key)).toEqual(['meli']);
  });

  it('rejects high-frequency daily spends by ratio (> 1.5) and per-month cap (> 2)', () => {
    const txs: Transaction[] = [
      // 3 occurrences in Dec alone -> max > 2 -> rejected
      makeTx({ id: 'u1', description: 'Uber', type: 'daily', amount: 20, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'u2', description: 'Uber', type: 'daily', amount: 20, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'u3', description: 'Uber', type: 'daily', amount: 20, date: '2026-12-01T12:00:00.000Z' }),
      makeTx({ id: 'u4', description: 'Uber', type: 'daily', amount: 20, date: '2026-12-10T12:00:00.000Z' }),
      makeTx({ id: 'u5', description: 'Uber', type: 'daily', amount: 20, date: '2026-12-20T12:00:00.000Z' }),

      // 2 in Oct, 2 in Nov, 1 in Dec = 5/3 = 1.67 > 1.5 -> rejected
      makeTx({ id: 'p1', description: 'Padaria', type: 'daily', amount: 15, date: '2026-10-02T12:00:00.000Z' }),
      makeTx({ id: 'p2', description: 'Padaria', type: 'daily', amount: 15, date: '2026-10-16T12:00:00.000Z' }),
      makeTx({ id: 'p3', description: 'Padaria', type: 'daily', amount: 15, date: '2026-11-02T12:00:00.000Z' }),
      makeTx({ id: 'p4', description: 'Padaria', type: 'daily', amount: 15, date: '2026-11-16T12:00:00.000Z' }),
      makeTx({ id: 'p5', description: 'Padaria', type: 'daily', amount: 15, date: '2026-12-02T12:00:00.000Z' }),

      // 4 occurrences across 3 months (1.33 <= 1.5, max 2 in Nov) -> accepted
      makeTx({ id: 'g1', description: 'Academia', type: 'expense', amount: 99, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'g2', description: 'Academia', type: 'expense', amount: 99, date: '2026-11-01T12:00:00.000Z' }),
      makeTx({ id: 'g3', description: 'Academia', type: 'expense', amount: 99, date: '2026-11-28T12:00:00.000Z' }),
      makeTx({ id: 'g4', description: 'Academia', type: 'expense', amount: 99, date: '2026-12-05T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates.map((c) => c.key)).toEqual(['academia']);
  });

  it('filters out deleted, virtual, occurrence, recurring, installment, income/savings, non-positive, and empty rows', () => {
    const txs: Transaction[] = [
      // Deleted
      makeTx({ id: 'd1', description: 'DelSub', amount: 30, date: '2026-10-01T12:00:00.000Z', deletedAt: '2026-12-01T00:00:00.000Z' }),
      makeTx({ id: 'd2', description: 'DelSub', amount: 30, date: '2026-11-01T12:00:00.000Z' }),
      makeTx({ id: 'd3', description: 'DelSub', amount: 30, date: '2026-12-01T12:00:00.000Z' }),

      // Virtual & occurrence
      makeTx({ id: 'virtual-1', description: 'VirtSub', amount: 30, date: '2026-10-01T12:00:00.000Z' }),
      makeTx({ id: 'v2__occ_2026-11-01', description: 'VirtSub', amount: 30, date: '2026-11-01T12:00:00.000Z' }),
      Object.assign(makeTx({ id: 'v3', description: 'VirtSub', amount: 30, date: '2026-12-01T12:00:00.000Z' }), { isOccurrence: true }),

      // Installment group
      makeTx({ id: 'i1', description: 'Notebook', amount: 300, date: '2026-10-01T12:00:00.000Z', installmentGroupId: 'grp-1' }),
      makeTx({ id: 'i2', description: 'Notebook', amount: 300, date: '2026-11-01T12:00:00.000Z', installmentGroupId: 'grp-1' }),
      makeTx({ id: 'i3', description: 'Notebook', amount: 300, date: '2026-12-01T12:00:00.000Z', installmentGroupId: 'grp-1' }),

      // Income & savings
      makeTx({ id: 'inc1', description: 'Salário', type: 'income', amount: 5000, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'inc2', description: 'Salário', type: 'income', amount: 5000, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'inc3', description: 'Salário', type: 'income', amount: 5000, date: '2026-12-05T12:00:00.000Z' }),
      makeTx({ id: 'sav1', description: 'Tesouro', type: 'savings', amount: 500, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'sav2', description: 'Tesouro', type: 'savings', amount: 500, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'sav3', description: 'Tesouro', type: 'savings', amount: 500, date: '2026-12-05T12:00:00.000Z' }),

      // Non-positive & non-finite
      makeTx({ id: 'z1', description: 'Zero', amount: 0, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'z2', description: 'Zero', amount: -10, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'z3', description: 'Zero', amount: Number.NaN, date: '2026-12-05T12:00:00.000Z' }),

      // Empty description
      makeTx({ id: 'e1', description: '   ', amount: 40, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'e2', description: '...', amount: 40, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'e3', description: '', amount: 40, date: '2026-12-05T12:00:00.000Z' }),

      // Already recurring (even if older manual rows also exist)
      makeTx({ id: 'r1', description: 'HBO Max', amount: 34.9, date: '2026-09-12T12:00:00.000Z', isRecurring: false }),
      makeTx({ id: 'r2', description: 'HBO Max', amount: 34.9, date: '2026-10-12T12:00:00.000Z', isRecurring: false }),
      makeTx({ id: 'r3', description: 'HBO Max', amount: 34.9, date: '2026-11-12T12:00:00.000Z', isRecurring: false }),
      makeTx({ id: 'r4', description: 'HBO Max', amount: 34.9, date: '2026-12-12T12:00:00.000Z', isRecurring: true, recurringFrequency: 'monthly' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates).toEqual([]);
    expect(result.totalMonthly).toBe(0);
    expect(result.totalAnnualized).toBe(0);
  });

  it('clamps lookbackMonths to 3..12 and excludes entries outside the window', () => {
    const txs: Transaction[] = [
      // 4 months ago -> outside clamped 3-month lookback from 2026-12-27
      makeTx({ id: 'o1', description: 'Prime', amount: 19.9, date: '2026-08-10T12:00:00.000Z' }),
      makeTx({ id: 'o2', description: 'Prime', amount: 19.9, date: '2026-10-10T12:00:00.000Z' }),
      makeTx({ id: 'o3', description: 'Prime', amount: 19.9, date: '2026-11-10T12:00:00.000Z' }),
    ];

    // Clamped to 3 -> windowStart = 2026-09-27 -> only 2 months in window
    expect(
      detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27', lookbackMonths: 1 }).candidates,
    ).toHaveLength(0);

    // Default 6-month lookback includes 2026-08-10 -> 3 distinct months
    expect(
      detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' }).candidates,
    ).toHaveLength(1);
  });

  it('sorts candidates by monthlyAmount descending and computes aggregate totals', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'a1', description: 'Spotify', amount: 21.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'a2', description: 'Spotify', amount: 21.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'a3', description: 'Spotify', amount: 21.9, date: '2026-12-05T12:00:00.000Z' }),

      makeTx({ id: 'b1', description: 'SmartFit', amount: 119.9, date: '2026-10-10T12:00:00.000Z' }),
      makeTx({ id: 'b2', description: 'SmartFit', amount: 119.9, date: '2026-11-10T12:00:00.000Z' }),
      makeTx({ id: 'b3', description: 'SmartFit', amount: 119.9, date: '2026-12-10T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates.map((c) => c.label)).toEqual(['SmartFit', 'Spotify']);
    expect(result.totalMonthly).toBe(141.8);
    expect(result.totalAnnualized).toBe(1701.6);
  });

  it('prevents historical double-counting and re-detection after promoting latestTxId', async () => {
    const { expandRecurringTransactions } = await import('./recurrence');
    const { WebStorageSQLFallback } = await import('../db/webStorageFallback');

    const store = new WebStorageSQLFallback();
    const baseDates = ['2026-09-15', '2026-10-15', '2026-11-15', '2026-12-15'];
    baseDates.forEach((ymd, idx) => {
      store.exec(
        `INSERT INTO transactions (
          id, amount, type, date, description, tag_id,
          is_recurring, recurring_frequency, recurring_indefinite, recurring_count,
          updated_at, deleted_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, ?, NULL)`,
        [`nf-${idx + 1}`, 55.9, 'credit', `${ymd}T12:00:00.000Z`, 'Netflix', 'tag-ent', '2026-12-20T10:00:00.000Z'],
      );
    });

    const beforeRows = store.query('SELECT * FROM transactions WHERE deleted_at IS NULL') as Array<Record<string, unknown>>;
    const toDomain = (rows: Array<Record<string, unknown>>): Transaction[] =>
      rows.map((r) => ({
        id: String(r.id),
        amount: Number(r.amount),
        type: r.type as Transaction['type'],
        date: String(r.date),
        description: String(r.description ?? ''),
        tagId: String(r.tag_id ?? ''),
        isRecurring: Boolean(r.is_recurring),
        recurringFrequency: (r.recurring_frequency as Transaction['recurringFrequency']) ?? undefined,
        recurringIndefinite:
          r.recurring_indefinite == null ? undefined : Boolean(r.recurring_indefinite),
        recurringCount: r.recurring_count == null ? undefined : Number(r.recurring_count),
      }));

    const initialTxs = toDomain(beforeRows);
    const detected = detectUnflaggedSubscriptions(initialTxs, { todayYmd: '2026-12-27' });
    expect(detected.candidates).toHaveLength(1);
    const candidate = detected.candidates[0];
    expect(candidate.latestTxId).toBe('nf-4');

    const updateSql =
      'UPDATE transactions SET is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ?, deleted_at = NULL WHERE id = ? AND deleted_at IS NULL';

    // Convert latest tx to monthly recurring
    store.exec(updateSql, [1, 'monthly', 1, null, '2026-12-27T05:00:00.000Z', candidate.latestTxId]);

    const afterConvertTxs = toDomain(
      store.query('SELECT * FROM transactions WHERE deleted_at IS NULL') as Array<Record<string, unknown>>,
    );

    // Remaining 3 historical non-recurring txs must not be re-detected
    expect(detectUnflaggedSubscriptions(afterConvertTxs, { todayYmd: '2026-12-27' }).candidates).toHaveLength(0);

    // Historical October check: still exactly 1 Netflix charge (no double-counting!)
    const octExpanded = expandRecurringTransactions(
      afterConvertTxs,
      new Date(2026, 9, 1, 0, 0, 0),
      new Date(2026, 9, 31, 23, 59, 59),
    );
    expect(octExpanded).toHaveLength(1);

    // Future January 2027 check: expands into 1 monthly recurring charge
    const janExpanded = expandRecurringTransactions(
      afterConvertTxs,
      new Date(2027, 0, 1, 0, 0, 0),
      new Date(2027, 0, 31, 23, 59, 59),
    );
    expect(janExpanded).toHaveLength(1);

    // Undo restores exact previousState and brings candidate back
    store.exec(updateSql, [
      candidate.previousState.isRecurring ? 1 : 0,
      candidate.previousState.recurringFrequency,
      candidate.previousState.recurringIndefinite == null
        ? null
        : candidate.previousState.recurringIndefinite
          ? 1
          : 0,
      candidate.previousState.recurringCount,
      '2026-12-27T05:00:02.000Z',
      candidate.latestTxId,
    ]);

    const afterUndoTxs = toDomain(
      store.query('SELECT * FROM transactions WHERE deleted_at IS NULL') as Array<Record<string, unknown>>,
    );
    expect(detectUnflaggedSubscriptions(afterUndoTxs, { todayYmd: '2026-12-27' }).candidates).toHaveLength(1);
  });

  it('merges diacritic/accent variants but does not fuzzy-merge typos', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'ac-1', description: 'Café São Paulo', amount: 49.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'ac-2', description: 'Cafe Sao Paulo', amount: 49.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'ac-3', description: 'CAFÉ  SÃO PAULO!', amount: 49.9, date: '2026-12-05T12:00:00.000Z' }),
      // Single-char typo must NOT merge with Netflix
      makeTx({ id: 'ty-1', description: 'Netflix', amount: 55.9, date: '2026-10-15T12:00:00.000Z' }),
      makeTx({ id: 'ty-2', description: 'Netflx', amount: 55.9, date: '2026-11-15T12:00:00.000Z' }),
      makeTx({ id: 'ty-3', description: 'Netflix', amount: 55.9, date: '2026-12-15T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0].key).toBe('cafe sao paulo');
    expect(result.candidates[0].latestTxId).toBe('ac-3');
  });

  it('handles leap-year lookback clamping and Dec→Jan year boundaries without timezone shift', async () => {
    const { expandRecurringTransactions } = await import('./recurrence');

    // Leap-day lookback: 2024-05-31 minus 3 months clamps to 2024-02-29
    const leapBoundaryTxs: Transaction[] = [
      makeTx({ id: 'lp-in-1', description: 'LeapPass', amount: 30, date: '2024-02-29T00:00:00.000Z' }),
      makeTx({ id: 'lp-in-2', description: 'LeapPass', amount: 30, date: '2024-03-29T12:00:00.000Z' }),
      makeTx({ id: 'lp-in-3', description: 'LeapPass', amount: 30, date: '2024-04-29T12:00:00.000Z' }),
      // 2024-02-28 falls 1 day before 2024-02-29 -> only 2 months inside window
      makeTx({ id: 'lp-out-1', description: 'MissedPass', amount: 30, date: '2024-02-28T23:59:59.000Z' }),
      makeTx({ id: 'lp-out-2', description: 'MissedPass', amount: 30, date: '2024-03-28T12:00:00.000Z' }),
      makeTx({ id: 'lp-out-3', description: 'MissedPass', amount: 30, date: '2024-04-28T12:00:00.000Z' }),
    ];

    const leapResult = detectUnflaggedSubscriptions(leapBoundaryTxs, {
      todayYmd: '2024-05-31',
      lookbackMonths: 3,
    });
    expect(leapResult.candidates.map((c) => c.key)).toEqual(['leappass']);
    expect(leapResult.candidates[0].monthKeys).toEqual(['2024-02', '2024-03', '2024-04']);

    // Dec -> Jan year rollover (2025-12 -> 2026-01 -> 2026-02)
    const yearRolloverTxs: Transaction[] = [
      makeTx({ id: 'yr-1', description: 'CloudBox', amount: 25, date: '2025-12-31T00:00:00.000Z' }),
      makeTx({ id: 'yr-2', description: 'CloudBox', amount: 25, date: '2026-01-31T12:00:00.000Z' }),
      makeTx({ id: 'yr-3', description: 'CloudBox', amount: 25, date: '2026-02-28T12:00:00.000Z' }),
    ];

    const rollover = detectUnflaggedSubscriptions(yearRolloverTxs, { todayYmd: '2026-02-28' });
    expect(rollover.candidates).toHaveLength(1);
    expect(rollover.candidates[0]).toMatchObject({
      latestTxId: 'yr-3',
      latestDateKey: '2026-02-28',
      monthKeys: ['2025-12', '2026-01', '2026-02'],
    });

    // Expanding promoted Feb 28 row forward produces exactly 1 charge in March 2026
    const promoted = yearRolloverTxs.map((tx) =>
      tx.id === 'yr-3'
        ? { ...tx, isRecurring: true, recurringFrequency: 'monthly' as const, recurringIndefinite: true }
        : tx,
    );
    const marchExpanded = expandRecurringTransactions(
      promoted,
      new Date(2026, 2, 1, 0, 0, 0),
      new Date(2026, 2, 31, 23, 59, 59),
    );
    expect(marchExpanded).toHaveLength(1);
  });

  it('enforces exact 1.5 occurrences/month cadence boundary', () => {
    // 3 occurrences across 2 distinct months => 3/2 = 1.5 (exact boundary -> accepted when minDistinctMonths = 2)
    const twoMonthExact = [
      makeTx({ id: 'e2-1', description: 'BiWeeklyLite', amount: 40, date: '2026-11-01T12:00:00.000Z' }),
      makeTx({ id: 'e2-2', description: 'BiWeeklyLite', amount: 40, date: '2026-11-25T12:00:00.000Z' }),
      makeTx({ id: 'e2-3', description: 'BiWeeklyLite', amount: 40, date: '2026-12-01T12:00:00.000Z' }),
    ];
    expect(
      detectUnflaggedSubscriptions(twoMonthExact, {
        todayYmd: '2026-12-27',
        minDistinctMonths: 2,
      }).candidates.map((c) => c.key),
    ).toEqual(['biweeklylite']);

    // 6 occurrences across 4 months => 6/4 = 1.5 (exact boundary -> accepted) vs 7/4 = 1.75 (rejected)
    const fourMonthBoundary: Transaction[] = [
      makeTx({ id: 'f6-1', description: 'ExactSix', amount: 40, date: '2026-09-01T12:00:00.000Z' }),
      makeTx({ id: 'f6-2', description: 'ExactSix', amount: 40, date: '2026-09-25T12:00:00.000Z' }),
      makeTx({ id: 'f6-3', description: 'ExactSix', amount: 40, date: '2026-10-01T12:00:00.000Z' }),
      makeTx({ id: 'f6-4', description: 'ExactSix', amount: 40, date: '2026-10-25T12:00:00.000Z' }),
      makeTx({ id: 'f6-5', description: 'ExactSix', amount: 40, date: '2026-11-01T12:00:00.000Z' }),
      makeTx({ id: 'f6-6', description: 'ExactSix', amount: 40, date: '2026-12-01T12:00:00.000Z' }),
      // Extra 7th occurrence in Nov pushes ratio to 7/4 = 1.75 -> rejected
      makeTx({ id: 'f7-1', description: 'OverSeven', amount: 40, date: '2026-09-01T12:00:00.000Z' }),
      makeTx({ id: 'f7-2', description: 'OverSeven', amount: 40, date: '2026-09-25T12:00:00.000Z' }),
      makeTx({ id: 'f7-3', description: 'OverSeven', amount: 40, date: '2026-10-01T12:00:00.000Z' }),
      makeTx({ id: 'f7-4', description: 'OverSeven', amount: 40, date: '2026-10-25T12:00:00.000Z' }),
      makeTx({ id: 'f7-5', description: 'OverSeven', amount: 40, date: '2026-11-01T12:00:00.000Z' }),
      makeTx({ id: 'f7-6', description: 'OverSeven', amount: 40, date: '2026-11-25T12:00:00.000Z' }),
      makeTx({ id: 'f7-7', description: 'OverSeven', amount: 40, date: '2026-12-01T12:00:00.000Z' }),
    ];
    expect(
      detectUnflaggedSubscriptions(fourMonthBoundary, { todayYmd: '2026-12-27' }).candidates.map((c) => c.key),
    ).toEqual(['exactsix']);
  });

  it('distinguishes 3 months inside window vs 2 inside + 1 outside (past or future)', () => {
    const txs: Transaction[] = [
      // Exact windowStart (2026-06-27) and exact todayKey (2026-12-27) -> all 3 inside
      makeTx({ id: 'in-1', description: 'InWindow', amount: 50, date: '2026-06-27T00:00:00.000Z' }),
      makeTx({ id: 'in-2', description: 'InWindow', amount: 50, date: '2026-09-27T12:00:00.000Z' }),
      makeTx({ id: 'in-3', description: 'InWindow', amount: 50, date: '2026-12-27T23:59:59.000Z' }),
      // 1 day before windowStart (2026-06-26) -> only 2 inside
      makeTx({ id: 'past-1', description: 'TooOld', amount: 50, date: '2026-06-26T12:00:00.000Z' }),
      makeTx({ id: 'past-2', description: 'TooOld', amount: 50, date: '2026-09-26T12:00:00.000Z' }),
      makeTx({ id: 'past-3', description: 'TooOld', amount: 50, date: '2026-12-26T12:00:00.000Z' }),
      // 1 day after todayKey (2026-12-28) -> only 2 inside
      makeTx({ id: 'fut-1', description: 'HasFuture', amount: 50, date: '2026-10-28T12:00:00.000Z' }),
      makeTx({ id: 'fut-2', description: 'HasFuture', amount: 50, date: '2026-11-28T12:00:00.000Z' }),
      makeTx({ id: 'fut-3', description: 'HasFuture', amount: 50, date: '2026-12-28T00:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, {
      todayYmd: '2026-12-27',
      lookbackMonths: 6,
    });
    expect(result.candidates.map((c) => c.key)).toEqual(['inwindow']);
  });

  it('honors amountToleranceRatio: 0 strictly without applying the 100-cent floor', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'ex-1', description: 'ExactSub', amount: 29.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'ex-2', description: 'ExactSub', amount: 29.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'ex-3', description: 'ExactSub', amount: 29.9, date: '2026-12-05T12:00:00.000Z' }),

      makeTx({ id: 'dr-1', description: 'PennyDrift', amount: 29.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'dr-2', description: 'PennyDrift', amount: 29.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'dr-3', description: 'PennyDrift', amount: 29.91, date: '2026-12-05T12:00:00.000Z' }),
    ];

    expect(
      detectUnflaggedSubscriptions(txs, {
        todayYmd: '2026-12-27',
        amountToleranceRatio: 0,
      }).candidates.map((c) => c.key),
    ).toEqual(['exactsub']);

    // Default tolerance still accepts the 1-cent drift (29.91 sorts before 29.90)
    expect(
      detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' }).candidates.map((c) => c.key),
    ).toEqual(['pennydrift', 'exactsub']);
  });

  it('groups multiple outflow types for the same merchant and ignores recurring income/savings', () => {
    const txs: Transaction[] = [
      // Switching payment method across credit -> expense -> daily promotes latest row's type/cardId
      makeTx({ id: 'ad-1', description: 'Adobe', type: 'credit', cardId: 'card-1', amount: 90, date: '2026-10-10T12:00:00.000Z' }),
      makeTx({ id: 'ad-2', description: 'Adobe', type: 'expense', cardId: null, amount: 90, date: '2026-11-10T12:00:00.000Z' }),
      makeTx({ id: 'ad-3', description: 'Adobe', type: 'daily', cardId: null, amount: 90, date: '2026-12-10T12:00:00.000Z' }),
      // Recurring income/savings with matching label must NOT suppress outflow detection
      makeTx({ id: 'bn-inc', description: 'Reserva', type: 'income', amount: 100, date: '2026-09-01T12:00:00.000Z', isRecurring: true, recurringFrequency: 'monthly' }),
      makeTx({ id: 'bn-sav', description: 'Reserva', type: 'savings', amount: 100, date: '2026-09-02T12:00:00.000Z', isRecurring: true, recurringFrequency: 'monthly' }),
      makeTx({ id: 'bn-1', description: 'Reserva', type: 'expense', amount: 100, date: '2026-10-02T12:00:00.000Z' }),
      makeTx({ id: 'bn-2', description: 'Reserva', type: 'expense', amount: 100, date: '2026-11-02T12:00:00.000Z' }),
      makeTx({ id: 'bn-3', description: 'Reserva', type: 'expense', amount: 100, date: '2026-12-02T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates.map((c) => c.key)).toEqual(['reserva', 'adobe']);
    const adobe = result.candidates.find((c) => c.key === 'adobe');
    expect(adobe).toMatchObject({ latestTxId: 'ad-3', type: 'daily', cardId: null });
  });

  it('ignores malformed recurring rows without frequency and expired finite recurring rules', () => {
    const txs: Transaction[] = [
      // Malformed recurring (missing recurringFrequency) must NOT suppress real unflagged rows
      makeTx({ id: 'mf-r', description: 'Disney+', amount: 43.9, date: '2026-09-05T12:00:00.000Z', isRecurring: true }),
      makeTx({ id: 'mf-1', description: 'Disney+', amount: 43.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'mf-2', description: 'Disney+', amount: 43.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'mf-3', description: 'Disney+', amount: 43.9, date: '2026-12-05T12:00:00.000Z' }),

      // Finite recurring that ended before windowStart (2026-03..2026-05 < 2026-06-27) -> does NOT suppress
      makeTx({
        id: 'exp-r',
        description: 'GymPromo',
        amount: 79,
        date: '2026-03-10T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 3,
      }),
      makeTx({ id: 'exp-1', description: 'GymPromo', amount: 79, date: '2026-10-10T12:00:00.000Z' }),
      makeTx({ id: 'exp-2', description: 'GymPromo', amount: 79, date: '2026-11-10T12:00:00.000Z' }),
      makeTx({ id: 'exp-3', description: 'GymPromo', amount: 79, date: '2026-12-10T12:00:00.000Z' }),

      // Active finite recurring still occurring within window/future -> DOES suppress
      makeTx({
        id: 'act-r',
        description: 'CourseSub',
        amount: 89,
        date: '2026-10-10T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: false,
        recurringCount: 6,
      }),
      makeTx({ id: 'act-1', description: 'CourseSub', amount: 89, date: '2026-10-11T12:00:00.000Z' }),
      makeTx({ id: 'act-2', description: 'CourseSub', amount: 89, date: '2026-11-11T12:00:00.000Z' }),
      makeTx({ id: 'act-3', description: 'CourseSub', amount: 89, date: '2026-12-11T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, {
      todayYmd: '2026-12-27',
      lookbackMonths: 6,
    });
    expect(result.candidates.map((c) => c.key)).toEqual(['gympromo', 'disney']);
  });

  it('breaks same-date ties deterministically and preserves exact non-null previousState without resurrecting soft-deleted rows', async () => {
    const { WebStorageSQLFallback } = await import('../db/webStorageFallback');

    const txs: Transaction[] = [
      makeTx({ id: 'tb-1', description: 'Figma', amount: 75, date: '2026-10-12T12:00:00.000Z' }),
      makeTx({ id: 'tb-2', description: 'Figma', amount: 75, date: '2026-11-12T12:00:00.000Z' }),
      makeTx({
        id: 'tb-a',
        description: 'Figma',
        amount: 75,
        date: '2026-12-12T12:00:00.000Z',
        updatedAt: '2026-12-12T10:00:00.000Z',
      }),
      makeTx({
        id: 'tb-b',
        description: 'Figma',
        amount: 75,
        date: '2026-12-12T12:00:00.000Z',
        updatedAt: '2026-12-12T15:00:00.000Z',
        recurringFrequency: 'yearly',
        recurringIndefinite: false,
        recurringCount: 3,
      }),
    ];

    // Falls back safely when todayYmd is invalid (returns array without throwing)
    expect(() => detectUnflaggedSubscriptions(txs, { todayYmd: '2026-02-30' })).not.toThrow();

    const detected = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(detected.candidates).toHaveLength(1);
    const candidate = detected.candidates[0];
    expect(candidate.latestTxId).toBe('tb-b');
    expect(candidate.previousState).toEqual({
      isRecurring: false,
      recurringFrequency: 'yearly',
      recurringIndefinite: false,
      recurringCount: 3,
    });

    const store = new WebStorageSQLFallback();
    const updateSql =
      'UPDATE transactions SET is_recurring = ?, recurring_frequency = ?, recurring_indefinite = ?, recurring_count = ?, updated_at = ?, deleted_at = NULL WHERE id = ? AND deleted_at IS NULL';

    store.exec(
      `INSERT INTO transactions (
        id, amount, type, date, description, tag_id,
        is_recurring, recurring_frequency, recurring_indefinite, recurring_count,
        updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 'yearly', 0, 3, ?, NULL)`,
      ['tb-b', 75, 'credit', '2026-12-12T12:00:00.000Z', 'Figma', '', '2026-12-12T15:00:00.000Z'],
    );
    store.exec(
      `INSERT INTO transactions (
        id, amount, type, date, description, tag_id,
        is_recurring, recurring_frequency, recurring_indefinite, recurring_count,
        updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, 0, NULL, 1, NULL, ?, ?)`,
      ['tb-del', 75, 'credit', '2026-12-12T12:00:00.000Z', 'Figma', '', '2026-12-12T15:00:00.000Z', '2026-12-20T00:00:00.000Z'],
    );

    // Convert -> Undo restores exact previousState columns
    store.exec(updateSql, [1, 'monthly', 1, null, '2026-12-27T05:00:00.000Z', 'tb-b']);
    store.exec(updateSql, [
      candidate.previousState.isRecurring ? 1 : 0,
      candidate.previousState.recurringFrequency,
      candidate.previousState.recurringIndefinite == null
        ? null
        : candidate.previousState.recurringIndefinite
          ? 1
          : 0,
      candidate.previousState.recurringCount,
      '2026-12-27T05:00:03.000Z',
      'tb-b',
    ]);

    const restored = store.query('SELECT * FROM transactions WHERE id = ?', ['tb-b'])[0];
    expect(restored).toMatchObject({
      is_recurring: 0,
      recurring_frequency: 'yearly',
      recurring_indefinite: 0,
      recurring_count: 3,
      deleted_at: null,
    });

    // Attempting to update a soft-deleted row must NOT resurrect it
    store.exec(updateSql, [1, 'monthly', 1, null, '2026-12-27T05:00:04.000Z', 'tb-del']);
    const deletedRow = store.query('SELECT * FROM transactions WHERE id = ?', ['tb-del'])[0];
    expect(deletedRow.deleted_at).toBe('2026-12-20T00:00:00.000Z');
    expect(deletedRow.is_recurring).toBe(0);
  });

  it('normalizes gateway prefixes, domain TLDs, hashes, trailing BR, and preserves short numbers and brand words', () => {
    // Domain TLDs (longest first, non-alnum boundary)
    expect(normalizeSubscriptionDescription('Netflix.com.br')).toBe('netflix');
    expect(normalizeSubscriptionDescription('Netflix.com/bill')).toBe('netflix bill');
    expect(normalizeSubscriptionDescription('Battle.net')).toBe('battle');
    expect(normalizeSubscriptionDescription('Fly.io')).toBe('fly');
    expect(normalizeSubscriptionDescription('Linear.app')).toBe('linear');

    // Gateway prefixes (repeatedly stripped, fallback if empty)
    expect(normalizeSubscriptionDescription('PagSeguro *Netflix')).toBe('netflix');
    expect(normalizeSubscriptionDescription('PayPal * Spotify.com')).toBe('spotify');
    expect(normalizeSubscriptionDescription('PAG*iCloud')).toBe('icloud');
    expect(normalizeSubscriptionDescription('MP*Meli+')).toBe('meli');
    expect(normalizeSubscriptionDescription('PG *Amazon Prime')).toBe('amazon prime');
    expect(normalizeSubscriptionDescription('PIX MP* Netflix.com.br')).toBe('netflix');
    expect(normalizeSubscriptionDescription('Pag*')).toBe('pag');

    // Long numbers (>= 4 digits) & alphanumeric hashes (>= 6 chars with digits) stripped
    expect(normalizeSubscriptionDescription('Netflix 2026 a1b2c3 998877')).toBe('netflix');
    expect(normalizeSubscriptionDescription('Spotify tx99ab12 1234')).toBe('spotify');
    // Fallback to pre-hash tokens when all tokens would be stripped
    expect(normalizeSubscriptionDescription('123456')).toBe('123456');
    expect(normalizeSubscriptionDescription('a1b2c3')).toBe('a1b2c3');

    // Short meaningful numbers preserved
    expect(normalizeSubscriptionDescription('Microsoft 365')).toBe('microsoft 365');
    expect(normalizeSubscriptionDescription('99 Pop')).toBe('99 pop');
    expect(normalizeSubscriptionDescription('F1 TV')).toBe('f1 tv');

    // Trailing 'br' stripped only when >= 2 tokens exist
    expect(normalizeSubscriptionDescription('NETFLIX.COM BR')).toBe('netflix');
    expect(normalizeSubscriptionDescription('BR')).toBe('br');

    // Brand words & non-trailing words kept intact
    expect(normalizeSubscriptionDescription('apple')).toBe('apple');
    expect(normalizeSubscriptionDescription('comercio')).toBe('comercio');
    expect(normalizeSubscriptionDescription('SPOTIFY *BRASIL')).toBe('spotify brasil');
  });

  it('suppresses fuzzy manual variants when a canonical recurring rule exists', () => {
    const txs: Transaction[] = [
      makeTx({
        id: 'rec-nf',
        description: 'Netflix',
        amount: 55.9,
        date: '2026-08-15T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
      }),
      makeTx({ id: 'man-1', description: 'NETFLIX.COM BR', amount: 55.9, date: '2026-10-15T12:00:00.000Z' }),
      makeTx({ id: 'man-2', description: 'PagSeguro *Netflix', amount: 55.9, date: '2026-11-15T12:00:00.000Z' }),
      makeTx({ id: 'man-3', description: 'PIX Netflix.com.br 2026', amount: 55.9, date: '2026-12-15T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates).toEqual([]);
    expect(result.dismissedCount).toBe(0);
  });

  it('parses and serializes dismissed subscription keys safely', () => {
    expect(parseDismissedSubscriptionsConfig(undefined)).toEqual([]);
    expect(parseDismissedSubscriptionsConfig(null)).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('not-json')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('{"key":"netflix"}')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('"netflix"')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('123')).toEqual([]);

    const raw = JSON.stringify([
      '  Spotify  ',
      'NETFLIX',
      'spotify',
      '',
      '   ',
      123,
      null,
      '__proto__',
      'Constructor',
      'PROTOTYPE',
      'amazon prime',
    ]);
    expect(parseDismissedSubscriptionsConfig(raw)).toEqual(['amazon prime', 'netflix', 'spotify']);

    const serialized = serializeDismissedSubscriptionsConfig([
      '  Spotify ',
      '__proto__',
      'constructor',
      'prototype',
      'netflix',
      'NETFLIX',
      '',
    ]);
    expect(serialized).toBe('["netflix","spotify"]');
  });

  it('filters dismissedKeys and tracks dismissedCount accurately', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'nf-1', description: 'Netflix', amount: 55.9, date: '2026-10-15T12:00:00.000Z' }),
      makeTx({ id: 'nf-2', description: 'Netflix', amount: 55.9, date: '2026-11-15T12:00:00.000Z' }),
      makeTx({ id: 'nf-3', description: 'Netflix', amount: 55.9, date: '2026-12-15T12:00:00.000Z' }),
      makeTx({ id: 'sp-1', description: 'Spotify', amount: 21.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'sp-2', description: 'Spotify', amount: 21.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'sp-3', description: 'Spotify', amount: 21.9, date: '2026-12-05T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, {
      todayYmd: '2026-12-27',
      dismissedKeys: ['  NETFLIX ', 'nonexistent'],
    });
    expect(result.candidates.map((c) => c.key)).toEqual(['spotify']);
    expect(result.dismissedCount).toBe(1);
    expect(result.totalMonthly).toBe(21.9);
    expect(result.totalAnnualized).toBe(262.8);
  });

  it('collects futureManualDuplicates sorted deterministically without leaking into historical window metrics', () => {
    const txs: Transaction[] = [
      makeTx({ id: 'nf-1', description: 'Netflix', amount: 55.9, date: '2026-10-15T12:00:00.000Z' }),
      makeTx({ id: 'nf-2', description: 'Netflix', amount: 55.9, date: '2026-11-15T12:00:00.000Z' }),
      makeTx({ id: 'nf-3', description: 'Netflix', amount: 55.9, date: '2026-12-15T12:00:00.000Z' }),
      // Eligible future manual duplicates (different order to verify dateKey asc, id asc sorting)
      makeTx({ id: 'fut-b', description: 'NETFLIX.COM BR', amount: 59.9, date: '2027-01-15T12:00:00.000Z' }),
      makeTx({ id: 'fut-a', description: 'PagSeguro *Netflix', amount: 55.9, date: '2027-01-15T12:00:00.000Z' }),
      makeTx({ id: 'fut-c', description: 'Netflix', amount: 64.9, date: '2027-02-15T12:00:00.000Z' }),
      // Ineligible future rows (must be ignored)
      makeTx({ id: 'fut-del', description: 'Netflix', amount: 55.9, date: '2027-01-20T12:00:00.000Z', deletedAt: '2026-12-26T00:00:00.000Z' }),
      makeTx({ id: 'virtual-fut', description: 'Netflix', amount: 55.9, date: '2027-01-20T12:00:00.000Z' }),
      makeTx({ id: 'fut__occ_2027-01-20', description: 'Netflix', amount: 55.9, date: '2027-01-20T12:00:00.000Z' }),
      Object.assign(makeTx({ id: 'fut-occ', description: 'Netflix', amount: 55.9, date: '2027-01-20T12:00:00.000Z' }), { isOccurrence: true }),
      makeTx({ id: 'fut-inst', description: 'Netflix', amount: 55.9, date: '2027-01-20T12:00:00.000Z', installmentGroupId: 'grp-f' }),
      makeTx({ id: 'fut-inc', description: 'Netflix', type: 'income', amount: 55.9, date: '2027-01-20T12:00:00.000Z' }),
      // Unsafe amount must be ignored cleanly
      makeTx({ id: 'unsafe-amt', description: 'Netflix', amount: 1e20, date: '2027-03-15T12:00:00.000Z' }),
      // Only 2 past months + 1 future month -> must NOT become a candidate
      makeTx({ id: 'two-1', description: 'OnlyTwoPast', amount: 30, date: '2026-11-10T12:00:00.000Z' }),
      makeTx({ id: 'two-2', description: 'OnlyTwoPast', amount: 30, date: '2026-12-10T12:00:00.000Z' }),
      makeTx({ id: 'two-fut', description: 'OnlyTwoPast', amount: 30, date: '2027-01-10T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      key: 'netflix',
      monthlyAmount: 55.9,
      occurrenceCount: 3,
      monthKeys: ['2026-10', '2026-11', '2026-12'],
      latestTxId: 'nf-3',
      latestDateKey: '2026-12-15',
      futureManualDuplicates: [
        { id: 'fut-a', dateKey: '2027-01-15', amount: 55.9 },
        { id: 'fut-b', dateKey: '2027-01-15', amount: 59.9 },
        { id: 'fut-c', dateKey: '2027-02-15', amount: 64.9 },
      ],
    });
  });

  it('persists, updates, and resets dismissed keys atomically via config table in WebStorageSQLFallback', async () => {
    const { WebStorageSQLFallback } = await import('../db/webStorageFallback');

    const store = new WebStorageSQLFallback();
    const upsertConfigSql = `INSERT INTO config (key, user_id, value, updated_at, deleted_at)
       VALUES (?, ?, ?, ?, NULL)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         user_id = COALESCE(excluded.user_id, config.user_id),
         updated_at = excluded.updated_at,
         deleted_at = NULL`;

    const txs: Transaction[] = [
      makeTx({ id: 'n1', description: 'Netflix', amount: 55.9, date: '2026-10-15T12:00:00.000Z' }),
      makeTx({ id: 'n2', description: 'Netflix', amount: 55.9, date: '2026-11-15T12:00:00.000Z' }),
      makeTx({ id: 'n3', description: 'Netflix', amount: 55.9, date: '2026-12-15T12:00:00.000Z' }),
      makeTx({ id: 's1', description: 'Spotify', amount: 21.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 's2', description: 'Spotify', amount: 21.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 's3', description: 'Spotify', amount: 21.9, date: '2026-12-05T12:00:00.000Z' }),
    ];

    const readDismissed = (): string[] => {
      const rows = store.query(
        'SELECT value FROM config WHERE key = ? AND deleted_at IS NULL',
        [DISMISSED_SUBSCRIPTIONS_CONFIG_KEY],
      );
      return parseDismissedSubscriptionsConfig(rows[0]?.value as string | undefined);
    };

    // Atomic dismiss of 'netflix'
    await store.withTransaction(async () => {
      const current = new Set(readDismissed());
      current.add('netflix');
      store.exec(upsertConfigSql, [
        DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
        'user-1',
        serializeDismissedSubscriptionsConfig(current),
        '2026-12-27T10:00:00.000Z',
      ]);
    });

    const afterDismissKeys = readDismissed();
    expect(afterDismissKeys).toEqual(['netflix']);
    const afterDismissAudit = detectUnflaggedSubscriptions(txs, {
      todayYmd: '2026-12-27',
      dismissedKeys: afterDismissKeys,
    });
    expect(afterDismissAudit.candidates.map((c) => c.key)).toEqual(['spotify']);
    expect(afterDismissAudit.dismissedCount).toBe(1);

    // Atomic dismiss of 'spotify', then undo of 'netflix'
    await store.withTransaction(async () => {
      const current = new Set(readDismissed());
      current.add('spotify');
      store.exec(upsertConfigSql, [
        DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
        'user-1',
        serializeDismissedSubscriptionsConfig(current),
        '2026-12-27T10:00:01.000Z',
      ]);
    });
    expect(readDismissed()).toEqual(['netflix', 'spotify']);

    await store.withTransaction(async () => {
      const current = new Set(readDismissed());
      current.delete('netflix');
      store.exec(upsertConfigSql, [
        DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
        null,
        serializeDismissedSubscriptionsConfig(current),
        '2026-12-27T10:00:02.000Z',
      ]);
    });
    expect(readDismissed()).toEqual(['spotify']);
    const rowAfterNullUser = store.query('SELECT * FROM config WHERE key = ?', [
      DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
    ])[0];
    expect(rowAfterNullUser.user_id).toBe('user-1');

    // Reset all dismissed
    await store.withTransaction(async () => {
      store.exec(upsertConfigSql, [
        DISMISSED_SUBSCRIPTIONS_CONFIG_KEY,
        null,
        '[]',
        '2026-12-27T10:00:03.000Z',
      ]);
    });
    expect(readDismissed()).toEqual([]);
    const afterResetAudit = detectUnflaggedSubscriptions(txs, {
      todayYmd: '2026-12-27',
      dismissedKeys: readDismissed(),
    });
    expect(afterResetAudit.candidates.map((c) => c.key)).toEqual(['netflix', 'spotify']);
    expect(afterResetAudit.dismissedCount).toBe(0);
  });

  it('preserves brand tokens containing digits while still stripping hashes and handling empty/nullish inputs', () => {
    // Explicit requested cases & nested/PIX* gateway prefixes
    expect(normalizeSubscriptionDescription('Netflix')).toBe('netflix');
    expect(normalizeSubscriptionDescription('NETFLIX.COM')).toBe('netflix');
    expect(normalizeSubscriptionDescription('NETFLIX.COM BR')).toBe('netflix');
    expect(normalizeSubscriptionDescription('Netflix.com.br')).toBe('netflix');
    expect(normalizeSubscriptionDescription('MP*Spotify.com')).toBe('spotify');
    expect(normalizeSubscriptionDescription('PAG*Spotify.app')).toBe('spotify');
    expect(normalizeSubscriptionDescription('PG*Spotify.net')).toBe('spotify');
    expect(normalizeSubscriptionDescription('PAYPAL*Spotify.io')).toBe('spotify');
    expect(normalizeSubscriptionDescription('PIX Academia SmartFit')).toBe('academia smartfit');
    expect(normalizeSubscriptionDescription('PIX*Netflix.com.br')).toBe('netflix');
    expect(normalizeSubscriptionDescription('MP* PAG* Netflix.com')).toBe('netflix');
    expect(normalizeSubscriptionDescription('Netflix 482910')).toBe('netflix');
    expect(normalizeSubscriptionDescription('Spotify AB12CD34')).toBe('spotify');
    expect(normalizeSubscriptionDescription('Office 365')).toBe('office 365');
    expect(normalizeSubscriptionDescription('BR')).toBe('br');
    expect(normalizeSubscriptionDescription('apple')).toBe('apple');
    expect(normalizeSubscriptionDescription('comercio')).toBe('comercio');
    expect(normalizeSubscriptionDescription('SPOTIFY *BRASIL')).toBe('spotify brasil');
    expect(normalizeSubscriptionDescription('Disney+')).toBe('disney');
    expect(normalizeSubscriptionDescription('99 POP')).toBe('99 pop');

    // Empty, nullish, and symbols-only inputs
    expect(normalizeSubscriptionDescription('')).toBe('');
    expect(normalizeSubscriptionDescription('   ')).toBe('');
    expect(normalizeSubscriptionDescription(null as unknown as string)).toBe('');
    expect(normalizeSubscriptionDescription(undefined as unknown as string)).toBe('');
    expect(normalizeSubscriptionDescription('*** ... ///')).toBe('');

    // Real brand tokens with digits must NOT be over-stripped when paired with other words
    expect(normalizeSubscriptionDescription('1Password')).toBe('1password');
    expect(normalizeSubscriptionDescription('1Password Family')).toBe('1password family');
    expect(normalizeSubscriptionDescription('1Password 2026')).toBe('1password');
    expect(normalizeSubscriptionDescription('Office365 Personal')).toBe('office365 personal');
    expect(normalizeSubscriptionDescription('99Food Entrega')).toBe('99food entrega');
    expect(normalizeSubscriptionDescription('123Milhas Clube')).toBe('123milhas clube');
    expect(normalizeSubscriptionDescription('4Shared Pro')).toBe('4shared pro');
    expect(normalizeSubscriptionDescription('PlayStation5 Plus')).toBe('playstation5 plus');
    expect(normalizeSubscriptionDescription('C6Bank Plano')).toBe('c6bank plano');
    expect(normalizeSubscriptionDescription('iCloud2TB')).toBe('icloud2tb');

    // Hash-like alphanumeric tokens still stripped (long digit run, hex+digit, 3+ alternations)
    expect(normalizeSubscriptionDescription('Netflix inv12345 dead01 q9w8e7')).toBe('netflix');
    expect(normalizeSubscriptionDescription('Spotify ab12cd tx9912')).toBe('spotify');
    // Known trade-off: leading 4-digit year token matches /^\d{4,}$/ rule
    expect(normalizeSubscriptionDescription('2026 Club')).toBe('club');
  });

  it('does not count dismissed merchants that are outside lookback or already active recurring', () => {
    const txs: Transaction[] = [
      // Inside window -> counts toward dismissedCount
      makeTx({ id: 'in-1', description: 'Netflix', amount: 55.9, date: '2026-10-15T12:00:00.000Z' }),
      makeTx({ id: 'in-2', description: 'Netflix', amount: 55.9, date: '2026-11-15T12:00:00.000Z' }),
      makeTx({ id: 'in-3', description: 'Netflix', amount: 55.9, date: '2026-12-15T12:00:00.000Z' }),
      // Outside 6-month lookback (before 2026-06-27) -> must NOT count toward dismissedCount
      makeTx({ id: 'old-1', description: 'OldGym', amount: 90, date: '2026-01-10T12:00:00.000Z' }),
      makeTx({ id: 'old-2', description: 'OldGym', amount: 90, date: '2026-02-10T12:00:00.000Z' }),
      makeTx({ id: 'old-3', description: 'OldGym', amount: 90, date: '2026-03-10T12:00:00.000Z' }),
      // Already active recurring -> suppressed by activeRecurringKeys before dismissed check
      makeTx({ id: 'rec-sp', description: 'Spotify', amount: 21.9, date: '2026-08-05T12:00:00.000Z', isRecurring: true, recurringFrequency: 'monthly' }),
      makeTx({ id: 'sp-1', description: 'Spotify', amount: 21.9, date: '2026-10-05T12:00:00.000Z' }),
      makeTx({ id: 'sp-2', description: 'Spotify', amount: 21.9, date: '2026-11-05T12:00:00.000Z' }),
      makeTx({ id: 'sp-3', description: 'Spotify', amount: 21.9, date: '2026-12-05T12:00:00.000Z' }),
    ];

    const result = detectUnflaggedSubscriptions(txs, {
      todayYmd: '2026-12-27',
      lookbackMonths: 6,
      dismissedKeys: ['netflix', 'oldgym', 'spotify'],
    });
    expect(result.candidates).toEqual([]);
    expect(result.dismissedCount).toBe(1);
  });

  it('handles local Date timezone boundaries, fuzzy future duplicates, malformed future recurring, and legacy null recurringIndefinite', () => {
    const txs: Transaction[] = [
      // Past 3 months (including Dec 27 late evening local Date which is Dec 28 UTC in America/Sao_Paulo)
      makeTx({ id: 'nf-1', description: 'Netflix', amount: 55.9, date: '2026-10-27T12:00:00.000Z' }),
      makeTx({ id: 'nf-2', description: 'Netflix', amount: 55.9, date: '2026-11-27T12:00:00.000Z' }),
      makeTx({
        id: 'nf-3',
        description: 'Netflix',
        amount: 55.9,
        date: new Date(2026, 11, 27, 23, 30, 0),
        recurringIndefinite: null as unknown as boolean,
      }),
      // Local Dec 28 00:15 -> strictly future (dateKey '2026-12-28' > '2026-12-27')
      makeTx({
        id: 'fut-local',
        description: 'PIX*NETFLIX.COM BR',
        amount: 55.9,
        type: 'expense',
        date: new Date(2026, 11, 28, 0, 15, 0),
      }),
      // Future malformed recurring (isRecurring=true, missing frequency) must NOT enter futureManualDuplicates
      makeTx({
        id: 'fut-rec-malformed',
        description: 'Netflix',
        amount: 55.9,
        date: '2027-01-10T12:00:00.000Z',
        isRecurring: true,
      }),
    ];

    const result = detectUnflaggedSubscriptions(txs, { todayYmd: '2026-12-27' });
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      key: 'netflix',
      monthlyAmount: 55.9,
      averageAmount: 55.9,
      occurrenceCount: 3,
      monthKeys: ['2026-10', '2026-11', '2026-12'],
      latestTxId: 'nf-3',
      latestDateKey: '2026-12-27',
      previousState: {
        isRecurring: false,
        recurringFrequency: null,
        recurringIndefinite: null,
        recurringCount: null,
      },
      futureManualDuplicates: [
        { id: 'fut-local', dateKey: '2026-12-28', amount: 55.9 },
      ],
    });
  });

  it('rejects additional non-array JSON primitives and whitespace-only strings in config parser', () => {
    expect(parseDismissedSubscriptionsConfig('   \n\t  ')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('null')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('true')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('false')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig('["a",')).toEqual([]);
    expect(parseDismissedSubscriptionsConfig(JSON.stringify([{}, [], true, '  ', 'HBO Max', 'hbo max']))).toEqual([
      'hbo max',
    ]);
  });
});
