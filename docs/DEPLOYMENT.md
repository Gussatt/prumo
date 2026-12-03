# Prumo — CI/CD & Deployment Guide

This guide covers how **Prumo** (Expo SDK 56 + React Native + Web PWA + Supabase) is tested, built, and deployed across Web (Vercel) and Android (GitHub Actions APK / EAS).

---

## 1. Automated CI/CD Architecture

### A. Web Quality Gate + Vercel Git Auto-Deploy
- **GitHub Actions Workflow:** `.github/workflows/ci.yml` (`CI`)
  - Runs automatically on every `push` to `main`, every `pull_request` targeting `main`, and via manual `workflow_dispatch`.
  - Executes in order on Node `22`:
    1. `npm ci` (with `.npmrc` `legacy-peer-deps=true`)
    2. `npm run lint` (ESLint)
    3. `npm run typecheck` (`tsc --noEmit`)
    4. `npm test` (Vitest unit & stress suites)
    5. `npm run build:web` (`expo export --platform web && node scripts/patch-web-html.mjs`)
    6. Verifies `dist/index.html`, `dist/manifest.json`, `dist/sw.js`, and PWA icons exist and contain the expected PWA head tags.
- **Vercel Deployment:**
  - Linked to `Gussatt/prumo` (`main` → Production, feature branches/PRs → Preview).
  - Protected behind **Vercel Authentication (`ssoProtection: "all"`)** so all preview and production URLs are accessible only to authorized Vercel account members.
  - To strictly block production domain promotion until GitHub Actions passes, go to **Vercel Dashboard → prumo → Settings → Build and Deployment → Deployment Checks** and add the **`Lint, Typecheck, Test & Web Build`** GitHub check.

### B. Android APK Pipeline (Zero External Build Quota Required)
- **GitHub Actions Workflow:** `.github/workflows/android-apk.yml` (`Android APK`)
  - **Triggers:**
    1. **Manual (`Actions → Android APK → Run workflow`):** Pick `release` (default) or `debug` to build an installable `.apk` uploaded to the workflow run's **Artifacts** (retained for 30 days).
    2. **Git Tag (`v*`):** Pushing a version tag creates a **GitHub Release** with auto-generated release notes and attaches the built `prumo-vX.Y.Z-release.apk`:
       ```bash
       git tag v1.0.0
       git push origin v1.0.0
       ```
  - **GitHub Secrets / Variables (Recommended for Cloud Sync in APK):**
    Add these under **GitHub → Settings → Secrets and variables → Actions** so Android APK builds embed your Supabase configuration:
    - `EXPO_PUBLIC_SUPABASE_URL`
    - `EXPO_PUBLIC_SUPABASE_ANON_KEY`
  - **Optional Custom Release Keystore Secrets:**
    Out of the box, the workflow produces an installable APK with zero keystore secrets required. For Play Store or upgrade-compatible custom release signing, add these 4 repository secrets:
    - `ANDROID_KEYSTORE_BASE64` (`base64 -w 0 my-release-key.keystore`)
    - `ANDROID_STORE_PASSWORD`
    - `ANDROID_KEY_ALIAS`
    - `ANDROID_KEY_PASSWORD`

---

## 2. Optional Store Builds via EAS (iOS App Store & Google Play AAB)

If you also want cloud iOS builds (`.ipa` / TestFlight) or Google Play App Bundles (`.aab`) via Expo Application Services (`eas.json` is pre-configured):

```bash
npm install -g eas-cli
eas login
eas init
eas build --platform android --profile preview      # Internal APK
eas build --platform all --profile production       # Store .aab + .ipa
```
