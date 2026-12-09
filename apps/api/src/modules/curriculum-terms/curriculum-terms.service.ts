import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateCurriculumTermDto } from './dto/create-curriculum-term.dto';
import { UpdateCurriculumTermDto } from './dto/update-curriculum-term.dto';

/** One term to provision while creating a year (design section 3.1). */
export interface TermProvision {
  semesterId: string;
  level: number;
  semesterNumber: number;
  sequence: number;
  label: string;
}

/**
 * CurriculumTerm wraps an existing Semester so every Course keeps its
 * semesterId and its content does not move. Terms are ordered per department
 * (level + semesterNumber + sequence) and locked once any batch has reached
 * them (design section 3.1).
 */
@Injectable()
export class CurriculumTermsService {
  constructor(private readonly prisma: PrismaService) {}

  list(departmentId: string) {
    return this.prisma.curriculumTerm.findMany({
      where: { departmentId },
      orderBy: [{ sequence: 'asc' }, { level: 'asc' }, { semesterNumber: 'asc' }],
      include: {
        semester: { select: { id: true, name: true, academicYearId: true } },
      },
    });
  }

  async findOne(id: string) {
    const term = await this.prisma.curriculumTerm.findUnique({
      where: { id },
      include: {
        semester: { select: { id: true, name: true, academicYearId: true } },
        _count: { select: { batches: true, offerings: true, enrollments: true } },
      },
    });
    if (!term) throw new NotFoundException('Curriculum term not found');
    return term;
  }

  async create(dto: CreateCurriculumTermDto) {
    const semester = await this.prisma.semester.findUnique({
      where: { id: dto.semesterId },
      include: { academicYear: { select: { departmentId: true } } },
    });
    if (!semester) throw new NotFoundException('Semester not found');
    if (semester.academicYear.departmentId !== dto.departmentId) {
      throw new BadRequestException('Semester is not in this department');
    }

    const sequence =
      dto.sequence ??
      ((await this.prisma.curriculumTerm.aggregate({
        where: { departmentId: dto.departmentId },
        _max: { sequence: true },
      }))._max.sequence ?? -1) + 1;

    try {
      return await this.prisma.curriculumTerm.create({
        data: {
          departmentId: dto.departmentId,
          semesterId: dto.semesterId,
          level: dto.level,
          semesterNumber: dto.semesterNumber,
          sequence,
          label:
            dto.label?.trim() ||
            `Year ${dto.level} - Semester ${dto.semesterNumber}`,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A term already exists for this semester, or for this level and semester number',
        );
      }
      throw error;
    }
  }

  /** Edit a term's label/order. Refused once a batch has used the term. */
  async update(id: string, dto: UpdateCurriculumTermDto) {
    const term = await this.prisma.curriculumTerm.findUnique({
      where: { id },
      select: { id: true, isLocked: true },
    });
    if (!term) throw new NotFoundException('Curriculum term not found');
    if (term.isLocked) {
      throw new ConflictException(
        'This term is locked: a batch has already reached it',
      );
    }
    return this.prisma.curriculumTerm.update({
      where: { id },
      data: { label: dto.label, sequence: dto.sequence },
    });
  }

  /** Locks a term because a batch has reached it (called by the advance). */
  lock(id: string, tx: Prisma.TransactionClient = this.prisma) {
    return tx.curriculumTerm.update({
      where: { id },
      data: { isLocked: true },
    });
  }
}
