# Prumo — CI/CD, Auth & Deployment Guide

This guide covers how **Prumo** (Expo SDK 56 + React Native 0.85 + Web PWA + Supabase) is tested, signed, and deployed across Web (Vercel), Supabase Auth, and Android (GitHub Actions APK / EAS).

---

## 1. Automated CI/CD Architecture

### A. Web Quality Gate + Private Vercel Deployment
- **GitHub Actions Workflow:** `.github/workflows/ci.yml` (`CI` → job **`Lint, Typecheck, Test & Web Build`**)
  - Runs automatically on every `push` to `main`, every `pull_request` targeting `main`, and via manual `workflow_dispatch`.
  - Executes in order on Node `22`:
    1. `npm ci` (with `.npmrc` `legacy-peer-deps=true`)
    2. `npm run lint` (`eslint . --max-warnings 0`)
    3. `npm run typecheck` (`tsc --noEmit`)
    4. `npm test` (Vitest unit & stress suites)
    5. `npm run build:web` (`expo export --platform web && node scripts/patch-web-html.mjs`)
    6. `node scripts/verify-web-build.mjs` (verifies `dist/index.html`, `dist/manifest.json`, `dist/sw.js`, PWA icons, and head tags)
- **Vercel Deployment & Access Control:**
  - Linked to `Gussatt/prumo` (`main` → Production `https://prumo-three-ashy.vercel.app`, feature branches/PRs → Preview).
  - **Intentionally Private (`ssoProtection: "all"`):** Vercel Deployment Protection is intentionally kept at `ssoProtection: "all"` across **both Production and Preview** deployments so the app remains strictly private behind Vercel Authentication for authorized account members.
  - **Blocking Quality Check:** Production domain promotion is gated on the **`Lint, Typecheck, Test & Web Build`** GitHub Actions check (**Vercel Dashboard → prumo → Settings → Deployment Protection / Checks**), plus `EXPO_PUBLIC_SUPABASE_URL` and `EXPO_PUBLIC_SUPABASE_ANON_KEY` configured across Production and Preview environments.
  - **CSP Allowlist (`vercel.json`):** `Content-Security-Policy` `connect-src` allows `'self'`, Supabase (`https://*.supabase.co`, `wss://*.supabase.co`), and Direct BYOK AI provider APIs (`https://generativelanguage.googleapis.com`, `https://api.openai.com`, `https://api.anthropic.com`).

### B. Android APK Pipeline & Custom Release Signing (`.github/workflows/android-apk.yml`)
- **Toolchain:** Node `22`, **Java 21 (Eclipse Temurin)**, Expo Prebuild (`npx expo prebuild --platform android --clean --no-install`), and **Gradle 9.3.1** (cached via `gradle/actions/setup-gradle@v4`).
- **Triggers:**
  1. **Manual (`Actions → Android APK → Run workflow`):** Choose `release` (default) or `debug` to assemble an installable `.apk` uploaded to workflow **Artifacts** (30-day retention).
  2. **Git Tag (`v*`):** Pushing an annotated version tag runs the release build, verifies the APK signature, and publishes a **GitHub Release** with `prumo-vX.Y.Z-release.apk` attached:
     ```bash
     git tag -a v1.0.0 -m "Prumo v1.0.0"
     git push origin v1.0.0
     ```
- **Production Release Keystore & GitHub Actions Secrets:**
  - All 6 repository secrets are configured in **GitHub → `Gussatt/prumo` → Settings → Secrets and variables → Actions**:
    - `EXPO_PUBLIC_SUPABASE_URL` & `EXPO_PUBLIC_SUPABASE_ANON_KEY` (embedded at bundle build time for cloud sync & auth)
    - `ANDROID_KEYSTORE_BASE64` (single-line Base64 of `prumo-release.keystore`)
    - `ANDROID_STORE_PASSWORD`
    - `ANDROID_KEY_ALIAS` (`prumo-release`)
    - `ANDROID_KEY_PASSWORD`
  - **Local Off-Repo Backup Vault (`~/.gemini/prumo-release-credentials/`):**
    - The production RSA-2048 keystore (`prumo-release.keystore`), `keystore-metadata.json`, and `README.txt` live **outside Git** at `~/.gemini/prumo-release-credentials/` (`C:\Users\Gus\.gemini\prumo-release-credentials\`).
    - Public certificate SHA-256 fingerprint: `09:F7:AB:E7:0B:F5:4E:2A:DF:F8:D7:6E:64:E6:75:B2:66:F1:53:E2:D9:C4:0D:D6:7F:78:AF:CA:E6:30:2D:89` (`CN=Prumo, OU=Mobile, O=Gussatt, L=Sao Paulo, ST=SP, C=BR`).
    - Keep an encrypted offline backup of `~/.gemini/prumo-release-credentials/` — Android requires identical signing certificates for seamless in-place APK upgrades and future Play Store updates.
    - `.gitignore` explicitly blocks `*.keystore`, `*.jks`, and `.secrets/` from ever being committed.
- **Scoped Signing & `apksigner` Cryptographic Verification:**
  - `Configure optional release keystore signing` injects `signingConfigs.releaseUpload` strictly into the `release { ... }` buildType (leaving `debug` builds signed with `signingConfigs.debug`) and fails fast if Gradle's generated `build.gradle` structure ever changes.
  - `Verify APK cryptographic signature` locates Android SDK `apksigner` (`$ANDROID_HOME/build-tools`), runs `apksigner verify --verbose --print-certs` on the versioned APK artifact, and fails the build if a `release` APK with `ANDROID_KEYSTORE_BASE64` configured is still signed by `CN=Android Debug`.

---

## 2. Supabase Auth, Password Recovery & Deep-Link Redirects

Prumo supports email/password sign-up, confirmation, and end-to-end **Forgot Password (`PASSWORD_RECOVERY`)** across both Web PWA and native Android/iOS (`scheme: "prumo"` in `app.json`):

- **Supabase Auth URL Configuration (`Authentication → URL Configuration`):**
  - **Site URL:** `https://prumo-three-ashy.vercel.app`
  - **Allowlisted Redirect URLs:**
    - `https://prumo-three-ashy.vercel.app/**` (Production Web PWA)
    - `https://*-gussatts-projects.vercel.app/**` (Preview Web deployments)
    - `prumo://auth/login` (Native email-confirmation & implicit/recovery deep links)
    - `prumo://auth/callback` (Native PKCE `?code=...` & recovery callback route handled by `app/auth/callback.tsx`)
- **Password Recovery Flow (`PASSWORD_RECOVERY`):**
  - Requesting a password reset sends a Supabase recovery link targeting the platform-appropriate redirect URL (`window.location.origin` on Web or `prumo://auth/callback` / `prumo://auth/login` on Native).
  - On Web and Native (`Linking.getInitialURL()` + `Linking.addEventListener('url', ...)`), `AuthContext` exchanges implicit `#access_token` / `#refresh_token` or PKCE `?code=` parameters, detects `PASSWORD_RECOVERY` (`type=recovery`), and opens `<ResetPasswordModal />` so the user can set and confirm a strong new password via `supabase.auth.updateUser({ password })`.

---

## 3. Supabase Migrations & Edge Functions

Project ref: `uwzcfqrmpaxjfaugjxgw` (`us-west-2`, Postgres 17). Apply migrations in order (`0001`–`0007`, with `0006_telegram_bot.sql` before `0007_mcp_tokens.sql`):

```bash
# Edge Functions (use --use-api to bundle server-side without Docker)
npx supabase functions deploy prumo-mcp --no-verify-jwt --use-api --remote=uwzcfqrmpaxjfaugjxgw --yes
npx supabase functions deploy prumo-ai-chat --no-verify-jwt --use-api --remote=uwzcfqrmpaxjfaugjxgw --yes
npx supabase functions deploy prumo-receipt-vision --no-verify-jwt --use-api --remote=uwzcfqrmpaxjfaugjxgw --yes
# Optional Telegram Vision AI webhook (requires TELEGRAM_BOT_TOKEN & TELEGRAM_WEBHOOK_SECRET):
npx supabase functions deploy telegram-webhook --no-verify-jwt --use-api --remote=uwzcfqrmpaxjfaugjxgw --yes
```

- **`prumo-mcp`** (`verify_jwt: false`): Streamable HTTP MCP server authenticating with scoped SHA-256-hashed `prm_...` tokens — see [docs/mcp-setup.md](./mcp-setup.md).
- **`prumo-ai-chat`** (`verify_jwt: false`): Cloud Synced AI proxy using `GEMINI_API_KEY` (default model `gemini-3.5-flash-lite`; also supports `OPENAI_API_KEY` / `ANTHROPIC_API_KEY`). Uses `--no-verify-jwt` so the gateway does not reject asymmetric ES256 user JWTs before `supabase.auth.getUser(accessToken)` verifies them inside the function.
- **`prumo-receipt-vision`** (`verify_jwt: false`): Authenticated Vision AI receipt image extractor using `GEMINI_API_KEY` or `OPENAI_API_KEY`. Verifies ES256 user JWTs inside the function via `supabase.auth.getUser(accessToken)`.
- **`telegram-webhook`** (`verify_jwt: false`): Authenticated via `X-Telegram-Bot-Api-Secret-Token` — see [docs/telegram-ai-setup.md](./telegram-ai-setup.md).

---

## 4. Optional Store Builds via EAS (iOS App Store & Google Play AAB)

If you also want cloud iOS builds (`.ipa` / TestFlight) or Google Play App Bundles (`.aab`) via Expo Application Services (`eas.json` is pre-configured):

```bash
npm install -g eas-cli
eas login
eas init
eas build --platform android --profile preview      # Internal APK
eas build --platform all --profile production       # Store .aab + .ipa
```
