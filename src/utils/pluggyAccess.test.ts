import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLUGGY_OWNER_EMAILS,
  isPluggyPassportOwner,
  resolvePluggyOwnerEmails,
} from './pluggyAccess';

describe('pluggyAccess', () => {
  it('defaults allowlist to the single owner email', () => {
    expect(resolvePluggyOwnerEmails('')).toEqual([...DEFAULT_PLUGGY_OWNER_EMAILS]);
    expect(resolvePluggyOwnerEmails('   ')).toEqual([...DEFAULT_PLUGGY_OWNER_EMAILS]);
  });

  it('allows the owner email case-insensitively with whitespace trimming', () => {
    expect(isPluggyPassportOwner({ email: 'gustavoasaturnino@gmail.com' }, '')).toBe(true);
    expect(isPluggyPassportOwner({ email: '  GustavoASaturnino@Gmail.COM  ' }, '')).toBe(true);
  });

  it('denies null, undefined, empty, malformed, and other user emails', () => {
    expect(isPluggyPassportOwner(null, '')).toBe(false);
    expect(isPluggyPassportOwner(undefined, '')).toBe(false);
    expect(isPluggyPassportOwner({}, '')).toBe(false);
    expect(isPluggyPassportOwner({ email: '' }, '')).toBe(false);
    expect(isPluggyPassportOwner({ email: 'other@example.com' }, '')).toBe(false);
    expect(isPluggyPassportOwner({ email: 'gustavoasaturnino@gmail.com.evil.com' }, '')).toBe(false);
    expect(isPluggyPassportOwner({ email: 'not-an-email' }, '')).toBe(false);
  });

  it('supports comma-separated EXPO_PUBLIC_PLUGGY_OWNER_EMAILS override', () => {
    const custom = 'Owner1@Example.com, owner2@example.com , invalid';
    expect(resolvePluggyOwnerEmails(custom)).toEqual(['owner1@example.com', 'owner2@example.com']);
    expect(isPluggyPassportOwner({ email: 'owner1@example.com' }, custom)).toBe(true);
    expect(isPluggyPassportOwner({ email: 'owner2@example.com' }, custom)).toBe(true);
    expect(isPluggyPassportOwner({ email: 'gustavoasaturnino@gmail.com' }, custom)).toBe(false);
  });
});
