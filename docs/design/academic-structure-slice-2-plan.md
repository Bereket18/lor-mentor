# Slice 2 plan: registrar screens, registration/placement and the advance wizard

**Status:** plan only. No code is written until the blocking questions in
section 10 are answered or explicitly overridden. Every guess is labelled
`[ASSUMPTION]` in section 11 so nothing is built on it silently.

**Baseline:** slice 1 is merged and deployed behind the flag. `main` is
`9468a65`; `ACADEMIC_BATCHES_ENABLED` is off, so slice 1 currently changes
nothing for users except the additive `REGISTRAR` role value and the new empty
tables.

**What slice 1 already ships (so slice 2 does not rebuild it):** the additive
schema and two migrations; the append-only `Enrollment` ledger with carry-over;
`Batch`, `CurriculumTerm`, `PromotionRun`, `CourseOffering`,
`CourseOfferingTeacher`, `StudentCourseEnrollment`; the 33 academic routes with
capabilities, throttles, audit and the flag guard; the `REGISTRAR` role with
password-only sign-in and admin-portal access; the setup-wizard **endpoints**.

**What slice 2 adds:** the screens and the write paths that make the above
usable by a registrar and by real registration - still behind the same flag.

---

## 1. Scope

### 1.1 In scope

1. **Registration and placement (write path).** One shared placement function
   used by all three account-creation paths - password sign-up, email-link
   profile completion and Google profile completion - so the sign-up method can
   never change a student's batch, term or status. A new account lands on a
   `PENDING_PLACEMENT` enrollment; payment stays blocked until placement.
2. **Registrar placement queue.** The list of pending students with a bulk
   confirm, and a per-batch "confirm all pending in this batch" action. Every
   bulk action is audited with the actor, the filter and the count.
3. **Batch list, batch detail and roster.** Filters for `ACTIVE`, `INACTIVE`,
   `DROPPED`, `NOT_ELIGIBLE` (held), plus subscription state and last login as
   **read-only** columns.
4. **The advance wizard.** Filter, preview (counts, next-term offerings with
   last term's teachers pre-filled and missing teachers flagged, unresolved
   carry-overs as warnings), per-student overrides, confirm in one transaction,
   and a 24-hour undo bounded to untouched students.
5. **Per-student actions.** Move one student, change status (reason required for
   `NOT_ELIGIBLE`), and add or drop a course with a reason - each audited.
6. **Setup-wizard screens** for the first day: department, years with their
   semesters, courses, plans.
7. **Acceptance journey** in Playwright with screenshots (section 7.4).

### 1.2 Out of scope (later slices)

- The polished **student** registration wizard, term/earlier-term rendering and
  the full per-status access policy UI (design slice 3). Slice 2 delivers the
  placement API and the registrar side; the student pages follow.
- Offerings CRUD UI, co-teaching screens, copy-forward and sharing flags
  (design slice 4), except the read-only "next-term offerings" inside the
  advance preview.
- Roster CSV import, exports and graduation reporting (design slice 5).
- Any move of `User.departmentId`/`academicYearId` cleanup, or any table drop.

`[ASSUMPTION AS-1]` Slice 2 includes the registration **write path** but keeps
the student-facing registration **screen** minimal; the full student UX is
slice 3. If the college needs the student screen before the registrar side, the
order inside section 12 changes.

---

## 2. Data model changes

Slice 2 needs almost no schema change: slice 1 already created every table it
uses. The only new column is for the roster's last-login column.

| Change | Why | Shape |
|---|---|---|
| `User.lastLoginAt` (new, nullable) | The roster shows last login as a read-only column (design 5.1/6). There is no session table today, so there is nowhere else to read it. | `DateTime?`, no backfill, set on successful password and passwordless login |
| Optional partial index on `Enrollment (status)` where `validTo IS NULL` | The placement queue lists all `PENDING_PLACEMENT` rows across batches. `[ASSUMPTION AS-2]` it is needed; decide from a query plan during implementation, not up front. | added only if the plan shows a scan |

Explicitly **not** changing: `Enrollment`, `Batch`, `CurriculumTerm`,
`PromotionRun`, `CourseOffering`, `StudentCourseEnrollment` semantics. The
`StudentCourseEnrollment` table already supports per-student add/drop
(`kind`, `status`, `reason`, `addedBy`).

`[ASSUMPTION AS-3]` "last login" means the last successful authentication of any
method. If the college wants "last activity" instead, the column name and
meaning change.

---

## 3. Migrations

- **One additive migration**, `<timestamp>_user_last_login`, adding
  `User.lastLoginAt` as a nullable column, plus the optional partial index from
  section 2 if the query plan justifies it.
- **No backfill, no drop, no rename, no NOT NULL.** Existing rows get `NULL`
  until the next login, and the UI renders `NULL` as "never".
- **Forward-only**, matching the repo's migration style. If an index is added it
  is created `CONCURRENTLY`-safe (plain `CREATE INDEX`, the table is empty in
  production at this point).
- **Rollback** is the feature flag, not a down-migration: with the flag off the
  column is inert.

`[ASSUMPTION AS-4]` Production is still empty at slice-2 deploy (slice 1
decision). If the college has begun entering real data, the same migration is
still safe (nullable, no backfill) but the rollout in section 6 must pause for a
fresh dump first.

---

## 4. API surface

Slice 2 reuses slice 1's routes wherever possible and adds only what the screens
need. All new routes sit behind `ACADEMIC_BATCHES_ENABLED`, carry the same
capability/throttle/audit rules, and cap array inputs at 500.

### 4.1 Registration and placement

- The three entry points - `POST /auth/register`, the email-link profile
  completion, and the Google profile completion - all call **one** placement
  resolver. Its job: validate the chosen batch is open and its current term
  matches department + year + semester, then open the enrollment row.
- `PENDING_PLACEMENT` is the default outcome. `ACTIVE` happens only through the
  registrar confirm or (later) an auto-confirm that requires a roster match.
- The request payload changes from `academicYearId` to `semesterId` + `batchId`
  (design 11.1). The existing department/year mismatch guard is kept and
  extended with the open-batch/current-term check.

### 4.2 Registrar writes

| Action | Route (new or changed) | Rules |
|---|---|---|
| Confirm one student | `PATCH /users/:id/assignment` becomes placement (batch + term) | `academic.manage`; audited with actor and filter |
| Bulk confirm | `POST /enrollments/confirm` with `studentIds` (≤ 500) | `academic.manage`; skips non-pending with a reason; audited with actor, filter and count |
| Confirm all pending in a batch | the same route with a `batchId` filter instead of ids | same rules; the response reports confirmed/skipped counts |
| Change status | `POST /enrollments/status` (exists) | `NOT_ELIGIBLE` requires a reason; `academic.manage` |
| Move one student | `POST /enrollments/move` (exists) | `academic.manage`; carry-over handled by the ledger |
| Add a course | `POST /enrollments/:id/courses` with `courseId`, `kind`, `reason` | reason required; audited; 500 cap not relevant (one course) |
| Drop a course | `DELETE /enrollments/:id/courses/:courseId` with a reason | reason required; audited |

### 4.3 Registrar reads

- `GET /enrollments` and `GET /batches/:id/members` gain filters: status, held,
  batch, term; and return, for `ADMIN`/`SUPER_ADMIN`/`REGISTRAR` only, the
  read-only subscription state and `lastLoginAt`.
- `GET /batches` gains the filters the list screen needs (department, open,
  status). It already returns counts.
- Reason stays confidential: it is returned to registrar/admin only and stripped
  for teacher/student responses (slice 1 serializer), and the new roster fields
  must follow the same rule.

### 4.4 Advance wizard

- `GET /promotions/preview` (exists) is extended to include, for the next
  `CurriculumTerm`, the proposed offerings with last term's teachers pre-filled
  and **missing teachers flagged**, plus unresolved carry-over warnings. This is
  computed server-side so the preview and the commit agree; it writes no rows.
- `POST /promotions` (advance) and `POST /promotions/:id/undo` exist. Slice 2
  adds the screen and proves the bounded-undo behaviour end to end.

### 4.5 Setup wizard

Endpoints already exist (`/admin/setup/status`, `departments`, `years`,
`courses`, `plans`). Slice 2 adds only the screens; the idempotency (409) and
cap behaviour from slice 1 is reused unchanged.

---

## 5. Web surface

| Screen | Path | Notes |
|---|---|---|
| Placement queue | `/admin/placements` | pending list, filters, bulk confirm, per-batch confirm-all |
| Batch list | `/admin/batches` | filters, open/close, counts |
| Batch detail / roster | `/admin/batches/[id]` | member filters, subscription + last login columns, per-student actions, advance entry point |
| Advance wizard | `/admin/batches/[id]/advance` | filter, preview, overrides, confirm, undo (24h), past runs |
| Setup wizard | `/admin/setup` | department, years + semesters, courses, plans |
| Student registration | `/register` | department → year → semester → open batch; waiting page when pending `[ASSUMPTION AS-1]` |

The registrar navigation added in slice 1 (overview only) is extended with these
entries. `isAdmin` stays the two administrators for payments/users/plans/audit/
settings; the registrar gets exactly these academic screens.

---

## 6. Rollout behind the feature flag

1. **Deploy the migration with the flag off.** The column is inert; every
   academic route still 404s; existing payments, courses and materials are
   untouched.
2. **On staging, turn `ACADEMIC_BATCHES_ENABLED` on** and run the full gate
   matrix plus the Playwright journey (section 7.4). Seed staging fixtures with
   the dev-only helper; never in production.
3. **Verify the setup wizard and one test batch** end to end on staging.
4. **Turn the flag on in production** only after the college has entered its
   departments, years/semesters, courses and plans and created the first batch.
5. **Rollback:** turn the flag off. Old paths still work; no data is destroyed.
   The new tables and the new column are removed only in a later, separate
   cleanup migration after the flag has run clean for a semester.

`[ASSUMPTION AS-5]` The flag remains the single rollback switch. No per-screen
flag is added.

---

## 7. Test plan

### 7.1 API

- **Placement resolver matrix:** open batch + matching term → `PENDING_PLACEMENT`;
  closed batch, mismatched term, or missing semester → refused; all three
  account-creation paths produce the **same** enrollment outcome.
- **Ledger and bulk:** bulk confirm closes/opens correctly per student, is
  idempotent for already-confirmed students, and reports skip reasons.
- **Reason confidentiality:** registrar/admin responses include `reason`;
  teacher and student responses omit it; the new roster fields respect the same
  boundary.
- **Payment gate:** submit/verify/chapa-initialize return 409 while
  `PENDING_PLACEMENT` and succeed once `ACTIVE`.
- **Role/flag matrix:** extend the slice-1 route table with the new routes;
  flag off → 404 for everyone; registrar allowed on academic screens, refused on
  payments/users/plans/audit/settings.
- **Audit:** every new mutation records actor, filter and count.
- **`lastLoginAt`:** set on password and passwordless login; returned to
  registrar/admin only.
- **Regression:** the whole slice-1 suite stays green with the flag off. E2E
  suites stay **serial** (`maxWorkers: 1`) as fixed on `main`.

### 7.2 Database suite (real Postgres)

Bulk confirm, status change with a required reason, per-student add/drop with
reason, advance/undo bounded to untouched students, and the consistency script
returning clean after each journey.

### 7.3 Web unit

Route-access and nav for the registrar; form validation for the placement and
course add/drop dialogs; the roster filter state.

### 7.4 Playwright acceptance journey (with screenshots)

One end-to-end test, flag on, against a disposable database:

1. Admin sets up a department, a year with its semesters, a course and a plan.
2. Admin creates a batch and opens it.
3. A student registers and waits on the pending page.
4. The registrar confirms in bulk.
5. The student sees their current term.
6. The registrar advances the batch.
7. The student sees the new term and the old one read-only.
8. A held-back student stays behind.

Screenshots are written to `C:\Users\berek\Desktop\lor-screens\`; the run result
and the screenshot list go into the slice-2 gate-evidence file.

### 7.5 Gates

The same gate set as slice 1 (prisma validate, API typecheck, API jest, API
e2e, web lint, next typegen, web typecheck, web unit, web build) plus the
Playwright journey. Free GitHub Actions is the primary gate while GitLab minutes
are exhausted; GitLab is re-run when the quota resets.

---

## 8. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Missing college answers (roster, years, statuses, codes) | Wrong defaults baked in | Keep every guess as an `[ASSUMPTION]`; ship behind the flag; make the affected value configuration, not code |
| `autoConfirm` without a verified roster | Wrong students auto-activated | `autoConfirm` stays off and is never enabled without a roster match; blocked on Q1 |
| Reason leakage in new roster endpoints | Confidential notes exposed | One serializer boundary; explicit confidentiality tests for teacher/student |
| `lastLoginAt` is personal data | Privacy exposure | Registrar/admin only; add to the privacy notice (Q-reviewers) |
| Bulk confirm partial failure | Silent half-applied changes | Per-student skip reasons in the response, audited counts, 500 cap |
| Roster query performance | Slow registrar screens as data grows | Partial indexes; measure with a seeded 1k-student batch before enabling in production |
| Slice 2 / slice 3 boundary drift | Scope creep into student UX | Section 1.2 keeps student UI in slice 3 unless AS-1 changes |
| Flag-off regression | Existing students/payments break | Whole slice-1 suite runs with the flag off on every PR |
| Parallel e2e suites racing | Red `main` (already seen) | Suites stay serial (`maxWorkers: 1`) |
| Staging not ready | Cannot prove the journey | GitHub Actions covers the automated journey; staging sign-off is a gate for the production flag |

---

## 9. Deliverables

- The registrar screens in section 5, behind the flag.
- The shared placement function used by all three account-creation paths.
- The one additive migration from section 3.
- Tests in section 7, including the Playwright acceptance journey and
  screenshots.
- Gate evidence appended to the slice-1 evidence file (or a slice-2 file),
  including the GitHub Actions run link and the screenshot list.

### Definition of done

Flag off: nothing changes for users. Flag on: the section 7.4 journey passes in
Playwright with screenshots; the full gate set is green on free CI; the
consistency script is clean after the journey; and every `[ASSUMPTION]` in
section 11 is either confirmed by the college or explicitly accepted by the
owner.

---

## 10. Blocking questions

These must be answered (or explicitly overridden) before the related work
starts. Each is listed with who owns it and what it blocks.

| # | Question | Owner | Blocks |
|---|---|---|---|
| Q1 | Student **roster with ID numbers** - is there one, and in what format? | College | `autoConfirm`, roster matching, "confirm all matching roster" |
| Q2 | **Years per department**, and does Medicine include an internship year (six years)? | College | The generated term list and the setup wizard defaults |
| Q3 | **Who sets statuses** - registrar only, or department heads too? | College | The status screen's allowed actors and the role map |
| Q4 | **Batch noun and code format** - is per-department `batchNoun` enough, and what code pattern (`{intakeYear}-A`)? | College | Batch creation defaults and labels |
| Q5 | **Course list** (per department/year/semester) | College | Setup-wizard seeding and the day-one data file |
| Q6 | **Staging details:** VPS size/OS, domain and subdomains, who deploys, Resend account, Chapa account | Owner/college | Staging flag-on verification and the Playwright journey against staging |
| Q7 | **Reviewers:** a faculty reviewer, two human reviewers for login, and reviewers for privacy/terms/FAQ text | Owner/college | Content sign-off; not code, but a launch gate |
| Q8 | Roster **CSV format** (columns, encoding, who may upload) | College | Slice 5 import; does not block slice 2 |
| Q9 | `INACTIVE` / `NOT_ELIGIBLE` access defaults (keep read-only or cut earlier) | College | The access-policy map |
| Q10 | Carry-over quizzes: allow new attempts, or read-only history? | College | Per-student course rules |

`[ASSUMPTION AS-6]` If Q1 has no roster, "confirm all matching roster" becomes
"confirm all pending in this batch" and `autoConfirm` stays permanently off
until a roster exists.

---

## 11. Assumptions register

| ID | Assumption | If wrong |
|---|---|---|
| AS-1 | Slice 2 includes the registration write path but keeps the student screen minimal; the full student UX is slice 3 | Re-order section 12 so the student screen lands first |
| AS-2 | A partial index on `Enrollment (status)` may be needed for the placement queue | Drop it; purely a performance decision made from a query plan |
| AS-3 | "last login" means last successful authentication of any method | Rename/repurpose to "last activity" |
| AS-4 | Production is still empty at slice-2 deploy | Take a fresh dump and pause the rollout before the migration |
| AS-5 | The feature flag is the single rollback switch | Add per-screen flags |
| AS-6 | Without a roster, "all matching roster" means "all pending in this batch" and `autoConfirm` stays off | Implement roster matching once Q1 is answered |
| AS-7 | Reason strings are free text, confidential, and required only for `NOT_ELIGIBLE` / add / drop | Add a required reason elsewhere |
| AS-8 | The registrar has no support-ticket or payment access (slice-1 decision) | Add a capability later; not slice 2 |

---

## 12. Suggested PR breakdown

Small, one-concern PRs on top of `main`, each pushed to both remotes with the
free GitHub CI gate:

1. **Schema + migration:** `User.lastLoginAt` (and the optional index), plus
   `lastLoginAt` set on both login paths.
2. **Placement resolver + registration write path:** one function used by all
   three account-creation paths; tests first.
3. **Bulk confirm + roster filters + audit.**
4. **Per-student course add/drop with a reason.**
5. **Registrar web: placement queue + batch list/roster.**
6. **Advance wizard web** (preview, overrides, confirm, undo) and the
   next-term offerings pre-fill/flag.
7. **Setup-wizard web screens.**
8. **Playwright acceptance journey + screenshots + gate evidence.**

Steps 1-4 are API and can land while the Web work is reviewed. Steps 5-8 depend
on the college's answers (Q1-Q5) only where noted; everything ships behind the
flag regardless.
