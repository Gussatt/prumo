import { describe, expect, it, vi } from 'vitest';
import {
  AUTH_REMEMBERED_EMAIL_KEY,
  AUTH_REMEMBER_ME_KEY,
  createAuthSessionStorage,
  deriveSupabaseAuthStorageKey,
  parseRememberMeFlag,
  sanitizeRememberedEmail,
  serializeRememberMeFlag,
  shouldRefreshSessionOnResume,
  type AsyncStorageLike,
  type SyncStorageLike,
} from './authSessionStorage';

function createMemorySyncStorage(options?: { failWrites?: boolean; failReads?: boolean }): SyncStorageLike & {
  data: Map<string, string>;
} {
  const data = new Map<string, string>();
  return {
    data,
    getItem(key: string) {
      if (options?.failReads) throw new Error('storage read blocked');
      return data.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (options?.failWrites) throw new Error('storage write blocked');
      data.set(key, value);
    },
    removeItem(key: string) {
      data.delete(key);
    },
    get length() {
      return data.size;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
  };
}

function createMemoryAsyncStorage(): AsyncStorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async getItem(key: string) {
      return data.get(key) ?? null;
    },
    async setItem(key: string, value: string) {
      data.set(key, value);
    },
    async removeItem(key: string) {
      data.delete(key);
    },
  };
}

const TOKEN_KEY = 'sb-uwzcfqrmpaxjfaugjxgw-auth-token';
const SAMPLE_SESSION = JSON.stringify({
  access_token: 'access-123',
  refresh_token: 'refresh-456',
  expires_at: 2_000_000_000,
});

describe('authSessionStorage pure helpers', () => {
  it('defaults parseRememberMeFlag to true and respects explicit opt-out', () => {
    expect(parseRememberMeFlag(null)).toBe(true);
    expect(parseRememberMeFlag(undefined)).toBe(true);
    expect(parseRememberMeFlag('')).toBe(true);
    expect(parseRememberMeFlag('1')).toBe(true);
    expect(parseRememberMeFlag('true')).toBe(true);
    expect(parseRememberMeFlag('0')).toBe(false);
    expect(parseRememberMeFlag('false')).toBe(false);
    expect(parseRememberMeFlag(' FALSE ')).toBe(false);
    expect(serializeRememberMeFlag(true)).toBe('1');
    expect(serializeRememberMeFlag(false)).toBe('0');
  });

  it('sanitizes remembered emails', () => {
    expect(sanitizeRememberedEmail('  Gustavo@Example.COM  ')).toBe('gustavo@example.com');
    expect(sanitizeRememberedEmail('not-an-email')).toBe('');
    expect(sanitizeRememberedEmail(null)).toBe('');
  });

  it('derives the Supabase auth storage key from project URL', () => {
    expect(deriveSupabaseAuthStorageKey('https://uwzcfqrmpaxjfaugjxgw.supabase.co')).toBe(
      'sb-uwzcfqrmpaxjfaugjxgw-auth-token',
    );
    expect(deriveSupabaseAuthStorageKey('   ')).toBeNull();
    expect(deriveSupabaseAuthStorageKey('invalid-url')).toBeNull();
  });

  it('evaluates shouldRefreshSessionOnResume with a 5-minute threshold', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = nowMs / 1000;
    expect(shouldRefreshSessionOnResume(null, nowMs)).toBe(false);
    expect(shouldRefreshSessionOnResume(0, nowMs)).toBe(false);
    expect(shouldRefreshSessionOnResume(nowSec - 10, nowMs)).toBe(true); // expired
    expect(shouldRefreshSessionOnResume(nowSec + 120, nowMs)).toBe(true); // within 5 min
    expect(shouldRefreshSessionOnResume(nowSec + 300, nowMs)).toBe(true); // at boundary
    expect(shouldRefreshSessionOnResume(nowSec + 301, nowMs)).toBe(false); // fresh
  });
});

describe('createAuthSessionStorage (web)', () => {
  it('persists to localStorage and mirrors to IndexedDB when rememberMe is true', async () => {
    const ls = createMemorySyncStorage();
    const ss = createMemorySyncStorage();
    const idb = createMemoryAsyncStorage();
    const requestPersist = vi.fn().mockResolvedValue(true);

    const adapter = createAuthSessionStorage({
      isWeb: true,
      localStorage: ls,
      sessionStorage: ss,
      indexedDbMirror: idb,
      knownKeys: [TOKEN_KEY],
      requestPersist,
    });

    expect(await adapter.getRememberMe()).toBe(true);
    await adapter.setItem(TOKEN_KEY, SAMPLE_SESSION);
    await Promise.resolve();

    expect(ls.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(idb.data.get(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(ss.getItem(TOKEN_KEY)).toBeNull();
    expect(requestPersist).toHaveBeenCalledTimes(1);
    expect(await adapter.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
  });

  it('recovers a cleared localStorage session from the IndexedDB mirror', async () => {
    const ls = createMemorySyncStorage();
    const ss = createMemorySyncStorage();
    const idb = createMemoryAsyncStorage();
    idb.data.set(TOKEN_KEY, SAMPLE_SESSION);

    const adapter = createAuthSessionStorage({
      isWeb: true,
      localStorage: ls,
      sessionStorage: ss,
      indexedDbMirror: idb,
      knownKeys: [TOKEN_KEY],
    });

    expect(ls.getItem(TOKEN_KEY)).toBeNull();
    const restored = await adapter.getItem(TOKEN_KEY);
    expect(restored).toBe(SAMPLE_SESSION);
    expect(ls.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
  });

  it('backfills IndexedDB mirror when reading an existing localStorage session', async () => {
    const ls = createMemorySyncStorage();
    const ss = createMemorySyncStorage();
    const idb = createMemoryAsyncStorage();
    ls.setItem(TOKEN_KEY, SAMPLE_SESSION);

    const adapter = createAuthSessionStorage({
      isWeb: true,
      localStorage: ls,
      sessionStorage: ss,
      indexedDbMirror: idb,
      knownKeys: [TOKEN_KEY],
    });

    expect(await adapter.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    await Promise.resolve();
    expect(idb.data.get(TOKEN_KEY)).toBe(SAMPLE_SESSION);
  });

  it('stores only in sessionStorage and clears persistent layers when rememberMe is false', async () => {
    const ls = createMemorySyncStorage();
    const ss = createMemorySyncStorage();
    const idb = createMemoryAsyncStorage();

    const adapter = createAuthSessionStorage({
      isWeb: true,
      localStorage: ls,
      sessionStorage: ss,
      indexedDbMirror: idb,
      knownKeys: [TOKEN_KEY],
    });

    await adapter.setRememberMe(false);
    await adapter.setItem(TOKEN_KEY, SAMPLE_SESSION);

    expect(ls.getItem(AUTH_REMEMBER_ME_KEY)).toBe('0');
    expect(ss.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(ls.getItem(TOKEN_KEY)).toBeNull();
    expect(idb.data.get(TOKEN_KEY)).toBeUndefined();
    expect(await adapter.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
  });

  it('migrates an active session live between persistent and ephemeral tiers', async () => {
    const ls = createMemorySyncStorage();
    const ss = createMemorySyncStorage();
    const idb = createMemoryAsyncStorage();

    const adapter = createAuthSessionStorage({
      isWeb: true,
      localStorage: ls,
      sessionStorage: ss,
      indexedDbMirror: idb,
      knownKeys: [TOKEN_KEY],
    });

    await adapter.setItem(TOKEN_KEY, SAMPLE_SESSION);
    await adapter.setRememberedEmail('User@Prumo.App');
    await Promise.resolve();
    expect(ls.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(ls.getItem(AUTH_REMEMBERED_EMAIL_KEY)).toBe('user@prumo.app');

    // Toggle OFF: migrate to sessionStorage, wipe localStorage + IDB + email
    await adapter.setRememberMe(false);
    expect(ss.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(ls.getItem(TOKEN_KEY)).toBeNull();
    expect(idb.data.get(TOKEN_KEY)).toBeUndefined();
    expect(await adapter.getRememberedEmail()).toBe('');

    // Toggle back ON: migrate back to localStorage + IDB
    await adapter.setRememberMe(true);
    await Promise.resolve();
    expect(ls.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(idb.data.get(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(ss.getItem(TOKEN_KEY)).toBeNull();
  });

  it('wipes all web layers on removeItem to prevent ghost sessions', async () => {
    const ls = createMemorySyncStorage();
    const ss = createMemorySyncStorage();
    const idb = createMemoryAsyncStorage();

    ls.setItem(TOKEN_KEY, SAMPLE_SESSION);
    ss.setItem(TOKEN_KEY, SAMPLE_SESSION);
    idb.data.set(TOKEN_KEY, SAMPLE_SESSION);

    const adapter = createAuthSessionStorage({
      isWeb: true,
      localStorage: ls,
      sessionStorage: ss,
      indexedDbMirror: idb,
      knownKeys: [TOKEN_KEY],
    });

    await adapter.removeItem(TOKEN_KEY);
    expect(ls.getItem(TOKEN_KEY)).toBeNull();
    expect(ss.getItem(TOKEN_KEY)).toBeNull();
    expect(idb.data.get(TOKEN_KEY)).toBeUndefined();
  });

  it('falls back cleanly to memory when browser storage throws', async () => {
    const ls = createMemorySyncStorage({ failReads: true, failWrites: true });
    const ss = createMemorySyncStorage({ failReads: true, failWrites: true });

    const adapter = createAuthSessionStorage({
      isWeb: true,
      localStorage: ls,
      sessionStorage: ss,
      knownKeys: [TOKEN_KEY],
    });

    await adapter.setItem(TOKEN_KEY, SAMPLE_SESSION);
    expect(await adapter.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);

    await adapter.setRememberMe(false);
    expect(await adapter.getRememberMe()).toBe(false);
    expect(await adapter.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
  });
});

describe('createAuthSessionStorage (native)', () => {
  it('persists to SecureStore when rememberMe is true and survives restart', async () => {
    const secure = createMemoryAsyncStorage();
    const prefs = createMemoryAsyncStorage();

    const firstLaunch = createAuthSessionStorage({
      isWeb: false,
      nativeSecureStore: secure,
      preferenceStore: prefs,
      knownKeys: [TOKEN_KEY],
    });

    await firstLaunch.setItem(TOKEN_KEY, SAMPLE_SESSION);
    await firstLaunch.setRememberedEmail('gustavo@prumo.app');

    // Simulate cold restart with fresh adapter instance
    const secondLaunch = createAuthSessionStorage({
      isWeb: false,
      nativeSecureStore: secure,
      preferenceStore: prefs,
      knownKeys: [TOKEN_KEY],
    });

    expect(await secondLaunch.getRememberMe()).toBe(true);
    expect(await secondLaunch.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);
    expect(await secondLaunch.getRememberedEmail()).toBe('gustavo@prumo.app');
  });

  it('keeps ephemeral native session in memory only and drops it on restart', async () => {
    const secure = createMemoryAsyncStorage();
    const prefs = createMemoryAsyncStorage();

    const firstLaunch = createAuthSessionStorage({
      isWeb: false,
      nativeSecureStore: secure,
      preferenceStore: prefs,
      knownKeys: [TOKEN_KEY],
    });

    await firstLaunch.setItem(TOKEN_KEY, SAMPLE_SESSION);
    await firstLaunch.setRememberMe(false);

    // Migrated out of SecureStore immediately
    expect(secure.data.get(TOKEN_KEY)).toBeUndefined();
    expect(await firstLaunch.getItem(TOKEN_KEY)).toBe(SAMPLE_SESSION);

    // Simulate cold restart
    const secondLaunch = createAuthSessionStorage({
      isWeb: false,
      nativeSecureStore: secure,
      preferenceStore: prefs,
      knownKeys: [TOKEN_KEY],
    });

    expect(await secondLaunch.getRememberMe()).toBe(false);
    expect(await secondLaunch.getItem(TOKEN_KEY)).toBeNull();
  });

  it('migrates an ephemeral native session back to SecureStore when toggled on', async () => {
    const secure = createMemoryAsyncStorage();
    const prefs = createMemoryAsyncStorage();

    const adapter = createAuthSessionStorage({
      isWeb: false,
      nativeSecureStore: secure,
      preferenceStore: prefs,
      knownKeys: [TOKEN_KEY],
    });

    await adapter.setRememberMe(false);
    await adapter.setItem(TOKEN_KEY, SAMPLE_SESSION);
    expect(secure.data.get(TOKEN_KEY)).toBeUndefined();

    await adapter.setRememberMe(true);
    expect(secure.data.get(TOKEN_KEY)).toBe(SAMPLE_SESSION);
  });
});
