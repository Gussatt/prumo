-- supabase/migrations/0005_transaction_tag_ownership.sql
-- Adds server-side ownership validation for transactions.tag_id (preserving
-- trg_transactions_ownership on transactions.card_id from 0004).

CREATE OR REPLACE FUNCTION public.enforce_transaction_tag_ownership()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  IF NEW.tag_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.tags t
    WHERE t.id = NEW.tag_id AND t.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'tag_id % does not belong to user %', NEW.tag_id, NEW.user_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_tag_ownership ON public.transactions;
CREATE TRIGGER trg_transactions_tag_ownership
  BEFORE INSERT OR UPDATE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_transaction_tag_ownership();
