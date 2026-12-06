/**
 * Scheduling constants for the payments/subscription background jobs.
 *
 * Each job has its own transaction-scoped advisory-lock key. The keys are
 * distinct from the auth/support sweeps so one slow job cannot block another,
 * and distinct from each other so the reconciliation, expiry and reminder
 * jobs can run on the same tick.
 */

/** A reconciliation pass every ten minutes. */
export const RECONCILIATION_INTERVAL_MS = 10 * 60 * 1000;

/** The expiry sweep runs hourly, matching the auth cleanup cadence. */
export const SUBSCRIPTION_SWEEPER_INTERVAL_MS = 60 * 60 * 1000;

/** How often the process checks whether the 08:00 reminder window is open. */
export const REMINDER_CHECK_INTERVAL_MS = 60 * 1000;

/** A PENDING checkout is only reconciled after this long. */
export const RECONCILIATION_PENDING_AGE_MS = 5 * 60 * 1000;

/**
 * An EXPIRED/CANCELLED checkout is still reconciled for this long after it
 * closed: a late bank/gateway payment can arrive after the link was closed.
 */
export const RECONCILIATION_TERMINAL_AGE_MS = 72 * 60 * 60 * 1000;

/** Hard cap per pass; the next pass picks up the rest. */
export const RECONCILIATION_BATCH_SIZE = 25;
export const SUBSCRIPTION_SWEEPER_BATCH_SIZE = 200;
export const REMINDER_BATCH_SIZE = 1000;

/** Advisory-lock keys (stable strings, cast to bigint in SQL). */
export const RECONCILIATION_LOCK_KEY = '7420150021';
export const SUBSCRIPTION_SWEEPER_LOCK_KEY = '7420150022';
export const SUBSCRIPTION_REMINDER_LOCK_KEY = '7420150023';

/**
 * Reconciliation calls the gateway inside the lock, so it needs a bound that
 * covers a full batch of slow verify responses.
 */
export const RECONCILIATION_TX_TIMEOUT_MS = 10 * 60 * 1000;

/** The two DB-only jobs should take milliseconds; keep the usual bound. */
export const SCHEDULED_JOB_TX_TIMEOUT_MS = 30 * 1000;

/** Reminders are sent at 08:00 in the college's timezone. */
export const REMINDER_TIME_ZONE = 'Africa/Addis_Ababa';
export const REMINDER_SEND_HOUR = 8;

/** Renewal may start this many days before the current end date. */
export const DEFAULT_RENEWAL_WINDOW_DAYS = 14;
export const RENEWAL_WINDOW_MAX_DAYS = 90;

/** Strict flags; all default off/unchanged unless the literal "true". */
export const PAYMENTS_RECONCILIATION_FLAG = 'PAYMENTS_RECONCILIATION_ENABLED';
export const SUBSCRIPTION_SWEEPER_FLAG = 'SUBSCRIPTION_SWEEPER_ENABLED';
export const SUBSCRIPTION_REMINDERS_FLAG = 'SUBSCRIPTION_REMINDERS_ENABLED';

/** One day in milliseconds; shared by the jobs and the renewal window. */
export const DAY_MS = 86_400_000;
