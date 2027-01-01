import { describe, expect, it } from 'vitest';
import type { PluggyAccountSummary } from './pluggyPassport';
import { computePluggyLedgerDrift } from './pluggyDrift';

function makeAccount(
  overrides: Partial<PluggyAccountSummary> & Pick<PluggyAccountSummary, 'id' | 'itemId'>,
): PluggyAccountSummary {
  return {
    type: 'BANK',
    name: 'Conta Corrente',
    balance: 0,
    ...overrides,
  };
}

describe('computePluggyLedgerDrift', () => {
  it('returns null when accounts list is empty', () => {
    expect(computePluggyLedgerDrift([], 500, '2027-01-01T12:00:00Z')).toBeNull();
  });

  it('returns null when only CREDIT accounts exist', () => {
    const accounts = [
      makeAccount({ id: 'c1', itemId: 'item-1', type: 'CREDIT', balance: 1200 }),
    ];
    expect(computePluggyLedgerDrift(accounts, 500, '2027-01-01T12:00:00Z')).toBeNull();
  });

  it('returns null when ledgerTodayBalance is NaN or Infinity', () => {
    const accounts = [makeAccount({ id: 'b1', itemId: 'item-1', balance: 100 })];
    expect(computePluggyLedgerDrift(accounts, Number.NaN, null)).toBeNull();
    expect(computePluggyLedgerDrift(accounts, Number.POSITIVE_INFINITY, null)).toBeNull();
    expect(computePluggyLedgerDrift(accounts, Number.NEGATIVE_INFINITY, null)).toBeNull();
  });

  it('returns null when all BANK accounts have non-finite balances', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: 'item-1', balance: Number.NaN }),
      makeAccount({ id: 'b2', itemId: 'item-2', balance: Number.POSITIVE_INFINITY }),
    ];
    expect(computePluggyLedgerDrift(accounts, 100, null)).toBeNull();
  });

  it('sums only BANK accounts in integer cents and avoids float drift', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: 'item-1', balance: 0.1 }),
      makeAccount({ id: 'b2', itemId: 'item-2', balance: 0.2 }),
      makeAccount({ id: 'c1', itemId: 'item-1', type: 'CREDIT', balance: 999.99 }),
    ];
    const result = computePluggyLedgerDrift(accounts, 0.3, '2027-01-01T12:00:00Z');
    expect(result).toEqual({
      bankTotalCents: 30,
      ledgerTodayCents: 30,
      driftCents: 0,
      accountCount: 2,
      snapshotUpdatedAt: '2027-01-01T12:00:00Z',
      isAligned: true,
    });
    expect(Object.is(result?.driftCents, 0)).toBe(true);
  });

  it('excludes duplicate itemIds case-insensitively and trims whitespace', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: 'Item-Alpha', balance: 1500.5 }),
      makeAccount({ id: 'b2', itemId: 'item-dup', balance: 1500.5 }),
      makeAccount({ id: 'b3', itemId: 'item-beta', balance: 499.5 }),
    ];
    const result = computePluggyLedgerDrift(accounts, 1800, '2027-01-01T12:00:00Z', [
      '  ITEM-DUP  ',
    ]);
    expect(result).toEqual({
      bankTotalCents: 200000,
      ledgerTodayCents: 180000,
      driftCents: 20000,
      accountCount: 2,
      snapshotUpdatedAt: '2027-01-01T12:00:00Z',
      isAligned: false,
    });
  });

  it('returns null when every BANK account belongs to a duplicate item', () => {
    const accounts = [makeAccount({ id: 'b1', itemId: 'item-dup', balance: 250 })];
    expect(computePluggyLedgerDrift(accounts, 250, null, ['ITEM-DUP'])).toBeNull();
  });

  it('applies the R$ 1,00 (100 cents) alignment threshold symmetrically', () => {
    const accounts = [makeAccount({ id: 'b1', itemId: 'item-1', balance: 1000 })];

    const plus100 = computePluggyLedgerDrift(accounts, 999, null);
    expect(plus100?.driftCents).toBe(100);
    expect(plus100?.isAligned).toBe(true);

    const minus100 = computePluggyLedgerDrift(accounts, 1001, null);
    expect(minus100?.driftCents).toBe(-100);
    expect(minus100?.isAligned).toBe(true);

    const plus101 = computePluggyLedgerDrift(accounts, 998.99, null);
    expect(plus101?.driftCents).toBe(101);
    expect(plus101?.isAligned).toBe(false);

    const minus101 = computePluggyLedgerDrift(accounts, 1001.01, null);
    expect(minus101?.driftCents).toBe(-101);
    expect(minus101?.isAligned).toBe(false);
  });

  it('handles negative bank overdraft and negative ledger balances', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: 'item-1', balance: -250.75 }),
      makeAccount({ id: 'b2', itemId: 'item-2', balance: 100.25 }),
    ];
    const result = computePluggyLedgerDrift(accounts, -200, '   ');
    expect(result).toEqual({
      bankTotalCents: -15050,
      ledgerTodayCents: -20000,
      driftCents: 4950,
      accountCount: 2,
      snapshotUpdatedAt: null,
      isAligned: false,
    });
  });

  it('skips invalid NaN balances while keeping valid BANK accounts', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: 'item-1', balance: Number.NaN }),
      makeAccount({ id: 'b2', itemId: 'item-2', balance: 0 }),
    ];
    const result = computePluggyLedgerDrift(accounts, -0, null);
    expect(result).toEqual({
      bankTotalCents: 0,
      ledgerTodayCents: 0,
      driftCents: 0,
      accountCount: 1,
      snapshotUpdatedAt: null,
      isAligned: true,
    });
    expect(Object.is(result?.bankTotalCents, 0)).toBe(true);
    expect(Object.is(result?.ledgerTodayCents, 0)).toBe(true);
    expect(Object.is(result?.driftCents, 0)).toBe(true);
  });

  it('rejects 1e16 and MAX_SAFE_INTEGER ledger balances and skips unsafe account balances', () => {
    const validAccounts = [makeAccount({ id: 'b1', itemId: 'item-1', balance: 500 })];
    expect(computePluggyLedgerDrift(validAccounts, 1e16, null)).toBeNull();
    expect(computePluggyLedgerDrift(validAccounts, -1e16, null)).toBeNull();
    expect(computePluggyLedgerDrift(validAccounts, Number.MAX_SAFE_INTEGER, null)).toBeNull();
    expect(computePluggyLedgerDrift(validAccounts, -Number.MAX_SAFE_INTEGER, null)).toBeNull();

    const mixedAccounts = [
      makeAccount({ id: 'b1', itemId: 'item-1', balance: 1e16 }),
      makeAccount({ id: 'b2', itemId: 'item-2', balance: Number.MAX_SAFE_INTEGER }),
      makeAccount({ id: 'b3', itemId: 'item-3', balance: -1e16 }),
      makeAccount({ id: 'b4', itemId: 'item-4', balance: 250.5 }),
    ];
    const result = computePluggyLedgerDrift(mixedAccounts, 250.5, null);
    expect(result).toEqual({
      bankTotalCents: 25050,
      ledgerTodayCents: 25050,
      driftCents: 0,
      accountCount: 1,
      snapshotUpdatedAt: null,
      isAligned: true,
    });
  });

  it('clamps multi-account cent overflow to MAX_SAFE_INTEGER without NaN or unsafe floats', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: 'item-1', balance: 6e13 }),
      makeAccount({ id: 'b2', itemId: 'item-2', balance: 6e13 }),
    ];
    const result = computePluggyLedgerDrift(accounts, 0, null);
    expect(result).not.toBeNull();
    expect(result?.bankTotalCents).toBe(Number.MAX_SAFE_INTEGER);
    expect(result?.driftCents).toBe(Number.MAX_SAFE_INTEGER);
    expect(Number.isSafeInteger(result?.bankTotalCents)).toBe(true);
    expect(Number.isSafeInteger(result?.driftCents)).toBe(true);
    expect(result?.accountCount).toBe(2);
    expect(result?.isAligned).toBe(false);
  });

  it('normalizes -0 and sub-cent negative balances to positive 0', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: 'item-1', balance: -0 }),
      makeAccount({ id: 'b2', itemId: 'item-2', balance: -0.004 }),
    ];
    const result = computePluggyLedgerDrift(accounts, -0.004, null);
    expect(result).toEqual({
      bankTotalCents: 0,
      ledgerTodayCents: 0,
      driftCents: 0,
      accountCount: 2,
      snapshotUpdatedAt: null,
      isAligned: true,
    });
    expect(Object.is(result?.bankTotalCents, 0)).toBe(true);
    expect(Object.is(result?.ledgerTodayCents, 0)).toBe(true);
    expect(Object.is(result?.driftCents, 0)).toBe(true);
  });

  it('matches duplicateItemIds against whitespace-padded itemId and ignores blank entries', () => {
    const accounts = [
      makeAccount({ id: 'b1', itemId: '  item-dup  ', balance: 900 }),
      makeAccount({ id: 'b2', itemId: 'item-keep', balance: 300 }),
    ];
    const result = computePluggyLedgerDrift(accounts, 300, null, ['', '   ', 'ITEM-DUP']);
    expect(result).toEqual({
      bankTotalCents: 30000,
      ledgerTodayCents: 30000,
      driftCents: 0,
      accountCount: 1,
      snapshotUpdatedAt: null,
      isAligned: true,
    });
  });
});
