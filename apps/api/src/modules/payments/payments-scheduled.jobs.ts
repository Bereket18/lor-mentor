import { Prisma, PrismaClient } from '@prisma/client';
import type { ChapaService } from './chapa.service';
import type { SubscriptionMailPayload } from './subscription-mail.constants';
import {
  DAY_MS,
  RECONCILIATION_BATCH_SIZE,
  RECONCILIATION_LOCK_KEY,
  RECONCILIATION_PENDING_AGE_MS,
  RECONCILIATION_TERMINAL_AGE_MS,
  RECONCILIATION_TX_TIMEOUT_MS,
  REMINDER_BATCH_SIZE,
  REMINDER_SEND_HOUR,
  REMINDER_TIME_ZONE,
  SCHEDULED_JOB_TX_TIMEOUT_MS,
  SUBSCRIPTION_REMINDER_LOCK_KEY,
  SUBSCRIPTION_SWEEPER_BATCH_SIZE,
  SUBSCRIPTION_SWEEPER_LOCK_KEY,
} from './payments-scheduled.constants';

/**
 * The queue surface the jobs need. Kept as a narrow interface so unit tests
 * can pass a fake and the jobs never construct a BullMQ queue themselves.
 */
export interface SubscriptionMailQueue {
  enqueue(payload: SubscriptionMailPayload): Promise<void>;
}

type Db = Pick<PrismaClient, '$transaction'>;

interface LockAcquired<T> {
  acquired: true;
  value: T;
}

interface LockBusy {
  acquired: false;
}

type LockResult<T> = LockAcquired<T> | LockBusy;

/**
 * Run `work` while holding a transaction-scoped advisory lock.
 *
 * A second instance gets `acquired: false` immediately instead of queueing, so
 * two schedulers never duplicate a job. The lock is released when the
 * transaction commits or rolls back, including a crash.
 */
async function withAdvisoryLock<T>(
  prisma: Db,
  lockKey: string,
  timeout: number,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<LockResult<T>> {
  return prisma.$transaction(
    async (tx) => {
      const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
        SELECT acquired
        FROM (SELECT pg_try_advisory_xact_lock(${lockKey}::bigint) AS acquired) AS lock
      `;
      if (!lock?.acquired) return { acquired: false as const };
      return { acquired: true as const, value: await work(tx) };
    },
    { timeout },
  );
}

/** Queue every mail after the database transaction has committed. */
async function enqueueMails(
  mail: SubscriptionMailQueue,
  payloads: SubscriptionMailPayload[],
): Promise<{ queued: number; failed: number }> {
  let queued = 0;
  let failed = 0;
  for (const payload of payloads) {
    try {
      await mail.enqueue(payload);
      queued += 1;
    } catch {
      failed += 1;
    }
  }
  return { queued, failed };
}

// ---------------------------------------------------------------------------
// 1. Chapa reconciliation
// ---------------------------------------------------------------------------

export interface ReconciliationResult {
  examined: number;
  approved: number;
  alreadyApproved: number;
  recovered: number;
  exceptions: number;
  retry: number;
  notPaid: number;
  failed: number;
  durationMs: number;
}

/**
 * Which rows a reconciliation pass considers.
 *
 * PENDING rows are left alone for five minutes so the normal webhook/callback
 * has a chance to arrive first. EXPIRED/CANCELLED rows are re-checked for 72
 * hours because money can arrive after a checkout was closed.
 */
export function reconciliationWhere(now: Date): Prisma.PaymentWhereInput {
  return {
    method: 'CHAPA',
    txRef: { not: null },
    OR: [
      {
        status: 'PENDING',
        createdAt: {
          lt: new Date(now.getTime() - RECONCILIATION_PENDING_AGE_MS),
        },
      },
      {
        status: { in: ['EXPIRED', 'CANCELLED'] },
        updatedAt: {
          gte: new Date(now.getTime() - RECONCILIATION_TERMINAL_AGE_MS),
        },
      },
    ],
  };
}

/**
 * Ask Chapa about old PENDING and recently closed checkouts.
 *
 * Every answer goes through `reconcileChapaMoney` -> `confirmGatewayPayment`
 * -> `processVerifiedGatewayPayment`; this module never approves anything
 * itself. An unreachable gateway leaves the row untouched and is counted as
 * `retry`.
 */
export async function reconcileChapaPayments(
  prisma: Db,
  chapa: Pick<ChapaService, 'reconcileChapaMoney'>,
  now: Date = new Date(),
): Promise<ReconciliationResult | null> {
  const startedAt = Date.now();
  const result = await withAdvisoryLock(
    prisma,
    RECONCILIATION_LOCK_KEY,
    RECONCILIATION_TX_TIMEOUT_MS,
    async (tx) => {
      const rows = await tx.payment.findMany({
        where: reconciliationWhere(now),
        orderBy: { updatedAt: 'asc' },
        take: RECONCILIATION_BATCH_SIZE,
        select: { id: true, txRef: true },
      });

      const counts = {
        examined: rows.length,
        approved: 0,
        alreadyApproved: 0,
        recovered: 0,
        exceptions: 0,
        retry: 0,
        notPaid: 0,
        failed: 0,
      };

      for (const row of rows) {
        if (!row.txRef) {
          counts.failed += 1;
          continue;
        }
        try {
          const outcome = await chapa.reconcileChapaMoney(row.txRef);
          switch (outcome.kind) {
            case 'APPROVED':
              counts.approved += 1;
              break;
            case 'ALREADY_APPROVED':
              counts.alreadyApproved += 1;
              break;
            case 'RECOVERED_LATE':
              counts.recovered += 1;
              break;
            case 'EXCEPTION_RECORDED':
              counts.exceptions += 1;
              break;
            case 'RETRY':
              counts.retry += 1;
              break;
            case 'NOT_PAID':
              counts.notPaid += 1;
              break;
            default:
              // Unknown vocabulary is a bug in the decision function; the row
              // is left untouched and the next pass tries again.
              counts.failed += 1;
          }
        } catch {
          // A genuine transient failure (database, unexpected gateway shape).
          // The next pass retries the row; the row itself is untouched.
          counts.failed += 1;
        }
      }

      return { ...counts, durationMs: Date.now() - startedAt };
    },
  );

  return result.acquired ? result.value : null;
}

// ---------------------------------------------------------------------------
// 2. Subscription expiry sweep
// ---------------------------------------------------------------------------

export interface SubscriptionSweepResult {
  expired: number;
  mailsQueued: number;
  mailFailures: number;
  durationMs: number;
}

/**
 * Move ACTIVE subscriptions whose end date has passed to EXPIRED.
 *
 * The guarded `updateMany` is the idempotency claim: a row that another
 * process already expired (or one whose end date was extended) matches zero
 * rows and is skipped. A later end date is never touched because the `where`
 * requires `endDate <= now`.
 */
export async function expireSubscriptions(
  prisma: Db,
  mail: SubscriptionMailQueue,
  now: Date = new Date(),
): Promise<SubscriptionSweepResult | null> {
  const startedAt = Date.now();
  const result = await withAdvisoryLock(
    prisma,
    SUBSCRIPTION_SWEEPER_LOCK_KEY,
    SCHEDULED_JOB_TX_TIMEOUT_MS,
    async (tx) => {
      const due = await tx.subscription.findMany({
        where: { status: 'ACTIVE', endDate: { not: null, lte: now } },
        orderBy: { endDate: 'asc' },
        take: SUBSCRIPTION_SWEEPER_BATCH_SIZE,
        select: {
          id: true,
          userId: true,
          endDate: true,
          plan: { select: { name: true } },
        },
      });

      const payloads: SubscriptionMailPayload[] = [];
      for (const subscription of due) {
        if (!subscription.endDate) continue;
        const claimed = await tx.subscription.updateMany({
          where: {
            id: subscription.id,
            status: 'ACTIVE',
            endDate: { not: null, lte: now },
          },
          data: { status: 'EXPIRED' },
        });
        if (claimed.count === 0) continue;

        const endDate = subscription.endDate;
        await tx.auditLog.create({
          data: {
            actorId: null,
            action: 'subscription.expired',
            entityType: 'Subscription',
            entityId: subscription.id,
            meta: {
              endDate: endDate.toISOString(),
              planName: subscription.plan.name,
              source: 'subscription-sweeper',
            },
          },
        });
        await tx.notification.create({
          data: {
            userId: subscription.userId,
            type: 'SUBSCRIPTION_EXPIRED',
            title: 'Your subscription has ended',
            message:
              `Your ${subscription.plan.name} subscription ended. ` +
              'Renew from the pricing page to unlock course materials.',
            meta: {
              subscriptionId: subscription.id,
              endDate: endDate.toISOString(),
            },
          },
        });

        payloads.push({
          kind: 'EXPIRED',
          userId: subscription.userId,
          subscriptionId: subscription.id,
          planName: subscription.plan.name,
          endDate,
          daysLeft: null,
        });
      }

      return {
        expired: payloads.length,
        payloads,
        durationMs: Date.now() - startedAt,
      };
    },
  );

  if (!result.acquired) return null;
  const delivery = await enqueueMails(mail, result.value.payloads);
  return {
    expired: result.value.expired,
    mailsQueued: delivery.queued,
    mailFailures: delivery.failed,
    durationMs: Date.now() - startedAt,
  };
}

// ---------------------------------------------------------------------------
// 3. Expiry reminders
// ---------------------------------------------------------------------------

export interface ReminderResult {
  sent7d: number;
  sent1d: number;
  skipped: number;
  mailsQueued: number;
  mailFailures: number;
  durationMs: number;
}

/**
 * Days left, rounded up. Running the job once a day at the same hour means a
 * subscription lands on exactly one value, and `ceil` keeps a subscription
 * ending in 6 days 12 hours in the "7 days" bucket.
 */
export function reminderDaysLeft(endDate: Date, now: Date): number {
  return Math.ceil((endDate.getTime() - now.getTime()) / DAY_MS);
}

/** The reminder kind for this subscription at this instant, if any. */
export function reminderKindFor(
  endDate: Date,
  now: Date,
): 'EXPIRING_7D' | 'EXPIRING_1D' | null {
  const days = reminderDaysLeft(endDate, now);
  if (days === 7) return 'EXPIRING_7D';
  if (days === 1) return 'EXPIRING_1D';
  return null;
}

/** Calendar date and hour in the college's timezone. */
export function addisDateParts(now: Date): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: REMINDER_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')) % 24,
  };
}

/** True during the 08:00 hour in Africa/Addis_Ababa. */
export function isReminderWindow(now: Date): boolean {
  return addisDateParts(now).hour === REMINDER_SEND_HOUR;
}

/**
 * Send the 7-day and 1-day reminders.
 *
 * The `SubscriptionReminderLog` unique key is the durable dedupe: the lock
 * stops two instances doing the work at once, and the key stops a repeated
 * run (or a restarted process) from sending the same reminder twice. A renewal
 * moves `endDate`, so the new date produces new reminders.
 */
export async function sendSubscriptionReminders(
  prisma: Db,
  mail: SubscriptionMailQueue,
  now: Date = new Date(),
): Promise<ReminderResult | null> {
  const startedAt = Date.now();
  const result = await withAdvisoryLock(
    prisma,
    SUBSCRIPTION_REMINDER_LOCK_KEY,
    SCHEDULED_JOB_TX_TIMEOUT_MS,
    async (tx) => {
      // Only the next eight days can produce a reminder, so the batch can
      // never be crowded out by subscriptions that end later.
      const subscriptions = await tx.subscription.findMany({
        where: {
          status: 'ACTIVE',
          endDate: { gt: now, lte: new Date(now.getTime() + 8 * DAY_MS) },
        },
        orderBy: { endDate: 'asc' },
        take: REMINDER_BATCH_SIZE,
        select: {
          id: true,
          userId: true,
          endDate: true,
          plan: { select: { name: true } },
        },
      });

      const payloads: SubscriptionMailPayload[] = [];
      let sent7d = 0;
      let sent1d = 0;
      let skipped = 0;

      for (const subscription of subscriptions) {
        if (!subscription.endDate) continue;
        const kind = reminderKindFor(subscription.endDate, now);
        if (!kind) continue;

        const existing = await tx.subscriptionReminderLog.findUnique({
          where: {
            subscriptionId_kind_endDate: {
              subscriptionId: subscription.id,
              kind,
              endDate: subscription.endDate,
            },
          },
          select: { id: true },
        });
        if (existing) {
          skipped += 1;
          continue;
        }

        const daysLeft = reminderDaysLeft(subscription.endDate, now);
        await tx.subscriptionReminderLog.create({
          data: {
            subscriptionId: subscription.id,
            kind,
            endDate: subscription.endDate,
          },
        });
        await tx.notification.create({
          data: {
            userId: subscription.userId,
            type:
              kind === 'EXPIRING_7D'
                ? 'SUBSCRIPTION_EXPIRING_7D'
                : 'SUBSCRIPTION_EXPIRING_1D',
            title:
              daysLeft === 1
                ? 'Your subscription ends tomorrow'
                : 'Your subscription ends in 7 days',
            message:
              `Your ${subscription.plan.name} subscription ` +
              (daysLeft === 1 ? 'ends tomorrow. ' : 'ends in 7 days. ') +
              'You can renew now; the new period continues from the current end date.',
            meta: {
              subscriptionId: subscription.id,
              endDate: subscription.endDate.toISOString(),
              daysLeft,
            },
          },
        });

        if (kind === 'EXPIRING_7D') sent7d += 1;
        else sent1d += 1;
        payloads.push({
          kind,
          userId: subscription.userId,
          subscriptionId: subscription.id,
          planName: subscription.plan.name,
          endDate: subscription.endDate,
          daysLeft,
        });
      }

      return {
        sent7d,
        sent1d,
        skipped,
        payloads,
        durationMs: Date.now() - startedAt,
      };
    },
  );

  if (!result.acquired) return null;
  const delivery = await enqueueMails(mail, result.value.payloads);
  return {
    sent7d: result.value.sent7d,
    sent1d: result.value.sent1d,
    skipped: result.value.skipped,
    mailsQueued: delivery.queued,
    mailFailures: delivery.failed,
    durationMs: Date.now() - startedAt,
  };
}
