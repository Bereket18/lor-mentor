import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BatchStatus,
  EnrollmentStatus,
  Prisma,
  PromotionStatus,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { EnrollmentLedgerService, type LedgerTx } from '../enrollments/enrollment-ledger.service';
import { OfferingsService } from '../offerings/offerings.service';

/** How long a committed run may be undone (design section 6). */
export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

/** One request may touch at most this many students (bulk cap). */
export const MAX_BULK_ITEMS = 500;

/** Per-student override keyed by student id. */
export type PromotionOverride = 'move' | 'hold';

type Outcome = 'MOVED' | 'HELD' | 'LEFT';

interface SnapshotMember {
  studentId: string;
  outcome: Outcome;
  reason: string | null;
  /** The position to restore on undo. */
  before: { batchId: string; termId: string; status: EnrollmentStatus };
  after: { termId: string; status: EnrollmentStatus } | null;
}

/**
 * The advance wizard's engine (design section 6).
 *
 * Advancing a batch is ONE guarded transaction: an optimistic-lock UPDATE on
 * `Batch.currentTermId` (0 rows -> HTTP 409 "This batch was already advanced"),
 * then for every mover the current enrollment row is closed and a new one is
 * opened with the run's id, and a COMMITTED PromotionRun snapshot is written.
 * Undo is bounded to 24 hours and to students whose row has not been touched
 * since the run.
 */
@Injectable()
export class PromotionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: EnrollmentLedgerService,
    private readonly offerings: OfferingsService,
  ) {}

  list(batchId?: string) {
    return this.prisma.promotionRun.findMany({
      where: batchId ? { batchId } : undefined,
      orderBy: { createdAt: 'desc' },
      include: {
        fromTerm: { select: { id: true, label: true } },
        toTerm: { select: { id: true, label: true } },
      },
    });
  }

  async findOne(id: string) {
    const run = await this.prisma.promotionRun.findUnique({
      where: { id },
      include: {
        batch: { select: { id: true, code: true, displayName: true } },
        fromTerm: { select: { id: true, label: true } },
        toTerm: { select: { id: true, label: true } },
      },
    });
    if (!run) throw new NotFoundException('Promotion run not found');
    return run;
  }

  /** The preview (design section 6, step 3): counts, members, next offerings. */
  async preview(batchId: string, overrides: Record<string, PromotionOverride> = {}) {
    this.assertOverrides(overrides);
    const batch = await this.loadBatch(batchId);
    if (!batch.currentTerm) {
      throw new BadRequestException('This batch has no current term to advance from');
    }
    const fromTerm = batch.currentTerm;
    const toTerm = await this.nextTerm(batch.departmentId, fromTerm.sequence);

    const members = await this.prisma.enrollment.findMany({
      where: { batchId, validTo: null },
      orderBy: { validFrom: 'asc' },
      include: {
        student: { select: { id: true, fullName: true, email: true } },
        term: { select: { id: true, label: true } },
      },
    });

    const classified = members.map((member) => {
      const outcome = classify(member.status, overrides[member.studentId]);
      return {
        studentId: member.studentId,
        fullName: member.student.fullName,
        email: member.student.email,
        status: member.status,
        currentTermId: member.termId,
        currentTermLabel: member.term.label,
        outcome,
        reason: outcome === 'MOVED' ? null : member.reason,
      };
    });

    const offerings = await this.offerings.previewForAdvance(
      batchId,
      fromTerm.id,
      toTerm?.id ?? null,
    );

    return {
      batchId,
      fromTerm: { id: fromTerm.id, label: fromTerm.label, sequence: fromTerm.sequence },
      toTerm: toTerm
        ? { id: toTerm.id, label: toTerm.label, sequence: toTerm.sequence }
        : null,
      graduation: !toTerm,
      counts: countOutcomes(classified),
      members: classified,
      offerings,
    };
  }

  /**
   * Commit the advance. `expectedFromTermId` is the term the caller previewed;
   * it must still be the batch's current term or the guarded update affects zero
   * rows and the caller gets a 409.
   */
  async advance(
    batchId: string,
    actorId: string,
    expectedFromTermId: string,
    overrides: Record<string, PromotionOverride> = {},
  ) {
    this.assertOverrides(overrides);
    const batch = await this.loadBatch(batchId);
    const fromTerm = await this.prisma.curriculumTerm.findUnique({
      where: { id: expectedFromTermId },
      select: { id: true, departmentId: true, sequence: true, label: true },
    });
    if (!fromTerm || fromTerm.departmentId !== batch.departmentId) {
      throw new BadRequestException('The expected term is not in this department');
    }
    const toTerm = await this.nextTerm(batch.departmentId, fromTerm.sequence);
    const now = new Date();

    return this.prisma.$transaction(async (tx) => {
      // The guarded update IS the advance. It takes the row lock first, so two
      // concurrent advances serialise here and the loser updates zero rows.
      const targetStatus = toTerm ? BatchStatus.ACTIVE : BatchStatus.GRADUATED;
      const affected = await tx.$executeRaw`
        UPDATE "Batch"
        SET "currentTermId" = ${toTerm?.id ?? null},
            "status" = ${targetStatus}::"BatchStatus",
            "updatedAt" = ${now}
        WHERE "id" = ${batchId}
          AND "currentTermId" = ${expectedFromTermId}
          AND "status" <> 'GRADUATED'
      `;
      if (affected === 0) {
        throw new ConflictException('This batch was already advanced');
      }

      // Re-read the live members inside the transaction and classify them.
      const members = await tx.enrollment.findMany({
        where: { batchId, validTo: null },
        orderBy: { validFrom: 'asc' },
        select: {
          studentId: true,
          batchId: true,
          termId: true,
          status: true,
          reason: true,
        },
      });
      const classified = members.map((member) => {
        const outcome = classify(member.status, overrides[member.studentId]);
        return {
          studentId: member.studentId,
          outcome,
          reason: outcome === 'MOVED' ? null : member.reason,
          before: {
            batchId: member.batchId,
            termId: member.termId,
            status: member.status,
          },
          after:
            outcome === 'MOVED'
              ? {
                  termId: toTerm ? toTerm.id : member.termId,
                  status: toTerm
                    ? EnrollmentStatus.ACTIVE
                    : EnrollmentStatus.GRADUATED,
                }
              : null,
        } satisfies SnapshotMember;
      });

      const offerings = await this.offerings.previewForAdvance(
        batchId,
        fromTerm.id,
        toTerm?.id ?? null,
      );

      const snapshot = {
        batchId,
        fromTermId: fromTerm.id,
        toTermId: toTerm?.id ?? null,
        committedAt: now.toISOString(),
        counts: countOutcomes(classified),
        offerings,
        members: classified,
      };

      const run = await tx.promotionRun.create({
        data: {
          batchId,
          fromTermId: fromTerm.id,
          toTermId: toTerm?.id ?? null,
          status: PromotionStatus.COMMITTED,
          snapshot,
          expectedFromTermId,
          actorId,
          committedAt: now,
          undoExpiresAt: new Date(now.getTime() + UNDO_WINDOW_MS),
        },
      });

      // Close/open each mover's row inside the same transaction. The ledger's
      // open() carries the student's open course rows onto the new row (same
      // transaction), so a carry-over/elective survives the advance.
      for (const member of classified) {
        if (member.outcome !== 'MOVED' || !member.after) continue;
        await this.ledger.open(
          {
            studentId: member.studentId,
            batchId,
            termId: member.after.termId,
            status: member.after.status,
            actorId,
            promotionRunId: run.id,
            validFrom: now,
          },
          tx,
        );
      }

      // A term is locked once a batch has reached it.
      if (toTerm) await this.lockTerm(toTerm.id, tx);

      return { run, counts: snapshot.counts };
    });
  }

  /**
   * Bounded undo (design section 6, step 6): revert only students whose current
   * row is still the one this run opened, and who have not paid since. The
   * untouched are reverted; the rest are skipped and listed.
   */
  async undo(runId: string, actorId: string) {
    const run = await this.prisma.promotionRun.findUnique({
      where: { id: runId },
      include: { batch: { select: { id: true } } },
    });
    if (!run) throw new NotFoundException('Promotion run not found');
    if (run.status !== PromotionStatus.COMMITTED) {
      throw new ConflictException('This run is not in a state that can be undone');
    }
    const now = new Date();
    if (run.undoExpiresAt && now > run.undoExpiresAt) {
      throw new ConflictException('The undo window for this run has closed');
    }

    const snapshot = run.snapshot as unknown as {
      members?: SnapshotMember[];
    };
    const movers = (snapshot.members ?? []).filter((m) => m.outcome === 'MOVED');

    return this.prisma.$transaction(async (tx) => {
      const reverted: string[] = [];
      const skipped: Array<{ studentId: string; reason: string }> = [];

      for (const mover of movers) {
        const current = await tx.enrollment.findFirst({
          where: { studentId: mover.studentId, validTo: null },
          select: { id: true, promotionRunId: true },
        });
        if (!current || current.promotionRunId !== run.id) {
          skipped.push({ studentId: mover.studentId, reason: 'moved or changed since the run' });
          continue;
        }
        const paidSince = await tx.payment.count({
          where: {
            userId: mover.studentId,
            status: 'APPROVED',
            createdAt: { gte: run.committedAt ?? run.createdAt },
          },
        });
        if (paidSince > 0) {
          skipped.push({ studentId: mover.studentId, reason: 'paid since the run' });
          continue;
        }
        // Close the run-opened row and open a restore row at the prior position.
        // open() carries the student's open course rows back with them.
        await this.ledger.open(
          {
            studentId: mover.studentId,
            batchId: mover.before.batchId,
            termId: mover.before.termId,
            status: mover.before.status,
            reason: 'Advance undone by the registrar',
            actorId,
            validFrom: now,
          },
          tx,
        );
        reverted.push(mover.studentId);
      }

      // Revert the batch pointer, guarded: if it advanced again, leave it.
      const pointerReverted =
        run.toTermId === null
          ? (await tx.$executeRaw`
              UPDATE "Batch"
              SET "currentTermId" = ${run.fromTermId},
                  "status" = 'ACTIVE'::"BatchStatus",
                  "updatedAt" = ${now}
              WHERE "id" = ${run.batchId}
                AND "currentTermId" IS NULL
                AND "status" = 'GRADUATED'::"BatchStatus"
            `) > 0
          : (await tx.$executeRaw`
              UPDATE "Batch"
              SET "currentTermId" = ${run.fromTermId},
                  "updatedAt" = ${now}
              WHERE "id" = ${run.batchId}
                AND "currentTermId" = ${run.toTermId}
            `) > 0;

      const status =
        skipped.length === 0
          ? PromotionStatus.UNDONE
          : PromotionStatus.UNDONE_PARTIAL;

      const updated = await tx.promotionRun.update({
        where: { id: run.id },
        data: { status, undoneAt: now },
      });

      return {
        runId: run.id,
        status: updated.status,
        reverted: reverted.length,
        skipped,
        pointerReverted,
      };
    });
  }

  /** Reject oversized or malformed per-student override maps before any write. */
  private assertOverrides(overrides: Record<string, PromotionOverride>) {
    const entries = Object.entries(overrides ?? {});
    if (entries.length > MAX_BULK_ITEMS) {
      throw new BadRequestException(
        `At most ${MAX_BULK_ITEMS} students may be overridden in one request`,
      );
    }
    for (const [, value] of entries) {
      if (value !== 'move' && value !== 'hold') {
        throw new BadRequestException('An override must be "move" or "hold"');
      }
    }
  }

  private async lockTerm(termId: string, tx: LedgerTx) {
    await tx.curriculumTerm.update({
      where: { id: termId },
      data: { isLocked: true },
    });
  }

  private async loadBatch(batchId: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id: batchId },
      include: {
        currentTerm: {
          select: { id: true, label: true, sequence: true, level: true, semesterNumber: true },
        },
      },
    });
    if (!batch) throw new NotFoundException('Batch not found');
    return batch;
  }

  private nextTerm(departmentId: string, afterSequence: number) {
    return this.prisma.curriculumTerm.findFirst({
      where: { departmentId, sequence: { gt: afterSequence } },
      orderBy: { sequence: 'asc' },
      select: { id: true, label: true, sequence: true, level: true, semesterNumber: true },
    });
  }
}

/** Classify a member's outcome, honouring a per-student override. */
function classify(
  status: EnrollmentStatus,
  override: PromotionOverride | undefined,
): Outcome {
  if (override === 'move') return 'MOVED';
  if (override === 'hold') return 'HELD';
  switch (status) {
    case EnrollmentStatus.ACTIVE:
      return 'MOVED';
    case EnrollmentStatus.DROPPED:
    case EnrollmentStatus.GRADUATED:
      return 'LEFT';
    case EnrollmentStatus.INACTIVE:
    case EnrollmentStatus.NOT_ELIGIBLE:
    case EnrollmentStatus.PENDING_PLACEMENT:
    default:
      return 'HELD';
  }
}

function countOutcomes(
  rows: Array<{ outcome: Outcome }> | SnapshotMember[],
): { willMove: number; heldBack: number; left: number } {
  let willMove = 0;
  let heldBack = 0;
  let left = 0;
  for (const row of rows) {
    if (row.outcome === 'MOVED') willMove += 1;
    else if (row.outcome === 'HELD') heldBack += 1;
    else left += 1;
  }
  return { willMove, heldBack, left };
}
