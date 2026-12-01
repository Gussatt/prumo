-- supabase/migrations/0001_initial_cloud_schema.sql
-- Sheeting Cloud Schema for Supabase (PostgreSQL)
-- Includes multi-device sync columns (user_id, updated_at, deleted_at),
-- strict Row-Level Security (RLS) policies, indexes, updated_at triggers,
-- and an authenticated self-service account deletion RPC.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Helper trigger function to maintain a monotonic server-side synced_at watermark
-- (separate from client logical updated_at used for LWW conflict resolution)
-- so late-arriving offline edits/deletes are never missed by other devices' pull cursors.
CREATE OR REPLACE FUNCTION public.set_synced_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.synced_at = NOW();
  RETURN NEW;
END;
$$;

-- 1. Transactions
CREATE TABLE IF NOT EXISTS public.transactions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  type TEXT NOT NULL CHECK (type IN ('income', 'expense', 'daily', 'savings', 'credit')),
  date TIMESTAMPTZ NOT NULL,
  description TEXT DEFAULT '',
  tag_id UUID,
  is_recurring BOOLEAN NOT NULL DEFAULT FALSE,
  recurring_frequency TEXT CHECK (recurring_frequency IS NULL OR recurring_frequency IN ('daily', 'weekly', 'monthly', 'yearly')),
  recurring_indefinite BOOLEAN NOT NULL DEFAULT TRUE,
  recurring_count INTEGER CHECK (recurring_count IS NULL OR recurring_count >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_transactions_user_synced ON public.transactions(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_transactions_user_date ON public.transactions(user_id, date) WHERE deleted_at IS NULL;

-- 2. Budget Categories
CREATE TABLE IF NOT EXISTS public.budget_categories (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  monthly_amount NUMERIC(12, 2) NOT NULL CHECK (monthly_amount >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_budget_categories_user_synced ON public.budget_categories(user_id, synced_at);

-- 3. Tags
CREATE TABLE IF NOT EXISTS public.tags (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT,
  calc_saldos BOOLEAN NOT NULL DEFAULT TRUE,
  calc_performance BOOLEAN NOT NULL DEFAULT TRUE,
  calc_economizado BOOLEAN NOT NULL DEFAULT TRUE,
  calc_custo_vida BOOLEAN NOT NULL DEFAULT TRUE,
  calc_diario_medio BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_tags_user_synced ON public.tags(user_id, synced_at);

-- 4. Tag Keywords
CREATE TABLE IF NOT EXISTS public.tag_keywords (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tag_id UUID NOT NULL REFERENCES public.tags(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_tag_keywords_user_synced ON public.tag_keywords(user_id, synced_at);
CREATE INDEX IF NOT EXISTS idx_tag_keywords_tag_id ON public.tag_keywords(tag_id);

-- 5. Daily Status (Check-ins)
CREATE TABLE IF NOT EXISTS public.daily_status (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  is_checked BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, date)
);

CREATE INDEX IF NOT EXISTS idx_daily_status_user_synced ON public.daily_status(user_id, synced_at);

-- 6. User Config (key-value preferences synced per user)
CREATE TABLE IF NOT EXISTS public.user_config (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deleted_at TIMESTAMPTZ,
  PRIMARY KEY (user_id, key)
);

CREATE INDEX IF NOT EXISTS idx_user_config_user_synced ON public.user_config(user_id, synced_at);

-- Attach synced_at triggers
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['transactions', 'budget_categories', 'tags', 'tag_keywords', 'daily_status', 'user_config']
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_%s_synced_at ON public.%I', tbl, tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_%s_synced_at BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.set_synced_at()',
      tbl, tbl
    );
  END LOOP;
END;
$$;

-- Enable strict Row-Level Security (RLS) on every table
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.budget_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tag_keywords ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_config ENABLE ROW LEVEL SECURITY;

-- Enforce RLS even for table owners in production best practice
ALTER TABLE public.transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE public.budget_categories FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tags FORCE ROW LEVEL SECURITY;
ALTER TABLE public.tag_keywords FORCE ROW LEVEL SECURITY;
ALTER TABLE public.daily_status FORCE ROW LEVEL SECURITY;
ALTER TABLE public.user_config FORCE ROW LEVEL SECURITY;

-- Per-table CRUD policies strictly scoped to auth.uid() = user_id
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['transactions', 'budget_categories', 'tags', 'tag_keywords', 'daily_status', 'user_config']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s_select_own" ON public.%I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS "%s_insert_own" ON public.%I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS "%s_update_own" ON public.%I', tbl, tbl);
    EXECUTE format('DROP POLICY IF EXISTS "%s_delete_own" ON public.%I', tbl, tbl);

    EXECUTE format(
      'CREATE POLICY "%s_select_own" ON public.%I FOR SELECT TO authenticated USING (auth.uid() = user_id)',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY "%s_insert_own" ON public.%I FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id)',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY "%s_update_own" ON public.%I FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)',
      tbl, tbl
    );
    EXECUTE format(
      'CREATE POLICY "%s_delete_own" ON public.%I FOR DELETE TO authenticated USING (auth.uid() = user_id)',
      tbl, tbl
    );
  END LOOP;
END;
$$;

-- App Store & Google Play Compliance:
-- Self-service authenticated account + cloud data deletion RPC.
-- Deletes all user-owned rows and removes the auth.users record atomically.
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
  DELETE FROM public.budget_categories WHERE user_id = target_user_id;
  DELETE FROM public.tags WHERE user_id = target_user_id;
  DELETE FROM public.daily_status WHERE user_id = target_user_id;
  DELETE FROM public.user_config WHERE user_id = target_user_id;
  DELETE FROM auth.users WHERE id = target_user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.delete_my_account() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;
