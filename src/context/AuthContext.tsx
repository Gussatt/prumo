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
  claimAuthRedirectUrl,
  isRecoveryRedirectUrl,
  parseAuthRedirectUrl,
} from '../utils/authRecovery';
import {
  AUTH_RATE_LIMIT_STORAGE_KEY,
  SIGNUP_RATE_LIMIT_STORAGE_KEY,
  getSharedAuthRateLimiter,
  isValidRecoveryCode,
  mapSupabaseAuthErrorCode,
  normalizeEmail,
  normalizeRecoveryCode,
  validateEmail,
  validatePassword,
} from '../utils/authValidation';

export type SyncState = 'idle' | 'syncing' | 'synced' | 'error';

// Capture initial web URL synchronously at module load before Supabase's async
// URL session detector strips `window.location.hash` / `window.location.search`.
const INITIAL_WEB_RECOVERY =
  Platform.OS === 'web' && typeof window !== 'undefined'
    ? isRecoveryRedirectUrl(window.location.href) ||
      isRecoveryRedirectUrl(window.location.hash)
    : false;

function hasLiveWebRecoveryUrl(): boolean {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return false;
  return (
    isRecoveryRedirectUrl(window.location.href) ||
    isRecoveryRedirectUrl(window.location.hash)
  );
}

export interface AuthActionResult {
  ok: boolean;
  error?: string;
  needsEmailVerification?: boolean;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  loading: boolean;
  isConfigured: boolean;
  isPasswordRecovery: boolean;
  syncState: SyncState;
  lastSyncedAt: string | null;
  syncError: string | null;
  signInWithEmail: (email: string, password: string) => Promise<AuthActionResult>;
  signUpWithEmail: (email: string, password: string, fullName?: string) => Promise<AuthActionResult>;
  signInWithOAuth: (provider: 'google' | 'apple') => Promise<AuthActionResult>;
  sendPasswordReset: (email: string) => Promise<AuthActionResult>;
  verifyRecoveryCode: (email: string, code: string) => Promise<AuthActionResult>;
  resendConfirmationEmail: (email: string) => Promise<AuthActionResult>;
  updatePassword: (newPassword: string) => Promise<AuthActionResult>;
  dismissPasswordRecovery: () => void;
  signOut: () => Promise<void>;
  deleteAccountAndData: () => Promise<AuthActionResult>;
  syncNow: () => Promise<SyncResult | null>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [sessionLoading, setSessionLoading] = useState<boolean>(() => Boolean(supabase));
  const [redirectLoading, setRedirectLoading] = useState<boolean>(false);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState<boolean>(false);
  const [syncState, setSyncState] = useState<SyncState>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const rateLimiter = useRef(getSharedAuthRateLimiter(AUTH_RATE_LIMIT_STORAGE_KEY));
  const signupRateLimiter = useRef(getSharedAuthRateLimiter(SIGNUP_RATE_LIMIT_STORAGE_KEY));
  const isSyncingRef = useRef(false);
  const authGenRef = useRef(0);
  const pendingSyncUserRef = useRef<string | null>(null);
  const processedUrlsRef = useRef<Set<string>>(new Set());
  const activeRedirectsRef = useRef(0);
  const pendingWebRecoveryRef = useRef<boolean>(
    INITIAL_WEB_RECOVERY || hasLiveWebRecoveryUrl()
  );

  const loading = sessionLoading || redirectLoading;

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

    const client = supabase;
    let mounted = true;

    const handleNativeRedirectUrl = async (rawUrl: string | null | undefined): Promise<void> => {
      if (!rawUrl || !claimAuthRedirectUrl(processedUrlsRef.current, rawUrl)) {
        return;
      }

      const parsed = parseAuthRedirectUrl(rawUrl);
      if (parsed.error || parsed.errorDescription) {
        return;
      }

      const hasSessionPair = Boolean(parsed.accessToken && parsed.refreshToken);
      const hasPkceCode = Boolean(parsed.code);
      if (!hasSessionPair && !hasPkceCode) {
        return;
      }

      activeRedirectsRef.current += 1;
      if (mounted) {
        setRedirectLoading(true);
      }

      try {
        if (parsed.accessToken && parsed.refreshToken) {
          const { data, error } = await client.auth.setSession({
            access_token: parsed.accessToken,
            refresh_token: parsed.refreshToken,
          });
          if (!error && data.session && mounted) {
            setSession(data.session);
            if (parsed.isRecovery) {
              setIsPasswordRecovery(true);
            }
          }
        } else if (parsed.code) {
          const { data, error } = await client.auth.exchangeCodeForSession(
            parsed.code,
            parsed.flowId ? { flowId: parsed.flowId } : undefined
          );
          if (!error && data.session && mounted) {
            setSession(data.session);
            if (parsed.isRecovery) {
              setIsPasswordRecovery(true);
            }
          }
        }
      } catch {
        // Ignore malformed/expired deep-link token exchange errors; UI stays safe
      } finally {
        activeRedirectsRef.current = Math.max(0, activeRedirectsRef.current - 1);
        if (mounted && activeRedirectsRef.current === 0) {
          setRedirectLoading(false);
        }
      }
    };

    const { data: listener } = client.auth.onAuthStateChange((event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);

      if (event === 'PASSWORD_RECOVERY') {
        pendingWebRecoveryRef.current = false;
        setIsPasswordRecovery(true);
      } else if (nextSession && (pendingWebRecoveryRef.current || hasLiveWebRecoveryUrl())) {
        pendingWebRecoveryRef.current = false;
        setIsPasswordRecovery(true);
      } else if (!nextSession) {
        setIsPasswordRecovery(false);
      }

      if (nextSession?.user?.id) {
        void syncNowForUser(nextSession.user.id);
      } else {
        authGenRef.current += 1;
        pendingSyncUserRef.current = null;
        setSyncState('idle');
        setSyncError(null);
      }
    });

    const sessionPromise = client.auth
      .getSession()
      .then(({ data }) => {
        if (!mounted) return;
        setSession(data.session ?? null);
        if (data.session && (pendingWebRecoveryRef.current || hasLiveWebRecoveryUrl())) {
          pendingWebRecoveryRef.current = false;
          setIsPasswordRecovery(true);
        }
        if (data.session?.user?.id) {
          void syncNowForUser(data.session.user.id);
        }
      })
      .catch(() => {});

    const initialUrlPromise =
      Platform.OS !== 'web'
        ? Linking.getInitialURL()
            .then((initialUrl) => handleNativeRedirectUrl(initialUrl))
            .catch(() => {})
        : Promise.resolve();

    void Promise.all([sessionPromise, initialUrlPromise]).finally(() => {
      if (mounted) {
        setSessionLoading(false);
      }
    });

    const urlSubscription =
      Platform.OS !== 'web'
        ? Linking.addEventListener('url', ({ url }) => {
            void handleNativeRedirectUrl(url);
          })
        : null;

    return () => {
      mounted = false;
      listener.subscription.unsubscribe();
      urlSubscription?.remove();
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

      try {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) {
          const mapped = mapSupabaseAuthErrorCode(error.message, 'signin');
          if (
            mapped === 'auth.email_not_confirmed' ||
            mapped === 'auth.rate_limited' ||
            mapped === 'auth.account_restricted' ||
            mapped === 'auth.network_error'
          ) {
            return { ok: false, error: mapped };
          }
          const lockSecs = rateLimiter.current.recordFailure();
          if (lockSecs > 0) {
            return { ok: false, error: `rate_limit:${lockSecs}` };
          }
          // Generic error message prevents user account enumeration
          return { ok: false, error: 'auth.invalid_credentials' };
        }
      } catch {
        return { ok: false, error: 'auth.network_error' };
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
            ? `${window.location.origin}/auth/callback`
            : undefined
          : ExpoLinking.createURL('auth/login');
      try {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: redirectTo,
            data: fullName?.trim() ? { full_name: fullName.trim() } : undefined,
          },
        });

        if (error) {
          const mapped = mapSupabaseAuthErrorCode(error.message, 'signup');
          if (mapped === 'auth.network_error') {
            return { ok: false, error: mapped };
          }
          const lockSecs = signupRateLimiter.current.recordFailure();
          if (lockSecs > 0) {
            return { ok: false, error: `rate_limit:${lockSecs}` };
          }
          return { ok: false, error: mapped };
        }

        signupRateLimiter.current.recordSuccess();
        const needsEmailVerification = !data.session;
        return { ok: true, needsEmailVerification };
      } catch {
        return { ok: false, error: 'auth.network_error' };
      }
    },
    []
  );

  const signInWithOAuth = useCallback(
    async (provider: 'google' | 'apple'): Promise<AuthActionResult> => {
      if (!supabase) return { ok: false, error: 'auth.not_configured' };

      const redirectTo =
        Platform.OS === 'web'
          ? typeof window !== 'undefined'
            ? `${window.location.origin}/auth/callback`
            : undefined
          : ExpoLinking.createURL('auth/callback');

      try {
        const { data, error } = await supabase.auth.signInWithOAuth({
          provider,
          options: {
            redirectTo,
            skipBrowserRedirect: Platform.OS !== 'web',
          },
        });

        if (error) {
          return { ok: false, error: mapSupabaseAuthErrorCode(error.message, 'signin') };
        }

        if (Platform.OS !== 'web' && data?.url) {
          await Linking.openURL(data.url);
        }

        return { ok: true };
      } catch {
        return { ok: false, error: 'auth.network_error' };
      }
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
          ? `${window.location.origin}/auth/callback?type=recovery`
          : undefined
        : ExpoLinking.createURL('auth/callback', { queryParams: { type: 'recovery' } });
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
      if (error) {
        return { ok: false, error: mapSupabaseAuthErrorCode(error.message, 'recovery') };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'auth.network_error' };
    }
  }, []);

  const verifyRecoveryCode = useCallback(
    async (rawEmail: string, rawCode: string): Promise<AuthActionResult> => {
      if (!supabase) return { ok: false, error: 'auth.not_configured' };
      const email = normalizeEmail(rawEmail);
      if (!validateEmail(email)) {
        return { ok: false, error: 'auth.invalid_email' };
      }
      if (!isValidRecoveryCode(rawCode)) {
        return { ok: false, error: 'auth.invalid_or_expired_code' };
      }
      const token = normalizeRecoveryCode(rawCode);
      try {
        const { data, error } = await supabase.auth.verifyOtp({
          email,
          token,
          type: 'recovery',
        });
        if (error) {
          return { ok: false, error: mapSupabaseAuthErrorCode(error.message, 'otp') };
        }
        rateLimiter.current.recordSuccess();
        if (data.session) {
          setSession(data.session);
        }
        setIsPasswordRecovery(true);
        return { ok: true };
      } catch {
        return { ok: false, error: 'auth.network_error' };
      }
    },
    []
  );

  const resendConfirmationEmail = useCallback(async (rawEmail: string): Promise<AuthActionResult> => {
    if (!supabase) return { ok: false, error: 'auth.not_configured' };
    const email = normalizeEmail(rawEmail);
    if (!validateEmail(email)) {
      return { ok: false, error: 'auth.invalid_email' };
    }
    const emailRedirectTo =
      Platform.OS === 'web'
        ? typeof window !== 'undefined'
          ? `${window.location.origin}/auth/callback`
          : undefined
        : ExpoLinking.createURL('auth/login');
    try {
      const { error } = await supabase.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo },
      });
      if (error) {
        return { ok: false, error: mapSupabaseAuthErrorCode(error.message, 'signup') };
      }
      return { ok: true };
    } catch {
      return { ok: false, error: 'auth.network_error' };
    }
  }, []);

  const updatePassword = useCallback(async (newPassword: string): Promise<AuthActionResult> => {
    if (!supabase) return { ok: false, error: 'auth.not_configured' };
    if (!validatePassword(newPassword).valid) {
      return { ok: false, error: 'auth.weak_password' };
    }

    try {
      const { error } = await supabase.auth.updateUser({ password: newPassword });
      if (error) {
        return { ok: false, error: mapSupabaseAuthErrorCode(error.message, 'update') };
      }
    } catch {
      return { ok: false, error: 'auth.network_error' };
    }

    rateLimiter.current.recordSuccess();
    pendingWebRecoveryRef.current = false;
    setIsPasswordRecovery(false);
    return { ok: true };
  }, []);

  const dismissPasswordRecovery = useCallback(() => {
    pendingWebRecoveryRef.current = false;
    setIsPasswordRecovery(false);
  }, []);

  const signOut = useCallback(async () => {
    authGenRef.current += 1;
    pendingSyncUserRef.current = null;
    pendingWebRecoveryRef.current = false;
    setIsPasswordRecovery(false);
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
        return { ok: false, error: mapSupabaseAuthErrorCode(error.message) };
      }
      authGenRef.current += 1;
      pendingSyncUserRef.current = null;
      pendingWebRecoveryRef.current = false;
      setIsPasswordRecovery(false);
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
      isPasswordRecovery,
      syncState,
      lastSyncedAt,
      syncError,
      signInWithEmail,
      signUpWithEmail,
      signInWithOAuth,
      sendPasswordReset,
      verifyRecoveryCode,
      resendConfirmationEmail,
      updatePassword,
      dismissPasswordRecovery,
      signOut,
      deleteAccountAndData,
      syncNow,
    }),
    [
      session,
      loading,
      isPasswordRecovery,
      syncState,
      lastSyncedAt,
      syncError,
      signInWithEmail,
      signUpWithEmail,
      signInWithOAuth,
      sendPasswordReset,
      verifyRecoveryCode,
      resendConfirmationEmail,
      updatePassword,
      dismissPasswordRecovery,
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
