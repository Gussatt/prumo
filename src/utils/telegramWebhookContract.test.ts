import { describe, expect, it } from 'vitest';
import {
  buildTelegramInlineKeyboard,
  extractTelegramImportPreview,
  parseAiReceiptResponse,
  parseFlexibleAmount,
  parseQuickTextPurchase,
  resolveTagAndCard,
} from './telegramReceipt';

const fs = require('node:fs') as { readFileSync(filePath: string, encoding: string): string };
const path = require('node:path') as { join(...parts: string[]): string };

const REPO_ROOT = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const WEBHOOK_SOURCE = fs.readFileSync(
  path.join(REPO_ROOT, 'supabase/functions/telegram-webhook/index.ts'),
  'utf8',
);
const MIGRATION_SQL = fs.readFileSync(
  path.join(REPO_ROOT, 'supabase/migrations/0006_telegram_bot.sql'),
  'utf8',
);

function extractFunctionBody(source: string, fnName: string): string {
  const startIdx = source.indexOf(`function ${fnName}(`);
  expect(startIdx).toBeGreaterThan(-1);
  const openBrace = source.indexOf('{', startIdx);
  expect(openBrace).toBeGreaterThan(-1);

  let depth = 0;
  for (let i = openBrace; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return source.slice(startIdx, i + 1);
      }
    }
  }
  throw new Error(`Could not find closing brace for ${fnName}`);
}

describe('Telegram webhook Edge Function security invariants', () => {
  it('fails closed with HTTP 500 when TELEGRAM_WEBHOOK_SECRET or core credentials are missing', () => {
    expect(WEBHOOK_SOURCE).toMatch(
      /if\s*\(\s*!webhookSecret\s*\|\|\s*!botToken\s*\|\|\s*!supabaseUrl\s*\|\|\s*!serviceRoleKey\s*\)\s*\{[\s\S]*?status:\s*500/,
    );
  });

  it('implements constant-time timingSafeEqual without length early-return', () => {
    const fnBody = extractFunctionBody(WEBHOOK_SOURCE, 'timingSafeEqual');
    expect(fnBody).toContain('ab.length ^ bb.length');
    expect(fnBody).not.toMatch(/if\s*\(\s*ab\.length\s*!==\s*bb\.length\s*\)\s*return\s+false/);
    expect(WEBHOOK_SOURCE).toContain('!timingSafeEqual(headerSecret, webhookSecret)');
  });

  it('passes Gemini API key via x-goog-api-key header instead of ?key= query string', () => {
    expect(WEBHOOK_SOURCE).toMatch(/['"]x-goog-api-key['"]\s*:\s*geminiKey/);
    expect(WEBHOOK_SOURCE).not.toContain('?key=');
  });

  it('enforces private chats and telegram_user_id ownership in handleMessage and handleCallbackQuery', () => {
    const handleMessageBody = extractFunctionBody(WEBHOOK_SOURCE, 'handleMessage');
    expect(handleMessageBody).toContain("msg.chat.type !== 'private'");
    expect(handleMessageBody).toMatch(/Number\(link\.telegram_user_id\)\s*!==\s*fromId/);

    const handleCallbackBody = extractFunctionBody(WEBHOOK_SOURCE, 'handleCallbackQuery');
    expect(handleCallbackBody).toContain("chatType !== 'private'");
    expect(handleCallbackBody).toMatch(/Number\(link\.telegram_user_id\)\s*!==\s*cb\.from\.id/);
  });

  it('uses atomic processing idempotency claim (23505) and atomic pairing code consumption (consumed_at IS NULL)', () => {
    const handleMessageBody = extractFunctionBody(WEBHOOK_SOURCE, 'handleMessage');
    expect(handleMessageBody).toMatch(/status:\s*'processing'/);
    expect(handleMessageBody).toMatch(/claimErr\.code\s*===\s*'23505'/);

    expect(handleMessageBody).toMatch(
      /from\('telegram_pairing_codes'\)[\s\S]*?\.update\(\{\s*consumed_at:\s*nowIso\s*\}\)[\s\S]*?\.is\('consumed_at',\s*null\)/,
    );
  });

  it('enforces ALLOWED_IMAGE_MIMES allowlist, 10MB MAX_IMAGE_BYTES cap, and AbortSignal.timeout', () => {
    expect(WEBHOOK_SOURCE).toMatch(/const\s+ALLOWED_IMAGE_MIMES\s*=\s*new\s+Set\(/);
    expect(WEBHOOK_SOURCE).toMatch(/const\s+MAX_IMAGE_BYTES\s*=\s*10\s*\*\s*1024\s*\*\s*1024/);
    expect(WEBHOOK_SOURCE).toContain('AbortSignal.timeout(FETCH_TIMEOUT_MS)');
  });

  it('guards sendChatAction with .catch so typing failures never abort processing', () => {
    expect(WEBHOOK_SOURCE).toMatch(/callTelegram\(botToken,\s*'sendChatAction'[\s\S]*?\)\.catch\(/);
  });

  it('keeps GET healthcheck minimal and does not expose aiProvider', () => {
    const getMatch = WEBHOOK_SOURCE.match(/if\s*\(\s*req\.method\s*===\s*'GET'\s*\)\s*\{[\s\S]*?\}/);
    expect(getMatch).not.toBeNull();
    expect(getMatch![0]).not.toContain('aiProvider');
  });
});

describe('Telegram bot SQL migration invariants (0006_telegram_bot.sql)', () => {
  it('enables FORCE ROW LEVEL SECURITY on all three telegram tables', () => {
    for (const table of ['telegram_links', 'telegram_pairing_codes', 'telegram_imports']) {
      expect(MIGRATION_SQL).toMatch(
        new RegExp(`ALTER\\s+TABLE\\s+public\\.${table}\\s+FORCE\\s+ROW\\s+LEVEL\\s+SECURITY;`, 'i'),
      );
    }
  });

  it('defines trg_telegram_links_identity trigger protecting telegram_chat_id, telegram_user_id, and user_id', () => {
    expect(MIGRATION_SQL).toContain('CREATE TRIGGER trg_telegram_links_identity');
    expect(MIGRATION_SQL).toContain('NEW.telegram_chat_id IS DISTINCT FROM OLD.telegram_chat_id');
    expect(MIGRATION_SQL).toContain('NEW.telegram_user_id IS DISTINCT FROM OLD.telegram_user_id');
    expect(MIGRATION_SQL).toContain('NEW.user_id IS DISTINCT FROM OLD.user_id');
  });

  it('revokes function execute privileges from PUBLIC and anon on both RPCs', () => {
    expect(MIGRATION_SQL).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.create_telegram_pairing_code\(\)\s+FROM\s+PUBLIC,\s*anon;/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /REVOKE\s+ALL\s+ON\s+FUNCTION\s+public\.delete_my_account\(\)\s+FROM\s+PUBLIC,\s*anon;/i,
    );
  });
});

describe('telegramReceipt edge-case parsing parity', () => {
  const fallback = { todayYmd: '2026-12-09', defaultType: 'daily' as const };

  it('rejects sub-cent amounts that round to zero', () => {
    expect(parseFlexibleAmount('0,0004')).toBeNull();
    expect(parseFlexibleAmount('0.0049')).toBeNull();
    expect(parseFlexibleAmount(0.004)).toBeNull();
    expect(parseFlexibleAmount(0.001)).toBeNull();
  });

  it('rejects overflow amounts above MAX_TRANSACTION_AMOUNT', () => {
    expect(parseFlexibleAmount(10_000_000_000)).toBeNull();
    expect(parseFlexibleAmount('99.999.999.999,00')).toBeNull();
  });

  it('extracts the right monetary amount from multi-number descriptions', () => {
    expect(parseQuickTextPurchase('99 pop 24,50', fallback)).toMatchObject({
      amount: 24.5,
      description: '99 pop',
      type: 'daily',
    });

    expect(parseQuickTextPurchase('iPhone 15 4500 cartao', fallback)).toMatchObject({
      amount: 4500,
      description: 'IPhone 15',
      type: 'credit',
    });

    expect(parseQuickTextPurchase('pix 11999998888 R$ 50,00', fallback)).toMatchObject({
      amount: 50,
      description: 'Pix 11999998888',
      type: 'daily',
    });
  });

  it('does not falsely match the first tag when suggestedTagName normalizes empty or punctuation-only', () => {
    const ctx = {
      tags: [
        { id: 'tag-1', name: 'Alimentação' },
        { id: 'tag-2', name: 'Transporte' },
      ],
      tagKeywords: [],
      creditCards: [],
    };

    for (const suggestedTagName of ['!!!', '   ', '\u0301\u0308']) {
      const resolved = resolveTagAndCard(
        {
          amount: 19.9,
          description: 'Compra generica',
          date: '2026-12-09',
          type: 'daily',
          suggestedTagName,
          confidence: 'medium',
        },
        ctx,
      );
      expect(resolved.tagId).toBeNull();
      expect(resolved.tagName).toBeNull();
    }
  });

  it('caps parsed items at 25 in both parseAiReceiptResponse and extractTelegramImportPreview', () => {
    const rawItems = Array.from({ length: 40 }, (_, idx) => ({
      amount: idx + 1,
      description: `Item ${idx + 1}`,
      date: '2026-12-09',
      type: 'daily',
    }));

    const parsedAi = parseAiReceiptResponse(JSON.stringify({ items: rawItems }), fallback);
    expect(parsedAi.items).toHaveLength(25);

    const preview = extractTelegramImportPreview({ items: rawItems });
    expect(preview).toHaveLength(25);
  });

  it('keeps Telegram inline keyboard callback_data within the 64-byte limit for full UUIDs', () => {
    const txId = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
    const importId = '9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d';

    for (const currentType of ['daily', 'credit', 'expense', 'income', 'savings'] as const) {
      const keyboard = buildTelegramInlineKeyboard({
        singleTxId: txId,
        currentType,
        importId,
      });
      const buttons = keyboard.inline_keyboard.flat();
      expect(buttons.length).toBeGreaterThan(0);
      for (const btn of buttons) {
        expect(new TextEncoder().encode(btn.callback_data).length).toBeLessThanOrEqual(64);
      }
    }
  });
});
