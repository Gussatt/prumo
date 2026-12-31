import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

export const COMPACT_DAYS_KEY = '@prumo_mobile_compact_days';

type CompactDaysListener = (next: boolean) => void;
const listeners = new Set<CompactDaysListener>();

export function readInitialWebCompactDays(): boolean {
  if (Platform.OS !== 'web' || typeof localStorage === 'undefined') return true;
  try {
    const saved = localStorage.getItem(COMPACT_DAYS_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return true;
  } catch {
    // Ignore storage read errors
  }
  return true;
}

export async function readCompactDaysPreference(): Promise<boolean> {
  if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
    return readInitialWebCompactDays();
  }
  try {
    const saved = await AsyncStorage.getItem(COMPACT_DAYS_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return true;
  } catch {
    // Ignore storage read errors
  }
  return true;
}

export function setCompactDaysPreference(next: boolean): void {
  const serialized = next ? 'true' : 'false';
  if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(COMPACT_DAYS_KEY, serialized);
    } catch {
      // Ignore storage write errors
    }
  } else {
    AsyncStorage.setItem(COMPACT_DAYS_KEY, serialized).catch(() => {});
  }
  for (const listener of listeners) {
    listener(next);
  }
}

export function subscribeCompactDays(listener: CompactDaysListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
