import { Controller, Get } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';

/**
 * Public, signed-out help-centre configuration.
 *
 * The public `/help` page and the in-app help centre render the contact block
 * and the draft-guidance banner from this endpoint, exactly as the sign-in page
 * reads its method flags from `GET /auth/methods`: a value the operator can
 * change without rebuilding either app. It exposes no account data and no
 * personal data, so it is safe without authentication.
 *
 * The route carries no `JwtAuthGuard` (the controller is not guarded), and a
 * tighter-than-global throttle: the global guard already caps anonymous callers
 * at 120/min per IP, and this lowers the public help surface to 60/min per IP.
 */
@Controller('support/public')
export class SupportPublicController {
  constructor(private readonly config: ConfigService) {}

  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @Get('info')
  info(): {
    supportEmail: string | null;
    supportPhone: string | null;
    supportHours: string | null;
    draftBanner: boolean;
  } {
    const supportEmail = (
      this.config.get<string>('SUPPORT_EMAIL') ?? ''
    ).trim();
    const supportPhone = (
      this.config.get<string>('SUPPORT_PHONE') ?? ''
    ).trim();
    const supportHours = (
      this.config.get<string>('SUPPORT_HOURS') ?? ''
    ).trim();
    // The draft banner is on unless the operator explicitly turns it off, so
    // an unset value keeps the safe default rather than hiding the review
    // notice. env.validation already rejects any value other than
    // "true"/"false".
    const draftBanner =
      (this.config.get<string>('SUPPORT_FAQ_DRAFT_BANNER') ?? 'true')
        .trim()
        .toLowerCase() !== 'false';

    return {
      supportEmail: supportEmail || null,
      supportPhone: supportPhone || null,
      supportHours: supportHours || null,
      draftBanner,
    };
  }
}
