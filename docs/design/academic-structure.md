# Academic structure: batches, student placement, statuses and the advance wizard

**Status:** design for approval. No code, no migration, no feature flag exists yet.
**Source of truth for the problem:** `docs/design/college-lifecycle-audit.md`
(19-scenario walkthrough at `origin/main` = `d94c76b`).
**Owner decisions implemented below:** a batch is ONE persistent group ("2026-A")
that SITS AT a term; advancing a batch shifts that group forward and never
recreates it; registration lands a student in an open batch whose current term
matches the year and semester they pick; placement gates payment; a student's
position is their own enrollment record (batch, term, status), so held-back
students can sit at an earlier term than their batch; statuses are set by a
person, never computed; advancing is one guarded transaction with a snapshot and
an undo window; `REGISTRAR` is admin-class for sign-in but limited in powers and
never touches payments.

### Required changes (owner, numbered)

1. **Registration and placement.** Student picks department, then year, then
   semester, then sees only open batches whose current term equals that
   year+semester. Students never create batches; an admin creates and opens them
   first. New accounts are `PENDING_PLACEMENT` until the registrar confirms, the
   batch is set to auto-confirm, or a roster CSV matches. Payment is blocked
   until placed. See section 4.
2. **Batch identity.** A batch has a free-text `code` unique within a
   department (suggested default `{intakeYear}-A`, editable), an optional
   `collegeCode` (the college's own identifier) and a display name. Two intakes
   in one year are two batches sitting at different terms. See section 3.2.
3. **Per-student position.** A student's position is their own enrollment record
   (`batch`, `term`, `status`), so held-back students can sit at an earlier term
   than their batch. The batch's current-term pointer is the default for new
   students and for the advance preview, never a hard constraint on every
   member. See section 3.3.
4. **Student statuses.** `ACTIVE`, `INACTIVE` (leave/suspended), `DROPPED` (left
   the programme), `NOT_ELIGIBLE` (registrar holds back, reason required). Set
   only by `REGISTRAR` or `ADMIN`/`SUPER_ADMIN`, never computed. `INACTIVE` is
   held by default; `DROPPED` does not move; `NOT_ELIGIBLE` does not move.
   Subscription state, last login and carry-over courses are informational
   columns (not statuses), sortable and filterable. Access rules per status are
   configuration with explicit defaults. See section 5.
5. **Advance wizard.** Select batch, filterable member list (default: `ACTIVE`
   with no hold), preview counts (will move, held back, left) with reasons and a
   per-student override, next-term offerings with last term's teachers
   pre-filled and missing teachers flagged, confirm in one transaction, write a
   `PromotionRun` snapshot, 24-hour undo, `409` on a concurrent advance.
   Held-back students stay at the old term with its materials and can later be
   moved into any batch sitting at that term. See section 6.
6. **Per-student course enrollment.** Enrollment starts from the batch
   offerings; the registrar can add or drop a course (carry-over, elective,
   transfer) with a reason and an audit entry. Unresolved carry-overs show as a
   warning in the move preview, never an automatic block. See section 7.
7. **Diagrams.** Two new Mermaid diagrams (a sequence diagram and a state
   diagram) in addition to the retained flow diagram. See section 0.
8. **Change inventory and plan.** Every screen, endpoint and test that must
   change, with file paths; then the additive migration and backfill plan
   (`ACADEMIC_BATCHES_ENABLED` default false, dry-run), the delivery slices, the
   test matrix, rollout/rollback and open questions. See sections 11-16.

---

## 0. The whole flow at a glance

Three diagrams: the retained flow (0.1), the new end-to-end sequence (0.2) and
the new status/enrollment state machine (0.3).

### 0.1 Flow

```mermaid
flowchart TD
    SETUP["Setup wizard<br/>Department - Year - Semester - Course - Plan"]
    BATCH["Admin creates and opens Batch 2026-A<br/>it sits at Y1S1"]
    REG["Student registers<br/>Department - Year - Semester - open Batch"]
    PENDING["PENDING_PLACEMENT<br/>payment blocked"]
    CONFIRM{"Placed?"}
    ACTIVE["ACTIVE enrollment<br/>batch + own term + status"]
    PAY["Pays - active subscription"]
    OFF["Offerings for the enrollment term<br/>course x batch x term - teachers - materials"]
    ADV{"Registrar runs the advance wizard"}
    PROMO["PromotionRun<br/>pointer moves - snapshot - 24h undo - 409 on race"]
    HELD["Held back / NOT_ELIGIBLE<br/>stays at the old term"]
    MOVE["Repeat / transfer / defer / withdraw<br/>new enrollment row - history kept"]
    GRAD["Graduated batch<br/>read-only access window"]

    SETUP --> BATCH
    BATCH --> REG
    REG --> PENDING
    PENDING --> CONFIRM
    CONFIRM -- registrar / auto-confirm / roster --> ACTIVE
    CONFIRM -- not yet --> PENDING
    ACTIVE --> PAY
    ACTIVE --> OFF
    PAY --> OFF
    BATCH --> ADV
    ADV -- active members move --> PROMO
    ADV -- held back --> HELD
    ADV -- end of ordered list --> GRAD
    PROMO --> BATCH
    ACTIVE -. move .-> MOVE
    MOVE --> ACTIVE
    HELD -. later moved to a batch at that term .-> MOVE
```

### 0.2 Admin setup, registration, confirmation, content, advance/undo

```mermaid
sequenceDiagram
    autonumber
    participant Admin as Admin or Registrar
    participant App as Platform
    participant Registrar
    participant Student

    Admin->>App: Create departments, years, semesters, courses, plans
    Admin->>App: Create and open Batch 2026-A sitting at Y1S1
    Student->>App: Register department, year, semester
    App-->>Student: Open batches whose current term matches year and semester
    Student->>App: Pick Batch 2026-A and submit
    App-->>Student: PENDING_PLACEMENT, payment blocked
    Registrar->>App: Confirm placement, or auto-confirm or roster CSV matches
    App-->>Student: ACTIVE enrollment batch + term + status
    Student->>App: Pay and open current-term content
    Admin->>App: Publish offerings with teachers and materials
    Admin->>App: Advance batch, preview and confirm in one transaction
    App-->>App: Write PromotionRun snapshot, shift the batch pointer
    Admin->>App: Undo within 24 hours
    App-->>Student: New-term content, held-back students keep the old term
```

### 0.3 Student status and enrollment transitions

```mermaid
stateDiagram-v2
    [*] --> PENDING_PLACEMENT
    PENDING_PLACEMENT --> ACTIVE: registrar confirms, auto-confirm or roster match
    PENDING_PLACEMENT --> DROPPED: registrar rejects
    ACTIVE --> INACTIVE: leave or suspension
    INACTIVE --> ACTIVE: reinstated
    ACTIVE --> NOT_ELIGIBLE: registrar holds back, reason required
    NOT_ELIGIBLE --> ACTIVE: eligibility restored
    ACTIVE --> DROPPED: left the programme
    INACTIVE --> DROPPED: left the programme
    NOT_ELIGIBLE --> DROPPED: left the programme
    ACTIVE --> GRADUATED: advanced past the last term
    GRADUATED --> [*]
    DROPPED --> [*]

    note right of NOT_ELIGIBLE
        Held back: stays at the old term with its materials.
        Can later be moved into any batch sitting at that term.
    end note

    note right of ACTIVE
        Repeat or transfer: a new enrollment row is opened,
        the old one is closed, history is kept.
    end note
```

### 0.4 The three layers

```
Curriculum (data)            Batch (one persistent group)      Offering (delivery)
Y1S1 -> Y1S2 -> Y1S3 ...     sits at currentTerm once          course x batch x term
   ^                         + one Enrollment per student        teacher(s) + materials
   |                         (batch + own term + status)        copy-forward + sharing
   +-- Course / Material / Quiz are anchored to a CurriculumTerm
```

A batch is a durable group, not a term. It is created once ("2026-A"), is
assigned a current term when it opens, and advancing it shifts the *same* group
forward. Nothing iterates and recreates batches, and nothing serialises on the
students: the advance is one guarded pointer update recorded as a
`PromotionRun` (section 6). Individual students may sit earlier than the group
when they are held back (section 3.3).

---

## 1. Why this shape

The audit's root finding: `AcademicYear` is a **study level** ("Year 1".."Year 5")
and a student is a mutable `User.academicYearId`
(`apps/api/prisma/schema.prisma:164,582`). There is no persistent cohort, no live
term, and no enrollment ledger. Course, material, quiz and forum rows hang off a
fixed curriculum slot (`Course.semesterId`, `schema.prisma:608`), so two intakes
cannot have different teachers or content, and no transition (promotion, repeat,
transfer, graduation) can be represented.

The fix separates three things the current schema conflates:

```
Curriculum (data, per department, ordered)    Batch (persistent group)      Offering (delivery)
CurriculumTerm: Y1S1, Y1S2, ...        --->   currentTermId pointer   --->  CourseOffering(course, batch, term, teachers)
        ^                                                                              |
        +-- Course / Material / Quiz stay anchored to a CurriculumTerm ---------------+ Materials, copy-forward, sharing
```

Curriculum is data. A batch is a durable group that currently sits at one
`CurriculumTerm`. Each student has their own `Enrollment` (batch, term, status),
which is the real position: it can lag the batch for a held-back student and can
be a new row for a repeat or transfer. Every structural transition is a new row,
never an overwrite.

---

## 2. Current schema -> target mapping

Current (`apps/api/prisma/schema.prisma`):

| Table | Meaning today | Fate |
|---|---|---|
| `Department:569` | programme | keep; add `batchNoun`, `semestersPerYear`, `allowEarlierTerms`, `graduatedAccessDays`, `accessPolicy` |
| `AcademicYear:582` | study level Year 1..5 | keep as the level; add `levelNumber` (derived during backfill) |
| `Semester:594` | curriculum slot under a level | keep; each becomes one `CurriculumTerm` |
| `Course:606` | a course in a curriculum slot, one teacher | keep as the curriculum course; teacher becomes a default; offerings carry delivery |
| `Material:631` | course content | keep; add `offeringId`, `shareWithLaterBatches`, `copiedFromMaterialId` |
| `User:156` | `departmentId`, `academicYearId`, `isActive` | keep as legacy; `academicYearId` stops being authoritative after cutover; `isActive` stays for sign-in, status moves to the enrollment |
| `Subscription:413` | per-user months | unchanged |
| `Announcement:875` | dead model | reuse in slice 5 (per batch/course) or drop |

New tables (all additive): `CurriculumTerm`, `Batch`, `Enrollment`,
`PromotionRun`, `CourseOffering`, `CourseOfferingTeacher`, `StudentCourseEnrollment`.
Optional: `PlacementRequest`.

`AcademicYear`/`Semester` are **not renamed or dropped**. `CurriculumTerm` wraps
a `Semester` so every existing `Course` keeps its `semesterId` and its content
does not move.

---

## 3. Curriculum and the batch (changes 2 and 3)

### 3.1 CurriculumTerm (per department, ordered, editable until used)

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
  enrollments Enrollment[]
  @@unique([departmentId, level, semesterNumber])
  @@index([departmentId, sequence])
}
```

- Seeded from the existing `AcademicYear` + `Semester` rows, ordered by level
  then semester.
- A department's `semestersPerYear` (default 2) drives the generator; an admin
  can add a 3rd semester or an internship term. Editing is refused on a term
  that any `Batch.currentTermId` has reached or passed (`isLocked`).

### 3.2 Batch identity: one persistent group that sits at a term

```
model Batch {
  id            String   @id @default(cuid())
  departmentId  String
  code          String                  // free text, unique per department, default "{intakeYear}-A"
  collegeCode   String?                 // the college's own identifier, free text
  displayName   String                  // "Batch 2026 A" (shown in the UI)
  intakeYear    Int                     // calendar year of intake
  currentTermId String?                 // WHERE THE GROUP SITS NOW (pointer)
  isOpen        Boolean  @default(false) // open for registration/placement
  autoConfirm   Boolean  @default(false) // auto-place matching registrants without a registrar click
  status        BatchStatus @default(PLANNED) // PLANNED, ACTIVE, GRADUATED, SUSPENDED, CLOSED
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  department    Department     @relation(...)
  currentTerm   CurriculumTerm? @relation(...)
  enrollments   Enrollment[]
  offerings     CourseOffering[]
  promotions    PromotionRun[]
  @@unique([departmentId, code])
  @@index([departmentId, intakeYear])
  @@index([currentTermId])
}
```

- **One group, created once.** "2026-A" is a durable group. It is created by an
  admin or registrar (`POST /batches`), assigned a starting `currentTermId`, and
  opened (`isOpen = true`). Students never create batches; they only join one
  that is already open.
- **`code` is the identity.** Free text, unique within the department, with a
  suggested default of `{intakeYear}-A` that the admin can overwrite. Changing
  the sector letter gives "2026-B" for a second intake.
- **`collegeCode`** is optional and carries the college's own identifier
  (register number, ministry code); it is display/search only, not a key.
- **Two intakes in one year = two batches at different terms.** "2026-A" may sit
  at Y1S2 while a newer "2027-A" sits at Y1S1. They are different rows because
  they were created at different times, not because a batch was split term by
  term.
- **`currentTermId` is a pointer, not a schedule.** Advancing shifts it forward
  (section 6). It is the walking position of the group.
- The on-screen noun is configurable per department: `Department.batchNoun`
  (default `"batch"`), so a college can say "group" or "section" with no schema
  change. The word never changes the model.

### 3.3 Enrollment: a student's own position

```
model Enrollment {
  id            String @id @default(cuid())
  studentId     String
  batchId       String
  termId        String                  // THE STUDENT'S OWN CURRENT TERM (may lag the batch)
  status        EnrollmentStatus        // PENDING_PLACEMENT, ACTIVE, INACTIVE, DROPPED, NOT_ELIGIBLE, GRADUATED
  reason        String?                 // required for NOT_ELIGIBLE; kept for the others
  decidedBy     String?                 // the registrar/admin who set the status
  decidedAt     DateTime?
  effectiveFrom DateTime @default(now())
  endedAt       DateTime?               // null = current position
  previousEnrollmentId String?          // chain for repeat/transfer/reinstate
  student User          @relation(...)
  batch   Batch         @relation(...)
  term    CurriculumTerm @relation(...)
  courses StudentCourseEnrollment[]
  @@index([studentId, endedAt])
  @@index([batchId, termId, status])
}
```

Constraint (raw SQL; Prisma cannot express a partial unique index):

```sql
CREATE UNIQUE INDEX enrollment_one_current
  ON "Enrollment" ("studentId")
  WHERE "endedAt" IS NULL;
```

- A student has at most one **current** enrollment. Closed rows are the history.
- **`termId` is per student.** The batch pointer is only the default used when a
  new enrollment is created and when the advance wizard proposes a move. A
  held-back student keeps `status = NOT_ELIGIBLE` (or is administratively left)
  and an earlier `termId`; they are not dragged forward because the group moved.
- `PENDING_PLACEMENT` means "claimed a batch, not confirmed". Payment requires an
  `ACTIVE` enrollment (sections 4 and 5).
- **How movement is written.** Advancing the batch updates `termId` in place for
  the members who move and snapshots each one in the `PromotionRun` (the history
  of an ordinary promotion). A change of batch (repeat, transfer) or leaving the
  programme closes the current row (`endedAt`, status) and opens a new one with
  `previousEnrollmentId` set. Either way, the student's position is always
  answerable from the enrollment rows.

---

## 4. Registration and placement (change 1)

The register form orders the choice so the student can only land in a real group:

1. **Pick department.**
2. **Pick year** (study level).
3. **Pick semester** (within that year).
4. **See only open batches whose current term equals that year+semester.**
   `GET /batches/available?departmentId=&level=&semesterNumber=` returns batches
   where `isOpen = true` and the wrapped `CurriculumTerm` matches the chosen
   year and semester. Usually one batch is shown; "2026-A at Y1S2" and a newer
   "2027-A at Y1S1" are simply shown for the two different semester choices.
5. Submit. The account is created with a `PENDING_PLACEMENT` enrollment. The
   student lands on a clear "Waiting for the college to confirm your placement"
   page.

Rules:

- **Students never create batches.** If no open batch matches, the student
  cannot complete registration; the admin must create and open one first. The
  form shows "registration is not open for this year and semester yet".
- **Payment is blocked until placed.** `POST /payments/submit`, `/payments/verify`
  and `/payments/chapa/initialize` (`apps/api/src/modules/payments/payments.controller.ts:179,204,215`)
  return `409` "Your placement is not confirmed yet" while the current
  enrollment is `PENDING_PLACEMENT`. This closes audit scenario 2 (any email
  could claim any year and pay).
- **A new account becomes `ACTIVE` by one of three paths:**
  1. a `REGISTRAR`/`ADMIN` confirms or corrects it in `/admin/placements`;
  2. the chosen batch has `autoConfirm = true` and the account matches the
     college's rules, so placement is applied at registration;
  3. a roster CSV (slice 5) matches on student ID/name/email and auto-activates,
     leaving only exceptions in the queue.
- **Correction, not deletion.** A registrar who moves a student ends the pending
  enrollment and creates a new one in the chosen batch/term, with a reason. A
  reject sets `DROPPED` with a reason and tells the account.
- The existing mismatch guard (department + year must agree) is kept, but it now
  also validates that the chosen batch is open and its current term matches
  (`apps/api/src/modules/auth/auth.service.ts:113-157`).

---

## 5. Student statuses and access rules (change 4)

### 5.1 The four statuses

| Status | Meaning | On advance | Set by | Reason |
|---|---|---|---|---|
| `ACTIVE` | current, in good standing | moves | registrar/admin | optional |
| `INACTIVE` | on leave or suspended | **held by default** | registrar/admin | optional |
| `DROPPED` | left the programme | **does not move** | registrar/admin | recommended |
| `NOT_ELIGIBLE` | registrar holds back | **does not move** | registrar/admin | **required** |

- Statuses are **never computed**. No job, no derivation, no "inferred from
  subscription" path writes them. Only `REGISTRAR` and `ADMIN`/`SUPER_ADMIN`
  may set them (section 10); support staff cannot.
- `PENDING_PLACEMENT` and `GRADUATED` are lifecycle states reached by placement
  and by advancing past the last term, not by a registrar picking a status.
- Informational columns, shown next to a student but **not** statuses: the
  subscription state, last login, and carry-over courses. They are sortable and
  filterable in the roster and the advance wizard; they never gate access by
  themselves.

### 5.2 Access rules per status (configuration with explicit defaults)

Access is a small configuration map, with these defaults, overridable per
department (`Department.accessPolicy`):

| Status | Current term | Earlier terms | Pay | Access window |
|---|---|---|---|---|
| `ACTIVE` | full (new content needs an active subscription) | read-only | yes | while active |
| `INACTIVE` | **read-only** (content already opened) | **read-only** | no | indefinite until changed |
| `NOT_ELIGIBLE` | **read-only**, and only the term they are held at | read-only | no | until eligibility is restored |
| `DROPPED` | none | **read-only for 30 days, then none** | no | 30 days |
| `GRADUATED` | read-only | read-only | no | `Department.graduatedAccessDays` |
| `PENDING_PLACEMENT` | none | none | no | until placed |

- Defaults chosen here: **`INACTIVE`** keeps read-only access to what the student
  already had (prior terms plus current-term materials already opened),
  indefinitely, until a registrar changes the status — a leave or suspension is
  reversible, so deleting the library would be punitive. **`NOT_ELIGIBLE`** keeps
  read-only access to the term they are held at, so a repeater can revise for
  re-entry; no new content and no payment until eligibility is restored.
  **`DROPPED`** matches the owner's default: read-only for 30 days, then none.
- These defaults are configuration, not code branches scattered through the
  app: one policy object is read by the course list, the material guard and the
  payment gate.

---

## 6. The advance wizard (change 5)

Reached from a batch (`/admin/batches/[id]` -> "Advance").

1. **Select the batch** (from the batch list, or a picker in the wizard).
2. **Member list, filterable.** Columns include status, current term (the
   student's own), subscription state, last login and carry-over courses. The
   **default filter is `ACTIVE` with no hold**, so the common case is one screen.
3. **Preview**, before any write:
   - counts: **will move**, **held back**, **left**, each with the reason;
   - the next `CurriculumTerm`'s offerings, with **last term's teachers
     pre-filled** and any **missing teacher flagged**;
   - unresolved carry-overs flagged as warnings (section 7);
   - a **per-student override** to move a normally-held student forward or to
     hold a normally-moving one, each captured in the snapshot.
4. **Confirm in one transaction.** The pointer moves, the movers' `termId`
   advances, the run is written `COMMITTED` with its snapshot. Nothing iterates
   outside the transaction.
5. **`PromotionRun` snapshot.** A JSON record of member ids, per-student outcome
   (moved / held / left) and the next-term offerings/teachers at preview time.
6. **Undo for 24 hours** (configurable): the pointer goes back, the movers'
   `termId` is restored, and the run becomes `UNDONE`. Undo is itself audited.
7. **`409` on a concurrent advance.** See the guarded update below.

```
model PromotionRun {
  id            String @id @default(cuid())
  batchId       String
  fromTermId    String
  toTermId      String?               // null = graduation
  status        PromotionStatus       // DRAFT, COMMITTED, UNDONE
  snapshot      Json                  // member ids + outcomes + next-term offerings/teachers at preview time
  expectedFromTermId String           // optimistic lock, must equal Batch.currentTermId
  actorId       String
  createdAt     DateTime @default(now())
  committedAt   DateTime?
  undoExpiresAt DateTime?
  undoneAt      DateTime?
  @@index([batchId, createdAt])
}
```

The advance is one guarded update:

```sql
UPDATE "Batch" SET "currentTermId" = :toTermId
WHERE id = :batchId AND "currentTermId" = :expectedFromTermId AND status <> 'GRADUATED';
-- affected rows 0 -> HTTP 409 "This batch was already advanced"
```

Then, in the same transaction, the movers' enrollments get the new `termId`, the
held/left members are left exactly as they were, and the `PromotionRun` is
written `COMMITTED`.

**Held-back students.** A student held at an earlier term keeps that `termId`,
keeps read-only access to that term's materials, and is shown to the registrar
as "at <old term>" rather than "moved". They can later be **moved into any batch
sitting at that term** (a repeat group, or the intake that is now at the same
term), which closes the old enrollment and opens a new one with
`previousEnrollmentId` set. This is the "repeater chooses" path from the audit.

**Graduation.** `toTermId = null` at the end of the ordered list: batch status
`GRADUATED`, the `ACTIVE` movers become `GRADUATED`, and read-only access
continues for `Department.graduatedAccessDays`.

---

## 7. Per-student course enrollment and carry-over (change 6)

A student's term content starts from the **batch offerings** (section 8): the
`CourseOffering` rows for `(course, batch, term)`. On top of that, the registrar
can adjust an individual student's course list:

```
model StudentCourseEnrollment {
  id           String @id @default(cuid())
  enrollmentId String
  courseId     String
  kind         CourseEnrollmentKind   // BATCH, CARRY_OVER, ELECTIVE, TRANSFER
  status       CourseEnrollmentStatus // ENROLLED, DROPPED
  reason       String?
  addedBy      String?
  createdAt    DateTime @default(now())
  @@unique([enrollmentId, courseId])
}
```

- **Add** a course the batch offerings do not include: a carry-over (a course
  failed earlier), an elective, or a transfer credit. **Drop** a course. Every
  add/drop requires a reason and writes an audit entry.
- **Unresolved carry-overs are a warning, never a block.** The advance preview
  lists any carry-over with no decision as "carry-over unresolved" and lets the
  registrar proceed; the design never refuses an advance because of one student's
  outstanding course.

Behaviour for a carried-over course:

| Artifact | Behaviour |
|---|---|
| Materials | Kept on the original offering; the student keeps **read-only** access. Nothing is copied to the new term. |
| Quizzes / attempts | Attempt history is **kept** (read-only). New attempts are allowed only when the course is in the current offering and the subscription is active. |
| Flashcards / reviews | Review history is **kept**; sets stay readable. |
| Progress records | **Kept** per (user, material); shown against the carried-over course as read-only progress. |

So: keep the history, read-only for carried-over content, never silently copy.

---

## 8. Offerings, teachers and materials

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

- Multiple teachers per offering (co-teaching/TA) and a different teacher per
  batch, so the same course in two batches is two offerings with two teaching
  sets — the audit's scenarios 3 and 6.
- `Course.teacherId` stays as the default/curriculum owner; the offering list is
  the authoritative teaching set.
- Materials attach to the offering: `Material.offeringId` (nullable, backfilled).
- Copy-forward: "copy last batch's materials" clones rows, setting
  `copiedFromMaterialId`, so edits never leak between batches.
- Sharing: `Material.shareWithLaterBatches Boolean @default(true)` and
  `Course.allowLaterBatchSharing Boolean @default(true)`. A teacher can hide one
  file; the course setting turns the whole "from earlier batches" section off.

---

## 9. Student visibility (per status)

Derived from the student's current `Enrollment` (batch + own term + status),
the access policy (section 5.2) and the subscription:

- **Current term**: offerings for the enrollment's `termId`, expanded.
- **Earlier terms**: collapsed "Previous semesters", read-only, shown when
  `Department.allowEarlierTerms` (default true) and the status policy allows it.
- **Earlier batches' shared materials** for the same course: read-only "From
  earlier batches" section, honouring `Material.shareWithLaterBatches` and
  `Course.allowLaterBatchSharing`.
- **Future terms**: hidden; never listed.
- **Held-back students** see the term they are actually at, not the batch's
  pointer.
- Quizzes, flashcards and progress records are kept for every prior term
  (read-only for content already opened).

This replaces the current contradiction where `findByStudent` lists every year
in the department (`apps/api/src/modules/courses/courses.service.ts:44-79`) but
`getFilePathForStudent` only allows the student's own `academicYearId`
(`apps/api/src/modules/materials/materials.service.ts:180-248`).

---

## 10. Roles: `REGISTRAR` and the status/payment boundary

### 10.1 Role + one capability map (not a policy engine)

Keep the `Role` enum (add `REGISTRAR`) and add a single
`common/access-control.ts`:

- `ADMIN_CLASS_ROLES = [ADMIN, SUPER_ADMIN, REGISTRAR]` for sign-in and the
  `/admin` gate.
- `PRIVILEGED_ROLES` unchanged (`[ADMIN, SUPER_ADMIN]`) for destructive/global
  powers. `REGISTRAR` is **not** in it.
- A `Capabilities` map and a `@RequiresCapability('academic.manage')` decorator
  used by the new academic routes; existing `@Roles(...)` routes stay as-is.

### 10.2 Boundaries (owner correction)

- **Only `REGISTRAR` and `ADMIN`/`SUPER_ADMIN` set statuses.** No support role
  ever gets registrar powers; support staff may read what support needs and
  nothing on the academic surface.
- **The registrar cannot touch payments.** No payment route, no bank account,
  no plans; the registrar can see placement and term data only.
- `REGISTRAR` is admin-class for sign-in (`apps/api/src/modules/auth/auth-policy.ts:261`)
  and for the audit trail (`apps/api/src/modules/audit/audit-action.util.ts:146`,
  `audit.interceptor.ts:193`), but not for content download or money.

### 10.3 Every `@Roles(...)` site and the registrar decision

| Area | Sites (file:line) | Registrar |
|---|---|---|
| Departments | `departments.controller.ts:32,48,57,66,75` | read yes, write no |
| AcademicYears | `academic-years.controller.ts:36,43,50` | read yes, write no |
| Semesters | `semesters.controller.ts:34,41,48` | read yes, write no |
| Courses | `courses.controller.ts:34,50,70,88` | read yes; create/edit/archive no |
| Courses (teacher edit) | `courses.controller.ts:77` | no |
| Materials admin | `materials.controller.ts:88,127,146,156,167` | no |
| Payments | `payments.controller.ts:86,104,111,118,127,137,144,281,289,321,356` | **never** |
| Payments reverse | `payments.controller.ts:307` (SUPER_ADMIN only) | no |
| Plans | `plans.controller.ts:32,45,52` | **never** |
| Users | `users.controller.ts:43,68,82,95,106,125,139` | read (placement picker) only; no role/delete; **status: yes for students in their department** |
| Users inactive sweep | `users.controller.ts:75` (SUPER_ADMIN) | no |
| Support admin | `admin-support.controller.ts:46` | no |
| Forum moderation | `forum.controller.ts:32,39` | no |
| Anatomy admin/review/public | `anatomy-*.controller.ts` | no |
| Audit logs | `audit.controller.ts:14` (SUPER_ADMIN) | no |
| New: Batches, Terms, Placements, Promotions, Enrollments | (new) | **yes** |

### 10.4 Auth/UX rules that must treat registrar as admin-class

- `apps/api/src/modules/auth/auth-policy.ts:261` `isAdminRole` -> include
  `REGISTRAR` (password-only, passwordless refusal).
- `apps/api/src/modules/auth/passwordless.service.ts:163,280` and
  `google-auth.service.ts` admin checks -> same help.
- `apps/web/src/lib/route-access.ts:21,33-53` `ADMIN_ROLES`/`homeFor`/`isAllowed`
  -> include `REGISTRAR`; `homeFor(REGISTRAR)` should be `/admin/batches`.
- `apps/api/src/common/constants/roles.ts:8-11` -> add `ADMIN_CLASS_ROLES` and
  `REGISTRAR`; keep `PRIVILEGED_ROLES` unchanged.
- `apps/api/src/modules/subscriptions/subscriptions.service.ts:ensureActiveForStudent`
  and `apps/api/src/common/guards/subscription.guard.ts` staff bypass -> add a
  shared `STAFF_ROLES` including `REGISTRAR` so an admin-class user is never
  bounced by a subscription check.
- `apps/api/src/modules/materials/materials.service.ts:208-218` privileged
  file-access list -> leave registrar out (no content download needed).
- `apps/web/src/app/(app)/admin/users/page.tsx` `creatableRoles` -> registrar
  cannot mint accounts.
- Admin navigation (`apps/web/src/components/layout/sidebar.tsx`,
  `mobile-nav.tsx`) -> show only Batches, Placements, Terms for the registrar.

Default registrar UI: `/admin/batches`, `/admin/placements`, `/admin/terms`.
No payments, users-management, plans, banks, moderation, anatomy, audit.

---

## 11. Change inventory: screens, endpoints and tests (change 8)

### 11.1 API

| File | Change |
|---|---|
| `apps/api/prisma/schema.prisma` | Add `Role.REGISTRAR` (`:12`); new enums `BatchStatus`, `EnrollmentStatus`, `CourseEnrollmentKind`, `PromotionStatus`; new models `CurriculumTerm`, `Batch`, `Enrollment`, `PromotionRun`, `CourseOffering`, `CourseOfferingTeacher`, `StudentCourseEnrollment`; columns on `Department` (`:569`), `AcademicYear.levelNumber` (`:582`), `Material` (`:631`). Raw SQL partial unique index on `Enrollment`. |
| `apps/api/prisma/seed.ts` | Seed courses and subscription plans (today the seed creates programmes/years/semesters only, `:92-131`); optionally seed one open demo batch. |
| `apps/api/src/modules/auth/dto/register.dto.ts` | Replace `academicYearId` (`:37`) with `semesterId` + `batchId`; keep `departmentId` (`:33`). |
| `apps/api/src/modules/auth/auth.service.ts` | `register` (`:113-157`): validate the batch is open and its current term matches year+semester; create a `PENDING_PLACEMENT` enrollment instead of writing `academicYearId`. |
| `apps/api/src/modules/auth/dto/passwordless.dto.ts`, `passwordless.service.ts` | Same signup change at `passwordless.dto.ts:110,114` and `passwordless.service.ts:567-709`. |
| `apps/api/src/modules/users/users.controller.ts` | `GET /users` add status filter (`:43`); `PATCH :id/assignment` (`:137`) becomes placement (batch+term) and restricted to `REGISTRAR`/admin; `PATCH :id/status` (`:123`) sets the four statuses. |
| `apps/api/src/modules/users/users.service.ts` | `create` (`:100-118`) stops writing `academicYearId` as authority; `findAll` (`:394-460`) add status/batch/term filters; `assignDepartment` (`:599-650`) and `validateDepartmentYear` (`:924-937`) become placement-by-batch-and-term; `changeStatus` sets enrollment status. |
| `apps/api/src/modules/academic-years/academic-years.service.ts` | `create` (`:38-54`) generates the semester skeleton; expose level list for the setup wizard. |
| `apps/api/src/modules/semesters/semesters.service.ts` | Term setup used by the wizard and `CurriculumTerm` seeding. |
| `apps/api/src/modules/courses/courses.service.ts` | `findByStudent` (`:44-79`) becomes enrollment/term derived; `findByTeacher` (`:81-96`) reads offerings; `create`/`update` keep teacher as default. |
| `apps/api/src/modules/courses/courses.controller.ts` | `my-year` (`:57`) -> `my-term`; role updates (`:34,50,70,88`). |
| `apps/api/src/modules/materials/materials.service.ts` | `findByCourse` (`:43-60`) filters by offering; `getFilePathForStudent` (`:180-248`) replaces the `academicYearId` check with enrollment/offering/status + access policy; carry-over read-only rules. |
| `apps/api/src/modules/materials/materials.controller.ts` | Role guard updates (`:88,127,146,156,167`). |
| `apps/api/src/modules/payments/payments.controller.ts` | Gate `submit`/`verify`/`chapa/initialize` (`:179,204,215`) with a `409` until the enrollment is `ACTIVE`. |
| `apps/api/src/modules/subscriptions/subscriptions.service.ts`, `apps/api/src/common/guards/subscription.guard.ts` | Staff-role bypass includes `REGISTRAR`; student entitlement is enrollment-derived. |
| `apps/api/src/modules/flashcards/*`, `quiz/*`, `progress/*` | Carry-over read rules (keep history, read-only). |
| `apps/api/src/common/constants/roles.ts` | Add `REGISTRAR`, `ADMIN_CLASS_ROLES`, `STAFF_ROLES` (`:8-11`). |
| `apps/api/src/common/access-control.ts` (new) | Capability map + `@RequiresCapability`. |
| `apps/api/src/modules/batches/*`, `enrollments/*`, `promotions/*`, `curriculum-terms/*`, `offerings/*` (new) | Batch CRUD/open/close and available-for-registration; placement; advance/undo; per-student courses; term editor; offering CRUD. |

### 11.2 Web

| File | Change |
|---|---|
| `apps/web/src/app/register/page.tsx` | Schema (`:16-30`) and submit (`:166-186`) change from department+year to department -> year -> semester -> batch; loading (`:144-164`) uses the new endpoints. |
| `apps/web/src/lib/route-access.ts` | `ADMIN_ROLES` (`:21`) and `homeFor`/`isAllowed` (`:33-53`) include `REGISTRAR`. |
| `apps/web/src/app/(app)/admin/page.tsx` | Nav tiles per role. |
| `apps/web/src/app/(app)/admin/batches/*` (new) | Batch list, detail, roster, the advance wizard, undo, past runs. |
| `apps/web/src/app/(app)/admin/placements/*` (new) | The `PENDING_PLACEMENT` queue; confirm/correct/reject. |
| `apps/web/src/app/(app)/admin/courses/page.tsx` | Add the setup wizard path (department/year/semester/course) and offering/teacher editing; the drill-down (`:26,89-176,204-226`) is retained. |
| `apps/web/src/app/(app)/admin/users/page.tsx` | Status controls, placement, `creatableRoles`, status/batch filters. |
| `apps/web/src/app/(app)/admin/plans/page.tsx` | Wizard step: seed/create plans. |
| `apps/web/src/app/(app)/admin/payments/page.tsx` | Per-batch enrolment/payment export (slice 5); no registrar access. |
| `apps/web/src/app/(app)/courses/page.tsx`, `apps/web/src/app/(app)/courses/[id]/page.tsx` | Render the current term, earlier terms and prior-batch sections per status. |
| `apps/web/src/app/(app)/teacher/courses/page.tsx` | Offerings and roster (slice 4). |
| `apps/web/src/app/(app)/teacher/analytics/page.tsx` | Batch roster and progress (slice 4/5; today a placeholder, `:18-20`). |
| `apps/web/src/components/layout/sidebar.tsx`, `mobile-nav.tsx` | Registrar navigation. |
| `apps/web/src/types/*` | `Batch`, `Enrollment`, `CurriculumTerm`, `CourseOffering`, `StudentCourseEnrollment`, status enums. |

### 11.3 Tests to change

| File | Change |
|---|---|
| `apps/web/e2e-unit/route-access.spec.ts` | Registrar allowed/denied paths, `homeFor('REGISTRAR')`. |
| `apps/api/src/modules/auth/auth.service.spec.ts` (`:79-138`), `auth-policy.spec.ts` (`:144-148`) | New register payload; registrar is admin-class. |
| `apps/api/src/modules/auth/passwordless.service.spec.ts` (`:26-47`) | Same signup change. |
| `apps/api/src/modules/audit/audit-action.util.spec.ts` (`:10-13`) | Registrar audited as admin. |
| `apps/api/src/common/guards/roles.guard.spec.ts`, `subscription.guard.spec.ts` | Role matrix. |
| `apps/api/src/modules/subscriptions/subscriptions.service.spec.ts` | Enrollment-derived entitlement; registrar bypass. |
| `apps/api/src/modules/users/users.service.spec.ts` | Placement and status changes. |
| `apps/web/e2e/auth.spec.ts` | Register flow department -> year -> semester -> batch. |
| `apps/api/src/modules/payments/*` | Payment blocked until `ACTIVE` placement. |
| **New**: `apps/api/src/modules/promotions/promotions.race.spec.ts`, `visibility.matrix.spec.ts`, `held-back.spec.ts`, `apps/api/prisma/backfill.verify.spec.ts` | Advance/undo races, visibility per status, held-back, backfill verification (section 14). |

---

## 12. Additive migration and backfill (`ACADEMIC_BATCHES_ENABLED`, default false)

One Prisma migration, no drops and no renames. Existing NOT NULL columns stay
nullable or defaulted; forward-only per the repo's migration style. Feature-flag
reads mean zero behaviour change on deploy.

1. **CurriculumTerm**: one per existing `AcademicYear` + `Semester`, sequenced
   by level then semester; marked `isLocked` (already used).
2. **Batch**: one synthetic legacy batch per `(department, study level)`, `code`
   `LEGACY-<level>`, `collegeCode` null, `displayName` `Legacy <dept> <Year>`,
   `currentTermId` = the first term of that level, status `ACTIVE`,
   `isOpen = false`, `autoConfirm = false`.
3. **Enrollment**: one `ACTIVE` row per existing student mapping
   `(User.departmentId, User.academicYearId)` to the legacy batch, with
   `termId` = the student's current level term and `endedAt` null.
4. **CourseOffering**: one per existing `Course`, batch = legacy batch for the
   course's level, term = the matching `CurriculumTerm`; copy `isPublished`.
5. **CourseOfferingTeacher**: from `Course.teacherId`.
6. **Material.offeringId**: the offering created for its course.
7. **Dry-run report**: counts per department, students without a department,
   students with a year but no matching term, courses without a semester, terms
   already locked — emitted as a JSON artifact before the flag is enabled. The
   flag stays off until the report matches the live invariants.

Until the flag is on, every existing code path runs unchanged and the new tables
are inert.

---

## 13. Delivery slices

1. **Schema, backfill and setup wizard** for departments, years, semesters,
   courses and plans. Migration + backfill script + dry-run + the wizard that
   makes first-time setup realistic (the audit's scenario 1). Flag off.
2. **Admin UI + `REGISTRAR`.** Role, admin-class rules, capability map, batch
   list/detail and open/close, placements queue and the `/admin/terms` editor;
   sidebar. Flag off.
3. **Student side and visibility.** Department -> year -> semester -> batch
   registration, the placement-waiting page, the payment gate, current/earlier
   term rendering and the per-status access policy. Flag on in staging.
4. **Offerings, teachers, materials, copy-forward.** Offering CRUD, co-teaching,
   `CourseOfferingTeacher`, per-material and per-course sharing, copy-forward,
   and the per-student course enrollment (carry-over, drop).
5. **Roster import, reports, graduation.** CSV import (auto-match and
   auto-activate), per-batch payments and enrolment export, graduation access
   window and the graduated read-only state.

The advance wizard and `PromotionRun` land in slice 2 for the admin path, with
the full preview/undo/race tests in slice 3.

---

## 14. Test matrix

- **Advance/undo races:** two concurrent advances -> exactly one commits, the
  second `409`; undo inside/outside the 24h window; undo restores only the
  enrollments this run moved and reopens only the rows it closed.
- **Held-back students:** a `NOT_ELIGIBLE` student keeps the old `termId` and
  its materials after an advance; can later be moved into any batch sitting at
  that term; the preview lists them with their reason.
- **Visibility matrix per status:** for each of `ACTIVE`, `INACTIVE`,
  `NOT_ELIGIBLE`, `DROPPED`, `GRADUATED`, `PENDING_PLACEMENT`, assert current
  term, earlier terms, pay and window exactly as section 5.2; earlier terms
  shown/hidden per `allowEarlierTerms`; future never shown; earlier-batch
  materials honoured per file/course flag.
- **Role matrix:** a table test over every `@Roles` site asserting `REGISTRAR`
  allowed/denied; auth rules (password-only, admin-login, route-access,
  subscription bypass); registrar denied on every payments/plans route.
- **Placement and gating:** registration shows only matching open batches; a
  student cannot create a payment while `PENDING_PLACEMENT`; can pay after
  `ACTIVE`; auto-confirm and roster match both activate.
- **Carry-over:** unresolved carry-over warns but does not block an advance;
  materials/quizzes/flashcards/progress behave per the table in section 7.
- **Backfill verification:** per-department counts equal current students; no
  student without an enrollment; every course has one offering; foreign-key
  integrity; dry-run output stable.
- **Regression:** existing API jest + e2e and web unit stay green with the flag
  off.

---

## 15. Rollout and rollback

- Deploy the migration (inert), run the backfill dry-run on staging, compare,
  then seed the new tables; enable `ACADEMIC_BATCHES_ENABLED` in staging, run the
  full gate matrix and the Playwright lifecycle through the flag; enable in
  production per environment.
- Rollback: turn the flag off — the old `departmentId`/`academicYearId` paths
  still work and no data was destroyed. The new tables are dropped only in a
  later, separate cleanup migration once the flag has run clean for a semester.

---

## 16. Open questions

1. Does the college have a **student roster with ID numbers**? If yes, placement
   becomes a match; if no, registrar confirmation (or `autoConfirm`) is the only
   path.
2. **Auto-confirm policy:** which batches may set `autoConfirm = true`, and what
   checks must a self-registration pass before it is placed without a registrar?
3. **INACTIVE and NOT_ELIGIBLE access defaults.** This design keeps read-only
   access for both (section 5.2). Does the college want to cut `INACTIVE` off
   earlier, or cap `NOT_ELIGIBLE` at the held term only?
4. **Carry-over quizzes.** Should a carried-over student be allowed new attempts
   on a course that is no longer in the current offering, or is read-only
   history enough?
5. **Two batches at one term.** If two open batches sit at the same
   year+semester, should the student choose, or should it be yes/no (registrar
   assigns)? The design shows both.
6. **Years per department** and whether Medicine includes an internship year
   (often six years) — it only affects the generated term list.
7. **Batch noun and defaults.** Is `Department.batchNoun` enough, or does the
   college want a fixed global word? Suggested `code` default `{intakeYear}-A`.
8. **Roster CSV format** for slice 5 (columns, encoding, who may upload, whether
   a match always activates or only queues).
9. **Calendar year for the existing students** during backfill (e.g. 2025/26).
10. Whether `REGISTRAR` should also see **support tickets** (design default: no,
    add a capability later).
11. Staging details still outstanding (VPS, domain, deployer, Resend, Chapa).
