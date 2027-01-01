# Pluggy Passport Setup (Personal Owner Only)

This integration connects **Pluggy Passport** (`https://passport.pluggy.ai`, formerly Meu Pluggy) to Prumo for read-only personal Open Finance imports. It is locked to the owner account (`gustavoasaturnino@gmail.com`) in both the app UI and the `prumo-pluggy-passport` Supabase Edge Function.

Other signed-in or logged-out users do not see the menu entry and receive `403 Forbidden` if they call the Edge Function directly.

## 1. Create your API credentials in Pluggy Passport

1. Sign in at `https://passport.pluggy.ai`.
2. Verify your CPF by connecting at least one personal bank account under your name.
3. Open **Acesso via API** and create a personal API access selecting the bank connections you want to share (up to 5 connections).
4. Copy:
   - `Client ID`
   - `Client Secret` (shown once when created)
   - Each connection's `itemId` (UUID) from **Conexões na API**

## 2. Save credentials as Supabase secrets

Never commit Pluggy credentials or add them to `EXPO_PUBLIC_*` client variables. Store them only as Supabase Edge Function secrets:

```bash
npx supabase secrets set \
  PLUGGY_CLIENT_ID="<your-client-id>" \
  PLUGGY_CLIENT_SECRET="<your-client-secret>" \
  PLUGGY_OWNER_EMAILS="gustavoasaturnino@gmail.com" \
  PLUGGY_ITEM_IDS="<item-id-1>,<item-id-2>" \
  --project-ref uwzcfqrmpaxjfaugjxgw
```

`PLUGGY_ITEM_IDS` is optional: you can also paste up to 5 `itemId` UUIDs inside `/pluggy` (stored locally in SQLite config `pluggy_passport_items_v1`).

## 3. Deploy the Edge Function

```bash
npx supabase functions deploy prumo-pluggy-passport \
  --project-ref uwzcfqrmpaxjfaugjxgw \
  --no-verify-jwt
```

`supabase/config.toml` already sets `verify_jwt = false` so asymmetric ES256 Supabase Auth JWTs reach the function's internal `supabase.auth.getUser(token)` and owner allowlist checks.

## 4. API behavior notes (2027)

- Authenticates via `POST https://api.pluggy.ai/auth` and caches `apiKey` in memory for 100 minutes (refreshing once on upstream `401`).
- Reads `GET /items/{id}` and `GET /accounts?itemId=...`. Does not call `PATCH /items/{id}` (Passport proxy items auto-refresh every 24h).
- Reads transactions exclusively from cursor-paginated `GET /v2/transactions` (never deprecated `GET /transactions`).
- Deduplicates using `pluggy:${providerId}` (fallback `pluggy:${id}`) stored in Prumo's `imported_statement_refs`, so re-importing or reconnecting a bank avoids duplicate transactions.
