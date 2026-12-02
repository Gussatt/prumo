-- supabase/migrations/0003_credit_cards.sql
-- Adds credit_cards table (with RLS + synced_at trigger) and card_id foreign key on transactions.

CREATE TABLE IF NOT EXISTS public.credit_cards (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  closing_day INTEGER CHECK (closing_day IS NULL OR (closing_day >= 1 AND closing_day <= 31)),
  due_day INTEGER CHECK (due_day IS NULL OR (due_day >= 1 AND due_day <= 31)),
  color TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_credit_cards_user_synced ON public.credit_cards(user_id, synced_at);

DROP TRIGGER IF EXISTS trg_credit_cards_synced_at ON public.credit_cards;
CREATE TRIGGER trg_credit_cards_synced_at
  BEFORE INSERT OR UPDATE ON public.credit_cards
  FOR EACH ROW EXECUTE FUNCTION public.set_synced_at();

ALTER TABLE public.credit_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_cards FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "credit_cards_select_own" ON public.credit_cards;
DROP POLICY IF EXISTS "credit_cards_insert_own" ON public.credit_cards;
DROP POLICY IF EXISTS "credit_cards_update_own" ON public.credit_cards;
DROP POLICY IF EXISTS "credit_cards_delete_own" ON public.credit_cards;

CREATE POLICY "credit_cards_select_own" ON public.credit_cards
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "credit_cards_insert_own" ON public.credit_cards
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id);
CREATE POLICY "credit_cards_update_own" ON public.credit_cards
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "credit_cards_delete_own" ON public.credit_cards
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS card_id UUID REFERENCES public.credit_cards(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_transactions_card_id
  ON public.transactions(user_id, card_id)
  WHERE card_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  target_user_id UUID := auth.uid();
BEGIN
  IF target_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  DELETE FROM public.tag_keywords WHERE user_id = target_user_id;
  DELETE FROM public.transactions WHERE user_id = target_user_id;
  DELETE FROM public.credit_cards WHERE user_id = target_user_id;
  DELETE FROM public.budget_categories WHERE user_id = target_user_id;
  DELETE FROM public.tags WHERE user_id = target_user_id;
  DELETE FROM public.daily_status WHERE user_id = target_user_id;
  DELETE FROM public.user_config WHERE user_id = target_user_id;
  DELETE FROM auth.users WHERE id = target_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;
