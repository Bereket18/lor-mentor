import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { EnrollmentStatus, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { Pool } from 'pg';
import type { PrismaService } from '../../prisma/prisma.service';
import { EnrollmentLedgerService } from '../enrollments/enrollment-ledger.service';
import { OfferingsService } from '../offerings/offerings.service';
import { PromotionsService } from './promotions.service';
import { SetupWizardService } from '../setup-wizard/setup-wizard.service';

/**
 * The academic ledger, the advance/undo engine and the setup wizard against a
 * REAL disposable Postgres (design section 14).
 *
 * Skipped unless ACADEMIC_TEST_DATABASE_URL is set, or CI=true + DATABASE_URL
 * (the ephemeral Postgres in the api:test job, already migrated). This covers:
 *  - the raw partial unique index rejecting a second current enrollment row;
 *  - the ledger closing/opening on promotion, move and status change;
 *  - the concurrent-advance race (one commits, the other gets a 409);
 *  - bounded undo (UNDONE vs UNDONE_PARTIAL, untouched-only);
 *  - the closed undo window;
 *  - the setup wizard creating a year with its semesters and CurriculumTerms.
 */
const dbUrl =
  process.env.ACADEMIC_TEST_DATABASE_URL ??
  (process.env.CI ? process.env.DATABASE_URL : undefined);

const describeWithDb = dbUrl ? describe : describe.skip;

describeWithDb('academic structure (real Postgres)', () => {
  jest.setTimeout(120_000);

  const connectionString = dbUrl as string;
  const runId = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const pool = new Pool({ connectionString });
  const client = new PrismaClient({ adapter: new PrismaPg(pool) });
  const prisma = client as unknown as PrismaService;

  const ledger = new EnrollmentLedgerService(prisma);
  const offerings = new OfferingsService(prisma);
  const promotions = new PromotionsService(prisma, ledger, offerings);
  const wizard = new SetupWizardService(prisma);

  const departmentIds: string[] = [];
  const userIds: string[] = [];
  const courseIds: string[] = [];
  const planIds: string[] = [];

  const makeDepartment = async (semesterCount = 2) => {
    const department = await wizard.createDepartment({
      name: `Academic ${runId} ${crypto.randomUUID()}`,
      semesterCount,
    });
    departmentIds.push(department.id);
    return department;
  };

  const makeStudent = async (label: string) => {
    const user = await prisma.user.create({
      data: {
        email: `academic-${label}-${runId}@example.test`,
        passwordHash: 'not-a-real-hash',
        fullName: `Academic ${label}`,
        role: 'STUDENT',
        isEmailVerified: true,
      },
    });
    userIds.push(user.id);
    return user;
  };

  /** A department with two terms, a batch sitting at the first. */
  const makeBatchFixture = async (semesterCount = 2) => {
    const department = await makeDepartment(semesterCount);
    const year = await wizard.createYear({
      departmentId: department.id,
      label: 'Year 1',
    });
    const terms = (year?.semesters ?? []).map((semester) => semester.curriculumTerm!);
    const [firstTerm, secondTerm] = terms;
    const admin = await prisma.user.create({
      data: {
        email: `registrar-${runId}-${crypto.randomUUID()}@example.test`,
        passwordHash: 'x',
        fullName: 'Registrar',
        role: 'ADMIN',
        isEmailVerified: true,
      },
    });
    userIds.push(admin.id);
    const batch = await prisma.batch.create({
      data: {
        departmentId: department.id,
        code: `B-${crypto.randomUUID().slice(0, 8)}`,
        displayName: 'Batch test',
        intakeYear: 2026,
        currentTermId: firstTerm.id,
        isOpen: true,
        status: 'ACTIVE',
      },
    });
    return { department, year, terms, firstTerm, secondTerm, admin, batch };
  };

  afterAll(async () => {
    await prisma.studentCourseEnrollment.deleteMany({
      where: { enrollment: { studentId: { in: userIds } } },
    });
    await prisma.enrollment.deleteMany({
      where: {
        OR: [
          { studentId: { in: userIds } },
          { batch: { departmentId: { in: departmentIds } } },
        ],
      },
    });
    await prisma.promotionRun.deleteMany({
      where: { batch: { departmentId: { in: departmentIds } } },
    });
    await prisma.courseOfferingTeacher.deleteMany({
      where: { offering: { batch: { departmentId: { in: departmentIds } } } },
    });
    await prisma.courseOffering.deleteMany({
      where: { batch: { departmentId: { in: departmentIds } } },
    });
    await prisma.course.deleteMany({ where: { id: { in: courseIds } } });
    await prisma.batch.deleteMany({
      where: { departmentId: { in: departmentIds } },
    });
    await prisma.curriculumTerm.deleteMany({
      where: { departmentId: { in: departmentIds } },
    });
    await prisma.semester.deleteMany({
      where: { academicYear: { departmentId: { in: departmentIds } } },
    });
    await prisma.academicYear.deleteMany({
      where: { departmentId: { in: departmentIds } },
    });
    await prisma.payment.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.subscriptionPlan.deleteMany({ where: { id: { in: planIds } } });
    await prisma.department.deleteMany({
      where: { id: { in: departmentIds } },
    });
    await client.$disconnect();
    await pool.end();
  });

  describe('the partial unique index', () => {
    it('rejects a second CURRENT enrollment row for one student', async () => {
      const { batch, firstTerm } = await makeBatchFixture();
      const student = await makeStudent('one-current');

      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });

      // A second open row (validTo IS NULL) must be rejected by
      // enrollment_one_current, even though the ids differ.
      await expect(
        prisma.enrollment.create({
          data: {
            studentId: student.id,
            batchId: batch.id,
            termId: firstTerm.id,
            status: EnrollmentStatus.ACTIVE,
          },
        }),
      ).rejects.toMatchObject({ code: 'P2002' });

      // An earlier (closed) row is fine: set validTo and a second open row is
      // allowed, which is how a new term is opened.
      const rows = await prisma.enrollment.count({
        where: { studentId: student.id, validTo: null },
      });
      expect(rows).toBe(1);
    });
  });

  describe('the ledger closes and opens', () => {
    it('on promotion: the old row is closed and a new one opened with the run id', async () => {
      const { batch, firstTerm, secondTerm, admin } = await makeBatchFixture();
      const a = await makeStudent('promo-a');
      const b = await makeStudent('promo-b');
      for (const student of [a, b]) {
        await ledger.place({
          studentId: student.id,
          batchId: batch.id,
          termId: firstTerm.id,
          status: EnrollmentStatus.ACTIVE,
        });
      }

      const preview = await promotions.preview(batch.id);
      expect(preview.counts).toMatchObject({ willMove: 2, heldBack: 0, left: 0 });
      expect(preview.toTerm?.id).toBe(secondTerm.id);

      const { run } = await promotions.advance(
        batch.id,
        admin.id,
        firstTerm.id,
      );

      const moved = await prisma.batch.findUnique({
        where: { id: batch.id },
        select: { currentTermId: true },
      });
      expect(moved?.currentTermId).toBe(secondTerm.id);

      for (const student of [a, b]) {
        const history = await prisma.enrollment.findMany({
          where: { studentId: student.id },
          orderBy: { validFrom: 'asc' },
        });
        expect(history).toHaveLength(2);
        expect(history[0].validTo).not.toBeNull();
        const current = history[1];
        expect(current.validTo).toBeNull();
        expect(current.termId).toBe(secondTerm.id);
        expect(current.status).toBe(EnrollmentStatus.ACTIVE);
        expect(current.promotionRunId).toBe(run.id);
        // Append-only chain links the new row to the one it replaced.
        expect(current.previousEnrollmentId).toBe(history[0].id);
      }

      // The target term is locked once a batch has reached it.
      const locked = await prisma.curriculumTerm.findUnique({
        where: { id: secondTerm.id },
        select: { isLocked: true },
      });
      expect(locked?.isLocked).toBe(true);
    });

    it('on move and on status change, and requires a reason for NOT_ELIGIBLE', async () => {
      const { batch, firstTerm, secondTerm, admin } = await makeBatchFixture();
      const student = await makeStudent('move');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });

      await ledger.changeStatus(student.id, {
        status: EnrollmentStatus.NOT_ELIGIBLE,
        reason: 'failed the year',
        actorId: admin.id,
      });
      let current = await ledger.current(student.id);
      expect(current?.status).toBe(EnrollmentStatus.NOT_ELIGIBLE);
      expect(current?.termId).toBe(firstTerm.id);
      expect(current?.reason).toBe('failed the year');

      // A different status requires no reason and still closes/opens.
      await ledger.changeStatus(student.id, {
        status: EnrollmentStatus.ACTIVE,
        actorId: admin.id,
      });
      current = await ledger.current(student.id);
      expect(current?.status).toBe(EnrollmentStatus.ACTIVE);

      // Move to another batch/term: same append shape.
      await ledger.move(student.id, {
        batchId: batch.id,
        termId: secondTerm.id,
        reason: 'transfer',
        actorId: admin.id,
      });
      current = await ledger.current(student.id);
      expect(current?.termId).toBe(secondTerm.id);

      const history = await ledger.history(student.id);
      expect(history).toHaveLength(4);
      expect(history.every((row, index) => index === 0 || row.validFrom >= history[index - 1].validFrom)).toBe(true);
      expect(history.filter((row) => row.validTo === null)).toHaveLength(1);

      // NOT_ELIGIBLE with no reason is refused before any write.
      const before = await ledger.history(student.id);
      await expect(
        ledger.changeStatus(student.id, {
          status: EnrollmentStatus.NOT_ELIGIBLE,
        }),
      ).rejects.toBeInstanceOf(HttpException);
      expect(await ledger.history(student.id)).toHaveLength(before.length);
    });
  });

  describe('the advance race', () => {
    it('two concurrent advances: exactly one commits, the other gets a 409', async () => {
      const { batch, firstTerm, secondTerm, admin } = await makeBatchFixture();
      const student = await makeStudent('race');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });

      const results = await Promise.allSettled([
        promotions.advance(batch.id, admin.id, firstTerm.id),
        promotions.advance(batch.id, admin.id, firstTerm.id),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
      expect((rejected[0].reason as ConflictException).getStatus()).toBe(409);

      const after = await prisma.batch.findUnique({
        where: { id: batch.id },
        select: { currentTermId: true },
      });
      expect(after?.currentTermId).toBe(secondTerm.id);
      // Exactly one COMMITTED run was written.
      const runs = await prisma.promotionRun.count({
        where: { batchId: batch.id, status: 'COMMITTED' },
      });
      expect(runs).toBe(1);
    });
  });

  describe('bounded undo', () => {
    it('reverts only untouched students and records UNDONE_PARTIAL', async () => {
      const { batch, firstTerm, admin } = await makeBatchFixture();
      const touched = await makeStudent('undo-touched');
      const untouched = await makeStudent('undo-untouched');
      for (const student of [touched, untouched]) {
        await ledger.place({
          studentId: student.id,
          batchId: batch.id,
          termId: firstTerm.id,
          status: EnrollmentStatus.ACTIVE,
        });
      }
      const { run } = await promotions.advance(batch.id, admin.id, firstTerm.id);

      // Touch one student after the run: a later status change closes the row
      // the run opened, so the undo must skip them.
      await ledger.changeStatus(touched.id, {
        status: EnrollmentStatus.INACTIVE,
        actorId: admin.id,
      });

      const result = await promotions.undo(run.id, admin.id);
      expect(result.status).toBe('UNDONE_PARTIAL');
      expect(result.reverted).toBe(1);
      expect(result.skipped.map((s) => s.studentId)).toContain(touched.id);

      const untouchedCurrent = await ledger.current(untouched.id);
      expect(untouchedCurrent?.termId).toBe(firstTerm.id);
      expect(untouchedCurrent?.status).toBe(EnrollmentStatus.ACTIVE);
      // The touched student keeps their later INACTIVE state.
      const touchedCurrent = await ledger.current(touched.id);
      expect(touchedCurrent?.status).toBe(EnrollmentStatus.INACTIVE);
    });

    it('reverts every student and records UNDONE when nothing was touched', async () => {
      const { batch, firstTerm, admin } = await makeBatchFixture();
      const student = await makeStudent('undo-full');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });
      const { run } = await promotions.advance(batch.id, admin.id, firstTerm.id);

      const result = await promotions.undo(run.id, admin.id);
      expect(result.status).toBe('UNDONE');
      expect(result.reverted).toBe(1);
      expect(result.skipped).toHaveLength(0);
      const current = await ledger.current(student.id);
      expect(current?.termId).toBe(firstTerm.id);
      expect(current?.status).toBe(EnrollmentStatus.ACTIVE);
      const batchAfter = await prisma.batch.findUnique({
        where: { id: batch.id },
        select: { currentTermId: true },
      });
      expect(batchAfter?.currentTermId).toBe(firstTerm.id);
    });

    it('refuses an undo after the 24-hour window', async () => {
      const { batch, firstTerm, admin } = await makeBatchFixture();
      const student = await makeStudent('undo-late');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });
      const { run } = await promotions.advance(batch.id, admin.id, firstTerm.id);
      // Backdate both the commit and its deadline: the CHECK keeps the two in
      // order, and the window is still closed.
      const longAgo = new Date(Date.now() - 120_000);
      await prisma.promotionRun.update({
        where: { id: run.id },
        data: {
          committedAt: longAgo,
          undoExpiresAt: new Date(Date.now() - 60_000),
        },
      });
      await expect(promotions.undo(run.id, admin.id)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('the setup wizard', () => {
    it('creates a year with its semesters and CurriculumTerms', async () => {
      const department = await makeDepartment(3);
      const year = await wizard.createYear({
        departmentId: department.id,
        label: 'Year 1',
      });

      expect(year?.levelNumber).toBe(1);
      expect(year?.semesters).toHaveLength(3);
      expect(year?.semesters.map((s) => s.name)).toEqual([
        'Semester 1',
        'Semester 2',
        'Semester 3',
      ]);
      const terms = year!.semesters.map((s) => s.curriculumTerm!);
      expect(terms).toHaveLength(3);
      expect(terms.map((t) => t.semesterNumber)).toEqual([1, 2, 3]);
      expect(terms.every((t) => t.level === 1 && t.departmentId === department.id)).toBe(
        true,
      );
      // Sequence is continuous across the department.
      expect(terms.map((t) => t.sequence)).toEqual([0, 1, 2]);
    });

    it('defaults the semester count to 2 and honours the programme count', async () => {
      const two = await makeDepartment();
      const three = await makeDepartment(3);
      const yearTwo = await wizard.createYear({ departmentId: two.id, label: 'Year 1' });
      const yearThree = await wizard.createYear({ departmentId: three.id, label: 'Year 1' });
      expect(yearTwo?.semesters).toHaveLength(2);
      expect(yearThree?.semesters).toHaveLength(3);
    });

    it('is idempotent: a double submit gets a 409, not a twin row', async () => {
      const department = await makeDepartment();
      await expect(
        wizard.createDepartment({ name: department.name }),
      ).rejects.toBeInstanceOf(ConflictException);

      const year = await wizard.createYear({
        departmentId: department.id,
        label: 'Year 1',
      });
      await expect(
        wizard.createYear({ departmentId: department.id, label: 'Year 1' }),
      ).rejects.toBeInstanceOf(ConflictException);

      const semesterId = year!.semesters[0].id;
      const course = await wizard.createCourse({
        semesterId,
        title: 'Human Anatomy',
      });
      courseIds.push(course.id);
      await expect(
        wizard.createCourse({ semesterId, title: 'Human Anatomy' }),
      ).rejects.toBeInstanceOf(ConflictException);

      const planName = `Setup plan ${runId} ${crypto.randomUUID()}`;
      const plan = await wizard.createPlan({
        name: planName,
        priceETB: 250,
        durationMonths: 1,
      });
      planIds.push(plan.id);
      await expect(
        wizard.createPlan({ name: planName, priceETB: 900, durationMonths: 6 }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('per-student course carry-over', () => {
    /** A course anchored to the fixture's first term. */
    const makeCourse = async (firstTerm: { semesterId: string }) => {
      const course = await prisma.course.create({
        data: {
          semesterId: firstTerm.semesterId,
          title: `Carry ${crypto.randomUUID()}`,
        },
      });
      courseIds.push(course.id);
      return course;
    };

    const addCourse = async (
      enrollmentId: string,
      courseId: string,
      addedBy: string,
    ) => {
      await prisma.studentCourseEnrollment.create({
        data: {
          enrollmentId,
          courseId,
          kind: 'CARRY_OVER',
          reason: 'failed earlier',
          addedBy,
        },
      });
    };

    it('copies open course rows onto the advanced row and leaves a held-back student alone', async () => {
      const { batch, firstTerm, secondTerm, admin } = await makeBatchFixture();
      const mover = await makeStudent('carry-mover');
      const held = await makeStudent('carry-held');
      for (const student of [mover, held]) {
        await ledger.place({
          studentId: student.id,
          batchId: batch.id,
          termId: firstTerm.id,
          status: EnrollmentStatus.ACTIVE,
        });
      }
      // The second student is held back by an INACTIVE status.
      await ledger.changeStatus(held.id, {
        status: EnrollmentStatus.INACTIVE,
        actorId: admin.id,
      });

      const course = await makeCourse(firstTerm);
      const moverBefore = await ledger.current(mover.id);
      const heldBefore = await ledger.current(held.id);
      await addCourse(moverBefore!.id, course.id, admin.id);
      await addCourse(heldBefore!.id, course.id, admin.id);

      await promotions.advance(batch.id, admin.id, firstTerm.id);

      // The mover's open row was carried to the new term row.
      const moverAfter = await ledger.current(mover.id);
      expect(moverAfter?.termId).toBe(secondTerm.id);
      const moverRows = await prisma.studentCourseEnrollment.findMany({
        where: { enrollmentId: moverAfter!.id },
      });
      expect(moverRows).toHaveLength(1);
      expect(moverRows[0]).toMatchObject({
        courseId: course.id,
        kind: 'CARRY_OVER',
        status: 'ENROLLED',
      });
      // The closed row keeps its history.
      expect(
        await prisma.studentCourseEnrollment.count({
          where: { enrollmentId: moverBefore!.id },
        }),
      ).toBe(1);

      // The held-back student's row (and its course) did not move.
      const heldAfter = await ledger.current(held.id);
      expect(heldAfter?.id).toBe(heldBefore!.id);
      expect(
        await prisma.studentCourseEnrollment.count({
          where: { enrollmentId: heldAfter!.id },
        }),
      ).toBe(1);
    });

    it('carries the rows back when the advance is undone', async () => {
      const { batch, firstTerm, admin } = await makeBatchFixture();
      const student = await makeStudent('carry-undo');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });
      const row = await ledger.current(student.id);
      const course = await makeCourse(firstTerm);
      await addCourse(row!.id, course.id, admin.id);

      const { run } = await promotions.advance(batch.id, admin.id, firstTerm.id);
      await promotions.undo(run.id, admin.id);

      const restored = await ledger.current(student.id);
      expect(restored?.termId).toBe(firstTerm.id);
      expect(
        await prisma.studentCourseEnrollment.count({
          where: { enrollmentId: restored!.id, courseId: course.id },
        }),
      ).toBe(1);
    });
  });

  describe('the read-only consistency check', () => {
    const script = fs.readFileSync(
      path.join(process.cwd(), 'scripts', 'academic-consistency-check.sql'),
      'utf8',
    );

    interface Violation {
      check_name: string;
      subject_id: string;
      detail: string;
    }

    const runCheck = () =>
      client.$queryRawUnsafe<Violation[]>(script);

    it('reports no violations for the fixture rows it seeds', async () => {
      const { batch, firstTerm, admin } = await makeBatchFixture();
      const student = await makeStudent('consistent');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });
      const course = await prisma.course.create({
        data: {
          semesterId: firstTerm.semesterId,
          title: `Consistent ${crypto.randomUUID()}`,
        },
      });
      courseIds.push(course.id);
      const row = await ledger.current(student.id);
      await prisma.studentCourseEnrollment.create({
        data: {
          enrollmentId: row!.id,
          courseId: course.id,
          kind: 'ELECTIVE',
          addedBy: admin.id,
        },
      });

      const rows = await runCheck();
      const ours = new Set([student.id, row!.id]);
      expect(rows.filter((violation) => ours.has(violation.subject_id))).toEqual(
        [],
      );
    });

    it('flags a derived copy that no longer agrees with the enrollment', async () => {
      const { batch, firstTerm } = await makeBatchFixture();
      const student = await makeStudent('inconsistent');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });
      const row = await ledger.current(student.id);

      await prisma.user.update({
        where: { id: student.id },
        data: { departmentId: null },
      });

      const rows = await runCheck();
      expect(rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check_name: 'student_department_mismatch',
            subject_id: row!.id,
          }),
        ]),
      );
    });
  });

  describe('bulk caps and the read-only preview', () => {
    it('refuses more than 500 overrides before any write', async () => {
      const { batch } = await makeBatchFixture();
      const overrides: Record<string, 'move'> = {};
      for (let index = 0; index < 501; index += 1) {
        overrides[`student-${index}`] = 'move';
      }
      await expect(
        promotions.preview(batch.id, overrides),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('the preview writes no rows', async () => {
      const { batch, firstTerm } = await makeBatchFixture();
      const student = await makeStudent('preview-only');
      await ledger.place({
        studentId: student.id,
        batchId: batch.id,
        termId: firstTerm.id,
        status: EnrollmentStatus.ACTIVE,
      });

      const before = {
        enrollments: await prisma.enrollment.count({
          where: { studentId: student.id },
        }),
        runs: await prisma.promotionRun.count({ where: { batchId: batch.id } }),
        batch: await prisma.batch.findUnique({
          where: { id: batch.id },
          select: { currentTermId: true },
        }),
      };

      const preview = await promotions.preview(batch.id);
      expect(preview.counts.willMove).toBe(1);

      const after = {
        enrollments: await prisma.enrollment.count({
          where: { studentId: student.id },
        }),
        runs: await prisma.promotionRun.count({ where: { batchId: batch.id } }),
        batch: await prisma.batch.findUnique({
          where: { id: batch.id },
          select: { currentTermId: true },
        }),
      };
      expect(after).toEqual(before);
    });
  });
});
