import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { ChapaService } from './chapa.service';
import { SubscriptionMailService } from './subscription-mail.service';
import {
  addisDateParts,
  expireSubscriptions,
  isReminderWindow,
  reconcileChapaPayments,
  sendSubscriptionReminders,
  type ReconciliationResult,
  type ReminderResult,
  type SubscriptionSweepResult,
} from './payments-scheduled.jobs';
import {
  PAYMENTS_RECONCILIATION_FLAG,
  RECONCILIATION_INTERVAL_MS,
  REMINDER_CHECK_INTERVAL_MS,
  SUBSCRIPTION_REMINDERS_FLAG,
  SUBSCRIPTION_SWEEPER_FLAG,
  SUBSCRIPTION_SWEEPER_INTERVAL_MS,
} from './payments-scheduled.constants';

/**
 * In-process scheduler for the payments and subscription background jobs.
 *
 * Deliberately the same shape as `AuthCleanupService`: one interval per job, an
 * advisory lock inside the job, and a strict opt-in flag. No scheduler
 * dependency, no separate worker process. Logs carry counts only.
 */
@Injectable()
export class PaymentsScheduledService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentsScheduledService.name);

  private reconciliationTimer?: NodeJS.Timeout;
  private sweeperTimer?: NodeJS.Timeout;
  private reminderTimer?: NodeJS.Timeout;

  /** In-memory guard: the reminder work runs once per Addis calendar day. */
  private lastReminderDate: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly chapa: ChapaService,
    private readonly subscriptionMail: SubscriptionMailService,
  ) {}

  onModuleInit(): void {
    this.reconciliationTimer = setInterval(() => {
      void this.runReconciliation();
    }, RECONCILIATION_INTERVAL_MS);
    this.reconciliationTimer.unref();

    this.sweeperTimer = setInterval(() => {
      void this.runSweeper();
    }, SUBSCRIPTION_SWEEPER_INTERVAL_MS);
    this.sweeperTimer.unref();

    this.reminderTimer = setInterval(() => {
      void this.runRemindersIfDue();
    }, REMINDER_CHECK_INTERVAL_MS);
    this.reminderTimer.unref();

    // The auth sweep runs once at boot; do the same for the jobs that are
    // cheap and safe to catch up on immediately.
    void this.runReconciliation();
    void this.runSweeper();
    void this.runRemindersIfDue();
  }

  onModuleDestroy(): void {
    if (this.reconciliationTimer) clearInterval(this.reconciliationTimer);
    if (this.sweeperTimer) clearInterval(this.sweeperTimer);
    if (this.reminderTimer) clearInterval(this.reminderTimer);
  }

  private enabled(flag: string): boolean {
    return (
      (this.config.get<string>(flag) ?? '').trim().toLowerCase() === 'true'
    );
  }

  /**
   * One reconciliation pass. Unreachable Chapa leaves rows untouched; any
   * unexpected failure is logged and swallowed so a timer cannot crash the API.
   */
  async runReconciliation(
    now: Date = new Date(),
  ): Promise<ReconciliationResult | null> {
    if (!this.enabled(PAYMENTS_RECONCILIATION_FLAG)) {
      this.logger.debug('payments_reconciliation_skipped disabled');
      return null;
    }
    try {
      const result = await reconcileChapaPayments(this.prisma, this.chapa, now);
      if (!result) {
        this.logger.debug(
          'payments_reconciliation_skipped another instance holds the lock',
        );
        return null;
      }
      const message =
        `payments_reconciliation examined=${result.examined} ` +
        `approved=${result.approved} already_approved=${result.alreadyApproved} ` +
        `recovered=${result.recovered} exceptions=${result.exceptions} ` +
        `retry=${result.retry} not_paid=${result.notPaid} failed=${result.failed} ` +
        `duration_ms=${result.durationMs}`;
      if (
        result.approved > 0 ||
        result.recovered > 0 ||
        result.exceptions > 0 ||
        result.failed > 0
      ) {
        this.logger.log(message);
      } else {
        this.logger.debug(message);
      }
      return result;
    } catch (error) {
      this.logger.error(
        `payments_reconciliation_failed ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /** One expiry sweep; idempotent and counts-only. */
  async runSweeper(
    now: Date = new Date(),
  ): Promise<SubscriptionSweepResult | null> {
    if (!this.enabled(SUBSCRIPTION_SWEEPER_FLAG)) {
      this.logger.debug('subscription_sweeper_skipped disabled');
      return null;
    }
    try {
      const result = await expireSubscriptions(
        this.prisma,
        this.subscriptionMail,
        now,
      );
      if (!result) {
        this.logger.debug(
          'subscription_sweeper_skipped another instance holds the lock',
        );
        return null;
      }
      const message =
        `subscriptions_expired count=${result.expired} ` +
        `mails_queued=${result.mailsQueued} ` +
        `mail_failures=${result.mailFailures} ` +
        `duration_ms=${result.durationMs}`;
      if (result.expired > 0 || result.mailFailures > 0) {
        this.logger.log(message);
      } else {
        this.logger.debug(message);
      }
      return result;
    } catch (error) {
      this.logger.error(
        `subscription_sweeper_failed ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }

  /**
   * Run the reminders only during the 08:00 Addis hour, and at most once per
   * calendar day in this process. The durable dedupe is the reminder log.
   */
  async runRemindersIfDue(
    now: Date = new Date(),
  ): Promise<ReminderResult | null> {
    if (!this.enabled(SUBSCRIPTION_REMINDERS_FLAG)) {
      this.logger.debug('subscription_reminders_skipped disabled');
      return null;
    }
    if (!isReminderWindow(now)) return null;

    const { date } = addisDateParts(now);
    if (this.lastReminderDate === date) return null;

    const result = await this.runReminders(now);
    if (result) this.lastReminderDate = date;
    return result;
  }

  /** Direct entry point for tests and operators. */
  async runReminders(now: Date = new Date()): Promise<ReminderResult | null> {
    if (!this.enabled(SUBSCRIPTION_REMINDERS_FLAG)) {
      this.logger.debug('subscription_reminders_skipped disabled');
      return null;
    }
    try {
      const result = await sendSubscriptionReminders(
        this.prisma,
        this.subscriptionMail,
        now,
      );
      if (!result) {
        this.logger.debug(
          'subscription_reminders_skipped another instance holds the lock',
        );
        return null;
      }
      const message =
        `subscription_reminders sent_7d=${result.sent7d} ` +
        `sent_1d=${result.sent1d} skipped=${result.skipped} ` +
        `mails_queued=${result.mailsQueued} ` +
        `mail_failures=${result.mailFailures} ` +
        `duration_ms=${result.durationMs}`;
      if (result.sent7d + result.sent1d > 0 || result.mailFailures > 0) {
        this.logger.log(message);
      } else {
        this.logger.debug(message);
      }
      return result;
    } catch (error) {
      this.logger.error(
        `subscription_reminders_failed ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return null;
    }
  }
}
