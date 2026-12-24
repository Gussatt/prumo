import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { formatCurrency, MASKED_CURRENCY } from '../utils/format';
import type { Language } from './translations';

export const PRIVACY_STORAGE_KEY = '@prumo_privacy_mode';

export interface PrivacyContextValue {
  hideBalances: boolean;
  togglePrivacy: () => void;
  setHideBalances: (next: boolean) => void;
  formatMoney: (value: number, language?: Language) => string;
  maskDisplay: (formatted: string) => string;
}

const PrivacyContext = createContext<PrivacyContextValue | undefined>(undefined);

function readInitialWebPrivacy(): boolean {
  if (Platform.OS !== 'web' || typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(PRIVACY_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export const PrivacyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [hideBalances, setHideBalancesState] = useState<boolean>(readInitialWebPrivacy);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    let cancelled = false;
    AsyncStorage.getItem(PRIVACY_STORAGE_KEY)
      .then((val) => {
        if (!cancelled && val === '1') {
          setHideBalancesState(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const persist = useCallback((next: boolean) => {
    const encoded = next ? '1' : '0';
    if (Platform.OS === 'web' && typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(PRIVACY_STORAGE_KEY, encoded);
      } catch {
        // Ignore storage quota / private-browsing errors
      }
      return;
    }
    void AsyncStorage.setItem(PRIVACY_STORAGE_KEY, encoded).catch(() => {});
  }, []);

  const setHideBalances = useCallback(
    (next: boolean) => {
      setHideBalancesState(next);
      persist(next);
    },
    [persist],
  );

  const togglePrivacy = useCallback(() => {
    setHideBalancesState((prev) => {
      const next = !prev;
      persist(next);
      return next;
    });
  }, [persist]);

  const formatMoney = useCallback(
    (value: number, language: Language = 'pt') =>
      hideBalances ? MASKED_CURRENCY : formatCurrency(value, language),
    [hideBalances],
  );

  const maskDisplay = useCallback(
    (formatted: string) => (hideBalances ? MASKED_CURRENCY : formatted),
    [hideBalances],
  );

  const value = useMemo<PrivacyContextValue>(
    () => ({
      hideBalances,
      togglePrivacy,
      setHideBalances,
      formatMoney,
      maskDisplay,
    }),
    [hideBalances, togglePrivacy, setHideBalances, formatMoney, maskDisplay],
  );

  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>;
};

export function usePrivacy(): PrivacyContextValue {
  const ctx = useContext(PrivacyContext);
  if (!ctx) {
    throw new Error('usePrivacy must be used within a PrivacyProvider');
  }
  return ctx;
}
