import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { AiService } from '../ai/ai.service';
import {
  CreateMaterialDto,
  MaterialTypeInput,
} from './dto/create-material.dto';
import { UpdateMaterialDto } from './dto/update-material.dto';
import {
  COURSE_AUDIENCE_SELECT,
  canOpenMaterial,
  courseWhereForActor,
  loadCourseVisibilityActor,
  loadOpenableMaterial,
  materialWhereForActor,
} from '../courses/course-visibility';
import {
  assertValidImageFile,
  assertValidPdfFile,
  detectAllowedImageMimeFile,
} from '../../common/utils/image-magic-bytes';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class MaterialsService {
  // Absolute path to our private uploads folder; never inside /public.
  private readonly uploadDir = path.join(process.cwd(), 'uploads', 'materials');

  constructor(
    private readonly prisma: PrismaService,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly aiService: AiService,
  ) {}

  // AI status/summary for a material. The material must be openable by the
  // caller (course visibility + the material's own published state for a
  // student), exactly like `findOne`; an unpublished or foreign material is
  // reported as missing so its existence — and its AI content — is never
  // revealed. A student who can open a published material still needs an
  // active subscription, enforced by SubscriptionGuard on the route.
  async getAiStatusForMaterial(materialId: string, userId: string) {
    await this.assertMaterialVisible(materialId, userId);
    return this.aiService.getStatus(materialId);
  }

  // Re-run AI generation. Teacher/admin only at the route, and here the caller
  // must manage the material's course (owner teacher, or an admin) — the same
  // ownership rule as update/remove — so a teacher cannot regenerate AI content
  // for another teacher's material. A draft may be regenerated: generation
  // never changes the material's published state.
  async regenerateAiForMaterial(
    materialId: string,
    userId: string,
    role: string,
  ) {
    await this.assertCanManageMaterial(materialId, userId, role);
    return this.aiService.regenerate(materialId);
  }

  /** Throws 404 unless the caller may open this material. */
  private async assertMaterialVisible(materialId: string, userId: string) {
    const actor = await loadCourseVisibilityActor(this.prisma, userId);
    const material = actor
      ? await loadOpenableMaterial(this.prisma, actor, materialId)
      : null;
    if (!material) throw new NotFoundException('Material not found');
    return material;
  }

  // List materials for a course without exposing internal file paths.
  //
  // Visibility is applied BEFORE anything is returned: the caller must be able
  // to open the course (course-visibility.ts). A course they may not open is
  // reported as 404, never as an empty list, so the endpoint reveals nothing.
  // A student is additionally limited to published materials, exactly like the
  // file-download guard.
  async findByCourse(courseId: string, userId: string) {
    const actor = await loadCourseVisibilityActor(this.prisma, userId);
    if (!actor) throw new NotFoundException('Course not found');

    const course = await this.prisma.course.findFirst({
      where: { id: courseId, ...courseWhereForActor(actor) },
      select: { id: true },
    });
    if (!course) throw new NotFoundException('Course not found');

    const materials = await this.prisma.material.findMany({
      where: { courseId, ...materialWhereForActor(actor) },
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
    });

    return this.withUploaderNames(materials);
  }

  async findOne(id: string, userId: string) {
    const material = await this.prisma.material.findUnique({
      where: { id },
      include: {
        course: { select: COURSE_AUDIENCE_SELECT },
      },
    });

    if (!material) throw new NotFoundException('Material not found');

    const actor = await loadCourseVisibilityActor(this.prisma, userId);
    if (!actor || !canOpenMaterial(actor, material.course, material)) {
      throw new NotFoundException('Material not found');
    }

    return this.stripFilePath(material);
  }

  async createWithFile(
    dto: CreateMaterialDto,
    uploadedFile: Express.Multer.File,
    uploadedBy: string,
    uploaderRole: string,
  ) {
    if (!uploadedFile) {
      throw new BadRequestException(
        'A file is required for PDF or IMAGE materials',
      );
    }

    let materialCreated = false;
    try {
      await this.assertCanManageCourse(dto.courseId, uploadedBy, uploaderRole);

      if (dto.type === MaterialTypeInput.YOUTUBE) {
        throw new BadRequestException(
          'YouTube materials do not take a file upload',
        );
      }

      if (dto.type === MaterialTypeInput.PDF) {
        assertValidPdfFile(uploadedFile.path);
      } else {
        assertValidImageFile(uploadedFile.path);
      }

      const material = await this.prisma.material.create({
        data: {
          courseId: dto.courseId,
          title: dto.title,
          type: dto.type,
          filePath: uploadedFile.filename,
          isPublished: dto.isPublished ?? true,
          uploadedBy,
        },
      });
      materialCreated = true;

      if (dto.type === MaterialTypeInput.PDF) {
        await this.aiService.enqueueGeneration(
          material.id,
          uploadedFile.filename,
        );
      }

      return this.stripFilePath(material);
    } catch (error) {
      if (!materialCreated) {
        fs.rm(uploadedFile.path, { force: true }, () => undefined);
      }
      throw error;
    }
  }

  async createYoutube(
    dto: CreateMaterialDto,
    uploadedBy: string,
    uploaderRole: string,
  ) {
    await this.assertCanManageCourse(dto.courseId, uploadedBy, uploaderRole);

    if (dto.type !== MaterialTypeInput.YOUTUBE) {
      throw new BadRequestException(
        'This endpoint only accepts YOUTUBE materials',
      );
    }

    if (!dto.youtubeUrl) {
      throw new BadRequestException(
        'youtubeUrl is required for YouTube materials',
      );
    }

    const material = await this.prisma.material.create({
      data: {
        courseId: dto.courseId,
        title: dto.title,
        type: dto.type,
        youtubeUrl: dto.youtubeUrl,
        isPublished: dto.isPublished ?? true,
        uploadedBy,
      },
    });

    return this.stripFilePath(material);
  }

  async update(
    id: string,
    dto: UpdateMaterialDto,
    userId: string,
    role: string,
  ) {
    await this.assertCanManageMaterial(id, userId, role);
    const material = await this.prisma.material.update({
      where: { id },
      data: dto,
    });
    return this.stripFilePath(material);
  }

  async remove(id: string, userId: string, role: string) {
    const material = await this.assertCanManageMaterial(id, userId, role);

    if (material.filePath) {
      const fullPath = path.join(this.uploadDir, material.filePath);
      fs.unlink(fullPath, () => {});
    }

    await this.prisma.material.delete({ where: { id } });
    return { message: 'Material deleted' };
  }

  async getFilePathForStudent(materialId: string, studentId: string) {
    const material = await this.prisma.material.findUnique({
      where: { id: materialId },
      include: {
        course: { select: COURSE_AUDIENCE_SELECT },
      },
    });

    if (!material) throw new NotFoundException('Material not found');

    // One rule for listing and opening. A material this caller may not open is
    // reported as missing (404), never as forbidden, so a different year's
    // material cannot be probed for existence. This is the same helper the
    // material list and the course list/detail use, so a listed file always
    // opens for a subscribed student and an unlisted file never does.
    const actor = await loadCourseVisibilityActor(this.prisma, studentId);
    if (!actor || !canOpenMaterial(actor, material.course, material)) {
      throw new NotFoundException('Material not found');
    }

    if (!material.filePath) {
      throw new BadRequestException('This material has no file');
    }

    if (actor.role === 'STUDENT') {
      await this.subscriptionsService.ensureActiveForStudent(
        studentId,
        actor.role,
      );
      // Record the view (best-effort) so progress reflects opened materials
      await this.prisma.progressRecord.upsert({
        where: { userId_materialId: { userId: studentId, materialId } },
        create: { userId: studentId, materialId },
        update: { viewedAt: new Date() },
      });
    }

    const fullPath = path.join(this.uploadDir, material.filePath);

    if (!fs.existsSync(fullPath)) {
      throw new NotFoundException('File no longer exists on the server');
    }

    const mimeType =
      material.type === 'PDF'
        ? 'application/pdf'
        : detectAllowedImageMimeFile(fullPath);
    if (!mimeType) {
      throw new NotFoundException('Stored image is invalid or corrupted');
    }

    return { fullPath, mimeType };
  }

  private isAdminRole(role: string) {
    return role === 'ADMIN' || role === 'SUPER_ADMIN';
  }

  private async assertCanManageCourse(
    courseId: string,
    userId: string,
    role: string,
  ) {
    const course = await this.ensureCourseExists(courseId);

    if (this.isAdminRole(role)) return course;
    if (role === 'TEACHER' && course.teacherId === userId) return course;

    throw new ForbiddenException('This course is not assigned to you');
  }

  private async assertCanManageMaterial(
    materialId: string,
    userId: string,
    role: string,
  ) {
    const material = await this.prisma.material.findUnique({
      where: { id: materialId },
      include: { course: { select: { teacherId: true } } },
    });

    if (!material) throw new NotFoundException('Material not found');
    if (this.isAdminRole(role)) return material;

    if (role === 'TEACHER' && material.course.teacherId === userId) {
      return material;
    }

    throw new ForbiddenException('This course is not assigned to you');
  }

  private async ensureCourseExists(courseId: string) {
    const course = await this.prisma.course.findUnique({
      where: { id: courseId },
    });
    if (!course) throw new NotFoundException('Course not found');
    return course;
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

  private stripFilePath(material: {
    filePath?: string | null;
    [key: string]: unknown;
  }) {
    const { filePath: _filePath, ...safe } = material;
    return safe;
  }
}
