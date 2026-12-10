import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import type { MailService } from '../mail/mail.service';
import { UsersService } from './users.service';

/**
 * Financial AND academic records must survive account deletion.
 *
 * Before this change `cascadeDeleteUser` deleted every Payment and
 * Subscription row belonging to the account. Those rows are the college's
 * accounting record and back receipts already issued to students, so an
 * admin deleting a user silently destroyed financial history with no way back.
 * The enrollment ledger and the promotion runs a person performed are the
 * college's academic record, retained for the same reason. There is no
 * approved retention policy, so the safe behaviour is to refuse the delete and
 * point at deactivation - including when a restrictive foreign key would fail
 * late.
 */
describe('UsersService - financial and academic record retention', () => {
  const findUniqueUser = jest.fn();
  const countPayments = jest.fn();
  const countSubscriptions = jest.fn();
  const countEnrollments = jest.fn();
  const countPromotionRuns = jest.fn();
  const transaction = jest.fn();

  const prisma = {
    user: { findUnique: findUniqueUser },
    payment: { count: countPayments },
    subscription: { count: countSubscriptions },
    enrollment: { count: countEnrollments },
    promotionRun: { count: countPromotionRuns },
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new UsersService(
    prisma,
    { sendStaffInvitation: jest.fn() } as unknown as MailService,
    { get: jest.fn() } as unknown as ConfigService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    findUniqueUser.mockResolvedValue({ role: 'STUDENT' });
    countPayments.mockResolvedValue(0);
    countSubscriptions.mockResolvedValue(0);
    countEnrollments.mockResolvedValue(0);
    countPromotionRuns.mockResolvedValue(0);
    transaction.mockResolvedValue(undefined);
  });

  it('refuses to delete an account that has payment history', async () => {
    countPayments.mockResolvedValue(2);

    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(transaction).not.toHaveBeenCalled();
    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).rejects.toThrow(/Deactivate the account instead/);
  });

  it('refuses to delete an account that has a subscription but no payments', async () => {
    countSubscriptions.mockResolvedValue(1);

    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).rejects.toThrow(/1 subscription\(s\)/);

    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses to delete an account that has enrollment history', async () => {
    countEnrollments.mockResolvedValue(3);

    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).rejects.toThrow(/3 enrollment row\(s\)/);
    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).rejects.toThrow(/Deactivate the account instead/);

    expect(transaction).not.toHaveBeenCalled();
  });

  it('refuses to delete an account that performed promotion runs', async () => {
    countPromotionRuns.mockResolvedValue(1);

    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).rejects.toThrow(/1 promotion run\(s\)/);

    expect(transaction).not.toHaveBeenCalled();
  });

  it('maps a late foreign-key failure to the same deactivate guidance', async () => {
    // The pre-checks cannot know every future FK, so a P2003 at delete time
    // must not surface as a raw 500 error page.
    transaction.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('foreign key', {
        code: 'P2003',
        clientVersion: 'test',
      }),
    );

    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).rejects.toThrow(/Deactivate the account instead/);
  });

  it('still deletes an account with no financial or academic history', async () => {
    await expect(
      service.deleteUser('user-1', 'admin-1', 'ADMIN'),
    ).resolves.toEqual({ message: 'User deleted' });

    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing self-delete and role protections', async () => {
    await expect(
      service.deleteUser('admin-1', 'admin-1', 'ADMIN'),
    ).rejects.toThrow('You cannot delete your own account');

    expect(countPayments).not.toHaveBeenCalled();
  });
});

describe('UsersService.deleteInactiveUsers - record retention', () => {
  const findManyUsers = jest.fn();
  const findManyPayments = jest.fn();
  const findManySubscriptions = jest.fn();
  const findManyEnrollments = jest.fn();
  const transaction = jest.fn();

  const prisma = {
    user: { findMany: findManyUsers },
    payment: { findMany: findManyPayments },
    subscription: { findMany: findManySubscriptions },
    enrollment: { findMany: findManyEnrollments },
    $transaction: transaction,
  } as unknown as PrismaService;

  const service = new UsersService(
    prisma,
    { sendStaffInvitation: jest.fn() } as unknown as MailService,
    { get: jest.fn() } as unknown as ConfigService,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    findManyPayments.mockResolvedValue([]);
    findManySubscriptions.mockResolvedValue([]);
    findManyEnrollments.mockResolvedValue([]);
    transaction.mockResolvedValue(undefined);
  });

  it('never sweeps an inactive account that has financial history', async () => {
    findManyUsers.mockResolvedValue([
      { id: 'student-1', email: 'a@example.com', fullName: 'A' },
      { id: 'student-2', email: 'b@example.com', fullName: 'B' },
    ]);
    findManyPayments.mockResolvedValue([{ userId: 'student-1' }]);

    const result = await service.deleteInactiveUsers();

    expect(result.deleted).toBe(1);
    expect(result.retained).toBe(1);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(result.message).toContain(
      'retained 1 with financial or academic history',
    );
  });

  it('never sweeps an inactive account that has academic history', async () => {
    findManyUsers.mockResolvedValue([
      { id: 'student-1', email: 'a@example.com', fullName: 'A' },
      { id: 'student-2', email: 'b@example.com', fullName: 'B' },
    ]);
    findManyEnrollments.mockResolvedValue([{ studentId: 'student-2' }]);

    const result = await service.deleteInactiveUsers();

    expect(result.deleted).toBe(1);
    expect(result.retained).toBe(1);
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('deletes nothing when every candidate has financial history', async () => {
    findManyUsers.mockResolvedValue([
      { id: 'student-1', email: 'a@example.com', fullName: 'A' },
    ]);
    findManySubscriptions.mockResolvedValue([{ userId: 'student-1' }]);

    const result = await service.deleteInactiveUsers();

    expect(result.deleted).toBe(0);
    expect(result.retained).toBe(1);
    expect(transaction).not.toHaveBeenCalled();
  });
});
