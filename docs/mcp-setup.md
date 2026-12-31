# Prumo MCP Server Setup Guide

Connect AI assistants (Claude Desktop, Cursor, Antigravity, Codex) to **Prumo** via the Model Context Protocol (MCP) to query tags, credit cards, and transactions, or log single, recurring, installment, split, quick-text, receipt, batch, and CSV/OFX bank statement entries.

---

## Transport Modes

| Mode | Entrypoint | Auth | Best For |
|---|---|---|---|
| **Local-first stdio** | `node scripts/prumo-mcp-stdio.mjs --backup <file.json>` | Local filesystem | Offline / zero-cloud workflows operating directly on a Prumo JSON backup |
| **Remote Streamable HTTP** | `https://<PROJECT_REF>.supabase.co/functions/v1/prumo-mcp` | `Authorization: Bearer prm_...` | Cloud-synced Web & Android accounts over MCP `2025-03-26` JSON-RPC 2.0 |
| **Remote HTTP stdio bridge** | `node scripts/prumo-mcp-stdio.mjs --url <EDGE_URL> --token <prm_...>` | `prm_...` Bearer token | Clients that only support local `stdio` commands against your cloud Edge Function |

**Requirement:** Node.js `22`+ is required to run `scripts/prumo-mcp-stdio.mjs`.

---

## Supabase Setup (Remote Mode)

### Step 1: Apply the SQL migrations
Run `supabase/migrations/0006_telegram_bot.sql` (if not yet applied) followed by `supabase/migrations/0007_mcp_tokens.sql` in the **Supabase SQL Editor** (or via `npx supabase db push`). `0006` must precede `0007` because `public.delete_my_account()` in `0007` cleans up Telegram tables alongside MCP tables.

This creates:
- `public.mcp_tokens` — stores `token_prefix` and SHA-256 `token_hash` only (never plaintext tokens), with `ENABLE` + `FORCE ROW LEVEL SECURITY` and an immutability trigger on owner/hash columns.
- `public.mcp_audit_log` — per-call audit trail and `idempotency_key` replay ledger (`ENABLE` + `FORCE ROW LEVEL SECURITY`).
- `public.create_mcp_token(...)` and `public.revoke_mcp_token(...)` RPCs.
- Updated `public.delete_my_account()` to purge `mcp_audit_log` and `mcp_tokens` alongside all existing tables.

### Step 2: Deploy the Edge Functions
```bash
npx supabase functions deploy prumo-mcp --no-verify-jwt
# Companion Cloud Synced proxy for in-app /ai-chat (requires GEMINI_API_KEY secret; defaults to gemini-3.5-flash-lite):
npx supabase functions deploy prumo-ai-chat --no-verify-jwt
```

> **Note:** `--no-verify-jwt` is required on `prumo-mcp` because external MCP clients authenticate with scoped `prm_...` Bearer tokens validated against `public.mcp_tokens.token_hash`, not Supabase user JWTs. It is also required on `prumo-ai-chat` so the gateway passes asymmetric ES256 user JWTs through to `supabase.auth.getUser(accessToken)` inside the function.

### Step 3: Generate a scoped token in Prumo
1. Open **Prumo → `/menu` → MCP / AI Agents** (route `/mcp`; PT-BR: **MCP / Agentes de IA**).
2. Choose a label, scopes (`transactions:read` and/or `transactions:write`), optional expiry (`1–365` days), default entry type, and IANA timezone (default `America/Sao_Paulo`).
3. Copy the `prm_...` token immediately — it is shown **once** and cannot be retrieved again.

---

## Client JSON Configurations

### 1. Claude Desktop (`claude_desktop_config.json`)

**Local-first stdio (JSON backup):**
```json
{
  "mcpServers": {
    "prumo-local": {
      "command": "node",
      "args": [
        "/absolute/path/to/prumo/scripts/prumo-mcp-stdio.mjs",
        "--backup",
        "/absolute/path/to/prumo-backup.json"
      ]
    }
  }
}
```

**Remote Streamable HTTP via stdio bridge:**
```json
{
  "mcpServers": {
    "prumo-remote": {
      "command": "node",
      "args": [
        "/absolute/path/to/prumo/scripts/prumo-mcp-stdio.mjs",
        "--url",
        "https://YOUR_PROJECT_REF.supabase.co/functions/v1/prumo-mcp",
        "--token",
        "prm_your_token_here"
      ]
    }
  }
}
```

### 2. Cursor (`.cursor/mcp.json`)

**Remote Streamable HTTP (native HTTP) + Local stdio:**
```json
{
  "mcpServers": {
    "prumo": {
      "url": "https://YOUR_PROJECT_REF.supabase.co/functions/v1/prumo-mcp",
      "headers": {
        "Authorization": "Bearer prm_your_token_here"
      }
    },
    "prumo-local": {
      "command": "node",
      "args": [
        "/absolute/path/to/prumo/scripts/prumo-mcp-stdio.mjs",
        "--backup",
        "/absolute/path/to/prumo-backup.json"
      ]
    }
  }
}
```

### 3. Antigravity / Codex (`mcp_config.json` / `config.toml`)

**Remote HTTP (`mcp_config.json`):**
```json
{
  "mcpServers": {
    "prumo": {
      "serverUrl": "https://YOUR_PROJECT_REF.supabase.co/functions/v1/prumo-mcp",
      "headers": {
        "Authorization": "Bearer prm_your_token_here"
      }
    }
  }
}
```

**Local stdio (`~/.codex/config.toml` or bridge):**
```toml
[mcp_servers.prumo_local]
command = "node"
args = [
  "/absolute/path/to/prumo/scripts/prumo-mcp-stdio.mjs",
  "--backup",
  "/absolute/path/to/prumo-backup.json"
]

[mcp_servers.prumo_remote]
command = "node"
args = [
  "/absolute/path/to/prumo/scripts/prumo-mcp-stdio.mjs",
  "--url",
  "https://YOUR_PROJECT_REF.supabase.co/functions/v1/prumo-mcp",
  "--token",
  "prm_your_token_here"
]
```

---

## Reference: Tools, Resources & Prompts

### Tools (15)

All write tools accept an optional `idempotency_key` (max 128 chars). Reusing the same `idempotency_key` replays the original audit result (`replayed: true`) instead of inserting duplicate rows (skipped when `dry_run: true`). Both short scopes (`read`, `write`) and canonical scopes (`transactions:read`, `transactions:write`) are accepted.

| Tool | Scope | Required Inputs | Example Payload | Idempotency |
|---|---|---|---|---|
| `add_transaction` | `transactions:write` | `amount`, `description` | `{"amount":42.9,"description":"Almoço Executivo","type":"daily","date":"2026-12-29"}` | `idempotency_key` replays prior result |
| `add_recurring_transaction` | `transactions:write` | `amount`, `description`, `frequency` | `{"amount":1850,"description":"Aluguel Apartamento","frequency":"monthly","type":"expense","start_date":"2026-12-05","indefinite":true}` | `idempotency_key` replays prior result |
| `add_installment_purchase` | `transactions:write` | `amount`, `description`, `installments` | `{"amount":3600,"description":"Notebook Dell Inspiron","installments":12,"amount_mode":"total","type":"credit","card_name":"Nubank"}` | `idempotency_key` replays prior result |
| `add_split_transaction` | `transactions:write` | `total_amount`, `description` | `{"total_amount":240,"description":"Jantar Pizzaria","mode":"equal","people_count":4,"type":"credit"}` | `idempotency_key` replays prior result |
| `quick_add_text` | `transactions:write` | `text` | `{"text":"gastei 32 no uber e 18 na padaria","default_type":"daily","dry_run":false}` | `idempotency_key` replays prior result |
| `import_receipt_text` | `transactions:write` | `text` (max 25 items) | `{"text":"Compra aprovada no cartão Nubank de R$ 47,90 em PADARIA ESTRELA em 08/12/2026","dry_run":false}` | `idempotency_key` replays prior result |
| `batch_add_transactions` | `transactions:write` | `items` (1–50) | `{"items":[{"amount":189.4,"description":"Supermercado","type":"daily","date":"2026-12-07"}]}` | `idempotency_key` replays prior result |
| `import_bank_statement` | `transactions:write` | `content` (CSV/OFX, max 200 rows) | `{"content":"Data,Valor,Identificador,Descrição\n06/12/2026,-45.90,nu-1,Padaria","skip_duplicates":true,"dry_run":true}` | `idempotency_key` + intra-file/DB deduplication |
| `list_tags_and_cards` | `transactions:read` | — | `{"include_keywords":true}` | Read-only |
| `list_transactions` | `transactions:read` | — | `{"start_date":"2026-12-01","end_date":"2026-12-31","type":"credit","search":"padaria","limit":25}` | Read-only |
| `get_safe_to_spend` | `transactions:read` | — | `{"today":"2026-12-29","simulate_spend_today":45}` | Read-only |
| `get_spending_breakdown` | `transactions:read` | — | `{"month":"2026-12","top_limit":5}` | Read-only |
| `update_transaction` | `transactions:write` | `transaction_id` | `{"transaction_id":"7d9c2a10-4b3e-4f8a-9c1d-2e5f6a7b8c9d","amount":52.4,"tag_name":"Alimentação"}` | `idempotency_key` replays prior result |
| `undo_transactions` | `transactions:write` | `audit_log_id`, `transaction_ids`, or `last_batch` | `{"audit_log_id":"9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"}` | `idempotency_key` + safe repeat (`already_undone`) |
| `confirm_bill_paid` | `transactions:write` | `bill_query` | `{"bill_query":"Claro","date":"2026-12-29","dry_run":true}` | `idempotency_key` replays prior result |

> **Search note:** Remote Streamable HTTP (`prumo-mcp`) applies `search` as a case-insensitive `description` substring match (`ILIKE`). Structured filter syntax (such as `type:credit month:2026-12 >=50 padaria`) is supported by local Prumo search (`parseSearchFilters`).
> **Compound quick text:** Both local stdio and remote `quick_add_text` split multi-item sentences when each clause carries a clear monetary value (e.g. `"gastei 32 no uber e 18 na padaria"` -> 2 transactions) without breaking single descriptions like `"Pão e Queijo 25"`.

### Resources (3) — requires `transactions:read`

| URI | Description |
|---|---|
| `prumo://tags` | Active tags (with `calc_*` flags), auto-tag keywords, and monthly budget categories |
| `prumo://credit-cards` | Active credit cards with closing and due days |
| `prumo://summary/current-month` | Current month `totals_by_type` (`income`, `expense`, `daily`, `savings`, `credit`), `net_cashflow`, `transaction_count`, `truncated`, and `top_spending_tags` |

### Prompts (2) — requires `transactions:read`

| Prompt | Required Argument | Purpose |
|---|---|---|
| `log-expense-from-text` | `text` | Guides the model to inspect tags/cards and log natural-language text or receipts safely |
| `audit-and-import-statement` | `statement_text` | Guides the model to run `dry_run: true` first, inspect duplicates, and confirm before importing |

---

## Security Model

- **Hashed tokens only:** `create_mcp_token()` generates `prm_` + 48 hex characters, returns it **once**, and persists only `token_prefix` and a SHA-256 `token_hash` digest. Verification uses constant-time comparison.
- **Scoped permissions:** Tokens restrict callers to `transactions:read` (queries, resources, prompts) and/or `transactions:write` (mutations and undo). Read-only tokens are rejected with JSON-RPC `-32001` on write tools.
- **Token limits & lifecycle:** Maximum **20 active (unrevoked) tokens** per account; optional `1–365` day expiration; instant revocation via `revoke_mcp_token()` or `/menu` → **MCP / AI Agents**.
- **PostgreSQL RLS:** `public.mcp_tokens` and `public.mcp_audit_log` enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` with `auth.uid() = user_id` and no direct client `INSERT`/`UPDATE` policies.
- **Account deletion cleanup:** `public.delete_my_account()` deletes `mcp_audit_log` and `mcp_tokens` rows before deleting `auth.users`.
- **Audit log & soft-delete Undo:** Every committed write (non-`dry_run`) records `transaction_ids` in `mcp_audit_log` and can be reverted via `undo_transactions` (sets `deleted_at` and `updated_at` for LWW cloud sync).
- **Zero secrets logged:** `prumo-mcp` redacts Bearer tokens, `prm_...` tokens, JWTs, and `SUPABASE_SERVICE_ROLE_KEY` before writing server error logs.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `SyntaxError`, `module-typescript` error, or `ERR_UNKNOWN_FILE_EXTENSION` in stdio script | Node.js older than 22 | Upgrade to **Node 22+** (`node -v`) before running `scripts/prumo-mcp-stdio.mjs` |
| `schemaMissing` (`42P01` / `PGRST205` / `PGRST202`) | `0007_mcp_tokens.sql` not applied yet | Apply `supabase/migrations/0007_mcp_tokens.sql` in Supabase SQL Editor or `npx supabase db push` |
| `401 Unauthorized` (`-32001`) | Invalid, expired, or revoked `prm_...` token | Generate a new token in `/menu` → **MCP / AI Agents** and update your client config |
| Duplicate warnings or skipped statement rows | `import_bank_statement` matched existing `date\|cents\|normalized_description` (reusing `idempotency_key` replays with `replayed: true`) | Run with `dry_run: true` to review `duplicate_count`, or pass `skip_duplicates: false` only when intentional |
| Off-by-one day on dates | Wrong token timezone or non-noon UTC timestamp | Set the token's IANA timezone (e.g. `America/Sao_Paulo`); Prumo anchors dates at `YYYY-MM-DDT12:00:00.000Z` to stay timezone-safe |
