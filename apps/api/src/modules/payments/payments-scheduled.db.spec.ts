import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as crypto from 'crypto';
import { Pool } from 'pg';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ChapaService } from './chapa.service';
import {
  expireSubscriptions,
  reconcileChapaPayments,
  sendSubscriptionReminders,
  type SubscriptionMailQueue,
} from './payments-scheduled.jobs';
import { SUBSCRIPTION_SWEEPER_LOCK_KEY } from './payments-scheduled.constants';

/**
 * Payment/subscription scheduled jobs against a REAL disposable Postgres.
 *
 * Skipped unless PAYMENTS_RACE_DATABASE_URL is set, or CI=true +
 * DATABASE_URL (the ephemeral Postgres in the api:test job, already migrated).
 */
const dbUrl =
  process.env.PAYMENTS_RACE_DATABASE_URL ??
  (process.env.CI ? process.env.DATABASE_URL : undefined);

const describeWithDb = dbUrl ? describe : describe.skip;

const DAY = 86_400_000;
const HOUR = 3_600_000;

describeWithDb('payments scheduled jobs (real Postgres)', () => {
  jest.setTimeout(120000);

  const connectionString = dbUrl as string;
  const runId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const pool = new Pool({ connectionString });
  const client = new PrismaClient({ adapter: new PrismaPg(pool) });
  const prisma = client as unknown as PrismaService;

  let planId: string;
  const userIds: string[] = [];
  const subscriptionIds: string[] = [];

  const mail = (): SubscriptionMailQueue & { sent: unknown[] } => {
    const sent: unknown[] = [];
    return {
      sent,
      enqueue: jest.fn((payload) => {
        sent.push(payload);
        return Promise.resolve();
      }),
    };
  };

  const createUser = async (label: string) => {
    const user = await prisma.user.create({
      data: {
        email: `sched-${label}-${runId}@example.test`,
        passwordHash: 'not-a-real-hash',
        fullName: `Scheduled ${label}`,
        isEmailVerified: true,
      },
    });
    userIds.push(user.id);
    return user;
  };

  const createSubscription = async (
    userId: string,
    data: Partial<Prisma.SubscriptionUncheckedCreateInput> = {},
  ) => {
    const subscription = await prisma.subscription.create({
      data: {
        userId,
        planId,
        status: 'ACTIVE',
        startDate: new Date(Date.now() - 30 * DAY),
        endDate: new Date(Date.now() + 30 * DAY),
        ...data,
      },
    });
    subscriptionIds.push(subscription.id);
    return subscription;
  };

  const createPayment = async (
    userId: string,
    data: Partial<Prisma.PaymentUncheckedCreateInput> = {},
  ) => {
    const txRef = `sched-${crypto.randomUUID()}`;
    return prisma.payment.create({
      data: {
        userId,
        planId,
        method: 'CHAPA',
        amount: new Prisma.Decimal('1000.00'),
        currency: 'ETB',
        status: 'PENDING',
        txRef,
        ...data,
      },
    });
  };

  beforeAll(async () => {
    const plan = await prisma.subscriptionPlan.create({
      data: {
        name: `Scheduled Plan ${runId}`,
        priceETB: new Prisma.Decimal('1000.00'),
        durationMonths: 1,
        isActive: true,
      },
    });
    planId = plan.id;
  });

  afterAll(async () => {
    const subscriptions = await prisma.subscription.findMany({
      where: { userId: { in: userIds } },
      select: { id: true },
    });
    const ids = subscriptions.map((row) => row.id);
    await prisma.subscriptionReminderLog.deleteMany({
      where: { subscriptionId: { in: ids } },
    });
    await prisma.notification.deleteMany({
      where: { userId: { in: userIds } },
    });
    await prisma.auditLog.deleteMany({
      where: { entityId: { in: ids } },
    });
    await prisma.payment.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.subscription.deleteMany({
      where: { userId: { in: userIds } },
    });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.subscriptionPlan.delete({ where: { id: planId } });
    await client.$disconnect();
    await pool.end();
  });

  describe('EXPIRED/CANCELLED reconciliation and the single-runner lock', () => {
    it('selects only the required rows and counts outcomes without approving', async () => {
      const owner = await createUser('reconcile');
      // `Payment` has a partial unique index allowing only one PENDING payment
      // per user, so each PENDING row needs its own student.
      const pendingA = await createUser('reconcile-pending-a');
      const pendingB = await createUser('reconcile-pending-b');
      const pendingYoung = await createUser('reconcile-pending-young');
      // A far-past clock keeps this test's rows older than anything another
      // spec may have left in the shared disposable database, so the ordered
      // `take 25` always starts with the four rows this test owns. Foreign
      // rows can appear after them and are answered as NOT_PAID below.
      const now = new Date('2000-01-01T12:00:00.000Z');

      const oldPending = await createPayment(pendingA.id, {
        status: 'PENDING',
        createdAt: new Date(now.getTime() - 10 * 60_000),
        updatedAt: new Date(now.getTime() - 10 * 60_000),
      });
      const retryPending = await createPayment(pendingB.id, {
        status: 'PENDING',
        createdAt: new Date(now.getTime() - 20 * 60_000),
        updatedAt: new Date(now.getTime() - 20 * 60_000),
      });
      const recentExpired = await createPayment(owner.id, {
        status: 'EXPIRED',
        updatedAt: new Date(now.getTime() - 2 * HOUR),
      });
      const recentCancelled = await createPayment(owner.id, {
        status: 'CANCELLED',
        updatedAt: new Date(now.getTime() - 3 * HOUR),
      });
      // Too young to touch.
      const tooYoung = await createPayment(pendingYoung.id, {
        status: 'PENDING',
        createdAt: new Date(now.getTime() - 60_000),
        updatedAt: new Date(now.getTime() - 60_000),
      });
      // Too old to keep re-checking.
      const tooOld = await createPayment(owner.id, {
        status: 'EXPIRED',
        updatedAt: new Date(now.getTime() - 100 * HOUR),
      });

      const byRef: Record<string, string> = {
        [oldPending.txRef as string]: 'APPROVED',
        [retryPending.txRef as string]: 'RETRY',
        [recentExpired.txRef as string]: 'RECOVERED_LATE',
        [recentCancelled.txRef as string]: 'EXCEPTION_RECORDED',
      };
      const reconcileChapaMoney = jest.fn((txRef: string) =>
        Promise.resolve({ kind: byRef[txRef] ?? 'NOT_PAID' }),
      );
      const chapa = {
        reconcileChapaMoney,
      } as unknown as Pick<ChapaService, 'reconcileChapaMoney'>;

      const result = await reconcileChapaPayments(prisma, chapa, now);

      expect(result).not.toBeNull();
      expect(result).toMatchObject({
        approved: 1,
        recovered: 1,
        exceptions: 1,
        retry: 1,
        failed: 0,
      });
      expect(result?.examined).toBeGreaterThanOrEqual(4);
      const calledRefs = reconcileChapaMoney.mock.calls.map(([ref]) => ref);
      expect(calledRefs).toEqual(
        expect.arrayContaining([
          oldPending.txRef,
          retryPending.txRef,
          recentExpired.txRef,
          recentCancelled.txRef,
        ]),
      );
      expect(calledRefs).not.toContain(tooYoung.txRef);
      expect(calledRefs).not.toContain(tooOld.txRef);
      // The job only counts; nothing is written outside the decision function.
      const untouched = await prisma.payment.findMany({
        where: {
          txRef: {
            in: [
              oldPending.txRef,
              retryPending.txRef,
              recentExpired.txRef,
              recentCancelled.txRef,
              tooYoung.txRef,
              tooOld.txRef,
            ] as string[],
          },
        },
        select: { status: true },
      });
      expect(untouched.map((row) => row.status).sort()).toEqual(
        [
          'CANCELLED',
          'EXPIRED',
          'EXPIRED',
          'PENDING',
          'PENDING',
          'PENDING',
        ].sort(),
      );
    });

    it('runs one instance only: the second cannot enter the lock', async () => {
      const user = await createUser('single-runner');
      // Same far-past clock as above: this test's row sorts before any data
      // other specs may leave behind.
      const now = new Date('2000-01-01T12:00:00.000Z');
      await createPayment(user.id, {
        status: 'PENDING',
        createdAt: new Date(now.getTime() - 10 * 60_000),
        updatedAt: new Date(now.getTime() - 10 * 60_000),
      });

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered!: () => void;
      const enteredGate = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const chapa = {
        reconcileChapaMoney: jest.fn(async () => {
          entered();
          await gate;
          return { kind: 'NOT_PAID' };
        }),
      } as unknown as Pick<ChapaService, 'reconcileChapaMoney'>;

      const first = reconcileChapaPayments(prisma, chapa, now);
      await enteredGate;

      const second = await reconcileChapaPayments(prisma, chapa, now);
      expect(second).toBeNull();

      release();
      const firstResult = await first;
      expect(firstResult?.examined).toBeGreaterThanOrEqual(1);
      expect(firstResult?.notPaid).toBeGreaterThanOrEqual(1);
    });
  });

  describe('subscription expiry sweep', () => {
    it('expires lapsed ACTIVE subscriptions once, with audit, in-app notice and one email', async () => {
      const user = await createUser('sweep');
      const futureUser = await createUser('sweep-future');
      const now = new Date();
      const lapsed = await createSubscription(user.id, {
        status: 'ACTIVE',
        endDate: new Date(now.getTime() - 60_000),
      });
      const future = await createSubscription(futureUser.id, {
        status: 'ACTIVE',
        endDate: new Date(now.getTime() + 5 * DAY),
      });

      const queue = mail();
      const first = await expireSubscriptions(prisma, queue, now);
      // Another spec may run in parallel against the same disposable database,
      // so only this subscription's effects are asserted exactly.
      expect(first?.expired ?? 0).toBeGreaterThanOrEqual(1);
      expect(
        queue.sent.filter(
          (payload) =>
            (payload as { subscriptionId: string }).subscriptionId ===
            lapsed.id,
        ),
      ).toHaveLength(1);

      const after = await prisma.subscription.findMany({
        where: { id: { in: [lapsed.id, future.id] } },
        select: { id: true, status: true },
      });
      expect(after.find((row) => row.id === lapsed.id)?.status).toBe('EXPIRED');
      // A later end date is never touched.
      expect(after.find((row) => row.id === future.id)?.status).toBe('ACTIVE');

      expect(
        await prisma.auditLog.count({
          where: { entityId: lapsed.id, action: 'subscription.expired' },
        }),
      ).toBe(1);
      expect(
        await prisma.notification.count({
          where: { userId: user.id, type: 'SUBSCRIPTION_EXPIRED' },
        }),
      ).toBe(1);

      // The queued mail names no address: the worker resolves the recipient.
      const payload = queue.sent.find(
        (candidate) =>
          (candidate as { subscriptionId: string }).subscriptionId ===
          lapsed.id,
      ) as Record<string, unknown>;
      expect(payload).toMatchObject({
        kind: 'EXPIRED',
        userId: user.id,
        subscriptionId: lapsed.id,
      });
      expect(JSON.stringify(payload)).not.toContain('@');

      // A second pass is a no-op for this subscription.
      const secondQueue = mail();
      const second = await expireSubscriptions(prisma, secondQueue, now);
      expect(second).not.toBeNull();
      expect(
        secondQueue.sent.filter(
          (candidate) =>
            (candidate as { subscriptionId: string }).subscriptionId ===
            lapsed.id,
        ),
      ).toHaveLength(0);
      expect(
        await prisma.notification.count({
          where: { userId: user.id, type: 'SUBSCRIPTION_EXPIRED' },
        }),
      ).toBe(1);
    });

    it('returns null while another instance holds the lock', async () => {
      let acquired!: () => void;
      const acquiredGate = new Promise<void>((resolve) => {
        acquired = resolve;
      });
      let release!: () => void;
      const releaseGate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const holder = prisma.$transaction(async (tx) => {
        await tx.$queryRaw`
          SELECT pg_try_advisory_xact_lock(${SUBSCRIPTION_SWEEPER_LOCK_KEY}::bigint)
        `;
        acquired();
        await releaseGate;
      });
      await acquiredGate;

      await expect(
        expireSubscriptions(prisma, mail(), new Date()),
      ).resolves.toBeNull();

      release();
      await holder;
    });
  });

  describe('expiry reminders', () => {
    it('sends the 7-day and 1-day notices once, and again after a renewal', async () => {
      const user = await createUser('reminders');
      const dayOne = new Date('2030-01-10T05:00:00.000Z');
      const endDate = new Date(dayOne.getTime() + 7 * DAY);
      const subscription = await createSubscription(user.id, {
        status: 'ACTIVE',
        startDate: new Date(dayOne.getTime() - 23 * DAY),
        endDate,
      });

      const firstQueue = mail();
      const first = await sendSubscriptionReminders(prisma, firstQueue, dayOne);
      expect(first).toMatchObject({ sent7d: 1, sent1d: 0, mailsQueued: 1 });

      // Same tick: no duplicate notice, no duplicate log.
      const repeatQueue = mail();
      const repeat = await sendSubscriptionReminders(
        prisma,
        repeatQueue,
        dayOne,
      );
      expect(repeat).toMatchObject({ sent7d: 0, skipped: 1, mailsQueued: 0 });
      expect(repeatQueue.sent).toHaveLength(0);

      expect(
        await prisma.subscriptionReminderLog.count({
          where: { subscriptionId: subscription.id },
        }),
      ).toBe(1);
      expect(
        await prisma.notification.count({
          where: {
            userId: user.id,
            type: {
              in: ['SUBSCRIPTION_EXPIRING_7D', 'SUBSCRIPTION_EXPIRING_1D'],
            },
          },
        }),
      ).toBe(1);

      // One day before the original end date: the 1-day notice.
      const oneDayOut = new Date(endDate.getTime() - DAY);
      const oneDay = await sendSubscriptionReminders(prisma, mail(), oneDayOut);
      expect(oneDay).toMatchObject({ sent7d: 0, sent1d: 1 });

      // Renewal: endDate moves a month, so the same subscription is eligible
      // for a fresh pair of reminders later.
      const renewedEnd = new Date(endDate.getTime() + 30 * DAY);
      await prisma.subscription.update({
        where: { id: subscription.id },
        data: { endDate: renewedEnd },
      });
      const renewedNow = new Date(renewedEnd.getTime() - 7 * DAY);
      const renewed = await sendSubscriptionReminders(
        prisma,
        mail(),
        renewedNow,
      );
      expect(renewed).toMatchObject({ sent7d: 1, sent1d: 0 });
      expect(
        await prisma.subscriptionReminderLog.count({
          where: { subscriptionId: subscription.id },
        }),
      ).toBe(3);
    });

    it('enforces the reminder unique key in the database', async () => {
      const user = await createUser('unique');
      const subscription = await createSubscription(user.id);
      const endDate = new Date('2030-02-01T00:00:00.000Z');

      await prisma.subscriptionReminderLog.create({
        data: {
          subscriptionId: subscription.id,
          kind: 'EXPIRING_7D',
          endDate,
        },
      });

      await expect(
        prisma.subscriptionReminderLog.create({
          data: {
            subscriptionId: subscription.id,
            kind: 'EXPIRING_7D',
            endDate,
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });
  });
});
