export interface PasswordCheck {
  valid: boolean;
  score: 0 | 1 | 2 | 3 | 4;
  hasMinLength: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
}

export interface RateLimitStorage {
  getItem(key: string): string | null | Promise<string | null>;
  setItem(key: string, value: string): void | Promise<void>;
  removeItem(key: string): void | Promise<void>;
}

export interface AuthRateLimiterOptions {
  maxFreeAttempts?: number;
  baseLockoutMs?: number;
  maxLockoutMs?: number;
  storageKey?: string;
  storage?: RateLimitStorage | null;
}

interface PersistedLockoutState {
  failures: number;
  lockedUntilMs: number;
}

export const AUTH_RATE_LIMIT_STORAGE_KEY = '@prumo_auth_rate_limit';
export const SIGNUP_RATE_LIMIT_STORAGE_KEY = '@prumo_signup_rate_limit';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  if (email.length === 0 || email.length > 254) return false;
  return EMAIL_REGEX.test(email);
}

/**
 * Evaluate password strength against security best practices:
 * - Minimum 8 characters (required)
 * - At least one uppercase, one lowercase, and one digit (required)
 * - Optional symbol or 12+ chars boosts score to 4
 */
export function validatePassword(password: string): PasswordCheck {
  const hasMinLength = password.length >= 8;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasNumber = /[0-9]/.test(password);
  const hasSymbol = /[^A-Za-z0-9]/.test(password);

  let score = 0;
  if (hasMinLength) score += 1;
  if (hasUpper && hasLower) score += 1;
  if (hasNumber) score += 1;
  if (hasSymbol || password.length >= 12) score += 1;

  const valid = hasMinLength && hasUpper && hasLower && hasNumber;

  return {
    valid,
    score: Math.min(4, score) as 0 | 1 | 2 | 3 | 4,
    hasMinLength,
    hasUpper,
    hasLower,
    hasNumber,
    hasSymbol,
  };
}

export type AuthErrorContext = 'signin' | 'signup' | 'recovery' | 'otp' | 'update';

/**
 * Strips spaces/hyphens and non-digits from a recovery/OTP code and caps length at 8.
 */
export function normalizeRecoveryCode(raw: string): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\D+/g, '').slice(0, 8);
}

/**
 * Accepts 6-8 digit numeric OTP codes so both current 6-digit and legacy 8-digit
 * Supabase recovery tokens work seamlessly.
 */
export function isValidRecoveryCode(raw: string): boolean {
  const digits = normalizeRecoveryCode(raw);
  return digits.length >= 6 && digits.length <= 8;
}

/**
 * Maps Supabase Auth error messages into Prumo translation keys with actionable
 * error differentiation (unconfirmed email, restricted account, expired OTP,
 * duplicate signup, rate limiting, and network/offline failures).
 */
export function mapSupabaseAuthErrorCode(
  message?: string | null,
  _context?: AuthErrorContext
): string {
  if (!message || typeof message !== 'string') return 'auth.generic_error';
  const msg = message.trim();
  if (!msg) return 'auth.generic_error';

  if (/rate.?limit|too many requests|for security purposes.*seconds|over_email_send_rate_limit/i.test(msg)) {
    return 'auth.rate_limited';
  }
  if (/email.*not.*confirm|confirm.*email.*before/i.test(msg)) {
    return 'auth.email_not_confirmed';
  }
  if (/user.*(banned|disabled|suspended)|account.*(banned|disabled|restricted|suspended)/i.test(msg)) {
    return 'auth.account_restricted';
  }
  if (/already.*(registered|exists)|user_already_exists|email.*already/i.test(msg)) {
    return 'auth.email_already_registered';
  }
  if (/token.*(expired|invalid)|otp.*(expired|invalid)|invalid.*(token|otp)|expired.*link/i.test(msg)) {
    return 'auth.invalid_or_expired_code';
  }
  if (/invalid login|invalid credentials/i.test(msg)) {
    return 'auth.invalid_credentials';
  }
  if (/invalid email|unable to validate email/i.test(msg)) {
    return 'auth.invalid_email';
  }
  if (/same.*password|different.*old password/i.test(msg)) {
    return 'auth.same_password';
  }
  if (/password.*(weak|short|character|length|least)/i.test(msg)) {
    return 'auth.weak_password';
  }
  if (/network|failed to fetch|fetch failed|offline|timeout|timed out|load failed/i.test(msg)) {
    return 'auth.network_error';
  }
  return 'auth.generic_error';
}

function getDefaultWebStorage(): RateLimitStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const ls = window.localStorage;
      if (
        typeof ls.getItem === 'function' &&
        typeof ls.setItem === 'function' &&
        typeof ls.removeItem === 'function'
      ) {
        return ls;
      }
    }
    const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    if (desc && 'value' in desc && desc.value) {
      const ls = desc.value as RateLimitStorage;
      if (
        typeof ls.getItem === 'function' &&
        typeof ls.setItem === 'function' &&
        typeof ls.removeItem === 'function'
      ) {
        return ls;
      }
    }
  } catch {
    // Ignore SecurityError in sandboxed contexts
  }
  return null;
}

function parsePersistedState(raw: string | null): PersistedLockoutState | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Record<string, unknown>;
    const { failures, lockedUntilMs } = candidate;
    if (
      typeof failures !== 'number' ||
      !Number.isFinite(failures) ||
      failures < 0 ||
      typeof lockedUntilMs !== 'number' ||
      !Number.isFinite(lockedUntilMs) ||
      lockedUntilMs < 0
    ) {
      return null;
    }
    return {
      failures: Math.floor(failures),
      lockedUntilMs,
    };
  } catch {
    return null;
  }
}

async function loadNativeAsyncStorage(): Promise<RateLimitStorage | null> {
  try {
    const mod = await import('@react-native-async-storage/async-storage');
    const storage = mod?.default ?? mod;
    if (
      storage &&
      typeof storage.getItem === 'function' &&
      typeof storage.setItem === 'function' &&
      typeof storage.removeItem === 'function'
    ) {
      return storage as RateLimitStorage;
    }
  } catch {
    // Unavailable in pure Node environments without RN AsyncStorage
  }
  return null;
}

/**
 * Client-side exponential backoff rate limiter to protect against rapid brute-force attempts
 * in addition to Supabase server-side rate limits.
 *
 * Supports optional persistence across Web reloads (`localStorage`) and React Native restarts
 * (`AsyncStorage` via `hydrateFromAsyncStorage()`).
 */
export class AuthRateLimiter {
  private failures = 0;
  private lockedUntilMs = 0;
  private clearedSinceConstruct = false;
  private readonly maxFreeAttempts: number;
  private readonly baseLockoutMs: number;
  private readonly maxLockoutMs: number;
  private readonly storageKey?: string;
  private storage: RateLimitStorage | null;
  private readonly explicitStorageProvided: boolean;
  private hydrationPromise: Promise<void> | null = null;

  constructor(options?: AuthRateLimiterOptions);
  constructor(
    maxFreeAttempts?: number,
    baseLockoutMs?: number,
    maxLockoutMs?: number,
    storageKey?: string,
    storage?: RateLimitStorage | null
  );
  constructor(
    first?: number | AuthRateLimiterOptions,
    baseLockoutMs = 15_000,
    maxLockoutMs = 300_000,
    storageKey?: string,
    storage?: RateLimitStorage | null
  ) {
    if (typeof first === 'object' && first !== null) {
      this.maxFreeAttempts = first.maxFreeAttempts ?? 5;
      this.baseLockoutMs = first.baseLockoutMs ?? 15_000;
      this.maxLockoutMs = first.maxLockoutMs ?? 300_000;
      this.storageKey = first.storageKey;
      this.explicitStorageProvided = 'storage' in first;
      this.storage = first.storage !== undefined ? first.storage : getDefaultWebStorage();
    } else {
      this.maxFreeAttempts = first ?? 5;
      this.baseLockoutMs = baseLockoutMs;
      this.maxLockoutMs = maxLockoutMs;
      this.storageKey = storageKey;
      this.explicitStorageProvided = storage !== undefined;
      this.storage = storage !== undefined ? storage : getDefaultWebStorage();
    }

    this.restoreSyncIfPossible();
  }

  private restoreSyncIfPossible(): void {
    if (!this.storageKey || !this.storage) return;
    try {
      const result = this.storage.getItem(this.storageKey);
      if (typeof result === 'string' || result === null) {
        const parsed = parsePersistedState(result);
        if (parsed) {
          this.failures = parsed.failures;
          this.lockedUntilMs = parsed.lockedUntilMs;
        }
        this.hydrationPromise = Promise.resolve();
      } else if (result && typeof result.then === 'function') {
        this.hydrationPromise = Promise.resolve(result)
          .then((raw) => {
            if (this.clearedSinceConstruct) return;
            const parsed = parsePersistedState(raw);
            if (parsed) {
              this.failures = Math.max(this.failures, parsed.failures);
              this.lockedUntilMs = Math.max(this.lockedUntilMs, parsed.lockedUntilMs);
            }
          })
          .catch(() => {});
      }
    } catch {
      // Ignore storage read errors
    }
  }

  hydrateFromAsyncStorage(overrideStorage?: RateLimitStorage | null): Promise<void> {
    if (overrideStorage === undefined && this.hydrationPromise !== null) {
      return this.hydrationPromise;
    }
    const run = this.runHydration(overrideStorage);
    this.hydrationPromise = run;
    return run;
  }

  private async runHydration(overrideStorage?: RateLimitStorage | null): Promise<void> {
    if (!this.storageKey) return;
    const backend =
      overrideStorage !== undefined
        ? overrideStorage
        : (this.storage ?? (this.explicitStorageProvided ? null : await loadNativeAsyncStorage()));
    if (!backend) return;
    if (!this.storage) {
      this.storage = backend;
    }
    try {
      const raw = await backend.getItem(this.storageKey);
      if (this.clearedSinceConstruct) return;
      const parsed = parsePersistedState(raw);
      if (parsed) {
        this.failures = Math.max(this.failures, parsed.failures);
        this.lockedUntilMs = Math.max(this.lockedUntilMs, parsed.lockedUntilMs);
      }
    } catch {
      // Ignore storage read errors
    }
  }

  private persistState(): void {
    if (!this.storageKey) return;
    const payload = JSON.stringify({
      failures: this.failures,
      lockedUntilMs: this.lockedUntilMs,
    } satisfies PersistedLockoutState);

    if (this.storage) {
      try {
        const res = this.storage.setItem(this.storageKey, payload);
        if (res && typeof res.catch === 'function') {
          void res.catch(() => {});
        }
      } catch {
        // Ignore quota / storage write errors
      }
      return;
    }

    if (!this.explicitStorageProvided) {
      const key = this.storageKey;
      void loadNativeAsyncStorage().then((nativeStorage) => {
        if (!nativeStorage) return;
        this.storage = nativeStorage;
        if (this.clearedSinceConstruct && this.failures === 0 && this.lockedUntilMs === 0) return;
        return Promise.resolve(nativeStorage.setItem(key, payload)).catch(() => {});
      });
    }
  }

  private clearPersistedState(): void {
    if (!this.storageKey) return;
    if (this.storage) {
      try {
        const res = this.storage.removeItem(this.storageKey);
        if (res && typeof res.catch === 'function') {
          void res.catch(() => {});
        }
      } catch {
        // Ignore storage errors
      }
      return;
    }

    if (!this.explicitStorageProvided) {
      const key = this.storageKey;
      void loadNativeAsyncStorage().then((nativeStorage) => {
        if (!nativeStorage) return;
        this.storage = nativeStorage;
        return Promise.resolve(nativeStorage.removeItem(key)).catch(() => {});
      });
    }
  }

  getRemainingLockoutSeconds(nowMs = Date.now()): number {
    if (nowMs >= this.lockedUntilMs) return 0;
    return Math.ceil((this.lockedUntilMs - nowMs) / 1000);
  }

  isLocked(nowMs = Date.now()): boolean {
    return this.getRemainingLockoutSeconds(nowMs) > 0;
  }

  recordFailure(nowMs = Date.now()): number {
    this.clearedSinceConstruct = false;
    this.failures += 1;
    if (this.failures >= this.maxFreeAttempts) {
      const exponent = this.failures - this.maxFreeAttempts;
      const duration = Math.min(this.maxLockoutMs, this.baseLockoutMs * Math.pow(2, exponent));
      this.lockedUntilMs = nowMs + duration;
    }
    this.persistState();
    return this.getRemainingLockoutSeconds(nowMs);
  }

  recordSuccess(): void {
    this.clearedSinceConstruct = true;
    this.failures = 0;
    this.lockedUntilMs = 0;
    this.clearPersistedState();
  }
}

const sharedLimiters = new Map<string, AuthRateLimiter>();

export function getSharedAuthRateLimiter(
  storageKey: string = AUTH_RATE_LIMIT_STORAGE_KEY
): AuthRateLimiter {
  let limiter = sharedLimiters.get(storageKey);
  if (!limiter) {
    limiter = new AuthRateLimiter({ storageKey });
    sharedLimiters.set(storageKey, limiter);
  }
  return limiter;
}
