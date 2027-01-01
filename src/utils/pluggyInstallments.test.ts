import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import type { PluggyRawTransaction } from './pluggyPassport';
import {
  buildRemainingInstallmentProjections,
  extractPluggyInstallmentInfo,
  findExistingInstallmentMatch,
} from './pluggyInstallments';

function makeTx(overrides: Partial<PluggyRawTransaction> = {}): PluggyRawTransaction {
  return {
    id: 'tx-1',
    accountId: 'acc-cc-1',
    description: 'Loja Exemplo',
    amount: 199.9,
    date: '2026-03-15T00:00:00.000Z',
    type: 'DEBIT',
    status: 'POSTED',
    ...overrides,
  };
}

function makeLocalTx(overrides: Partial<Transaction> = {}): Transaction {
  return {
    id: 'local-1',
    amount: 199.9,
    type: 'credit',
    date: '2026-03-15T12:00:00.000Z',
    tagId: 'tag-1',
    cardId: 'card-nu',
    isRecurring: false,
    description: 'Loja Exemplo (2/6)',
    installmentGroupId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    installmentIndex: 2,
    installmentTotal: 6,
    ...overrides,
  };
}

describe('extractPluggyInstallmentInfo', () => {
  it('prefers creditCardMetadata installmentNumber, totalInstallments, and purchaseDate', () => {
    const info = extractPluggyInstallmentInfo(
      makeTx({
        description: 'Amazon Brasil',
        creditCardMetadata: {
          installmentNumber: 2,
          totalInstallments: 6,
          purchaseDate: '2026-02-15T00:00:00.000Z',
        },
      }),
      '2026-03-15',
      'acc-cc-1',
    );

    expect(info).toEqual({
      installmentNumber: 2,
      totalInstallments: 6,
      baseDescription: 'Amazon Brasil',
      purchaseDateYmd: '2026-02-15',
      groupKey: 'pluggy_grp:acc-cc-1:amazon-brasil:2026-02-15:6',
      source: 'metadata',
    });
  });

  it('derives purchaseDateYmd by shifting resolvedDateYmd back (installmentNumber - 1) months with month-end clamping', () => {
    const info = extractPluggyInstallmentInfo(
      makeTx({
        description: 'Notebook Store',
        creditCardMetadata: {
          installmentNumber: 2,
          totalInstallments: 12,
        },
      }),
      '2026-03-31',
      'acc-cc-1',
    );

    expect(info).not.toBeNull();
    expect(info?.purchaseDateYmd).toBe('2026-02-28');
    expect(info?.groupKey).toBe('pluggy_grp:acc-cc-1:notebook-store:2026-02-28:12');
  });

  it('falls back to explicit parcel cues in description (PARC, PARCELA, X DE Y, parenthesized (i/N))', () => {
    expect(
      extractPluggyInstallmentInfo(
        makeTx({ description: 'MERCADO LIVRE PARC 03/10' }),
        '2026-05-10',
        'acc-1',
      ),
    ).toMatchObject({
      installmentNumber: 3,
      totalInstallments: 10,
      baseDescription: 'MERCADO LIVRE',
      purchaseDateYmd: '2026-03-10',
      source: 'description',
    });

    expect(
      extractPluggyInstallmentInfo(
        makeTx({ description: 'LOJA XYZ PARCELA 2 DE 6' }),
        '2026-05-10',
        'acc-1',
      ),
    ).toMatchObject({
      installmentNumber: 2,
      totalInstallments: 6,
      baseDescription: 'LOJA XYZ',
      source: 'description',
    });

    expect(
      extractPluggyInstallmentInfo(
        makeTx({ description: 'MAGALU 4 DE 8' }),
        '2026-05-10',
        'acc-1',
      ),
    ).toMatchObject({
      installmentNumber: 4,
      totalInstallments: 8,
      baseDescription: 'MAGALU',
      source: 'description',
    });

    expect(
      extractPluggyInstallmentInfo(
        makeTx({ description: 'Kabum Tech (1/5)' }),
        '2026-05-10',
        'acc-1',
      ),
    ).toMatchObject({
      installmentNumber: 1,
      totalInstallments: 5,
      baseDescription: 'Kabum Tech',
      source: 'description',
    });
  });

  it('strictly rejects bare calendar dates, non-finite values, and out-of-range installment totals', () => {
    expect(
      extractPluggyInstallmentInfo(makeTx({ description: 'COMPRA 02/10' }), '2026-10-02', 'acc-1'),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(makeTx({ description: 'PIX 15/03' }), '2026-03-15', 'acc-1'),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(makeTx({ description: 'PAGTO 01/12' }), '2026-12-01', 'acc-1'),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(
        makeTx({
          description: 'Single charge',
          creditCardMetadata: { installmentNumber: 1, totalInstallments: 1 },
        }),
        '2026-03-15',
        'acc-1',
      ),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(
        makeTx({
          description: 'Too many parcels',
          creditCardMetadata: { installmentNumber: 1, totalInstallments: 49 },
        }),
        '2026-03-15',
        'acc-1',
      ),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(
        makeTx({
          description: 'Invalid index',
          creditCardMetadata: { installmentNumber: 7, totalInstallments: 6 },
        }),
        '2026-03-15',
        'acc-1',
      ),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(
        makeTx({
          description: 'NaN metadata',
          creditCardMetadata: { installmentNumber: Number.NaN, totalInstallments: 6 },
        }),
        '2026-03-15',
        'acc-1',
      ),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(
        makeTx({
          description: 'Infinity metadata',
          creditCardMetadata: { installmentNumber: 1, totalInstallments: Number.POSITIVE_INFINITY },
        }),
        '2026-03-15',
        'acc-1',
      ),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(
        makeTx({
          description: 'Negative zero metadata',
          creditCardMetadata: { installmentNumber: -0, totalInstallments: 6 },
        }),
        '2026-03-15',
        'acc-1',
      ),
    ).toBeNull();
    expect(
      extractPluggyInstallmentInfo(
        makeTx({
          description: 'Float metadata',
          creditCardMetadata: { installmentNumber: 1.5, totalInstallments: 6 },
        }),
        '2026-03-15',
        'acc-1',
      ),
    ).toBeNull();
  });
});

describe('findExistingInstallmentMatch', () => {
  it('matches an existing projected slot within ±5 cents and ignores deleted rows', () => {
    const existing: Transaction[] = [
      makeLocalTx({
        id: 'deleted-slot',
        deletedAt: '2026-03-01T00:00:00.000Z',
        amount: 199.9,
      }),
      makeLocalTx({
        id: 'projected-slot-2',
        amount: 199.94, // +4 cents within ±5 cents tolerance
        description: 'Loja Exemplo (2/6)',
      }),
    ];

    const match = findExistingInstallmentMatch(
      { installmentNumber: 2, totalInstallments: 6, baseDescription: 'Loja Exemplo' },
      199.9,
      'card-nu',
      existing,
    );

    expect(match).toEqual({
      existingTxId: 'projected-slot-2',
      existingGroupId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      matchKind: 'projected_slot',
    });
  });

  it('rejects amount differences larger than ±5 cents, non-finite amounts, or mismatched cardId', () => {
    const existing = [
      makeLocalTx({ id: 'corrupt-nan', amount: Number.NaN, cardId: 'card-nu' }),
      makeLocalTx({ id: 'corrupt-inf', amount: Number.POSITIVE_INFINITY, cardId: 'card-nu' }),
      makeLocalTx({ id: 'slot-2', amount: 199.96, cardId: 'card-nu' }),
    ];

    expect(
      findExistingInstallmentMatch(
        { installmentNumber: 2, totalInstallments: 6, baseDescription: 'Loja Exemplo' },
        199.9, // 6 cents diff — must also ignore corrupt NaN/Infinity rows
        'card-nu',
        existing,
      ),
    ).toBeNull();

    expect(
      findExistingInstallmentMatch(
        { installmentNumber: 2, totalInstallments: 6, baseDescription: 'Loja Exemplo' },
        Number.NaN,
        'card-nu',
        existing,
      ),
    ).toBeNull();

    expect(
      findExistingInstallmentMatch(
        { installmentNumber: 2, totalInstallments: 6, baseDescription: 'Loja Exemplo' },
        -0,
        'card-nu',
        existing,
      ),
    ).toBeNull();

    expect(
      findExistingInstallmentMatch(
        { installmentNumber: 2, totalInstallments: 6, baseDescription: 'Loja Exemplo' },
        199.96,
        'card-other',
        existing,
      ),
    ).toBeNull();
  });

  it('marks matchKind as same_installment when existing tx is already linked to a pluggy ref', () => {
    const existing = [makeLocalTx({ id: 'linked-slot-2', amount: 199.9 })];
    const match = findExistingInstallmentMatch(
      { installmentNumber: 2, totalInstallments: 6, baseDescription: 'Loja Exemplo' },
      199.9,
      'card-nu',
      existing,
      new Set(['linked-slot-2']),
    );

    expect(match).toEqual({
      existingTxId: 'linked-slot-2',
      existingGroupId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      matchKind: 'same_installment',
    });
  });
});

describe('buildRemainingInstallmentProjections', () => {
  it('generates remaining installments with month-end clamping and skips already existing indices', () => {
    const groupId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const existing: Transaction[] = [
      makeLocalTx({
        id: 'existing-3',
        installmentGroupId: groupId,
        installmentIndex: 3,
        installmentTotal: 5,
        description: 'Loja Exemplo (3/5)',
      }),
    ];

    const projections = buildRemainingInstallmentProjections({
      info: {
        installmentNumber: 1,
        totalInstallments: 5,
        baseDescription: 'Loja Exemplo',
      },
      currentDateYmd: '2026-01-31',
      perInstallmentAmount: 150.25,
      groupId,
      existingTransactions: existing,
    });

    expect(projections).toEqual([
      {
        dateYmd: '2026-02-28',
        amount: 150.25,
        description: 'Loja Exemplo (2/5)',
        installmentIndex: 2,
        installmentTotal: 5,
        installmentGroupId: groupId,
      },
      // index 3 skipped because it already exists in groupId
      {
        dateYmd: '2026-04-30',
        amount: 150.25,
        description: 'Loja Exemplo (4/5)',
        installmentIndex: 4,
        installmentTotal: 5,
        installmentGroupId: groupId,
      },
      {
        dateYmd: '2026-05-31',
        amount: 150.25,
        description: 'Loja Exemplo (5/5)',
        installmentIndex: 5,
        installmentTotal: 5,
        installmentGroupId: groupId,
      },
    ]);
  });

  it('clamps leap-year Jan 31 to Feb 29 and rejects non-finite or zero amounts', () => {
    const groupId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const leap = buildRemainingInstallmentProjections({
      info: { installmentNumber: 1, totalInstallments: 2, baseDescription: 'Loja Leap' },
      currentDateYmd: '2024-01-31',
      perInstallmentAmount: 50,
      groupId,
    });
    expect(leap).toHaveLength(1);
    expect(leap[0].dateYmd).toBe('2024-02-29');

    for (const badAmount of [Number.NaN, Number.POSITIVE_INFINITY, -0, 0, -10]) {
      expect(
        buildRemainingInstallmentProjections({
          info: { installmentNumber: 1, totalInstallments: 3, baseDescription: 'Bad' },
          currentDateYmd: '2026-01-15',
          perInstallmentAmount: badAmount,
          groupId,
        }),
      ).toEqual([]);
    }
  });

  it('returns empty array on the final installment', () => {
    expect(
      buildRemainingInstallmentProjections({
        info: {
          installmentNumber: 6,
          totalInstallments: 6,
          baseDescription: 'Loja Exemplo',
        },
        currentDateYmd: '2026-06-15',
        perInstallmentAmount: 100,
        groupId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      }),
    ).toEqual([]);
  });
});
