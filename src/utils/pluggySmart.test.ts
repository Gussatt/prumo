import { describe, expect, it, vi } from 'vitest';

vi.mock('../context/ThemeContext', () => ({ useTheme: vi.fn() }));

import { translations } from '../context/translations';
import type { PluggyAccountSummary, PluggyItemSummary } from './pluggyPassport';
import {
  MAX_SNAPSHOT_ACCOUNTS,
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  buildPluggyAccountsSnapshot,
  classifyPluggyTransaction,
  detectCrossAccountMirrorPairs,
  detectDuplicatePluggyItems,
  inferPluggyBankName,
  parsePluggyAccountsSnapshot,
  resolvePluggyCategoryHintToTagName,
  runWithConcurrency,
} from './pluggySmart';

function makeItem(overrides: Partial<PluggyItemSummary> & { id: string }): PluggyItemSummary {
  return {
    status: 'UPDATED',
    connector: { id: 200, name: 'MeuPluggy' },
    lastUpdatedAt: '2027-01-01T12:00:00.000Z',
    ...overrides,
  };
}

function makeAccount(
  overrides: Partial<PluggyAccountSummary> & { id: string; itemId: string },
): PluggyAccountSummary {
  return {
    type: 'BANK',
    subtype: 'CHECKING_ACCOUNT',
    name: 'Conta Corrente',
    balance: 0,
    currencyCode: 'BRL',
    ...overrides,
  };
}

describe('inferPluggyBankName', () => {
  it('prefers explicit user nickname over metadata and connector', () => {
    const item = makeItem({ id: 'i1', connector: { id: 1, name: 'MeuPluggy' } });
    const accounts = [makeAccount({ id: 'a1', itemId: 'i1', marketingName: 'Nubank Ultravioleta' })];
    expect(inferPluggyBankName(item, accounts, '  Meu Nu  ')).toBe('Meu Nu');
  });

  it('infers real Brazilian bank names instead of MeuPluggy', () => {
    const meuPluggy = makeItem({ id: 'i1', connector: { id: 200, name: 'MeuPluggy' } });

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a1', itemId: 'i1', marketingName: 'Cartão RecargaPay Platinum' }),
      ]),
    ).toBe('RecargaPay');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a2', itemId: 'i1', name: 'Mercado Pago Conta' }),
      ]),
    ).toBe('Mercado Pago');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({
          id: 'a3',
          itemId: 'i1',
          type: 'CREDIT',
          name: 'Cartão de Crédito',
          creditData: { brand: 'Mastercard', level: 'Nubank Ultravioleta' },
        }),
      ]),
    ).toBe('Nubank');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a4', itemId: 'i1', marketingName: 'Santander Free' }),
      ]),
    ).toBe('Santander');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a5', itemId: 'i1', marketingName: 'Itaú Personnalité' }),
      ]),
    ).toBe('Itaú');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a6', itemId: 'i1', marketingName: 'Banco Inter Black' }),
      ]),
    ).toBe('Inter');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a7', itemId: 'i1', marketingName: 'C6 Carbon' }),
      ]),
    ).toBe('C6');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a8', itemId: 'i1', marketingName: 'BTG Pactual' }),
      ]),
    ).toBe('BTG');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a9', itemId: 'i1', marketingName: 'Ourocard Visa' }),
      ]),
    ).toBe('Banco do Brasil');

    expect(
      inferPluggyBankName(meuPluggy, [
        makeAccount({ id: 'a10', itemId: 'i1', marketingName: 'PagBank Conta' }),
      ]),
    ).toBe('PagBank');
  });

  it('falls back to connector name or Pluggy when no token matches', () => {
    expect(
      inferPluggyBankName(
        makeItem({ id: 'i1', connector: { id: 9, name: 'MeuPluggy' } }),
        [makeAccount({ id: 'a1', itemId: 'i1', name: 'Conta Digital' })],
      ),
    ).toBe('MeuPluggy');

    expect(inferPluggyBankName(null, [])).toBe('Pluggy');
  });
});

describe('detectDuplicatePluggyItems', () => {
  it('detects RecargaPay #2 mirroring #1 by last-4 number and balance', () => {
    const items = [
      makeItem({ id: 'item-1', status: 'UPDATED', lastUpdatedAt: '2027-01-01T10:00:00.000Z' }),
      makeItem({ id: 'item-2', status: 'UPDATED', lastUpdatedAt: '2027-01-01T09:00:00.000Z' }),
    ];
    const accounts = [
      makeAccount({
        id: 'acc-1',
        itemId: 'item-1',
        marketingName: 'RecargaPay',
        number: '0001-9876',
        balance: 250.4,
      }),
      makeAccount({
        id: 'acc-2',
        itemId: 'item-2',
        marketingName: 'RecargaPay Wallet',
        number: '****9876',
        balance: 250.4,
      }),
    ];

    const res = detectDuplicatePluggyItems(items, accounts);
    expect(res.duplicateItemIds).toEqual(['item-2']);
    expect(res.duplicateOfMap).toEqual({ 'item-2': 'item-1' });
  });

  it('prefers UPDATED status and newer lastUpdatedAt as canonical', () => {
    const items = [
      makeItem({ id: 'old-item', status: 'LOGIN_ERROR', lastUpdatedAt: '2027-01-02T00:00:00.000Z' }),
      makeItem({ id: 'live-item', status: 'UPDATED', lastUpdatedAt: '2027-01-01T00:00:00.000Z' }),
    ];
    const accounts = [
      makeAccount({
        id: 'a1',
        itemId: 'old-item',
        subtype: 'CHECKING_ACCOUNT',
        marketingName: 'Nubank',
        number: '1234',
        balance: 100,
      }),
      makeAccount({
        id: 'a2',
        itemId: 'live-item',
        subtype: 'CHECKING_ACCOUNT',
        marketingName: 'Nubank',
        number: '1234',
        balance: 100,
      }),
    ];

    const res = detectDuplicatePluggyItems(items, accounts);
    expect(res.duplicateItemIds).toEqual(['old-item']);
    expect(res.duplicateOfMap).toEqual({ 'old-item': 'live-item' });
  });

  it('does not false-positive on unrelated zero-balance accounts', () => {
    const items = [makeItem({ id: 'item-a' }), makeItem({ id: 'item-b' })];
    const accounts = [
      makeAccount({ id: 'a1', itemId: 'item-a', name: 'Conta Corrente', balance: 0, number: null }),
      makeAccount({ id: 'b1', itemId: 'item-b', name: 'Conta Corrente', balance: 0, number: null }),
    ];

    const res = detectDuplicatePluggyItems(items, accounts);
    expect(res.duplicateItemIds).toEqual([]);
    expect(res.duplicateOfMap).toEqual({});
  });

  it('matches by marketingName + subtype when account number is absent and balance is non-zero', () => {
    const items = [makeItem({ id: 'item-a' }), makeItem({ id: 'item-b' })];
    const accounts = [
      makeAccount({
        id: 'a1',
        itemId: 'item-a',
        type: 'CREDIT',
        subtype: 'CREDIT_CARD',
        marketingName: 'RecargaPay Platinum',
        number: null,
        balance: 412.55,
      }),
      makeAccount({
        id: 'b1',
        itemId: 'item-b',
        type: 'CREDIT',
        subtype: 'CREDIT_CARD',
        marketingName: 'RecargaPay Platinum',
        number: null,
        balance: 412.55,
      }),
    ];

    const res = detectDuplicatePluggyItems(items, accounts);
    expect(res.duplicateItemIds).toEqual(['item-b']);
  });
});

describe('pluggy_accounts_snapshot_v1 build & parse', () => {
  it('uses exact config key and deduplicates integer-cent totals', () => {
    expect(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY).toBe('pluggy_accounts_snapshot_v1');

    const items = [makeItem({ id: 'i1' }), makeItem({ id: 'i2' }), makeItem({ id: 'i3' })];
    const accounts = [
      makeAccount({
        id: 'a1',
        itemId: 'i1',
        type: 'BANK',
        marketingName: 'RecargaPay',
        number: '1111',
        balance: 0.1,
      }),
      makeAccount({
        id: 'a2',
        itemId: 'i2',
        type: 'BANK',
        marketingName: 'RecargaPay',
        number: '1111',
        balance: 0.1,
      }),
      makeAccount({
        id: 'a3',
        itemId: 'i3',
        type: 'BANK',
        marketingName: 'Nubank',
        number: '2222',
        balance: 0.2,
      }),
      makeAccount({
        id: 'c1',
        itemId: 'i3',
        type: 'CREDIT',
        subtype: 'CREDIT_CARD',
        marketingName: 'Nubank Card',
        number: '3333',
        balance: -150.25,
        creditData: {
          brand: 'Mastercard',
          level: 'Ultravioleta',
          creditLimit: 5000,
          availableCreditLimit: 4849.75,
          minimumPayment: 22.5,
        },
      }),
    ];

    const snap = buildPluggyAccountsSnapshot(
      items,
      accounts,
      [{ itemId: 'i3', nickname: 'Meu Nubank' }],
      '2027-01-01T15:00:00.000Z',
    );

    expect(snap.version).toBe(1);
    expect(snap.duplicateItemIds).toEqual(['i2']);
    expect(snap.totalBankBalance).toBe(0.3);
    expect(snap.totalCreditBalance).toBe(150.25);
    expect(snap.totalCreditLimit).toBe(5000);
    expect(snap.totalAvailableCreditLimit).toBe(4849.75);
    expect(snap.items.find((it) => it.id === 'i3')?.inferredBankName).toBe('Meu Nubank');
    expect(snap.items.find((it) => it.id === 'i2')?.isDuplicateOfItemId).toBe('i1');

    const reparsed = parsePluggyAccountsSnapshot(JSON.stringify(snap));
    expect(reparsed).toEqual(snap);
  });

  it('caps snapshot accounts at 50 and validates malformed payloads defensively', () => {
    const manyAccounts = Array.from({ length: 65 }, (_, idx) =>
      makeAccount({
        id: `acc-${idx}`,
        itemId: 'i1',
        number: String(1000 + idx),
        balance: 10,
      }),
    );

    const snap = buildPluggyAccountsSnapshot(
      [makeItem({ id: 'i1' })],
      manyAccounts,
      [],
      '2027-01-01T15:00:00.000Z',
    );
    expect(snap.accounts).toHaveLength(MAX_SNAPSHOT_ACCOUNTS);
    expect(snap.totalBankBalance).toBe(500);

    expect(parsePluggyAccountsSnapshot(null)).toBeNull();
    expect(parsePluggyAccountsSnapshot('{bad json')).toBeNull();
    expect(parsePluggyAccountsSnapshot(JSON.stringify({ version: 2, syncedAt: 'x', items: [], accounts: [] }))).toBeNull();
    expect(parsePluggyAccountsSnapshot(JSON.stringify({ version: 1, syncedAt: '', items: [], accounts: [] }))).toBeNull();
    expect(
      parsePluggyAccountsSnapshot(
        JSON.stringify({
          version: 1,
          syncedAt: '2027-01-01T15:00:00.000Z',
          items: [{ id: 'i1', inferredBankName: 'Inter', status: 'UPDATED' }],
          accounts: [
            { id: 'bad-bal', itemId: 'i1', type: 'BANK', name: 'Bad', balance: 'nope' },
            { id: 'ok-1', itemId: 'i1', type: 'BANK', name: 'OK', balance: 42.129 },
          ],
          duplicateItemIds: [],
        }),
      )?.accounts,
    ).toEqual([
      expect.objectContaining({ id: 'ok-1', balance: 42.13, currencyCode: 'BRL' }),
    ]);
  });
});

describe('classifyPluggyTransaction', () => {
  it('detects same-person transfers, IOF, tarifa, overdraft, and yields', () => {
    expect(
      classifyPluggyTransaction({
        description: 'Pix enviado',
        category: 'Same person transfer',
      }),
    ).toEqual({
      isSamePersonTransfer: true,
      isBankFeeAlert: false,
      feeKind: null,
      isYieldOrRedemption: false,
    });

    expect(
      classifyPluggyTransaction({
        description: 'IOF compra internacional',
        category: 'Tax on financial operations',
      }),
    ).toEqual({
      isSamePersonTransfer: false,
      isBankFeeAlert: true,
      feeKind: 'iof',
      isYieldOrRedemption: false,
    });

    expect(
      classifyPluggyTransaction({
        description: 'Tarifa mensal pacote serviços',
      }),
    ).toEqual({
      isSamePersonTransfer: false,
      isBankFeeAlert: true,
      feeKind: 'tarifa',
      isYieldOrRedemption: false,
    });

    expect(
      classifyPluggyTransaction({
        description: 'Juros cheque especial',
      }),
    ).toEqual({
      isSamePersonTransfer: false,
      isBankFeeAlert: true,
      feeKind: 'overdraft',
      isYieldOrRedemption: false,
    });

    expect(
      classifyPluggyTransaction({
        description: 'Resgate CDB automático',
        category: 'Proceeds interests and dividends',
      }),
    ).toEqual({
      isSamePersonTransfer: false,
      isBankFeeAlert: false,
      feeKind: null,
      isYieldOrRedemption: true,
    });
  });

  it('never marks PAGAMENTO_FATURA or ESTORNO as bank fees', () => {
    expect(
      classifyPluggyTransaction({
        description: 'Estorno IOF tarifa',
        operationType: 'ESTORNO',
        category: 'Tax on financial operations',
      }),
    ).toMatchObject({ isBankFeeAlert: false, feeKind: null });

    expect(
      classifyPluggyTransaction({
        description: 'Pagamento de fatura IOF e juros',
        operationType: 'PAGAMENTO_FATURA',
      }),
    ).toMatchObject({ isBankFeeAlert: false, feeKind: null, isSamePersonTransfer: false });
  });
});

describe('detectCrossAccountMirrorPairs', () => {
  it('shields inflow/outflow pairs across different accounts within +/- 1 day', () => {
    const shielded = detectCrossAccountMirrorPairs([
      { key: 'out-1', accountId: 'nu', dateYmd: '2026-12-31', amount: 300.5, direction: 'outflow' },
      { key: 'in-1', accountId: 'inter', dateYmd: '2027-01-01', amount: 300.5, direction: 'inflow' },
      { key: 'same-acc-out', accountId: 'nu', dateYmd: '2027-01-01', amount: 50, direction: 'outflow' },
      { key: 'same-acc-in', accountId: 'nu', dateYmd: '2027-01-01', amount: 50, direction: 'inflow' },
      { key: 'too-far-out', accountId: 'nu', dateYmd: '2027-01-01', amount: 90, direction: 'outflow' },
      { key: 'too-far-in', accountId: 'inter', dateYmd: '2027-01-03', amount: 90, direction: 'inflow' },
    ]);

    expect(shielded.size).toBe(2);
    expect(shielded.has('out-1')).toBe(true);
    expect(shielded.has('in-1')).toBe(true);
    expect(shielded.has('same-acc-out')).toBe(false);
    expect(shielded.has('too-far-out')).toBe(false);
  });

  it('matches 1-to-1 and falls back to externalId when key is omitted', () => {
    const shielded = detectCrossAccountMirrorPairs([
      { externalId: 'pluggy:1', accountId: 'a', dateYmd: '2027-01-01', amount: 100, direction: 'outflow' },
      { externalId: 'pluggy:2', accountId: 'b', dateYmd: '2027-01-01', amount: 100, direction: 'inflow' },
      { externalId: 'pluggy:3', accountId: 'c', dateYmd: '2027-01-01', amount: 100, direction: 'inflow' },
    ]);

    expect(shielded.size).toBe(2);
    expect(shielded.has('pluggy:1')).toBe(true);
    expect(shielded.has('pluggy:2')).toBe(true);
    expect(shielded.has('pluggy:3')).toBe(false);
  });

  it('skips pairing when counterpartyKey differs or row is flagged as third-party merchant', () => {
    const shielded = detectCrossAccountMirrorPairs([
      {
        key: 'care-plus',
        accountId: 'st',
        dateYmd: '2026-11-23',
        amount: 1400,
        direction: 'inflow',
        counterpartyKey: 'CARE PLUS',
        isThirdPartyMerchant: true,
      },
      {
        key: 'gustavo-out',
        accountId: 'nu',
        dateYmd: '2026-11-23',
        amount: 1400,
        direction: 'outflow',
        counterpartyKey: 'Gustavo Almeida',
      },
      {
        key: 'luna-out',
        accountId: 'nu',
        dateYmd: '2026-11-14',
        amount: 300,
        direction: 'outflow',
        counterpartyKey: 'Luna de Pina Matias',
      },
      {
        key: 'mp-emerg',
        accountId: 'mp',
        dateYmd: '2026-11-14',
        amount: 300,
        direction: 'inflow',
        counterpartyKey: 'Dinheiro retirado Emergencias',
      },
    ]);
    expect(shielded.size).toBe(0);

    const reserve = classifyPluggyTransaction({
      description: 'Dinheiro retirado Emergências',
      category: 'Same person transfer',
      operationType: 'TRANSFERENCIA_SALDO_RESERVADO',
    });
    expect(reserve.isSamePersonTransfer).toBe(false);
    expect(reserve.isYieldOrRedemption).toBe(true);
  });
});

describe('resolvePluggyCategoryHintToTagName', () => {
  const tags = [
    { id: '1', name: 'Transferência' },
    { id: '2', name: 'Transporte' },
    { id: '3', name: 'Farmácia' },
    { id: '4', name: 'Compras' },
    { id: '5', name: 'Educação' },
    { id: '6', name: 'Roupas' },
    { id: '7', name: 'Eletrônicos' },
    { id: '8', name: 'Casa' },
    { id: '9', name: 'Assinaturas' },
    { id: '10', name: 'Viagem' },
    { id: '11', name: 'Academia' },
    { id: '12', name: 'Trabalho' },
    { id: '13', name: 'Impostos' },
    { id: '14', name: 'Investimentos' },
  ];

  it('maps all 15+ English Pluggy categories including Accomodation typo', () => {
    expect(resolvePluggyCategoryHintToTagName('Same person transfer', tags)).toBe('Transferência');
    expect(resolvePluggyCategoryHintToTagName('Taxi and ride-hailing', tags)).toBe('Transporte');
    expect(resolvePluggyCategoryHintToTagName('Pharmacy', tags)).toBe('Farmácia');
    expect(resolvePluggyCategoryHintToTagName('Shopping', tags)).toBe('Compras');
    expect(resolvePluggyCategoryHintToTagName('Bookstore', tags)).toBe('Educação');
    expect(resolvePluggyCategoryHintToTagName('Clothing', tags)).toBe('Roupas');
    expect(resolvePluggyCategoryHintToTagName('Electronics', tags)).toBe('Eletrônicos');
    expect(resolvePluggyCategoryHintToTagName('Houseware', tags)).toBe('Casa');
    expect(resolvePluggyCategoryHintToTagName('Digital services', tags)).toBe('Assinaturas');
    expect(resolvePluggyCategoryHintToTagName('Public transportation', tags)).toBe('Transporte');
    expect(resolvePluggyCategoryHintToTagName('Accomodation', tags)).toBe('Viagem');
    expect(resolvePluggyCategoryHintToTagName('Accommodation', tags)).toBe('Viagem');
    expect(resolvePluggyCategoryHintToTagName('Sports goods', tags)).toBe('Academia');
    expect(resolvePluggyCategoryHintToTagName('Office supplies', tags)).toBe('Trabalho');
    expect(resolvePluggyCategoryHintToTagName('Tax on financial operations', tags)).toBe('Impostos');
    expect(resolvePluggyCategoryHintToTagName('Proceeds interests and dividends', tags)).toBe('Investimentos');
    expect(resolvePluggyCategoryHintToTagName('Unknown category xyz', tags)).toBeNull();
  });
});

describe('runWithConcurrency', () => {
  it('bounds concurrent executions and preserves result order', async () => {
    let active = 0;
    let peak = 0;

    const results = await runWithConcurrency([1, 2, 3, 4, 5], 2, async (n) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return n * 10;
    });

    expect(peak).toBeLessThanOrEqual(2);
    expect(results).toEqual([10, 20, 30, 40, 50]);
  });
});

describe('pluggy_smart translation key parity', () => {
  it('keeps identical pluggy_smart.* keys in PT and EN without em dashes', () => {
    const ptKeys = Object.keys(translations.pt).filter((k) => k.startsWith('pluggy_smart.')).sort();
    const enKeys = Object.keys(translations.en).filter((k) => k.startsWith('pluggy_smart.')).sort();

    expect(ptKeys.length).toBeGreaterThanOrEqual(15);
    expect(ptKeys).toEqual(enKeys);

    for (const key of ptKeys) {
      expect(translations.pt[key as keyof typeof translations.pt]).not.toContain('—');
      expect(translations.en[key as keyof typeof translations.en]).not.toContain('—');
    }
  });
});

describe('edge-case safety audit (numeric, prototype, duplicate, TZ, contrast)', () => {
  it('handles NaN, Infinity, -0, 1e16, and MAX_SAFE_INTEGER safely', () => {
    const items = [makeItem({ id: 'i1' }), makeItem({ id: 'i2' })];
    const accounts = [
      makeAccount({ id: 'a1', itemId: 'i1', number: '1001', balance: -0 }),
      makeAccount({ id: 'a2', itemId: 'i1', number: '1002', balance: -0.001 }),
      makeAccount({ id: 'a3', itemId: 'i1', number: '1003', balance: Number.NaN }),
      makeAccount({ id: 'a4', itemId: 'i1', number: '1004', balance: Number.POSITIVE_INFINITY }),
      makeAccount({ id: 'a5', itemId: 'i1', number: '1005', balance: 1e16 }),
      makeAccount({ id: 'a6', itemId: 'i1', number: '1006', balance: Number.MAX_SAFE_INTEGER }),
      makeAccount({
        id: 'c1',
        itemId: 'i1',
        type: 'CREDIT',
        number: '1007',
        balance: -0,
        creditData: { creditLimit: 1e308, availableCreditLimit: Number.POSITIVE_INFINITY, minimumPayment: -0 },
      }),
    ];

    const snap = buildPluggyAccountsSnapshot(items, accounts, [], '   ');
    expect(Object.is(snap.totalBankBalance, 0)).toBe(true);
    expect(Object.is(snap.totalCreditBalance, 0)).toBe(true);
    expect(snap.totalCreditLimit).toBe(0);
    expect(snap.totalAvailableCreditLimit).toBe(0);
    expect(snap.syncedAt.length).toBeGreaterThan(0);
    for (const acc of snap.accounts) {
      expect(Number.isFinite(acc.balance)).toBe(true);
      expect(Object.is(acc.balance, -0)).toBe(false);
    }
    expect(snap.accounts.find((a) => a.id === 'c1')?.creditData).toMatchObject({
      creditLimit: null,
      availableCreditLimit: null,
      minimumPayment: 0,
    });
    expect(Object.is(snap.accounts.find((a) => a.id === 'c1')?.creditData?.minimumPayment, 0)).toBe(true);

    // parsePluggyAccountsSnapshot rejects unsafe huge balances and deduplicates duplicateItemIds
    const parsed = parsePluggyAccountsSnapshot(
      JSON.stringify({
        version: 1,
        syncedAt: '2027-01-01T15:00:00.000Z',
        items: [{ id: 'i1', inferredBankName: 'Inter', status: 'UPDATED' }],
        accounts: [
          { id: 'u1', itemId: 'i1', type: 'BANK', name: 'Huge1', balance: 1e16 },
          { id: 'u2', itemId: 'i1', type: 'BANK', name: 'Huge2', balance: Number.MAX_SAFE_INTEGER },
          { id: 'ok', itemId: 'i1', type: 'BANK', name: 'Safe', balance: -0 },
        ],
        duplicateItemIds: ['i2', 'I2', 'i2'],
      }),
    );
    expect(parsed?.accounts).toHaveLength(1);
    expect(Object.is(parsed?.accounts[0].balance, 0)).toBe(true);
    expect(parsed?.duplicateItemIds).toEqual(['i2']);

    // Mirror detection rejects 1e16 / MAX_SAFE_INTEGER so precision loss cannot false-match
    const mirror = detectCrossAccountMirrorPairs([
      { key: 'm1', accountId: 'a', dateYmd: '2027-01-01', amount: 1e16, direction: 'outflow' },
      { key: 'm2', accountId: 'b', dateYmd: '2027-01-01', amount: 1e16, direction: 'inflow' },
      { key: 'm3', accountId: 'a', dateYmd: '2027-01-01', amount: Number.MAX_SAFE_INTEGER, direction: 'outflow' },
      { key: 'm4', accountId: 'b', dateYmd: '2027-01-01', amount: Number.MAX_SAFE_INTEGER, direction: 'inflow' },
      { key: 'm5', accountId: 'a', dateYmd: '2027-01-01', amount: Number.NaN, direction: 'outflow' },
      { key: 'm6', accountId: 'b', dateYmd: '2027-01-01', amount: -0, direction: 'inflow' },
    ]);
    expect(mirror.size).toBe(0);
  });

  it('matches exact pluggy_accounts_snapshot_v1 contract keys and preserves whitespace-only names', () => {
    const snap = buildPluggyAccountsSnapshot(
      [makeItem({ id: 'i1' })],
      [makeAccount({ id: 'a1', itemId: 'i1', name: '   ', marketingName: '  Nubank  ', balance: 10 })],
      [],
      '2027-01-01T15:00:00.000Z',
    );
    expect(Object.keys(snap).sort()).toEqual([
      'accounts',
      'duplicateItemIds',
      'items',
      'syncedAt',
      'totalAvailableCreditLimit',
      'totalBankBalance',
      'totalCreditBalance',
      'totalCreditLimit',
      'version',
    ]);
    expect(snap.accounts[0].name).toBe('Nubank');
    expect(parsePluggyAccountsSnapshot(JSON.stringify(snap))).toEqual(snap);
  });

  it('is safe against prototype keys (__proto__, constructor, toString, valueOf)', () => {
    const items = [
      makeItem({ id: 'constructor' }),
      makeItem({ id: 'toString' }),
      makeItem({ id: '__proto__' }),
      makeItem({ id: 'valueOf' }),
    ];
    const accounts = [
      makeAccount({ id: 'a1', itemId: 'constructor', number: '1111', balance: 10 }),
      makeAccount({ id: 'a2', itemId: 'toString', number: '2222', balance: 20 }),
      makeAccount({ id: 'a3', itemId: '__proto__', number: '3333', balance: 30 }),
      makeAccount({ id: 'a4', itemId: 'valueOf', number: '3333', balance: 30 }),
    ];

    const res = detectDuplicatePluggyItems(items, accounts);
    expect(res.duplicateItemIds).toEqual(['valueof']);
    expect(Object.prototype.hasOwnProperty.call(res.duplicateOfMap, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(res.duplicateOfMap, 'toString')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(res.duplicateOfMap, '__proto__')).toBe(false);
    expect(res.duplicateOfMap.valueof).toBe('__proto__');

    const snap = buildPluggyAccountsSnapshot(items, accounts, [], '2027-01-01T15:00:00.000Z');
    expect(snap.items.find((i) => i.id === 'constructor')?.isDuplicateOfItemId).toBeNull();
    expect(snap.items.find((i) => i.id === 'toString')?.isDuplicateOfItemId).toBeNull();
    expect(snap.items.find((i) => i.id === '__proto__')?.isDuplicateOfItemId).toBeNull();
    expect(snap.items.find((i) => i.id === 'valueOf')?.isDuplicateOfItemId).toBe('__proto__');
  });

  it('guards duplicate detection against distinct card numbers, generic zero-balance accounts, and unsafe balances while handling reordered sets', () => {
    // 1. Distinct explicit card numbers must NOT match even with identical marketingName/subtype/balance
    const distinctCards = detectDuplicatePluggyItems(
      [makeItem({ id: 'c-item-1' }), makeItem({ id: 'c-item-2' })],
      [
        makeAccount({
          id: 'c1',
          itemId: 'c-item-1',
          type: 'CREDIT',
          subtype: 'CREDIT_CARD',
          marketingName: 'Nubank Ultravioleta',
          number: '1111',
          balance: 0,
        }),
        makeAccount({
          id: 'c2',
          itemId: 'c-item-2',
          type: 'CREDIT',
          subtype: 'CREDIT_CARD',
          marketingName: 'Nubank Ultravioleta',
          number: '2222',
          balance: 0,
        }),
      ],
    );
    expect(distinctCards.duplicateItemIds).toEqual([]);

    // 2. Generic placeholder names at zero balance with missing number must NOT false-positive
    for (const label of ['Conta Digital', 'Conta Poupança', 'Cartão de Crédito', 'Checking Account', 'Savings Account', 'Wallet', 'Carteira']) {
      const generic = detectDuplicatePluggyItems(
        [makeItem({ id: 'g1' }), makeItem({ id: 'g2' })],
        [
          makeAccount({ id: 'ga1', itemId: 'g1', name: label, balance: 0, number: null }),
          makeAccount({ id: 'ga2', itemId: 'g2', name: label, balance: 0, number: null }),
        ],
      );
      expect(generic.duplicateItemIds).toEqual([]);
    }

    // 3. Unsafe balances (NaN / Infinity / 1e16) must NOT match each other or 0
    const unsafe = detectDuplicatePluggyItems(
      [makeItem({ id: 'u1' }), makeItem({ id: 'u2' }), makeItem({ id: 'u3' })],
      [
        makeAccount({ id: 'ua1', itemId: 'u1', number: '9999', balance: Number.NaN }),
        makeAccount({ id: 'ua2', itemId: 'u2', number: '9999', balance: Number.NaN }),
        makeAccount({ id: 'ua3', itemId: 'u3', number: '9999', balance: 0 }),
      ],
    );
    expect(unsafe.duplicateItemIds).toEqual([]);

    // 4. RecargaPay #1/#2 with reversed account order and one missing number still match
    const permuted = detectDuplicatePluggyItems(
      [
        makeItem({ id: 'rp-1', lastUpdatedAt: '2027-01-01T12:00:00.000Z' }),
        makeItem({ id: 'rp-2', lastUpdatedAt: '2027-01-01T11:00:00.000Z' }),
      ],
      [
        makeAccount({
          id: 'rp1-bank',
          itemId: 'rp-1',
          type: 'BANK',
          subtype: 'CHECKING_ACCOUNT',
          marketingName: 'RecargaPay Wallet',
          number: '0001-4321',
          balance: 150,
        }),
        makeAccount({
          id: 'rp1-card',
          itemId: 'rp-1',
          type: 'CREDIT',
          subtype: 'CREDIT_CARD',
          marketingName: 'RecargaPay Card',
          number: '****8888',
          balance: -200,
        }),
        makeAccount({
          id: 'rp2-card',
          itemId: 'rp-2',
          type: 'CREDIT',
          subtype: 'CREDIT_CARD',
          marketingName: 'RecargaPay Card',
          number: null,
          balance: -200,
        }),
        makeAccount({
          id: 'rp2-bank',
          itemId: 'rp-2',
          type: 'BANK',
          subtype: 'CHECKING_ACCOUNT',
          marketingName: 'RecargaPay Wallet',
          number: null,
          balance: 150,
        }),
      ],
    );
    expect(permuted.duplicateItemIds).toEqual(['rp-2']);
    expect(permuted.duplicateOfMap['rp-2']).toBe('rp-1');
  });

  it('never classifies ESTORNO_*, DEVOLUCAO, REFUND, or lowercase pagamento_fatura as fees', () => {
    for (const operationType of ['ESTORNO_TARIFA', 'ESTORNO_IOF', 'DEVOLUCAO', 'REFUND', 'pagamento_fatura']) {
      expect(
        classifyPluggyTransaction({
          description: 'Lançamento IOF tarifa cheque especial',
          operationType,
          category: 'Tax on financial operations',
        }),
      ).toMatchObject({ isBankFeeAlert: false, feeKind: null });
    }
  });

  it('shields midnight-UTC mirror pairs across year and leap-year boundaries in TZ=America/Sao_Paulo', async () => {
    const { extractPluggyTransactionDateYmd } = await import('./pluggyPassport');
    const d1 = extractPluggyTransactionDateYmd('2026-12-31T00:00:00.000Z');
    const d2 = extractPluggyTransactionDateYmd('2027-01-01T00:00:00.000Z');
    const l1 = extractPluggyTransactionDateYmd('2028-02-28T00:00:00.000Z');
    const l2 = extractPluggyTransactionDateYmd('2028-02-29T00:00:00.000Z');
    expect([d1, d2, l1, l2]).toEqual(['2026-12-31', '2027-01-01', '2028-02-28', '2028-02-29']);

    const shielded = detectCrossAccountMirrorPairs([
      { key: 'y-out', accountId: 'nu', dateYmd: d1, amount: 75.25, direction: 'outflow' },
      { key: 'y-in', accountId: 'inter', dateYmd: d2, amount: 75.25, direction: 'inflow' },
      { key: 'l-out', accountId: 'nu', dateYmd: l1, amount: 40, direction: 'outflow' },
      { key: 'l-in', accountId: 'inter', dateYmd: l2, amount: 40, direction: 'inflow' },
    ]);
    expect(shielded).toEqual(new Set(['y-out', 'y-in', 'l-out', 'l-in']));
  });

  it('keeps tinted status pills and error banners >= 4.5:1 WCAG AA across all 10 light/dark palettes', async () => {
    const { COLOR_SCHEME_LIST } = await import('../styles/theme');
    const { compositeHex, ensureBadgeTextTone, getContrastRatio } = await import('./color');

    for (const scheme of COLOR_SCHEME_LIST) {
      for (const mode of ['light', 'dark'] as const) {
        const isDark = mode === 'dark';
        const c = scheme[mode];
        const warnBase = isDark ? '#FBBF24' : '#B45309';
        const okBase = isDark ? '#34D399' : '#047857';
        const dangerBase = isDark ? '#FB7185' : '#BE123C';

        const warnPillColor = ensureBadgeTextTone(
          warnBase,
          compositeHex(warnBase, isDark ? c.cardBg : c.surface, 0.14),
          isDark,
        );
        const okPillColor = ensureBadgeTextTone(
          okBase,
          compositeHex(okBase, c.cardBg, 0.12),
          isDark,
        );
        const dangerBannerColor = ensureBadgeTextTone(
          dangerBase,
          compositeHex(dangerBase, c.cardBg, 0.1),
          isDark,
        );

        expect(getContrastRatio(warnPillColor, compositeHex(warnBase, c.cardBg, 0.14))).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(warnPillColor, compositeHex(warnBase, c.surface, 0.14))).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(okPillColor, compositeHex(okBase, c.cardBg, 0.12))).toBeGreaterThanOrEqual(4.5);
        expect(getContrastRatio(dangerBannerColor, compositeHex(dangerBase, c.cardBg, 0.1))).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
