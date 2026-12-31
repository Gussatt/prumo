# Visual Assets Context — Prumo

This workspace manages the original visual identity of **Prumo** (Spirit-Level Bubble emblem).

## Asset Set
- **App & Store Icons:** `assets/icon.png`, `assets/splash-icon.png`, `assets/android-icon-foreground.png`, `assets/favicon.png`
- **Web & PWA Icons:** `public/favicon.svg`, `public/icon-192.png`, `public/icon-512.png`, `public/apple-touch-icon.png`
- **In-App Iconography:** Rendered programmatically via custom vivid multi-layer `react-native-svg` marks in `src/components/AppIcon.tsx` (solid circular `↙`/`↗`/`D`/`E`/`C` movement badges with sheen, dotted `:D` predicted daily emblem, `+−×=` Totals, stacked Tags, Ledger, 4-color Filter mosaic, bold Menu), `src/components/ui/VividFeatureIcon.tsx` (tactile color-coded feature squircles for Menu & AI Chat), `TodayCalendarIcon.tsx` (twin-peg tear-off calendar), `HorizonteGridButton.tsx` (3×3 jewel mosaic), and `TagTrapezoid.tsx` (pointed price-tag chevron).

## Design Standards
- **Brand Palette & 10-Palette WCAG AA System:** Mango & Warm Espresso default (`#171412` / `#221C18` dark, `#FFFDF8` / `#F5EFE6` cream light, sunny Mango `#F59E0B` / `#FBBF24` accent), plus 4 additional light/dark themes defined in `src/styles/theme.ts`. All **10 light/dark palettes** and all `VIVID_FEATURE_PALETTE` squircles are automatically verified for WCAG AA contrast (`>= 4.5:1` text/glyphs, `>= 3:1` UI) via `src/utils/color.ts`, `src/styles/themeContrast.test.ts`, and `src/components/vividIcons.test.ts`.
- **Vivid Yet Calm Icon Discipline:** Keep iconography expressive, tactile, and instantly scannable (filled/duotone silhouettes instead of monotonous grey outlines) while keeping headers, cards, and borders calm with full Light and Dark theme parity.
