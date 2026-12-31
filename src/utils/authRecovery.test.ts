import { describe, expect, it } from 'vitest';
import {
  claimAuthRedirectUrl,
  getAuthRedirectDedupKey,
  isAuthCallbackUrl,
  isRecoveryRedirectUrl,
  parseAuthRedirectUrl,
} from './authRecovery';

describe('authRecovery URL helpers', () => {
  it('parses implicit hash tokens with type=recovery on prumo://auth/login', () => {
    const url =
      'prumo://auth/login#access_token=eyJhbGciOiJIUzI1NiJ9&refresh_token=refresh_xyz&expires_in=3600&token_type=bearer&type=recovery';
    const parsed = parseAuthRedirectUrl(url);

    expect(parsed).toEqual({
      accessToken: 'eyJhbGciOiJIUzI1NiJ9',
      refreshToken: 'refresh_xyz',
      code: null,
      flowId: null,
      type: 'recovery',
      error: null,
      errorCode: null,
      errorDescription: null,
      routePath: '/auth/login',
      isAuthCallback: true,
      isRecovery: true,
    });
    expect(isAuthCallbackUrl(url)).toBe(true);
    expect(isRecoveryRedirectUrl(url)).toBe(true);
  });

  it('parses implicit hash tokens on HTTPS web origin and relative window.location.hash', () => {
    const webUrl =
      'https://prumo-three-ashy.vercel.app/#access_token=web_access&refresh_token=web_refresh&type=recovery';
    const parsedWeb = parseAuthRedirectUrl(webUrl);
    expect(parsedWeb.accessToken).toBe('web_access');
    expect(parsedWeb.refreshToken).toBe('web_refresh');
    expect(parsedWeb.type).toBe('recovery');
    expect(parsedWeb.isAuthCallback).toBe(true);
    expect(parsedWeb.isRecovery).toBe(true);

    const hashOnly = '#access_token=hash_access&refresh_token=hash_refresh&type=recovery';
    const parsedHash = parseAuthRedirectUrl(hashOnly);
    expect(parsedHash.accessToken).toBe('hash_access');
    expect(parsedHash.refreshToken).toBe('hash_refresh');
    expect(parsedHash.isRecovery).toBe(true);
  });

  it('parses PKCE authorization code with type=recovery across prumo://auth/callback and HTTPS', () => {
    const nativePkce =
      'prumo://auth/callback?code=pkce-uuid-1234&sb_flow_id=flow-abc&type=recovery';
    const parsedNative = parseAuthRedirectUrl(nativePkce);

    expect(parsedNative).toEqual({
      accessToken: null,
      refreshToken: null,
      code: 'pkce-uuid-1234',
      flowId: 'flow-abc',
      type: 'recovery',
      error: null,
      errorCode: null,
      errorDescription: null,
      routePath: '/auth/callback',
      isAuthCallback: true,
      isRecovery: true,
    });

    const tripleSlashPkce = 'prumo:///auth/callback?code=pkce-triple-5678';
    const parsedTriple = parseAuthRedirectUrl(tripleSlashPkce);
    expect(parsedTriple.code).toBe('pkce-triple-5678');
    expect(parsedTriple.routePath).toBe('/auth/callback');
    expect(parsedTriple.isAuthCallback).toBe(true);
    expect(parsedTriple.isRecovery).toBe(false);

    const webPkce = 'https://prumo-three-ashy.vercel.app/auth/callback?code=web-code-999&type=recovery';
    const parsedWeb = parseAuthRedirectUrl(webPkce);
    expect(parsedWeb.code).toBe('web-code-999');
    expect(parsedWeb.routePath).toBe('/auth/callback');
    expect(parsedWeb.isAuthCallback).toBe(true);
    expect(parsedWeb.isRecovery).toBe(true);
  });

  it('distinguishes type=signup email verification callbacks from password recovery', () => {
    const signupHash =
      'prumo://auth/login#access_token=signup_tok&refresh_token=signup_ref&type=signup';
    const parsedHash = parseAuthRedirectUrl(signupHash);
    expect(parsedHash.accessToken).toBe('signup_tok');
    expect(parsedHash.refreshToken).toBe('signup_ref');
    expect(parsedHash.type).toBe('signup');
    expect(parsedHash.isAuthCallback).toBe(true);
    expect(parsedHash.isRecovery).toBe(false);
    expect(isRecoveryRedirectUrl(signupHash)).toBe(false);

    const signupPkce = 'prumo://auth/login?code=signup_code_42&type=signup';
    const parsedPkce = parseAuthRedirectUrl(signupPkce);
    expect(parsedPkce.code).toBe('signup_code_42');
    expect(parsedPkce.type).toBe('signup');
    expect(parsedPkce.isAuthCallback).toBe(true);
    expect(parsedPkce.isRecovery).toBe(false);
  });

  it('extracts errorDescription and prevents recovery mode when redirect carries an auth error', () => {
    const expiredUrl =
      'prumo://auth/login#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired&type=recovery';
    const parsed = parseAuthRedirectUrl(expiredUrl);

    expect(parsed.error).toBe('access_denied');
    expect(parsed.errorCode).toBe('otp_expired');
    expect(parsed.errorDescription).toBe('Email link is invalid or has expired');
    expect(parsed.isAuthCallback).toBe(true);
    expect(parsed.isRecovery).toBe(false);
  });

  it('safely handles null, empty, plain navigation, disallowed schemes, and malformed URLs', () => {
    const invalidInputs: Array<string | null | undefined> = [
      null,
      undefined,
      '',
      '   ',
      '://not-a-valid-url',
      'https://bad url with spaces.example.com/#access_token=a&refresh_token=b',
      'javascript:alert(1)#access_token=a&refresh_token=b&type=recovery',
      'mailto:user@example.com',
    ];

    for (const input of invalidInputs) {
      const parsed = parseAuthRedirectUrl(input);
      expect(parsed.isAuthCallback).toBe(false);
      expect(parsed.isRecovery).toBe(false);
      expect(parsed.accessToken).toBeNull();
      expect(parsed.code).toBeNull();
    }

    // Plain login screen route without tokens or code is not an auth token callback
    const plainLogin = parseAuthRedirectUrl('prumo://auth/login');
    expect(plainLogin.routePath).toBe('/auth/login');
    expect(plainLogin.isAuthCallback).toBe(false);
    expect(plainLogin.isRecovery).toBe(false);

    // Dedicated /auth/callback route is recognized even without params
    const bareCallback = parseAuthRedirectUrl('prumo://auth/callback');
    expect(bareCallback.routePath).toBe('/auth/callback');
    expect(bareCallback.isAuthCallback).toBe(true);
    expect(bareCallback.isRecovery).toBe(false);
  });

  it('deduplicates repeated deep-link deliveries including slash variants for single-use PKCE codes and tokens', () => {
    const seen = new Set<string>();

    expect(claimAuthRedirectUrl(seen, null)).toBe(false);
    expect(claimAuthRedirectUrl(seen, 'prumo://auth/login')).toBe(false);

    const pkceDoubleSlash = 'prumo://auth/callback?code=one-time-code-abc&type=recovery';
    const pkceTripleSlash = 'prumo:///auth/callback?code=one-time-code-abc&type=recovery';

    expect(getAuthRedirectDedupKey(pkceDoubleSlash)).toBe('code:one-time-code-abc');
    expect(claimAuthRedirectUrl(seen, pkceDoubleSlash)).toBe(true);
    expect(claimAuthRedirectUrl(seen, pkceDoubleSlash)).toBe(false);
    expect(claimAuthRedirectUrl(seen, pkceTripleSlash)).toBe(false);

    // A fresh recovery link later in the same session has a distinct code/token and succeeds
    const secondRecovery =
      'prumo://auth/login#access_token=fresh_tok&refresh_token=fresh_ref&type=recovery';
    expect(claimAuthRedirectUrl(seen, secondRecovery)).toBe(true);
    expect(claimAuthRedirectUrl(seen, secondRecovery)).toBe(false);
  });

  it('recognizes web /auth/callback recovery redirects with PKCE codes', () => {
    const parsed = parseAuthRedirectUrl(
      'https://prumo-three-ashy.vercel.app/auth/callback?type=recovery&code=pkce_123'
    );
    expect(parsed.routePath).toBe('/auth/callback');
    expect(parsed.isAuthCallback).toBe(true);
    expect(parsed.isRecovery).toBe(true);
    expect(parsed.code).toBe('pkce_123');
    expect(parsed.type).toBe('recovery');

    const loginRecovery = parseAuthRedirectUrl(
      'https://prumo-three-ashy.vercel.app/auth/login?type=recovery'
    );
    expect(loginRecovery.routePath).toBe('/auth/login');
    expect(loginRecovery.isRecovery).toBe(true);
  });
});
