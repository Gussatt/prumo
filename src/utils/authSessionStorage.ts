import { normalizeEmail, validateEmail } from './authValidation';

export const AUTH_REMEMBER_ME_KEY = 'prumo_auth_remember_me';
export const AUTH_REMEMBERED_EMAIL_KEY = 'prumo_auth_remembered_email';
export const AUTH_IDB_NAME = 'prumo_auth_mirror_v1';
export const AUTH_IDB_STORE = 'kv';
export const SESSION_REFRESH_THRESHOLD_SECONDS = 300;
export const DEFAULT_IDB_TIMEOUT_MS = 1500;

export interface SyncStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?(index: number): string | null;
}

export interface AsyncStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface AuthSessionStorageDeps {
  isWeb: boolean;
  localStorage?: SyncStorageLike | null;
  sessionStorage?: SyncStorageLike | null;
  indexedDbMirror?: AsyncStorageLike | null;
  nativeSecureStore?: AsyncStorageLike | null;
  preferenceStore?: AsyncStorageLike | null;
  knownKeys?: string[];
  requestPersist?: () => Promise<boolean> | boolean;
  now?: () => number;
}

export interface AuthSessionStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  getRememberMe(): Promise<boolean>;
  getRememberMeSync(): boolean;
  setRememberMe(next: boolean): Promise<void>;
  getRememberedEmail(): Promise<string>;
  getRememberedEmailSync(): string;
  setRememberedEmail(email: string): Promise<void>;
  clearRememberedEmail(): Promise<void>;
  requestPersistentStorage(): Promise<boolean>;
}

/**
 * Parses persisted remember-me preference.
 * Defaults to `true` so returning users stay signed in unless they explicitly opt out.
 */
export function parseRememberMeFlag(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return true;
  const normalized = String(raw).trim().toLowerCase();
  if (normalized === '0' || normalized === 'false') return false;
  return true;
}

export function serializeRememberMeFlag(value: boolean): '1' | '0' {
  return value ? '1' : '0';
}

export function sanitizeRememberedEmail(raw: string | null | undefined): string {
  if (typeof raw !== 'string') return '';
  const normalized = normalizeEmail(raw);
  return validateEmail(normalized) ? normalized : '';
}

/**
 * Derives Supabase JS v2's default auth storage key (`sb-<projectRef>-auth-token`)
 * so live remember-me migration can move an existing session even if the key was
 * created before this adapter tracked it.
 */
export function deriveSupabaseAuthStorageKey(supabaseUrl: string): string | null {
  if (typeof supabaseUrl !== 'string') return null;
  const trimmed = supabaseUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const firstLabel = parsed.hostname.split('.')[0]?.trim();
    if (!firstLabel) return null;
    return `sb-${firstLabel}-auth-token`;
  } catch {
    return null;
  }
}

/**
 * Returns `true` when an active session is already expired or will expire
 * within `thresholdSeconds` (default 5 minutes).
 */
export function shouldRefreshSessionOnResume(
  expiresAtSeconds: number | null | undefined,
  nowMs: number,
  thresholdSeconds: number = SESSION_REFRESH_THRESHOLD_SECONDS,
): boolean {
  if (
    typeof expiresAtSeconds !== 'number' ||
    !Number.isFinite(expiresAtSeconds) ||
    expiresAtSeconds <= 0
  ) {
    return false;
  }
  const nowSeconds = nowMs / 1000;
  return expiresAtSeconds - nowSeconds <= thresholdSeconds;
}

function safeSyncGet(store: SyncStorageLike | null | undefined, key: string): string | null {
  if (!store) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function safeSyncSet(store: SyncStorageLike | null | undefined, key: string, value: string): boolean {
  if (!store) return false;
  try {
    store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeSyncRemove(store: SyncStorageLike | null | undefined, key: string): void {
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // Ignore storage removal errors in restricted environments
  }
}

async function safeAsyncGet(
  store: AsyncStorageLike | null | undefined,
  key: string,
): Promise<string | null> {
  if (!store) return null;
  try {
    return await store.getItem(key);
  } catch {
    return null;
  }
}

async function safeAsyncSet(
  store: AsyncStorageLike | null | undefined,
  key: string,
  value: string,
): Promise<boolean> {
  if (!store) return false;
  try {
    await store.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

async function safeAsyncRemove(
  store: AsyncStorageLike | null | undefined,
  key: string,
): Promise<void> {
  if (!store) return;
  try {
    await store.removeItem(key);
  } catch {
    // Ignore storage removal errors
  }
}

function isSupabaseAuthKey(key: string): boolean {
  return key.startsWith('sb-') && key.includes('-auth-token');
}

function collectStorageAuthKeys(store: SyncStorageLike | null | undefined, out: Set<string>): void {
  if (!store || typeof store.length !== 'number' || typeof store.key !== 'function') return;
  try {
    const len = store.length;
    for (let i = 0; i < len; i += 1) {
      const k = store.key(i);
      if (typeof k === 'string' && isSupabaseAuthKey(k)) {
        out.add(k);
      }
    }
  } catch {
    // Ignore restricted storage iteration errors
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise.catch(() => fallback);
  }
  return new Promise<T>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);

    promise.then(
      (value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      },
    );
  });
}

/**
 * Best-effort IndexedDB mirror for Web and iOS Safari Home Screen PWAs.
 * Every operation races against a timeout so blocked or private-mode WebViews
 * never hang auth hydration.
 */
export function createWebIndexedDbMirror(options?: {
  dbName?: string;
  storeName?: string;
  timeoutMs?: number;
}): AsyncStorageLike | null {
  const idb =
    typeof globalThis !== 'undefined' && 'indexedDB' in globalThis
      ? (globalThis as { indexedDB?: IDBFactory }).indexedDB
      : undefined;
  if (!idb || typeof idb.open !== 'function') {
    return null;
  }

  const dbName = options?.dbName ?? AUTH_IDB_NAME;
  const storeName = options?.storeName ?? AUTH_IDB_STORE;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_IDB_TIMEOUT_MS;

  const openDb = (): Promise<IDBDatabase | null> =>
    withTimeout(
      new Promise<IDBDatabase | null>((resolve) => {
        try {
          const request = idb.open(dbName, 1);
          request.onupgradeneeded = () => {
            const db = request.result;
            if (!db.objectStoreNames.contains(storeName)) {
              db.createObjectStore(storeName);
            }
          };
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => resolve(null);
          request.onblocked = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
      timeoutMs,
      null,
    );

  const runTransaction = async <T>(
    mode: IDBTransactionMode,
    executor: (store: IDBObjectStore) => IDBRequest,
    fallback: T,
    mapResult: (raw: unknown) => T,
  ): Promise<T> => {
    const db = await openDb();
    if (!db) return fallback;
    try {
      return await withTimeout(
        new Promise<T>((resolve) => {
          try {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            const req = executor(store);
            req.onsuccess = () => resolve(mapResult(req.result));
            req.onerror = () => resolve(fallback);
            tx.onabort = () => resolve(fallback);
          } catch {
            resolve(fallback);
          }
        }),
        timeoutMs,
        fallback,
      );
    } finally {
      try {
        db.close();
      } catch {
        // Ignore close errors
      }
    }
  };

  return {
    async getItem(key: string): Promise<string | null> {
      return runTransaction(
        'readonly',
        (store) => store.get(key),
        null,
        (raw) => (typeof raw === 'string' ? raw : null),
      );
    },

    async setItem(key: string, value: string): Promise<void> {
      await runTransaction(
        'readwrite',
        (store) => store.put(value, key),
        undefined,
        () => undefined,
      );
    },

    async removeItem(key: string): Promise<void> {
      await runTransaction(
        'readwrite',
        (store) => store.delete(key),
        undefined,
        () => undefined,
      );
    },
  };
}

/**
 * Cross-platform auth session storage adapter backing Supabase Auth's
 * `storage` contract with explicit "Remember me" persistence isolation:
 *
 * - `rememberMe = true` (default):
 *   - Web/PWA: `localStorage` + async IndexedDB mirror recovery + `storage.persist()`.
 *   - Native: encrypted chunked `SecureStore`.
 * - `rememberMe = false`:
 *   - Web: `sessionStorage` only (in-memory fallback if blocked).
 *   - Native: in-memory map only (cleared on process restart).
 * - `removeItem`: wipes every storage layer to prevent ghost sessions.
 */
export function createAuthSessionStorage(deps: AuthSessionStorageDeps): AuthSessionStorage {
  const {
    isWeb,
    localStorage: ls = null,
    sessionStorage: ss = null,
    indexedDbMirror = null,
    nativeSecureStore = null,
    preferenceStore = null,
    knownKeys = [],
    requestPersist,
  } = deps;

  const memoryPersistentFallback = new Map<string, string>();
  const memoryEphemeral = new Map<string, string>();
  const trackedKeys = new Set<string>(knownKeys.filter((k) => Boolean(k)));

  let rememberMeCached = true;
  let rememberMeLoadedSync = false;
  let rememberedEmailCached = '';
  let rememberedEmailLoadedSync = false;
  let persistRequested = false;

  const ensureRememberMeSync = (): boolean => {
    if (rememberMeLoadedSync) return rememberMeCached;
    rememberMeLoadedSync = true;
    if (isWeb && ls) {
      rememberMeCached = parseRememberMeFlag(safeSyncGet(ls, AUTH_REMEMBER_ME_KEY));
    }
    return rememberMeCached;
  };

  const ensureRememberedEmailSync = (): string => {
    if (rememberedEmailLoadedSync) return rememberedEmailCached;
    rememberedEmailLoadedSync = true;
    if (isWeb && ls) {
      rememberedEmailCached = sanitizeRememberedEmail(safeSyncGet(ls, AUTH_REMEMBERED_EMAIL_KEY));
    }
    return rememberedEmailCached;
  };

  const getRememberMe = async (): Promise<boolean> => {
    if (isWeb && ls) {
      const raw = safeSyncGet(ls, AUTH_REMEMBER_ME_KEY);
      if (raw !== null) {
        rememberMeCached = parseRememberMeFlag(raw);
        rememberMeLoadedSync = true;
        return rememberMeCached;
      }
    }
    if (preferenceStore) {
      const raw = await safeAsyncGet(preferenceStore, AUTH_REMEMBER_ME_KEY);
      if (raw !== null) {
        rememberMeCached = parseRememberMeFlag(raw);
        rememberMeLoadedSync = true;
        return rememberMeCached;
      }
    }
    if (isWeb && indexedDbMirror) {
      const raw = await safeAsyncGet(indexedDbMirror, AUTH_REMEMBER_ME_KEY);
      if (raw !== null) {
        rememberMeCached = parseRememberMeFlag(raw);
        rememberMeLoadedSync = true;
        return rememberMeCached;
      }
    }
    return ensureRememberMeSync();
  };

  const getRememberedEmail = async (): Promise<string> => {
    if (!ensureRememberMeSync() && rememberMeLoadedSync && !rememberMeCached) {
      return '';
    }
    if (isWeb && ls) {
      const raw = safeSyncGet(ls, AUTH_REMEMBERED_EMAIL_KEY);
      if (raw !== null) {
        rememberedEmailCached = sanitizeRememberedEmail(raw);
        rememberedEmailLoadedSync = true;
        return rememberedEmailCached;
      }
    }
    if (preferenceStore) {
      const raw = await safeAsyncGet(preferenceStore, AUTH_REMEMBERED_EMAIL_KEY);
      if (raw !== null) {
        rememberedEmailCached = sanitizeRememberedEmail(raw);
        rememberedEmailLoadedSync = true;
        return rememberedEmailCached;
      }
    }
    return ensureRememberedEmailSync();
  };

  const setRememberedEmail = async (email: string): Promise<void> => {
    const clean = sanitizeRememberedEmail(email);
    rememberedEmailCached = clean;
    rememberedEmailLoadedSync = true;
    if (!clean) {
      if (isWeb) safeSyncRemove(ls, AUTH_REMEMBERED_EMAIL_KEY);
      await safeAsyncRemove(preferenceStore, AUTH_REMEMBERED_EMAIL_KEY);
      return;
    }
    if (isWeb) safeSyncSet(ls, AUTH_REMEMBERED_EMAIL_KEY, clean);
    await safeAsyncSet(preferenceStore, AUTH_REMEMBERED_EMAIL_KEY, clean);
  };

  const clearRememberedEmail = async (): Promise<void> => {
    rememberedEmailCached = '';
    rememberedEmailLoadedSync = true;
    if (isWeb) safeSyncRemove(ls, AUTH_REMEMBERED_EMAIL_KEY);
    await safeAsyncRemove(preferenceStore, AUTH_REMEMBERED_EMAIL_KEY);
  };

  const requestPersistentStorage = async (): Promise<boolean> => {
    if (!isWeb || !requestPersist || persistRequested) return false;
    persistRequested = true;
    try {
      const result = await requestPersist();
      return Boolean(result);
    } catch {
      return false;
    }
  };

  const listCandidateSessionKeys = (): string[] => {
    const keys = new Set<string>(trackedKeys);
    for (const k of knownKeys) {
      if (k) keys.add(k);
    }
    for (const k of memoryPersistentFallback.keys()) {
      keys.add(k);
    }
    for (const k of memoryEphemeral.keys()) {
      keys.add(k);
    }
    if (isWeb) {
      collectStorageAuthKeys(ls, keys);
      collectStorageAuthKeys(ss, keys);
    }
    return Array.from(keys);
  };

  const getItem = async (key: string): Promise<string | null> => {
    trackedKeys.add(key);
    const remember = await getRememberMe();

    if (isWeb) {
      if (remember) {
        const fromLs = safeSyncGet(ls, key);
        if (fromLs !== null) {
          // Backfill IDB mirror in the background for existing signed-in users
          void safeAsyncSet(indexedDbMirror, key, fromLs);
          return fromLs;
        }
        const fromIdb = await safeAsyncGet(indexedDbMirror, key);
        if (fromIdb !== null) {
          safeSyncSet(ls, key, fromIdb);
          memoryPersistentFallback.set(key, fromIdb);
          return fromIdb;
        }
        const fromFallback = memoryPersistentFallback.get(key);
        if (fromFallback !== undefined) return fromFallback;
        return null;
      }

      // Ephemeral mode: sessionStorage only (in-memory fallback if blocked)
      const fromSs = safeSyncGet(ss, key);
      if (fromSs !== null) return fromSs;
      return memoryEphemeral.get(key) ?? null;
    }

    // Native
    if (remember) {
      const fromSecure = await safeAsyncGet(nativeSecureStore, key);
      if (fromSecure !== null) return fromSecure;
      return memoryPersistentFallback.get(key) ?? null;
    }
    return memoryEphemeral.get(key) ?? null;
  };

  const setItem = async (key: string, value: string): Promise<void> => {
    trackedKeys.add(key);
    const remember = await getRememberMe();

    if (isWeb) {
      if (remember) {
        const wroteLs = safeSyncSet(ls, key, value);
        if (wroteLs) {
          memoryPersistentFallback.delete(key);
        } else {
          memoryPersistentFallback.set(key, value);
        }
        safeSyncRemove(ss, key);
        memoryEphemeral.delete(key);
        void safeAsyncSet(indexedDbMirror, key, value);
        void requestPersistentStorage();
        return;
      }

      // Ephemeral mode: write ONLY to sessionStorage (or memory if blocked)
      const wroteSs = safeSyncSet(ss, key, value);
      if (wroteSs) {
        memoryEphemeral.delete(key);
      } else {
        memoryEphemeral.set(key, value);
      }
      safeSyncRemove(ls, key);
      memoryPersistentFallback.delete(key);
      await safeAsyncRemove(indexedDbMirror, key);
      return;
    }

    // Native
    if (remember) {
      const wroteSecure = await safeAsyncSet(nativeSecureStore, key, value);
      if (wroteSecure) {
        memoryPersistentFallback.delete(key);
      } else {
        memoryPersistentFallback.set(key, value);
      }
      memoryEphemeral.delete(key);
      return;
    }

    // Native ephemeral mode: memory only, wipe SecureStore copy
    memoryEphemeral.set(key, value);
    memoryPersistentFallback.delete(key);
    await safeAsyncRemove(nativeSecureStore, key);
  };

  const removeItem = async (key: string): Promise<void> => {
    trackedKeys.add(key);
    memoryPersistentFallback.delete(key);
    memoryEphemeral.delete(key);

    if (isWeb) {
      safeSyncRemove(ls, key);
      safeSyncRemove(ss, key);
      await safeAsyncRemove(indexedDbMirror, key);
      return;
    }

    await safeAsyncRemove(nativeSecureStore, key);
  };

  const setRememberMe = async (next: boolean): Promise<void> => {
    const prev = await getRememberMe();
    const flag = serializeRememberMeFlag(next);
    const candidateKeys = listCandidateSessionKeys();

    // Snapshot existing active auth values BEFORE flipping the preference
    const activeEntries: Array<[string, string]> = [];
    for (const key of candidateKeys) {
      if (key === AUTH_REMEMBER_ME_KEY || key === AUTH_REMEMBERED_EMAIL_KEY) continue;
      let existing: string | null;
      if (isWeb) {
        existing =
          safeSyncGet(prev ? ls : ss, key) ??
          safeSyncGet(prev ? ss : ls, key) ??
          memoryEphemeral.get(key) ??
          memoryPersistentFallback.get(key) ??
          null;
        if (existing === null && prev) {
          existing = await safeAsyncGet(indexedDbMirror, key);
        }
      } else {
        existing = prev
          ? (await safeAsyncGet(nativeSecureStore, key)) ?? memoryPersistentFallback.get(key) ?? null
          : memoryEphemeral.get(key) ?? null;
        if (existing === null) {
          existing = prev
            ? memoryEphemeral.get(key) ?? null
            : (await safeAsyncGet(nativeSecureStore, key)) ?? memoryPersistentFallback.get(key) ?? null;
        }
      }
      if (existing !== null) {
        activeEntries.push([key, existing]);
      }
    }

    rememberMeCached = next;
    rememberMeLoadedSync = true;

    if (isWeb) {
      safeSyncSet(ls, AUTH_REMEMBER_ME_KEY, flag);
      await safeAsyncSet(indexedDbMirror, AUTH_REMEMBER_ME_KEY, flag);
    }
    await safeAsyncSet(preferenceStore, AUTH_REMEMBER_ME_KEY, flag);

    // Migrate active sessions into the target storage tier and clear the other tier
    for (const [key, value] of activeEntries) {
      await setItem(key, value);
    }

    // If switching to ephemeral mode, also ensure no leftover keys remain in persistent layers
    if (!next) {
      await clearRememberedEmail();
      for (const key of candidateKeys) {
        if (key === AUTH_REMEMBER_ME_KEY || key === AUTH_REMEMBERED_EMAIL_KEY) continue;
        if (isWeb) {
          safeSyncRemove(ls, key);
          memoryPersistentFallback.delete(key);
          await safeAsyncRemove(indexedDbMirror, key);
        } else {
          memoryPersistentFallback.delete(key);
          await safeAsyncRemove(nativeSecureStore, key);
        }
      }
    } else if (isWeb && activeEntries.length > 0) {
      void requestPersistentStorage();
    }
  };

  return {
    getItem,
    setItem,
    removeItem,
    getRememberMe,
    getRememberMeSync: ensureRememberMeSync,
    setRememberMe,
    getRememberedEmail,
    getRememberedEmailSync: ensureRememberedEmailSync,
    setRememberedEmail,
    clearRememberedEmail,
    requestPersistentStorage,
  };
}
