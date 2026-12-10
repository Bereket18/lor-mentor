-- Academic structure, second additive migration: integrity the first migration
-- could not express (design sections 3.3, 6 and 12).
--
-- Additive except for ONE index swap: the previous `(departmentId, sequence)`
-- index was non-unique, and term order must be unique per department. The swap
-- drops only that redundant index and recreates it unique; no row is touched.
-- No table drop, no column drop, no data UPDATE/DELETE.
--
-- New tables are empty on deploy, so every CHECK below passes immediately.

-- ── Foreign keys the ledger points at ────────────────────────────────
-- A promotion run is referenced by the rows it opened; RESTRICT keeps a run
-- from vanishing while the ledger still points at it.
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_promotionRunId_fkey"
  FOREIGN KEY ("promotionRunId") REFERENCES "PromotionRun"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- The repeat/transfer/reinstate chain. SET NULL so pruning a predecessor never
-- deletes the surviving row.
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_previousEnrollmentId_fkey"
  FOREIGN KEY ("previousEnrollmentId") REFERENCES "Enrollment"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- Copy-forward provenance.
ALTER TABLE "CourseOffering" ADD CONSTRAINT "CourseOffering_copiedFromOfferingId_fkey"
  FOREIGN KEY ("copiedFromOfferingId") REFERENCES "CourseOffering"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Material" ADD CONSTRAINT "Material_copiedFromMaterialId_fkey"
  FOREIGN KEY ("copiedFromMaterialId") REFERENCES "Material"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- ── CHECK constraints on dates and small ranges ─────────────────────
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_valid_range_check"
  CHECK ("validTo" IS NULL OR "validTo" >= "validFrom");

ALTER TABLE "PromotionRun" ADD CONSTRAINT "PromotionRun_undo_after_commit_check"
  CHECK ("undoExpiresAt" IS NULL OR "committedAt" IS NULL OR "undoExpiresAt" >= "committedAt");

ALTER TABLE "CurriculumTerm" ADD CONSTRAINT "CurriculumTerm_level_check"
  CHECK ("level" >= 1);

ALTER TABLE "CurriculumTerm" ADD CONSTRAINT "CurriculumTerm_semester_number_check"
  CHECK ("semesterNumber" >= 1);

ALTER TABLE "Department" ADD CONSTRAINT "Department_graduated_access_days_check"
  CHECK ("graduatedAccessDays" >= 0);

-- A sane intake window; the exact range is a display guard, not a policy.
ALTER TABLE "Batch" ADD CONSTRAINT "Batch_intake_year_check"
  CHECK ("intakeYear" >= 1900 AND "intakeYear" <= 2100);

-- ── Unique term order per department ────────────────────────────────
-- The original index was non-unique. Replace it in place; there is no data
-- migration and no column change. If term reordering is ever added, re-sequence
-- inside a transaction (the service already locks a used term).
DROP INDEX "CurriculumTerm_departmentId_sequence_idx";
CREATE UNIQUE INDEX "CurriculumTerm_departmentId_sequence_key"
  ON "CurriculumTerm"("departmentId", "sequence");

-- ── Hottest query: the current roster of a batch at a term ──────────
-- Partial so it indexes only the live rows, not the whole history.
CREATE INDEX "Enrollment_current_members_idx"
  ON "Enrollment"("batchId", "termId", "status")
  WHERE "validTo" IS NULL;
