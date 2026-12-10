-- Academic structure: batches, student placement and the enrollment ledger.
--
-- ADDITIVE ONLY. No DROP, no RENAME, no production backfill. Every new table is
-- empty on deploy and every new column is nullable or defaulted, so nothing
-- changes until the setup wizard is used and ACADEMIC_BATCHES_ENABLED is turned
-- on. The curriculum wrapper (CurriculumTerm) wraps the existing Semester, so
-- every existing Course keeps its semesterId and its content does not move.
--
-- The one constraint Prisma cannot express - the partial unique index that
-- allows a student at most one CURRENT (validTo IS NULL) enrollment row - is
-- appended at the end. See docs/design/academic-structure.md sections 3, 6, 12.
--
-- Generated with:
--   npx prisma migrate diff --from-config-datasource \
--     --to-schema apps/api/prisma/schema.prisma --script
-- against a database migrated to 20261209130000_department_semester_count.

-- CreateEnum
CREATE TYPE "BatchStatus" AS ENUM ('PLANNED', 'ACTIVE', 'GRADUATED', 'SUSPENDED', 'CLOSED');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('PENDING_PLACEMENT', 'ACTIVE', 'INACTIVE', 'DROPPED', 'NOT_ELIGIBLE', 'GRADUATED');

-- CreateEnum
CREATE TYPE "CourseEnrollmentKind" AS ENUM ('BATCH', 'CARRY_OVER', 'ELECTIVE', 'TRANSFER');

-- CreateEnum
CREATE TYPE "CourseEnrollmentStatus" AS ENUM ('ENROLLED', 'DROPPED');

-- CreateEnum
CREATE TYPE "PromotionStatus" AS ENUM ('DRAFT', 'COMMITTED', 'UNDONE', 'UNDONE_PARTIAL');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'REGISTRAR';

-- AlterTable
ALTER TABLE "AcademicYear" ADD COLUMN     "levelNumber" INTEGER;

-- AlterTable
ALTER TABLE "Course" ADD COLUMN     "allowLaterBatchSharing" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Department" ADD COLUMN     "accessPolicy" JSONB,
ADD COLUMN     "allowEarlierTerms" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "batchNoun" TEXT NOT NULL DEFAULT 'batch',
ADD COLUMN     "graduatedAccessDays" INTEGER NOT NULL DEFAULT 30,
ADD COLUMN     "studentMayChooseBatch" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Material" ADD COLUMN     "copiedFromMaterialId" TEXT,
ADD COLUMN     "offeringId" TEXT,
ADD COLUMN     "shareWithLaterBatches" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "CurriculumTerm" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "semesterId" TEXT NOT NULL,
    "level" INTEGER NOT NULL,
    "semesterNumber" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CurriculumTerm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Batch" (
    "id" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "collegeCode" TEXT,
    "displayName" TEXT NOT NULL,
    "intakeYear" INTEGER NOT NULL,
    "currentTermId" TEXT,
    "isOpen" BOOLEAN NOT NULL DEFAULT false,
    "autoConfirm" BOOLEAN NOT NULL DEFAULT false,
    "status" "BatchStatus" NOT NULL DEFAULT 'PLANNED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Enrollment" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "termId" TEXT NOT NULL,
    "status" "EnrollmentStatus" NOT NULL,
    "reason" TEXT,
    "validFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "validTo" TIMESTAMP(3),
    "promotionRunId" TEXT,
    "actorId" TEXT,
    "previousEnrollmentId" TEXT,

    CONSTRAINT "Enrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PromotionRun" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "fromTermId" TEXT NOT NULL,
    "toTermId" TEXT,
    "status" "PromotionStatus" NOT NULL,
    "snapshot" JSONB NOT NULL,
    "expectedFromTermId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),
    "undoExpiresAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "PromotionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseOffering" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "curriculumTermId" TEXT NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "copiedFromOfferingId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseOffering_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseOfferingTeacher" (
    "offeringId" TEXT NOT NULL,
    "teacherId" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'LEAD',

    CONSTRAINT "CourseOfferingTeacher_pkey" PRIMARY KEY ("offeringId","teacherId")
);

-- CreateTable
CREATE TABLE "StudentCourseEnrollment" (
    "id" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "kind" "CourseEnrollmentKind" NOT NULL,
    "status" "CourseEnrollmentStatus" NOT NULL DEFAULT 'ENROLLED',
    "reason" TEXT,
    "addedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudentCourseEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CurriculumTerm_semesterId_key" ON "CurriculumTerm"("semesterId");

-- CreateIndex
CREATE INDEX "CurriculumTerm_departmentId_sequence_idx" ON "CurriculumTerm"("departmentId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "CurriculumTerm_departmentId_level_semesterNumber_key" ON "CurriculumTerm"("departmentId", "level", "semesterNumber");

-- CreateIndex
CREATE INDEX "Batch_departmentId_intakeYear_idx" ON "Batch"("departmentId", "intakeYear");

-- CreateIndex
CREATE INDEX "Batch_currentTermId_idx" ON "Batch"("currentTermId");

-- CreateIndex
CREATE UNIQUE INDEX "Batch_departmentId_code_key" ON "Batch"("departmentId", "code");

-- CreateIndex
CREATE INDEX "Enrollment_studentId_validFrom_idx" ON "Enrollment"("studentId", "validFrom");

-- CreateIndex
CREATE INDEX "Enrollment_batchId_termId_status_idx" ON "Enrollment"("batchId", "termId", "status");

-- CreateIndex
CREATE INDEX "PromotionRun_batchId_createdAt_idx" ON "PromotionRun"("batchId", "createdAt");

-- CreateIndex
CREATE INDEX "CourseOffering_batchId_curriculumTermId_idx" ON "CourseOffering"("batchId", "curriculumTermId");

-- CreateIndex
CREATE UNIQUE INDEX "CourseOffering_courseId_batchId_curriculumTermId_key" ON "CourseOffering"("courseId", "batchId", "curriculumTermId");

-- CreateIndex
CREATE INDEX "CourseOfferingTeacher_teacherId_idx" ON "CourseOfferingTeacher"("teacherId");

-- CreateIndex
CREATE INDEX "StudentCourseEnrollment_courseId_idx" ON "StudentCourseEnrollment"("courseId");

-- CreateIndex
CREATE UNIQUE INDEX "StudentCourseEnrollment_enrollmentId_courseId_key" ON "StudentCourseEnrollment"("enrollmentId", "courseId");

-- CreateIndex
CREATE INDEX "Material_offeringId_idx" ON "Material"("offeringId");

-- AddForeignKey
ALTER TABLE "Material" ADD CONSTRAINT "Material_offeringId_fkey" FOREIGN KEY ("offeringId") REFERENCES "CourseOffering"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurriculumTerm" ADD CONSTRAINT "CurriculumTerm_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CurriculumTerm" ADD CONSTRAINT "CurriculumTerm_semesterId_fkey" FOREIGN KEY ("semesterId") REFERENCES "Semester"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Batch" ADD CONSTRAINT "Batch_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Batch" ADD CONSTRAINT "Batch_currentTermId_fkey" FOREIGN KEY ("currentTermId") REFERENCES "CurriculumTerm"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Enrollment" ADD CONSTRAINT "Enrollment_termId_fkey" FOREIGN KEY ("termId") REFERENCES "CurriculumTerm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionRun" ADD CONSTRAINT "PromotionRun_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionRun" ADD CONSTRAINT "PromotionRun_fromTermId_fkey" FOREIGN KEY ("fromTermId") REFERENCES "CurriculumTerm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionRun" ADD CONSTRAINT "PromotionRun_toTermId_fkey" FOREIGN KEY ("toTermId") REFERENCES "CurriculumTerm"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PromotionRun" ADD CONSTRAINT "PromotionRun_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseOffering" ADD CONSTRAINT "CourseOffering_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseOffering" ADD CONSTRAINT "CourseOffering_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "Batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseOffering" ADD CONSTRAINT "CourseOffering_curriculumTermId_fkey" FOREIGN KEY ("curriculumTermId") REFERENCES "CurriculumTerm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseOfferingTeacher" ADD CONSTRAINT "CourseOfferingTeacher_offeringId_fkey" FOREIGN KEY ("offeringId") REFERENCES "CourseOffering"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseOfferingTeacher" ADD CONSTRAINT "CourseOfferingTeacher_teacherId_fkey" FOREIGN KEY ("teacherId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentCourseEnrollment" ADD CONSTRAINT "StudentCourseEnrollment_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentCourseEnrollment" ADD CONSTRAINT "StudentCourseEnrollment_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The partial unique index Prisma cannot express: a student has at most one
-- CURRENT enrollment row (validTo IS NULL). Every earlier row stays for
-- transcripts and audit. This is the ledger's core integrity constraint.
CREATE UNIQUE INDEX "enrollment_one_current" ON "Enrollment" ("studentId") WHERE "validTo" IS NULL;
