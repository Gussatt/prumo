# Security, Cloud Sync & Store Privacy Compliance

## 1. Security Architecture Implemented

- **Encrypted Native Session Storage (`src/lib/supabase.ts`):**
  - Uses `expo-secure-store` (iOS Keychain / Android Keystore with `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`) instead of plaintext `AsyncStorage` for Supabase auth tokens.
  - Automatically chunks session payloads > 1800 bytes across encrypted keys so large JWTs never fall back to unencrypted storage.
- **PKCE Auth Flow & Brute-Force Protection (`src/context/AuthContext.tsx`, `src/utils/authValidation.ts`):**
  - Uses OAuth 2.0 PKCE (`flowType: 'pkce'`).
  - Enforces strong passwords (minimum 8 chars, uppercase, lowercase, digit) and strict email validation.
  - Returns generic login errors to prevent account enumeration.
  - Applies client-side exponential backoff lockout (`AuthRateLimiter`: 15s → 30s → 60s → 300s after 5 failed attempts) on top of Supabase's server-side rate limits.
- **Strict PostgreSQL Row-Level Security (`supabase/migrations/0001_initial_cloud_schema.sql`):**
  - `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` on all 6 synced tables (`transactions`, `budget_categories`, `tags`, `tag_keywords`, `daily_status`, `user_config`).
  - Every `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policy enforces `auth.uid() = user_id` for `authenticated` users only.
  - Zero `service_role` keys in the client bundle; only `EXPO_PUBLIC_SUPABASE_ANON_KEY` is exposed (`.env` is gitignored).
- **Multi-User Device Isolation (`src/services/sync.ts`):**
  - Switching accounts on the same device automatically wipes the previous user's local SQLite tables before syncing the new account.
- **Self-Service Account & Cloud Data Deletion:**
  - `public.delete_my_account()` (`SECURITY DEFINER`, `SET search_path = public, auth`, `GRANT EXECUTE TO authenticated`) deletes all rows owned by `auth.uid()` plus the `auth.users` row atomically, wired directly to **Menu → Delete account & cloud data**.

---

## 2. Supabase Cloud Setup (5 Minutes)

1. Create a free project at [supabase.com](https://supabase.com).
2. Run [supabase/migrations/0001_initial_cloud_schema.sql](../supabase/migrations/0001_initial_cloud_schema.sql) in the Supabase SQL Editor.
3. In **Authentication → Providers**, enable:
   - **Email** (with email confirmation enabled)
   - **Apple** *(required by Apple App Store whenever Google Sign-In is offered on iOS)*
   - **Google**
4. Add redirect URLs in **Authentication → URL Configuration**:
   - `sheeting://auth/callback` (mobile deep link)
   - `https://your-web-domain.com` (Cloudflare Pages / Vercel / EAS Hosting URL)
5. Copy `.env.example` to `.env` and set `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` (also configure them as EAS Secrets via `eas env:create` for cloud builds).

---

## 3. App Store App Privacy & Google Play Data Safety Declarations

When cloud sync is enabled, update both store declarations as follows:

| Data Type | Collected? | Linked to User? | Used for Tracking? | Purpose |
|---|---|---|---|---|
| **Email Address** | Yes (only if user creates an account) | Yes | No | App Functionality (authentication & account recovery) |
| **User ID** | Yes (internal Supabase UUID) | Yes | No | App Functionality (multi-device cloud sync) |
| **Financial Info (User-entered transactions & budgets)** | Yes (only if user signs in for cloud sync) | Yes | No | App Functionality (backup & cross-device sync) |
| **Analytics / Advertising / Location / Contacts** | **No** | No | No | Not collected |

### Additional Store Requirements (Both Satisfied)
- **Data encrypted in transit?** Yes (HTTPS / TLS 1.3 to Supabase).
- **Data encrypted at rest?** Yes (Supabase Postgres AES-256 + iOS Keychain / Android Keystore for tokens).
- **Can users request account & data deletion in-app?** Yes (**Menu → Delete account & cloud data**).
- **Privacy Policy URL:** Host a static page at `https://your-web-domain.com/privacy` stating:
  - Sheeting works 100% locally by default without an account.
  - When you opt in to Cloud Sync, we store your email address and the financial entries you create solely to sync your data across your devices.
  - We never sell, share, or use your data for advertising or tracking.
  - You can export your data (JSON/CSV) or permanently delete your account and all cloud data at any time in **Menu → Delete account & cloud data**.
