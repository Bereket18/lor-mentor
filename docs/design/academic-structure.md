# Academic structure: batches, curriculum terms, offerings

**Status:** design for approval. No code, no migration, no feature flag exists yet.
**Source of truth for the problem:** `docs/design/college-lifecycle-audit.md`
(19-scenario walkthrough at `origin/main` = `d94c76b`).
**Owner decisions implemented below:** batch is the unit of progression; a
department can have several batches per year; the on-screen word is
"batch" (configurable); curriculum is data with an ordered term list; advancing
a batch is one guarded pointer update recorded as a `PromotionRun` with an undo
window; membership keeps history; repeater chooses; subscriptions are unchanged;
placement gates payment; `REGISTRAR` is admin-class for sign-in but limited in
powers.

---

## 0. The whole flow at a glance

```mermaid
flowchart TD
    SETUP["Registrar sets up CurriculumTerms per department<br/>Y1S1, Y1S2, ... editable, locked once used"]
    BATCH["Create Batch<br/>label + intake year + currentTerm pointer"]
    REG["Student registers<br/>chooses department + open batch"]
    PLACE{"Placement confirmed?"}
    WAIT["PENDING_PLACEMENT<br/>waiting page - payment blocked"]
    MEMBER["ACTIVE BatchMembership"]
    PAY["Pays - active subscription"]
    OFF["CourseOffering per term<br/>course x batch x term - teacher(s) - materials"]
    CURRENT["Current term content (expanded)"]
    OLD["Earlier terms + earlier batches (read-only)"]
    ADV{"Registrar advances batch"}
    PROMO["PromotionRun<br/>pointer moves - snapshot - undo window - 409 on race"]
    GRAD["Graduated batch<br/>read-only access window"]
    MOVE["Repeat / transfer / defer / withdraw<br/>new membership row - history kept"]

    SETUP --> BATCH
    BATCH --> REG
    REG --> PLACE
    PLACE -- "no" --> WAIT
    WAIT -- "registrar confirms or moves" --> PLACE
    PLACE -- "yes" --> MEMBER
    MEMBER --> PAY
    MEMBER --> OFF
    PAY --> CURRENT
    OFF --> CURRENT
    MEMBER --> OLD
    BATCH --> ADV
    ADV --> PROMO
    PROMO --> BATCH
    ADV -- "end of list" --> GRAD
    MEMBER -. "move" .-> MOVE
    MOVE --> MEMBER
```

The three layers it moves between:

```
Curriculum (data)          Batch (cohort)          Offering (delivery)
Y1S1 -> Y1S2 -> Y1S3 ...   currentTerm pointer -->  course x batch x term
   ^                       + BatchMembership        teacher(s) + materials
   |                                                copy-forward + sharing
   +-- Course / Material / Quiz are anchored to a CurriculumTerm
```

Advancing a batch is one row: the `currentTerm` pointer moves to the next
`CurriculumTerm`, recorded as a `PromotionRun`. Nothing iterates the students.

---

## 1. Why this shape

The audit's root finding: `AcademicYear` is a **study level** ("Year 1".."Year 5")
and a student is a mutable `User.academicYearId`. There is no cohort, no live
term, and no enrollment ledger. Course, material, quiz and forum rows hang off a
fixed curriculum slot, so two intakes cannot have different teachers or content,
and no transition (promotion, repeat, transfer, graduation) can be represented.

The fix separates three things the current schema conflates:

```
Curriculum (data, per department, ordered)     Batch (cohort)            Offering (delivery)
CurriculumTerm: Y1S1, Y1S2, ...        ───▶   currentTermId  ───▶   CourseOffering(course, batch, term, teachers)
        ▲                                                                       │
        └── Course / Material / Quiz stay anchored to a CurriculumTerm ─────────┘ Materials, copy-forward, sharing
```

A batch is a pointer into the ordered curriculum. Advancing is moving one
pointer. Students are members of a batch with an append-only history, so every
transition is a new row, never an overwrite.

---

## 2. Current schema -> target mapping

Current (`apps/api/prisma/schema.prisma`):

| Table | Meaning today | Fate |
|---|---|---|
| `Department:569` | programme | keep; add `batchLabel`, `semestersPerYear`, `allowEarlierTerms`, `graduatedAccessDays` |
| `AcademicYear:582` | study level Year 1..5 | keep as the level; add `levelNumber` (derived from label during backfill) |
| `Semester:594` | curriculum slot under a level | keep; each becomes one `CurriculumTerm` |
| `Course:606` | a course in a curriculum slot, one teacher | keep as the curriculum course; teacher becomes a default; offerings carry delivery |
| `Material:631` | course content | keep; add `offeringId`, `shareWithLaterBatches`, `copiedFromMaterialId` |
| `User:156` | `departmentId`, `academicYearId` | keep as legacy; add `placementStatus`; authorization stops reading `academicYearId` after cutover |
| `Subscription:413` | per-user months | unchanged |
| `Announcement:875` | dead model | reuse in slice 5 (per batch/course) or drop |

New tables (all additive): `CurriculumTerm`, `Batch`, `BatchMembership`,
`PromotionRun`, `CourseOffering`, `CourseOfferingTeacher`. Optional:
`PlacementRequest`.

The existing `AcademicYear`/`Semester` are **not renamed or dropped** in this
design; `CurriculumTerm` wraps a `Semester` so every existing `Course` keeps its
`semesterId` and its content does not move.

---

## 3. Target model

### 3.1 Curriculum (per department, ordered, editable until used)

```
model CurriculumTerm {
  id             String  @id @default(cuid())
  departmentId   String
  semesterId     String  @unique        // the existing Semester row this wraps
  level          Int                    // study year number, 1..N
  semesterNumber Int                    // 1..semestersPerYear
  sequence       Int                    // global order within the department
  label          String                 // "Year 2 - Semester 1" (display)
  isLocked       Boolean @default(false) // locked once a batch has used it
  department Department @relation(...)
  semester   Semester   @relation(...)
  batches    Batch[]
  offerings  CourseOffering[]
  @@unique([departmentId, level, semesterNumber])
  @@index([departmentId, sequence])
}
```

- Seeded from the existing `AcademicYear` + `Semester` rows, ordered by level
  then semester name.
- A department's `semestersPerYear` (default 2) drives the generator; an admin
  can add a 3rd semester or an internship term. Editing is refused on a term
  that any `Batch.currentTermId` has reached or passed (`isLocked`).

### 3.2 Batch (cohort)

```
model Batch {
  id            String   @id @default(cuid())
  departmentId  String
  label         String                  // "Batch 2026 A"
  intakeYear    Int                     // calendar year of intake
  currentTermId String?                 // pointer into CurriculumTerm
  status        BatchStatus @default(PLANNED) // PLANNED, ACTIVE, GRADUATED, SUSPENDED, CLOSED
  acceptingPlacements Boolean @default(true)
  createdAt     DateTime @default(now())
  department    Department     @relation(...)
  currentTerm   CurriculumTerm? @relation(...)
  memberships   BatchMembership[]
  offerings     CourseOffering[]
  promotions    PromotionRun[]
  @@unique([departmentId, label])
  @@index([departmentId, intakeYear])
}
```

- Several batches per department per intake year (the owner's "2 batches a
  year"): `Batch 2026 A`, `Batch 2026 B`.
- On-screen label is configurable: `Department.batchLabel` (default `"Batch"`)
  or a single global `UI_BATCH_LABEL` env, so a college that says "group" or
  "section" can change the word without a schema change.

### 3.3 Membership (append-only history)

```
model BatchMembership {
  id           String @id @default(cuid())
  studentId    String
  batchId      String
  level        Int
  curriculumTermId String?             // term at which this membership began
  status       MembershipStatus        // PENDING, ACTIVE, COMPLETED, REPEATED, TRANSFERRED, WITHDRAWN, GRADUATED, SUSPENDED
  effectiveFrom DateTime @default(now())
  endedAt      DateTime?               // null = current
  reason       String?
  decidedBy    String?
  decidedAt    DateTime?
  previousMembershipId String?         // chain for repeat/transfer/reinstate
  student User @relation(...)
  batch   Batch @relation(...)
  @@index([studentId, endedAt])
  @@index([batchId, endedAt])
}
```

Constraint (raw SQL, Prisma cannot express a partial unique index):
```sql
CREATE UNIQUE INDEX batch_membership_one_current
  ON "BatchMembership" ("studentId")
  WHERE "endedAt" IS NULL;
```
So a student has at most one open membership, while the closed rows are the
history. `PENDING` means "claimed a batch, not confirmed"; payment requires
`ACTIVE` (section 8).

### 3.4 Promotion

```
model PromotionRun {
  id            String @id @default(cuid())
  batchId       String
  fromTermId    String
  toTermId      String?               // null = graduation
  status        PromotionStatus       // DRAFT, COMMITTED, UNDONE
  snapshot      Json                  // member ids + counts + next-term offerings/teachers at preview time
  expectedFromTermId String             // optimistic lock, must equal Batch.currentTermId
  actorId       String
  createdAt     DateTime @default(now())
  committedAt   DateTime?
  undoExpiresAt DateTime?
  undoneAt      DateTime?
  @@index([batchId, createdAt])
}
```

Advance is a single guarded update:
```sql
UPDATE "Batch" SET "currentTermId" = :toTermId
WHERE id = :batchId AND "currentTermId" = :expectedFromTermId AND status <> 'GRADUATED';
-- affected rows 0 -> HTTP 409 "This batch was already advanced"
```
Then, in the same transaction, memberships transition (`ACTIVE` rows continue;
`REPEATED`/`WITHDRAWN`/`SUSPENDED` rows are handled per the preview's
exceptions) and the `PromotionRun` is written `COMMITTED` with its snapshot.

Undo (within `undoExpiresAt`, default 24h, configurable): set the pointer back,
reopen the closed memberships that this run closed, mark the run `UNDONE`. Undo
is itself audited. After the window it is refused and the way back is a manual
corrective run with a reason.

Graduation is `toTermId = null` at the end of the ordered list: batch status
`GRADUATED`, all `ACTIVE` memberships become `GRADUATED`, and read-only access
continues for `Department.graduatedAccessDays`.

### 3.5 Offering, teachers, materials

```
model CourseOffering {
  id                String @id @default(cuid())
  courseId          String
  batchId           String
  curriculumTermId  String
  isPublished       Boolean @default(false)
  copiedFromOfferingId String?
  createdAt         DateTime @default(now())
  course   Course         @relation(...)
  batch    Batch          @relation(...)
  term     CurriculumTerm @relation(...)
  teachers CourseOfferingTeacher[]
  materials Material[]
  @@unique([courseId, batchId, curriculumTermId])
}

model CourseOfferingTeacher {
  offeringId String
  teacherId  String
  role       String @default("LEAD")   // LEAD, CO_TEACHER, ASSISTANT
  @@id([offeringId, teacherId])
}
```

- Multiple teachers per offering (co-teaching/TA), and a different teacher per
  batch (the owner's answer 4).
- `Course.teacherId` stays as the default/curriculum owner; the offering list is
  the authoritative teaching set.
- Materials attach to the offering: `Material.offeringId` (nullable, backfilled).
- Copy-forward: "copy last batch's materials" clones rows, setting
  `copiedFromMaterialId`, so edits never leak between batches.
- Sharing: `Material.shareWithLaterBatches Boolean @default(true)` and
  `Course.allowLaterBatchSharing Boolean @default(true)`. A teacher can hide a
  single file; the course setting can turn the whole "from earlier batches"
  section off.

---

## 4. Student visibility (owner answer 2 and 4)

Computed from the open `BatchMembership` + `Subscription` (section 9):

- **Current term**: offerings for `Batch.currentTermId`, expanded.
- **Earlier terms of the same batch**: collapsed "Previous semesters", read-only,
  shown when `Department.allowEarlierTerms` (default true).
- **Earlier batches' shared materials** for the same course: read-only "From
  earlier batches" section, honouring `Material.shareWithLaterBatches` and
  `Course.allowLaterBatchSharing`.
- **Future terms**: hidden; never listed.
- Quizzes, flashcards, progress records and AI history are kept for every prior
  term (read-only for content the student already opened).

This replaces the current contradiction where `findByStudent` lists every year
in the department but `getFilePathForStudent` only allows the student's own
year.

---

## 5. Roles: introducing `REGISTRAR`

### 5.1 Recommendation: role + one capability map (not a policy engine)

Keep the `Role` enum (add `REGISTRAR`) and add a single
`common/access-control.ts` exposing:

- `ADMIN_CLASS_ROLES = [ADMIN, SUPER_ADMIN, REGISTRAR]` for sign-in and the
  `/admin` gate.
- `PRIVILEGED_ROLES` unchanged (`[ADMIN, SUPER_ADMIN]`) for destructive/global
  powers.
- A `Capabilities` map and a `@RequiresCapability('academic.manage')` decorator
  used by the **new** academic routes; existing `@Roles(...)` routes stay as-is.

Rationale: a full authorization engine (CASL/OpenFGA) is not justified at this
size; a single capability module removes the drift that caused this gap while
keeping the diff small and testable.

### 5.2 Every `@Roles(...)` site and the registrar decision

| Area | Sites (file:line) | Registrar |
|---|---|---|
| Departments | `departments.controller.ts:32,48,57,66,75` | **read yes**, write no |
| AcademicYears | `academic-years.controller.ts:36,43,50` | **read yes**, write no |
| Semesters | `semesters.controller.ts:34,41,48` | **read yes**, write no |
| Courses | `courses.controller.ts:34,50,70,88` | read yes; create/edit/archive no |
| Courses (teacher edit) | `courses.controller.ts:77` | no |
| Materials admin | `materials.controller.ts:88,127,146,156,167` | no |
| Payments | `payments.controller.ts:86,104,111,118,127,137,144,281,289,321,356` | no |
| Payments reverse | `payments.controller.ts:307` (SUPER_ADMIN only) | no |
| Plans | `plans.controller.ts:32,45,52` | no |
| Users | `users.controller.ts:43,68,82,95,106,125,139` | read (placement picker) only; no role/status/delete/assignment |
| Users inactive sweep | `users.controller.ts:75` (SUPER_ADMIN) | no |
| Support admin | `admin-support.controller.ts:46` | optional: allow later with a support capability; default no |
| Forum moderation | `forum.controller.ts:32,39` | no |
| Anatomy admin | `anatomy-admin.controller.ts:42` | no |
| Anatomy review | `anatomy-review.controller.ts:47` (TEACHER) | no |
| Anatomy public | `anatomy.controller.ts:22` (STUDENT, TEACHER) | no |
| Audit logs | `audit.controller.ts:14` (SUPER_ADMIN) | no |
| New: Batches, Terms, Placements, Promotions | (new) | **yes** (ADMIN, SUPER_ADMIN, REGISTRAR) |

### 5.3 Auth/UX rules that must treat registrar as admin-class

- `apps/api/src/modules/auth/auth-policy.ts:261` `isAdminRole` -> include
  `REGISTRAR` (password-only, passwordless refusal).
- `apps/api/src/modules/auth/passwordless.service.ts:163,280` and
  `google-auth.service.ts` admin checks -> same help.
- `apps/web/src/lib/route-access.ts:21,33,39` `ADMIN_ROLES`/`homeFor`/`isAllowed`
  -> include `REGISTRAR`; `homeFor(REGISTRAR)` should be `/admin/batches`.
- `apps/api/src/common/constants/roles.ts:10` -> add `ADMIN_CLASS_ROLES`; keep
  `PRIVILEGED_ROLES` unchanged.
- `apps/api/src/modules/subscriptions/subscriptions.service.ts:ensureActiveForStudent`
  and `apps/api/src/common/guards/subscription.guard.ts` staff bypass -> add a
  shared `STAFF_ROLES` including `REGISTRAR` so an admin-class user is never
  bounced by a subscription check.
- `apps/api/src/modules/materials/materials.service.ts:208-218` privileged
  file-access list -> leave registrar out (no content download needed).
- `apps/web/src/app/(app)/admin/users/page.tsx` `creatableRoles` -> registrar
  cannot mint accounts.
- `apps/api/src/modules/audit/audit.interceptor.ts` / `audit-action.util.ts`
  `isAdminRole` -> include registrar so its actions are audited as admin.
- Admin navigation (`components/layout/sidebar.tsx`, `mobile-nav.tsx`) -> show
  only Batches, Placements, Terms for the registrar.

Default admin UI for a registrar: `/admin/batches`, `/admin/placements`,
`/admin/terms`. No payments, users, plans, banks, moderation, anatomy, audit.

---

## 6. Registration and placement (owner decision 1)

- Register picks department + an **open batch** (`Batch.acceptingPlacements`),
  not a free year. It creates a `BatchMembership(status = PENDING)`.
- The student lands on a clear "Waiting for the college to confirm your
  placement" page; `User.placementStatus = PENDING_PLACEMENT`.
- Payment is blocked until a membership is `ACTIVE`: `POST /payments/*` for a
  `STUDENT` returns 409 with "Your placement is not confirmed yet". This closes
  the audit's scenario 2 (any email could claim any year and pay).
- Registrar confirms or corrects in `/admin/placements` (unassigned queue):
  confirm -> membership `ACTIVE`; correct -> end the pending membership, create
  a new one in the chosen batch; reject -> `REJECTED` and the account is told.
- CSV roster import (slice 5) can auto-match on student ID/name/email and
  auto-activate, leaving only exceptions in the queue.

---

## 7. Subscriptions are unchanged (owner decision 3 relationally)

Subscription stays a per-user paid period
(`apps/api/prisma/schema.prisma:413-427`), untouched. Content access becomes:

```
has(ACTIVE BatchMembership) AND active subscription  ->  term content
has(ACTIVE BatchMembership), no subscription          ->  read-only prior terms the membership already covers
no membership                                          ->  nothing, and payment is blocked
```

The current sub-checks (`materials` file, quiz, flashcards) stay; the
`findByStudent` list is rewritten to be membership/term derived so the list and
the file guard finally agree.

---

## 8. Admin / registrar UI

- `/admin/batches` - list, create (department, label, intake year, first term),
  status, member count.
- `/admin/batches/[id]` - roster, current term, "Advance" with preview: member
  count, the next term's offerings with pre-filled teachers, and courses with no
  teacher; confirm writes the `PromotionRun`; an **Undo** button inside the
  window; a timeline of past runs.
- `/admin/batches/[id]/placements` and `/admin/placements` - the unassigned
  queue, move student (to any existing/upcoming batch with a reason), repeat.
- `/admin/terms` - per-department ordered curriculum editor; locked terms are
  read-only; `semestersPerYear` and term labels.
- Every mutation goes through the existing audit interceptor; `PromotionRun`,
  membership moves and term edits get explicit audit entries.

---

## 9. Backfill (behind `ACADEMIC_BATCHES_ENABLED`, default false)

1. **CurriculumTerm**: one per existing `AcademicYear`+`Semester`, sequenced by
   level then semester; marked locked (already used).
2. **Batch**: one synthetic legacy batch per `(department, study year)` unless a
   current-calendar-year intake is supplied; label `Legacy <dept> <Year>`;
   `currentTermId` = first term of that level; status `ACTIVE`;
   `acceptingPlacements = false`.
3. **BatchMembership**: one `ACTIVE` membership per existing student mapping
   `(User.departmentId, User.academicYearId)` to the legacy batch; `endedAt`
   null.
4. **CourseOffering**: one per existing `Course`, batch = legacy batch for the
   course's level, term = the matching `CurriculumTerm`; copy `isPublished`.
5. **CourseOfferingTeacher**: from `Course.teacherId`.
6. **Material.offeringId**: the offering created for its course.
7. Dry-run report: counts per department, students without a department, courses
   without a semester, terms already locked; emitted as a JSON artifact before
   any flag is enabled. The flag stays off until the report matches.

Until the flag is on, every existing code path runs unchanged and the new tables
are inert.

---

## 10. Additive migration plan

One Prisma migration adding tables/columns/enums (no drops, no renames):

- Tables: `CurriculumTerm`, `Batch`, `BatchMembership`, `PromotionRun`,
  `CourseOffering`, `CourseOfferingTeacher`.
- Columns: `Department.{batchLabel,semestersPerYear,allowEarlierTerms,graduatedAccessDays}`,
  `AcademicYear.levelNumber`, `User.placementStatus`, `Material.{offeringId,shareWithLaterBatches,copiedFromMaterialId}`,
  `Course.allowLaterBatchSharing`.
- Raw SQL in the migration for the partial unique index (section 3.3) - Prisma
  cannot express it.
- Existing NOT NULL columns stay nullable or defaulted; forward-only, as the
  current migration style requires. Feature-flag reads mean no behavior change
  on deploy.

---

## 11. Delivery slices

1. **Schema, backfill, services.** Migration + backfill script + dry-run +
   `EntitlementService` (membership-derived) + `PromotionService` with the
   guarded update and `PromotionRun`. Flag off.
2. **Admin UI + REGISTRAR.** Role, admin-class rules, capability map, batches/
   placements/terms screens, sidebar. Flag off.
3. **Student side and visibility.** Current/earlier/future rendering, prior-batch
   read-only section, placement-waiting page, payment gate. Flag on in staging.
4. **Offerings, teachers, materials.** Offering CRUD, co-teaching, copy-forward,
   per-material and per-course sharing.
5. **Roster import, reports, graduation.** CSV import, per-batch payments and
   enrolment export, graduation access window.

---

## 12. Tests

- **Advance/undo races:** two concurrent advances -> exactly one commit, the
  second 409; undo inside/outside the window; undo reopens only the memberships
  this run closed.
- **Visibility matrix:** no membership; PENDING membership; ACTIVE + no
  subscription (prior terms only); ACTIVE + subscription (current term); earlier
  term shown/hidden per `allowEarlierTerms`; future never shown; earlier-batch
  materials honoured per file/course flag.
- **Role matrix:** a table test over every `@Roles` site asserting
  REGISTRAR allowed/denied; auth rules (password-only, admin-login, route-access,
  subscription bypass).
- **Gating:** student cannot create a payment before `ACTIVE`; can pay after.
- **Backfill verification:** counts per department equal current students;
  no student without a membership; every course has one offering; foreign-key
  integrity; dry-run output stable.
- **Regression:** existing API jest + e2e and web unit stay green with the flag
  off.

---

## 13. Rollout and rollback

- Deploy migration (inert), run backfill dry-run on staging, compare, then seed
  the new tables; enable `ACADEMIC_BATCHES_ENABLED` in staging, run the full
  gate matrix and the Playwright lifecycle through the flag; enable in
  production per environment.
- Rollback: turn the flag off - old `departmentId`/`academicYearId` paths still
  work and no data was destroyed. The new tables are dropped only in a later,
  separate cleanup migration once the flag has run clean for a semester.

---

## 14. Open questions

1. Does the college have a **student roster with ID numbers**? If yes, placement
   becomes a match; if no, registrar confirmation is the only path.
2. **Years per department** and whether Medicine includes an internship year
   (often six years) - it only affects the generated term list.
3. May a teacher **hide a file** from later batches? (Design default: yes, per
   file.)
4. **Batch label format** - "Batch" everywhere or "Batch 2026 A"? (Design default:
   `Department.batchLabel` + `Batch 2026 A`.)
5. **Calendar year for the existing students** during backfill (e.g. 2025/26).
6. Is a **batch per level or one cohort across levels**? (Design assumes one
   cohort per intake that advances through the ordered list; a college that
   starts a new batch every year at Year 1 only needs the pointer.)
7. Whether `REGISTRAR` should also see **support tickets** (audit default: no,
   add a capability later).
8. Staging details still outstanding (VPS, domain, deployer, Resend, Chapa).
