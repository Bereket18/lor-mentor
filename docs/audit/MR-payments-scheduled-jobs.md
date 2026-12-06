# MR: `feat/payments-scheduled-jobs` → `main`

**Title**

```
feat(payments): scheduled Chapa reconciliation, expiry sweep, reminders and a renewal window
```

## What this MR does

Adds the pre-launch payments/subscription automation and shifts renewal from
"only after expiry" to "inside a configurable window", with no new scheduler
dependency.

1. **Chapa reconciliation** — every 10 minutes, verify `PENDING` checkouts older
   than 5 minutes and `EXPIRED`/`CANCELLED` checkouts updated in the last 72
   hours, at most 25 per pass. It does **not** decide anything itself: it calls
   the existing verify function and `processVerifiedGatewayPayment`, the same
   single decision path as the webhook/callback/verify/lazy resolution. An
   unreachable Chapa leaves every row untouched and is counted as `retry`.
2. **Subscription expiry sweep** — hourly, move `ACTIVE` subscriptions whose
   `endDate` has passed to `EXPIRED` via a guarded `updateMany`, and write the
   audit row, the `SUBSCRIPTION_EXPIRED` in-app notice and a queued email.
   Idempotent; a later `endDate` is never touched.
3. **Renewal reminders** — daily at 08:00 `Africa/Addis_Ababa`, send the 7-day
   and 1-day notices. Deduped in the database by
   `SubscriptionReminderLog(subscriptionId, kind, endDate)`; a renewal moves
   `endDate` and legitimately produces a fresh pair.
4. **Renewal window** — `RENEWAL_WINDOW_DAYS` (default 14, integer 1–90) lets a
   student start a renewal while the subscription is still `ACTIVE`. Approval
   still extends from the existing `endDate`, so renewing early never shortens
   the paid period, and the one-`PENDING`-payment-per-user rule is unchanged.

## Design guarantees

- **Flags off by default.** `PAYMENTS_RECONCILIATION_ENABLED`,
  `SUBSCRIPTION_SWEEPER_ENABLED`, `SUBSCRIPTION_REMINDERS_ENABLED` are all
  `false` unless the literal (case-insensitive) `"true"` is set.
- **One runner.** Each job has its own `pg_try_advisory_xact_lock` key and runs
  in-process on the existing hourly-timer pattern, so two API instances still
  produce a single run. No cron, worker or new dependency.
- **Counts-only logs.** Reconciliation logs `examined/approved/…/retry/failed`;
  the sweep and reminders log counts and mail queue results. No reference or
  address is logged.
- **Mail is queued, not sent inline.** Expiry and reminder notices go through a
  new `subscription-mail` BullMQ queue (3 attempts, exponential backoff); the
  job payload contains no email address or name — the worker resolves the
  recipient from the user id at send time. A missing address is skipped.

## Database

One additive migration, `20261206120000_payments_scheduled_jobs`:

- enum `SubscriptionReminderKind` (`EXPIRING_7D`, `EXPIRING_1D`);
- table `SubscriptionReminderLog` with unique
  `(subscriptionId, kind, endDate)` and FK `onDelete: Cascade`;
- notification types `SUBSCRIPTION_EXPIRING_7D` / `SUBSCRIPTION_EXPIRING_1D`
  (the old `SUBSCRIPTION_EXPIRING` is kept for existing rows).

No backfill, no column changes.

## Configuration / operations

New variables in `.env.example` and `.env.production.example`, documented in
`docs/deployer/40-PAYMENTS.md` §1.10 and `docs/deployer/60-ENVIRONMENT-VARIABLES.md`,
with troubleshooting rows in `92-TROUBLESHOOTING.md`:

| Variable | Default | Purpose |
|---|---|---|
| `RENEWAL_WINDOW_DAYS` | `14` | Days before `endDate` a renewal may start (1–90) |
| `PAYMENTS_RECONCILIATION_ENABLED` | `false` | 10-minute Chapa reconciliation |
| `SUBSCRIPTION_SWEEPER_ENABLED` | `false` | Hourly expiry sweep |
| `SUBSCRIPTION_REMINDERS_ENABLED` | `false` | Daily 08:00 Addis reminders |

`docs/annex/HANDOVER.md` no longer implies reconciliation is manual/future. The
pricing page and support FAQ explain early renewal without hardcoding the window
length.

## Tests and gates

- Unit tests with a mocked clock: candidate window, reminder buckets, Addis send
  hour, flag strictness, once-per-day guard.
- Real-Postgres tests: single-runner advisory lock, idempotent sweep with audit +
  notification + queued mail, reminder unique key, renewal-triggered re-send.
- The gateway matrix gains a `reconciliation` entry point — **750 combinations**,
  proving the sweep can only produce outcomes the single decision function
  allows.
- Full gates on a disposable WSL/Postgres environment at `8a7dd4b`:
  **API 67/67 suites, 1087/1087 tests; web 110/110; matrix 750/750**; API/web
  typecheck, API build, web build, web lint, anatomy validators and the Python
  verifier all pass. Details, including the two specs fixed mid-run, are in
  `docs/audit/GATE-EVIDENCE-payments-scheduled-jobs.md`.

## Deploy notes

1. Apply the migration (`prisma migrate deploy`) before the new API boots.
2. Leave the three flags `false`; enable reconciliation first after the webhook
   and `CHAPA_TIMEOUT_MS` are known good, then the sweep, then reminders.
3. `RENEWAL_WINDOW_DAYS` can ship at `14`; changing it only changes when a
   renewal may be *started*, never the paid duration.

## Commits

```
66a9243 docs: record the real gate evidence for the payments scheduled jobs
8a7dd4b test: keep the reminder/FAQ fixtures valid in a shared database
c4ace08 docs: document scheduled payments jobs and the renewal window
0250d02 test(api): cover scheduled jobs, locks, reminders and reconciliation outcomes
b02b262 feat(api): run Chapa reconciliation, expiry sweep and reminders in process
bc1d482 feat(db): add subscription reminder log and notification types
```

28 files, +2389 / −149. No syntax or config gates touched; `AUTH_GOOGLE_ENABLED`
and `SUPPORT_RETENTION_ENABLED` are unchanged.
