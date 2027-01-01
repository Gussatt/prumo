import { describe, expect, it } from 'vitest';
import { translations } from '../context/translations';
import {
  buildBankSnapshotPromptBlock,
  buildBankSnapshotSummary,
  detectBankSnapshotFocus,
  formatBankSnapshotReply,
  isValidBankSnapshotFocus,
  parseAccountsSnapshotForAi,
  parsePortfolioSnapshotForAi,
  PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY,
  PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY,
} from './pluggyAiContext';

const UUID_BANK_ITEM = '11111111-2222-4333-8444-555555555555';
const UUID_DUPE_ITEM = '99999999-8888-4777-8666-555555555555';
const UUID_ACCT_1 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const UUID_ACCT_2 = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
const UUID_INV_1 = 'cccccccc-dddd-4eee-8fff-111111111111';
const UUID_LOAN_1 = 'dddddddd-eeee-4fff-8111-222222222222';
const RAW_ACCOUNT_NUMBER = '98765432-1';
const RAW_CARD_NUMBER = '43218765';
const RAW_CPF = '123.456.789-00';

const SAMPLE_ACCOUNTS_RAW = JSON.stringify({
  version: 1,
  syncedAt: '2026-12-20T15:30:00.000Z',
  items: [{ id: UUID_BANK_ITEM }],
  duplicateItemIds: [UUID_DUPE_ITEM],
  accounts: [
    {
      id: UUID_ACCT_1,
      itemId: UUID_BANK_ITEM,
      inferredBankName: 'Nubank',
      type: 'BANK',
      subtype: 'CHECKING_ACCOUNT',
      number: RAW_ACCOUNT_NUMBER,
      name: `Conta ${RAW_ACCOUNT_NUMBER}`,
      marketingName: `NuConta ${UUID_ACCT_1}`,
      balance: 2500.45,
      currencyCode: 'BRL',
    },
    {
      id: 'acct-inter',
      itemId: UUID_BANK_ITEM,
      inferredBankName: 'Inter',
      type: 'BANK',
      subtype: 'SAVINGS_ACCOUNT',
      number: '1234567-8',
      name: `Poupanca CPF ${RAW_CPF}`,
      balance: 1000.1,
      currencyCode: 'BRL',
    },
    {
      id: 'acct-dupe',
      itemId: UUID_DUPE_ITEM,
      inferredBankName: 'DupeBank',
      type: 'BANK',
      subtype: 'CHECKING_ACCOUNT',
      number: '5555555-5',
      name: 'Conta Duplicada',
      balance: 99999.99,
      currencyCode: 'BRL',
    },
    {
      id: UUID_ACCT_2,
      itemId: UUID_BANK_ITEM,
      inferredBankName: 'Nubank',
      type: 'CREDIT',
      number: RAW_CARD_NUMBER,
      name: `Cartao ****${RAW_CARD_NUMBER}`,
      marketingName: 'Ultravioleta',
      balance: 850.25,
      currencyCode: 'BRL',
      creditData: {
        availableCreditLimit: 9149.75,
        creditLimit: 10000,
        balanceDueDate: '2027-01-10T00:00:00.000Z',
      },
    },
    {
      id: 'card-dupe',
      itemId: UUID_DUPE_ITEM,
      inferredBankName: 'DupeCard',
      type: 'CREDIT',
      number: '11112222',
      name: 'Dupe Card',
      balance: 5000,
      currencyCode: 'BRL',
      creditData: {
        availableCreditLimit: 20000,
        creditLimit: 25000,
      },
    },
  ],
  totalBankBalance: 103500.54,
  totalCreditBalance: 5850.25,
  totalCreditLimit: 35000,
  totalAvailableCreditLimit: 29149.75,
});

const SAMPLE_PORTFOLIO_RAW = JSON.stringify({
  version: 1,
  syncedAt: '2026-12-20T16:00:00.000Z',
  investments: [
    {
      id: UUID_INV_1,
      itemId: UUID_BANK_ITEM,
      institutionName: 'BTG Pactual',
      name: 'CDB Liquidez',
      type: 'FIXED_INCOME',
      balance: 15000.5,
    },
    {
      id: 'inv-2',
      itemId: UUID_BANK_ITEM,
      institutionName: 'BTG Pactual',
      name: 'Tesouro Selic',
      type: 'FIXED_INCOME',
      balance: 5000.25,
    },
    {
      id: 'inv-3',
      itemId: UUID_BANK_ITEM,
      institutionName: 'XP',
      name: 'ETF IVVB11',
      type: 'EQUITY',
      balance: 12000,
    },
    {
      id: 'inv-dupe',
      itemId: UUID_DUPE_ITEM,
      institutionName: 'DupeBroker',
      name: 'Dupe CDB',
      type: 'FIXED_INCOME',
      balance: 80000,
    },
  ],
  loans: [
    {
      id: UUID_LOAN_1,
      itemId: UUID_BANK_ITEM,
      institutionName: 'Itaú',
      contractName: `Empréstimo ${UUID_LOAN_1}`,
      outstandingBalance: 4200.8,
      paidInstallments: 12,
      totalInstallments: 24,
      nextDueDate: '2027-01-15T12:00:00.000Z',
      nextInstallmentAmount: 410.5,
    },
    {
      id: 'loan-dupe',
      itemId: UUID_DUPE_ITEM,
      institutionName: 'DupeBank',
      contractName: 'Dupe Loan',
      outstandingBalance: 50000,
    },
  ],
  duplicateInvestmentsSkipped: 1,
  duplicateLoansSkipped: 1,
  totalInvestedBalance: 112000.75,
  totalLoanOutstanding: 54200.8,
  netWorthDelta: 57800,
  syncedItemCount: 1,
  failedItemIds: [UUID_DUPE_ITEM],
});

describe('pluggyAiContext parsers & summary builder', () => {
  it('exposes the expected config keys and returns null for invalid/wrong-version JSON', () => {
    expect(PLUGGY_ACCOUNTS_SNAPSHOT_CONFIG_KEY).toBe('pluggy_accounts_snapshot_v1');
    expect(PLUGGY_PORTFOLIO_SNAPSHOT_CONFIG_KEY).toBe('pluggy_portfolio_snapshot_v1');

    expect(parseAccountsSnapshotForAi('')).toBeNull();
    expect(parseAccountsSnapshotForAi(null)).toBeNull();
    expect(parseAccountsSnapshotForAi('{not-json')).toBeNull();
    expect(parseAccountsSnapshotForAi('{"version":2,"accounts":[]}')).toBeNull();
    expect(parseAccountsSnapshotForAi('[]')).toBeNull();

    expect(parsePortfolioSnapshotForAi('')).toBeNull();
    expect(parsePortfolioSnapshotForAi(undefined)).toBeNull();
    expect(parsePortfolioSnapshotForAi('corrupted')).toBeNull();
    expect(parsePortfolioSnapshotForAi('{"version":99,"investments":[],"loans":[]}')).toBeNull();
  });

  it('excludes duplicateItemIds, uses integer-cent math, and strips all PII/UUIDs/account numbers', () => {
    const accountsSnap = parseAccountsSnapshotForAi(SAMPLE_ACCOUNTS_RAW);
    const portfolioSnap = parsePortfolioSnapshotForAi(SAMPLE_PORTFOLIO_RAW);
    expect(accountsSnap).not.toBeNull();
    expect(portfolioSnap).not.toBeNull();

    const summary = buildBankSnapshotSummary(accountsSnap, portfolioSnap, 2000);

    // Excludes DupeBank / DupeCard / DupeBroker / Dupe Loan
    expect(summary.bankAccounts).toHaveLength(2);
    expect(summary.creditCards).toHaveLength(1);
    expect(summary.investmentCount).toBe(3);
    expect(summary.loanCount).toBe(1);
    expect(summary.duplicateItemsExcluded).toBeGreaterThanOrEqual(1);

    // Integer-cent exact math
    expect(summary.totalBankBalance).toBe(3500.55);
    expect(summary.totalCreditBalance).toBe(850.25);
    expect(summary.totalCreditLimit).toBe(10000);
    expect(summary.totalAvailableCreditLimit).toBe(9149.75);
    expect(summary.totalInvestedBalance).toBe(32000.75);
    expect(summary.totalLoanOutstanding).toBe(4200.8);
    expect(summary.netLiquidCash).toBe(2650.3);
    expect(summary.totalNetWorth).toBe(30450.25);
    expect(summary.prumoProjectedBalance).toBe(2000);
    expect(summary.outsidePrumoDelta).toBe(28450.25);

    expect(summary.topInstitutions).toEqual([
      { name: 'BTG Pactual', balance: 20000.75 },
      { name: 'XP', balance: 12000 },
    ]);

    expect(summary.loans[0]).toMatchObject({
      institutionName: 'Itaú',
      outstandingBalance: 4200.8,
      paidInstallments: 12,
      totalInstallments: 24,
      nextDueDate: '2027-01-15',
      nextInstallmentAmount: 410.5,
    });

    // Zero PII / UUID / account number / CPF leak anywhere in summary OR prompt block
    const serializedSummary = JSON.stringify(summary);
    const promptBlock = buildBankSnapshotPromptBlock(summary);
    for (const haystack of [serializedSummary, promptBlock]) {
      expect(haystack).not.toContain(UUID_BANK_ITEM);
      expect(haystack).not.toContain(UUID_DUPE_ITEM);
      expect(haystack).not.toContain(UUID_ACCT_1);
      expect(haystack).not.toContain(UUID_ACCT_2);
      expect(haystack).not.toContain(UUID_INV_1);
      expect(haystack).not.toContain(UUID_LOAN_1);
      expect(haystack).not.toContain(RAW_ACCOUNT_NUMBER);
      expect(haystack).not.toContain(RAW_CARD_NUMBER);
      expect(haystack).not.toContain(RAW_CPF);
      expect(haystack).not.toContain('DupeBank');
      expect(haystack).not.toContain('DupeBroker');
      expect(haystack).not.toContain('itemId');
      expect(haystack).not.toContain('accountId');
      expect(haystack).not.toMatch(/[—–]/);
    }

    expect(promptBlock).toContain('banksTotal=3500.55');
    expect(promptBlock).toContain('creditAvailable=9149.75/10000.00');
    expect(promptBlock).toContain('invested=32000.75 (3)');
    expect(promptBlock).toContain('loans=4200.80 (1)');
    expect(promptBlock).toContain('outsidePrumoDelta=28450.25');
  });

  it('returns zero totals when all accounts belong to duplicateItemIds', () => {
    const onlyDupes = parseAccountsSnapshotForAi(
      JSON.stringify({
        version: 1,
        duplicateItemIds: [UUID_DUPE_ITEM],
        accounts: [
          {
            id: 'a1',
            itemId: UUID_DUPE_ITEM,
            inferredBankName: 'Dupe',
            type: 'BANK',
            balance: 5000,
          },
        ],
        totalBankBalance: 5000,
      }),
    );
    const summary = buildBankSnapshotSummary(onlyDupes, null);
    expect(summary.totalBankBalance).toBe(0);
    expect(summary.bankAccounts).toEqual([]);
    expect(summary.outsidePrumoDelta).toBeNull();
  });

  it('detects all 5 PT-BR and EN focus queries without colliding with purchases or safe-to-spend', () => {
    expect(detectBankSnapshotFocus('Qual meu saldo real nos bancos?')).toBe('banks');
    expect(detectBankSnapshotFocus('Quanto tenho investido?')).toBe('investments');
    expect(detectBankSnapshotFocus('Qual limite livre dos meus cartões?')).toBe('cards');
    expect(detectBankSnapshotFocus('Como tá meu empréstimo?')).toBe('loans');
    expect(detectBankSnapshotFocus('Quanto dinheiro tenho fora do Prumo?')).toBe('outside_prumo');
    expect(detectBankSnapshotFocus('Me mostra o resumo do Open Finance')).toBe('overview');

    expect(detectBankSnapshotFocus('What is my real bank balance?')).toBe('banks');
    expect(detectBankSnapshotFocus('How much do I have invested?')).toBe('investments');
    expect(detectBankSnapshotFocus('What is my available credit limit?')).toBe('cards');
    expect(detectBankSnapshotFocus('How is my loan?')).toBe('loans');
    expect(detectBankSnapshotFocus('How much money do I have outside Prumo?')).toBe('outside_prumo');
    expect(detectBankSnapshotFocus('Show my total net worth')).toBe('overview');

    // Non-bank queries must return null
    expect(detectBankSnapshotFocus('gastei 50 no cartao nubank')).toBeNull();
    expect(detectBankSnapshotFocus('investi 200 hoje')).toBeNull();
    expect(detectBankSnapshotFocus('paguei o emprestimo 400')).toBeNull();
    expect(detectBankSnapshotFocus('quanto posso gastar hoje?')).toBeNull();
    expect(detectBankSnapshotFocus('onde eu tô gastando mais?')).toBeNull();

    expect(isValidBankSnapshotFocus('banks')).toBe(true);
    expect(isValidBankSnapshotFocus('__proto__')).toBe(false);
  });

  it('formats concise bilingual replies with zero em dashes and zero PII', () => {
    const accountsSnap = parseAccountsSnapshotForAi(SAMPLE_ACCOUNTS_RAW);
    const portfolioSnap = parsePortfolioSnapshotForAi(SAMPLE_PORTFOLIO_RAW);
    const summary = buildBankSnapshotSummary(accountsSnap, portfolioSnap, 2000);

    const focuses = ['banks', 'investments', 'cards', 'loans', 'outside_prumo', 'overview'] as const;
    for (const lang of ['pt', 'en'] as const) {
      for (const focus of focuses) {
        const msg = formatBankSnapshotReply(summary, focus, lang);
        expect(msg.length).toBeGreaterThan(15);
        expect(msg).not.toMatch(/[—–]/);
        expect(msg).not.toContain(UUID_BANK_ITEM);
        expect(msg).not.toContain(RAW_ACCOUNT_NUMBER);
      }
    }

    expect(formatBankSnapshotReply(summary, 'banks', 'pt')).toContain('3.500,55');
    expect(formatBankSnapshotReply(summary, 'investments', 'en')).toContain('32,000.75');
    expect(formatBankSnapshotReply(summary, 'cards', 'pt')).toContain('9.149,75');
    expect(formatBankSnapshotReply(summary, 'loans', 'pt')).toContain('4.200,80');
    expect(formatBankSnapshotReply(summary, 'outside_prumo', 'pt')).toContain('28.450,25');
  });

  it('maintains exact PT/EN translation parity for pluggy_ai.* keys with zero em dashes', () => {
    const ptKeys = Object.keys(translations.pt)
      .filter((k) => k.startsWith('pluggy_ai.'))
      .sort();
    const enKeys = Object.keys(translations.en)
      .filter((k) => k.startsWith('pluggy_ai.'))
      .sort();

    expect(ptKeys.length).toBeGreaterThan(20);
    expect(ptKeys).toEqual(enKeys);

    for (const key of ptKeys) {
      const ptVal = (translations.pt as Record<string, string>)[key];
      const enVal = (translations.en as Record<string, string>)[key];
      expect(ptVal.trim().length).toBeGreaterThan(0);
      expect(enVal.trim().length).toBeGreaterThan(0);
      expect(ptVal).not.toMatch(/[—–]/);
      expect(enVal).not.toMatch(/[—–]/);
    }
  });
});
