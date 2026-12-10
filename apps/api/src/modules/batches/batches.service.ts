import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BatchStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { serializeEnrollments } from '../../common/access-control';
import { CreateBatchDto } from './dto/create-batch.dto';
import { UpdateBatchDto } from './dto/update-batch.dto';

/**
 * Batches: one persistent group ("2026-A") that sits at a CurriculumTerm. It is
 * created once by an admin/registrar, assigned a starting term and opened.
 * Advancing shifts the same group's pointer (see PromotionsService); it is never
 * recreated (design section 3.2).
 */
@Injectable()
export class BatchesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateBatchDto) {
    const department = await this.prisma.department.findUnique({
      where: { id: dto.departmentId },
      select: { id: true },
    });
    if (!department) throw new NotFoundException('Department not found');

    if (dto.currentTermId) {
      await this.assertTermInDepartment(dto.currentTermId, dto.departmentId);
    }

    const code = dto.code?.trim() || defaultBatchCode(dto.intakeYear);
    try {
      return await this.prisma.batch.create({
        data: {
          departmentId: dto.departmentId,
          code,
          collegeCode: dto.collegeCode?.trim() || null,
          displayName: dto.displayName?.trim() || `Batch ${code}`,
          intakeYear: dto.intakeYear,
          currentTermId: dto.currentTermId ?? null,
          isOpen: dto.isOpen ?? false,
          autoConfirm: dto.autoConfirm ?? false,
        },
      });
    } catch (error) {
      this.rethrowUnique(error);
    }
  }

  list(departmentId?: string) {
    return this.prisma.batch.findMany({
      where: departmentId ? { departmentId } : undefined,
      orderBy: [{ intakeYear: 'desc' }, { code: 'asc' }],
      include: {
        currentTerm: { select: { id: true, label: true, level: true, semesterNumber: true } },
        _count: { select: { enrollments: true, offerings: true } },
      },
    });
  }

  async findOne(id: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id },
      include: {
        department: { select: { id: true, name: true, batchNoun: true } },
        currentTerm: { select: { id: true, label: true, level: true, semesterNumber: true, sequence: true } },
        _count: { select: { enrollments: true, offerings: true, promotions: true } },
      },
    });
    if (!batch) throw new NotFoundException('Batch not found');
    return batch;
  }

  async update(id: string, dto: UpdateBatchDto) {
    await this.ensureExists(id);
    try {
      return await this.prisma.batch.update({
        where: { id },
        data: {
          code: dto.code?.trim(),
          collegeCode:
            dto.collegeCode === undefined ? undefined : dto.collegeCode.trim() || null,
          displayName: dto.displayName?.trim(),
          intakeYear: dto.intakeYear,
          isOpen: dto.isOpen,
          autoConfirm: dto.autoConfirm,
        },
      });
    } catch (error) {
      this.rethrowUnique(error);
    }
  }

  /** Open for registration/placement. */
  open(id: string) {
    return this.setLifecycle(id, { isOpen: true, status: BatchStatus.ACTIVE });
  }

  /** Stop accepting registrations without destroying the group. */
  close(id: string) {
    return this.setLifecycle(id, { isOpen: false, status: BatchStatus.CLOSED });
  }

  /** The roster: current members with their own term and status. */
  async members(id: string, actorRole: string) {
    await this.ensureExists(id);
    const rows = await this.prisma.enrollment.findMany({
      where: { batchId: id, validTo: null },
      orderBy: { validFrom: 'asc' },
      include: {
        student: {
          select: { id: true, fullName: true, email: true, phoneNumber: true },
        },
        term: { select: { id: true, label: true, level: true, semesterNumber: true } },
      },
    });
    return serializeEnrollments(rows, actorRole);
  }

  /**
   * Batches a registrant may land in: open, whose CURRENT term matches the
   * chosen year (level) and semester number (design section 4).
   */
  async available(departmentId: string, level: number, semesterNumber: number) {
    const rows = await this.prisma.batch.findMany({
      where: {
        departmentId,
        isOpen: true,
        currentTerm: { is: { level, semesterNumber } },
      },
      orderBy: { code: 'asc' },
      select: {
        // Public catalogue only: no internal ids, counts or flags.
        code: true,
        displayName: true,
        department: { select: { name: true } },
        currentTerm: { select: { label: true } },
      },
    });
    return rows.map((row) => ({
      code: row.code,
      displayName: row.displayName,
      department: row.department.name,
      termLabel: row.currentTerm?.label ?? null,
    }));
  }

  private async setLifecycle(
    id: string,
    data: Prisma.BatchUpdateInput,
  ) {
    await this.ensureExists(id);
    return this.prisma.batch.update({ where: { id }, data });
  }

  private async assertTermInDepartment(termId: string, departmentId: string) {
    const term = await this.prisma.curriculumTerm.findUnique({
      where: { id: termId },
      select: { departmentId: true },
    });
    if (!term) throw new NotFoundException('Curriculum term not found');
    if (term.departmentId !== departmentId) {
      throw new BadRequestException('Term is not in this department');
    }
  }

  private async ensureExists(id: string) {
    const batch = await this.prisma.batch.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!batch) throw new NotFoundException('Batch not found');
  }

  private rethrowUnique(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(
        'A batch with this code already exists in the department',
      );
    }
    throw error;
  }
}

/** The suggested default code: "{intakeYear}-A". */
export function defaultBatchCode(intakeYear: number): string {
  return `${intakeYear}-A`;
}
