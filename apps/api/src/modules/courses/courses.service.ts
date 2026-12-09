import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CreateCourseDto } from './dto/create-course.dto';
import { UpdateCourseDto } from './dto/update-course.dto';
import {
  PUBLIC_COURSE_SELECT,
  PUBLIC_COURSE_WHERE,
  canOpenCourse,
  courseWhereForActor,
  loadCourseVisibilityActor,
  materialWhereForActor,
  type CourseVisibilityActor,
} from './course-visibility';

interface CourseActor {
  id: string;
  role: string;
}

@Injectable()
export class CoursesService {
  constructor(private readonly prisma: PrismaService) {}

  // GET /courses?semesterId — PUBLIC. A guest sees the published sample; a
  // signed-in caller sees only what their role may open (see
  // course-visibility.ts). Authentication is optional here on purpose so the
  // public pages do not break; the rule only tightens for a real signed-in
  // student/teacher/admin.
  //
  // The response shape is the public catalogue (PUBLIC_COURSE_SELECT): the id
  // the link needs and the display text only. No teacher object/email, no
  // material counts, no internal foreign keys or timestamps — for every caller,
  // because this is a public endpoint.
  async findBySemester(semesterId: string, userId?: string | null) {
    const actor = await this.actorFor(userId);
    const where = actor ? courseWhereForActor(actor) : PUBLIC_COURSE_WHERE;

    return this.prisma.course.findMany({
      where: { semesterId, ...where },
      orderBy: { sortOrder: 'asc' },
      select: PUBLIC_COURSE_SELECT,
    });
  }

  // ADMIN — all courses in a semester including drafts
  async findBySemesterAdmin(semesterId: string) {
    return this.prisma.course.findMany({
      where: { semesterId, isArchived: false },
      orderBy: { sortOrder: 'asc' },
      include: {
        teacher: { select: { id: true, fullName: true } },
        _count: { select: { materials: true } },
      },
    });
  }

  // GET /courses/my-year — the signed-in caller's openable courses. The rule
  // lives in course-visibility.ts: a STUDENT gets their own department + year
  // (published only), a TEACHER gets their own courses, an ADMIN gets all.
  async findForActor(userId: string) {
    const actor = await this.actorFor(userId);
    if (!actor) return [];

    return this.prisma.course.findMany({
      where: courseWhereForActor(actor),
      orderBy: [{ createdAt: 'asc' }, { sortOrder: 'asc' }],
      include: {
        teacher: { select: { id: true, fullName: true } },
        semester: {
          select: {
            id: true,
            name: true,
            academicYear: { select: { id: true, label: true } },
          },
        },
        _count: { select: { materials: this.materialCount(actor) } },
      },
    });
  }

  async findByTeacher(teacherId: string) {
    return this.prisma.course.findMany({
      where: { teacherId, isArchived: false },
      orderBy: { createdAt: 'desc' },
      include: {
        semester: {
          select: {
            id: true,
            name: true,
            academicYear: { select: { id: true, label: true } },
          },
        },
        _count: { select: { materials: true } },
      },
    });
  }

  async findAllAdmin() {
    return this.prisma.course.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        teacher: { select: { id: true, fullName: true } },
        semester: {
          select: {
            id: true,
            name: true,
            academicYear: {
              select: {
                label: true,
                department: { select: { name: true } },
              },
            },
          },
        },
      },
    });
  }

  // GET /courses/:id — authenticated. An actor who may not open the course is
  // told it does not exist (404, never 403) so course existence is never
  // revealed. A student's material list is filtered exactly like the download
  // guard (see materials.service.getFilePathForStudent).
  async findOne(id: string, userId: string) {
    const actor = await this.actorFor(userId);
    if (!actor) throw new NotFoundException('Course not found');

    const course = await this.prisma.course.findUnique({
      where: { id },
      include: {
        teacher: { select: { id: true, fullName: true, email: true } },
        semester: {
          select: {
            id: true,
            name: true,
            academicYearId: true,
            academicYear: {
              select: {
                id: true,
                label: true,
                departmentId: true,
                department: { select: { id: true, name: true } },
              },
            },
          },
        },
        materials: {
          where: materialWhereForActor(actor),
          orderBy: { sortOrder: 'asc' },
          select: {
            id: true,
            title: true,
            type: true,
            youtubeUrl: true,
            isSample: true,
            isPublished: true,
            sortOrder: true,
            createdAt: true,
            uploadedBy: true,
          },
        },
      },
    });

    if (!course) throw new NotFoundException('Course not found');
    // Deliberately a 404, not a 403: never reveal that the course exists.
    if (!canOpenCourse(actor, course)) {
      throw new NotFoundException('Course not found');
    }

    return {
      ...course,
      materials: await this.withUploaderNames(course.materials),
    };
  }

  /** Loads the visibility actor, or null for a guest / unknown user. */
  private async actorFor(
    userId: string | null | undefined,
  ): Promise<CourseVisibilityActor | null> {
    if (!userId) return null;
    return loadCourseVisibilityActor(this.prisma, userId);
  }

  /**
   * `_count.materials` select: a student counts only published materials so
   * the badge matches what they can actually open; staff count everything.
   */
  private materialCount(actor: CourseVisibilityActor | null) {
    return actor?.role === 'STUDENT' ? { where: { isPublished: true } } : true;
  }

  async create(dto: CreateCourseDto) {
    const semester = await this.prisma.semester.findUnique({
      where: { id: dto.semesterId },
    });
    if (!semester) throw new NotFoundException('Semester not found');

    if (dto.teacherId) {
      await this.ensureTeacher(dto.teacherId);
    }

    return this.prisma.course.create({
      data: {
        semesterId: dto.semesterId,
        teacherId: dto.teacherId,
        title: dto.title,
        description: dto.description,
        isPublished: dto.isPublished ?? false,
      },
    });
  }

  async update(id: string, dto: UpdateCourseDto, actor: CourseActor) {
    const course = await this.ensureExists(id);

    if (actor.role === 'TEACHER') {
      if (course.teacherId !== actor.id) {
        throw new ForbiddenException('This course is not assigned to you');
      }
      if (dto.teacherId !== undefined) {
        throw new ForbiddenException('Teachers cannot reassign courses');
      }
    }

    if (dto.teacherId) {
      await this.ensureTeacher(dto.teacherId);
    }

    const result = await this.prisma.course.update({
      where: { id },
      data: dto,
    });
    return result;
  }

  async archive(id: string) {
    await this.ensureExists(id);
    return this.prisma.course.update({
      where: { id },
      data: { isArchived: true },
    });
  }

  private async ensureExists(id: string) {
    const course = await this.prisma.course.findUnique({ where: { id } });
    if (!course) throw new NotFoundException('Course not found');
    return course;
  }

  private async ensureTeacher(userId: string) {
    const teacher = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, role: true, isActive: true },
    });

    if (!teacher || teacher.role !== 'TEACHER' || !teacher.isActive) {
      throw new BadRequestException('Selected teacher is not valid');
    }
  }

  private async withUploaderNames<T extends { uploadedBy: string }>(
    materials: T[],
  ) {
    const uploaderIds = [...new Set(materials.map((m) => m.uploadedBy))];
    const uploaders = await this.prisma.user.findMany({
      where: { id: { in: uploaderIds } },
      select: { id: true, fullName: true },
    });
    const uploadersById = new Map(uploaders.map((u) => [u.id, u]));

    return materials.map((material) => ({
      ...material,
      uploader: uploadersById.get(material.uploadedBy) ?? null,
    }));
  }
}
