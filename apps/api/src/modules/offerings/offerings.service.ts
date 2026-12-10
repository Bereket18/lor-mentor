import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateOfferingDto } from './dto/create-offering.dto';

const OFFERING_INCLUDE = {
  course: { select: { id: true, title: true } },
  batch: { select: { id: true, code: true, displayName: true } },
  term: { select: { id: true, label: true, level: true, semesterNumber: true } },
  teachers: {
    include: { teacher: { select: { id: true, fullName: true, email: true } } },
  },
} satisfies Prisma.CourseOfferingInclude;

/**
 * Course offerings: delivery of one course to one batch at one term, with its
 * own teaching set, so the same course in two batches is two offerings with two
 * teaching sets (design section 8). Slice-1 scaffolding: CRUD, staffing and the
 * "next term's offerings, last term's teachers pre-filled" view the advance
 * wizard reads.
 */
@Injectable()
export class OfferingsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateOfferingDto) {
    const [course, batch, term] = await Promise.all([
      this.prisma.course.findUnique({ where: { id: dto.courseId }, select: { id: true } }),
      this.prisma.batch.findUnique({
        where: { id: dto.batchId },
        select: { id: true, departmentId: true },
      }),
      this.prisma.curriculumTerm.findUnique({
        where: { id: dto.curriculumTermId },
        select: { id: true, departmentId: true },
      }),
    ]);
    if (!course) throw new NotFoundException('Course not found');
    if (!batch) throw new NotFoundException('Batch not found');
    if (!term) throw new NotFoundException('Curriculum term not found');
    if (batch.departmentId !== term.departmentId) {
      throw new BadRequestException('The term is not in the batch department');
    }

    try {
      return await this.prisma.courseOffering.create({
        data: {
          courseId: dto.courseId,
          batchId: dto.batchId,
          curriculumTermId: dto.curriculumTermId,
          isPublished: dto.isPublished ?? false,
          copiedFromOfferingId: dto.copiedFromOfferingId ?? null,
          teachers: dto.teacherIds?.length
            ? {
                create: dto.teacherIds.map((teacherId, index) => ({
                  teacherId,
                  role: index === 0 ? 'LEAD' : 'CO_TEACHER',
                })),
              }
            : undefined,
        },
        include: OFFERING_INCLUDE,
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'This course already has an offering for the batch and term',
        );
      }
      throw error;
    }
  }

  list(batchId?: string, curriculumTermId?: string) {
    return this.prisma.courseOffering.findMany({
      where: {
        batchId: batchId || undefined,
        curriculumTermId: curriculumTermId || undefined,
      },
      orderBy: { createdAt: 'asc' },
      include: OFFERING_INCLUDE,
    });
  }

  async findOne(id: string) {
    const offering = await this.prisma.courseOffering.findUnique({
      where: { id },
      include: { ...OFFERING_INCLUDE, materials: true },
    });
    if (!offering) throw new NotFoundException('Offering not found');
    return offering;
  }

  async update(id: string, isPublished?: boolean) {
    await this.ensureExists(id);
    return this.prisma.courseOffering.update({
      where: { id },
      data: { isPublished },
      include: OFFERING_INCLUDE,
    });
  }

  async addTeacher(id: string, teacherId: string, role = 'LEAD') {
    await this.ensureExists(id);
    const teacher = await this.prisma.user.findUnique({
      where: { id: teacherId },
      select: { id: true, role: true, isActive: true },
    });
    if (!teacher || teacher.role !== 'TEACHER' || !teacher.isActive) {
      throw new BadRequestException('Selected teacher is not valid');
    }
    await this.prisma.courseOfferingTeacher.upsert({
      where: { offeringId_teacherId: { offeringId: id, teacherId } },
      update: { role },
      create: { offeringId: id, teacherId, role },
    });
    return this.findOne(id);
  }

  async removeTeacher(id: string, teacherId: string) {
    await this.ensureExists(id);
    await this.prisma.courseOfferingTeacher.deleteMany({
      where: { offeringId: id, teacherId },
    });
    return this.findOne(id);
  }

  /**
   * The advance preview's "next-term offerings with last term's teachers
   * pre-filled and missing teachers flagged" (design section 6, step 3). For
   * the target term it lists the batch's existing offerings; a course with no
   * offering yet falls back to the same course's teachers at the from-term as a
   * suggestion, and is flagged when nobody is assigned.
   */
  async previewForAdvance(
    batchId: string,
    fromTermId: string,
    toTermId: string | null,
  ) {
    if (!toTermId) return [];
    const [target, source] = await Promise.all([
      this.prisma.courseOffering.findMany({
        where: { batchId, curriculumTermId: toTermId },
        include: OFFERING_INCLUDE,
      }),
      this.prisma.courseOffering.findMany({
        where: { batchId, curriculumTermId: fromTermId },
        include: { teachers: { select: { teacherId: true, role: true } } },
      }),
    ]);
    const sourceTeachersByCourse = new Map(
      source.map((offering) => [
        offering.courseId,
        offering.teachers.map((t) => t.teacherId),
      ]),
    );
    return target.map((offering) => ({
      offeringId: offering.id,
      courseId: offering.courseId,
      courseTitle: offering.course.title,
      isPublished: offering.isPublished,
      teachers: offering.teachers.map((t) => t.teacherId),
      suggestedTeachers: sourceTeachersByCourse.get(offering.courseId) ?? [],
      missingTeacher: offering.teachers.length === 0,
    }));
  }

  private async ensureExists(id: string) {
    const offering = await this.prisma.courseOffering.findUnique({
      where: { id },
      select: { id: true },
    });
    if (!offering) throw new NotFoundException('Offering not found');
  }
}
