-- supabase/migrations/0007_mcp_tokens.sql
-- Remote MCP server bearer token registry, idempotency/audit ledger,
-- token lifecycle RPCs, strict RLS policies, and account-deletion cleanup.

-- 1. User-owned MCP Bearer tokens (raw token is NEVER persisted; only prefix + SHA-256 hex digest)
CREATE TABLE IF NOT EXISTS public.mcp_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label TEXT NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 80),
  token_prefix TEXT NOT NULL CHECK (token_prefix LIKE 'prm_%' AND char_length(token_prefix) BETWEEN 8 AND 16),
  token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  scopes TEXT[] NOT NULL DEFAULT ARRAY['transactions:read', 'transactions:write']::TEXT[]
    CHECK (
      scopes <@ ARRAY['transactions:read', 'transactions:write']::TEXT[]
      AND cardinality(scopes) BETWEEN 1 AND 2
      AND array_position(scopes, NULL::TEXT) IS NULL
    ),
  default_type TEXT NOT NULL DEFAULT 'daily'
    CHECK (default_type IN ('income', 'expense', 'daily', 'savings', 'credit')),
  timezone TEXT NOT NULL DEFAULT 'America/Sao_Paulo'
    CHECK (char_length(timezone) BETWEEN 1 AND 80 AND timezone ~ '^[A-Za-z0-9_+/:-]+$'),
  last_used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcp_tokens_user_created
  ON public.mcp_tokens(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mcp_tokens_active_hash
  ON public.mcp_tokens(token_hash)
  WHERE revoked_at IS NULL;

ALTER TABLE public.mcp_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_tokens FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.mcp_tokens FROM PUBLIC, anon;
REVOKE INSERT, UPDATE ON public.mcp_tokens FROM authenticated;
GRANT SELECT, DELETE ON public.mcp_tokens TO authenticated;
GRANT ALL ON public.mcp_tokens TO service_role;

DROP POLICY IF EXISTS "mcp_tokens_select_own" ON public.mcp_tokens;
DROP POLICY IF EXISTS "mcp_tokens_delete_own" ON public.mcp_tokens;

-- No direct INSERT/UPDATE policies for authenticated clients; creation & revocation go through RPCs.
CREATE POLICY "mcp_tokens_select_own" ON public.mcp_tokens
  FOR SELECT TO authenticated USING (auth.uid() = user_id);
CREATE POLICY "mcp_tokens_delete_own" ON public.mcp_tokens
  FOR DELETE TO authenticated USING (auth.uid() = user_id);

-- Defense-in-depth trigger preventing owner/hash/created_at mutation on UPDATE
CREATE OR REPLACE FUNCTION public.enforce_mcp_token_owner_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND (
    NEW.user_id IS DISTINCT FROM OLD.user_id OR
    NEW.token_hash IS DISTINCT FROM OLD.token_hash OR
    NEW.token_prefix IS DISTINCT FROM OLD.token_prefix OR
    NEW.created_at IS DISTINCT FROM OLD.created_at
  ) THEN
    RAISE EXCEPTION 'mcp_tokens owner and hash columns are immutable'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_mcp_tokens_owner_immutable ON public.mcp_tokens;
CREATE TRIGGER trg_mcp_tokens_owner_immutable
  BEFORE UPDATE ON public.mcp_tokens
  FOR EACH ROW EXECUTE FUNCTION public.enforce_mcp_token_owner_immutable();

-- 2. MCP audit log & write-tool idempotency ledger
CREATE TABLE IF NOT EXISTS public.mcp_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  token_id UUID REFERENCES public.mcp_tokens(id) ON DELETE SET NULL,
  tool_name TEXT NOT NULL CHECK (char_length(tool_name) BETWEEN 1 AND 80),
  idempotency_key TEXT CHECK (idempotency_key IS NULL OR char_length(idempotency_key) BETWEEN 1 AND 128),
  summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  transaction_ids UUID[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('processing', 'ok', 'replayed', 'undone', 'error')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_mcp_audit_log_idempotency
  ON public.mcp_audit_log(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mcp_audit_log_user_created
  ON public.mcp_audit_log(user_id, created_at DESC);

ALTER TABLE public.mcp_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_audit_log FORCE ROW LEVEL SECURITY;

REVOKE ALL ON public.mcp_audit_log FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, DELETE ON public.mcp_audit_log FROM authenticated;
GRANT SELECT ON public.mcp_audit_log TO authenticated;
GRANT ALL ON public.mcp_audit_log TO service_role;

DROP POLICY IF EXISTS "mcp_audit_log_select_own" ON public.mcp_audit_log;

-- Read-only for authenticated users; inserts/updates happen exclusively via service role in Edge Function.
CREATE POLICY "mcp_audit_log_select_own" ON public.mcp_audit_log
  FOR SELECT TO authenticated USING (auth.uid() = user_id);

-- 3. RPC: Create a new scoped MCP token (returns raw token ONCE, stores only SHA-256 hash)
CREATE OR REPLACE FUNCTION public.create_mcp_token(
  p_label TEXT,
  p_scopes TEXT[] DEFAULT ARRAY['transactions:read', 'transactions:write'],
  p_expires_in_days INTEGER DEFAULT NULL,
  p_default_type TEXT DEFAULT 'daily',
  p_timezone TEXT DEFAULT 'America/Sao_Paulo'
)
RETURNS TABLE(
  id UUID,
  token TEXT,
  token_prefix TEXT,
  label TEXT,
  scopes TEXT[],
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  target_user_id UUID := auth.uid();
  clean_label TEXT;
  clean_scopes TEXT[];
  clean_timezone TEXT;
  active_count INTEGER;
  raw_token TEXT;
  v_prefix TEXT;
  v_hash TEXT;
  computed_expires_at TIMESTAMPTZ;
  inserted_id UUID;
  inserted_created_at TIMESTAMPTZ;
BEGIN
  IF target_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  clean_label := btrim(regexp_replace(COALESCE(p_label, ''), '[[:cntrl:]]+', ' ', 'g'));
  IF char_length(clean_label) < 1 OR char_length(clean_label) > 80 THEN
    RAISE EXCEPTION 'Invalid token label: must be between 1 and 80 characters';
  END IF;

  IF p_scopes IS NULL
    OR cardinality(p_scopes) < 1
    OR array_position(p_scopes, NULL::TEXT) IS NOT NULL
    OR NOT COALESCE(p_scopes <@ ARRAY['transactions:read', 'transactions:write']::TEXT[], FALSE) THEN
    RAISE EXCEPTION 'Invalid scopes: must be a non-empty subset of transactions:read, transactions:write';
  END IF;

  SELECT ARRAY(SELECT DISTINCT s FROM unnest(p_scopes) AS s ORDER BY s)
    INTO clean_scopes;

  IF p_default_type IS NULL
    OR p_default_type NOT IN ('income', 'expense', 'daily', 'savings', 'credit') THEN
    RAISE EXCEPTION 'Invalid default_type';
  END IF;

  clean_timezone := COALESCE(NULLIF(btrim(p_timezone), ''), 'America/Sao_Paulo');
  IF char_length(clean_timezone) > 80 OR clean_timezone !~ '^[A-Za-z0-9_+/:-]+$' THEN
    RAISE EXCEPTION 'Invalid timezone';
  END IF;

  IF p_expires_in_days IS NOT NULL AND (p_expires_in_days < 1 OR p_expires_in_days > 365) THEN
    RAISE EXCEPTION 'expires_in_days must be between 1 and 365';
  END IF;

  -- Serialize concurrent token creation per user so the 20-token cap cannot be bypassed by races.
  PERFORM pg_advisory_xact_lock(hashtextextended('create_mcp_token:' || target_user_id::TEXT, 0));

  SELECT COUNT(*) INTO active_count
  FROM public.mcp_tokens
  WHERE user_id = target_user_id
    AND revoked_at IS NULL;

  IF active_count >= 20 THEN
    RAISE EXCEPTION 'Maximum of 20 active unrevoked MCP tokens reached';
  END IF;

  raw_token := 'prm_' || encode(gen_random_bytes(24), 'hex');
  v_prefix := left(raw_token, 12);
  v_hash := encode(digest(convert_to(raw_token, 'UTF8'), 'sha256'), 'hex');
  computed_expires_at := CASE
    WHEN p_expires_in_days IS NOT NULL THEN NOW() + make_interval(days => p_expires_in_days)
    ELSE NULL
  END;

  INSERT INTO public.mcp_tokens (
    user_id,
    label,
    token_prefix,
    token_hash,
    scopes,
    default_type,
    timezone,
    expires_at
  )
  VALUES (
    target_user_id,
    clean_label,
    v_prefix,
    v_hash,
    clean_scopes,
    p_default_type,
    clean_timezone,
    computed_expires_at
  )
  RETURNING mcp_tokens.id, mcp_tokens.created_at
    INTO inserted_id, inserted_created_at;

  RETURN QUERY
  SELECT
    inserted_id,
    raw_token,
    v_prefix,
    clean_label,
    clean_scopes,
    computed_expires_at,
    inserted_created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.create_mcp_token(TEXT, TEXT[], INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_mcp_token(TEXT, TEXT[], INTEGER, TEXT, TEXT) TO authenticated;

-- 4. RPC: Revoke an owned MCP token
CREATE OR REPLACE FUNCTION public.revoke_mcp_token(p_token_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  target_user_id UUID := auth.uid();
BEGIN
  IF target_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF p_token_id IS NULL THEN
    RETURN FALSE;
  END IF;

  UPDATE public.mcp_tokens
  SET revoked_at = NOW()
  WHERE id = p_token_id
    AND user_id = target_user_id
    AND revoked_at IS NULL;

  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_mcp_token(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_mcp_token(UUID) TO authenticated;

-- 5. Keep delete_my_account() in sync with MCP tables + all 11 existing tables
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

  DELETE FROM public.mcp_audit_log WHERE user_id = target_user_id;
  DELETE FROM public.mcp_tokens WHERE user_id = target_user_id;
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
