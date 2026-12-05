# Receipt verification: asynchronous design

Status: **PROPOSED — awaiting approval. No code, migration, flag or UI change is
authorised by this document.** Sections 4–11 need sign-off before implementation.
Date: 2026-12-05.
Base: `origin/main` at `b621213`.
Related: `docs/audit/CHEKI-INTEGRATION-STRATEGY.md` (rate limits and adapter),
`docs/audit/AUDIT_REPORT.md` (no payments queue today).

## 1. Decision summary

Move bank-receipt verification off the HTTP request path and onto a BullMQ queue,
while keeping the existing approval policy exactly where it is:

- `POST /payments/verify` (transaction reference) and `POST /payments/submit`
  (receipt image) validate the request, create the `Payment` row and a
  `ReceiptVerification` row, enqueue one job, and answer `202` immediately.
- A single worker calls Cheki (or the local verifier fallback), runs the existing
  `assessReceipt` decision, and then the existing `finalizeApproval` /
  `createPendingForReview` / `createRejectedVerification` helpers.
- A Redis token bucket shared by every worker keeps the whole deployment below
  Cheki's per-IP ceiling: 30 verify/min and 20 OCR/min.
- The student sees "checking", then "active", "needs review" or "rejected".
- Everything is behind `RECEIPT_VERIFICATION_ASYNC_ENABLED=false`. With the flag
  off, the current synchronous path is unchanged.

The queue is a transport change, not a policy change. There must be exactly one
place that decides approve/review/reject: `PaymentsService.assessReceipt`
(`apps/api/src/modules/payments/payments.service.ts:1077`).

## 2. Why

The current flow is synchronous:

- `POST /payments/verify` → `verifyAndSubmit` (`payments.service.ts:622`) calls
  `this.cheki.verify(...)` (`:747`) inside the request, then `assessReceipt`
  (`:823`), then writes the payment.
- `POST /payments/submit` → `submit` (`:431`) calls `this.cheki.scanReceiptImage`
  inside the request, then `attemptExtractedReceipt` and `assessReceipt`
  (`:985`, `:1033`).
- There is no payments queue. The only BullMQ queues are `ai-generation`, auth
  mail and support mail.

Cheki's documented limits are **per IP**: verify 30/min, batch 5/min (each receipt
in a batch also counts toward verify), parse and OCR 20/min
(`docs/audit/CHEKI-INTEGRATION-STRATEGY.md:67`; source
`https://cheki.et/llms.txt`). The API server makes every call, so all students
share one budget. 300 submissions in 10 minutes is 30 verify/min — exactly the
ceiling, with zero headroom — and any OCR work exceeds 20/min by 50 %. A single
retry storm produces `429` and pushes students into manual review. The adapter
already maps `429` to `RATE_LIMITED` and reads `Retry-After`
(`cheki.service.ts:239-247`, `:406-414`), but nothing schedules the work, so the
request simply waits up to `CHEKI_TIMEOUT_MS` (20 s) and then falls back.

## 3. Goals and non-goals

Goals:

- Answer submission in well under a second; never hold an HTTP request open for a
  bank call.
- Enforce one global budget below Cheki's limits, independent of the number of
  API replicas.
- Survive `429`, timeouts and transient errors without losing a receipt or
  auto-rejecting it.
- Preserve idempotency and the anti-replay guarantee (`Payment.bankReference`
  is `@unique`).
- Make the state observable to the student, the admin and the operator.
- Be reversible with one environment flag.

Non-goals (tracked separately):

- Changing the approval policy, adding payer-name matching, or adding a refund
  reference field.
- Batch verification (`POST /api/verify/batch`).
- Self-hosting Cheki. It is a valid later mitigation (it removes the shared-IP
  limit) but not part of this change.
- Subscription expiry/reminders.

## 4. Proposed flow

```mermaid
sequenceDiagram
    participant S as Student (web)
    participant API as API
    participant DB as Postgres
    participant Q as BullMQ (Redis)
    participant W as Verification worker
    participant C as Cheki / local verifier

    S->>API: POST /payments/verify (or /submit)
    API->>DB: validate plan, active sub, duplicate reference
    API->>DB: create Payment (PENDING) + ReceiptVerification (QUEUED)
    API->>Q: enqueue job (jobId = verificationId)
    API-->>S: 202 { paymentId, verificationStatus: QUEUED }

    Q->>W: job
    W->>W: take a token (Redis bucket)
    alt no token available
        W->>Q: reschedule with delay
    else token
        W->>DB: QUEUED -> RUNNING (guarded)
        W->>C: verify / OCR
        C-->>W: outcome
        W->>DB: assessReceipt -> APPROVE / REVIEW / REJECT
        W->>DB: existing helper (finalizeApproval / createPendingForReview / createRejectedVerification)
        W->>DB: RUNNING -> DONE / NEEDS_REVIEW
    end

    S->>API: GET /payments/:id/verification (poll)
    API-->>S: { status, attempts, message }
```

The request path does only fast, local work: catalog/bank checks, plan lookup,
the one-pending-payment guard, `assertNoActiveSubscription`, reference
uniqueness, and image validation. It never calls Cheki.

## 5. Data model (additive migration)

Recommended: a dedicated table, so money state (`Payment.status`) is not mixed
with transport state and the admin queue filters stay unchanged.

```prisma
enum VerificationKind {
  REFERENCE
  IMAGE
}

enum VerificationStatus {
  QUEUED
  RUNNING
  NEEDS_REVIEW
  DONE
  FAILED
}

model ReceiptVerification {
  id            String             @id @default(cuid())
  paymentId     String             @unique
  kind          VerificationKind
  status        VerificationStatus @default(QUEUED)
  attempts      Int                @default(0)
  lastErrorCode String?            // ChekiFailureCode or internal code
  nextAttemptAt DateTime?
  // Inputs are persisted server-side at submit time; the worker never trusts
  // anything the client sends later.
  bank          String
  reference     String?            // duplicated from Payment.bankReference
  url           String?
  account       String?            // receiving-account digits, not a secret
  imagePath     String?            // filename only; same storage as receiptPath
  createdAt     DateTime           @default(now())
  updatedAt     DateTime           @updatedAt
  completedAt   DateTime?

  payment Payment @relation(fields: [paymentId], references: [id], onDelete: Cascade)

  @@index([status, nextAttemptAt])
  @@index([paymentId])
}
```

Notes:

- `Payment` gains one relation (`verificationJob ReceiptVerification?`). No
  existing column changes; no backfill.
- Existing rows have no verification row and are treated as `DONE`.
- `Payment.bankReference @unique` remains the anti-replay guard. The row is
  created before verification, so a duplicate reference is rejected immediately
  with `409`/`400`, exactly as today.
- The normalized receipt payload continues to live in `Payment.verification`
  (JSON), which the admin panel already reads.
- Retention: the verification row is small; keep it with the payment. If the
  reference must be purged later, `Payment.bankReference` is the existing field
  to clear, and the verification row should be cleared in the same transaction.
  (Decide in review; not part of this proposal.)

Alternative considered: four nullable columns on `Payment`
(`verificationState`, `verificationAttempts`, `verificationError`,
`verificationNextAttemptAt`). Simpler, but it puts queue state on the money row
and makes the admin filters and the state machine harder to reason about. Not
recommended.

## 6. Rate limiter

A Redis token bucket shared by all workers, implemented as one atomic Lua script
(or `INCR` + `PEXPIRE` if the team prefers no Lua). Two independent buckets:

| Bucket | Cheki limit | Proposed budget | Headroom |
|---|---|---|---|
| verify (reference and batch) | 30/min | **20/min** | 33 % |
| parse/OCR (image) | 20/min | **12/min** | 40 % |

The budget is deliberately below the ceiling: a retry, an admin re-verify, or a
manual probe must not push the deployment over. A `429` is still handled: the job
is rescheduled with `Retry-After` (or 60 s) and does not consume a hard-failure
attempt.

Worker concurrency: 2 is enough to keep the bucket full without piling up
timed-out calls; the bucket, not concurrency, is the real cap.

## 7. Worker and idempotency

`ReceiptVerificationProcessor` (`@Processor('payments-verification')`) handles one
job kind per row.

1. Load the verification row and its payment. If the row is not `QUEUED` (or a
   retryable `NEEDS_REVIEW` re-run), exit — another worker owns it.
2. Take a token from the correct bucket. If none, `moveToDelayed` and return.
3. Guarded transition `QUEUED → RUNNING` (`updateMany` with the status in the
   `where`); if `count === 0`, exit.
4. Call Cheki with the persisted inputs, then the local verifier fallback, using
   the same logic as today's `verifyAndSubmit` / `submit`.
5. `assessReceipt` → `APPROVE` / `REVIEW` / `REJECT`.
6. Call the existing helper. `APPROVE` uses `finalizeApproval` (which takes the
   existing `pg_advisory_xact_lock(hashtext('payment-activation'), …)`), so a
   concurrent admin action cannot double-activate.
7. Set `DONE` (approved/rejected) or `NEEDS_REVIEW` (manual queue), stamp
   `completedAt`, and write a `PaymentEvent`.

Idempotency:

- BullMQ `jobId = verificationId`, so a duplicate enqueue is dropped by the
  queue. The guarded `QUEUED → RUNNING` transition is the database backstop.
- `finalizeApproval` is already idempotent/guarded; the worker must not add a
  second approval path.
- `P2002` on `bankReference` is caught and mapped to the existing "already
  submitted" error.

## 8. API contract

Flag off (today, unchanged): `200`/`201` with the current body.

Flag on:

```http
POST /payments/verify
202 Accepted
{
  "paymentId": "…",
  "verificationStatus": "QUEUED",
  "pollAfterMs": 2000
}
```

```http
POST /payments/submit        (multipart)
202 Accepted
{ "paymentId": "…", "verificationStatus": "QUEUED", "pollAfterMs": 2000 }
```

```http
GET /payments/:id/verification      (owner or admin)
200 OK
{
  "status": "QUEUED | RUNNING | NEEDS_REVIEW | DONE | FAILED",
  "attempts": 1,
  "nextAttemptAt": "2026-12-05T09:41:00Z",
  "message": "We are checking your receipt."
}
```

- `message` is a fixed, safe string per status. It never contains a raw Cheki
  error, a reference, or a URL.
- `GET /payments/me` gains `verificationStatus` so the history page can show a
  badge without an extra call.
- Admin endpoints gain `verificationStatus` and `lastErrorCode`; a manual
  "Re-verify" action enqueues a new job (audited, admin-only, subject to the same
  bucket).
- The existing per-user throttle (`10/min`) stays on the submit routes; it
  protects the API, not Cheki.

## 9. Web UX

- After submit: "Checking your receipt…" with a spinner and a poll every 2 s
  (back off to 5 s, then 10 s; stop polling at 2 minutes and show "Still
  checking — we will email you").
- `DONE` + approved: the existing success state (subscription active, receipt
  available).
- `NEEDS_REVIEW`: "We have your receipt. The college will review it." Same copy
  as today's manual-review path.
- `FAILED` after retries: same as `NEEDS_REVIEW` (never a dead end, never a
  client-side rejection).
- Rejected: the existing reason text.
- No optimistic "paid" state. The UI never treats a queued job as payment.

## 10. Failure and retry policy

| Outcome | Action | Terminal state |
|---|---|---|
| `429 RATE_LIMITED` | reschedule with `Retry-After` (default 60 s); do not count as a hard attempt | stays `QUEUED` |
| `UNREACHABLE` / `HTTP_ERROR` / `MALFORMED` | exponential backoff, 3 attempts | `NEEDS_REVIEW` |
| `DECODED_ONLY` / `FALLBACK_REQUIRED` | local verifier fallback (existing); if still unresolved | `NEEDS_REVIEW` |
| OCR finds nothing / OCR error | manual review | `NEEDS_REVIEW` |
| Confirmed bad receipt (`REJECT` decision) | `createRejectedVerification` | `DONE` (payment `REJECTED`) |
| Approval conflict / unique violation | surface the existing message | `DONE` / `FAILED` |
| Job throws unexpectedly | BullMQ retries; after max attempts | `NEEDS_REVIEW` + `VERIFICATION_FAILED` event |

Rules:

- A transient failure must never auto-reject. Only the existing `assessReceipt`
  `REJECT` path rejects.
- Total wall-clock budget per verification (e.g. 15 minutes) bounds retries; past
  it, `NEEDS_REVIEW`.
- Job lock duration must exceed `CHEKI_TIMEOUT_MS` (20 s); use 60 s.
- The `pending` guard (`status: PENDING, method: MANUAL`) still blocks a second
  submission while one is queued or under review. Document this in the UI so a
  student does not retry blindly.

## 11. Rollout

1. Migration + table + flag, all dark. `RECEIPT_VERIFICATION_ASYNC_ENABLED=false`
   keeps the synchronous code path; tests cover both.
2. Staging: 300 simulated submissions against a **mocked** Cheki client, then a
   small sandbox run. Assert the bucket never exceeds the budget, every job
   reaches a terminal state, and no duplicate approval occurs.
3. Production canary: flag on for a small cohort (e.g. one bank, or a percentage
   if the team wants it) for a day; watch queue depth, `RATE_LIMITED` rate,
   `NEEDS_REVIEW` rate and p95 completion.
4. Full flag on. The synchronous path stays in the code until a later cleanup.

Kill switch: setting the flag to `false` stops new enqueues and leaves the
synchronous path; in-flight jobs drain normally. The runbook documents how to
pause/drain the queue with `docker compose exec api …` and how to inspect depth.

## 12. Testing

- Unit (no network): token bucket (budget, refill, `Retry-After`), retry/backoff
  math, status mapping, `message` strings, idempotent `runVerification` (second
  call exits), duplicate `jobId`.
- Worker with a mocked `ChekiService`: `VERIFIED`, `DECODED_ONLY`, `RATE_LIMITED`,
  `UNREACHABLE`, `MALFORMED`, OCR found/none, `P2002`.
- Integration (disposable Postgres): enqueue 300 jobs; assert the number of
  Cheki calls per minute never exceeds the budget, all rows reach a terminal
  state, and there is no double activation; run the existing approval-vs-reject
  and duplicate-reference races.
- Flag-off regression: the existing synchronous suite must stay green unchanged.
- UI: Playwright at 390 and 1280, light and dark, for the checking → approved /
  needs-review / rejected states (per the project's UI verification rule).
- No CI file may call the live Cheki; the opt-in smoke script remains separate.

## 13. Observability and operations

- Metrics: enqueued, running, done, needs-review, failed, rate-limited, retried,
  queue depth, oldest-job age, p50/p95 completion.
- Logs: `verificationId`, `paymentId`, bank, outcome, attempts, redacted
  reference. Never log the full reference, URL, image bytes, or raw Cheki body.
- Alerts: queue depth above a threshold, oldest job older than 5 minutes,
  `RATE_LIMITED` above a small percentage, or `NEEDS_REVIEW` above the expected
  manual rate.
- Admin UI: verification state, attempts, last error code, and a manual re-verify
  action. No raw external error text.

## 14. Security and privacy

- The worker uses only the persisted `paymentId`/verification row; it never
  re-reads client input.
- Ownership is checked on `GET /payments/:id/verification` (owner or admin); a
  student cannot probe another payment id.
- References are already redacted in Cheki logs (`cheki.service.ts:119`); the
  worker must reuse `redact`.
- The image path is the same private `uploads/receipts` storage already used;
  nothing new is web-served.
- The `202` response exposes only the caller's own `paymentId` and a status.

## 15. Open questions for approval

1. **SLO:** is 2 minutes of polling before "we will email you" acceptable, or
   should completion always email?
2. **Budget:** 20 verify / 12 OCR per minute, or 25 / 15? The lower set leaves
   more room for retries.
3. **Data model:** dedicated `ReceiptVerification` table (recommended) or
   nullable `Payment` columns?
4. **Cohort:** full rollout at once, or a one-bank canary first?
5. **Manual-review banks:** skip the queue entirely (recommended — they have no
   automated lookup) or enqueue a no-op for uniform status?
6. **Email on completion:** add a notification, or rely on polling/history?
7. **Retention:** keep the verification row with the payment indefinitely, or
   purge inputs after N days?

## 16. What is not authorised

This document authorises nothing. No branch, migration, flag, queue, endpoint or
UI change may be implemented until sections 4–11 (and the open questions in
section 15) are approved. When approved, the work should be split into: schema +
flag, worker + limiter, API contract, web UX, and load/race verification.
