-- supabase/migrations/0006_telegram_bot.sql
-- Telegram + Vision AI receipt/screenshot bot integration tables,
-- pairing-code RPC, strict RLS policies, and account-deletion cleanup.

-- 1. Telegram account links (one active Telegram chat per Prumo user, and vice versa)
CREATE TABLE IF NOT EXISTS public.telegram_links (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  telegram_chat_id BIGINT NOT NULL UNIQUE,
  telegram_user_id BIGINT NOT NULL,
  telegram_username TEXT,
  telegram_first_name TEXT,
  default_type TEXT NOT NULL DEFAULT 'daily'
    CHECK (default_type IN ('income', 'expense', 'daily', 'savings', 'credit')),
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telegram_links_chat_id ON public.telegram_links(telegram_chat_id);

ALTER TABLE public.telegram_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_links FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "telegram_links_select_own" ON public.telegram_links;
DROP POLICY IF EXISTS "telegram_links_update_own" ON public.telegram_links;
DROP POLICY IF EXISTS "telegram_links_delete_own" ON public.telegram_links;

CREATE POLICY "telegram_links_select_own" ON public.telegram_links
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "telegram_links_update_own" ON public.telegram_links
  FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "telegram_links_delete_own" ON public.telegram_links
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- Prevent authenticated clients from hijacking telegram_chat_id / telegram_user_id via PostgREST UPDATE
CREATE OR REPLACE FUNCTION public.enforce_telegram_link_identity()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND (
    NEW.telegram_chat_id IS DISTINCT FROM OLD.telegram_chat_id OR
    NEW.telegram_user_id IS DISTINCT FROM OLD.telegram_user_id OR
    NEW.user_id IS DISTINCT FROM OLD.user_id
  ) THEN
    RAISE EXCEPTION 'telegram identity columns are immutable for authenticated users'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_telegram_links_identity ON public.telegram_links;
CREATE TRIGGER trg_telegram_links_identity
  BEFORE UPDATE ON public.telegram_links
  FOR EACH ROW EXECUTE FUNCTION public.enforce_telegram_link_identity();

-- 2. Short-lived 1-time pairing codes generated from inside Prumo
CREATE TABLE IF NOT EXISTS public.telegram_pairing_codes (
  code TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telegram_pairing_codes_user_id ON public.telegram_pairing_codes(user_id);
CREATE INDEX IF NOT EXISTS idx_telegram_pairing_codes_expires ON public.telegram_pairing_codes(expires_at);

ALTER TABLE public.telegram_pairing_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_pairing_codes FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "telegram_pairing_codes_select_own" ON public.telegram_pairing_codes;
DROP POLICY IF EXISTS "telegram_pairing_codes_delete_own" ON public.telegram_pairing_codes;

CREATE POLICY "telegram_pairing_codes_select_own" ON public.telegram_pairing_codes
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "telegram_pairing_codes_delete_own" ON public.telegram_pairing_codes
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- 3. Audit log & idempotency ledger of Telegram imports (screenshots, documents, text)
CREATE TABLE IF NOT EXISTS public.telegram_imports (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  telegram_chat_id BIGINT NOT NULL,
  telegram_message_id BIGINT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('photo', 'document', 'text')),
  raw_caption TEXT,
  ai_provider TEXT,
  extracted_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  transaction_ids UUID[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'processing' CHECK (status IN ('processing', 'imported', 'undone', 'failed')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (telegram_chat_id, telegram_message_id)
);

CREATE INDEX IF NOT EXISTS idx_telegram_imports_user_created
  ON public.telegram_imports(user_id, created_at DESC);

ALTER TABLE public.telegram_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_imports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "telegram_imports_select_own" ON public.telegram_imports;

CREATE POLICY "telegram_imports_select_own" ON public.telegram_imports
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

-- 4. RPC: Generate a cryptographically random 8-char pairing code (10-minute TTL)
CREATE OR REPLACE FUNCTION public.create_telegram_pairing_code()
RETURNS TABLE(code TEXT, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  target_user_id UUID := auth.uid();
  alphabet CONSTANT TEXT := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  raw_bytes BYTEA;
  generated_code TEXT := '';
  expiry TIMESTAMPTZ := NOW() + INTERVAL '10 minutes';
  idx INTEGER;
  attempt INTEGER := 0;
BEGIN
  IF target_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- Clean up previous unconsumed or expired codes for this user
  DELETE FROM public.telegram_pairing_codes
  WHERE user_id = target_user_id
    AND (consumed_at IS NULL OR expires_at < NOW());

  LOOP
    attempt := attempt + 1;
    IF attempt > 10 THEN
      RAISE EXCEPTION 'Unable to generate unique pairing code';
    END IF;

    raw_bytes := gen_random_bytes(8);
    generated_code := '';
    FOR idx IN 0..7 LOOP
      generated_code := generated_code || substr(alphabet, (get_byte(raw_bytes, idx) % 32) + 1, 1);
    END LOOP;

    BEGIN
      INSERT INTO public.telegram_pairing_codes(code, user_id, expires_at)
      VALUES (generated_code, target_user_id, expiry);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Retry with fresh random bytes
    END;
  END LOOP;

  RETURN QUERY SELECT generated_code, expiry;
END;
$$;

REVOKE ALL ON FUNCTION public.create_telegram_pairing_code() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_telegram_pairing_code() TO authenticated;

-- 5. Keep delete_my_account() in sync with new Telegram tables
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

  DELETE FROM public.telegram_imports WHERE user_id = target_user_id;
  DELETE FROM public.telegram_pairing_codes WHERE user_id = target_user_id;
  DELETE FROM public.telegram_links WHERE user_id = target_user_id;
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

REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;
