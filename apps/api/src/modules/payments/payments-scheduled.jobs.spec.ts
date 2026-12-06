import type { ConfigService } from '@nestjs/config';
import type { PrismaService } from '../../prisma/prisma.service';
import type { ChapaService } from './chapa.service';
import type { SubscriptionMailService } from './subscription-mail.service';
import {
  addisDateParts,
  isReminderWindow,
  reconciliationWhere,
  reminderDaysLeft,
  reminderKindFor,
} from './payments-scheduled.jobs';
import { PaymentsScheduledService } from './payments-scheduled.service';
import {
  PAYMENTS_RECONCILIATION_FLAG,
  RECONCILIATION_PENDING_AGE_MS,
  RECONCILIATION_TERMINAL_AGE_MS,
  SUBSCRIPTION_REMINDERS_FLAG,
} from './payments-scheduled.constants';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('payments scheduled jobs (unit, mocked clock)', () => {
  describe('reconciliation candidate selection', () => {
    const now = new Date('2026-12-06T12:00:00.000Z');

    it('never touches a PENDING row younger than five minutes', () => {
      const where = reconciliationWhere(now) as {
        OR: Array<Record<string, unknown>>;
      };
      const pending = where.OR[0] as {
        status: string;
        createdAt: { lt: Date };
      };
      expect(pending.status).toBe('PENDING');
      expect(pending.createdAt.lt).toEqual(
        new Date(now.getTime() - RECONCILIATION_PENDING_AGE_MS),
      );
      expect(pending.createdAt.lt.getTime()).toBe(now.getTime() - 5 * MINUTE);
    });

    it('re-checks EXPIRED/CANCELLED only for 72 hours', () => {
      const where = reconciliationWhere(now) as {
        OR: Array<Record<string, unknown>>;
      };
      const terminal = where.OR[1] as {
        status: { in: string[] };
        updatedAt: { gte: Date };
      };
      expect(terminal.status.in).toEqual(['EXPIRED', 'CANCELLED']);
      expect(terminal.updatedAt.gte).toEqual(
        new Date(now.getTime() - RECONCILIATION_TERMINAL_AGE_MS),
      );
      expect(terminal.updatedAt.gte.getTime()).toBe(now.getTime() - 72 * HOUR);
    });

    it('only considers Chapa rows carrying a txRef', () => {
      const where = reconciliationWhere(now) as Record<string, unknown>;
      expect(where.method).toBe('CHAPA');
      expect(where.txRef).toEqual({ not: null });
    });
  });

  describe('reminder buckets', () => {
    const now = new Date('2026-12-06T05:00:00.000Z');

    it('rounds days left up so 6d12h still counts as 7 days', () => {
      expect(reminderDaysLeft(new Date(now.getTime() + 6.5 * DAY), now)).toBe(
        7,
      );
    });

    it('returns the 7-day kind only inside that bucket', () => {
      expect(reminderKindFor(new Date(now.getTime() + 7 * DAY), now)).toBe(
        'EXPIRING_7D',
      );
      expect(
        reminderKindFor(new Date(now.getTime() + 8 * DAY), now),
      ).toBeNull();
      expect(
        reminderKindFor(new Date(now.getTime() + 2 * DAY), now),
      ).toBeNull();
    });

    it('returns the 1-day kind for the final day', () => {
      expect(reminderKindFor(new Date(now.getTime() + 1 * DAY), now)).toBe(
        'EXPIRING_1D',
      );
      expect(reminderKindFor(new Date(now.getTime() + 0.5 * DAY), now)).toBe(
        'EXPIRING_1D',
      );
    });
  });

  describe('Africa/Addis_Ababa send window', () => {
    it('opens at 08:00 local time (05:00 UTC)', () => {
      const now = new Date('2026-12-06T05:15:00.000Z');
      expect(addisDateParts(now)).toEqual({ date: '2026-12-06', hour: 8 });
      expect(isReminderWindow(now)).toBe(true);
    });

    it('is closed one hour later', () => {
      expect(isReminderWindow(new Date('2026-12-06T06:00:00.000Z'))).toBe(
        false,
      );
    });

    it('handles the local calendar day across the UTC date boundary', () => {
      // 22:30 UTC is already the next day in Addis.
      expect(addisDateParts(new Date('2026-12-06T22:30:00.000Z')).date).toBe(
        '2026-12-07',
      );
    });
  });

  describe('PaymentsScheduledService flags and guards', () => {
    const config = (values: Record<string, string>) =>
      ({
        get: (key: string) => values[key],
      }) as unknown as ConfigService;

    const service = (
      values: Record<string, string>,
      overrides: Partial<{
        prisma: unknown;
        chapa: unknown;
        mail: unknown;
      }> = {},
    ) =>
      new PaymentsScheduledService(
        (overrides.prisma ?? {}) as PrismaService,
        config(values),
        (overrides.chapa ?? {}) as ChapaService,
        (overrides.mail ?? {}) as SubscriptionMailService,
      );

    it('is inert while each flag is unset', async () => {
      const prisma = { $transaction: jest.fn() };
      const chapa = { reconcileChapaMoney: jest.fn() };
      const svc = service({}, { prisma });

      await expect(svc.runReconciliation()).resolves.toBeNull();
      await expect(svc.runSweeper()).resolves.toBeNull();
      await expect(svc.runReminders()).resolves.toBeNull();
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(chapa.reconcileChapaMoney).not.toHaveBeenCalled();
    });

    it('treats only the literal true as enabled', async () => {
      const prisma = { $transaction: jest.fn().mockResolvedValue(undefined) };
      const svc = service(
        { [PAYMENTS_RECONCILIATION_FLAG]: 'TRUE' },
        { prisma },
      );
      // The transaction mock returns a non-lock shape, so the job quietly
      // returns null; what matters is that it got as far as the database.
      await svc.runReconciliation(new Date());
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);

      const offPrisma = { $transaction: jest.fn() };
      const off = service(
        { [PAYMENTS_RECONCILIATION_FLAG]: '1' },
        { prisma: offPrisma },
      );
      await off.runReconciliation(new Date());
      expect(offPrisma.$transaction).not.toHaveBeenCalled();
    });

    it('does not run the daily reminder twice in the same Addis day', async () => {
      const svc = service({ [SUBSCRIPTION_REMINDERS_FLAG]: 'true' });
      const spy = jest.spyOn(svc, 'runReminders').mockResolvedValue({
        sent7d: 0,
        sent1d: 0,
        skipped: 0,
        mailsQueued: 0,
        mailFailures: 0,
        durationMs: 0,
      });
      // 05:10 and 05:20 UTC are both 08:xx in Addis on the same day.
      await svc.runRemindersIfDue(new Date('2026-12-06T05:10:00.000Z'));
      await svc.runRemindersIfDue(new Date('2026-12-06T05:20:00.000Z'));
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it('does nothing outside the 08:00 hour even when enabled', async () => {
      const svc = service({ [SUBSCRIPTION_REMINDERS_FLAG]: 'true' });
      const spy = jest.spyOn(svc, 'runReminders');
      await svc.runRemindersIfDue(new Date('2026-12-06T09:00:00.000Z'));
      expect(spy).not.toHaveBeenCalled();
    });
  });
});
