-- Read-only academic consistency check.
--
-- Run after a migration, after seeding, or before an advance/report:
--   psql "$DATABASE_URL" -f apps/api/scripts/academic-consistency-check.sql
--
-- Returns one row per violation: check_name, subject_id, detail.
-- An empty result means the ledger and its derived copies agree.
-- This script writes nothing and must stay that way.
--
-- Cross-table rules (a CHECK constraint cannot express a join):
--   1. an enrollment's batch department equals its term department;
--   2. a batch's current term is in the batch department;
--   3. a current enrollment's student department is the batch department;
--   4. a current enrollment's student academic year is the term's year;
--   5. a student has at most one current (validTo IS NULL) row;
--   6. an open course row on a closed row was carried to the current row.

SELECT
  'enrollment_department_mismatch' AS check_name,
  e.id AS subject_id,
  'batch dept ' || b."departmentId" || ' <> term dept ' || t."departmentId" AS detail
FROM "Enrollment" e
JOIN "Batch" b ON b.id = e."batchId"
JOIN "CurriculumTerm" t ON t.id = e."termId"
WHERE b."departmentId" <> t."departmentId"

UNION ALL

SELECT
  'batch_current_term_department_mismatch',
  b.id,
  'current term dept ' || ct."departmentId" || ' <> batch dept ' || b."departmentId"
FROM "Batch" b
JOIN "CurriculumTerm" ct ON ct.id = b."currentTermId"
WHERE ct."departmentId" <> b."departmentId"

UNION ALL

SELECT
  'student_department_mismatch',
  e.id,
  'student dept ' || COALESCE(u."departmentId", '<null>') || ' <> batch dept ' || b."departmentId"
FROM "Enrollment" e
JOIN "Batch" b ON b.id = e."batchId"
JOIN "User" u ON u.id = e."studentId"
WHERE e."validTo" IS NULL
  AND (u."departmentId" IS NULL OR u."departmentId" <> b."departmentId")

UNION ALL

SELECT
  'student_academic_year_mismatch',
  e.id,
  'student year ' || COALESCE(u."academicYearId", '<null>') || ' <> term year ' || COALESCE(s."academicYearId", '<null>')
FROM "Enrollment" e
JOIN "CurriculumTerm" t ON t.id = e."termId"
JOIN "Semester" s ON s.id = t."semesterId"
JOIN "User" u ON u.id = e."studentId"
WHERE e."validTo" IS NULL
  AND (u."academicYearId" IS NULL OR u."academicYearId" <> s."academicYearId")

UNION ALL

SELECT
  'multiple_current_enrollments',
  e."studentId",
  'student has ' || COUNT(*) || ' current rows'
FROM "Enrollment" e
WHERE e."validTo" IS NULL
GROUP BY e."studentId"
HAVING COUNT(*) > 1

UNION ALL

-- A course row is a decision for the student's CURRENT term content. When a
-- ledger row closes because the student continued (promotion, move, status
-- change), every open course row on it must have been carried to the current
-- row - as ENROLLED (still taking it) or DROPPED (the registrar decided).
-- Rows belonging to a student with no current row (graduated/left) are final
-- history and are not flagged.
SELECT
  'open_course_row_not_carried',
  sce.id,
  'course ' || sce."courseId" || ' on closed row ' || e.id || ' has no row on the current enrollment'
FROM "StudentCourseEnrollment" sce
JOIN "Enrollment" e ON e.id = sce."enrollmentId"
WHERE sce.status = 'ENROLLED'
  AND e."validTo" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "Enrollment" cur
    WHERE cur."studentId" = e."studentId" AND cur."validTo" IS NULL
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "Enrollment" cur
    JOIN "StudentCourseEnrollment" x ON x."enrollmentId" = cur.id
    WHERE cur."studentId" = e."studentId"
      AND cur."validTo" IS NULL
      AND x."courseId" = sce."courseId"
  );
