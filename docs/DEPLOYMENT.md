# Sheeting — Deployment & App Store Readiness Guide

This guide covers what is already configured, what is still required before public store submission, and the recommended deployment path for **Sheeting** (Expo SDK 56 + React Native + `expo-sqlite`).

## 1. Recommended Deployment Strategy: EAS Build + EAS Submit

Because Sheeting uses native modules (`expo-sqlite`, `react-native-svg`, `expo-crypto`, `AsyncStorage`), **Expo Application Services (EAS)** is the cleanest and most reliable path to ship to both stores without maintaining local Xcode/Android Studio toolchains:

1. **Install EAS CLI & log in:**
   ```bash
   npm install -g eas-cli
   eas login
   eas init
   ```
   `eas init` will automatically add your `extra.eas.projectId` to `app.json`.

2. **Internal Testing (Preview builds):**
   - **Android APK (direct install):**
     ```bash
     eas build --platform android --profile preview
     ```
   - **iOS TestFlight / Ad-hoc:**
     ```bash
     eas build --platform ios --profile preview
     ```

3. **Production Store Builds:**
   ```bash
   eas build --platform all --profile production
   ```
   - Produces a signed `.aab` (Android App Bundle) for Google Play and `.ipa` for Apple App Store.
   - `eas.json` is pre-configured with `"autoIncrement": true` for build numbers.

4. **Automated Store Submission:**
   ```bash
   eas submit --platform android --profile production
   eas submit --platform ios --profile production
   ```

5. **Over-the-Air JS Updates (Optional, post-launch):**
   Install `expo-updates` and run `eas update --branch production` to ship JS/UI bugfixes instantly without waiting for store review.

---

## 2. Store Accounts & Prerequisites

| Store | Account Needed | Cost | Notes |
|-------|---------------|------|-------|
| **Google Play Store** | Google Play Console Developer Account | \$25 one-time | New personal accounts require **12 testers opted-in for 14 continuous days** in Closed Testing before Production access is unlocked. |
| **Apple App Store** | Apple Developer Program | \$99 / year | Requires App Store Connect app record matching `ios.bundleIdentifier` (`com.gussatt.sheeting`). |

---

## 3. Pre-Submission Checklist (What's Still Needed Before Clicking Submit)

### App Store & Play Store Compliance
- [ ] **Privacy Policy URL (Required by both stores):** Even though Sheeting is 100% local-first and collects zero data, both Apple and Google require a public HTTPS Privacy Policy URL (can be hosted free on GitHub Pages in this repo).
- [ ] **Store Listing Assets:**
  - App icon: 1024×1024 PNG without transparency (iOS) and 512×512 PNG (Google Play). Verify `assets/icon.png` is 1024×1024 opaque before submission.
  - Feature graphic (Google Play): 1024×500 PNG.
  - Screenshots: iPhone 6.9" / 6.7" & iPad (if `supportsTablet: true`), plus Android phone screenshots.
- [ ] **Data Safety / App Privacy Declarations:** Declare **"No data collected"** on both Google Play Data Safety and Apple App Privacy Nutrition Labels.
- [ ] **EAS Project Link:** Run `eas init` once to bind `extra.eas.projectId` in `app.json` and confirm your final `bundleIdentifier` / `android.package`.

### Recommended Post-MVP Polish Before v1.0 Public Launch
- [ ] **JSON Backup Restore (Import):** JSON export is implemented; adding a file-picker import (`expo-document-picker` + `expo-file-system`) lets users migrate devices seamlessly.
- [ ] **Haptic Feedback:** Add `expo-haptics` on FAB press, check-in toggle, and delete confirmation for native tactile polish.
- [ ] **Biometric App Lock (Optional):** `expo-local-authentication` (FaceID / TouchID / Fingerprint) is a high-value trust feature for personal finance apps.
- [ ] **Crash Reporting:** Add Sentry (`@sentry/react-native`) or similar opt-in crash telemetry for production builds (without sending financial transaction payloads).
- [ ] **Physical Device QA:** Run a `preview` build on at least one iOS device and one Android device to verify keyboard behavior, safe areas, dark/light contrast, and SQLite persistence across app restarts.
