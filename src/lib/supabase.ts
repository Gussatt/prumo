import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  createAuthSessionStorage,
  createWebIndexedDbMirror,
  deriveSupabaseAuthStorageKey,
  type AsyncStorageLike,
  type SyncStorageLike,
} from '../utils/authSessionStorage';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() || '';
const SUPABASE_ANON_KEY = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() || '';

export const isSupabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);

// SecureStore has a 2048-byte limit per key on iOS/Android.
// We chunk large session payloads across encrypted Keychain/Keystore entries
// rather than falling back to unencrypted AsyncStorage.
const CHUNK_SIZE = 1800;

const nativeSecureStore: AsyncStorageLike = {
  async getItem(key: string): Promise<string | null> {
    const countStr = await SecureStore.getItemAsync(`${key}__chunks`);
    if (!countStr) {
      return SecureStore.getItemAsync(key);
    }
    const count = parseInt(countStr, 10);
    if (!Number.isFinite(count) || count <= 0) return null;
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const part = await SecureStore.getItemAsync(`${key}__chunk_${i}`);
      if (part === null) return null;
      parts.push(part);
    }
    return parts.join('');
  },

  async setItem(key: string, value: string): Promise<void> {
    const oldCountStr = await SecureStore.getItemAsync(`${key}__chunks`);
    const oldCount = oldCountStr ? parseInt(oldCountStr, 10) : 0;

    if (value.length <= CHUNK_SIZE) {
      await SecureStore.setItemAsync(key, value, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
      if (Number.isFinite(oldCount) && oldCount > 0) {
        for (let i = 0; i < oldCount; i++) {
          await SecureStore.deleteItemAsync(`${key}__chunk_${i}`).catch(() => {});
        }
      }
      await SecureStore.deleteItemAsync(`${key}__chunks`).catch(() => {});
      return;
    }

    const chunks = Math.ceil(value.length / CHUNK_SIZE);
    for (let i = 0; i < chunks; i++) {
      const slice = value.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
      await SecureStore.setItemAsync(`${key}__chunk_${i}`, slice, {
        keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
      });
    }
    await SecureStore.setItemAsync(`${key}__chunks`, String(chunks), {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });

    await SecureStore.deleteItemAsync(key).catch(() => {});
    if (Number.isFinite(oldCount) && oldCount > chunks) {
      for (let i = chunks; i < oldCount; i++) {
        await SecureStore.deleteItemAsync(`${key}__chunk_${i}`).catch(() => {});
      }
    }
  },

  async removeItem(key: string): Promise<void> {
    const countStr = await SecureStore.getItemAsync(`${key}__chunks`);
    if (countStr) {
      const count = parseInt(countStr, 10);
      if (Number.isFinite(count) && count > 0) {
        for (let i = 0; i < count; i++) {
          await SecureStore.deleteItemAsync(`${key}__chunk_${i}`).catch(() => {});
        }
      }
      await SecureStore.deleteItemAsync(`${key}__chunks`).catch(() => {});
    }
    await SecureStore.deleteItemAsync(key).catch(() => {});
  },
};

function getSafeWebStorage(kind: 'localStorage' | 'sessionStorage'): SyncStorageLike | null {
  if (Platform.OS !== 'web') return null;
  try {
    if (typeof window !== 'undefined' && window[kind]) {
      return window[kind];
    }
    if (typeof globalThis !== 'undefined' && kind in globalThis) {
      return kind === 'localStorage'
        ? (globalThis.localStorage ?? null)
        : (globalThis.sessionStorage ?? null);
    }
  } catch {
    return null;
  }
  return null;
}

const webLocalStorage = getSafeWebStorage('localStorage');
const webSessionStorage = getSafeWebStorage('sessionStorage');

const preferenceStore: AsyncStorageLike =
  Platform.OS === 'web'
    ? {
        async getItem(key: string): Promise<string | null> {
          try {
            return webLocalStorage?.getItem(key) ?? null;
          } catch {
            return null;
          }
        },
        async setItem(key: string, value: string): Promise<void> {
          try {
            webLocalStorage?.setItem(key, value);
          } catch {
            // Ignore quota/privacy-mode errors
          }
        },
        async removeItem(key: string): Promise<void> {
          try {
            webLocalStorage?.removeItem(key);
          } catch {
            // Ignore removal errors
          }
        },
      }
    : {
        getItem: (key: string) => AsyncStorage.getItem(key),
        setItem: (key: string, value: string) => AsyncStorage.setItem(key, value),
        removeItem: (key: string) => AsyncStorage.removeItem(key),
      };

const derivedAuthKey = deriveSupabaseAuthStorageKey(SUPABASE_URL);

export const authSessionStorage = createAuthSessionStorage({
  isWeb: Platform.OS === 'web',
  localStorage: webLocalStorage,
  sessionStorage: webSessionStorage,
  indexedDbMirror: Platform.OS === 'web' ? createWebIndexedDbMirror() : null,
  nativeSecureStore,
  preferenceStore,
  knownKeys: derivedAuthKey ? [derivedAuthKey] : [],
  requestPersist:
    Platform.OS === 'web'
      ? async () => {
          try {
            if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
              return await navigator.storage.persist();
            }
          } catch {
            return false;
          }
          return false;
        }
      : undefined,
});

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        storage: authSessionStorage,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: Platform.OS === 'web',
        flowType: 'pkce',
      },
    })
  : null;
