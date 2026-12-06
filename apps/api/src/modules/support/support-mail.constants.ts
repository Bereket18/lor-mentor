/** BullMQ queue that carries queued support notification mail. */
export const SUPPORT_MAIL_QUEUE = 'support-mail';

/** Job name used for every support notification mail. */
export const SUPPORT_MAIL_JOB = 'send-support-mail';

/**
 * The only data BullMQ stores for a support mail.
 *
 * The plaintext payload (a student's address and the reply body) is sealed
 * before it reaches Redis: a shared queue is no place for readable student
 * mail, and the same rule already applies to sign-in mail. A worker decrypts
 * it in memory and never logs the result.
 */
export interface SupportMailJobData {
  payload: string;
}

/** The decrypted payload, held only in the API process and the worker. */
export type SupportMailPayload =
  | {
      /** A student opened a ticket; the college's support mailbox is told. */
      kind: 'TICKET_CREATED';
      subject: string;
      category: string;
      ticketId: string;
      ticketNumber: string;
    }
  | {
      /** A staff member answered; the student is told. */
      kind: 'REPLY';
      to: string;
      fullName: string;
      subject: string;
      body: string;
      ticketId: string;
      ticketNumber: string;
    };
