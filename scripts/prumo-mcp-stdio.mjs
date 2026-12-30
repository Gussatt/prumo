#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const parentDir = context.parentURL
        ? path.dirname(fileURLToPath(context.parentURL))
        : process.cwd();
      const ext = path.extname(specifier);

      if (ext === '.ts') {
        const tsCandidate = path.resolve(parentDir, specifier);
        if (fs.existsSync(tsCandidate)) {
          return {
            url: pathToFileURL(tsCandidate).href,
            format: 'module-typescript',
            shortCircuit: true,
          };
        }
      } else if (!ext) {
        const tsCandidate = path.resolve(parentDir, `${specifier}.ts`);
        if (fs.existsSync(tsCandidate)) {
          return {
            url: pathToFileURL(tsCandidate).href,
            format: 'module-typescript',
            shortCircuit: true,
          };
        }
        const indexCandidate = path.resolve(parentDir, specifier, 'index.ts');
        if (fs.existsSync(indexCandidate)) {
          return {
            url: pathToFileURL(indexCandidate).href,
            format: 'module-typescript',
            shortCircuit: true,
          };
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const {
  createJsonRpcError,
  createJsonRpcParseError,
  createPrumoMcpServer,
  JSON_RPC_ERRORS,
} = await import('../src/utils/mcpProtocol.ts');

const {
  createInMemoryMcpStore,
  parseBackupJson,
  serializeBackupJson,
} = await import('../src/utils/mcpLocalStore.ts');

const LOCALHOST_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function redactSecrets(message, token) {
  let out = String(message ?? '');
  if (token) {
    out = out.split(token).join('[REDACTED]');
  }
  out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  out = out.replace(/prm_[A-Za-z0-9_-]+/g, 'prm_[REDACTED]');
  return out;
}

function isJsonRpcEnvelope(value) {
  if (Array.isArray(value)) {
    return (
      value.length > 0 &&
      value.every(
        (entry) =>
          entry !== null &&
          typeof entry === 'object' &&
          !Array.isArray(entry) &&
          entry.jsonrpc === '2.0',
      )
    );
  }
  return (
    value !== null &&
    typeof value === 'object' &&
    value.jsonrpc === '2.0'
  );
}

function printHelp() {
  const usage = [
    'Prumo MCP stdio server (Node 22, zero external dependencies)',
    '',
    'Usage:',
    '  node scripts/prumo-mcp-stdio.mjs --backup <path/to/backup.json> [--init] [--scopes read,write]',
    '  node scripts/prumo-mcp-stdio.mjs --url <https-edge-url> --token <token>',
    '',
    'Options:',
    '  --backup <path>   Local-first mode reading and atomically updating a Prumo v1 backup JSON file',
    '  --init            Create an empty v1 backup file immediately if --backup path does not exist',
    '  --scopes <list>   Comma-separated scopes: read,write or transactions:read,transactions:write (default: read,write)',
    '  --url <url>       Remote MCP HTTP bridge endpoint (or PRUMO_MCP_URL env var)',
    '  --token <token>   Bearer token for remote mode (or PRUMO_MCP_TOKEN env var)',
    '  --today <ymd>     Optional YYYY-MM-DD override for local date context',
    '  --help, -h        Show this help message and exit',
  ].join('\n');
  process.stdout.write(`${usage}\n`);
}

function readFlagValue(argv, index, flagName) {
  if (index + 1 >= argv.length) {
    throw new Error(`Missing value for ${flagName}`);
  }
  const value = argv[index + 1];
  if (value.startsWith('--')) {
    throw new Error(`Missing value for ${flagName}`);
  }
  return value;
}

let activeCliToken = process.env.PRUMO_MCP_TOKEN ?? '';

function parseCliArgs(argv) {
  const parsed = {
    help: false,
    init: false,
    backup: '',
    scopes: 'read,write',
    url: process.env.PRUMO_MCP_URL ?? '',
    token: process.env.PRUMO_MCP_TOKEN ?? '',
    today: '',
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
      return parsed;
    }
    if (arg === '--init') {
      parsed.init = true;
      continue;
    }
    if (arg === '--backup') {
      parsed.backup = readFlagValue(argv, i, '--backup');
      i += 1;
      continue;
    }
    if (arg.startsWith('--backup=')) {
      parsed.backup = arg.slice('--backup='.length);
      continue;
    }
    if (arg === '--scopes') {
      parsed.scopes = readFlagValue(argv, i, '--scopes');
      i += 1;
      continue;
    }
    if (arg.startsWith('--scopes=')) {
      parsed.scopes = arg.slice('--scopes='.length);
      continue;
    }
    if (arg === '--url') {
      parsed.url = readFlagValue(argv, i, '--url');
      i += 1;
      continue;
    }
    if (arg.startsWith('--url=')) {
      parsed.url = arg.slice('--url='.length);
      continue;
    }
    if (arg === '--token') {
      parsed.token = readFlagValue(argv, i, '--token');
      activeCliToken = parsed.token;
      i += 1;
      continue;
    }
    if (arg.startsWith('--token=')) {
      parsed.token = arg.slice('--token='.length);
      activeCliToken = parsed.token;
      continue;
    }
    if (arg === '--today') {
      parsed.today = readFlagValue(argv, i, '--today');
      i += 1;
      continue;
    }
    if (arg.startsWith('--today=')) {
      parsed.today = arg.slice('--today='.length);
      continue;
    }
    throw new Error(`Unknown CLI argument: ${arg.startsWith('--token=') ? '--token=[REDACTED]' : arg}`);
  }

  return parsed;
}

function parseScopes(raw) {
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('At least one scope (read/transactions:read or write/transactions:write) must be specified');
  }
  const scopes = new Set();
  for (const part of parts) {
    if (part === 'read' || part === 'transactions:read') {
      scopes.add('read');
    } else if (part === 'write' || part === 'transactions:write') {
      scopes.add('write');
    } else {
      throw new Error(`Invalid scope "${part}". Allowed values: read, write, transactions:read, transactions:write`);
    }
  }
  return Array.from(scopes);
}

function atomicWriteFile(targetPath, content) {
  const resolved = path.resolve(targetPath);
  const dir = path.dirname(resolved);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${resolved}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const fd = fs.openSync(tmpPath, 'wx', 0o600);
  let closed = false;
  let renamed = false;
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    closed = true;
    fs.renameSync(tmpPath, resolved);
    renamed = true;
  } catch (err) {
    if (!closed) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error on failure path
      }
    }
    if (!renamed) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }
}

function writeJsonRpcLine(response) {
  if (response !== null && response !== undefined) {
    process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

async function runLocalMode(opts) {
  const backupPath = path.resolve(opts.backup);
  const allowedScopes = parseScopes(opts.scopes);

  let initialBackup;
  const exists = fs.existsSync(backupPath);
  if (exists) {
    const raw = fs.readFileSync(backupPath, 'utf8');
    initialBackup = parseBackupJson(raw);
  } else {
    initialBackup = {
      version: 1,
      exportedAt: new Date().toISOString(),
      transactions: [],
      budgetCategories: [],
      tags: [],
      tagKeywords: [],
      dailyStatus: [],
      config: [],
      creditCards: [],
    };
    if (opts.init) {
      atomicWriteFile(backupPath, serializeBackupJson(initialBackup));
    }
  }

  const baseStore = createInMemoryMcpStore(initialBackup);
  let dirty = false;

  const persistingStore = {
    getContext: () => baseStore.getContext(),
    async insertTransactions(drafts, meta) {
      const res = await baseStore.insertTransactions(drafts, meta);
      if (res.inserted.length > 0 || (meta.externalRefs && meta.externalRefs.length > 0)) {
        dirty = true;
      }
      return res;
    },
    async updateTransaction(id, patch, meta) {
      const res = await baseStore.updateTransaction(id, patch, meta);
      if (res.updated) {
        dirty = true;
      }
      return res;
    },
    async softDeleteTransactions(ids, meta) {
      const res = await baseStore.softDeleteTransactions(ids, meta);
      if (res.deletedIds.length > 0) {
        dirty = true;
      }
      return res;
    },
    getLastUndoableIds: () => baseStore.getLastUndoableIds(),
    getIdsByAuditLogId: (auditLogId) => baseStore.getIdsByAuditLogId(auditLogId),
    checkIdempotency: (key) => baseStore.checkIdempotency(key),
    saveIdempotency: (key, result) => baseStore.saveIdempotency(key, result),
  };

  function flushIfDirty() {
    if (!dirty) return;
    atomicWriteFile(backupPath, serializeBackupJson(baseStore.exportBackup()));
    dirty = false;
  }

  const server = createPrumoMcpServer({
    storage: persistingStore,
    allowedScopes,
    ...(opts.today ? { todayYmd: opts.today } : {}),
  });

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    if (!line.trim()) continue;
    const response = await server.handleJsonLine(line);
    flushIfDirty();
    writeJsonRpcLine(response);
  }

  flushIfDirty();
}

async function runRemoteBridgeMode(opts) {
  let targetUrl;
  try {
    targetUrl = new URL(opts.url);
  } catch {
    throw new Error('Invalid remote --url (expected https:// URL)');
  }
  if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
    throw new Error('Remote --url must use https:// (or http:// for localhost only)');
  }
  if (targetUrl.protocol === 'http:' && !LOCALHOST_HOSTNAMES.has(targetUrl.hostname.toLowerCase())) {
    throw new Error('Plaintext http:// is only allowed for localhost; use https:// for remote hosts');
  }
  if (!opts.token) {
    throw new Error('Remote bridge mode requires --token or PRUMO_MCP_TOKEN');
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeJsonRpcLine(createJsonRpcParseError());
      continue;
    }

    const hasId =
      parsed !== null &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      Object.hasOwn(parsed, 'id') &&
      parsed.id !== undefined;
    const reqId = hasId ? parsed.id : null;

    try {
      const res = await fetch(targetUrl.href, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.token}`,
        },
        body: trimmed,
        signal: AbortSignal.timeout(60_000),
      });

      if (res.status === 202 || res.status === 204) {
        continue;
      }

      const bodyText = await res.text();
      if (!bodyText.trim()) {
        if (!res.ok && hasId) {
          writeJsonRpcLine(
            createJsonRpcError(
              reqId,
              JSON_RPC_ERRORS.INTERNAL_ERROR,
              `Remote MCP endpoint returned HTTP ${res.status}`,
            ),
          );
        }
        continue;
      }

      try {
        const jsonBody = JSON.parse(bodyText);
        if (!res.ok && !isJsonRpcEnvelope(jsonBody)) {
          if (hasId) {
            const rawDetail =
              jsonBody && typeof jsonBody === 'object' && typeof jsonBody.error === 'string'
                ? `: ${jsonBody.error}`
                : jsonBody && typeof jsonBody === 'object' && typeof jsonBody.message === 'string'
                  ? `: ${jsonBody.message}`
                  : '';
            writeJsonRpcLine(
              createJsonRpcError(
                reqId,
                JSON_RPC_ERRORS.INTERNAL_ERROR,
                redactSecrets(`Remote MCP endpoint returned HTTP ${res.status}${rawDetail}`, opts.token),
              ),
            );
          }
          continue;
        }
        writeJsonRpcLine(jsonBody);
      } catch {
        if (hasId) {
          writeJsonRpcLine(
            createJsonRpcError(
              reqId,
              JSON_RPC_ERRORS.INTERNAL_ERROR,
              `Remote MCP endpoint returned non-JSON response (HTTP ${res.status})`,
            ),
          );
        }
      }
    } catch (err) {
      if (hasId) {
        const rawMessage = err instanceof Error ? err.message : 'Remote MCP request failed';
        writeJsonRpcLine(
          createJsonRpcError(
            reqId,
            JSON_RPC_ERRORS.INTERNAL_ERROR,
            redactSecrets(rawMessage, opts.token),
          ),
        );
      }
    }
  }
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.backup && opts.url) {
    throw new Error('Specify either --backup (local mode) or --url (remote bridge mode), not both');
  }

  if (opts.backup) {
    await runLocalMode(opts);
    return;
  }

  if (opts.url) {
    await runRemoteBridgeMode(opts);
    return;
  }

  throw new Error('Missing required mode: pass --backup <path> or --url <https-url> (try --help)');
}

main().catch((err) => {
  const msg = redactSecrets(err instanceof Error ? err.message : String(err), activeCliToken);
  process.stderr.write(`prumo-mcp-stdio error: ${msg}\n`);
  process.exit(1);
});
