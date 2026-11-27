# Passwordless login: as-built design and remaining work

Status: **approved for continued implementation; email link + six-digit code is implemented and its P0, P1 and P2 correctness items are closed. The Phase 4 scoping decisions (section 14) are implemented.**
Production enablement: **not yet approved** until the Phase 4 staging gate (section 10) passes with a real mail sink and the final security review is recorded.
Date: 2026-11-26. Branch: `feat/passwordless-login`. Phase 1 closes P0-1 to P0-4; Phase 2 closes P1-1 to P1-12 and the P2 correctness items (P2-1 to P2-9). The Phase 4 scoping pass closes decisions D-1 to D-7 (section 14).
Base: `origin/main` at `63e31f019490fa02e0ad34256d8815e72feef9b4`.

This revision replaces the earlier "proposed — awaiting approval; no implementation
authorised" document. The implementation described below exists and was verified on
this branch. Where the earlier design and the code differ, section 8 records the
correction and section 9 records the remaining defect. The document is therefore an
as-built design plus a gated plan, not a proposal for code that has yet to be written.

## 1. Scope and decision summary

Approved and implemented:

- Email sign-in with one challenge that can be redeemed either by a six-digit code on
  the initiating browser or by an emailed link on any browser, with an explicit
  "Continue here" POST.
- A restricted profile-completion grant for a verified newcomer, producing a
  `STUDENT` account only after the profile POST.
- An AES-256-GCM encrypted, bounded BullMQ `auth-mail` queue. The request path only
  enqueues ciphertext; a worker sends and skips non-deliverable decoys.
- Session versioning (`User.sessionVersion`) and an authentication-method claim
  (`am`) on access and refresh tokens. Administrator roles remain password-only at
  issuance, refresh and access-token validation.
- Redis-atomic request budgets with HMAC keys and fail-closed 503 behaviour.
- Database-backed issuance caps as a second layer.
- Pre-hijack recovery for an unverified password account that proves its email.
- A read-only link preview before confirmation: the token travels in the POST body,
  the page shows only the address and request time, nothing is consumed or audited,
  and the response is `no-store` and rate-limited.
- Password-only policy centralised in `isPasswordOnlyAccount({ role, isAnatomyReviewer })`:
  administrators and anatomy reviewers are refused a passwordless session at issuance,
  refresh and access-token validation, including when the reviewer flag changes after
  sign-in.
- A legacy unverified-password recovery now shows the exact notice "We signed you in.
  Your old password was disabled; set a new one in Profile", emails the owner, and
  keeps the `AUTH_PREHIJACK_RECOVERED` audit row.

Deferred, not implemented:

- A nonce-based CSP (P2-8). The auth pages ship a self-only CSP now; the nonce variant
  waits on the root layout's inline theme script.

Implemented behind a disabled flag (section 9, Phase 3):

- Google/OIDC sign-in. The schema (`AuthIdentity`, `AuthProvider`, `AuthMethod.GOOGLE`),
  the `AuthOAuthTransaction` store, the server-side OIDC flow and the web button all
  exist, but `AUTH_GOOGLE_ENABLED` stays false: the routes answer a uniform 503,
  `/auth/methods` reports `googleEnabled: false` and the login page renders no Google
  button. Turning it on is a Phase 4 enablement decision. Earlier revisions refused
  `AUTH_GOOGLE_ENABLED=true` at boot; that refusal is now replaced by credential
  validation (see section 9).

Closed since the earlier revision: the scheduled cleanup job (P1-4), the auth-page CSP
and Fetch-Metadata checks (P1-5), and the screenshot/accessibility evidence (section 12).
Those are implemented and recorded in the gate report, not deferred.

Out of scope for this document: the separate account-cleanup script that is waiting
on the user-marked list in `02-marking-sheet.sql`, and the role-scoped portal
enforcement study in `docs/design/role-scoped-sign-in.md`.

## 2. Verified implementation evidence

The table below is the pre-Phase-1 baseline at `1c74a0b`. The Phase 1 and Phase 2
re-verifications are recorded after it.

| Check | Result |
|---|---|
| API unit/integration suite | 51 suites / 811 tests passed; 2 suites / 21 skipped |
| Web unit suite | 89 tests passed |
| API `tsc --noEmit` | clean |
| Web `tsc --noEmit` | clean |
| Web ESLint | exit 0; one pre-existing warning in `admin/payments/page.tsx` |
| Real-HTTP passwordless smoke | 39/39 checks passed |
| Next.js production standalone | serves `/login`, `/auth/email/confirm` and `/complete-profile` with `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex, nofollow`, `Cache-Control: no-store` |
| Browser verification | login method toggle, email confirmation page and profile-completion UI exercised manually |
| Screenshots / a11y manifest | **not produced**; `C:\Users\berek\Desktop\lor-screens\passwordless-login\` does not exist |

Phase 1 (2026-11-21) was re-verified on the pre-commit working tree: the Prisma schema
validates; 26/26 migrations applied to a fresh disposable PostgreSQL database and
`migrate status` reports up to date; API `tsc --noEmit` and ESLint are clean on the
touched files; the API suite is 54 passed suites / 841 passed tests / 21 skipped. A
real-HTTP run against the built API passed 39/39 checks (existing, unknown and new
users, code and link sign-in, binding enforcement, single use, cross-device
confirmation, administrator suppression and queued delivery). A dedicated
initiation-parity run passed 18/18 checks: identical body keys for eligible and
suppressed addresses, a binding cookie on every start, distinct handles, stable
handles on cooldown with a fresh binding, and no mail for administrator or inactive
addresses. Mail now arrives from the worker after the 202, so the harness polls the
sink briefly.

The disposable-QA environment used PostgreSQL `55433`/`55434`, Redis `6379`, SMTP sink
`1025`, API `4000` and web `3000`, with a local mail sink writing `.eml` files outside
the repository. No real credentials, production database or production mail
transport was used. The Next.js security upgrade is commit `81da5a4` on this branch;
the separate local branch `chore/next-security-upgrade-16.4.6` (`e06d5c8`) is not part
of the delivered history.

Phase 2 (2026-11-24) re-verified on the branch tip `4a8fb22`: the API suite is 58 passed
suites / 880 passed tests / 21 skipped (901 total); the web unit suite is 89 passed; API
and web `tsc --noEmit` are clean; the web production build exits 0; and GitHub Actions
(the `CI` workflow) is green. The screenshot/a11y manifest now exists at
`C:\Users\berek\Desktop\lor-screens\passwordless-login\` (30 screenshots, 0 failures), so
the "not produced" line in the baseline table above is superseded. The executed Phase 2
evidence, its exclusions and the defect it uncovered are in the gate report.

Phase 4 scoping pass (2026-11-26): each decision was committed separately (section 14).
Focused checks were run locally for the API changes — `tsc --noEmit` clean, targeted
ESLint clean apart from pre-existing rules in untouched specs, and the focused Jest
suites green (`passwordless.service`, `passwordless.redaction`, `passwordless.controller`
and `mail.service`: 82/82). The full API and browser suites and the production-like gate
matrix were **not** re-executed on this host because the Windows machine did not have
enough memory; those are the item in section 12 and are reported as self-reported below.

## 3. Invariants and their as-built status

| Invariant | Status |
|---|---|
| Both passwordless flags default to `false` and are enforced server-side. | Met. Disabled methods fail closed with 503, not merely hidden UI. |
| Password login and `/admin-login` remain available; `ADMIN`/`SUPER_ADMIN` never receive or refresh a passwordless session. | Met. `issueSession`, refresh and the JWT strategy re-read the role; access tokens also check the method. |
| Anatomy reviewers are password-only like administrators, even if the flag is set after sign-in. | Met. `isPasswordOnlyAccount({ role, isAnatomyReviewer })` is the single policy; email-link and Google issuance are refused with the uniform message, and refresh/access re-read the flag. |
| Roles and privileges come only from the database. | Met. Email domain, request fields and (future) Google claims never set a role. New users are `STUDENT`. |
| GET/HEAD never consume a link, create a user, or establish a session. | Met. The confirmation page captures the fragment, scrubs it, and waits for a click. |
| A challenge is consumed at most once, atomically. | Met for the claim (`updateMany` with `consumedAt: null`, `supersededAt: null`, unexpired). See P1-1 for concurrent *issuance*. |
| Codes are stored as a slow peppered hash; link secrets as a fast digest of 256-bit material; plaintext never reaches the database. | Met. `bcrypt(10)` over `HMAC-SHA256(AUTH_CODE_PEPPER, challengeId:code)`; link and binding values are SHA-256 digests. |
| Rate limits are cross-instance, HMAC-keyed and fail closed. | Met. Redis Lua `INCR` + `PEXPIRE`; raw email/IP/cookie values are never stored; Redis failure returns a uniform 503. |
| Email-link secrets travel in a fragment and confirmation is an explicit CSRF-protected POST. | Met. |
| Cross-device link confirmation is allowed only with `destination: "current-browser"`. | Met. The server ignores the original binding on `POST /email/confirm` but still requires the high-entropy link token and receiving-browser CSRF. |
| Initiation is indistinguishable for existing, unknown, inactive and administrator addresses. | Met. Every well-formed start after validation persists a challenge-shaped row and returns a handle plus a fresh binding cookie; suppressed rows are `deliverable=false` and enqueued as decoys the worker drops. |
| One challenge per address is active at a time. | Met since P1-1: issuance takes a transaction-scoped advisory lock keyed by an HMAC of the address, so concurrent starts serialise and the later one supersedes the earlier. |
| Profile completion cannot mutate an account that appeared mid-grant, including an administrator. | Met. One transaction re-reads and locks an existing user, refuses admin/inactive/identity mismatch before mutation, consumes the grant inside the transaction, and maps a create race to 409. |
| No plaintext credential is logged. | Met. The live canary run and `passwordless.redaction.spec.ts` assert that the address, code, token and link never reach the request log, the audit event, the mail payload or the worker log. |
| Schema changes are additive. | Met. No drops, renames or nullability changes to existing columns. |
| Password reset invalidates existing access and refresh tokens. | Met. `claimResetToken` increments `sessionVersion`; the denylist also revokes refresh tokens issued before the reset. |
| An authenticated request resolves the user exactly once. | Met. The JWT strategy performs one lookup; `apps/api/src/common/strategies/jwt.strategy.spec.ts` asserts exactly one `user.findUnique` per authenticated request. |

## 4. As-built flows

### 4.1 Start

1. `POST /api/v1/auth/email/start` passes `AuthCsrfGuard`, then the per-IP Redis
   budgets (60/minute and 600/hour).
2. The service refuses with 503 if `AUTH_EMAIL_LINK_ENABLED` is false.
3. The email is trimmed/lowercased with the shared normaliser and checked for a
   plausible shape and bounded length. A malformed value returns 400 with a
   shape-only message.
4. The user is looked up by email.
   - Administrator: write `AUTH_PASSWORDLESS_ADMIN_REFUSED`; the row is still created
     as a non-deliverable decoy.
   - Inactive: the row is created as a non-deliverable decoy.
5. If an active challenge for the address was created less than 60 seconds ago,
   return that challenge's id with `retryAfterSeconds: 60`, rotate its binding, and
   return a fresh cookie. Nothing new is written or sent.
6. Otherwise `mayIssue` consumes the Redis 5/hour and 10/day address budgets and then
   checks the durable `AuthChallenge` counts. A refusal still creates a decoy.
7. A challenge is created with purpose `LOGIN` when a user exists and `SIGNUP`
   otherwise. All still-active email challenges for the address are marked
   `supersededAt` in the same array transaction as the insert.
8. The plaintext six-digit code and 256-bit link secret exist only in memory. The row
   stores `bcrypt(HMAC(pepper, id:code))`, `sha256(linkToken)`, `sha256(browserNonce)`,
   the `deliverable` marker and the validated return path.
9. An encrypted BullMQ job is enqueued for every start, including decoys. Redis holds
   only an AES-256-GCM envelope; the worker decrypts it in memory, sends only when
   `deliverable=true`, and audits success or a safe failure category. A queue failure
   is audited and does not change the response.
10. The response is `202 {message, challengeId, retryAfterSeconds: 60}` and always sets
    a fresh `auth_ch_` binding cookie.

### 4.2 Resend

`POST /api/v1/auth/email/resend` requires the `auth_ch_` binding cookie. A missing or
wrong binding, an unknown challenge, and a cooldown hit all return the same 202 shape
and change nothing. An eligible resend creates a new challenge, supersedes every
active email challenge for the address, enqueues a new email and rotates the binding
cookie. A suppressed address gets the same shape with a non-deliverable decoy row.

### 4.3 Code proof

`POST /api/v1/auth/email/code` accepts exactly six digits, preserving leading zeroes.
The order is deliberate:

1. Shape check; a malformed code spends one timing-equaliser bcrypt comparison.
2. Challenge lookup; an unknown id also spends the equaliser.
3. Address-wide Redis budget (20/hour across resends), counted before the binding
   check so a wrong-browser submission still spends the address budget.
4. Binding check: the submitted cookie's SHA-256 must equal `browserNonceHash` in
   constant time. A correct code from the wrong browser is rejected.
5. Attempt reservation: a conditional `UPDATE` increments `attempts` only while
   `attempts < 5`, the row is unconsumed, unsuperseded and unexpired. The database,
   not a read-then-write check, enforces the cap.
6. Constant-time digest comparison through bcrypt.
7. Atomic claim (`consumedAt` set) and finalisation.

Every failure is the same 400 message. No remaining-attempt count or eligibility
detail is returned.

### 4.4 Link proof and cross-device confirmation

`POST /api/v1/auth/email/confirm` accepts `{challengeId, token, destination}`. The
token must be a string of at least 20 characters; its SHA-256 is compared with the
stored unique digest in constant time. As in 4.3, an attempt is reserved from the
shared per-challenge budget (a conditional `UPDATE` while `attempts < 5`) before the
comparison, so code guesses and link guesses draw on the same counter (P2-6). The
original browser binding is intentionally not required, because the link may be opened
on a phone after sign-in started on a laptop. The explicit
`destination: "current-browser"` value is the consent record. On success the challenge
is claimed atomically and finalised. The initiating device's code/link becomes invalid;
no session is pushed to it.

The current implementation does **not** mint a fresh receiving-browser binding on
cross-device success; it clears the challenge cookie. That is consistent with the
link being a bearer capability held in the email, but the earlier design's wording
about a "fresh receiving browser binding" was inaccurate.

The confirmation page is code-free. Before it offers the confirm action it calls a
read-only preview, `POST /api/v1/auth/email/preview`, with the link token in the
request body. A live link answers `200 {email, requestedAt}`; a wrong, expired or
already-used proof answers the same generic 400 as a failed proof and reveals
nothing. The preview spends no attempt, consumes nothing and writes no audit row,
and its response is `no-store`. It draws on the same generous IP/browser budgets as
confirmation (see 7.4).

### 4.5 Finalisation

After a successful claim, the account is re-read by the challenge's normalised email:

- Administrator, anatomy reviewer or inactive: audit where appropriate, return the
  uniform 400 proof failure. No session, identity mutation or grant is produced.
- No user: issue a ten-minute `EnrollmentGrant` and return
  `{next: "complete_profile", redirectTo: "/complete-profile"}`. The grant token is
  written only as an HttpOnly cookie; no access/refresh JWT is issued.
- Unverified email: treat the existing password as attacker-controlled. In one
  transaction, replace the password hash with a hash of a discarded random secret,
  set `passwordLoginEnabled=false`, mark the email verified, clear reset tokens and
  lockout state, clear `profileCompletedAt`, increment `sessionVersion`, and supersede
  pending challenges and verification codes. Then email the owner that the old
  password was disabled and issue a recovery grant marked
  `legacyPasswordRecovery=true`, so the UI can show the exact notice after the
  profile step. `AUTH_PREHIJACK_RECOVERED` is audited; if the notice email fails,
  `AUTH_PREHIJACK_NOTICE_FAILED` is audited and the committed recovery stands.
- A passwordless signup that never finished its profile (`profileCompletedAt` null
  and `passwordLoginEnabled` false): issue a grant.
- Otherwise: issue new session tokens with the current `sessionVersion` and
  `am=EMAIL_LINK`, and redirect to the validated return path or the role home.

### 4.6 Profile completion

`GET /api/v1/auth/profile-completion` reads the grant cookie and returns
`{email, existingAccount, expiresAt}` without consuming anything. An invalid, expired
or already-consumed grant returns 404. A disabled method returns 503.

`POST /api/v1/auth/profile-completion`:

1. Finds the unconsumed, unexpired grant and checks that its method is still enabled.
2. Validates the department (exists, not archived) and academic year (exists, not
   archived, belongs to that department).
3. Re-reads any user by the grant's email and locks the row (`FOR UPDATE`) before
   reading its role and activity. A newcomer grant whose address now has an account,
   a recovery grant whose user vanished, or a different account at the address is a
   409 conflict. An administrator or inactive account is refused before mutation.
4. Consumes the grant with a conditional `UPDATE` inside the same transaction, after
   every check. A later failure rolls the consumption back.
5. Updates the existing user's profile (recovery path, without touching the password
   policy) or creates a new verified `STUDENT` with a discarded random password hash
   and `passwordLoginEnabled=false`. A P2002 create race becomes a 409 conflict.
6. Audits `AUTH_PROFILE_COMPLETED`, issues a session through `issueSession`, and
   returns `{next: "signed_in", redirectTo, user}`, plus
   `recoveredLegacyPassword: true` only when the grant came from the legacy-password
   recovery path.

### 4.7 Session issuance, refresh and revocation

- Access and refresh tokens carry `ver` (session version) and `am` (auth method).
  Legacy tokens without them are read as version 0 and method `PASSWORD`.
- `JwtStrategy` loads the user, rejects inactivity, compares `ver` with the database,
  and rejects a non-password method for a password-only account (`ADMIN`, `SUPER_ADMIN`
  or an anatomy reviewer).
- Refresh repeats the same version and method checks before rotating.
- `issueSession` re-reads the user and refuses password-only accounts and inactive
  accounts even if a future caller forgets the earlier checks, so a reviewer flag set
  after sign-in still ends the passwordless session at the next refresh.
- Password login checks `passwordLoginEnabled` as a second gate, so a recovered
  account with a discarded hash cannot be opened with an old password even if the
  hash comparison were somehow restored.
- Password reset sets `passwordLoginEnabled=true`, increments `sessionVersion`, and
  revokes pre-reset refresh tokens through the denylist.
- Logout and refresh rotation use the existing JWT denylist.

## 5. As-built data model

The migration `20261116120000_passwordless_auth` is additive.

| Model / field | Actual semantics |
|---|---|
| `AuthChallenge.id` | 256-bit base64url random handle, primary key. |
| `purpose` | `LOGIN` or `SIGNUP`; selected server-side and never disclosed at initiation. |
| `email` | Normalised destination. Re-resolved to a user at consumption. |
| `userId?` | Nullable relation recording who the challenge was issued for, if anyone. |
| `linkTokenHash` | Unique SHA-256 of a 256-bit link secret. |
| `codeHash` | bcrypt cost 10 over `HMAC-SHA256(AUTH_CODE_PEPPER, challengeId:code)`. |
| `browserNonceHash` | SHA-256 of the 256-bit value in the `auth_ch_` cookie. |
| `attempts` | Integer default 0. The cap is enforced by conditional updates requiring `attempts < 5`, and by the `CHECK ("attempts" >= 0 AND "attempts" <= 5)` constraint `AuthChallenge_attempts_range` (migration `20261124120000_auth_challenge_attempts_check`). |
| `expiresAt`, `consumedAt`, `supersededAt`, `createdAt` | 15-minute fixed lifetime; nullable terminal timestamps; expiry checked on every claim. |
| `returnPath?` | Canonical local path from the fixed allowlist. |
| `AuthIdentity` | `id`, `userId`, `provider=GOOGLE`, `subject`, `createdAt`; unique `(provider, subject)` and `(userId, provider)`. Currently unused. |
| `EnrollmentGrant` | `id`, unique `tokenHash`, `email`, optional `userId`, `method`, optional `googleSubject`, `browserNonceHash`, `legacyPasswordRecovery` (default false; true only for a legacy-password recovery), `returnPath`, `expiresAt`, `consumedAt`, `createdAt`. |
| `User.passwordLoginEnabled` | Default `true`; set false for passwordless/recovered accounts until a deliberate password reset. |
| `User.sessionVersion` | Default 0; included in both token types and checked on every access and refresh. |
| `User.profileCompletedAt` | Set when a passwordless user finishes the profile step; existing registrations are treated as complete without a bulk update. |

`EnrollmentGrant.browserNonceHash` is currently set to `sha256(grantToken)`, the same
value as `tokenHash`. There is no independent grant-binding nonce; the grant is a
bearer capability held in an HttpOnly cookie. The implementation and documentation
must describe it that way unless a separate nonce is added.

The `attempts` CHECK constraint (`AuthChallenge_attempts_range`, migration
`20261124120000_auth_challenge_attempts_check`) is the defence-in-depth layer; the
conditional `UPDATE` remains the effective control (P1-8, closed).

## 6. As-built API contract

All routes are under `/api/v1/auth`. The web app proxies them same-origin. State-changing
routes require JSON, an exact allowed `Origin`, and the double-submit CSRF header.

| Method and path | As-built behaviour |
|---|---|
| `GET /methods` | 200 `{googleEnabled, emailLinkEnabled}`; flags only. Redis-backed 60/IP/minute; 503 if Redis is unavailable. |
| `GET /csrf` | 200 `{csrfToken}`; sets the `auth_bid_` cookie once (30 days) and the `auth_cs_` cookie (15-minute max age). 60/IP/minute. |
| `POST /email/start` | 202 `{message, challengeId, retryAfterSeconds: 60}`. Always sets a fresh `auth_ch_` and persists a challenge-shaped record; suppressed addresses get a non-deliverable decoy. 60/IP/minute and 600/IP/hour. |
| `POST /email/resend` | 202 with the same body shape; requires the original `auth_ch_` binding. 60/IP/minute and 600/IP/hour. |
| `POST /email/code` | 200 completion on success; otherwise 400 generic proof failure. 300/IP/10 minutes, 10/browser/10 minutes, 20/address/hour. |
| `POST /email/preview` | 200 `{email, requestedAt}` for a live link; otherwise 400 generic proof failure. Read-only: the token travels in the body, no attempt is spent, nothing is consumed and no audit row is written. 300/IP/10 minutes, 10/browser/10 minutes. |
| `POST /email/confirm` | 200 completion on success; otherwise 400 generic proof failure. `destination` must be `"current-browser"`. 300/IP/10 minutes, 10/browser/10 minutes. |
| `GET /profile-completion` | 200 `{email, existingAccount, expiresAt}`; **404** for an invalid/expired/consumed grant; 503 if the grant's method is disabled. 60/IP/minute (`profile:status`). |
| `POST /profile-completion` | 200 completion; 400 for an invalid grant or field error; 409 for the email-conflict path; 503 if the method is disabled. 30/IP/10 minutes and 5/grant/10 minutes. |

A disabled method returns **503**
`{"statusCode":503,"message":"Sign-in is not available right now"}`. It does not return
404. The `AuthMethodsConfig` comment now states the same uniform 503 (P2-4, closed).

Success bodies:

- Signed in: `{next: "signed_in", redirectTo, user}` with session cookies.
- Profile needed: `{next: "complete_profile", redirectTo: "/complete-profile"}` with an
  enrollment cookie.
- No access/refresh/link/grant token is ever returned in JSON.

The generic proof failure is:

> We couldn't complete sign-in. Request a new email and try again.

The generic initiation message is:

> If this address can use email sign-in, you'll receive a link and a six-digit code.
> You can also create your student account this way.

## 7. Cookies, CSRF, redirects and rate limits

### 7.1 Cookies

Base names are `auth_bid_`, `auth_cs_`, `auth_ch_` and `auth_en_`. In production each is
prefixed with `__Host-` and set with `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/` and
no `Domain`. Development uses the unprefixed names without `Secure`.

| Cookie | Lifetime | Purpose |
|---|---|---|
| `auth_bid_` | 30 days | Stable browser identifier for request budgets. Minted once by `GET /csrf` and never rotated. |
| `auth_cs_` | 15 minutes | CSRF synchronizer value. |
| `auth_ch_` | 15 minutes | Challenge browser binding; rotated on a new/resend-issued challenge. |
| `auth_en_` | 10 minutes | Profile-completion grant token. |

These are host-only and separate from the existing session cookies, so a parent-domain
session cookie is never widened to cover them. Session cookies remain the existing
access/refresh pair.

### 7.2 CSRF

`AuthCsrfGuard` enforces:

1. `Content-Type` includes `application/json`;
2. `Origin` is present and exactly matches one of `CORS_ORIGIN`, `WEB_PUBLIC_URL` or
   `API_PUBLIC_URL` (after trimming a trailing slash and lowercasing);
3. Fetch-Metadata, when the browser sends it, describes a same-origin (or same-site)
   fetch: `Sec-Fetch-Site` must be `same-origin`/`same-site`, and a `navigate` mode or a
   `document`/`iframe`/`frame`/`embed`/`object` destination is refused;
4. the `x-auth-csrf` header equals the `auth_cs_` cookie in constant time.

The guard is in addition to `SameSite=Lax` and CORS. It is attached to every passwordless
POST. GET/HEAD/OPTIONS pass through. A request without Fetch-Metadata headers is not a
browser document/fetch submission and is still held to rules 1, 2 and 4.

### 7.3 Redirect allowlist

The exact allowlist is:

`/dashboard`, `/courses`, `/support`, `/support/tickets`, `/profile`, `/teacher`.

`sanitizeReturnPath` rejects schemes, protocol-relative forms, backslashes, control
characters, encoded separators, query strings and fragments, and any value not in the
list. The fallback is `/dashboard`, with `/teacher` for a teacher role. The current
implementation does not reject a role-inaccessible destination at completion (for
example, a student asking for `/teacher`); the destination page's own guard is the
remaining control. This is P1-9.

### 7.4 Rate limits

| Action | Policy |
|---|---|
| Start/resend | 60-second address cooldown; 5/address/hour and 10/day (Redis + durable counts); 60/IP/minute and 600/IP/hour. |
| Code | 5 submitted comparisons/challenge (conditional `UPDATE`); 20/address/hour; 300/IP/10 minutes; 10/browser/10 minutes. |
| Link preview | 300/IP/10 minutes; 10/browser/10 minutes. Read-only: no attempt or consumption. |
| Link confirm | 300/IP/10 minutes; 10/browser/10 minutes. |
| Profile POST | 30/IP/10 minutes; 5/grant/10 minutes. |
| Profile status (GET) | 60/IP/minute (`profile:status`). |
| Methods/CSRF | 60/IP/minute. |

Address caps, cooldowns and admin/inactive suppression return the generic 202. An
IP/browser-wide limit returns 429 with `Retry-After`. A Redis failure returns a
uniform 503; password and admin flows do not call this service and keep working.

**Why the IP ceilings are high.** A campus lab or residence hall can present one public
address for hundreds of people, so a tight per-IP number turns a shared NAT into a denial
of service against legitimate sign-in. The ceilings are sized for that reality: 60/minute
and 600/hour for issuance, and 300/10 minutes for code and link traffic. A lab of about
100 people can each start once, mistype a code once and retry inside one window without
sharing a 429. They are not the control that protects an account. Per-address delivery
(5/hour, 10/day), the 60-second cooldown, the 20/address/hour code budget, the 5-attempt
challenge budget and the 10/10-minute per-browser budgets all trip far earlier. The IP
ceiling only bounds a single host that loops requests. Google's start and callback
ceilings stay lower because those are navigations, not credential submissions.

The read-only link preview deliberately reuses the confirmation budgets
(`CONFIRM_IP_PER_TEN_MINUTES`, `CONFIRM_BROWSER_PER_TEN_MINUTES`) instead of defining
its own. A probing page therefore cannot get a second, cheaper allowance, and the
shared 300/10-minute ceiling is still the generous one described above because the
preview spends no attempt and consumes nothing.

The browser bucket is keyed by the stable `auth_bid_` cookie (P1-2, closed): `GET /csrf`
mints it once and never rotates it, so refreshing the CSRF token no longer resets the
browser budget. A request without it falls back to the CSRF bootstrap value so the budget
is still enforced. Only clearing every cookie yields a fresh browser bucket, like a new
device; the per-IP and per-address budgets are unaffected.

## 8. Corrections to the earlier design

| Earlier claim | As-built reality | Action |
|---|---|---|
| Status was "proposed — awaiting approval; no implementation authorised". | The email flow, schema, UI, tests and Next.js upgrade are implemented and pushed at `1c74a0b`. | Replaced by this as-built document. |
| Disabled methods return 404. | They return 503. | Contract corrected; the `AuthMethodsConfig` comment now matches (P2-4, closed). |
| `GET /profile-completion` returns 401 for an invalid grant. | It returns 404. | Contract corrected. |
| `POST /profile-completion` returns 401 for an invalid grant. | It returns 400 (and 409 for the email-conflict case). | Contract corrected. |
| `attempts` has a database 0–5 constraint. | A conditional `UPDATE ... WHERE attempts < 5` enforces the cap; the CHECK was absent at the time. | Document corrected; CHECK added as P1-8 (closed). |
| `AUTH_TRANSIENT_ENCRYPTION_KEY` and `AUTH_POST_LOGIN_PATHS` are configuration. | `AUTH_TRANSIENT_ENCRYPTION_KEY` now exists and is required when email sign-in is enabled; it encrypts queued mail. The path allowlist remains a fixed constant. | Contract corrected for the encryption key; post-login paths remain code. |
| Mail is delivered by a bounded, encrypted BullMQ job. | The `auth-mail` queue carries AES-256-GCM envelopes only; a worker sends deliverable payloads with three bounded retries and skips decoys. | Closed; P0-3. |
| A daily cleanup job removes expired challenges/grants. | No scheduled job existed at the time. | Corrected; the hourly sweep `AuthCleanupService` now ships it (P1-4, closed). |
| Auth pages carry a restrictive CSP and Fetch-Metadata checks. | The three pages carry `Referrer-Policy`, `X-Robots-Tag`, `Cache-Control` and a self-only `Content-Security-Policy`; `AuthCsrfGuard` refuses cross-site/navigation Fetch-Metadata. | Closed; P1-5. |
| The profile grant is consumed and the user is created in one transaction. | `completeProfile` re-reads the grant and locks an existing user inside one transaction, consumes only after checks, and lets a failure roll both back. | Closed; P1-3 and P0-2. |
| A successful sign-in revokes the presented prior refresh token. | Completion verifies and denylists the presented refresh `jti` before writing the new pair; the live run's old token returned 401. | Closed; P1-7. |
| A different signed-in user must confirm an account switch. | Completion revokes the previous session and returns `switchedAccount`; the UI shows who is signed in now. | Closed; P1-6. |
| The initiating response is identical in body, cookie and timing for eligible and suppressed addresses. | Suppressed addresses also get a challenge-shaped row, the same body, a fresh binding cookie and an enqueued decoy; the worker sends nothing. | Closed; P0-1/P0-3. |
| Issuance and supersession are serialised per address. | A per-address advisory lock inside the creating transaction serialises issuance; a live concurrency probe returned four 202s with one active challenge. | Closed; P1-1. |
| Cross-device confirmation creates a fresh receiving-browser binding. | It clears the challenge cookie and issues the session; no new binding is minted. | Wording corrected; the link remains a bearer capability. |
| The profile grant is browser-bound by an independent nonce. | `browserNonceHash` equals `sha256(grantToken)`; the grant is a bearer cookie. | Wording corrected; independent binding is optional P2-1. |

## 9. Open defects and risk register

Severity means "before production enablement", not "before the next commit".

### P0 — closed in Phase 1 (must remain closed before any production enablement)

**P0-1: Initiation is an account-existence oracle.**
`startEmail` used to set `auth_ch_` only when it issued a challenge. A suppressed response
(administrator or inactive) set no cookie. A repeated start inside the cooldown
returned the existing challenge id for an eligible address, while a suppressed address
got a fresh random id. The response body alone looked identical, but the cookie and
the id comparison were not. This directly contradicted the enumeration invariant.

Fix: persist a challenge-shaped record for every well-formed start that reaches the
issuance step, including suppressed addresses, and always set a fresh binding cookie.
The record must be marked non-deliverable (for example, `deliverable=false`) so no
mail is sent. On cooldown, return the most recent record for the address for both
eligible and suppressed cases and rotate its binding. Use a queue/outbox so the
response does not await SMTP. Tests must compare status, body keys, cookie presence,
id stability and a timing distribution across existing/unknown/inactive/admin
addresses.

Closed: `AuthChallenge.deliverable` (migration `20261121120000_passwordless_delivery`)
marks decoys. Every well-formed start after validation persists a row, returns a
handle and rotates the binding; cooldown reuses the active row for every address. The
response no longer awaits SMTP (P0-3). Unit tests cover body-key parity, cookie
presence, decoy flags and cooldown id stability.

**P0-2: Profile completion can mutate an existing account, including an administrator.**
The grant used to be consumed before the user transaction. The existing-user branch
updated by email whenever a user existed; it only rejected a mismatch when
`grant.userId` was non-null. Therefore:

- A newcomer grant (`userId=null`) followed by an account appearing at that address
  updates that account's name, phone, department and year, marks it verified and sets
  `passwordLoginEnabled=false`.
- If the account was promoted to `ADMIN`/`SUPER_ADMIN` after the grant was issued,
  the same update disables its password login; `issueSession` then refuses the
  passwordless session, leaving the administrator with no working sign-in route.

Fix: perform the re-resolution and the grant consumption in one transaction with a
row lock. Require `existing.id === grant.userId` for a recovery grant. If a newcomer
grant now finds an existing user, refuse with a safe restart/conflict response rather
than updating it. Reject administrator and inactive accounts before any mutation.
Never set `passwordLoginEnabled=false` on an existing account unless the recovery path
has explicitly invalidated that account and the role check has passed.

Closed: `completeProfile` now runs one interactive transaction. It re-reads the grant,
locks any existing user row with `SELECT ... FOR UPDATE`, refuses admin/inactive and
any newcomer/missing-target identity mismatch before mutation, consumes the grant only
after those checks, and maps a P2002 create race to 409. The recovery branch no longer
writes `passwordLoginEnabled`.

**P0-3: Synchronous SMTP creates a timing oracle and a request-path DoS.**
`deliver` used to await `MailService.sendAuthSignIn`, which awaits Nodemailer. Eligible
addresses therefore took SMTP time; suppressed addresses returned earlier. A slow or
unreachable SMTP server also held the API request open.

Fix: use the existing BullMQ dependency (already configured for AI generation) or a
durable outbox. Enqueue a job containing only an encrypted payload under a dedicated
`AUTH_TRANSIENT_ENCRYPTION_KEY`; send from a bounded worker with limited retries; never
log the payload. Always enqueue a job, including for suppressed addresses, so the
enqueue path is shape- and latency-similar; the worker skips non-deliverable records.
Add a boot-time validation that refuses email enablement without a working queue and
SMTP configuration.

Closed: the `auth-mail` BullMQ queue carries only AES-256-GCM envelopes keyed by
`AUTH_TRANSIENT_ENCRYPTION_KEY`; the worker decrypts in memory, sends deliverable
payloads with three bounded retries and drops decoys. Both start and resend enqueue
before returning. Env validation requires the encryption key when email sign-in is
enabled and refuses reused passwordless secrets. SMTP and Redis queue connectivity
remain deployment checks (P1-11 still covers an end-to-end boot probe).

**P0-4: `AUTH_GOOGLE_ENABLED=true` is accepted without a Google implementation.**
`AuthMethodsConfig` read the flag and `/auth/methods` reported it, but there were no
Google routes, UI, transaction store or verifier. A deployer could advertise a method
that did not exist.

Fix: until the Google phase lands, reject `AUTH_GOOGLE_ENABLED=true` at boot with an
actionable error and keep the flag out of the effective methods response. When Google
is implemented, require the client id/secret/redirect URI at boot in the same change.

Closed: `validateEnv` and `AuthMethodsConfig` initially refused
`AUTH_GOOGLE_ENABLED=true` with a boot error; tests cover the refusal. The flag stays false
in both env examples. Phase 3 replaced the refusal with credential validation (when the
flag is true, the client id/secret and the transaction key are required, else the process
refuses to boot) — see section 9, Phase 3.

### P1 — should close before production enablement or immediately after

**P1-1: Concurrent starts can create multiple active challenges.**
`createChallenge` runs `updateMany` + `create` in an array transaction, but two
transactions for the same address can both see no recent row and both insert. The
"newest email replaces the previous one" guarantee then depends on whichever code is
used. Fix: a transaction-scoped PostgreSQL advisory lock keyed by an HMAC of the
address, or a partial unique index on active challenges for `(email)` where
`consumedAt IS NULL AND supersededAt IS NULL`. Add a concurrent-start test.

Closed 2026-11-23: `createChallenge` now runs in an interactive transaction and takes
`pg_advisory_xact_lock` keyed by `HMAC-SHA256(AUTH_RATE_KEY_SECRET, "challenge-lock:" + email)`
before superseding and inserting. The lock is released with the transaction, so a second
caller waits and then supersedes the first row. A live run of four simultaneous starts
for one address returned the same generic 202 every time and left exactly one active
row. Unit coverage asserts the lock is taken only on the create path.

**P1-2: The browser rate-limit bucket is resettable.**
`browserId` returns the `auth_cs_` cookie. A caller can call `GET /csrf` for a new
value and reset the browser budget. The IP budget remains, but the browser budget is
not a stable identity. Fix: add a separate long-lived, HttpOnly browser id cookie set
on the first passwordless interaction, or key the browser bucket to the challenge
binding and accept rotation on a new attempt. Document the chosen trade-off.

Closed 2026-11-24: chose the separate cookie. `GET /csrf` mints `auth_bid_`
(`__Host-` in production) once, valid 30 days, HttpOnly/Lax, and never rotates it on
later bootstraps. The browser budget prefers that value and falls back to the CSRF
value only when it is absent, so a request without the new cookie is still counted.
Trade-off: clearing all cookies still yields a fresh browser bucket, exactly like a
new device; the per-IP and per-address budgets are unaffected. The value authorises
nothing, is HMAC'd before it reaches Redis, and is never compared with any server-side
record.

**P1-3: The grant is consumed outside the user transaction.**
A validation, conflict or database failure after consumption burns the grant and
forces a new email. Fix: consume the grant with the conditional update inside the same
transaction that creates/updates the user, after all re-resolution checks, so a
failure rolls back both.

Closed 2026-11-21 (with P0-2): `completeProfile` consumes the grant with a conditional
`UPDATE` inside the same interactive transaction that creates or updates the user, after
the re-resolution and identity checks, so any later failure rolls back the consumption
too.

**P1-4: No cleanup job.**
Expired/terminal challenges and grants accumulate indefinitely. Fix: a scheduled job
(guarded so only one instance runs it, or use a Redis lock) deleting terminal rows
older than 24 hours and expired rows past a small grace period. Keep rate counters for
their full windows; do not delete audit metadata early. Add an operational metric for
rows removed and failures.

Closed 2026-11-24: `auth-cleanup.ts` defines the single retention predicate and
`AuthCleanupService` sweeps at boot and hourly. The sweep runs in one transaction that
first takes a fixed transaction-scoped advisory lock, so every instance can schedule it
and only one deletes. Challenges are removable only when terminal *and* older than 24
hours, because the daily issuance cap counts rows by `createdAt`; deleting sooner would
return issuance budget to the address. Consumed grants retire after 24 hours, expired
grants an hour past expiry. Each run logs `auth_cleanup_removed challenges=… grants=…
duration_ms=…`; failures log `auth_cleanup_failed` and never reject. `npm run
auth:cleanup` provides a dry-run-first operator equivalent over the same predicate and
lock.

**P1-5: No CSP.**
The pages have `Referrer-Policy`, `X-Robots-Tag` and `Cache-Control`, but no
Content-Security-Policy. Fix: add a CSP for the auth pages (and preferably the app)
via Next.js headers or middleware, with a nonce if inline scripts require it. Keep
`default-src 'self'`, disallow third-party analytics/images on auth pages, and test
that the confirmation page still hydrates.

Closed 2026-11-24: the `/login`, `/auth/email/confirm` and `/complete-profile` responses
now carry `default-src 'self'`; `object-src 'none'`, `base-uri 'self'`,
`form-action 'self'`, `frame-ancestors 'none'`; and `script-src`/`style-src`/`img-src`/
`font-src` restricted to self (plus `blob:`/`data:` images and the configured API origin
for `connect-src`). No third-party origin is allowed. Inline script/style stays allowed
because Next.js emits an inline RSC bootstrap and next-themes emits the no-flash theme
script; `'unsafe-eval'` is added only when `NODE_ENV=development` (React's debug build).
A nonce policy would require every page to be dynamically rendered - the root layout owns
the theme script - so it is deferred to P2. Live browser check: all three pages return the
header, hydrate, the email mode switch and input work, and there are no CSP violations.
`AuthCsrfGuard` also enforces Fetch-Metadata (see 7.2); a live cross-site and a navigation
POST both returned 403.

**P1-6: No account-switch confirmation.**
If a different user is already signed in, a successful passwordless completion
overwrites the session cookies without an explicit switch. Fix: detect an existing
session at completion and require an explicit confirmation before replacing it, or
sign the old session out and show a clear "signed in as …" transition.

Closed 2026-11-24: chose the documented second option. Completion now revokes the refresh
token the browser presented and, when it belonged to a different account, adds
`switchedAccount: true` to the response (never the previous identity). The three pages
show "Signed in as <name>. The previous account was signed out." A live run signed in as
A, completed B in the same jar, saw `switchedAccount: true`, and `/me` then returned B.

**P1-7: The prior refresh token is not revoked on a new sign-in.**
A new refresh cookie overwrites the browser's copy, but a previously captured refresh
token remains valid until expiry or rotation. Fix: read the presented refresh cookie
on successful completion and denylist its `jti` before writing the new pair; keep the
existing refresh-rotation behaviour.

Closed 2026-11-24: `revokePresentedRefreshToken` verifies the presented cookie and
denylists its `jti` before the new pair is written; an unreadable or expired token is
ignored, and a Redis failure propagates rather than silently leaving the old token alive.
The live run kept A's pre-switch refresh token and `/auth/refresh` with it returned 401.

**P1-8: No database CHECK on `attempts`.**
The conditional update is correct, but a future code path or manual write could store
an out-of-range value. Fix: add a CHECK constraint `attempts >= 0 AND attempts <= 5`
after confirming existing rows comply. This is a small, safe schema addition.

Closed 2026-11-24: migration `20261124120000_auth_challenge_attempts_check` adds
`CHECK ("attempts" >= 0 AND "attempts" <= 5)` as `AuthChallenge_attempts_range`.
Existing rows were confirmed in range (min 0, max 0) before applying. A live probe
showed both `attempts = 6` and `attempts = -1` rejected with a check violation, so the
cap no longer depends on every future code path using the right predicate.

**P1-9: Role-inaccessible return paths are not rejected.**
`sanitizeReturnPath` is path-only; it does not know the role. A student can request
`/teacher` and be sent there, relying on the destination page's guard. Fix: at
completion, compare the requested path with the role's allowed destinations and fall
back to the role home. Keep `/admin` out of the allowlist.

Closed 2026-11-24: `returnPathForRole` wraps `sanitizeReturnPath` with the role check;
`/teacher` falls back to the student home for non-teachers, and every path outside the
allowlist still falls back to the role home. `signedIn` is the only caller, so the
redirect at completion cannot bypass it. The path stored on the challenge is unchanged;
the decision is made against the role resolved at completion.

**P1-10: Profile status GET is unthrottled, and `Cache-Control` is incomplete.**
`GET /profile-completion` has no IP budget, and start/resend do not set
`Cache-Control: no-store` themselves (only the completion paths and the Next.js page
headers do). Fix: add the 60/IP/minute public-read budget and set `no-store` on every
passwordless response, ideally with a controller-level interceptor.

Closed 2026-11-24: `NoStoreInterceptor` is applied to the whole passwordless
controller, so every response — including `/methods`, `/csrf` and the profile status —
sets `Cache-Control: no-store` and `Referrer-Policy: no-referrer` before the handler
runs. `GET /profile-completion` now consumes the 60/IP/minute public-read budget under
`profile:status`. Handlers that set the same headers again keep working unchanged.

**P1-11: Email enablement does not validate SMTP at boot.**
`MailService` throws only when a send is attempted, and the service swallows that as a
delivery failure. A deployment can be "enabled" with no usable transport. Fix: validate
the required SMTP variables when `AUTH_EMAIL_LINK_ENABLED=true`, and surface queue/worker
health in the same check.

Closed 2026-11-24: `validateEnv` now requires `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` and
`SMTP_FROM` whenever `AUTH_EMAIL_LINK_ENABLED=true` (not only in production) and
validates `SMTP_PORT` when present. The mail worker logs
`auth_mail_worker_ready queue=… concurrency=…` once it registers, so a missing worker is
visible in the boot log. Readiness (`GET /health/ready`) already fails when Redis — the
queue backend — is unreachable; no second probe was added.

**P1-12: Missing audit events.**
`AUTH_EMAIL_SUPPRESSED` and `AUTH_SESSIONS_REVOKED` are listed in the design but not
written. Fix: add them with the same metadata allowlist; do not include the address,
challenge handle or token hash.

Closed 2026-11-24: `AUTH_EMAIL_SUPPRESSED` was already written on both initiation paths
in Phase 1. `AUTH_SESSIONS_REVOKED` is now written after a successful password reset,
with `{ reason: 'PASSWORD_RESET' }` and no address, token or hash; a failed audit write
logs a warning and does not fail the reset. Both use the existing metadata allowlist.

### P2 — correctness and polish

- **P2-1:** `EnrollmentGrant.browserNonceHash` duplicates `tokenHash`; either add an
  independent binding nonce or document the grant as a bearer cookie (this document
  does the latter). **Closed:** documented as a bearer cookie in section 5.
- **P2-2:** Department/year validation happens before the user transaction; an
  archive can race the create. Re-read inside the transaction. **Closed:**
  `completeProfile` re-reads both rows (and rejects archived ones) inside the same
  transaction that creates or updates the user.
- **P2-3:** `confirmationLink` reads `process.env.WEB_PUBLIC_URL` directly instead of
  `ConfigService`; use the validated configuration accessor. **Closed 2026-11-24:**
  the service injects `ConfigService` and reads the validated value.
- **P2-4:** `AuthMethodsConfig`'s comment says disabled methods return 404; the code
  returns 503. Fix the comment. **Closed:** the comment now states the uniform 503.
- **P2-5:** `GET /profile-completion` uses 404 while the POST uses 400/409; this is
  acceptable but should be documented as intentional and covered by tests. **Closed
  2026-11-24:** documented on the controller and covered by `grantStatus` tests.
- **P2-6:** A failed link proof has no per-challenge attempt counter; only the
  IP/browser budgets apply. The 256-bit token makes guessing infeasible, but a
  per-challenge counter would make the abuse matrix uniform. **Closed 2026-11-24:**
  `confirmLink` now reserves an attempt from the shared per-challenge budget before
  the comparison, exactly like the code path, so both proofs draw on one
  5-attempt counter. Covered by tests.
- **P2-7:** The canary-secret redaction test and the screenshot/a11y manifest are
  still missing from the evidence set. **Closed 2026-11-24:** the live canary run,
  `passwordless.redaction.spec.ts`, and the 30-screenshot manifest at
  `C:\Users\berek\Desktop\lor-screens\passwordless-login\` are recorded in the gate
  report.
- **P2-8:** The auth-page CSP allows inline script/style because Next.js and next-themes
  emit inline code without a nonce. Migrate to a nonce (or SRI hash) policy once the root
  layout's theme script no longer forces a nonce-free root: that requires the theme script
  to be removed or the whole app to render dynamically.
- **P2-9:** The axios response interceptor redirected to `/login` on any `/me` 401 from a
  non-login page, which bounced `/auth/email/confirm` and `/complete-profile` on a cold
  load and broke cross-device link sign-in. **Closed 2026-11-24:** both paths are in the
  interceptor's sessionless-page allowlist.

## 10. Remaining implementation plan

The order is chosen so that each phase either removes an enumeration/privilege risk or
adds an operational control without widening the attack surface. Each phase ends with
tests and a gate; do not enable production email sign-in before Phase 1 is complete.

### Phase 0 — Freeze and document (current change)

- Mark the design approved for implementation, not for production enablement.
- Record the verified evidence and the P0/P1 defects above.
- Keep `AUTH_GOOGLE_ENABLED=false`.
- Confirm the working tree and branch; do not push to any remote other than `origin`
  (superseded in Phase 2: the branch is now mirrored to the `github` remote as well).

Gate: this document is committed and pushed; no code changes in this phase.

### Phase 1 — P0 closure (completed)

Implemented on 2026-11-21:

1. Added `AuthChallenge.deliverable` (migration `20261121120000_passwordless_delivery`).
   Every well-formed start after validation persists a challenge-shaped row, returns a
   handle and a fresh binding cookie, and reuses the active row on cooldown for every
   address. Suppressed rows are decoys; no mail is sent for them.
2. Added the encrypted `auth-mail` BullMQ queue and worker. Payloads are AES-256-GCM
   envelopes under `AUTH_TRANSIENT_ENCRYPTION_KEY` with a fresh nonce; three bounded
   retries; decoys are dropped; no payload or provider error is logged. Every start and
   resend enqueues, so the request path is uniform.
3. Rewrote `completeProfile` as one interactive transaction with a row-locked
   re-resolution, identity checks, admin/inactive refusal before mutation, consumption
   only after checks, and P2002-to-409 mapping.
4. `validateEnv` and `AuthMethodsConfig` reject `AUTH_GOOGLE_ENABLED=true` at boot.
   (Phase 3 replaced this refusal with credential validation — see section 9, Phase 3.)

Verification: Prisma schema validates; all 26 migrations apply cleanly to a fresh
disposable PostgreSQL database; `tsc --noEmit` and ESLint are clean on the touched
files; the API suite is 54 passed suites (21 skipped tests), 841 passed tests. Added
focused tests for crypto round-trip/tamper/key failure, initiation parity/cooldown/
cap fail-closed, profile conflicts/admin refusal/order/race, and Google boot refusal.
A real-HTTP run against the built API passed 39/39 checks, and the initiation-parity
run passed 18/18, so Phase 1 is complete. Production email enablement remains held
until the P1 items below close.

### Phase 2 — P1 correctness and operations

1. Serialise issuance per address (advisory lock or partial unique index) and add a
   concurrency test. **Done (P1-1).**
2. Replace the resettable browser key with a stable browser identifier or document and
   test the accepted trade-off. **Done (P1-2): stable `auth_bid_` cookie.**
3. Add the scheduled cleanup job with a single-runner guard and metrics. **Done (P1-4).**
4. Add CSP for the auth pages (and the app if feasible) without breaking hydration.
   **Done (P1-5): self-only CSP + Fetch-Metadata; nonce policy deferred to P2.**
5. Add account-switch confirmation and prior-refresh-token revocation on new sign-in.
   **Done (P1-6, P1-7).**
6. Add the DB CHECK on `attempts`, role-aware return-path validation, the profile GET
   rate limit, `no-store` on all passwordless responses, SMTP/queue boot validation,
   and the missing audit events. **Done (P1-8, P1-9, P1-10, P1-11, P1-12).**
7. Add the canary redaction test and the accessibility/screenshot evidence at the
   required external path. **Done (P2-7): see the gate report.**
8. Fix the axios `/me` 401 redirect that broke the cold-load passwordless pages.
   **Done (P2-9).**

Gate: P1 tests pass; a production-like standalone build serves the auth pages with the
new headers; the abuse matrix includes concurrent starts, browser-budget reset,
account switch and cleanup.

### Phase 3 — Google/OIDC (implemented behind a disabled flag)

A maintained OIDC verifier is used end to end; no JWT signature code is hand-written.
`google-auth-library` performs the code exchange, JWKS caching and full ID-token
verification, wrapped by `GoogleOidcClient` behind an injectable interface. Implemented:

- A ten-minute, browser-bound, single-use OAuth transaction store (`AuthOAuthTransaction`)
  with the S256 PKCE verifier and the OIDC `nonce` sealed under the shared AES-256-GCM
  envelope. The `state` is the row's 256-bit id, not an encrypted blob: its security comes
  from entropy, the browser-binding cookie and single use.
- `GET /auth/google/start` (rate-limited, sets the binding cookie, 302 to Google with a
  fixed authorization endpoint, `openid email profile`, S256 PKCE, no offline access) and
  `POST /auth/google/callback` (same-origin JSON POST guarded by the binding cookie, the
  single-use state and the `x-auth-csrf` token).
- An inert web `/auth/google/callback` page that reads `code`/`state` from
  `window.location`, scrubs the query and POSTs once; the API's redirect URI is
  `${WEB_PUBLIC_URL}/auth/google/callback`.
- Server-side code exchange and ID-token verification (signature, issuer, exact audience,
  expiry/issued-at with bounded skew, nonce, nonempty subject, `email_verified`).
- Identity resolution by `(GOOGLE, subject)` only, the same role/active/admin rules, and
  safe-fail when a verified email matches an unlinked local account: nothing is merged or
  rewritten and the event is audited. New users receive the same restricted profile grant;
  no partial user is created at start.
- Tests: unit coverage for the verifier wrapper, the service and the endpoints;
  `apps/api/test/google-auth.e2e-spec.ts` (real HTTP against a disposable database) for the
  account outcomes; `apps/web/e2e/google-auth.spec.ts` for the flag-off UI and the inert
  callback page, plus a gated start-redirect layer.

Gate: the Google flag stays false until the Phase 4 enablement decision. The boot refusal
is replaced by credential validation: with `AUTH_GOOGLE_ENABLED=true`, `GOOGLE_CLIENT_ID`,
`GOOGLE_CLIENT_SECRET` and a ≥32-character `AUTH_TRANSIENT_ENCRYPTION_KEY` are required
(and an explicit `GOOGLE_REDIRECT_URI` must be absolute, HTTPS in production), and the
routes fail closed per request if a credential is missing.

### Phase 4 — Production enablement

The scoped, itemised staging checklist lives in
[`passwordless-login-phase4-staging-checklist.md`](./passwordless-login-phase4-staging-checklist.md).
The summary steps are:

1. Apply the additive migration with both flags off.
2. Deploy the version-aware auth code; verify password/admin login and session
   revocation behaviour.
3. Configure Redis and SMTP, then set independent `AUTH_CODE_PEPPER`,
   `AUTH_RATE_KEY_SECRET` and `AUTH_TRANSIENT_ENCRYPTION_KEY` values.
4. Enable `AUTH_EMAIL_LINK_ENABLED` on a staging environment with a real sink; run the
   HTTP abuse matrix and Playwright; capture screenshots and a11y results.
5. Enable in production only after the Phase 4 checklist passes and the staged evidence
   exists.
6. Rollback: disable issuance, let grants expire, keep the additive schema, the
   password-disable flag and the session-version checks. Never revert to authentication
   that ignores `sessionVersion` or `passwordLoginEnabled`. Queued jobs expire with the
   challenges; rotating `AUTH_TRANSIENT_ENCRYPTION_KEY` abandons undelivered jobs.

## 11. Google sign-in: design (implemented behind the flag)

This section records the security decisions. As of Phase 3 the flow is implemented and
stays dark while `AUTH_GOOGLE_ENABLED` is false; section 9 (Phase 3) is the as-built
summary.

- Google is a separate server-side OIDC flow with state, nonce and S256 PKCE, a
  browser-bound ten-minute transaction and a fixed redirect URI.
- The callback GET is inert; a deliberate POST redeems the transaction.
- The ID token must be verified with a maintained library against Google's JWKS,
  allowed algorithm, issuer, exact audience, `azp` where applicable, expiry, bounded
  issued-at skew, nonce and `email_verified === true`.
- Identity is resolved by `(provider=GOOGLE, subject)`; email is never the identity
  key. A conflicting subject or address fails safely and requires support.
- Role, activity and admin rules are re-read at completion. Administrators remain
  password-only.
- New users receive the same restricted profile grant; no partial user is created at
  OAuth start.
- Do not retain Google access/refresh/ID tokens after completion.

Prerequisites (all met in Phase 3, except enablement): a maintained OIDC verifier
(`google-auth-library`), encrypted transaction storage, tests that substitute the verifier
rather than Google's fixed HTTP endpoints, and deployer documentation for the consent
screen and callback URIs. Turning the flag on remains the Phase 4 decision.

## 12. Acceptance evidence

The Phase 2 evidence pack is complete; the executed checks, the deliberate exclusions and
the defect it uncovered are recorded in
[`passwordless-login-gate-report.md`](./passwordless-login-gate-report.md).

**Self-reported.** Every row below was recorded when it was first executed. None was
re-executed in the Phase 4 scoping pass, so each is **self-reported** until the
item-8 gate matrix re-runs it and writes the results under
`C:\Users\berek\Desktop\lor-backups\gate-evidence\`. Treat a "self-reported" row as a
prior claim, not as fresh evidence.

| Item | Status |
|---|---|
| 1. P0/P1 tests named in section 10, including concurrent issuance | **Self-reported** — Met. P1-1 … P1-12 closed with focused tests; concurrent issuance is covered by the advisory-lock test and the live four-simultaneous-start run. |
| 2. Playwright coverage for start, code, link, cross-device confirmation, profile completion, wrong browser | **Self-reported** — Met (6/6, `e2e/passwordless.spec.ts`). Expiry, supersession, admin refusal and Redis outage are unit/integration-level and documented as exclusions (they need a clock jump, a second issuance or a stopped dependency). |
| 3. Accessibility and 320/390/1280px light/dark screenshots outside the repository | **Self-reported** — Met. 30 screenshots and a manifest at `C:\Users\berek\Desktop\lor-screens\passwordless-login\`; 0 accessibility failures. |
| 4. Log/artifact redaction with injected canary values | **Self-reported** — Met. Live check 10/10; `passwordless.redaction.spec.ts` adds five unit assertions. No code, token, cookie, link or raw email is emitted. |
| 5. Production-like build and smoke with the new CSP and queue worker | **Self-reported** — Met. Standalone build exit 0; 40/40 header checks; 0 CSP violations on hydration; `auth_mail_worker_ready` logged at boot. |
| 6. Gate report distinguishing executed checks from exclusions | **Self-reported** — Met (link above). |

Production email enablement is still held: Phase 4 (staging with a real sink, the
real-mail abuse matrix, and the final security review) must happen before
`AUTH_EMAIL_LINK_ENABLED` is set true in production.

## 13. Approval record

Approved on 2026-11-19:

- The `AuthChallenge` / `AuthIdentity` / `EnrollmentGrant` model split and the additive
  `User` columns.
- Peppered bcrypt code hashes and SHA-256 link/binding digests.
- Fragment-based link delivery, inert confirmation page and explicit POST with
  `destination: "current-browser"`; cross-device confirmation is allowed only through
  that path.
- Session versioning plus the `am` claim, including admin password-only enforcement at
  issue, refresh and access time.
- Redis-atomic limits with HMAC keys and fail-closed 503; durable address caps as a
  second layer.
- Pre-hijack recovery that invalidates an unverified password before linking.
- The restricted profile-completion grant and the `STUDENT`-only creation rule.

Recorded on 2026-11-26: the Phase 4 scoping decisions D-1 to D-7 (section 14) were
approved and implemented, each as one commit on `feat/passwordless-login`.

Not approved:

- Production enablement before the Phase 4 staging gate (real sink, real-mail matrix,
  final security review) passes.
- Enabling Google without its credentials: the boot refusal was replaced by credential
  validation, so the flag requires `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and a
  ≥32-character `AUTH_TRANSIENT_ENCRYPTION_KEY`.
- Any rollback that removes `sessionVersion` or `passwordLoginEnabled` enforcement.
- Any change that logs or returns a code, link, token, cookie or raw email address.

Open decisions for the next review:

1. Whether a newcomer grant that finds an existing account should hard-fail (safest) or
   enter a fresh recovery flow after a new proof.
2. Whether the grant should gain an independent binding nonce; P2-1 closed it as a
   documented bearer cookie, so reopening needs a concrete threat.
3. When to remove the nonce-free root layout so the auth CSP can drop `'unsafe-inline'`
   (P2-8).

Resolved since the earlier revision: P1-2 (stable `auth_bid_` cookie) and P2-1 (grant
documented as a bearer cookie).

## 14. Decisions log (Phase 4 scoping)

The production owner's Phase 4 scoping decisions, each implemented as one commit on
`feat/passwordless-login` and pushed to `origin`. The full gate matrix for these
changes is the remaining item; until it runs, the section 12 evidence stays
self-reported.

| ID | Decision | Implementation | Commit | Status |
|---|---|---|---|---|
| D-1 | The emailed-link confirmation page is code-free, and a read-only preview shows only the address and request time. The token travels in the POST body, the response is `no-store` and rate-limited, nothing is consumed or audited, and a wrong/expired proof reveals nothing and uses the uniform error. | `POST /auth/email/preview`, `previewLink`; confirmation page calls it before enabling the confirm action | `f3ca96c` | Closed |
| D-2 | Keep shared-IP ceilings generous because a campus NAT fronts many people; the per-address and per-browser budgets are the primary control. Code, confirm and preview share a 300/IP/10-minute ceiling; the matching route throttles were raised to match. | Reused `CONFIRM_IP_PER_TEN_MINUTES` / `CONFIRM_BROWSER_PER_TEN_MINUTES` for the preview; rationale in section 7.4 | `5c866d6` | Closed |
| D-3 | An authenticated request must resolve the user exactly once. | JWT strategy lookup asserted by `jwt.strategy.spec.ts` | `9ee859d` | Closed |
| D-4 | Anatomy reviewers are password-only like administrators: email-link and Google issuance are refused, and refresh/access reject a non-password session, including when the reviewer flag is set after sign-in. | `isPasswordOnlyAccount({ role, isAnatomyReviewer })` and `PASSWORD_ONLY_SESSION_MESSAGE` as the single policy | `b1137a2` | Closed |
| D-5 | Legacy unverified-password recovery shows the exact notice "We signed you in. Your old password was disabled; set a new one in Profile", sends a notification email, and retains `AUTH_PREHIJACK_RECOVERED`. | `legacyPasswordRecovery` marker on the grant carried through profile completion; `MailService.sendLegacyPasswordRecoveryNotice`; `AUTH_PREHIJACK_NOTICE_FAILED` on mail failure | `37d8843` | Closed |
| D-6 | Deployer docs 60/90/91 must cover the four auth secrets, generation/independence/rotation effects, Google Cloud setup, the in-process cleanup and the manual `auth:cleanup`. | Sections added to `60-ENVIRONMENT-VARIABLES.md`, `90-SECRET-ROTATION.md`, `91-CREDENTIAL-REPLACEMENT.md` | `3d60d28` | Closed |
| D-7 | Reconcile this design document with the implemented decisions, add this log, and label un-re-executed section 12 items self-reported. | This revision | (this commit) | Closed |
| D-8 | Run the full Phase 4 gate matrix in an environment with enough memory and save the results under `C:\Users\berek\Desktop\lor-backups\gate-evidence\`. | `gate-evidence\feat-passwordless-login-26d6832.md` — matrix green at `26d6832` | `26d6832` | Closed |

D-7 and D-8 record the design reconciliation and the gate evidence. The Phase 4
staging gate in section 10 remains the production-enablement blocker.
