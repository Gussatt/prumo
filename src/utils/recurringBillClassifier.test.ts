import { describe, expect, it } from 'vitest';
import type { Transaction } from '../db/db';
import {
  buildExistingRecurringMap,
  buildExistingRecurringMerchantKeySet,
  classifyRecurringBill,
  computeRecurringRolloverCap,
  detectSmartRecurringBills,
  isLikelyFalsePositiveRecurring,
  resolveRecurringMerchantKey,
} from './recurringBillClassifier';

function makeTx(overrides: Partial<Transaction>): Transaction {
  return {
    id: overrides.id ?? 'tx-1',
    userId: overrides.userId ?? 'u1',
    amount: overrides.amount ?? 100,
    type: overrides.type ?? 'expense',
    date: overrides.date ?? '2026-11-10T12:00:00.000Z',
    description: overrides.description ?? 'Teste',
    tagId: overrides.tagId ?? '',
    cardId: overrides.cardId ?? null,
    isRecurring: overrides.isRecurring ?? false,
    recurringFrequency: overrides.recurringFrequency,
    recurringIndefinite: overrides.recurringIndefinite,
    recurringCount: overrides.recurringCount,
    installmentGroupId: overrides.installmentGroupId ?? null,
    installmentIndex: overrides.installmentIndex ?? null,
    installmentTotal: overrides.installmentTotal ?? null,
    updatedAt: overrides.updatedAt ?? '2026-11-10T12:00:00.000Z',
    deletedAt: overrides.deletedAt ?? null,
  };
}

describe('recurringBillClassifier', () => {
  it('classifies Brazilian water, electricity, gas, telecom, housing, health, and subscriptions', () => {
    expect(classifyRecurringBill('DEB AUT SABESP 10/2026')).toMatchObject({
      category: 'water',
      merchantKey: 'sabesp',
      isVariableUtility: true,
      confidence: 'high',
    });
    expect(classifyRecurringBill('PAGTO BOLETO ENEL SP')).toMatchObject({
      category: 'electricity',
      merchantKey: 'enel',
      isVariableUtility: true,
      confidence: 'high',
    });
    expect(classifyRecurringBill('COMGAS FATURA MENSAL')).toMatchObject({
      category: 'gas',
      merchantKey: 'comgas',
      isVariableUtility: true,
    });
    expect(classifyRecurringBill('VIVO FIBRA RESIDENCIAL')).toMatchObject({
      category: 'telecom',
      merchantKey: 'vivo',
    });
    expect(classifyRecurringBill('CONDOMINIO ED SOLAR')).toMatchObject({
      category: 'housing',
      merchantKey: 'condominio',
    });
    expect(classifyRecurringBill('SMART FIT ACADEMIA')).toMatchObject({
      category: 'health',
      merchantKey: 'smart_fit',
    });
    expect(classifyRecurringBill('NETFLIX.COM')).toMatchObject({
      category: 'subscription',
      merchantKey: 'netflix',
    });
    expect(classifyRecurringBill('SEM PARAR PEDAGIO')).toMatchObject({
      category: 'subscription',
      merchantKey: 'sem_parar',
    });
    expect(classifyRecurringBill('PADARIA DO ZE')).toBeNull();
  });

  it('uses Pluggy category hints as medium-confidence fallback', () => {
    expect(classifyRecurringBill('Empresa Municipal XYZ', 'Utilities - Water')).toMatchObject({
      category: 'water',
      isVariableUtility: true,
      confidence: 'medium',
    });
    expect(classifyRecurringBill('Fornecedor Energia', 'Electricity')).toMatchObject({
      category: 'electricity',
      confidence: 'medium',
    });
    expect(classifyRecurringBill('Provedor Local', 'Telecommunications')).toMatchObject({
      category: 'telecom',
      confidence: 'medium',
    });
  });

  it('collapses noisy bank boilerplate descriptors into one canonical merchant key', () => {
    const k1 = resolveRecurringMerchantKey('DEB AUT SABESP 10/2026');
    const k2 = resolveRecurringMerchantKey('PAGTO BOLETO SABESP 11/2026');
    const k3 = resolveRecurringMerchantKey('Convenio - Sabesp Agua e Esgoto');
    expect(k1).toBe('sabesp');
    expect(k2).toBe('sabesp');
    expect(k3).toBe('sabesp');

    const c1 = resolveRecurringMerchantKey('PIX ENVIADO Academia Bairro 10/2026');
    const c2 = resolveRecurringMerchantKey('PAGTO BOLETO Academia Bairro 11/2026');
    expect(c1).toBe('academia bairro');
    expect(c2).toBe('academia bairro');
  });

  it('detects known utilities from a single occurrence and flags variable amounts', () => {
    const detected = detectSmartRecurringBills(
      [
        { dateYmd: '2026-10-15', amount: 82.4, description: 'DEB AUT SABESP', type: 'daily' },
        { dateYmd: '2026-11-15', amount: 114.9, description: 'PAGTO BOLETO SABESP', type: 'expense' },
        { dateYmd: '2026-11-18', amount: 189.0, description: 'ENEL DISTRIBUICAO SP', type: 'expense' },
      ],
      [],
    );

    expect(detected).toHaveLength(2);
    const enel = detected.find((d) => d.merchantKey === 'enel');
    const sabesp = detected.find((d) => d.merchantKey === 'sabesp');
    expect(enel).toMatchObject({
      category: 'electricity',
      occurrenceCount: 1,
      distinctMonths: 1,
      isVariableAmount: false,
      alreadyRecurring: false,
    });
    expect(sabesp).toMatchObject({
      category: 'water',
      occurrenceCount: 2,
      distinctMonths: 2,
      latestAmount: 114.9,
      latestDateYmd: '2026-11-15',
      typicalDayOfMonth: 15,
      nextExpectedDateYmd: '2026-12-15',
      isVariableAmount: true,
    });
  });

  it('detects custom recurring payments by amount consistency OR day-of-month cadence', () => {
    const detected = detectSmartRecurringBills(
      [
        // Consistent amount across 2 months
        { dateYmd: '2026-10-05', amount: 139.9, description: 'Academia Bairro', type: 'expense' },
        { dateYmd: '2026-11-05', amount: 139.9, description: 'Academia Bairro', type: 'expense' },
        // Variable amount (~50% spread) but tight day-of-month cadence (<= 5 days)
        { dateYmd: '2026-10-10', amount: 100, description: 'Diarista Maria', type: 'expense' },
        { dateYmd: '2026-11-12', amount: 150, description: 'Diarista Maria', type: 'expense' },
        // Wild swing with scattered dates -> ignored
        { dateYmd: '2026-10-02', amount: 20, description: 'Mercadinho Esquina', type: 'daily' },
        { dateYmd: '2026-11-24', amount: 220, description: 'Mercadinho Esquina', type: 'daily' },
      ],
      [],
    );

    expect(detected.map((d) => d.merchantKey)).toContain('academia bairro');
    expect(detected.map((d) => d.merchantKey)).toContain('diarista maria');
    expect(detected.map((d) => d.merchantKey)).not.toContain('mercadinho esquina');
  });

  it('excludes deleted, virtual, income, savings, installment, and dismissed entries', () => {
    const existing: Transaction[] = [
      makeTx({ id: 'del-1', description: 'Sabesp', deletedAt: '2026-11-20T00:00:00.000Z' }),
      makeTx({ id: 'virtual-1', description: 'Enel' }),
      makeTx({ id: 'occ-1__occ_2026-11-10', description: 'Comgas' }),
      makeTx({ id: 'inst-1', description: 'Vivo Loja', installmentGroupId: 'grp-1', installmentTotal: 6 }),
      makeTx({ id: 'inc-1', description: 'Aluguel Recebido', type: 'income' }),
      makeTx({ id: 'sav-1', description: 'Condominio Reserva', type: 'savings' }),
    ];

    const detected = detectSmartRecurringBills(
      [{ dateYmd: '2026-11-10', amount: 55, description: 'Netflix', type: 'credit' }],
      existing,
      { dismissedKeys: ['netflix'] },
    );

    expect(detected).toHaveLength(0);
  });

  it('tracks existing active recurring rules and prioritizes unflagged items first', () => {
    const existing: Transaction[] = [
      makeTx({
        id: 'rec-sabesp',
        description: 'SABESP',
        amount: 95,
        date: '2026-10-15T12:00:00.000Z',
        isRecurring: true,
        recurringFrequency: 'monthly',
        recurringIndefinite: true,
      }),
      makeTx({
        id: 'tx-enel',
        description: 'ENEL',
        amount: 180,
        date: '2026-11-12T12:00:00.000Z',
        isRecurring: false,
      }),
    ];

    const map = buildExistingRecurringMap(existing);
    expect(map.get('sabesp')?.id).toBe('rec-sabesp');
    expect(buildExistingRecurringMerchantKeySet(existing).has('sabesp')).toBe(true);

    const detected = detectSmartRecurringBills([], existing);
    expect(detected[0]).toMatchObject({
      merchantKey: 'enel',
      alreadyRecurring: false,
      latestTxId: 'tx-enel',
    });
    expect(detected[1]).toMatchObject({
      merchantKey: 'sabesp',
      alreadyRecurring: true,
      activeRecurringTxId: 'rec-sabesp',
    });
  });

  it('computes safe monthly rollover caps without overlapping or truncating past rules', () => {
    // Active since Sept, new real bill arrives in Nov -> cap old rule at 2 months (Sept + Oct)
    expect(computeRecurringRolloverCap('2026-09-15', '2026-11-15', true, null)).toBe(2);
    // Active since Oct, new bill in Nov -> cap at 1 month (Oct only)
    expect(computeRecurringRolloverCap('2026-10-15', '2026-11-14', true, null)).toBe(1);
    // Same month or older bill -> no rollover
    expect(computeRecurringRolloverCap('2026-11-01', '2026-11-20', true, null)).toBeNull();
    expect(computeRecurringRolloverCap('2026-12-01', '2026-11-20', true, null)).toBeNull();
    // Already finite rule ending before new bill -> no rollover
    expect(computeRecurringRolloverCap('2026-08-10', '2026-11-10', false, 2)).toBeNull();
    // Finite rule extending past new bill -> cap to monthsElapsed
    expect(computeRecurringRolloverCap('2026-08-10', '2026-11-10', false, 12)).toBe(3);
  });

  it('cleans Nubank Pix pipe labels and recognizes AmazonPrimeBR, MeliMais, Uber One, and Qobuz', () => {
    const detected = detectSmartRecurringBills(
      [
        {
          dateYmd: '2026-11-30',
          amount: 308.15,
          description: 'Transferência enviada pelo Pix|ELETROPAULO METROPOLITANA ELETRICIDADE DE SAO PAULO S A',
          type: 'expense',
        },
        {
          dateYmd: '2026-11-30',
          amount: 132.7,
          description: 'Transferência enviada pelo Pix|COMPANHIA DE SANEAMENTO BASICO DO ESTADO DE SAO PAULO SABESP',
          type: 'expense',
        },
        {
          dateYmd: '2026-11-30',
          amount: 150,
          description: 'Transferência enviada pelo Pix|TELEFONICA BRASIL S.A.',
          type: 'expense',
        },
        { dateYmd: '2026-11-11', amount: 19.9, description: 'AmazonPrimeBR', type: 'credit' },
        { dateYmd: '2026-11-11', amount: 9.9, description: 'MP*MELIMAIS', type: 'credit' },
        { dateYmd: '2026-12-14', amount: 19.9, description: 'Uber *One Membership U', type: 'credit' },
        { dateYmd: '2026-12-02', amount: 10.39, description: 'Qobuz', type: 'credit' },
      ],
      [],
    );

    const byKey = new Map(detected.map((d) => [d.merchantKey, d]));
    expect(byKey.get('eletropaulo')?.label).toBe('Enel (Eletropaulo)');
    expect(byKey.get('sabesp')?.label).toBe('Sabesp');
    expect(byKey.get('vivo')?.label).toBe('Vivo');
    expect(byKey.get('amazon_prime')?.category).toBe('subscription');
    expect(byKey.get('meli_mais')?.category).toBe('subscription');
    expect(byKey.get('uber_one')?.category).toBe('subscription');
    expect(byKey.get('qobuz')?.category).toBe('subscription');
  });

  it('blocks ad-hoc retail, fees, transit, and Uber rides while keeping Uber One and detects false positives', () => {
    const detected = detectSmartRecurringBills(
      [
        { dateYmd: '2026-10-10', amount: 12, description: 'Compra no débito|ATACADAO 656 AS', type: 'daily' },
        { dateYmd: '2026-11-10', amount: 12, description: 'Compra no débito|ATACADAO 656 AS', type: 'daily' },
        { dateYmd: '2026-10-10', amount: 5.4, description: 'Compra no débito|AUTOPASS S.A*ATM TMOB', type: 'daily' },
        { dateYmd: '2026-11-10', amount: 5.4, description: 'Compra no débito|AUTOPASS S.A*ATM TMOB', type: 'daily' },
        { dateYmd: '2026-10-10', amount: 25, description: 'Transferência enviada pelo Pix|UBER DO BRASIL TECNOLOGIA LTDA.', type: 'daily' },
        { dateYmd: '2026-11-10', amount: 25, description: 'Transferência enviada pelo Pix|UBER DO BRASIL TECNOLOGIA LTDA.', type: 'daily' },
        { dateYmd: '2026-10-02', amount: 2.6, description: 'IOF ADICIONAL - AUTOMATICO', type: 'daily' },
        { dateYmd: '2026-11-02', amount: 2.6, description: 'IOF ADICIONAL - AUTOMATICO', type: 'daily' },
        { dateYmd: '2026-12-14', amount: 19.9, description: 'Uber *One Membership U', type: 'credit' },
      ],
      [],
    );

    expect(detected.map((d) => d.merchantKey)).toEqual(['uber_one']);

    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'IOF de compra internacional', isRecurring: true, type: 'credit', amount: 0.36 }))).toBe(true);
    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'JUROS SALDO UTILIZ ATE LIMITE PERIODO: 01/11 A 30/11/26', isRecurring: true, type: 'daily', amount: 19.67 }))).toBe(true);
    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'Compra no débito|ATACADAO 656 AS', isRecurring: true, type: 'daily', amount: 9.4 }))).toBe(true);
    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'Compra no débito|CINEMARK TATUAPE II', isRecurring: true, type: 'daily', amount: 103 }))).toBe(true);
    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'Compra no débito|AUTOPASS S.A*ATM TMOB', isRecurring: true, type: 'daily', amount: 5.4 }))).toBe(true);
    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'Uber *One Membership U', isRecurring: true, type: 'credit', amount: 19.9 }))).toBe(false);
    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'Transferência enviada pelo Pix|ELETROPAULO METROPOLITANA', isRecurring: true, type: 'expense', amount: 308.15 }))).toBe(false);
    expect(isLikelyFalsePositiveRecurring(makeTx({ description: 'IOF de compra internacional', isRecurring: false, type: 'credit', amount: 0.36 }))).toBe(false);
  });
});
