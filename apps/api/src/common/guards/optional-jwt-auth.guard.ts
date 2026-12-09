import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Like {@link JwtAuthGuard}, but for endpoints that stay open to the public.
 *
 * A valid `access_token` cookie attaches the real user (`request.user`); a
 * missing, expired or otherwise invalid token resolves to `null` instead of a
 * 401. Used by `GET /courses?semesterId`, which must keep serving the public
 * sample pages to guests while still applying the signed-in caller's
 * visibility rule.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser = unknown>(
    _err: Error | null,
    user: TUser | false | null,
  ): TUser | null {
    return user || null;
  }
}
