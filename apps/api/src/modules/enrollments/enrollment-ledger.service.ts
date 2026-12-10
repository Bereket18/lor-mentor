import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EnrollmentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

/** A Prisma client or an open transaction client. */
export type LedgerTx = Prisma.TransactionClient;

export interface OpenEnrollmentInput {
  studentId: string;
  batchId: string;
  termId: string;
  status: EnrollmentStatus;
  reason?: string | null;
  actorId?: string | null;
  promotionRunId?: string | null;
  /** Defaults to now; a promotion passes one shared timestamp. */
  validFrom?: Date;
}

export interface MoveEnrollmentInput {
  batchId: string;
  termId: string;
  reason?: string | null;
  actorId?: string | null;
}

export interface ChangeStatusInput {
  status: EnrollmentStatus;
  reason?: string | null;
  actorId?: string | null;
}

/**
 * The append-only enrollment ledger (design section 3.3).
 *
 * Every promotion, batch move or status change CLOSES the current row
 * (`validTo`) and OPENS a new one (`validFrom`, batch, term, status, reason,
 * `promotionRunId`, `actorId`, `previousEnrollmentId`). Nothing is mutated in
 * place, so "which term was this student in on date X" is an ordinary query.
 * The raw partial unique index `enrollment_one_current` guarantees at most one
 * current row per student at the database level.
 */
@Injectable()
export class EnrollmentLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  /** The student's current row (validTo IS NULL), or null. */
  current(studentId: string, tx: LedgerTx = this.prisma) {
    return tx.enrollment.findFirst({
      where: { studentId, validTo: null },
      include: {
        batch: {
          select: { id: true, code: true, displayName: true, departmentId: true },
        },
        term: { select: { id: true, label: true, level: true, semesterNumber: true } },
      },
    });
  }

  /** Full history, oldest first. */
  history(studentId: string) {
    return this.prisma.enrollment.findMany({
      where: { studentId },
      orderBy: [{ validFrom: 'asc' }, { id: 'asc' }],
      include: {
        batch: { select: { id: true, code: true, displayName: true } },
        term: { select: { id: true, label: true } },
      },
    });
  }

  /**
   * Append a new row: close the current one, then open the new one. Runs in a
   * transaction unless the caller already supplies one (a promotion supplies
   * its own so the close/open and the guarded batch update commit together).
   */
  async open(input: OpenEnrollmentInput, tx?: LedgerTx) {
    if (input.status === EnrollmentStatus.NOT_ELIGIBLE && !input.reason) {
      // The design requires a reason for NOT_ELIGIBLE (section 5.1).
      throw new BadRequestException(
        'A reason is required when a student is marked NOT_ELIGIBLE',
      );
    }

    const run = async (t: LedgerTx) => {
      const at = input.validFrom ?? new Date();
      const previous = await t.enrollment.findFirst({
        where: { studentId: input.studentId, validTo: null },
        select: { id: true },
      });
      if (previous) {
        await t.enrollment.update({
          where: { id: previous.id },
          data: { validTo: at },
        });
      }
      const created = await t.enrollment.create({
        data: {
          studentId: input.studentId,
          batchId: input.batchId,
          termId: input.termId,
          status: input.status,
          reason: input.reason ?? null,
          validFrom: at,
          promotionRunId: input.promotionRunId ?? null,
          actorId: input.actorId ?? null,
          previousEnrollmentId: previous?.id ?? null,
        },
      });

      // Carry the student's open per-student course rows onto the new row in
      // the SAME transaction. A promotion, move or status change therefore
      // never loses an elective/carry-over/transfer course, and a held-back
      // student is never closed, so their rows stay exactly where they were.
      if (previous) {
        await this.carryOpenCourses(t, previous.id, created.id);
      }

      // Keep the old User.departmentId/academicYearId fields as a DERIVED COPY
      // of the enrollment, inside the same transaction. The enrollment is the
      // source of truth once batches are enabled; the copy exists so code that
      // has not moved to the ledger yet (and the flag-off path) still agrees.
      const [batch, term] = await Promise.all([
        t.batch.findUnique({
          where: { id: input.batchId },
          select: { departmentId: true },
        }),
        t.curriculumTerm.findUnique({
          where: { id: input.termId },
          select: { semester: { select: { academicYearId: true } } },
        }),
      ]);
      if (batch) {
        await t.user.update({
          where: { id: input.studentId },
          data: {
            departmentId: batch.departmentId,
            academicYearId: term?.semester.academicYearId ?? null,
          },
        });
      }

      return created;
    };

    return tx ? run(tx) : this.prisma.$transaction(run);
  }

  /**
   * Copy the open (ENROLLED) per-student course rows from the ledger row being
   * closed onto the new one. A promotion uses this in the same transaction, so
   * a carry-over course survives the advance; a held-back student is never
   * closed, so their rows stay exactly where they were.
   */
  async carryOpenCourses(
    tx: LedgerTx,
    fromEnrollmentId: string,
    toEnrollmentId: string,
  ): Promise<number> {
    if (fromEnrollmentId === toEnrollmentId) return 0;
    const rows = await tx.studentCourseEnrollment.findMany({
      where: { enrollmentId: fromEnrollmentId, status: 'ENROLLED' },
      select: { courseId: true, kind: true, reason: true, addedBy: true },
    });
    if (!rows.length) return 0;
    await tx.studentCourseEnrollment.createMany({
      data: rows.map((row) => ({
        enrollmentId: toEnrollmentId,
        courseId: row.courseId,
        kind: row.kind,
        reason: row.reason,
        addedBy: row.addedBy,
      })),
      skipDuplicates: true,
    });
    return rows.length;
  }

  /** Place (or re-place) a student: a new current row with the given status. */
  async place(input: OpenEnrollmentInput) {
    await this.assertStudentExists(input.studentId);
    return this.open(input);
  }

  /**
   * Move a student to a batch/term (repeat, transfer, correction, or moving a
   * held-back student into a batch sitting at their term). Closes the current
   * row and opens a new one carrying the same status.
   */
  async move(studentId: string, input: MoveEnrollmentInput) {
    const current = await this.current(studentId);
    if (!current) {
      throw new NotFoundException('This student has no current enrollment');
    }
    return this.open({
      studentId,
      batchId: input.batchId,
      termId: input.termId,
      status: current.status,
      reason: input.reason ?? null,
      actorId: input.actorId ?? null,
    });
  }

  /**
   * Set one of the four person-set statuses. Never computed. Closes the current
   * row and opens a new one at the same batch/term, carrying the reason.
   */
  async changeStatus(studentId: string, input: ChangeStatusInput) {
    const current = await this.current(studentId);
    if (!current) {
      throw new NotFoundException('This student has no current enrollment');
    }
    return this.open({
      studentId,
      batchId: current.batchId,
      termId: current.termId,
      status: input.status,
      reason: input.reason ?? null,
      actorId: input.actorId ?? null,
    });
  }

  private async assertStudentExists(studentId: string) {
    const student = await this.prisma.user.findUnique({
      where: { id: studentId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Student not found');
  }
}
