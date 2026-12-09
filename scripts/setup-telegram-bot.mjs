#!/usr/bin/env node
/**
 * scripts/setup-telegram-bot.mjs
 *
 * Registers the Prumo Supabase Edge Function webhook and bot commands with Telegram.
 *
 * Usage (PowerShell):
 *   $env:TELEGRAM_BOT_TOKEN="123456:ABC..."
 *   $env:TELEGRAM_WEBHOOK_SECRET="your-random-secret"
 *   $env:SUPABASE_PROJECT_REF="YOUR_PROJECT_ID"
 *   node scripts/setup-telegram-bot.mjs
 *
 * Or with --dry-run to preview the webhook URL without making network calls.
 */

const dryRun = process.argv.includes('--dry-run');
const botToken = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const webhookSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
const projectRef = (process.env.SUPABASE_PROJECT_REF || '').trim();
const explicitWebhookUrl = (process.env.TELEGRAM_WEBHOOK_URL || '').trim();

const webhookUrl =
  explicitWebhookUrl ||
  (projectRef ? `https://${projectRef}.supabase.co/functions/v1/telegram-webhook` : '');

if (!webhookUrl) {
  console.error(
    'Missing SUPABASE_PROJECT_REF (or TELEGRAM_WEBHOOK_URL).\n' +
      'Example: $env:SUPABASE_PROJECT_REF="YOUR_PROJECT_ID"',
  );
  process.exit(1);
}

if (dryRun) {
  console.log('[dry-run] Target webhook URL:', webhookUrl);
  console.log('[dry-run] Secret token configured:', Boolean(webhookSecret));
  process.exit(0);
}

if (!botToken) {
  console.error('Missing TELEGRAM_BOT_TOKEN environment variable.');
  process.exit(1);
}

if (!webhookSecret) {
  console.error(
    'Missing TELEGRAM_WEBHOOK_SECRET environment variable. Set the exact same secret in Supabase Edge Function secrets.',
  );
  process.exit(1);
}

async function telegramApi(method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${botToken}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(`Telegram ${method} failed: ${JSON.stringify(data)}`);
  }
  return data.result;
}

async function main() {
  console.log('1. Checking bot identity (getMe)...');
  const me = await telegramApi('getMe', {});
  console.log(`   Bot: @${me.username} (${me.first_name})`);

  console.log(`2. Setting webhook -> ${webhookUrl}`);
  const webhookPayload = {
    url: webhookUrl,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  };
  if (webhookSecret) {
    webhookPayload.secret_token = webhookSecret;
  }
  await telegramApi('setWebhook', webhookPayload);

  console.log('3. Registering bot slash commands (setMyCommands)...');
  await telegramApi('setMyCommands', {
    commands: [
      { command: 'start', description: 'Conectar sua conta Prumo (/start CODIGO)' },
      { command: 'status', description: 'Ver status da conexão e importações' },
      { command: 'help', description: 'Exemplos de prints e comandos rápidos' },
      { command: 'unlink', description: 'Desconectar sua conta Prumo' },
    ],
  });

  console.log('4. Verifying webhook info (getWebhookInfo)...');
  const info = await telegramApi('getWebhookInfo', {});
  console.log('   Webhook URL:', info.url);
  console.log('   Pending updates:', info.pending_update_count);
  if (info.last_error_message) {
    console.warn('   Last Telegram error:', info.last_error_message);
  }

  console.log(
    `\nDone! Optional: add EXPO_PUBLIC_TELEGRAM_BOT_USERNAME=${me.username} to your .env / Vercel env vars so Prumo shows a 1-tap "Open Telegram" button.`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
