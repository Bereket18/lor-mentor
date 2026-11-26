-- Persist whether this profile grant follows legacy password recovery.
ALTER TABLE "EnrollmentGrant"
ADD COLUMN "legacyPasswordRecovery" BOOLEAN NOT NULL DEFAULT false;
