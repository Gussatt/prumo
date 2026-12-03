-- supabase/migrations/0004_sync_lww_and_ownership.sql
-- Adds server-side BEFORE UPDATE LWW guard triggers across all synced tables
-- and ownership validation triggers for tag_keywords.tag_id and transactions.card_id.

CREATE OR REPLACE FUNCTION public.enforce_sync_lww()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.updated_at < OLD.updated_at THEN
    RETURN NULL;
  END IF;
  IF NEW.updated_at = OLD.updated_at AND OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'transactions',
    'tags',
    'tag_keywords',
    'budget_categories',
    'daily_status',
    'user_config',
    'credit_cards'
  ]
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_lww ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%s_lww BEFORE UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.enforce_sync_lww()',
      tbl, tbl
    );
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_tag_keyword_ownership()
RETURNS TRIGGER
LANGUAGE plpgsql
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

DROP TRIGGER IF EXISTS trg_tag_keywords_ownership ON public.tag_keywords;
CREATE TRIGGER trg_tag_keywords_ownership
  BEFORE INSERT OR UPDATE ON public.tag_keywords
  FOR EACH ROW EXECUTE FUNCTION public.enforce_tag_keyword_ownership();

CREATE OR REPLACE FUNCTION public.enforce_transaction_card_ownership()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.card_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.credit_cards c
    WHERE c.id = NEW.card_id AND c.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'card_id % does not belong to user %', NEW.card_id, NEW.user_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_ownership ON public.transactions;
CREATE TRIGGER trg_transactions_ownership
  BEFORE INSERT OR UPDATE ON public.transactions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_transaction_card_ownership();
