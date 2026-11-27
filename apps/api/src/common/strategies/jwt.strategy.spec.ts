import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { UsersService } from '../../modules/users/users.service';
import type { PrismaService } from '../../prisma/prisma.service';
import type { MailService } from '../../modules/mail/mail.service';
import { JwtStrategy } from './jwt.strategy';

function makeStrategy(user: Record<string, unknown> | null): JwtStrategy {
  const config = {
    get: (key: string) =>
      key === 'JWT_ACCESS_SECRET' ? 'x'.repeat(40) : undefined,
  } as unknown as ConfigService;
  const users = {
    findById: async () => user,
  } as unknown as UsersService;
  return new JwtStrategy(config, users);
}

/**
 * Build the strategy over the real `UsersService` and a counting Prisma stub,
 * so the assertion is about the database calls a request actually makes rather
 * than about a mocked convenience method.
 */
function makeCountingStrategy(user: Record<string, unknown> | null) {
  const findUnique = jest.fn().mockResolvedValue(user);
  const prisma = {
    user: { findUnique },
  } as unknown as PrismaService;
  const users = new UsersService(
    prisma,
    {} as MailService,
    { get: () => undefined } as unknown as ConfigService,
  );
  const config = {
    get: (key: string) =>
      key === 'JWT_ACCESS_SECRET' ? 'x'.repeat(40) : undefined,
  } as unknown as ConfigService;
  return { strategy: new JwtStrategy(config, users), findUnique };
}

const baseUser = {
  id: 'user-1',
  email: 'student@example.com',
  fullName: 'Student',
  role: 'STUDENT',
  phoneNumber: null,
  avatarPath: null,
  isActive: true,
  isEmailVerified: true,
  isAnatomyReviewer: false,
  createdAt: new Date(),
  sessionVersion: 3,
  passwordLoginEnabled: true,
  profileCompletedAt: new Date(),
};

describe('JwtStrategy session enforcement', () => {
  it('accepts a token whose version matches the database', async () => {
    const strategy = makeStrategy(baseUser);
    await expect(
      strategy.validate({ sub: 'user-1', email: 'x', role: 'STUDENT', ver: 3 }),
    ).resolves.toMatchObject({ id: 'user-1' });
  });

  it('rejects a token minted before a session-version increment', async () => {
    const strategy = makeStrategy(baseUser);
    await expect(
      strategy.validate({ sub: 'user-1', email: 'x', role: 'STUDENT', ver: 2 }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('treats a legacy token as version 0', async () => {
    const strategy = makeStrategy(baseUser);
    await expect(
      strategy.validate({ sub: 'user-1', email: 'x', role: 'STUDENT' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('accepts a legacy token while the account has never been revoked', async () => {
    const strategy = makeStrategy({ ...baseUser, sessionVersion: 0 });
    await expect(
      strategy.validate({ sub: 'user-1', email: 'x', role: 'STUDENT' }),
    ).resolves.toMatchObject({ id: 'user-1' });
  });

  it('rejects a passwordless session for an administrator', async () => {
    const strategy = makeStrategy({ ...baseUser, role: 'ADMIN' });
    await expect(
      strategy.validate({
        sub: 'user-1',
        email: 'x',
        role: 'ADMIN',
        ver: 3,
        am: 'EMAIL_LINK',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('accepts a password session for an administrator', async () => {
    const strategy = makeStrategy({ ...baseUser, role: 'SUPER_ADMIN' });
    await expect(
      strategy.validate({
        sub: 'user-1',
        email: 'x',
        role: 'SUPER_ADMIN',
        ver: 3,
        am: 'PASSWORD',
      }),
    ).resolves.toMatchObject({ role: 'SUPER_ADMIN' });
  });

  it('rejects a deactivated account', async () => {
    const strategy = makeStrategy({ ...baseUser, isActive: false });
    await expect(
      strategy.validate({ sub: 'user-1', email: 'x', role: 'STUDENT', ver: 3 }),
    ).rejects.toThrow(UnauthorizedException);
  });
});

describe('JwtStrategy password-only accounts', () => {
  it('rejects a passwordless session for an anatomy reviewer', async () => {
    const strategy = makeStrategy({
      ...baseUser,
      role: 'TEACHER',
      isAnatomyReviewer: true,
    });

    await expect(
      strategy.validate({
        sub: 'user-1',
        email: 'x',
        role: 'TEACHER',
        ver: 3,
        am: 'GOOGLE',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('accepts a password session for an anatomy reviewer', async () => {
    const strategy = makeStrategy({
      ...baseUser,
      role: 'TEACHER',
      isAnatomyReviewer: true,
    });

    await expect(
      strategy.validate({
        sub: 'user-1',
        email: 'x',
        role: 'TEACHER',
        ver: 3,
        am: 'PASSWORD',
      }),
    ).resolves.toMatchObject({ id: 'user-1', isAnatomyReviewer: true });
  });

  it('rejects a session minted before the reviewer flag was turned on', async () => {
    // The token carries no reviewer claim. The row is re-read on every request,
    // so the new flag is what governs access.
    const strategy = makeStrategy({
      ...baseUser,
      role: 'TEACHER',
      isAnatomyReviewer: true,
    });

    await expect(
      strategy.validate({
        sub: 'user-1',
        email: 'x',
        role: 'TEACHER',
        ver: 3,
        am: 'EMAIL_LINK',
      }),
    ).rejects.toThrow('This account must sign in with a password.');
  });
});

describe('JwtStrategy query count', () => {
  it('reads the user once and reuses that row for the session-version check', async () => {
    const { strategy, findUnique } = makeCountingStrategy(baseUser);

    await expect(
      strategy.validate({ sub: 'user-1', email: 'x', role: 'STUDENT', ver: 3 }),
    ).resolves.toMatchObject({ id: 'user-1', sessionVersion: 3 });

    // One request, one user query. The version is compared against the row that
    // query already returned; a second lookup here would double the cost of
    // every authenticated request.
    expect(findUnique).toHaveBeenCalledTimes(1);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      select: expect.objectContaining({
        sessionVersion: true,
        role: true,
        isActive: true,
      }),
    });
  });

  it('does not add a second lookup when the version is stale', async () => {
    const { strategy, findUnique } = makeCountingStrategy({
      ...baseUser,
      sessionVersion: 4,
    });

    await expect(
      strategy.validate({ sub: 'user-1', email: 'x', role: 'STUDENT', ver: 3 }),
    ).rejects.toThrow(UnauthorizedException);

    expect(findUnique).toHaveBeenCalledTimes(1);
  });
});
