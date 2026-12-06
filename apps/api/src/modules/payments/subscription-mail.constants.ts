/** BullMQ queue for subscription expiring/expired notifications. */
export const SUBSCRIPTION_MAIL_QUEUE = 'subscription-mail';

/** Job name used for every subscription notification mail. */
export const SUBSCRIPTION_MAIL_JOB = 'send-subscription-mail';

export type SubscriptionMailKind = 'EXPIRING_7D' | 'EXPIRING_1D' | 'EXPIRED';

/**
 * What BullMQ stores for a subscription mail.
 *
 * Deliberately contains no email address or name: the worker resolves the
 * recipient from the user id at send time. A shared Redis queue is no place for
 * student contact details, and a deleted user simply produces no mail.
 */
export interface SubscriptionMailJobData {
  kind: SubscriptionMailKind;
  userId: string;
  subscriptionId: string;
  planName: string;
  /** ISO-8601 instant; also part of the job id so a renewal is distinct. */
  endDate: string;
  /** 7 or 1 for the reminders, null for the expiry notice. */
  daysLeft: number | null;
}

/** The payload the application hands to the queue service. */
export interface SubscriptionMailPayload {
  kind: SubscriptionMailKind;
  userId: string;
  subscriptionId: string;
  planName: string;
  endDate: Date;
  daysLeft: number | null;
}
