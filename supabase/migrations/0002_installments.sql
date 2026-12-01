-- supabase/migrations/0002_installments.sql
-- Adds installment (compra parcelada) metadata columns to public.transactions.

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS installment_group_id UUID,
  ADD COLUMN IF NOT EXISTS installment_index INTEGER CHECK (installment_index IS NULL OR installment_index >= 1),
  ADD COLUMN IF NOT EXISTS installment_total INTEGER CHECK (installment_total IS NULL OR installment_total >= 2);

CREATE INDEX IF NOT EXISTS idx_transactions_installment_group
  ON public.transactions(user_id, installment_group_id)
  WHERE installment_group_id IS NOT NULL;
