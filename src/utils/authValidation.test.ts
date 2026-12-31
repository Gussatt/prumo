import { describe, it, expect } from 'vitest';
import {
  validateEmail,
  normalizeEmail,
  validatePassword,
  normalizeRecoveryCode,
  isValidRecoveryCode,
  mapSupabaseAuthErrorCode,
  AuthRateLimiter,
  type RateLimitStorage,
} from './authValidation';

function createMemoryStorage(initial: Record<string, string> = {}): RateLimitStorage & {
  dump: () => Record<string, string>;
} {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

function createAsyncMemoryStorage(initial: Record<string, string> = {}): RateLimitStorage {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value);
    },
    removeItem: async (key) => {
      map.delete(key);
    },
  };
}

describe('authValidation', () => {
  it('validates and normalizes emails strictly', () => {
    expect(normalizeEmail('  User@Example.COM  ')).toBe('user@example.com');
    expect(validateEmail('user@example.com')).toBe(true);
    expect(validateEmail('first.last+tag@sub.domain.co')).toBe(true);
    expect(validateEmail('')).toBe(false);
    expect(validateEmail('not-an-email')).toBe(false);
    expect(validateEmail('user@localhost')).toBe(false);
    expect(validateEmail('user @example.com')).toBe(false);
    expect(validateEmail(`${'a'.repeat(250)}@b.com`)).toBe(false);
  });

  it('enforces strong password rules and computes strength score', () => {
    expect(validatePassword('short').valid).toBe(false);
    expect(validatePassword('alllowercase1').valid).toBe(false);
    expect(validatePassword('ALLUPPERCASE1').valid).toBe(false);
    expect(validatePassword('NoNumbersHere').valid).toBe(false);

    const ok = validatePassword('Secure12');
    expect(ok.valid).toBe(true);
    expect(ok.score).toBe(3);

    const strong = validatePassword('SuperSecure123!');
    expect(strong.valid).toBe(true);
    expect(strong.score).toBe(4);
  });

  it('applies exponential backoff lockout on brute-force login attempts and resets on success', () => {
    const limiter = new AuthRateLimiter(5, 15_000, 300_000);
    let now = 1_000_000;

    // First 4 failures are allowed without lockout
    for (let i = 0; i < 4; i++) {
      expect(limiter.recordFailure(now)).toBe(0);
      expect(limiter.isLocked(now)).toBe(false);
    }

    // 5th failure triggers 15s lockout
    expect(limiter.recordFailure(now)).toBe(15);
    expect(limiter.isLocked(now + 10_000)).toBe(true);
    expect(limiter.isLocked(now + 15_000)).toBe(false);

    // 6th failure triggers 30s lockout, 7th triggers 60s
    now += 20_000;
    expect(limiter.recordFailure(now)).toBe(30);
    now += 35_000;
    expect(limiter.recordFailure(now)).toBe(60);

    // Many consecutive failures cap at 300s (5 minutes)
    for (let i = 0; i < 10; i++) {
      now += 400_000;
      limiter.recordFailure(now);
    }
    expect(limiter.getRemainingLockoutSeconds(now)).toBe(300);

    // Success clears lockout completely
    limiter.recordSuccess();
    expect(limiter.isLocked(now)).toBe(false);
    expect(limiter.getRemainingLockoutSeconds(now)).toBe(0);
  });

  it('persists lockout state across brand-new instances and clears persisted state on recordSuccess()', () => {
    const storage = createMemoryStorage();
    const key = '@prumo_test_rate_limit';
    const startMs = 2_000_000;

    const firstInstance = new AuthRateLimiter({
      maxFreeAttempts: 5,
      baseLockoutMs: 15_000,
      maxLockoutMs: 300_000,
      storageKey: key,
      storage,
    });

    for (let i = 0; i < 4; i++) {
      expect(firstInstance.recordFailure(startMs)).toBe(0);
    }
    expect(firstInstance.recordFailure(startMs)).toBe(15);

    // Simulate reload: brand-new AuthRateLimiter reading from the same storage key
    const reloadedInstance = new AuthRateLimiter(5, 15_000, 300_000, key, storage);
    expect(reloadedInstance.isLocked(startMs + 5_000)).toBe(true);
    expect(reloadedInstance.getRemainingLockoutSeconds(startMs + 5_000)).toBe(10);

    // Next failure after initial lockout expires must escalate to 30s (preserving failure count = 5)
    expect(reloadedInstance.recordFailure(startMs + 20_000)).toBe(30);

    // Clearing on success removes persisted state so subsequent reloads start fresh
    reloadedInstance.recordSuccess();
    expect(storage.getItem(key)).toBeNull();

    const afterSuccessInstance = new AuthRateLimiter({ storageKey: key, storage });
    expect(afterSuccessInstance.isLocked(startMs + 20_000)).toBe(false);
    expect(afterSuccessInstance.getRemainingLockoutSeconds(startMs + 20_000)).toBe(0);
    expect(afterSuccessInstance.recordFailure(startMs + 20_000)).toBe(0);
  });

  it('hydrates lockout state from async storage backends (React Native AsyncStorage)', async () => {
    const asyncStorage = createAsyncMemoryStorage();
    const key = '@prumo_async_rate_limit';
    const now = 5_000_000;

    const writer = new AuthRateLimiter({ storageKey: key, storage: asyncStorage });
    for (let i = 0; i < 5; i++) {
      writer.recordFailure(now);
    }

    const reader = new AuthRateLimiter({ storageKey: key, storage: null });
    await reader.hydrateFromAsyncStorage(asyncStorage);
    expect(reader.isLocked(now + 3_000)).toBe(true);
    expect(reader.getRemainingLockoutSeconds(now + 3_000)).toBe(12);

    reader.recordSuccess();
    const postClearReader = new AuthRateLimiter({ storageKey: key, storage: null });
    await postClearReader.hydrateFromAsyncStorage(asyncStorage);
    expect(postClearReader.isLocked(now + 3_000)).toBe(false);
  });

  it('memoizes hydrationPromise so cold-boot callers await in-flight AsyncStorage read without racing or overwriting lockouts', async () => {
    const key = '@prumo_cold_boot_race';
    const now = 8_000_000;
    const persisted = JSON.stringify({ failures: 5, lockedUntilMs: now + 30_000 });

    let resolveGetItem!: (val: string | null) => void;
    let getItemCalls = 0;
    const map = new Map<string, string>([[key, persisted]]);

    const slowAsyncStorage: RateLimitStorage = {
      getItem: () => {
        getItemCalls += 1;
        return new Promise<string | null>((resolve) => {
          resolveGetItem = resolve;
        });
      },
      setItem: async (k, v) => {
        map.set(k, v);
      },
      removeItem: async (k) => {
        map.delete(k);
      },
    };

    const limiter = new AuthRateLimiter({ storageKey: key, storage: slowAsyncStorage });
    // Before hydration resolves, synchronous state has not yet seen the persisted lockout
    expect(limiter.getRemainingLockoutSeconds(now + 5_000)).toBe(0);

    // Multiple callers awaiting hydrateFromAsyncStorage share the exact same memoized promise
    const p1 = limiter.hydrateFromAsyncStorage();
    const p2 = limiter.hydrateFromAsyncStorage();
    expect(p1).toBe(p2);
    expect(getItemCalls).toBe(1);

    let checkResultAfterHydration = 0;
    const simulatedColdBootSignIn = (async () => {
      await limiter.hydrateFromAsyncStorage();
      checkResultAfterHydration = limiter.getRemainingLockoutSeconds(now + 5_000);
    })();

    resolveGetItem(persisted);
    await simulatedColdBootSignIn;

    expect(checkResultAfterHydration).toBe(25);
    expect(getItemCalls).toBe(1);
    expect(map.get(key)).toBe(persisted);
  });

  it('ignores corrupted or malformed storage payloads safely', () => {
    const key = '@prumo_corrupt_rate_limit';
    const corruptedPayloads = [
      '{not-valid-json',
      'null',
      '42',
      JSON.stringify({ failures: 'five', lockedUntilMs: 9999999 }),
      JSON.stringify({ failures: -3, lockedUntilMs: 9999999 }),
      JSON.stringify({ failures: 5, lockedUntilMs: -100 }),
      JSON.stringify({}),
    ];

    for (const bad of corruptedPayloads) {
      const storage = createMemoryStorage({ [key]: bad });
      const limiter = new AuthRateLimiter({ storageKey: key, storage });
      expect(limiter.isLocked(1_000_000)).toBe(false);
      expect(limiter.getRemainingLockoutSeconds(1_000_000)).toBe(0);
      expect(limiter.recordFailure(1_000_000)).toBe(0);
    }
  });
});

describe('recovery code helpers', () => {
  it('normalizes formatted recovery codes and caps at 8 digits', () => {
    expect(normalizeRecoveryCode('123 456')).toBe('123456');
    expect(normalizeRecoveryCode('12-34-56')).toBe('123456');
    expect(normalizeRecoveryCode('abc 1234567890')).toBe('12345678');
    expect(normalizeRecoveryCode('')).toBe('');
  });

  it('accepts 6 to 8 digit codes and rejects shorter or empty inputs', () => {
    expect(isValidRecoveryCode('123456')).toBe(true);
    expect(isValidRecoveryCode('123 456')).toBe(true);
    expect(isValidRecoveryCode('12345678')).toBe(true);
    expect(isValidRecoveryCode('12345')).toBe(false);
    expect(isValidRecoveryCode('abcdef')).toBe(false);
    expect(isValidRecoveryCode('')).toBe(false);
  });
});

describe('mapSupabaseAuthErrorCode', () => {
  it('maps actionable Supabase error messages cleanly', () => {
    expect(mapSupabaseAuthErrorCode('Email rate limit exceeded')).toBe('auth.rate_limited');
    expect(mapSupabaseAuthErrorCode('over_email_send_rate_limit')).toBe('auth.rate_limited');
    expect(mapSupabaseAuthErrorCode('For security purposes, you can only request this after 42 seconds.')).toBe('auth.rate_limited');
    expect(mapSupabaseAuthErrorCode('Email not confirmed')).toBe('auth.email_not_confirmed');
    expect(mapSupabaseAuthErrorCode('User is banned')).toBe('auth.account_restricted');
    expect(mapSupabaseAuthErrorCode('Account disabled by administrator')).toBe('auth.account_restricted');
    expect(mapSupabaseAuthErrorCode('User already registered')).toBe('auth.email_already_registered');
    expect(mapSupabaseAuthErrorCode('Token has expired or is invalid')).toBe('auth.invalid_or_expired_code');
    expect(mapSupabaseAuthErrorCode('OTP expired')).toBe('auth.invalid_or_expired_code');
    expect(mapSupabaseAuthErrorCode('Invalid login credentials')).toBe('auth.invalid_credentials');
    expect(mapSupabaseAuthErrorCode('Unable to validate email address: invalid format')).toBe('auth.invalid_email');
    expect(mapSupabaseAuthErrorCode('New password should be different from the old password.')).toBe('auth.same_password');
    expect(mapSupabaseAuthErrorCode('Password should be at least 8 characters.')).toBe('auth.weak_password');
    expect(mapSupabaseAuthErrorCode('Failed to fetch')).toBe('auth.network_error');
    expect(mapSupabaseAuthErrorCode('Network request failed')).toBe('auth.network_error');
  });

  it('falls back to auth.generic_error for empty or unknown errors', () => {
    expect(mapSupabaseAuthErrorCode(undefined)).toBe('auth.generic_error');
    expect(mapSupabaseAuthErrorCode(null)).toBe('auth.generic_error');
    expect(mapSupabaseAuthErrorCode('   ')).toBe('auth.generic_error');
    expect(mapSupabaseAuthErrorCode('Something completely unexpected')).toBe('auth.generic_error');
  });
});
