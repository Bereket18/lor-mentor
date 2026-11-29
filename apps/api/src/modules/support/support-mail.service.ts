import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  SUPPORT_MAIL_JOB,
  SUPPORT_MAIL_QUEUE,
  type SupportMailJobData,
  type SupportMailPayload,
} from './support-mail.constants';
import { SupportMailCryptoService } from './support-mail.crypto';

/**
 * Enqueue a support notification without putting its plaintext in Redis.
 *
 * This replaces a synchronous SMTP call in the request path: a mail outage
 * used to be swallowed once and the message was lost. On the queue, BullMQ
 * retries with backoff, so a transient provider failure still delivers.
 */
@Injectable()
export class SupportMailService {
  constructor(
    @InjectQueue(SUPPORT_MAIL_QUEUE)
    private readonly queue: Queue<SupportMailJobData>,
    private readonly crypto: SupportMailCryptoService,
  ) {}

  async enqueue(payload: SupportMailPayload): Promise<void> {
    const encrypted = this.crypto.encrypt(payload);
    await this.queue.add(
      SUPPORT_MAIL_JOB,
      { payload: encrypted },
      // One job per ticket event; the ticket id and kind keep distinct events
      // from collapsing onto each other.
      { jobId: `support-mail-${payload.kind}-${payload.ticketId}` },
    );
  }
}
