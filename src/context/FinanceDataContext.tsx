import React, { createContext, useContext, useMemo } from 'react';
import {
  useSQL,
  useConfigValue,
  type Transaction,
  type Tag,
  type BudgetCategory,
  type CreditCard,
} from '../db/db';
import { filterTransactionsByMetric } from '../hooks/useFilteredTransactions';
import { calculateDailyBudget } from '../utils/budgetCalc';
import { computeFutureBalances } from '../utils/ledgerEngine';

export interface FinanceDataValue {
  transactions: Transaction[];
  saldosTransactions: Transaction[];
  tags: Tag[];
  tagKeywords: { id: string; tagId: string; keyword: string }[];
  budgetCategories: BudgetCategory[];
  creditCards: CreditCard[];
  dailyDivisor: number;
  dailyAllowance: number;
  futureBalances9: number[];
}

const FinanceDataContext = createContext<FinanceDataValue | undefined>(undefined);

export const FinanceDataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const transactions = useSQL<Transaction>(
    'SELECT * FROM transactions WHERE deleted_at IS NULL ORDER BY date ASC'
  );
  const tags = useSQL<Tag>('SELECT * FROM tags WHERE deleted_at IS NULL ORDER BY name ASC');
  const rawTagKeywords = useSQL<{ id: string; tagId: string; keyword: string }>(
    'SELECT id, tag_id, keyword FROM tag_keywords WHERE deleted_at IS NULL'
  );
  const tagKeywords = useMemo(() => {
    const tagRank = new Map<string, number>();
    tags.forEach((tg, index) => {
      tagRank.set(tg.id, index);
    });
    return rawTagKeywords
      .filter((kw) => tagRank.has(kw.tagId))
      .sort((a, b) => (tagRank.get(a.tagId) ?? 0) - (tagRank.get(b.tagId) ?? 0));
  }, [rawTagKeywords, tags]);
  const budgetCategories = useSQL<BudgetCategory>(
    'SELECT * FROM budget_categories WHERE deleted_at IS NULL'
  );
  const creditCards = useSQL<CreditCard>(
    'SELECT * FROM credit_cards WHERE deleted_at IS NULL'
  );
  const divisorStr = useConfigValue('daily_divisor', '30');
  const dailyDivisor = Math.max(1, Number(divisorStr) || 30);

  const dailyAllowance = useMemo(
    () => calculateDailyBudget(budgetCategories, dailyDivisor).daily,
    [budgetCategories, dailyDivisor]
  );

  const saldosTransactions = useMemo(
    () => filterTransactionsByMetric(transactions, tags, 'calcSaldos'),
    [transactions, tags]
  );

  const futureBalances9 = useMemo(
    () =>
      computeFutureBalances({
        transactions: saldosTransactions,
        creditCards,
        dailyAllowance,
        count: 9,
      }),
    [saldosTransactions, creditCards, dailyAllowance]
  );

  const value = useMemo<FinanceDataValue>(
    () => ({
      transactions,
      saldosTransactions,
      tags,
      tagKeywords,
      budgetCategories,
      creditCards,
      dailyDivisor,
      dailyAllowance,
      futureBalances9,
    }),
    [
      transactions,
      saldosTransactions,
      tags,
      tagKeywords,
      budgetCategories,
      creditCards,
      dailyDivisor,
      dailyAllowance,
      futureBalances9,
    ]
  );

  return <FinanceDataContext.Provider value={value}>{children}</FinanceDataContext.Provider>;
};

export function useFinanceData(): FinanceDataValue {
  const ctx = useContext(FinanceDataContext);
  if (!ctx) {
    throw new Error('useFinanceData must be used within a FinanceDataProvider');
  }
  return ctx;
}
