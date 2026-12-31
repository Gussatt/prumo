# Prumo Telegram + Vision AI Setup Guide

Log your daily purchases automatically by sending **screenshots** (Pix proofs, Nubank/Inter/Itaú card notifications, iFood/Uber receipts, NFC-e photos) or **quick text messages** (`café 18,50`, `tenis 300 3x cartao`) to your personal Telegram bot.

## Architecture

1. **Telegram Bot** receives your screenshot or message and POSTs the update to your **Supabase Edge Function** (`supabase/functions/telegram-webhook/index.ts`), authenticated with `X-Telegram-Bot-Api-Secret-Token`.
2. **Vision AI** (`gemini-3.5-flash-lite` by default via `GEMINI_API_KEY`, or `OpenAI gpt-4o-mini` via `OPENAI_API_KEY`) extracts structured purchases (`amount`, `description`, `date`, `type`, `suggestedTagName`, `suggestedCardName`, `installments`).
3. **Auto-Tag & Credit Card Matching** matches your existing Prumo `tags`, `tag_keywords`, and `credit_cards` from Supabase Postgres.
4. **Instant Save + 1-Tap Undo** inserts rows into `public.transactions` (expanding `Nx` installments automatically) and replies in Telegram with inline buttons (`💳 Cartão`, `🧾 Saída`, `☕ Diário`, `🗑️ Desfazer`).
5. **Automatic Sync** pulls the new transactions into Prumo (Web & Android) on the next cloud sync — and shows full import history under **Menu → Bot do Telegram (IA)**.

---

## 4-Step Deployment

### Step 1: Create your Telegram bot
1. Open [@BotFather](https://t.me/BotFather) in Telegram and run `/newbot`.
2. Copy the generated `TELEGRAM_BOT_TOKEN`.

### Step 2: Apply the Supabase SQL migration
Run [`supabase/migrations/0006_telegram_bot.sql`](../supabase/migrations/0006_telegram_bot.sql) in the **Supabase SQL Editor** (or via `npx supabase db push`).

This creates:
- `public.telegram_links` (strict RLS, 1:1 chat ↔ Prumo user)
- `public.telegram_pairing_codes` (8-char single-use 10-minute pairing codes)
- `public.telegram_imports` (idempotency & audit history)
- `public.create_telegram_pairing_code()` RPC

### Step 3: Set Edge Function secrets & deploy
Generate a random webhook secret (e.g. `openssl rand -hex 24`) and set secrets on your Supabase project (`YOUR_PROJECT_ID`):

```powershell
npx supabase secrets set `
  TELEGRAM_BOT_TOKEN="<your-botfather-token>" `
  TELEGRAM_WEBHOOK_SECRET="<your-random-secret>" `
  GEMINI_API_KEY="<your-gemini-api-key>"

# Or use OpenAI instead of Gemini:
# npx supabase secrets set AI_PROVIDER="openai" OPENAI_API_KEY="sk-..."

npx supabase functions deploy telegram-webhook --no-verify-jwt
```

> **Note:** `--no-verify-jwt` is required because Telegram's servers cannot send Supabase user JWTs; requests are authenticated via `X-Telegram-Bot-Api-Secret-Token` instead.

### Step 4: Register the Telegram webhook
```powershell
$env:TELEGRAM_BOT_TOKEN="<your-botfather-token>"
$env:TELEGRAM_WEBHOOK_SECRET="<your-random-secret>"
$env:SUPABASE_PROJECT_REF="YOUR_PROJECT_ID"
node scripts/setup-telegram-bot.mjs
```

Optional: set `EXPO_PUBLIC_TELEGRAM_BOT_USERNAME=<your_bot_username>` in `.env` and Vercel environment variables so the in-app **Open Telegram** deep-link button opens your bot directly with `/start <CODE>`.

---

## Daily Usage

1. Open **Prumo → Menu → Bot do Telegram (IA)** (or press `⌘K` → `Telegram`).
2. Tap **Gerar código de conexão** and send `/start <CODE>` to your bot.
3. Send any purchase screenshot (optionally with a caption like `"cartão"` or `"3x"`), or send quick text:
   - `café 18,50`
   - `uber 32,90 cartão`
   - `tênis 300 3x cartão`
   - `aluguel 1800 saída`
   - `freela 900 entrada`
4. Tap any inline button in Telegram to switch the entry type or **🗑️ Desfazer** (soft-delete) in 1 tap.
