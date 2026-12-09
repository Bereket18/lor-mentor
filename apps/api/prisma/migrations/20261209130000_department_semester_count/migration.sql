-- How many semesters each academic year of a programme has, additive only.
--
-- Creating an academic year now provisions this many semesters
-- (Semester 1..N). Default 2 matches every existing programme and row, so this
-- migration is a no-op for existing data; the one-off
-- backfill-year-semesters script can fill in years that already have none.
ALTER TABLE "Department" ADD COLUMN "semesterCount" INTEGER NOT NULL DEFAULT 2;
