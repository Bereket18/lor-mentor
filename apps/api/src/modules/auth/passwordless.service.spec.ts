import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { UsersService } from '../users/users.service';
import type { AuthMailService } from './auth-mail.service';
import type { MailService } from '../mail/mail.service';
import type { AuthRateLimitService } from './auth-rate-limit.service';
import type { AuthService } from './auth.service';
import type { AuthMethodsConfig } from './auth-methods.config';
import type { ConfigService } from '@nestjs/config';
import { PasswordlessAuthService } from './passwordless.service';
import {
  MAX_CHALLENGE_ATTEMPTS,
  PROOF_FAILED_MESSAGE,
  sha256,
} from './auth-policy';

const PROFILE = {
  fullName: 'Test Student',
  phoneNumber: '0911000000',
  departmentId: 'dept-1',
  academicYearId: 'year-1',
};

/** A challenge row with the columns the service reads. */

function buildHarness() {
  const tx = {
    enrollmentGrant: {
      findFirst: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    department: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ id: 'dept-1', isArchived: false }),
    },
    academicYear: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'year-1',
        isArchived: false,
        departmentId: 'dept-1',
      }),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn(),
      create: jest.fn(),
    },
    authChallenge: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({}),
    },
    authIdentity: {
      create: jest.fn().mockResolvedValue({}),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };

  const prisma = {
    authChallenge: {
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      create: jest.fn().mockResolvedValue({}),
      count: jest.fn().mockResolvedValue(0),
    },
    enrollmentGrant: {
      findFirst: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
    },
    authIdentity: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    user: {
      findUnique: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({}),
      create: jest.fn().mockResolvedValue({}),
    },
    auditLog: {
      create: jest.fn().mockResolvedValue({}),
    },
    verificationCode: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(async (arg: unknown) => {
      if (Array.isArray(arg)) return Promise.all(arg);
      return (arg as (client: typeof tx) => Promise<unknown>)(tx);
    }),
  };

  const users = {
    findByEmail: jest.fn().mockResolvedValue(null),
  };
  const mail = {
    enqueue: jest.fn().mockResolvedValue(undefined),
  };
  const limits = {
    consumeAddressDelivery: jest.fn().mockResolvedValue({ allowed: true }),
  };
  const methods = {
    emailLinkEnabled: true,
    googleEnabled: false,
    codePepper: () => 'p'.repeat(48),
    rateKeySecret: () => 'r'.repeat(48),
  };
  const auth = {
    issueSession: jest.fn().mockResolvedValue({
      accessToken: 'access',
      refreshToken: 'refresh',
    }),
  };
  const config = {
    get: jest.fn().mockReturnValue('https://app.example.com'),
  };
  const notificationMail = {
    sendLegacyPasswordRecoveryNotice: jest.fn().mockResolvedValue(undefined),
  };

  const service = new PasswordlessAuthService(
    prisma as unknown as PrismaService,
    users as unknown as UsersService,
    mail as unknown as AuthMailService,
    methods as unknown as AuthMethodsConfig,
    limits as unknown as AuthRateLimitService,
    auth as unknown as AuthService,
    config as unknown as ConfigService,
    notificationMail as unknown as MailService,
  );

  return {
    service,
    prisma,
    tx,
    users,
    mail,
    notificationMail,
    limits,
    methods,
    auth,
    config,
  };
}

function grantRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'grant-1',
    tokenHash: sha256('grant-token-value-long-enough'),
    email: 'student@example.com',
    userId: null,
    method: 'EMAIL_LINK',
    browserNonceHash: 'nonce-hash',
    legacyPasswordRecovery: false,
    returnPath: null,
    consumedAt: null,
    expiresAt: new Date(Date.now() + 600_000),
    createdAt: new Date(),
    ...overrides,
  };
}

const GRANT_TOKEN = 'grant-token-value-long-enough';

describe('PasswordlessAuthService initiation', () => {
  it('returns the same observable shape for eligible and suppressed addresses', async () => {
    const { service, prisma, tx, users, mail } = buildHarness();

    const unknown = await service.startEmail('new@example.com');

    users.findByEmail.mockResolvedValue({
      id: 'admin-1',
      role: 'ADMIN',
      isActive: true,
    });
    const admin = await service.startEmail('admin@example.com');

    expect(Object.keys(admin.result).sort()).toEqual(
      Object.keys(unknown.result).sort(),
    );
    expect(admin.result.message).toBe(unknown.result.message);
    expect(admin.result.retryAfterSeconds).toBe(
      unknown.result.retryAfterSeconds,
    );
    expect(admin.browserNonce).toEqual(expect.any(String));
    expect(unknown.browserNonce).toEqual(expect.any(String));

    // The decoy row still exists, but only the worker knows not to send it.
    expect(tx.authChallenge.create).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    const createCalls = tx.authChallenge.create.mock.calls as Array<
      [{ data: { deliverable: boolean; email: string } }]
    >;
    const decoy = createCalls[1][0];
    expect(decoy.data).toMatchObject({
      deliverable: false,
      email: 'admin@example.com',
    });
    expect(mail.enqueue).toHaveBeenLastCalledWith(
      expect.objectContaining({ deliverable: false, to: 'admin@example.com' }),
    );
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_PASSWORDLESS_ADMIN_REFUSED',
    );
  });

  it('suppresses an anatomy reviewer and records the reviewer refusal', async () => {
    const { service, prisma, tx, users, mail } = buildHarness();
    users.findByEmail.mockResolvedValue({
      id: 'reviewer-1',
      role: 'TEACHER',
      isActive: true,
      isAnatomyReviewer: true,
    });

    const started = await service.startEmail('reviewer@example.com');

    expect(started.browserNonce).toEqual(expect.any(String));
    const createCalls = tx.authChallenge.create.mock.calls as Array<
      [{ data: { deliverable: boolean; email: string } }]
    >;
    expect(createCalls[0][0].data).toMatchObject({
      deliverable: false,
      email: 'reviewer@example.com',
    });
    expect(mail.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ deliverable: false }),
    );
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string; meta?: Record<string, unknown> } }]
    >;
    const actions = audits.map((call) => call[0].data.action);
    expect(actions).toContain('AUTH_PASSWORDLESS_REVIEWER_REFUSED');
    expect(actions).not.toContain('AUTH_PASSWORDLESS_ADMIN_REFUSED');
    const suppressed = audits.find(
      (call) => call[0].data.action === 'AUTH_EMAIL_SUPPRESSED',
    );
    expect(suppressed?.[0].data.meta).toMatchObject({ reason: 'REVIEWER' });
  });

  it('marks an inactive account as non-deliverable without changing the response', async () => {
    const { service, users, mail } = buildHarness();
    users.findByEmail.mockResolvedValue({
      id: 'user-1',
      role: 'STUDENT',
      isActive: false,
    });

    const started = await service.startEmail('inactive@example.com');

    expect(started.browserNonce).toEqual(expect.any(String));
    expect(mail.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ deliverable: false }),
    );
  });

  it('reuses the active challenge and rotates the binding during cooldown', async () => {
    const { service, prisma, tx, mail } = buildHarness();
    prisma.authChallenge.findFirst.mockResolvedValue({
      id: 'active-challenge',
      createdAt: new Date(),
    });

    const started = await service.startEmail('student@example.com');

    expect(started.result.challengeId).toBe('active-challenge');
    expect(started.browserNonce).toEqual(expect.any(String));
    const updateCalls = prisma.authChallenge.update.mock.calls as Array<
      [{ where: { id: string }; data: { browserNonceHash: string } }]
    >;
    expect(updateCalls[0][0].where).toEqual({ id: 'active-challenge' });
    expect(updateCalls[0][0].data.browserNonceHash).toMatch(/^[a-f0-9]{64}$/);
    expect(tx.authChallenge.create).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(mail.enqueue).not.toHaveBeenCalled();
  });

  it('creates a deliverable challenge for an eligible address', async () => {
    const { service, tx, mail } = buildHarness();

    await service.startEmail('student@example.com');

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const createdCalls = tx.authChallenge.create.mock.calls as Array<
      [{ data: { deliverable: boolean; purpose: string; email: string } }]
    >;
    const created = createdCalls[0][0];
    expect(created.data).toMatchObject({
      deliverable: true,
      purpose: 'SIGNUP',
      email: 'student@example.com',
    });
    expect(mail.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        deliverable: true,
        purpose: 'SIGNUP',
        to: 'student@example.com',
      }),
    );
  });

  it('fails closed when the cross-instance limiter is unavailable', async () => {
    const { service, tx, limits, mail } = buildHarness();
    limits.consumeAddressDelivery.mockRejectedValue(
      new ServiceUnavailableException('Sign-in is not available right now'),
    );

    await expect(service.startEmail('student@example.com')).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(tx.authChallenge.create).not.toHaveBeenCalled();
    expect(mail.enqueue).not.toHaveBeenCalled();
  });

  it('suppresses a resend for an anatomy reviewer who gained the flag later', async () => {
    const { service, prisma, users, mail } = buildHarness();
    const nonce = 'browser-nonce-value-long-enough';
    prisma.authChallenge.findUnique.mockResolvedValue({
      id: 'challenge-identifier-1',
      purpose: 'SIGNUP',
      email: 'reviewer@example.com',
      userId: 'reviewer-1',
      linkTokenHash: sha256('link-token-value-long-enough'),
      browserNonceHash: sha256(nonce),
      returnPath: null,
      consumedAt: null,
      supersededAt: null,
      attempts: 0,
      createdAt: new Date(Date.now() - 10 * 60_000),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    // The grant that made this account a reviewer landed after the first email.
    users.findByEmail.mockResolvedValue({
      id: 'reviewer-1',
      role: 'TEACHER',
      isActive: true,
      isAnatomyReviewer: true,
    });

    await service.resendEmail('challenge-identifier-1', nonce);

    expect(mail.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ deliverable: false }),
    );
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string; meta?: Record<string, unknown> } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_PASSWORDLESS_REVIEWER_REFUSED',
    );
    const suppressed = audits.find(
      (call) => call[0].data.action === 'AUTH_EMAIL_SUPPRESSED',
    );
    expect(suppressed?.[0].data.meta).toMatchObject({ reason: 'REVIEWER' });
  });
});

describe('PasswordlessAuthService.finalize reviewer refusal', () => {
  it('refuses a verified link when the account became a reviewer after issuance', async () => {
    const { service, prisma, auth } = buildHarness();
    const linkToken = 'link-token-value-long-enough';
    prisma.authChallenge.findUnique.mockResolvedValue({
      id: 'challenge-identifier-1',
      purpose: 'SIGNUP',
      email: 'reviewer@example.com',
      userId: 'reviewer-1',
      linkTokenHash: sha256(linkToken),
      browserNonceHash: sha256('browser-nonce-value-long-enough'),
      returnPath: null,
      consumedAt: null,
      supersededAt: null,
      attempts: 0,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    prisma.authChallenge.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findUnique.mockResolvedValue({
      id: 'reviewer-1',
      email: 'reviewer@example.com',
      role: 'TEACHER',
      isActive: true,
      isAnatomyReviewer: true,
    });

    await expect(
      service.confirmLink('challenge-identifier-1', linkToken),
    ).rejects.toThrow(BadRequestException);

    expect(auth.issueSession).not.toHaveBeenCalled();
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_PASSWORDLESS_REVIEWER_REFUSED',
    );
  });
});

describe('PasswordlessAuthService.confirmLink legacy recovery', () => {
  it('recovers an unverified legacy password, preserves the audit, notifies by email and marks the profile grant', async () => {
    const { service, prisma, auth, notificationMail } = buildHarness();
    const linkToken = 'legacy-link-token-value-long-enough';
    const user = {
      id: 'legacy-user',
      email: 'legacy@example.com',
      fullName: 'Legacy User',
      role: 'STUDENT',
      isActive: true,
      isEmailVerified: false,
      isAnatomyReviewer: false,
      passwordLoginEnabled: true,
      profileCompletedAt: new Date(),
      sessionVersion: 1,
    };
    prisma.authChallenge.findUnique.mockResolvedValue({
      id: 'legacy-challenge-identifier',
      purpose: 'LOGIN',
      email: user.email,
      userId: user.id,
      linkTokenHash: sha256(linkToken),
      browserNonceHash: sha256('browser-nonce-value-long-enough'),
      returnPath: null,
      consumedAt: null,
      supersededAt: null,
      attempts: 0,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    prisma.authChallenge.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findUnique.mockResolvedValue(user);
    prisma.enrollmentGrant.create.mockResolvedValue({});
    const notice = notificationMail.sendLegacyPasswordRecoveryNotice;
    notice.mockClear();

    const completion = await service.confirmLink(
      'legacy-challenge-identifier',
      linkToken,
    );

    expect(completion).toMatchObject({
      next: 'complete_profile',
      recoveredLegacyPassword: true,
    });
    expect(notice).toHaveBeenCalledWith('legacy@example.com');
    const recoveryCalls = prisma.user.update.mock.calls as Array<
      [{ data: Record<string, unknown> }]
    >;
    expect(recoveryCalls[0][0].data).toMatchObject({
      passwordLoginEnabled: false,
      isEmailVerified: true,
      sessionVersion: { increment: 1 },
    });
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_PREHIJACK_RECOVERED',
    );
    const grantCalls = prisma.enrollmentGrant.create.mock.calls as Array<
      [{ data: Record<string, unknown> }]
    >;
    expect(grantCalls[0][0].data).toMatchObject({
      legacyPasswordRecovery: true,
      userId: 'legacy-user',
    });
    expect(auth.issueSession).not.toHaveBeenCalled();
  });

  it('keeps recovery available and audits an SMTP failure', async () => {
    const { service, prisma, notificationMail } = buildHarness();
    const linkToken = 'legacy-link-token-value-long-enough';
    prisma.authChallenge.findUnique.mockResolvedValue({
      id: 'legacy-challenge-identifier',
      purpose: 'LOGIN',
      email: 'legacy@example.com',
      userId: 'legacy-user',
      linkTokenHash: sha256(linkToken),
      browserNonceHash: sha256('browser-nonce-value-long-enough'),
      returnPath: null,
      consumedAt: null,
      supersededAt: null,
      attempts: 0,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    prisma.authChallenge.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findUnique.mockResolvedValue({
      id: 'legacy-user',
      email: 'legacy@example.com',
      fullName: 'Legacy User',
      role: 'STUDENT',
      isActive: true,
      isEmailVerified: false,
      isAnatomyReviewer: false,
      passwordLoginEnabled: true,
      profileCompletedAt: new Date(),
      sessionVersion: 1,
    });
    notificationMail.sendLegacyPasswordRecoveryNotice.mockRejectedValue(
      new Error('SMTP unavailable'),
    );

    await expect(
      service.confirmLink('legacy-challenge-identifier', linkToken),
    ).resolves.toMatchObject({
      next: 'complete_profile',
      recoveredLegacyPassword: true,
    });
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toEqual(
      expect.arrayContaining([
        'AUTH_PREHIJACK_RECOVERED',
        'AUTH_PREHIJACK_NOTICE_FAILED',
      ]),
    );
  });
});

describe('PasswordlessAuthService.completeProfile', () => {
  function profileHarness() {
    const harness = buildHarness();
    const grant = grantRow();
    harness.prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    harness.tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    return { ...harness, grant };
  }

  it('refuses an administrator before mutating the account or consuming the grant', async () => {
    const { service, tx, prisma } = profileHarness();
    const grant = grantRow({ userId: 'admin-1' });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.findUnique.mockResolvedValue({ id: 'admin-1' });
    tx.$queryRaw.mockResolvedValue([
      { id: 'admin-1', role: 'ADMIN', isActive: true },
    ]);

    await expect(service.completeProfile(GRANT_TOKEN, PROFILE)).rejects.toThrow(
      BadRequestException,
    );

    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.enrollmentGrant.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an anatomy reviewer before mutating the account or consuming the grant', async () => {
    const { service, tx, prisma } = profileHarness();
    const grant = grantRow({ userId: 'reviewer-1' });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.findUnique.mockResolvedValue({ id: 'reviewer-1' });
    tx.$queryRaw.mockResolvedValue([
      {
        id: 'reviewer-1',
        role: 'TEACHER',
        isActive: true,
        isAnatomyReviewer: true,
      },
    ]);

    await expect(service.completeProfile(GRANT_TOKEN, PROFILE)).rejects.toThrow(
      BadRequestException,
    );

    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.enrollmentGrant.updateMany).not.toHaveBeenCalled();
  });

  it('refuses an inactive account', async () => {
    const { service, tx, prisma } = profileHarness();
    const grant = grantRow({ userId: 'user-1' });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.findUnique.mockResolvedValue({ id: 'user-1' });
    tx.$queryRaw.mockResolvedValue([
      { id: 'user-1', role: 'STUDENT', isActive: false },
    ]);

    await expect(
      service.completeProfile(GRANT_TOKEN, {
        ...PROFILE,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('refuses a newcomer grant when an account appeared for the address', async () => {
    const { service, tx } = profileHarness();
    tx.user.findUnique.mockResolvedValue({ id: 'someone-else' });
    tx.$queryRaw.mockResolvedValue([
      { id: 'someone-else', role: 'STUDENT', isActive: true },
    ]);

    await expect(service.completeProfile(GRANT_TOKEN, PROFILE)).rejects.toThrow(
      ConflictException,
    );
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('refuses a recovery grant when its user has vanished', async () => {
    const { service, tx, prisma } = profileHarness();
    const grant = grantRow({ userId: 'missing-user' });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.findUnique.mockResolvedValue(null);

    await expect(service.completeProfile(GRANT_TOKEN, PROFILE)).rejects.toThrow(
      ConflictException,
    );
    expect(tx.user.create).not.toHaveBeenCalled();
  });

  it('creates a new account only after consuming the grant', async () => {
    const { service, tx, auth } = profileHarness();
    tx.user.create.mockResolvedValue({
      id: 'new-user',
      email: 'student@example.com',
      fullName: PROFILE.fullName,
      role: 'STUDENT',
    });

    const result = await service.completeProfile(GRANT_TOKEN, PROFILE);

    expect(result.next).toBe('signed_in');
    expect(auth.issueSession).toHaveBeenCalledWith('new-user', 'EMAIL_LINK');
    expect(tx.enrollmentGrant.updateMany).toHaveBeenCalledTimes(1);
    expect(
      tx.enrollmentGrant.updateMany.mock.invocationCallOrder[0],
    ).toBeLessThan(tx.user.create.mock.invocationCallOrder[0]);
    const createCalls = tx.user.create.mock.calls as Array<
      [{ data: Record<string, unknown> }]
    >;
    expect(createCalls[0][0].data).toMatchObject({
      email: 'student@example.com',
      role: 'STUDENT',
      passwordLoginEnabled: false,
    });
  });

  it('updates an existing recovery target without changing its password policy', async () => {
    const { service, tx, prisma } = profileHarness();
    const grant = grantRow({ userId: 'user-1' });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.findUnique.mockResolvedValue({ id: 'user-1' });
    tx.$queryRaw.mockResolvedValue([
      { id: 'user-1', role: 'STUDENT', isActive: true },
    ]);
    tx.user.update.mockResolvedValue({
      id: 'user-1',
      email: 'student@example.com',
      fullName: PROFILE.fullName,
      role: 'STUDENT',
    });

    const result = await service.completeProfile(GRANT_TOKEN, PROFILE);

    expect(result.next).toBe('signed_in');
    const updateCalls = tx.user.update.mock.calls as Array<
      [{ data: Record<string, unknown> }]
    >;
    const update = updateCalls[0][0];
    expect(update.data).not.toHaveProperty('passwordLoginEnabled');
    expect(update.data).toMatchObject({
      fullName: PROFILE.fullName,
      isEmailVerified: true,
    });
  });

  it('returns the recovery notice only for a grant created by legacy recovery', async () => {
    const { service, tx, prisma } = profileHarness();
    const grant = grantRow({
      userId: 'user-1',
      legacyPasswordRecovery: true,
    });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.findUnique.mockResolvedValue({ id: 'user-1' });
    tx.$queryRaw.mockResolvedValue([
      { id: 'user-1', role: 'STUDENT', isActive: true },
    ]);
    tx.user.update.mockResolvedValue({
      id: 'user-1',
      email: 'student@example.com',
      fullName: PROFILE.fullName,
      role: 'STUDENT',
    });

    const recovered = await service.completeProfile(GRANT_TOKEN, PROFILE);

    expect(recovered).toMatchObject({
      next: 'signed_in',
      recoveredLegacyPassword: true,
    });

    // An ordinary passwordless signup keeps the same grant shape but must not
    // claim that a password was disabled.
    const ordinaryGrant = grantRow({ userId: 'user-1' });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(ordinaryGrant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(ordinaryGrant);

    const ordinary = await service.completeProfile(GRANT_TOKEN, PROFILE);

    expect(ordinary).not.toHaveProperty('recoveredLegacyPassword');
  });

  it('maps a create race to a conflict', async () => {
    const { service, tx } = profileHarness();
    tx.user.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(service.completeProfile(GRANT_TOKEN, PROFILE)).rejects.toThrow(
      ConflictException,
    );
  });

  it('rejects a grant that was consumed concurrently', async () => {
    const { service, tx } = profileHarness();
    tx.enrollmentGrant.findFirst.mockResolvedValue(null);

    await expect(service.completeProfile(GRANT_TOKEN, PROFILE)).rejects.toThrow(
      BadRequestException,
    );
    expect(tx.user.findUnique).not.toHaveBeenCalled();
  });

  it('links the Google identity while completing a Google grant', async () => {
    const { service, tx, prisma, methods } = profileHarness();
    methods.googleEnabled = true;
    const grant = grantRow({
      method: 'GOOGLE',
      googleSubject: 'google-subject-123',
    });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.create.mockResolvedValue({
      id: 'new-user',
      email: 'student@example.com',
      fullName: PROFILE.fullName,
      role: 'STUDENT',
    });

    const result = await service.completeProfile(GRANT_TOKEN, PROFILE);

    expect(result.next).toBe('signed_in');
    expect(tx.authIdentity.create).toHaveBeenCalledWith({
      data: {
        userId: 'new-user',
        provider: 'GOOGLE',
        subject: 'google-subject-123',
      },
    });
  });

  it('does not create an identity for an email-link grant', async () => {
    const { service, tx } = profileHarness();
    tx.user.create.mockResolvedValue({
      id: 'new-user',
      email: 'student@example.com',
      fullName: PROFILE.fullName,
      role: 'STUDENT',
    });

    await service.completeProfile(GRANT_TOKEN, PROFILE);

    expect(tx.authIdentity.create).not.toHaveBeenCalled();
  });

  it('maps a duplicate Google link to a conflict', async () => {
    const { service, tx, prisma, methods } = profileHarness();
    methods.googleEnabled = true;
    const grant = grantRow({
      method: 'GOOGLE',
      googleSubject: 'google-subject-123',
    });
    prisma.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.enrollmentGrant.findFirst.mockResolvedValue(grant);
    tx.user.create.mockResolvedValue({
      id: 'new-user',
      email: 'student@example.com',
      fullName: PROFILE.fullName,
      role: 'STUDENT',
    });
    tx.authIdentity.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );

    await expect(service.completeProfile(GRANT_TOKEN, PROFILE)).rejects.toThrow(
      ConflictException,
    );
  });
});

describe('PasswordlessAuthService.completeGoogleSignIn', () => {
  const IDENTITY = {
    email: 'student@example.com',
    subject: 'google-subject-123',
    returnPath: null as string | null,
  };

  function linkedUser(overrides: Record<string, unknown> = {}) {
    return {
      id: 'user-1',
      email: 'student@example.com',
      fullName: 'Test Student',
      role: 'STUDENT',
      isActive: true,
      profileCompletedAt: new Date(),
      passwordLoginEnabled: false,
      ...overrides,
    };
  }

  it('signs in a linked, eligible user with a GOOGLE session', async () => {
    const { service, prisma, auth } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue({
      user: linkedUser(),
    });

    const result = await service.completeGoogleSignIn(IDENTITY);

    expect(result.next).toBe('signed_in');
    expect(auth.issueSession).toHaveBeenCalledWith('user-1', 'GOOGLE');
    expect(prisma.authIdentity.findUnique).toHaveBeenCalledWith({
      where: {
        provider_subject: { provider: 'GOOGLE', subject: 'google-subject-123' },
      },
      include: { user: true },
    });
  });

  it('refuses a linked administrator', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue({
      user: linkedUser({ id: 'admin-1', role: 'ADMIN' }),
    });

    await expect(service.completeGoogleSignIn(IDENTITY)).rejects.toThrow(
      BadRequestException,
    );
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_PASSWORDLESS_ADMIN_REFUSED',
    );
  });

  it('refuses a linked anatomy reviewer', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue({
      user: linkedUser({
        id: 'reviewer-1',
        role: 'TEACHER',
        isAnatomyReviewer: true,
      }),
    });

    await expect(service.completeGoogleSignIn(IDENTITY)).rejects.toThrow(
      BadRequestException,
    );
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_PASSWORDLESS_REVIEWER_REFUSED',
    );
  });

  it('refuses a linked inactive account', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue({
      user: linkedUser({ isActive: false }),
    });

    await expect(service.completeGoogleSignIn(IDENTITY)).rejects.toThrow(
      BadRequestException,
    );
  });

  it('issues a profile grant for a Google newcomer without creating a user', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue(null);

    const result = await service.completeGoogleSignIn(IDENTITY);

    expect(result).toEqual({
      next: 'complete_profile',
      redirectTo: '/complete-profile',
      grantToken: expect.any(String),
    });
    const createCalls = prisma.enrollmentGrant.create.mock.calls as Array<
      [
        {
          data: {
            method: string;
            googleSubject: string;
            userId: string | null;
          };
        },
      ]
    >;
    expect(createCalls[0][0].data).toMatchObject({
      method: 'GOOGLE',
      googleSubject: 'google-subject-123',
      userId: null,
    });
  });

  it('never merges by email: an existing local account fails safely', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue({ id: 'existing-user' });

    await expect(service.completeGoogleSignIn(IDENTITY)).rejects.toThrow(
      ConflictException,
    );
    // The one non-uniform failure: it points at the method that will work
    // instead of the generic retry message, and it is safe to name the address
    // because Google has already verified the caller controls it.
    await expect(service.completeGoogleSignIn(IDENTITY)).rejects.toThrow(
      /link Google from your profile/,
    );
    expect(prisma.enrollmentGrant.create).not.toHaveBeenCalled();
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_GOOGLE_EMAIL_CONFLICT',
    );
  });

  it('normalises the verified email before any lookup', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue(null);

    await service.completeGoogleSignIn({
      email: 'Student@Example.com',
      subject: 'google-subject-123',
      returnPath: null,
    });

    expect(prisma.user.findUnique).toHaveBeenCalledWith({
      where: { email: 'student@example.com' },
      select: { id: true },
    });
  });

  it('resolves a linked account by subject even when the Google email changed', async () => {
    const { service, prisma, auth } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue({
      user: linkedUser({ email: 'original@example.com' }),
    });

    const result = await service.completeGoogleSignIn({
      email: 'renamed@example.com',
      subject: 'google-subject-123',
      returnPath: null,
    });

    expect(result.next).toBe('signed_in');
    expect(auth.issueSession).toHaveBeenCalledWith('user-1', 'GOOGLE');
    // The subject is the key; the claim never rewrites the local address.
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('never writes the Google claim onto a local account', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue(null);
    prisma.user.findUnique.mockResolvedValue({ id: 'existing-user' });

    await expect(
      service.completeGoogleSignIn({
        email: 'student@example.com',
        subject: 'google-subject-123',
        returnPath: null,
      }),
    ).rejects.toThrow(ConflictException);

    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('sends a linked account with an unfinished profile back to the profile step', async () => {
    const { service, prisma } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue({
      user: linkedUser({
        profileCompletedAt: null,
        passwordLoginEnabled: false,
      }),
    });

    const result = await service.completeGoogleSignIn(IDENTITY);

    expect(result).toEqual({
      next: 'complete_profile',
      redirectTo: '/complete-profile',
      grantToken: expect.any(String),
    });
    const createCalls = prisma.enrollmentGrant.create.mock.calls as Array<
      [{ data: { method: string; googleSubject: string; userId: string } }]
    >;
    expect(createCalls[0][0].data).toMatchObject({
      method: 'GOOGLE',
      googleSubject: 'google-subject-123',
      userId: 'user-1',
    });
  });

  it('signs in a linked account that also has password login enabled', async () => {
    const { service, prisma, auth } = buildHarness();
    prisma.authIdentity.findUnique.mockResolvedValue({
      user: linkedUser({ passwordLoginEnabled: true }),
    });

    const result = await service.completeGoogleSignIn(IDENTITY);

    expect(result.next).toBe('signed_in');
    expect(auth.issueSession).toHaveBeenCalledWith('user-1', 'GOOGLE');
    expect(prisma.enrollmentGrant.create).not.toHaveBeenCalled();
  });
});

describe('PasswordlessAuthService prior refresh revocation', () => {
  it('does nothing when the browser presented no refresh token', async () => {
    const { service, auth } = buildHarness();
    const verify = jest.fn();
    (auth as unknown as Record<string, jest.Mock>).verifyRefreshToken = verify;

    await expect(
      service.revokePresentedRefreshToken(undefined, 'user-1'),
    ).resolves.toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });

  it('ignores a token that cannot be verified', async () => {
    const { service, auth } = buildHarness();
    const mocked = auth as unknown as Record<string, jest.Mock>;
    mocked.verifyRefreshToken = jest.fn().mockRejectedValue(new Error('bad'));
    mocked.revokeRefreshPayload = jest.fn();

    await expect(
      service.revokePresentedRefreshToken('stale-token', 'user-1'),
    ).resolves.toBe(false);
    expect(mocked.revokeRefreshPayload).not.toHaveBeenCalled();
  });

  it('revokes the presented token and reports a same-user sign-in', async () => {
    const { service, auth } = buildHarness();
    const mocked = auth as unknown as Record<string, jest.Mock>;
    const payload = { sub: 'user-1', jti: 'jti-1', exp: 2_000_000_000 };
    mocked.verifyRefreshToken = jest.fn().mockResolvedValue(payload);
    mocked.revokeRefreshPayload = jest.fn().mockResolvedValue(undefined);

    await expect(
      service.revokePresentedRefreshToken('old-token', 'user-1'),
    ).resolves.toBe(false);
    expect(mocked.revokeRefreshPayload).toHaveBeenCalledWith(payload);
  });

  it('reports a different account after revoking its token', async () => {
    const { service, auth } = buildHarness();
    const mocked = auth as unknown as Record<string, jest.Mock>;
    mocked.verifyRefreshToken = jest
      .fn()
      .mockResolvedValue({ sub: 'user-2', jti: 'jti-2', exp: 2_000_000_000 });
    mocked.revokeRefreshPayload = jest.fn().mockResolvedValue(undefined);

    await expect(
      service.revokePresentedRefreshToken('old-token', 'user-1'),
    ).resolves.toBe(true);
  });

  it('propagates a revocation failure so the caller does not claim success', async () => {
    const { service, auth } = buildHarness();
    const mocked = auth as unknown as Record<string, jest.Mock>;
    mocked.verifyRefreshToken = jest
      .fn()
      .mockResolvedValue({ sub: 'user-1', jti: 'jti-1', exp: 2_000_000_000 });
    mocked.revokeRefreshPayload = jest
      .fn()
      .mockRejectedValue(new Error('redis down'));

    await expect(
      service.revokePresentedRefreshToken('old-token', 'user-1'),
    ).rejects.toThrow('redis down');
  });
});

describe('PasswordlessAuthService.confirmLink attempts', () => {
  it('reserves a per-challenge attempt before comparing the link handle', async () => {
    const { service, prisma } = buildHarness();
    const id = 'challenge-0000000000000001';
    prisma.authChallenge.findUnique.mockResolvedValue({
      id,
      userId: 'user-1',
      email: 'student@example.com',
      linkTokenHash: sha256('the-real-link-token-value-long-enough'),
      codeHash: 'h',
      browserNonceHash: 'b',
      consumedAt: null,
      supersededAt: null,
      attempts: 0,
      expiresAt: new Date(Date.now() + 600_000),
    });
    prisma.authChallenge.updateMany.mockResolvedValue({ count: 1 });

    await expect(service.confirmLink(id, 'A'.repeat(43))).rejects.toThrow(
      BadRequestException,
    );

    expect(prisma.authChallenge.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { attempts: { increment: 1 } },
        where: expect.objectContaining({
          id,
          consumedAt: null,
          supersededAt: null,
        }),
      }),
    );
    const actions = (
      prisma.auditLog.create.mock.calls as Array<[{ data: { action: string } }]>
    ).map((call) => call[0].data.action);
    expect(actions).toContain('AUTH_CHALLENGE_REJECTED');
  });

  it('refuses once the per-challenge attempt budget is spent', async () => {
    const { service, prisma } = buildHarness();
    const id = 'challenge-0000000000000002';
    prisma.authChallenge.findUnique.mockResolvedValue({
      id,
      userId: 'user-1',
      email: 'student@example.com',
      linkTokenHash: sha256('the-real-link-token-value-long-enough'),
      codeHash: 'h',
      browserNonceHash: 'b',
      consumedAt: null,
      supersededAt: null,
      attempts: MAX_CHALLENGE_ATTEMPTS,
      expiresAt: new Date(Date.now() + 600_000),
    });
    // The conditional UPDATE matched nothing: the budget is exhausted.
    prisma.authChallenge.updateMany.mockResolvedValue({ count: 0 });

    await expect(service.confirmLink(id, 'A'.repeat(43))).rejects.toThrow(
      BadRequestException,
    );
    // Rejected before the comparison, so no proof-failure audit is written.
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });
});

describe('PasswordlessAuthService.previewLink', () => {
  const ID = 'challenge-preview-000000000001';
  const TOKEN = 'the-real-link-token-value-long-enough';
  const CREATED_AT = new Date('2026-01-02T03:04:05.000Z');

  function liveChallenge(overrides: Record<string, unknown> = {}) {
    return {
      id: ID,
      userId: 'user-1',
      email: 'student@example.com',
      linkTokenHash: sha256(TOKEN),
      codeHash: 'h',
      browserNonceHash: 'b',
      consumedAt: null,
      supersededAt: null,
      attempts: 0,
      createdAt: CREATED_AT,
      expiresAt: new Date(Date.now() + 600_000),
      ...overrides,
    };
  }

  it('returns only the target address and request time, without consuming or spending an attempt', async () => {
    const { service, prisma } = buildHarness();
    prisma.authChallenge.findUnique.mockResolvedValue(liveChallenge());

    const preview = await service.previewLink(ID, TOKEN);

    expect(preview).toEqual({
      email: 'student@example.com',
      requestedAt: CREATED_AT.toISOString(),
    });
    expect(Object.keys(preview).sort()).toEqual(['email', 'requestedAt']);
    expect(prisma.authChallenge.updateMany).not.toHaveBeenCalled();
    expect(prisma.authChallenge.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('answers the uniform proof failure for a wrong token and reveals nothing', async () => {
    const { service, prisma } = buildHarness();
    prisma.authChallenge.findUnique.mockResolvedValue(liveChallenge());

    await expect(service.previewLink(ID, 'A'.repeat(43))).rejects.toThrow(
      new BadRequestException(PROOF_FAILED_MESSAGE),
    );
    expect(prisma.authChallenge.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('treats expired, consumed and superseded links exactly like a wrong token', async () => {
    for (const overrides of [
      { expiresAt: new Date(Date.now() - 1_000) },
      { consumedAt: new Date() },
      { supersededAt: new Date() },
    ]) {
      const { service, prisma } = buildHarness();
      prisma.authChallenge.findUnique.mockResolvedValue(
        liveChallenge(overrides),
      );

      await expect(service.previewLink(ID, TOKEN)).rejects.toThrow(
        new BadRequestException(PROOF_FAILED_MESSAGE),
      );
      expect(prisma.authChallenge.updateMany).not.toHaveBeenCalled();
      expect(prisma.auditLog.create).not.toHaveBeenCalled();
    }
  });

  it('does not answer for a missing handle or a too-short secret', async () => {
    const { service, prisma } = buildHarness();
    prisma.authChallenge.findUnique.mockResolvedValue(null);

    await expect(service.previewLink(ID, TOKEN)).rejects.toThrow(
      new BadRequestException(PROOF_FAILED_MESSAGE),
    );
    await expect(service.previewLink(ID, 'short')).rejects.toThrow(
      new BadRequestException(PROOF_FAILED_MESSAGE),
    );
  });

  it('fails closed when email sign-in is disabled', async () => {
    const { service, methods } = buildHarness();
    methods.emailLinkEnabled = false;

    await expect(service.previewLink(ID, TOKEN)).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});

describe('PasswordlessAuthService.grantStatus', () => {
  it('answers 404 for an invalid, expired or consumed grant', async () => {
    const { service } = buildHarness();

    await expect(
      service.grantStatus('a-long-enough-grant-token'),
    ).rejects.toThrow(NotFoundException);
  });

  it('returns only the safe status fields for a live grant', async () => {
    const { service, prisma } = buildHarness();
    const expiresAt = new Date(Date.now() + 600_000);
    prisma.enrollmentGrant.findFirst.mockResolvedValue({
      id: 'grant-1',
      tokenHash: sha256('a-long-enough-grant-token'),
      email: 'student@example.com',
      userId: null,
      method: 'EMAIL_LINK',
      googleSubject: null,
      browserNonceHash: 'nonce-hash',
      returnPath: null,
      expiresAt,
      consumedAt: null,
      createdAt: new Date(),
    });

    await expect(
      service.grantStatus('a-long-enough-grant-token'),
    ).resolves.toEqual({
      email: 'student@example.com',
      existingAccount: false,
      expiresAt,
    });
  });
});

describe('PasswordlessAuthService.linkGoogleIdentity', () => {
  const student = {
    id: 'user-1',
    role: 'STUDENT',
    isActive: true,
    isAnatomyReviewer: false,
  };

  it('links the verified subject and audits it', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue(student);

    await expect(
      service.linkGoogleIdentity({
        userId: 'user-1',
        email: 'student@example.com',
        subject: 'google-subject-123',
      }),
    ).resolves.toEqual({
      next: 'linked',
      redirectTo: '/profile',
      provider: 'GOOGLE',
    });
    const create = prisma.authIdentity.create.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(create.data).toMatchObject({
      userId: 'user-1',
      provider: 'GOOGLE',
      subject: 'google-subject-123',
    });
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_GOOGLE_IDENTITY_LINKED',
    );
  });

  it('treats relinking the same Google account as a no-op', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue(student);
    prisma.authIdentity.findUnique.mockResolvedValueOnce({
      subject: 'google-subject-123',
    });

    await expect(
      service.linkGoogleIdentity({
        userId: 'user-1',
        email: 'student@example.com',
        subject: 'google-subject-123',
      }),
    ).resolves.toMatchObject({ next: 'linked' });
    expect(prisma.authIdentity.create).not.toHaveBeenCalled();
  });

  it('refuses to replace a different linked Google account', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue(student);
    prisma.authIdentity.findUnique.mockResolvedValueOnce({
      subject: 'a-different-subject',
    });

    await expect(
      service.linkGoogleIdentity({
        userId: 'user-1',
        email: 'student@example.com',
        subject: 'google-subject-123',
      }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.authIdentity.create).not.toHaveBeenCalled();
  });

  it('refuses a Google account already linked elsewhere', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue(student);
    prisma.authIdentity.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ userId: 'another-user' });

    await expect(
      service.linkGoogleIdentity({
        userId: 'user-1',
        email: 'student@example.com',
        subject: 'google-subject-123',
      }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.authIdentity.create).not.toHaveBeenCalled();
  });

  it('refuses to link Google to a password-only account', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue({ ...student, role: 'ADMIN' });

    await expect(
      service.linkGoogleIdentity({
        userId: 'user-1',
        email: 'admin@example.com',
        subject: 'google-subject-123',
      }),
    ).rejects.toThrow(ConflictException);
    expect(prisma.authIdentity.create).not.toHaveBeenCalled();
  });

  it('refuses to link an inactive account', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue({ ...student, isActive: false });

    await expect(
      service.linkGoogleIdentity({
        userId: 'user-1',
        email: 'student@example.com',
        subject: 'google-subject-123',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.authIdentity.create).not.toHaveBeenCalled();
  });
});

describe('PasswordlessAuthService.unlinkGoogleIdentity', () => {
  it('removes the link and audits it when a password still works', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      passwordLoginEnabled: true,
    });
    prisma.authIdentity.findUnique.mockResolvedValue({ id: 'identity-1' });

    await expect(service.unlinkGoogleIdentity('user-1')).resolves.toEqual({
      unlinked: true,
    });
    expect(prisma.authIdentity.delete).toHaveBeenCalledWith({
      where: { id: 'identity-1' },
    });
    const audits = prisma.auditLog.create.mock.calls as Array<
      [{ data: { action: string } }]
    >;
    expect(audits.map((call) => call[0].data.action)).toContain(
      'AUTH_GOOGLE_IDENTITY_UNLINKED',
    );
  });

  it('refuses to strand a passwordless account', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      passwordLoginEnabled: false,
    });
    prisma.authIdentity.findUnique.mockResolvedValue({ id: 'identity-1' });

    await expect(service.unlinkGoogleIdentity('user-1')).rejects.toThrow(
      ConflictException,
    );
    expect(prisma.authIdentity.delete).not.toHaveBeenCalled();
  });

  it('reports a link that is not there', async () => {
    const { service, prisma } = buildHarness();
    prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      passwordLoginEnabled: true,
    });

    await expect(service.unlinkGoogleIdentity('user-1')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('reports an unknown user', async () => {
    const { service } = buildHarness();

    await expect(service.unlinkGoogleIdentity('missing')).rejects.toThrow(
      NotFoundException,
    );
  });
});
