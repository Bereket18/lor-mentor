import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client } from 'google-auth-library';
import {
  GOOGLE_AUTHORIZATION_ENDPOINT,
  GOOGLE_MAX_IAT_SKEW_MS,
  GOOGLE_PROVIDER_UNAVAILABLE_MESSAGE,
  GoogleIdentityError,
  GoogleOidcClient,
  assertGoogleIdentity,
  buildGoogleAuthorizationUrl,
  isProviderFailure,
  normalizeAllowedDomain,
} from './google-oidc.client';

// Keep the real enum, but replace the network client with a mock.
jest.mock('google-auth-library', () => {
  const actual = jest.requireActual('google-auth-library');
  return { ...actual, OAuth2Client: jest.fn() };
});

const MockOAuth2Client = OAuth2Client as unknown as jest.Mock;

function buildConfig(overrides: Record<string, string> = {}): ConfigService {
  return new ConfigService({
    GOOGLE_CLIENT_ID: 'client-id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'client-secret',
    WEB_PUBLIC_URL: 'https://web.example.com',
    ...overrides,
  });
}

function tokenPayload(overrides: Record<string, unknown> = {}) {
  const nowSeconds = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://accounts.google.com',
    aud: 'client-id.apps.googleusercontent.com',
    sub: 'google-subject-123',
    email: 'Student@Example.com',
    email_verified: true,
    nonce: 'nonce-abc',
    iat: nowSeconds,
    exp: nowSeconds + 3600,
    ...overrides,
  };
}

describe('buildGoogleAuthorizationUrl', () => {
  it('targets the fixed endpoint with the authorization-code parameters', () => {
    const url = new URL(
      buildGoogleAuthorizationUrl({
        clientId: 'cid',
        redirectUri: 'https://web.example.com/auth/google/callback',
        state: 'st',
        nonce: 'nn',
        codeChallenge: 'cc',
      }),
    );

    expect(`${url.origin}${url.pathname}`).toBe(GOOGLE_AUTHORIZATION_ENDPOINT);
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://web.example.com/auth/google/callback',
    );
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe('openid email profile');
    expect(url.searchParams.get('state')).toBe('st');
    expect(url.searchParams.get('nonce')).toBe('nn');
    expect(url.searchParams.get('code_challenge')).toBe('cc');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('online');
    // Always ask which account: a shared browser must not silently reuse the
    // previous person's Google session.
    expect(url.searchParams.get('prompt')).toBe('select_account');
  });
});

describe('assertGoogleIdentity', () => {
  it('returns the subject and a normalised verified email', () => {
    const identity = assertGoogleIdentity(tokenPayload() as never, 'nonce-abc');

    expect(identity).toEqual({
      subject: 'google-subject-123',
      email: 'student@example.com',
    });
  });

  it('throws when there is no payload', () => {
    expect(() => assertGoogleIdentity(undefined, 'nonce-abc')).toThrow(
      GoogleIdentityError,
    );
  });

  it('throws when the subject is empty', () => {
    expect(() =>
      assertGoogleIdentity(tokenPayload({ sub: '' }) as never, 'nonce-abc'),
    ).toThrow(/subject/);
  });

  it('throws on a nonce mismatch', () => {
    expect(() =>
      assertGoogleIdentity(
        tokenPayload({ nonce: 'other' }) as never,
        'nonce-abc',
      ),
    ).toThrow(/nonce/);
  });

  it('throws when the nonce is missing', () => {
    expect(() =>
      assertGoogleIdentity(
        tokenPayload({ nonce: undefined }) as never,
        'nonce-abc',
      ),
    ).toThrow(/nonce/);
  });

  it('throws when the email is not verified', () => {
    expect(() =>
      assertGoogleIdentity(
        tokenPayload({ email_verified: false }) as never,
        'nonce-abc',
      ),
    ).toThrow(/not verified/);
  });

  it('throws when the email is missing or blank', () => {
    expect(() =>
      assertGoogleIdentity(
        tokenPayload({ email: '   ' }) as never,
        'nonce-abc',
      ),
    ).toThrow(/email/);
    expect(() =>
      assertGoogleIdentity(
        tokenPayload({ email: undefined }) as never,
        'nonce-abc',
      ),
    ).toThrow(/email/);
  });

  it('rejects a token issued well in the future', () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    expect(() =>
      assertGoogleIdentity(tokenPayload({ iat: future }) as never, 'nonce-abc'),
    ).toThrow(/future/);
  });

  it('accepts an issued-at within the skew bound', () => {
    const now = new Date('2026-11-25T12:00:00.000Z');
    const withinSkew = Math.floor(
      (now.getTime() + GOOGLE_MAX_IAT_SKEW_MS - 1000) / 1000,
    );
    expect(() =>
      assertGoogleIdentity(
        tokenPayload({ iat: withinSkew }) as never,
        'nonce-abc',
        now,
      ),
    ).not.toThrow();
  });

  describe('allowed domain', () => {
    it('normalises the configured domain', () => {
      expect(normalizeAllowedDomain('  @College.EDU  ')).toBe('college.edu');
      expect(normalizeAllowedDomain('college.edu')).toBe('college.edu');
      expect(normalizeAllowedDomain('')).toBeNull();
      expect(normalizeAllowedDomain(undefined)).toBeNull();
    });

    it('allows a verified address inside the domain', () => {
      expect(
        assertGoogleIdentity(
          tokenPayload({ email: 'student@college.edu' }) as never,
          'nonce-abc',
          new Date(),
          'college.edu',
        ),
      ).toEqual({
        subject: 'google-subject-123',
        email: 'student@college.edu',
      });
    });

    it('rejects a verified address outside the domain', () => {
      expect(() =>
        assertGoogleIdentity(
          tokenPayload({ email: 'student@gmail.com' }) as never,
          'nonce-abc',
          new Date(),
          'college.edu',
        ),
      ).toThrow(/allowed domain/);
    });

    it('rejects a hosted-domain claim that contradicts the setting', () => {
      // A mismatch on `hd` is a token from a different Workspace tenant.
      expect(() =>
        assertGoogleIdentity(
          tokenPayload({
            email: 'student@college.edu',
            hd: 'other.edu',
          }) as never,
          'nonce-abc',
          new Date(),
          'college.edu',
        ),
      ).toThrow(/hosted domain/);
    });

    it('does not restrict when no domain is configured', () => {
      expect(() =>
        assertGoogleIdentity(
          tokenPayload({ email: 'student@gmail.com' }) as never,
          'nonce-abc',
          new Date(),
          null,
        ),
      ).not.toThrow();
    });
  });
});

describe('isProviderFailure', () => {
  it('treats 5xx, timeouts and dropped connections as retryable', () => {
    expect(isProviderFailure({ response: { status: 503 } })).toBe(true);
    expect(isProviderFailure({ response: { status: 500 } })).toBe(true);
    expect(isProviderFailure({ code: 'ETIMEDOUT' })).toBe(true);
    expect(isProviderFailure({ code: 'ECONNRESET' })).toBe(true);
  });

  it('leaves a caller error and an unknown value alone', () => {
    expect(isProviderFailure({ response: { status: 400 } })).toBe(false);
    expect(isProviderFailure({ response: { status: 401 } })).toBe(false);
    expect(isProviderFailure(new Error('nope'))).toBe(false);
    expect(isProviderFailure(null)).toBe(false);
    expect(isProviderFailure('a string')).toBe(false);
  });
});

describe('GoogleOidcClient', () => {
  beforeEach(() => {
    MockOAuth2Client.mockReset();
  });

  it('derives the redirect URI from WEB_PUBLIC_URL', () => {
    const client = new GoogleOidcClient(buildConfig());
    expect(client.redirectUri()).toBe(
      'https://web.example.com/auth/google/callback',
    );
  });

  it('honours an explicit GOOGLE_REDIRECT_URI', () => {
    const client = new GoogleOidcClient(
      buildConfig({ GOOGLE_REDIRECT_URI: 'https://sso.example.com/cb' }),
    );
    expect(client.redirectUri()).toBe('https://sso.example.com/cb');
  });

  it('builds the authorization URL from configuration', () => {
    const client = new GoogleOidcClient(buildConfig());
    const url = new URL(
      client.authorizationUrl({
        state: 'st',
        nonce: 'nn',
        codeChallenge: 'cc',
      }),
    );
    expect(url.searchParams.get('client_id')).toBe(
      'client-id.apps.googleusercontent.com',
    );
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://web.example.com/auth/google/callback',
    );
    expect(url.searchParams.get('nonce')).toBe('nn');
  });

  it('fails closed when the client id is missing', () => {
    const client = new GoogleOidcClient(buildConfig({ GOOGLE_CLIENT_ID: '' }));
    expect(() =>
      client.authorizationUrl({ state: 's', nonce: 'n', codeChallenge: 'c' }),
    ).toThrow(ServiceUnavailableException);
  });

  it('exchanges a code and returns only the id token', async () => {
    const getToken = jest.fn().mockResolvedValue({
      tokens: { id_token: 'the-id-token', access_token: 'discarded' },
    });
    MockOAuth2Client.mockImplementation(() => ({ getToken }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.exchangeCode({ code: 'the-code', codeVerifier: 'the-verifier' }),
    ).resolves.toBe('the-id-token');

    expect(MockOAuth2Client).toHaveBeenCalledWith({
      clientId: 'client-id.apps.googleusercontent.com',
      clientSecret: 'client-secret',
      redirectUri: 'https://web.example.com/auth/google/callback',
    });
    expect(getToken).toHaveBeenCalledWith({
      code: 'the-code',
      codeVerifier: 'the-verifier',
      redirect_uri: 'https://web.example.com/auth/google/callback',
    });
  });

  it('rejects a token response with no id token', async () => {
    MockOAuth2Client.mockImplementation(() => ({
      getToken: jest.fn().mockResolvedValue({ tokens: {} }),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v' }),
    ).rejects.toBeInstanceOf(GoogleIdentityError);
  });

  it('maps a failed exchange to a token-free identity error', async () => {
    MockOAuth2Client.mockImplementation(() => ({
      getToken: jest
        .fn()
        .mockRejectedValue(new Error('bad code the-code and id token abc.def')),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.exchangeCode({ code: 'the-code', codeVerifier: 'v' }),
    ).rejects.toThrow('code exchange failed');
  });

  it('verifies an id token and returns the identity', async () => {
    const verifyIdToken = jest.fn().mockResolvedValue({
      getPayload: () => tokenPayload(),
    });
    MockOAuth2Client.mockImplementation(() => ({ verifyIdToken }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.verifyIdToken({ idToken: 'jwt', expectedNonce: 'nonce-abc' }),
    ).resolves.toEqual({
      subject: 'google-subject-123',
      email: 'student@example.com',
    });

    expect(verifyIdToken).toHaveBeenCalledWith({
      idToken: 'jwt',
      audience: 'client-id.apps.googleusercontent.com',
    });
  });

  it('maps a rejected id token to a token-free identity error', async () => {
    MockOAuth2Client.mockImplementation(() => ({
      verifyIdToken: jest.fn().mockRejectedValue(new Error('jwt abc.def.ghi')),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.verifyIdToken({ idToken: 'jwt', expectedNonce: 'n' }),
    ).rejects.toThrow('id token verification failed');
  });

  it('reports a provider outage on exchange as a retryable 503', async () => {
    const outage = Object.assign(new Error('upstream 503'), {
      response: { status: 503 },
    });
    MockOAuth2Client.mockImplementation(() => ({
      getToken: jest.fn().mockRejectedValue(outage),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v' }),
    ).rejects.toThrow(ServiceUnavailableException);
    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v' }),
    ).rejects.toThrow(GOOGLE_PROVIDER_UNAVAILABLE_MESSAGE);
  });

  it('reports a network outage on exchange as a retryable 503', async () => {
    const dropped = Object.assign(new Error('socket hang up'), {
      code: 'ECONNRESET',
    });
    MockOAuth2Client.mockImplementation(() => ({
      getToken: jest.fn().mockRejectedValue(dropped),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.exchangeCode({ code: 'c', codeVerifier: 'v' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('reports a provider outage while fetching signing keys as a 503', async () => {
    MockOAuth2Client.mockImplementation(() => ({
      verifyIdToken: jest
        .fn()
        .mockRejectedValue(
          Object.assign(new Error('bad gateway'), {
            response: { status: 502 },
          }),
        ),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.verifyIdToken({ idToken: 'jwt', expectedNonce: 'n' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('keeps an invalid grant a hard failure, not a provider outage', async () => {
    // A 400 is the caller's code being wrong; mapping it to 503 would invite a
    // pointless retry of a spent authorization code.
    MockOAuth2Client.mockImplementation(() => ({
      getToken: jest.fn().mockRejectedValue(
        Object.assign(new Error('invalid_grant'), {
          response: { status: 400 },
        }),
      ),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.exchangeCode({ code: 'spent', codeVerifier: 'v' }),
    ).rejects.toBeInstanceOf(GoogleIdentityError);
  });

  it('applies the configured allowed domain to a verified token', async () => {
    MockOAuth2Client.mockImplementation(() => ({
      verifyIdToken: jest.fn().mockResolvedValue({
        getPayload: () => tokenPayload({ email: 'student@gmail.com' }),
      }),
    }));
    const client = new GoogleOidcClient(
      buildConfig({ AUTH_GOOGLE_ALLOWED_DOMAIN: 'college.edu' }),
    );

    await expect(
      client.verifyIdToken({ idToken: 'jwt', expectedNonce: 'nonce-abc' }),
    ).rejects.toThrow(/allowed domain/);
  });

  it('enforces the nonce after library verification', async () => {
    MockOAuth2Client.mockImplementation(() => ({
      verifyIdToken: jest.fn().mockResolvedValue({
        getPayload: () => tokenPayload({ nonce: 'a-different-nonce' }),
      }),
    }));
    const client = new GoogleOidcClient(buildConfig());

    await expect(
      client.verifyIdToken({ idToken: 'jwt', expectedNonce: 'nonce-abc' }),
    ).rejects.toThrow(/nonce/);
  });
});
