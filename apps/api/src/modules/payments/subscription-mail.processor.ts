import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import {
  SUBSCRIPTION_MAIL_QUEUE,
  type SubscriptionMailJobData,
} from './subscription-mail.constants';

/**
 * Sends subscription notices outside the scheduled job.
 *
 * The queue stores no recipient address: this worker loads the user at send
 * time. A missing user or address is skipped rather than retried, because no
 * amount of retrying can produce an address. An SMTP failure throws so BullMQ
 * applies its bounded retry policy.
 */
@Processor(SUBSCRIPTION_MAIL_QUEUE, { concurrency: 4 })
export class SubscriptionMailProcessor extends WorkerHost {
  private readonly logger = new Logger(SubscriptionMailProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {
    super();
  }

  async process(job: Job<SubscriptionMailJobData>): Promise<void> {
    const data = job.data;
    const user = await this.prisma.user.findUnique({
      where: { id: data.userId },
      select: { email: true, fullName: true },
    });
    const to = user?.email?.trim();
    if (!user || !to) {
      this.logger.warn(
        `subscription_mail_skipped kind=${data.kind} reason=no_address`,
      );
      return;
    }

    const endDate = new Date(data.endDate);
    if (Number.isNaN(endDate.getTime())) {
      this.logger.error(
        `subscription_mail_skipped kind=${data.kind} reason=invalid_end_date`,
      );
      return;
    }

    if (data.kind === 'EXPIRED') {
      await this.mail.sendSubscriptionExpired({
        to,
        fullName: user.fullName,
        planName: data.planName,
        endDate,
      });
      return;
    }

    await this.mail.sendSubscriptionExpiring({
      to,
      fullName: user.fullName,
      planName: data.planName,
      endDate,
      daysLeft: data.daysLeft ?? (data.kind === 'EXPIRING_1D' ? 1 : 7),
    });
  }
}
