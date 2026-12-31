# Security, Cloud Sync & Store Privacy Compliance

## 1. Security Architecture Implemented

- **Encrypted Native Session Storage (`src/lib/supabase.ts`):**
  - Uses `expo-secure-store` (iOS Keychain / Android Keystore with `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`) instead of plaintext `AsyncStorage` for Supabase auth tokens.
  - Automatically chunks session payloads > 1800 bytes across encrypted keys so large JWTs never fall back to unencrypted storage.
- **PKCE Auth Flow & Brute-Force Protection (`src/context/AuthContext.tsx`, `src/utils/authValidation.ts`):**
  - Uses OAuth 2.0 PKCE (`flowType: 'pkce'`).
  - Enforces strong passwords (minimum 8 chars, uppercase, lowercase, digit) and strict email validation.
  - Returns generic login errors to prevent account enumeration and applies client-side exponential backoff (`AuthRateLimiter`: 15s → 30s → 60s → 300s after 5 failed attempts).
- **Strict PostgreSQL Row-Level Security (`supabase/migrations/0001`–`0007`):**
  - `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` across all **12 cloud tables**:
    - Core sync (`0001`–`0005`): `transactions`, `credit_cards`, `budget_categories`, `tags`, `tag_keywords`, `daily_status`, `user_config`
    - Telegram bot (`0006`): `telegram_links`, `telegram_pairing_codes`, `telegram_imports`
    - Remote MCP (`0007`): `mcp_tokens`, `mcp_audit_log`
  - Every policy enforces `auth.uid() = user_id` for `authenticated` users only. Zero `service_role` keys in client bundles; only `EXPO_PUBLIC_SUPABASE_ANON_KEY` is exposed (`.env` is gitignored).
- **MCP Scoped Token Security (`0007_mcp_tokens.sql`, `supabase/functions/prumo-mcp/`):**
  - Generates `prm_` + 48 hex chars via `create_mcp_token()`, displays it **once**, and persists only `token_prefix` + SHA-256 `token_hash` (constant-time verification).
  - Enforces `transactions:read` / `transactions:write` scopes, max 20 active tokens, optional 1–365 day expiry, atomic `processing` idempotency, and audit logging.
- **AI Secret Redaction & Web CSP (`src/services/aiProvider.ts`, `supabase/functions/prumo-ai-chat/`, `vercel.json`):**
  - `redactAiSecret()` and `redactSecrets()` strip Bearer tokens, API keys (`AIza...`, `sk-...`), JWTs, and query-string keys from error text and logs.
  - API keys are passed via headers (`x-goog-api-key`, `x-api-key`, `Authorization: Bearer`), never in URL query strings.
  - `vercel.json` enforces strict CSP headers with `connect-src` scoped strictly to `'self'`, Supabase (`https://*.supabase.co`, `wss://*.supabase.co`), and Direct BYOK AI hosts (`generativelanguage.googleapis.com`, `api.openai.com`, `api.anthropic.com`).
- **Privacy / Discreet Mode (`src/context/PrivacyContext.tsx`):**
  - Masks monetary amounts across visible UI and screen-reader `accessibilityLabel`s (see `.todo.md` §2 for the tracked `SixMonthComparisonChart` / `TagSparkline` `aria-label` fix).
- **Multi-User Device Isolation (`src/services/sync.ts`):**
  - Switching accounts on the same device wipes the previous user's local SQLite tables before syncing the new account.
- **Self-Service Account & Cloud Data Deletion:**
  - `public.delete_my_account()` (`SECURITY DEFINER`, `SET search_path = public, auth`, `GRANT EXECUTE TO authenticated`) deletes all rows owned by `auth.uid()` across all **12 `public` tables** plus `auth.users` atomically, wired to **Menu → Delete account & cloud data**.

---

## 2. Supabase Cloud Setup

1. Create a project at [supabase.com](https://supabase.com) *(Prumo's current project ref is `uwzcfqrmpaxjfaugjxgw`, `us-west-2`)*.
2. Apply migrations in order (`supabase/migrations/0001` through `0007`, noting `0006_telegram_bot.sql` must precede `0007_mcp_tokens.sql`).
3. In **Authentication → Providers**, enable **Email** (and optionally **Apple** / **Google**). Note: Apple Sign-In is required on iOS whenever Google Sign-In is offered.
4. Add redirect URLs in **Authentication → URL Configuration**:
   - `prumo://auth/login` and `prumo://auth/callback` (native deep links)
   - `https://prumo-three-ashy.vercel.app/**` (production Web PWA) and `https://*-gussatts-projects.vercel.app/**` (previews)
5. Copy `.env.example` to `.env` and set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` (also configure in Vercel and GitHub Actions secrets).

---

## 3. App Store App Privacy & Google Play Data Safety Declarations

When cloud sync is enabled, declare:

| Data Type | Collected? | Linked to User? | Used for Tracking? | Purpose |
|---|---|---|---|---|
| **Email Address** | Yes (only if user creates an account) | Yes | No | App Functionality (authentication & account recovery) |
| **User ID** | Yes (internal Supabase UUID) | Yes | No | App Functionality (multi-device cloud sync) |
| **Financial Info (User-entered transactions & budgets)** | Yes (only if user signs in for cloud sync) | Yes | No | App Functionality (backup & cross-device sync) |
| **Analytics / Advertising / Location / Contacts** | **No** | No | No | Not collected |

### Additional Store Requirements
- **Data encrypted in transit?** Yes (HTTPS / TLS 1.3 to Supabase and optional AI providers).
- **Data encrypted at rest?** Yes (Supabase Postgres AES-256 + iOS Keychain / Android Keystore for tokens).
- **Can users request account & data deletion in-app?** Yes (**Menu → Delete account & cloud data**).
- **Privacy Policy URL:** State clearly that **Prumo** works 100% locally by default without an account, stores email/financial data only when opting into Cloud Sync, never sells or tracks user data, and supports full JSON/CSV export and permanent in-app account deletion.
