import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { PasswordlessController } from './passwordless.controller';
import type { PasswordlessAuthService } from './passwordless.service';
import type { AuthRateLimitService } from './auth-rate-limit.service';
import type { GoogleAuthService } from './google-auth.service';
import {
  BROWSER_ID_TTL_MS,
  CHALLENGE_TTL_MS,
  CODE_BROWSER_PER_TEN_MINUTES,
  CODE_IP_PER_TEN_MINUTES,
  CONFIRM_BROWSER_PER_TEN_MINUTES,
  CONFIRM_IP_PER_TEN_MINUTES,
  METHODS_CACHE_CONTROL,
  METHODS_IP_PER_MINUTE,
  PUBLIC_READ_IP_PER_MINUTE,
  START_IP_PER_HOUR,
  START_IP_PER_MINUTE,
  WINDOW_HOUR_MS,
  WINDOW_MINUTE_MS,
  WINDOW_TEN_MINUTES_MS,
} from './auth-policy';
import { OAUTH_TRANSACTION_TTL_MS } from './google-auth.service';

type CookieOptionsRecord = Record<string, unknown>;
type CookieMock = jest.Mock<void, [string, string, CookieOptionsRecord]>;

function configFor(values: Record<string, string> = {}): ConfigService {
  return {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
}

function harness(values: Record<string, string> = {}) {
  const cookie: CookieMock = jest.fn();
  const setHeader = jest.fn();
  const res = {
    cookie,
    clearCookie: jest.fn(),
    setHeader,
    redirect: jest.fn(),
  } as unknown as Response;
  const limits = {
    enforceRequest: jest.fn().mockResolvedValue(undefined),
  } as unknown as AuthRateLimitService;
  const service = {
    grantStatus: jest.fn().mockResolvedValue({ status: 'none' }),
    methodFlags: jest.fn().mockResolvedValue({
      googleEnabled: false,
      emailLinkEnabled: true,
    }),
    startEmail: jest.fn().mockResolvedValue({
      result: {
        message: 'If this address can use email sign-in, you will receive a link.',
        challengeId: 'challenge-1',
        retryAfterSeconds: 60,
      },
      browserNonce: 'browser-nonce',
    }),
    resendEmail: jest.fn().mockResolvedValue({
      result: {
        message: 'If this address can use email sign-in, you will receive a link.',
        challengeId: 'challenge-1',
        retryAfterSeconds: 60,
      },
      browserNonce: 'browser-nonce',
    }),
    previewLink: jest.fn().mockResolvedValue({
      email: 'student@example.com',
      requestedAt: '2026-01-02T03:04:05.000Z',
    }),
    confirmLink: jest.fn().mockResolvedValue({
      next: 'signed_in',
      redirectTo: '/dashboard',
      user: {
        id: 'user-1',
        email: 'student@example.com',
        fullName: 'Test Student',
        role: 'STUDENT',
      },
      session: { accessToken: 'access', refreshToken: 'refresh' },
    }),
    verifyCode: jest.fn().mockResolvedValue({
      next: 'signed_in',
      redirectTo: '/dashboard',
      user: {
        id: 'user-1',
        email: 'student@example.com',
        fullName: 'Test Student',
        role: 'STUDENT',
      },
      session: { accessToken: 'access', refreshToken: 'refresh' },
    }),
    revokePresentedRefreshToken: jest.fn().mockResolvedValue(false),
  } as unknown as PasswordlessAuthService;
  const google = {
    start: jest.fn().mockResolvedValue({
      authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth?x=1',
      browserNonce: 'browser-nonce',
    }),
    complete: jest.fn().mockResolvedValue({
      next: 'signed_in',
      redirectTo: '/dashboard',
      user: {
        id: 'user-1',
        email: 'student@example.com',
        fullName: 'Test Student',
        role: 'STUDENT',
      },
      session: { accessToken: 'access', refreshToken: 'refresh' },
    }),
  };
  const controller = new PasswordlessController(
    service,
    limits,
    configFor(values),
    google as unknown as GoogleAuthService,
  );
  return { controller, res, cookie, setHeader, limits, service, google };
}

function requestWith(cookies: Record<string, string> = {}): Request {
  return { cookies } as unknown as Request;
}

describe('PasswordlessController CSRF bootstrap', () => {
  it('mints one stable browser id and one CSRF token', async () => {
    const { controller, res, cookie } = harness();

    const body = await controller.csrf(requestWith(), res);

    expect(cookie).toHaveBeenCalledTimes(2);
    const [browserName, browserValue, browserOptions] = cookie.mock.calls[0];
    expect(browserName).toBe('auth_bid_');
    expect(browserValue).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(browserOptions).toEqual({
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      path: '/',
      maxAge: BROWSER_ID_TTL_MS,
    });

    const [csrfName, csrfValue, csrfOptions] = cookie.mock.calls[1];
    expect(csrfName).toBe('auth_cs_');
    expect(csrfValue).toBe(body.csrfToken);
    expect(csrfOptions).toEqual(
      expect.objectContaining({ httpOnly: true, maxAge: CHALLENGE_TTL_MS }),
    );
  });

  it('keeps an existing browser id when refreshing the CSRF token', async () => {
    const { controller, res, cookie } = harness();

    const body = await controller.csrf(
      requestWith({ auth_bid_: 'existing-browser' }),
      res,
    );

    expect(cookie).toHaveBeenCalledTimes(1);
    expect(cookie.mock.calls[0][0]).toBe('auth_cs_');
    expect(cookie.mock.calls[0][1]).toBe(body.csrfToken);
  });

  it('uses the __Host- prefix and Secure in production', async () => {
    const { controller, res, cookie } = harness({ NODE_ENV: 'production' });

    await controller.csrf(requestWith(), res);

    expect(cookie.mock.calls.map((call) => call[0])).toEqual([
      '__Host-auth_bid_',
      '__Host-auth_cs_',
    ]);
    for (const call of cookie.mock.calls) {
      expect(call[2]).toEqual(expect.objectContaining({ secure: true, path: '/' }));
    }
  });
});

describe('PasswordlessController method flags', () => {
  it('uses the raised public budget and caches the flags for a minute', async () => {
    const { controller, res, limits, setHeader, service } = harness();

    const flags = await controller.methods(requestWith(), res);

    expect(METHODS_CACHE_CONTROL).toBe(
      'public, max-age=60, stale-while-revalidate=60',
    );
    expect(limits.enforceRequest as jest.Mock).toHaveBeenCalledWith(
      expect.anything(),
      'methods',
      { ip: { limit: METHODS_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS } },
    );
    expect(setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'public, max-age=60, stale-while-revalidate=60',
    );
    expect(flags).toEqual({ googleEnabled: false, emailLinkEnabled: true });
    expect(
      (service as unknown as { methodFlags: jest.Mock }).methodFlags,
    ).toHaveBeenCalledTimes(1);
  });

  it('is cacheable by a shared cache: no Set-Cookie and no Cookie in Vary', async () => {
    const { controller, res, setHeader, cookie } = harness();

    await controller.methods(requestWith(), res);

    // A response that sets a cookie, or varies on one, cannot be shared by a
    // cache, so marking it `public` would be unsafe and misleading.
    expect(cookie).not.toHaveBeenCalled();
    const headers = (setHeader as jest.Mock).mock.calls.map(
      ([name, value]) => [String(name).toLowerCase(), String(value)] as const,
    );
    expect(headers.map(([name]) => name)).not.toContain('set-cookie');
    expect(headers).not.toContainEqual(['vary', 'Cookie']);
    for (const [name, value] of headers) {
      if (name === 'vary') expect(value).not.toMatch(/cookie/i);
    }
  });
});

describe('PasswordlessController profile status', () => {
  it('applies the public-read IP budget and no-store headers', async () => {
    const { controller, res, limits, setHeader } = harness();

    await controller.profileCompletion(requestWith(), res);

    expect(limits.enforceRequest as jest.Mock).toHaveBeenCalledWith(
      expect.anything(),
      'profile:status',
      { ip: { limit: PUBLIC_READ_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS } },
    );
    expect(setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(setHeader).toHaveBeenCalledWith('Referrer-Policy', 'no-referrer');
  });
});

describe('PasswordlessController link preview', () => {
  it('previews from the request body under the confirmation budgets without setting cookies', async () => {
    const { controller, limits, service, cookie } = harness();
    const dto = { challengeId: 'c'.repeat(32), token: 't'.repeat(43) };

    const body = await controller.emailPreview(dto, requestWith());

    expect(limits.enforceRequest).toHaveBeenCalledWith(
      expect.anything(),
      'email:preview',
      {
        ip: {
          limit: CONFIRM_IP_PER_TEN_MINUTES,
          windowMs: WINDOW_TEN_MINUTES_MS,
        },
        browser: {
          limit: CONFIRM_BROWSER_PER_TEN_MINUTES,
          windowMs: WINDOW_TEN_MINUTES_MS,
        },
      },
    );
    expect(
      (service as unknown as { previewLink: jest.Mock }).previewLink,
    ).toHaveBeenCalledWith(dto.challengeId, dto.token);
    expect(body).toEqual({
      email: 'student@example.com',
      requestedAt: expect.any(String),
    });
    expect(cookie).not.toHaveBeenCalled();
  });
});

describe('PasswordlessController request budgets', () => {
  it('applies the raised start ceilings to start and resend', async () => {
    const { controller, limits, res } = harness();

    await controller.startEmail(
      { email: 'student@example.com' },
      requestWith(),
      res,
    );
    await controller.resendEmail(
      { challengeId: 'challenge-1' },
      requestWith({ auth_ch_: 'browser-nonce' }),
      res,
    );

    expect(limits.enforceRequest).toHaveBeenCalledWith(
      expect.anything(),
      'email:start',
      { ip: { limit: START_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS } },
    );
    expect(limits.enforceRequest).toHaveBeenCalledWith(
      expect.anything(),
      'email:start:hour',
      { ip: { limit: START_IP_PER_HOUR, windowMs: WINDOW_HOUR_MS } },
    );
    // The minute bucket carries two options; both calls share the same numbers.
    expect(
      (limits.enforceRequest as jest.Mock).mock.calls.filter(
        (call) => call[1] === 'email:start',
      ),
    ).toHaveLength(2);
  });

  it('gives code verification a generous IP ceiling and keeps the browser budget primary', async () => {
    const { controller, limits, res } = harness();

    await controller.emailCode(
      { challengeId: 'challenge-1', code: '123456' },
      requestWith(),
      res,
    );

    expect(limits.enforceRequest).toHaveBeenCalledWith(
      expect.anything(),
      'email:code',
      {
        ip: {
          limit: CODE_IP_PER_TEN_MINUTES,
          windowMs: WINDOW_TEN_MINUTES_MS,
        },
        browser: {
          limit: CODE_BROWSER_PER_TEN_MINUTES,
          windowMs: WINDOW_TEN_MINUTES_MS,
        },
      },
    );
  });

  it('gives link confirmation the same generous IP ceiling and keeps the browser budget primary', async () => {
    const { controller, limits, res } = harness();

    await controller.emailConfirm(
      {
        challengeId: 'challenge-1',
        token: 't'.repeat(43),
        destination: 'current-browser',
      },
      requestWith(),
      res,
    );

    expect(limits.enforceRequest).toHaveBeenCalledWith(
      expect.anything(),
      'email:confirm',
      {
        ip: {
          limit: CONFIRM_IP_PER_TEN_MINUTES,
          windowMs: WINDOW_TEN_MINUTES_MS,
        },
        browser: {
          limit: CONFIRM_BROWSER_PER_TEN_MINUTES,
          windowMs: WINDOW_TEN_MINUTES_MS,
        },
      },
    );
  });
});

describe('PasswordlessController session replacement', () => {
  it('revokes the presented refresh token before writing the new pair', async () => {
    const { controller, res, service } = harness();
    const revoke = (service as unknown as {
      revokePresentedRefreshToken: jest.Mock;
    }).revokePresentedRefreshToken;

    const body = await controller.emailCode(
      { challengeId: 'challenge-1', code: '123456' },
      requestWith({ refresh_token: 'old-refresh' }),
      res,
    );

    expect(revoke).toHaveBeenCalledWith('old-refresh', 'user-1');
    expect(body).toEqual({
      next: 'signed_in',
      redirectTo: '/dashboard',
      user: expect.objectContaining({ id: 'user-1' }),
    });
    expect(JSON.stringify(body)).not.toContain('old-refresh');
    expect(JSON.stringify(body)).not.toContain('refresh');
  });

  it('reports an account switch without naming the previous user', async () => {
    const { controller, res, service } = harness();
    const revoke = (service as unknown as {
      revokePresentedRefreshToken: jest.Mock;
    }).revokePresentedRefreshToken;
    revoke.mockResolvedValue(true);

    const body = await controller.emailCode(
      { challengeId: 'challenge-1', code: '123456' },
      requestWith({ refresh_token: 'old-refresh' }),
      res,
    );

    expect(body).toEqual(
      expect.objectContaining({ next: 'signed_in', switchedAccount: true }),
    );
  });
});

describe('PasswordlessController Google OAuth', () => {
  it('starts a sign-in by binding the transaction to this browser and redirecting', async () => {
    const { controller, res, cookie, google, limits } = harness();

    await controller.startGoogle('/courses', requestWith(), res);

    expect(limits.enforceRequest).toHaveBeenCalledWith(
      expect.anything(),
      'google:start',
      expect.objectContaining({ ip: expect.any(Object) }),
    );
    const [name, value, options] = cookie.mock.calls[0];
    expect(name).toBe('auth_go_');
    expect(value).toBe('browser-nonce');
    expect(options).toEqual(
      expect.objectContaining({ httpOnly: true, maxAge: OAUTH_TRANSACTION_TTL_MS }),
    );
    expect((google as unknown as { start: jest.Mock }).start).toHaveBeenCalledWith(
      '/courses',
    );
    expect(res.redirect).toHaveBeenCalledWith(
      302,
      'https://accounts.google.com/o/oauth2/v2/auth?x=1',
    );
  });

  it('redeems a callback and writes the session, clearing the binding cookie', async () => {
    const { controller, res, google } = harness();

    const body = await controller.googleCallback(
      { code: 'auth-code', state: 'state-value-long-enough' },
      requestWith({ auth_go_: 'browser-nonce' }),
      res,
    );

    expect(
      (google as unknown as { complete: jest.Mock }).complete,
    ).toHaveBeenCalledWith({
      code: 'auth-code',
      state: 'state-value-long-enough',
      browserNonce: 'browser-nonce',
    });
    expect(body).toEqual({
      next: 'signed_in',
      redirectTo: '/dashboard',
      user: expect.objectContaining({ id: 'user-1' }),
    });
    expect(res.clearCookie).toHaveBeenCalledWith(
      'auth_go_',
      expect.any(Object),
    );
  });

  it('clears the binding cookie even when the callback is rejected', async () => {
    const { controller, res, google } = harness();
    (google as unknown as { complete: jest.Mock }).complete.mockRejectedValue(
      new Error('rejected'),
    );

    await expect(
      controller.googleCallback(
        { code: 'auth-code', state: 'state-value-long-enough' },
        requestWith({ auth_go_: 'browser-nonce' }),
        res,
      ),
    ).rejects.toThrow('rejected');
    expect(res.clearCookie).toHaveBeenCalledWith(
      'auth_go_',
      expect.any(Object),
    );
  });
});
