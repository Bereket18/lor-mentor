import { Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { MailService } from '../mail/mail.service';
import {
  SUPPORT_MAIL_QUEUE,
  type SupportMailJobData,
  type SupportMailPayload,
} from './support-mail.constants';
import { SupportMailCryptoService } from './support-mail.crypto';

/**
 * Sends support notification mail outside the request path.
 *
 * A decrypted payload exists only in this process for the duration of the job.
 * The recipient, subject and body are never written to application or audit
 * logs. A failure throws so BullMQ applies its bounded retry policy instead of
 * dropping the message.
 */
@Processor(SUPPORT_MAIL_QUEUE, { concurrency: 4 })
export class SupportMailProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(SupportMailProcessor.name);

  constructor(
    private readonly mail: MailService,
    private readonly crypto: SupportMailCryptoService,
  ) {
    super();
  }

  /** One boot line that proves the worker registered with the queue. */
  onApplicationBootstrap(): void {
    this.logger.log(
      `support_mail_worker_ready queue=${SUPPORT_MAIL_QUEUE} concurrency=4`,
    );
  }

  async process(job: Job<SupportMailJobData>): Promise<void> {
    let payload: SupportMailPayload;
    try {
      payload = this.crypto.decrypt(job.data.payload);
    } catch {
      this.logger.error('Could not decrypt a support-mail job');
      throw new Error('Invalid support-mail payload');
    }

    try {
      if (payload.kind === 'TICKET_CREATED') {
        await this.mail.sendSupportTicketCreated({
          subject: payload.subject,
          category: payload.category,
          ticketId: payload.ticketId,
          ticketNumber: payload.ticketNumber,
        });
      } else {
        await this.mail.sendSupportReply({
          to: payload.to,
          fullName: payload.fullName,
          subject: payload.subject,
          body: payload.body,
          ticketId: payload.ticketId,
          ticketNumber: payload.ticketNumber,
        });
      }
    } catch {
      this.logger.error('Could not send a support notification (SMTP failure)');
      // Let BullMQ apply the bounded retry policy.
      throw new Error('Support mail delivery failed');
    }
  }
}
