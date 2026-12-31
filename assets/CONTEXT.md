# Visual Assets Context — Prumo

This workspace manages the original visual identity of **Prumo** (Spirit-Level Bubble emblem).

## Asset Set
- **App & Store Icons:** `assets/icon.png`, `assets/splash-icon.png`, `assets/android-icon-foreground.png`, `assets/favicon.png`
- **Web & PWA Icons:** `public/favicon.svg`, `public/icon-192.png`, `public/icon-512.png`, `public/apple-touch-icon.png`
- **In-App Iconography:** Rendered programmatically via `lucide-react-native` and custom geometric `react-native-svg` Prumo Spirit-Level Bubble marks in `src/components/AppIcon.tsx` and `app/(tabs)/_layout.tsx`.

## Design Standards
- **Brand Palette & 10-Palette WCAG AA System:** Mango & Warm Espresso default (`#171412` / `#221C18` dark, `#FFFDF8` / `#F5EFE6` cream light, sunny Mango `#F59E0B` / `#FBBF24` accent), plus 4 additional light/dark themes defined in `src/styles/theme.ts`. All **10 light/dark palettes** are automatically verified for WCAG AA contrast (`>= 4.5:1` text, `>= 3:1` UI) via `src/utils/color.ts` and `src/styles/themeContrast.test.ts`.
- **Quiet-Chrome Icon Discipline:** Keep icons purposeful and calm — avoid decorative icon-in-circle badges, pill spam, or heavy nested borders. Maintain full Light and Dark theme parity.
