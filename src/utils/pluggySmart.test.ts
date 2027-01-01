import { describe, expect, it } from 'vitest';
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
