-- Material-level published state, additive only.
--
-- A material can now be hidden from students independently of its course.
-- Default true keeps every existing material visible, so this migration is a
-- no-op for existing data. The material list and the file-download guard both
-- filter on this column (see courses/course-visibility.ts).
ALTER TABLE "Material" ADD COLUMN "isPublished" BOOLEAN NOT NULL DEFAULT true;
