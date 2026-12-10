import { UnauthorizedException } from '@nestjs/common';
import { AuthMethod } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import type { JwtService } from '@nestjs/jwt';
import type { PrismaService } from '../../prisma/prisma.service';
import type { TokenDenylistService } from '../../common/redis/token-denylist.service';
import type { MailService } from '../mail/mail.service';
import type { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';

const PASSWORD_ONLY_MESSAGE = 'This account must sign in with a password.';

function buildService(user: Record<string, unknown> | null) {
  const findUnique = jest.fn().mockResolvedValue(user);
  const signAsync = jest
    .fn()
    .mockImplementation(() => Promise.resolve('signed-token'));
  const prisma = {
    user: { findUnique },
  } as unknown as PrismaService;
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'JWT_ACCESS_SECRET') return 'a'.repeat(40);
      if (key === 'JWT_REFRESH_SECRET') return 'r'.repeat(40);
      return undefined;
    }),
  } as unknown as ConfigService;

  const service = new AuthService(
    {} as UsersService,
    { signAsync } as unknown as JwtService,
    config,
    prisma,
    {} as MailService,
    {} as TokenDenylistService,
  );

  return { service, findUnique, signAsync };
}

const reviewer = {
  id: 'reviewer-1',
  email: 'reviewer@example.com',
  role: 'TEACHER',
  isActive: true,
  isAnatomyReviewer: true,
  sessionVersion: 0,
};

const registrar = {
  id: 'registrar-1',
  email: 'registrar@example.com',
  role: 'REGISTRAR',
  isActive: true,
  isAnatomyReviewer: false,
  sessionVersion: 0,
};

describe('AuthService password-only sessions', () => {
  describe('REGISTRAR', () => {
    it('refuses an email-link session for a registrar', async () => {
      const { service, signAsync } = buildService(registrar);

      await expect(
        service.issueSession('registrar-1', AuthMethod.EMAIL_LINK),
      ).rejects.toThrow(PASSWORD_ONLY_MESSAGE);
      expect(signAsync).not.toHaveBeenCalled();
    });

    it('refuses a Google session for a registrar', async () => {
      const { service } = buildService(registrar);

      await expect(
        service.issueSession('registrar-1', AuthMethod.GOOGLE),
      ).rejects.toThrow(PASSWORD_ONLY_MESSAGE);
    });

    it('still issues a password session for a registrar', async () => {
      const { service } = buildService(registrar);

      const session = await service.issueSession(
        'registrar-1',
        AuthMethod.PASSWORD,
      );

      expect(typeof session.accessToken).toBe('string');
      expect(typeof session.refreshToken).toBe('string');
    });

    it('rejects a passwordless token refresh for a registrar', async () => {
      const { service } = buildService(registrar);

      await expect(
        service.refreshTokens('registrar-1', 0, AuthMethod.EMAIL_LINK),
      ).rejects.toThrow(UnauthorizedException);
      await expect(
        service.refreshTokens('registrar-1', 0, AuthMethod.GOOGLE),
      ).rejects.toThrow(PASSWORD_ONLY_MESSAGE);
    });
  });

  describe('issueSession', () => {
    it('refuses an email-link session for an anatomy reviewer', async () => {
      const { service, signAsync } = buildService(reviewer);

      await expect(
        service.issueSession('reviewer-1', AuthMethod.EMAIL_LINK),
      ).rejects.toThrow(PASSWORD_ONLY_MESSAGE);
      expect(signAsync).not.toHaveBeenCalled();
    });

    it('refuses a Google session for an anatomy reviewer', async () => {
      const { service } = buildService(reviewer);

      await expect(
        service.issueSession('reviewer-1', AuthMethod.GOOGLE),
      ).rejects.toThrow(PASSWORD_ONLY_MESSAGE);
    });

    it('still issues a password session for an anatomy reviewer', async () => {
      const { service } = buildService(reviewer);

      const session = await service.issueSession(
        'reviewer-1',
        AuthMethod.PASSWORD,
      );

      expect(typeof session.accessToken).toBe('string');
      expect(typeof session.refreshToken).toBe('string');
    });
  });

  describe('refreshTokens', () => {
    it('rejects a passwordless session after the reviewer flag is turned on', async () => {
      // The refresh token was minted while the account was an ordinary teacher.
      // The row is re-read here, so the new flag takes effect on the next
      // rotation even though the token is still inside its lifetime.
      const { service } = buildService(reviewer);

      await expect(
        service.refreshTokens('reviewer-1', 0, AuthMethod.EMAIL_LINK),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('rejects a Google session after the reviewer flag is turned on', async () => {
      const { service } = buildService(reviewer);

      await expect(
        service.refreshTokens('reviewer-1', 0, AuthMethod.GOOGLE),
      ).rejects.toThrow(PASSWORD_ONLY_MESSAGE);
    });

    it('allows a password session for an anatomy reviewer', async () => {
      const { service } = buildService(reviewer);

      const session = await service.refreshTokens(
        'reviewer-1',
        0,
        AuthMethod.PASSWORD,
      );

      expect(typeof session.accessToken).toBe('string');
      expect(typeof session.refreshToken).toBe('string');
    });
  });
});
