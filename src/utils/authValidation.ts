export interface PasswordCheck {
  valid: boolean;
  score: 0 | 1 | 2 | 3 | 4;
  hasMinLength: boolean;
  hasUpper: boolean;
  hasLower: boolean;
  hasNumber: boolean;
  hasSymbol: boolean;
}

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

/**
 * Client-side exponential backoff rate limiter to protect against rapid brute-force attempts
 * in addition to Supabase server-side rate limits.
 */
export class AuthRateLimiter {
  private failures = 0;
  private lockedUntilMs = 0;
  private readonly maxFreeAttempts: number;
  private readonly baseLockoutMs: number;
  private readonly maxLockoutMs: number;

  constructor(maxFreeAttempts = 5, baseLockoutMs = 15_000, maxLockoutMs = 300_000) {
    this.maxFreeAttempts = maxFreeAttempts;
    this.baseLockoutMs = baseLockoutMs;
    this.maxLockoutMs = maxLockoutMs;
  }

  getRemainingLockoutSeconds(nowMs = Date.now()): number {
    if (nowMs >= this.lockedUntilMs) return 0;
    return Math.ceil((this.lockedUntilMs - nowMs) / 1000);
  }

  isLocked(nowMs = Date.now()): boolean {
    return this.getRemainingLockoutSeconds(nowMs) > 0;
  }

  recordFailure(nowMs = Date.now()): number {
    this.failures += 1;
    if (this.failures >= this.maxFreeAttempts) {
      const exponent = this.failures - this.maxFreeAttempts;
      const duration = Math.min(this.maxLockoutMs, this.baseLockoutMs * Math.pow(2, exponent));
      this.lockedUntilMs = nowMs + duration;
    }
    return this.getRemainingLockoutSeconds(nowMs);
  }

  recordSuccess(): void {
    this.failures = 0;
    this.lockedUntilMs = 0;
  }
}
