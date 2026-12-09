# College lifecycle walkthrough audit

**Scope:** the whole platform measured against how a medical college actually runs
across several years - setup, intakes, teaching, progression, leaving.
**Head:** `origin/main` = `d94c76b` (read-only; no code, no commits, no migrations).
**Date:** 2026-12-07.
**Method:** walk 19 real college scenarios against the code, verdict each
SUPPORTED / PARTIAL / MISSING / UNSAFE, with `file:line` evidence. "Not found"
means a repository-wide search for the concept returned nothing.

---

## Summary

| # | Scenario | Verdict |
|---|---|---|
| 1 | First-time setup: department, years, semesters, courses, teachers | PARTIAL |
| 2 | Batch registration: is this person a real student, which dept/batch? | UNSAFE |
| 3 | Same course, different teacher for another batch | MISSING |
| 4 | What a subscription unlocks | UNSAFE |
| 5 | Semester 1 -> semester 2 transition | MISSING |
| 6 | Two batches, same courses, different teachers and materials | MISSING |
| 7 | Repeat / transfer / defer / withdraw / graduate | MISSING |
| 8 | Teacher leaves or is replaced mid-term | PARTIAL |
| 9 | Teacher sees only their batch's students and progress | MISSING |
| 10 | Payments and enrolment report per batch | MISSING |
| 11 | Import 200 students and 20 teachers | MISSING |
| 12 | Account sharing: concurrent sessions / device limits | UNSAFE |
| 13 | AI tutor cost control and accuracy guardrails | UNSAFE |
| 14 | Announcements and forum scoping | PARTIAL |
| 15 | Support-only helper role | MISSING |
| 16 | Department head scoped to their department | MISSING |
| 17 | Day-one admin; only super admin leaves | PARTIAL |
| 18 | Slow mobile: model/PDF payloads | PARTIAL |
| 19 | Student data deletion / export | MISSING |

The root cause behind 3, 5, 6, 7 and most of 4 is the same: `AcademicYear` is a
**study level** ("Year 1".."Year 5"), not a calendar year or a cohort, and there
is no term instance, no batch, and no enrollment ledger.

---

## Scenario detail

### 1. First-time setup - PARTIAL
Supported: the admin Courses screen drills Department -> Year -> Semester ->
Course -> Materials and creates each level (`apps/web/src/app/(app)/admin/courses/page.tsx:26,89-176,204-226`),
including assigning a teacher at course creation
(`apps/web/src/app/(app)/admin/courses/page.tsx:223,243-249`). Course create
accepts `teacherId` (`apps/api/src/modules/courses/courses.service.ts:create`).

Missing:
- The seed creates programmes, years and 2 semesters per year
  (`apps/api/prisma/seed.ts:92-131`) but **no courses and no subscription
  plans** (search for `course.create`/`plan.create` in the seed returns nothing).
- `AcademicYearsService.create` inserts only the year
  (`apps/api/src/modules/academic-years/academic-years.service.ts:create`); it
  does **not** generate semesters. A year created through the UI has zero
  semesters until an admin adds them one by one.
- No bulk create anywhere (see scenario 11).

Experience: ~6 programmes x 5 years x 2 semesters x ~6 courses means hundreds of
hand-created rows before the college can teach; and a new year silently arrives
with no semesters.

### 2. Batch registration - UNSAFE
`register/page.tsx:21-22` requires the applicant to pick their own `departmentId`
and `academicYearId`; the API DTO requires both
(`apps/api/src/modules/auth/dto/register.dto.ts`, `IsString` on both fields).
Email verification only proves control of an inbox. There is no student-ID or
roster concept anywhere (search `roster|matric|studentId` finds only module
imports). Google sign-in follows the same path.

Experience: anyone with an email can register as "Doctor of Medicine, Year 3",
pay, and get that department's whole library; a genuine first-year can claim
Year 5. Nothing maps a registrant to an intake or batch.

### 3. Same course, different teacher for another batch - MISSING
`Course.teacherId` is a single nullable FK
(`apps/api/prisma/schema.prisma:606-628`). `TEACHER-COURSE-RELATIONSHIPS.md` §1
and §5 confirm one teacher per course and no co-teaching. A course belongs to a
`Semester` (a curriculum slot), not to a term or batch, so the same course in a
second batch must be a second `Course` row. Teacher visibility is ownership only
(`apps/api/src/modules/courses/courses.service.ts:findByTeacher`).

Experience: two intakes of the same course with different lecturers means
duplicating the course and all its content.

### 4. What a subscription unlocks - UNSAFE
`Subscription` is one row per user keyed to a plan with a month duration
(`apps/api/prisma/schema.prisma:413-427`); active = status ACTIVE and `endDate`
in the future (`apps/api/src/modules/subscriptions/subscriptions.service.ts:getForUser`).
Staff bypass the check
(`apps/api/src/modules/subscriptions/subscriptions.service.ts:ensureActiveForStudent`).

Gated server-side: material file download
(`apps/api/src/modules/materials/materials.service.ts:220-231`), quiz
get/submit and flashcard set/review
(`apps/api/src/modules/flashcards/flashcards.controller.ts:35,43`), AI status.
Not gated server-side:
- Course list returns **every published course in the whole department, all
  years** (`apps/api/src/modules/courses/courses.service.ts:44-84`).
- `GET /courses/:id` is fully public
  (`apps/api/src/modules/courses/courses.controller.ts:63-66`).
- `GET /materials?courseId=` needs only a JWT and applies no
  published/archived filter (`apps/api/src/modules/materials/materials.controller.ts:56-59`,
  `apps/api/src/modules/materials/materials.service.ts:43-52`).

Contradiction: the list offers all years, but the file guard permits only the
student's own `academicYearId`
(`apps/api/src/modules/materials/materials.service.ts:203-218`), so clicking a
Year 2 item as a Year 1 student returns 403.

Experience: a subscription reads as "everything in the department"; unpaid users
still see all course and material titles; the list and the download disagree.

### 5. Semester 1 -> semester 2 - MISSING
`Semester` has no dates and no status
(`apps/api/prisma/schema.prisma:594-603`); there is no "active term". A new
semester's courses are simply more rows, and the student list is all years, so
both semesters are visible from day one. Nothing closes S1, nothing moves
students, nothing notifies them.

Experience: there is no notion of "where is this cohort right now".

### 6. Two batches, same courses, different teachers and materials - MISSING
Follows from 3: one `Course` row cannot carry two teachers or two material sets,
and there is no clone/copy feature (`copy|clone|duplicate` in courses,
materials, quiz returns nothing). Materials also live on the course
(`apps/api/prisma/schema.prisma:631-649`), so they are shared mutable rows.

Experience: either all batches share one content set, or the college re-uploads
everything per batch by hand.

### 7. Repeat / transfer / defer / withdraw / graduate - MISSING
`User` carries only `isActive` (`apps/api/prisma/schema.prisma:166`); the status
endpoint toggles active/inactive (`apps/api/src/modules/users/users.controller.ts:123`).
`PATCH /users/:id/assignment` overwrites `departmentId`/`academicYearId`
(`apps/api/src/modules/users/users.controller.ts:137`,
`users.service.ts:assignDepartment`). That change is audited
(`audit-action.util.ts:87 'Users.assignDepartment'`), but it is a single
mutation - there is no enrollment row, so there is no queryable history, no
"previous batch", no reason field. No graduation, withdrawal, suspension or
deferral exists, and with no batch there is nowhere to move a repeater.

Experience: a repeat leaves no record; a leaver is just "inactive"; the college
cannot state who is in which intake.

### 8. Teacher leaves or is replaced - PARTIAL
Reassign/unassign a course works
(`apps/api/src/modules/courses/courses.service.ts:update`, admin Courses UI).
Deleting a teacher detaches their courses
(`TEACHER-COURSE-RELATIONSHIPS.md` §1; `users.service.ts` cascade sets
`teacherId = null`). But `Material.uploadedBy` and `Quiz.createdBy` are plain
strings with no relation (`apps/api/prisma/schema.prisma:640,721`); the cascade
does not touch them, so authorship dangles and the UI resolves the uploader to
`null` (`materials.service.ts:withUploaderNames` -> `?? null`). Open support
tickets assigned to that teacher are not reassigned.

Experience: live-course reassignment is fine; a departing teacher's content
loses attribution and their tickets can be orphaned.

### 9. Teacher sees their batch's students and progress - MISSING
`GET /courses/mine` returns owned courses
(`apps/api/src/modules/courses/courses.controller.ts:40-45`). There is no
teacher-facing roster or progress endpoint: progress is `me` only
(`apps/api/src/modules/progress/progress.controller.ts`), quiz attempts are
`attempts/me` only (`apps/api/src/modules/quiz/quiz.controller.ts`). The
Analytics screen is a placeholder: "Analytics coming in Sprint 5"
(`apps/web/src/app/(app)/teacher/analytics/page.tsx:18-20`).

Experience: a teacher can publish material but cannot see who is enrolled or how
they are doing.

### 10. Payments / enrolment report per batch - MISSING
No CSV/Excel/attachment export exists anywhere (search
`csv|xlsx|res.attachment|text/csv` returns nothing). The admin payments screen
lists rows with no export (`apps/web/src/app/(app)/admin/payments/page.tsx`).
Enrolment is not a concept, so a per-batch report is impossible.

Experience: the accountant reconciles from the screen or a manual database query.

### 11. Import 200 students and 20 teachers - MISSING
No CSV import or bulk create; only one-at-a-time register and
`POST /users/create-staff`. No spreadsheet parser dependency.

Experience: 220 accounts entered by hand.

### 12. Account sharing / concurrent sessions - UNSAFE
Refresh tokens are stateless JWTs with rotation and a denylist, bound to
`User.sessionVersion` (`apps/api/src/modules/auth/auth.service.ts:450-554`).
There is no device cap, no concurrent-session limit, and no "signed-in devices"
view; a single password works on unlimited devices until changed.

Experience: one paid account can be passed around a whole cohort.

### 13. AI tutor cost and accuracy - UNSAFE
`/tutor/chat` is throttled per user at 20/min
(`apps/api/src/modules/tutor/tutor.controller.ts`: `@Throttle({ limit: 20, ttl: 60000 })`).
That is up to ~28,800 calls/day from one account; there is no daily/token budget.
`GEMINI_API_KEY` is read with a non-null assertion
(`apps/api/src/modules/ai/gemini.service.ts:81`) and is **not** validated in
`apps/api/src/config/env.validation.ts` (search `GEMINI` finds nothing there), so
a missing/invalid key fails at request time rather than at boot. The only AI
disclaimer is in the anatomy viewer
(`apps/web/src/components/anatomy/anatomy-ai-disclaimer.tsx`); the AI tutor has
no disclaimer and no "this answer is wrong" feedback (search `disclaimer` finds
no tutor match).

Experience: one runaway account can run up the bill; a wrong medical answer is
presented with no warning and no report path.

### 14. Announcements and forum scoping - PARTIAL
`Announcement` and the `NEW_ANNOUNCEMENT` notification type exist
(`apps/api/prisma/schema.prisma:875`, NotificationType enum) but **no API or UI
uses them** (search `announcement` finds only a comment in `skeleton.tsx`). The
forum is per course only (`apps/api/src/modules/forum/forum.service.ts:29-43`,
section type `'COURSE'`); there is no general or per-batch forum.

Experience: the college cannot broadcast to a batch; the forum does not mix
cohorts except where they share a course.

### 15. Support-only helper role - MISSING
Support admin routes require `ADMIN`/`SUPER_ADMIN`
(`apps/api/src/modules/support/admin-support.controller.ts`), and the same
`ADMIN`/`SUPER_ADMIN` can approve and reject money
(`apps/api/src/modules/payments/payments.controller.ts:279-289`). There is no
capability for "answer tickets but not touch payments".

Experience: every helper you hire can approve payments.

### 16. Department head scoped to their department - MISSING
Admin endpoints are global. `GET /users` accepts a `departmentId` filter
(`apps/api/src/modules/users/users.service.ts:list`) but it is a filter the admin
chooses, not a limit enforced by the actor's role. No department-level role or
claim exists.

Experience: no delegation without handing over the whole console.

### 17. Day-one admin; only super admin leaves - PARTIAL
The seed bootstraps a `SUPER_ADMIN` from `SUPER_ADMIN_EMAIL`/`SUPER_ADMIN_PASSWORD`
(`apps/api/prisma/seed.ts`). Admins cannot mint admins/super-admins from the UI
(`apps/web/src/app/(app)/admin/users/page.tsx` `creatableRoles`); only a super
admin can promote. Deleting the last super admin is blocked
(`apps/api/src/modules/users/users.service.ts:949+`). Recovery if the only super
admin leaves is the break-glass env seed plus reseeding, which needs server/env
access.

Experience: recoverable, but only with infrastructure access - and there is no
in-app "promote a second super admin before you leave".

### 18. Slow mobile: model and PDF payloads - PARTIAL
Anatomy `.glb` models are 1.2-3.6 MB each
(`apps/web/public/models/anatomy/*.glb`; largest `digestive-lower.v1.glb`
3.6 MB, `respiratory.v1.glb` 2.7 MB) and three.js plus `pdfjs-dist` ship in the
bundle (`apps/web/package.json`). No compressed/Draco variant is visible by name
and no low-bandwidth mode exists.

Experience: a single anatomy lesson can pull several MB on first load over 3G.

### 19. Data deletion / export - MISSING
There is no self-service deletion or export endpoint (search
`delete.*account|data export|gdpr` finds only admin delete). `DELETE /users/:id`
refuses any account with payment or subscription history
(`apps/api/src/modules/users/users.service.ts:986`), so a paying student's data
cannot be erased through the product - the documented answer is "deactivate".

Experience: a deletion request from an alumnus with payments cannot be honoured
without manual DBA work, and there is no export at all.

---

## What `TEACHER-COURSE-RELATIONSHIPS.md` still says (still true today)

- One teacher per course, no co-teaching (`Course.teacherId` single FK).
- Teacher course visibility is ownership (`teacherId = user.id`), not department.
- Deleting a teacher detaches courses (`teacherId = null`); courses are never
  deleted with the teacher.
- No bulk assignment screen.
- Assignment at account creation is race-safe and transactional.

None of this changed with the payments/scheduled-jobs or cheki-smoke merges.

---

## Prioritised gaps

### BLOCKER before launch
- **No batch/cohort, no term instance, no enrollment ledger** (scenarios 1,3,5,6,7). Everything about intakes, promotion and repeaters depends on it.
- **Anyone can self-register as a student of any department/year** (2). Add roster/placement verification before payment.
- **Subscription entitlement is undefined** (4). Decide and enforce "enrollment + what exactly" and fix the list/download contradiction.
- **Account sharing** (12). Device/session limits, or accept the revenue leak.
- **AI cost and accuracy** (13). Validate the key at boot, add a daily budget, add a disclaimer and a report path.
- **Support-only role** (15). At minimum a capability split so a helper cannot approve money.

### FIRST SEMESTER
- Teacher roster and class progress (9).
- Payments/enrolment export per batch (10).
- Bulk CSV import (11).
- Announcements actually wired, and forum scoping (14).
- Teacher departure: ownership transfer and attribution (8).
- Department-scoped admin (16) and a second super admin path (17).
- Mobile payload reduction / low-bandwidth mode (18).

### LATER
- Data deletion/export process (19), subject to the college's data-protection review.
- Full grading/credits/transcripts if progression must be automatic.

---

## Appendix - primary files read
`apps/api/prisma/schema.prisma`, `apps/api/prisma/seed.ts`,
`apps/api/src/modules/{courses,materials,users,subscriptions,progress,quiz,flashcards,tutor,ai,forum,payments,support,auth,audit,academic-years}`,
`apps/api/src/config/env.validation.ts`, `apps/api/src/common/{guards,constants}`,
`apps/web/src/app/(app)/admin/{courses,users,payments}`, `teacher/{courses,analytics}`,
`apps/web/src/lib/route-access.ts`, `apps/web/src/app/register/page.tsx`,
`apps/web/src/components/subscription/subscription-guard.tsx`,
`.gitlab-ci.yml`, `docs/audit/TEACHER-COURSE-RELATIONSHIPS.md`.
