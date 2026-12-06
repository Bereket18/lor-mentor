import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import {
  SUBSCRIPTION_MAIL_JOB,
  SUBSCRIPTION_MAIL_QUEUE,
  type SubscriptionMailJobData,
  type SubscriptionMailPayload,
} from './subscription-mail.constants';

/**
 * Enqueue a subscription notification instead of sending SMTP inside the
 * scheduled job. BullMQ retries with backoff, so a transient provider failure
 * does not lose the notice.
 */
@Injectable()
export class SubscriptionMailService {
  constructor(
    @InjectQueue(SUBSCRIPTION_MAIL_QUEUE)
    private readonly queue: Queue<SubscriptionMailJobData>,
  ) {}

  async enqueue(payload: SubscriptionMailPayload): Promise<void> {
    const endDate = payload.endDate.toISOString();
    await this.queue.add(
      SUBSCRIPTION_MAIL_JOB,
      {
        kind: payload.kind,
        userId: payload.userId,
        subscriptionId: payload.subscriptionId,
        planName: payload.planName,
        endDate,
        daysLeft: payload.daysLeft,
      },
      {
        // One job per subscription, reminder kind and end date: a renewal
        // moves endDate and therefore legitimately creates a new job.
        jobId: `subscription-mail-${payload.kind}-${payload.subscriptionId}-${endDate}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }
}
