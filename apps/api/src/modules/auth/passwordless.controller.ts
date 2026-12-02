import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { AuthCsrfGuard } from '../../common/guards/auth-csrf.guard';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { NoStoreInterceptor } from '../../common/interceptors/no-store.interceptor';
import {
  authCookieName,
  authCookieOptions,
  clearedAuthCookieOptions,
} from '../../common/auth-cookies';
import {
  BROWSER_BASE,
  CHALLENGE_BASE,
  CSRF_BASE,
  ENROLLMENT_BASE,
  OAUTH_BASE,
} from '../../common/auth-cookie-names';
import { writeSessionCookies } from '../../common/session-cookies';
import { AuthRateLimitService } from './auth-rate-limit.service';
import {
  PasswordlessAuthService,
  type AuthCompletion,
  type GoogleLinkCompletion,
} from './passwordless.service';
import {
  GoogleAuthService,
  OAUTH_TRANSACTION_TTL_MS,
} from './google-auth.service';
import {
  CompleteProfileDto,
  EmailCodeDto,
  EmailConfirmDto,
  EmailPreviewDto,
  ResendEmailDto,
  StartEmailDto,
} from './dto/passwordless.dto';
import { GoogleCallbackDto } from './dto/google.dto';
import {
  BROWSER_ID_TTL_MS,
  CHALLENGE_TTL_MS,
  CODE_BROWSER_PER_TEN_MINUTES,
  CODE_IP_PER_TEN_MINUTES,
  CONFIRM_BROWSER_PER_TEN_MINUTES,
  CONFIRM_IP_PER_TEN_MINUTES,
  ENROLLMENT_TTL_MS,
  GOOGLE_CALLBACK_IP_PER_TEN_MINUTES,
  GOOGLE_START_IP_PER_MINUTE,
  METHODS_CACHE_CONTROL,
  METHODS_IP_PER_MINUTE,
  PROFILE_GRANT_PER_TEN_MINUTES,
  PROFILE_IP_PER_TEN_MINUTES,
  PUBLIC_READ_IP_PER_MINUTE,
  START_IP_PER_HOUR,
  START_IP_PER_MINUTE,
  WINDOW_HOUR_MS,
  WINDOW_MINUTE_MS,
  WINDOW_TEN_MINUTES_MS,
  randomToken,
} from './auth-policy';

/**
 * Browser-facing passwordless endpoints under `/api/v1/auth`.
 *
 * Every state-changing route:
 *   - requires JSON and an exact Origin plus a synchronizer CSRF token
 *     (`AuthCsrfGuard`);
 *   - is rate-limited per IP here, on top of the per-address budgets enforced
 *     in the service;
 *   - is disabled entirely (503) unless its feature flag is on.
 *
 * No route returns a token in JSON. Session tokens are written only as
 * HttpOnly cookies, and the profile grant token only as an HttpOnly cookie.
 */
@Controller('auth')
@UseInterceptors(NoStoreInterceptor)
export class PasswordlessController {
  constructor(
    private readonly service: PasswordlessAuthService,
    private readonly limits: AuthRateLimitService,
    private readonly config: ConfigService,
    private readonly google: GoogleAuthService,
  ) {}

  private readCookies(req: Request): Record<string, string | undefined> {
    return (req.cookies ?? {}) as Record<string, string | undefined>;
  }

  private challengeCookie(): string {
    return authCookieName(CHALLENGE_BASE, this.config);
  }

  private enrollmentCookie(): string {
    return authCookieName(ENROLLMENT_BASE, this.config);
  }

  private browserCookie(): string {
    return authCookieName(BROWSER_BASE, this.config);
  }

  private oauthCookie(): string {
    return authCookieName(OAUTH_BASE, this.config);
  }

  /** Effective method flags. Public and never account-dependent. */
  @Get('methods')
  async methods(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.limits.enforceRequest(req, 'methods', {
      ip: { limit: METHODS_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS },
    });
    // Public, account-independent, and slower-moving than a minute: let the
    // browser and any shared cache reuse it so a campus NAT cannot spend its
    // per-IP budget on every page load.
    res.setHeader('Cache-Control', METHODS_CACHE_CONTROL);
    return this.service.methodFlags();
  }

  /**
   * Bootstrap a CSRF token. Sets an HttpOnly cookie and returns the same value
   * so the page can keep it in memory and echo it in `x-auth-csrf`.
   */
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('csrf')
  async csrf(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.limits.enforceRequest(req, 'csrf', {
      ip: { limit: PUBLIC_READ_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS },
    });
    // Mint a stable browser id once. It survives CSRF refreshes, so a caller
    // cannot reset the per-browser budget by asking for a new CSRF token
    // (P1-2). It authorises nothing; it is only a bucket key.
    if (!this.readCookies(req)[this.browserCookie()]) {
      res.cookie(
        this.browserCookie(),
        randomToken(32),
        authCookieOptions(this.config, BROWSER_ID_TTL_MS),
      );
    }
    const token = randomToken(32);
    res.cookie(
      authCookieName(CSRF_BASE, this.config),
      token,
      authCookieOptions(this.config, CHALLENGE_TTL_MS),
    );
    return { csrfToken: token };
  }

  /**
   * Begin a Google sign-in (Phase 3).
   *
   * A top-level browser navigation, so it is a GET and is not behind the CSRF
   * guard. It only creates a browser-bound transaction and redirects; nothing
   * about the caller is trusted until the callback verifies a Google ID token.
   */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Get('google/start')
  async startGoogle(
    @Query('returnTo') returnTo: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await this.limits.enforceRequest(req, 'google:start', {
      ip: { limit: GOOGLE_START_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS },
    });
    const { authorizationUrl, browserNonce } =
      await this.google.start(returnTo);
    res.cookie(
      this.oauthCookie(),
      browserNonce,
      authCookieOptions(this.config, OAUTH_TRANSACTION_TTL_MS),
    );
    res.redirect(HttpStatus.FOUND, authorizationUrl);
  }

  /**
   * Redeem a Google callback (Phase 3).
   *
   * The POST is deliberate: the redirect from Google is inert and carries only
   * `code`/`state`. The browser-binding cookie plus the single-use `state` are
   * the OAuth CSRF defence; the synchronizer token is required too, so the
   * request must also be a same-origin JSON POST.
   */
  @UseGuards(AuthCsrfGuard)
  @Throttle({ default: { limit: 60, ttl: 600_000 } })
  @Post('google/callback')
  @HttpCode(HttpStatus.OK)
  async googleCallback(
    @Body() dto: GoogleCallbackDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.limits.enforceRequest(req, 'google:callback', {
      ip: {
        limit: GOOGLE_CALLBACK_IP_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
    });
    try {
      const completion = await this.google.complete({
        code: dto.code,
        state: dto.state,
        browserNonce: this.readCookies(req)[this.oauthCookie()],
        accessToken: this.readCookies(req).access_token,
      });
      return await this.finish(req, completion, res);
    } finally {
      // The transaction is single-use; its binding cookie is useless either way.
      res.clearCookie(
        this.oauthCookie(),
        clearedAuthCookieOptions(this.config),
      );
    }
  }

  /**
   * Begin linking Google to the signed-in account.
   *
   * Authenticated and CSRF-guarded, and it returns the URL instead of
   * redirecting: the browser has to navigate, but a cross-site page must not be
   * able to start a link on the victim's behalf. The transaction it creates is
   * bound to the caller for the callback to re-check.
   */
  @UseGuards(JwtAuthGuard, AuthCsrfGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('google/link/start')
  @HttpCode(HttpStatus.OK)
  async startGoogleLink(
    @CurrentUser() user: RequestUser,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.limits.enforceRequest(req, 'google:link:start', {
      ip: { limit: GOOGLE_START_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS },
    });
    const { authorizationUrl, browserNonce } = await this.google.startLink(
      user.id,
    );
    res.cookie(
      this.oauthCookie(),
      browserNonce,
      authCookieOptions(this.config, OAUTH_TRANSACTION_TTL_MS),
    );
    return { authorizationUrl };
  }

  /**
   * Unlink Google from the signed-in account. Refuses when it would leave the
   * person with no way to sign in (the service decides that, from whether a
   * usable password exists).
   */
  @UseGuards(JwtAuthGuard, AuthCsrfGuard)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Delete('google/link')
  async unlinkGoogle(@CurrentUser() user: RequestUser) {
    return this.service.unlinkGoogleIdentity(user.id);
  }

  @UseGuards(AuthCsrfGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('email/start')
  @HttpCode(HttpStatus.ACCEPTED)
  async startEmail(
    @Body() dto: StartEmailDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.limits.enforceRequest(req, 'email:start', {
      ip: { limit: START_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS },
    });
    await this.limits.enforceRequest(req, 'email:start:hour', {
      ip: { limit: START_IP_PER_HOUR, windowMs: WINDOW_HOUR_MS },
    });
    const { result, browserNonce } = await this.service.startEmail(
      dto.email,
      dto.returnTo,
    );
    if (browserNonce) {
      res.cookie(
        this.challengeCookie(),
        browserNonce,
        authCookieOptions(this.config, CHALLENGE_TTL_MS),
      );
    }
    return result;
  }

  @UseGuards(AuthCsrfGuard)
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Post('email/resend')
  @HttpCode(HttpStatus.ACCEPTED)
  async resendEmail(
    @Body() dto: ResendEmailDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.limits.enforceRequest(req, 'email:start', {
      ip: { limit: START_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS },
    });
    await this.limits.enforceRequest(req, 'email:start:hour', {
      ip: { limit: START_IP_PER_HOUR, windowMs: WINDOW_HOUR_MS },
    });
    const { result, browserNonce } = await this.service.resendEmail(
      dto.challengeId,
      this.readCookies(req)[this.challengeCookie()],
    );
    if (browserNonce) {
      res.cookie(
        this.challengeCookie(),
        browserNonce,
        authCookieOptions(this.config, CHALLENGE_TTL_MS),
      );
    }
    return result;
  }

  @UseGuards(AuthCsrfGuard)
  @Throttle({ default: { limit: 300, ttl: 600_000 } })
  @Post('email/code')
  @HttpCode(HttpStatus.OK)
  async emailCode(
    @Body() dto: EmailCodeDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.limits.enforceRequest(req, 'email:code', {
      ip: { limit: CODE_IP_PER_TEN_MINUTES, windowMs: WINDOW_TEN_MINUTES_MS },
      browser: {
        limit: CODE_BROWSER_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
    });
    const completion = await this.service.verifyCode(
      dto.challengeId,
      dto.code,
      this.readCookies(req)[this.challengeCookie()],
    );
    return this.finish(req, completion, res);
  }

  /**
   * Describe the link for the cross-device confirmation page.
   *
   * A POST even though it reads: the secret must travel in the body, never in a
   * URL that a proxy, access log or Referer could retain. The route is behind
   * the CSRF guard and the same confirmation budgets, and the service never
   * consumes or spends an attempt on the link.
   */
  @UseGuards(AuthCsrfGuard)
  @Throttle({ default: { limit: 300, ttl: 600_000 } })
  @Post('email/preview')
  @HttpCode(HttpStatus.OK)
  async emailPreview(@Body() dto: EmailPreviewDto, @Req() req: Request) {
    await this.limits.enforceRequest(req, 'email:preview', {
      ip: {
        limit: CONFIRM_IP_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
      browser: {
        limit: CONFIRM_BROWSER_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
    });
    return this.service.previewLink(dto.challengeId, dto.token);
  }

  @UseGuards(AuthCsrfGuard)
  @Throttle({ default: { limit: 300, ttl: 600_000 } })
  @Post('email/confirm')
  @HttpCode(HttpStatus.OK)
  async emailConfirm(
    @Body() dto: EmailConfirmDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.limits.enforceRequest(req, 'email:confirm', {
      ip: {
        limit: CONFIRM_IP_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
      browser: {
        limit: CONFIRM_BROWSER_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
    });
    const completion = await this.service.confirmLink(
      dto.challengeId,
      dto.token,
    );
    return this.finish(req, completion, res);
  }

  /**
   * Safe status for the profile page. No consumption; no session.
   *
   * The status codes here are deliberately asymmetric with the POST below and
   * that asymmetry is intentional (P2-5): this GET is a read-only probe, so a
   * missing, expired or already-consumed grant is a flat 404 with no detail. The
   * POST is an action, so it distinguishes 400 (bad grant or field) from 409
   * (the address was taken). A probe must not leak which of those happened.
   */
  @Get('profile-completion')
  async profileCompletion(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // A grant cookie is not required to probe this route, so it needs the same
    // public-read budget as `/methods` and `/csrf` (P1-10).
    await this.limits.enforceRequest(req, 'profile:status', {
      ip: { limit: PUBLIC_READ_IP_PER_MINUTE, windowMs: WINDOW_MINUTE_MS },
    });
    const status = await this.service.grantStatus(
      this.readCookies(req)[this.enrollmentCookie()],
    );
    // A profile page is never cacheable and never a referrer.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return status;
  }

  @UseGuards(AuthCsrfGuard)
  @Throttle({ default: { limit: 30, ttl: 600_000 } })
  @Post('profile-completion')
  @HttpCode(HttpStatus.OK)
  async completeProfile(
    @Body() dto: CompleteProfileDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await this.limits.enforceRequest(req, 'profile:complete', {
      ip: {
        limit: PROFILE_IP_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
    });
    await this.limits.enforceGrant(
      req,
      this.readCookies(req)[this.enrollmentCookie()],
      {
        limit: PROFILE_GRANT_PER_TEN_MINUTES,
        windowMs: WINDOW_TEN_MINUTES_MS,
      },
    );
    const completion = await this.service.completeProfile(
      this.readCookies(req)[this.enrollmentCookie()],
      dto,
    );
    return this.finish(req, completion, res);
  }

  /**
   * Turn a service completion into cookies and a body that never contains a
   * token. The proof state (challenge or grant cookie) is always cleared.
   */
  private async finish(
    req: Request,
    completion: AuthCompletion | GoogleLinkCompletion,
    res: Response,
  ) {
    // The proof has been consumed either way, so the transient cookies are
    // useless from here on.
    res.clearCookie(
      this.challengeCookie(),
      clearedAuthCookieOptions(this.config),
    );

    if (completion.next === 'linked') {
      // Linking issues no session: the person is already signed in, and the only
      // change is on their account row.
      res.setHeader('Cache-Control', 'no-store');
      return {
        next: 'linked' as const,
        redirectTo: completion.redirectTo,
        provider: completion.provider,
      };
    }

    if (completion.next === 'signed_in') {
      // P1-6/P1-7: end the session this browser arrived with before writing
      // the new one. The old refresh token stops working even if it had been
      // copied, and a different account is reported as a switch so the UI can
      // say who is now signed in.
      const switchedAccount = await this.service.revokePresentedRefreshToken(
        this.readCookies(req)['refresh_token'],
        completion.user.id,
      );
      writeSessionCookies(res, this.config, completion.session);
      res.clearCookie(
        this.enrollmentCookie(),
        clearedAuthCookieOptions(this.config),
      );
      res.setHeader('Cache-Control', 'no-store');
      return {
        next: 'signed_in' as const,
        redirectTo: completion.redirectTo,
        user: completion.user,
        ...(completion.recoveredLegacyPassword
          ? { recoveredLegacyPassword: true as const }
          : {}),
        ...(switchedAccount ? { switchedAccount: true } : {}),
      };
    }

    res.cookie(
      this.enrollmentCookie(),
      completion.grantToken,
      authCookieOptions(this.config, ENROLLMENT_TTL_MS),
    );
    res.setHeader('Cache-Control', 'no-store');
    return {
      next: 'complete_profile' as const,
      redirectTo: completion.redirectTo,
      ...(completion.recoveredLegacyPassword
        ? { recoveredLegacyPassword: true as const }
        : {}),
    };
  }
}
