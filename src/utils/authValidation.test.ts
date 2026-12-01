import { describe, it, expect } from 'vitest';
import {
  validateEmail,
  normalizeEmail,
  validatePassword,
  AuthRateLimiter,
} from './authValidation';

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
});
