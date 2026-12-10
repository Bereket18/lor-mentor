import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  normalizeSemesterCount,
  semesterNamesFor,
} from '../academic-years/semester-provisioning';
import { CreateSetupDepartmentDto } from './dto/create-setup-department.dto';
import { CreateSetupYearDto } from './dto/create-setup-year.dto';
import { CreateSetupCourseDto } from './dto/create-setup-course.dto';
import { CreateSetupPlanDto } from './dto/create-setup-plan.dto';

/**
 * The admin setup wizard (design sections 0.1 and 13, slice 1): create the
 * college's departments, years (with their semesters AND the CurriculumTerms
 * that wrap them), courses and subscription plans.
 *
 * Creating a year provisions `Department.semesterCount` semesters (the merged
 * hotfix behaviour) and one CurriculumTerm per semester in the SAME write, so a
 * new year is immediately usable by a batch and cannot be left half-built.
 * Reuses `semester-provisioning` so the wizard and the hotfix cannot drift.
 */
@Injectable()
export class SetupWizardService {
  constructor(private readonly prisma: PrismaService) {}

  /** A snapshot of what the wizard has created so far. */
  async status() {
    const [departments, years, terms, courses, plans, batches] =
      await Promise.all([
        this.prisma.department.count(),
        this.prisma.academicYear.count(),
        this.prisma.curriculumTerm.count(),
        this.prisma.course.count(),
        this.prisma.subscriptionPlan.count(),
        this.prisma.batch.count(),
      ]);
    return { departments, years, terms, courses, plans, batches };
  }

  async createDepartment(dto: CreateSetupDepartmentDto) {
    const name = dto.name.trim();
    const existing = await this.prisma.department.findUnique({
      where: { name },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException('A department with this name already exists');
    }
    try {
      return await this.prisma.department.create({
        data: {
          name,
          description: dto.description,
          semesterCount: normalizeSemesterCount(dto.semesterCount),
          batchNoun: dto.batchNoun?.trim() || 'batch',
          studentMayChooseBatch: dto.studentMayChooseBatch ?? false,
          allowEarlierTerms: dto.allowEarlierTerms ?? true,
          graduatedAccessDays: dto.graduatedAccessDays ?? 30,
        },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A department with this name already exists',
        );
      }
      throw error;
    }
  }

  /**
   * Create a year together with its semesters and CurriculumTerms. One
   * transaction, so a year is never left without its terms.
   */
  async createYear(dto: CreateSetupYearDto) {
    const department = await this.prisma.department.findUnique({
      where: { id: dto.departmentId },
      select: { id: true, semesterCount: true },
    });
    if (!department) throw new NotFoundException('Department not found');

    // Idempotent: a double-clicked "create year" must 409, not create a second
    // year. Check both the display label and, when supplied, the level number.
    const duplicateYear = await this.prisma.academicYear.findFirst({
      where: {
        departmentId: dto.departmentId,
        OR: [
          { label: dto.label.trim() },
          ...(dto.levelNumber ? [{ levelNumber: dto.levelNumber }] : []),
        ],
      },
      select: { id: true },
    });
    if (duplicateYear) {
      throw new ConflictException(
        'A year with this label or level already exists in the department',
      );
    }

    const semesterCount = normalizeSemesterCount(department.semesterCount);
    const names = semesterNamesFor(semesterCount);
    const level =
      dto.levelNumber ??
      (await this.prisma.academicYear.count({
        where: { departmentId: dto.departmentId },
      })) +
        1;

    const maxSequence =
      (
        await this.prisma.curriculumTerm.aggregate({
          where: { departmentId: dto.departmentId },
          _max: { sequence: true },
        })
      )._max.sequence ?? -1;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const year = await tx.academicYear.create({
          data: {
            departmentId: dto.departmentId,
            label: dto.label.trim(),
            levelNumber: level,
            semesters: { create: names.map((name) => ({ name })) },
          },
          include: { semesters: { orderBy: { name: 'asc' } } },
        });

        // One CurriculumTerm per semester, ordered per department.
        await tx.curriculumTerm.createMany({
          data: year.semesters.map((semester, index) => ({
            departmentId: dto.departmentId,
            semesterId: semester.id,
            level,
            semesterNumber: index + 1,
            sequence: maxSequence + 1 + index,
            label: `Year ${level} - Semester ${index + 1}`,
          })),
        });

        return tx.academicYear.findUnique({
          where: { id: year.id },
          include: {
            semesters: {
              orderBy: { name: 'asc' },
              include: { curriculumTerm: true },
            },
          },
        });
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'A term already exists for this level and semester number',
        );
      }
      throw error;
    }
  }

  async createCourse(dto: CreateSetupCourseDto) {
    const semester = await this.prisma.semester.findUnique({
      where: { id: dto.semesterId },
      select: { id: true },
    });
    if (!semester) throw new NotFoundException('Semester not found');

    const duplicateCourse = await this.prisma.course.findFirst({
      where: { semesterId: dto.semesterId, title: dto.title.trim() },
      select: { id: true },
    });
    if (duplicateCourse) {
      throw new ConflictException(
        'A course with this title already exists in the semester',
      );
    }

    if (dto.teacherId) {
      const teacher = await this.prisma.user.findUnique({
        where: { id: dto.teacherId },
        select: { id: true, role: true, isActive: true },
      });
      if (!teacher || teacher.role !== 'TEACHER' || !teacher.isActive) {
        throw new BadRequestException('Selected teacher is not valid');
      }
    }

    return this.prisma.course.create({
      data: {
        semesterId: dto.semesterId,
        title: dto.title.trim(),
        description: dto.description,
        teacherId: dto.teacherId,
      },
    });
  }

  async createPlan(dto: CreateSetupPlanDto) {
    // Idempotent: a double-clicked plan must 409, not create a twin.
    const name = dto.name.trim();
    const duplicate = await this.prisma.subscriptionPlan.findFirst({
      where: { name },
      select: { id: true },
    });
    if (duplicate) {
      throw new ConflictException('A plan with this name already exists');
    }
    return this.prisma.subscriptionPlan.create({
      data: {
        name,
        description: dto.description,
        priceETB: new Prisma.Decimal(dto.priceETB),
        durationMonths: dto.durationMonths,
        isActive: true,
      },
    });
  }
}
