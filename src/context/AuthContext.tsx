import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import { Linking, Platform } from 'react-native';
import * as ExpoLinking from 'expo-linking';
import type { Session, User } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { db } from '../db/db';
import { runCloudSync } from '../services/syncAdapters';
import type { SyncResult } from '../services/sync';
import {
  AUTH_RATE_LIMIT_STORAGE_KEY,
  SIGNUP_RATE_LIMIT_STORAGE_KEY,
  getSharedAuthRateLimiter,
  normalizeEmail,
  validateEmail,
  validatePassword,
} from '../utils/authValidation';

export type SyncState = 'idle' | 'syncing' | 'synced' | 'error';

function mapSupabaseAuthError(message?: string): string {
  if (!message) return 'auth.generic_error';
  if (/rate.?limit|too many requests/i.test(message)) return 'auth.rate_limited';
  if (/invalid login|invalid credentials/i.test(message)) return 'auth.invalid_credentials';
  if (/invalid email|unable to validate email/i.test(message)) return 'auth.invalid_email';
  if (/password.*(weak|short|character|length|least)/i.test(message)) return 'auth.weak_password';
  return 'auth.generic_error';
}

interface AuthActionResult {
  ok: boolean;
  error?: string;
  needsEmailVerification?: boolean;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isConfigured: boolean;
  syncState: SyncState;
  lastSyncedAt: string | null;
  syncError: string | null;
  signInWithEmail: (email: string, password: string) => Promise<AuthActionResult>;
  signUpWithEmail: (email: string, password: string, fullName?: string) => Promise<AuthActionResult>;
  signInWithOAuth: (provider: 'google' | 'apple') => Promise<AuthActionResult>;
  sendPasswordReset: (email: string) => Promise<AuthActionResult>;
  signOut: () => Promise<void>;
  deleteAccountAndData: () => Promise<AuthActionResult>;
  syncNow: () => Promise<SyncResult | null>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(supabase));
  const [syncState, setSyncState] = useState<SyncState>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const rateLimiter = useRef(getSharedAuthRateLimiter(AUTH_RATE_LIMIT_STORAGE_KEY));
  const signupRateLimiter = useRef(getSharedAuthRateLimiter(SIGNUP_RATE_LIMIT_STORAGE_KEY));
  const isSyncingRef = useRef(false);
  const authGenRef = useRef(0);
  const pendingSyncUserRef = useRef<string | null>(null);

  const syncNowForUser = useCallback(async (userId: string): Promise<SyncResult | null> => {
    if (!isSupabaseConfigured) return null;
    if (isSyncingRef.current) {
      pendingSyncUserRef.current = userId;
      return null;
    }
    const execute = async (targetUserId: string): Promise<SyncResult | null> => {
      const gen = authGenRef.current;
      isSyncingRef.current = true;
      setSyncState('syncing');
      setSyncError(null);
      try {
        const result = await runCloudSync(targetUserId);
        if (gen !== authGenRef.current) return null;
        setLastSyncedAt(result.syncedAt);
        setSyncState('synced');
        return result;
      } catch (err: unknown) {
        if (gen !== authGenRef.current) return null;
        const message = err instanceof Error && err.message ? err.message : 'Sync failed';
        setSyncError(message);
        setSyncState('error');
        return null;
      } finally {
        isSyncingRef.current = false;
        const queuedUserId = pendingSyncUserRef.current;
        pendingSyncUserRef.current = null;
        if (queuedUserId && gen === authGenRef.current) {
          void execute(queuedUserId);
        }
      }
    };
    return execute(userId);
  }, []);

  useEffect(() => {
    void rateLimiter.current.hydrateFromAsyncStorage();
    void signupRateLimiter.current.hydrateFromAsyncStorage();

    if (!supabase) {
      return;
    }

    let mounted = true;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        setSession(data.session ?? null);
        setLoading(false);
        if (data.session?.user?.id) {
          syncNowForUser(data.session.user.id);
        }
      })
      .catch(() => {
        if (mounted) setLoading(false);
      });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      if (nextSession?.user?.id) {
        syncNowForUser(nextSession.user.id);
      } else {
        authGenRef.current += 1;
        pendingSyncUserRef.current = null;
        setSyncState('idle');
        setSyncError(null);
      }
    });

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
    };
  }, [syncNowForUser]);

  const signInWithEmail = useCallback(
    async (rawEmail: string, password: string): Promise<AuthActionResult> => {
      if (!supabase) return { ok: false, error: 'auth.not_configured' };

      await rateLimiter.current.hydrateFromAsyncStorage();
      const waitSecs = rateLimiter.current.getRemainingLockoutSeconds();
      if (waitSecs > 0) {
        return { ok: false, error: `rate_limit:${waitSecs}` };
      }

      const email = normalizeEmail(rawEmail);
      if (!validateEmail(email) || !password) {
        return { ok: false, error: 'auth.invalid_credentials' };
      }

      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) {
        const lockSecs = rateLimiter.current.recordFailure();
        if (lockSecs > 0) {
          return { ok: false, error: `rate_limit:${lockSecs}` };
        }
        // Generic error message prevents user account enumeration
        return { ok: false, error: 'auth.invalid_credentials' };
      }

      rateLimiter.current.recordSuccess();
      return { ok: true };
    },
    []
  );

  const signUpWithEmail = useCallback(
    async (rawEmail: string, password: string, fullName?: string): Promise<AuthActionResult> => {
      if (!supabase) return { ok: false, error: 'auth.not_configured' };

      await signupRateLimiter.current.hydrateFromAsyncStorage();
      const waitSecs = signupRateLimiter.current.getRemainingLockoutSeconds();
      if (waitSecs > 0) {
        return { ok: false, error: `rate_limit:${waitSecs}` };
      }

      const email = normalizeEmail(rawEmail);
      if (!validateEmail(email)) {
        return { ok: false, error: 'auth.invalid_email' };
      }
      if (!validatePassword(password).valid) {
        return { ok: false, error: 'auth.weak_password' };
      }

      const redirectTo =
        Platform.OS === 'web'
          ? typeof window !== 'undefined'
            ? window.location.origin
            : undefined
          : ExpoLinking.createURL('auth/login');
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: redirectTo,
          data: fullName?.trim() ? { full_name: fullName.trim() } : undefined,
        },
      });

      if (error) {
        const lockSecs = signupRateLimiter.current.recordFailure();
        if (lockSecs > 0) {
          return { ok: false, error: `rate_limit:${lockSecs}` };
        }
        return { ok: false, error: mapSupabaseAuthError(error.message) };
      }

      signupRateLimiter.current.recordSuccess();
      const needsEmailVerification = !data.session;
      return { ok: true, needsEmailVerification };
    },
    []
  );

  const signInWithOAuth = useCallback(
    async (provider: 'google' | 'apple'): Promise<AuthActionResult> => {
      if (!supabase) return { ok: false, error: 'auth.not_configured' };

      const redirectTo =
        Platform.OS === 'web'
          ? typeof window !== 'undefined'
            ? window.location.origin
            : undefined
          : ExpoLinking.createURL('auth/callback');

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo,
          skipBrowserRedirect: Platform.OS !== 'web',
        },
      });

      if (error) {
        return { ok: false, error: mapSupabaseAuthError(error.message) };
      }

      if (Platform.OS !== 'web' && data?.url) {
        await Linking.openURL(data.url);
      }

      return { ok: true };
    },
    []
  );

  const sendPasswordReset = useCallback(async (rawEmail: string): Promise<AuthActionResult> => {
    if (!supabase) return { ok: false, error: 'auth.not_configured' };
    const email = normalizeEmail(rawEmail);
    if (!validateEmail(email)) {
      return { ok: false, error: 'auth.invalid_email' };
    }
    const redirectTo =
      Platform.OS === 'web'
        ? typeof window !== 'undefined'
          ? window.location.origin
          : undefined
        : ExpoLinking.createURL('auth/login');
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
    if (error) {
      return { ok: false, error: mapSupabaseAuthError(error.message) };
    }
    return { ok: true };
  }, []);

  const signOut = useCallback(async () => {
    authGenRef.current += 1;
    pendingSyncUserRef.current = null;
    if (supabase) {
      await supabase.auth.signOut();
    }
    setSession(null);
    setSyncState('idle');
    setLastSyncedAt(null);
    setSyncError(null);
  }, []);

  /**
   * App Store & Google Play Compliance:
   * Permanently deletes the authenticated user's cloud data + auth account via
   * the `delete_my_account` RPC, then wipes all local SQLite data and signs out.
   */
  const deleteAccountAndData = useCallback(async (): Promise<AuthActionResult> => {
    if (!supabase || !session?.user) {
      return { ok: false, error: 'auth.not_configured' };
    }
    try {
      const { error } = await supabase.rpc('delete_my_account');
      if (error) {
        return { ok: false, error: mapSupabaseAuthError(error.message) };
      }
      authGenRef.current += 1;
      pendingSyncUserRef.current = null;
      await db.clearAllLocalData();
      await supabase.auth.signOut().catch(() => {});
      setSession(null);
      setSyncState('idle');
      setLastSyncedAt(null);
      return { ok: true };
    } catch {
      return { ok: false, error: 'auth.generic_error' };
    }
  }, [session]);

  const syncNow = useCallback(async (): Promise<SyncResult | null> => {
    if (!session?.user?.id) return null;
    return syncNowForUser(session.user.id);
  }, [session, syncNowForUser]);

  const value = useMemo<AuthContextType>(
    () => ({
      user: session?.user ?? null,
      session,
      loading,
      isConfigured: isSupabaseConfigured,
      syncState,
      lastSyncedAt,
      syncError,
      signInWithEmail,
      signUpWithEmail,
      signInWithOAuth,
      sendPasswordReset,
      signOut,
      deleteAccountAndData,
      syncNow,
    }),
    [
      session,
      loading,
      syncState,
      lastSyncedAt,
      syncError,
      signInWithEmail,
      signUpWithEmail,
      signInWithOAuth,
      sendPasswordReset,
      signOut,
      deleteAccountAndData,
      syncNow,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
