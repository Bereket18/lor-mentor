import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import * as fs from 'fs';
import * as path from 'path';
import { JwtStrategy } from '../src/common/strategies/jwt.strategy';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/modules/users/users.service';
import { AiService } from '../src/modules/ai/ai.service';
import { CoursesController } from '../src/modules/courses/courses.controller';
import { CoursesService } from '../src/modules/courses/courses.service';
import { MaterialsController } from '../src/modules/materials/materials.controller';
import { MaterialsService } from '../src/modules/materials/materials.service';
import { SubscriptionsService } from '../src/modules/subscriptions/subscriptions.service';
import { isDisposableDatabaseUrl } from '../src/common/utils/disposable-database';

/**
 * REAL-HTTP course/material visibility matrix.
 *
 * Boots the courses and materials controllers, the guards, the JWT strategy and
 * the real Prisma client against a **disposable Postgres**, then asserts the
 * exact answer a Year 1 / Year 2 student, a teacher and an admin get. This is
 * the regression guard for "a student must never see another year's courses or
 * materials, and the list endpoint must agree with the download guard".
 *
 * Skipped unless DATABASE_URL names a disposable database (see
 * src/common/utils/disposable-database.ts), so it can never touch a real one.
 *
 * Run:
 *   $env:DATABASE_URL = "postgresql://.../lor_course_visibility..."
 *   cd apps/api && npx jest --config ./test/jest-e2e.json course-visibility
 */
jest.setTimeout(120_000);

const DATABASE_URL = process.env.DATABASE_URL ?? '';
const DISPOSABLE_DB = isDisposableDatabaseUrl(DATABASE_URL);

if (!DATABASE_URL || !DISPOSABLE_DB) {
  describe.skip('Course/material visibility matrix (set DATABASE_URL to a disposable database)', () => {
    it('skipped', () => undefined);
  });
} else {
  const JWT_SECRET = 'course-visibility-e2e-secret';

  interface Seeded {
    departmentIds: string[];
    academicYearIds: string[];
    semesterIds: string[];
    courseIds: string[];
    materialIds: string[];
    userIds: string[];
    subscriptionIds: string[];
    planId: string | null;
  }

  const created: Seeded = {
    departmentIds: [],
    academicYearIds: [],
    semesterIds: [],
    courseIds: [],
    materialIds: [],
    userIds: [],
    subscriptionIds: [],
    planId: null,
  };

  describe('Course/material visibility matrix (real HTTP, disposable Postgres)', () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let jwt: JwtService;

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const uploadDir = path.join(process.cwd(), 'uploads', 'materials');
    const filesWritten: string[] = [];

    // The fixture IDs used by the assertions.
    let deptA = '';
    let deptB = '';
    let yearA1 = '';
    let yearA2 = '';
    let yearB1 = '';
    let semA1 = '';
    let semA2 = '';
    let semB1 = '';
    let course1 = ''; // semA1, teacher1, published
    let course2 = ''; // semA2, teacher2, published
    let course3 = ''; // semA1, teacher1, draft
    let course4 = ''; // semB1, teacher2, published
    let material1 = ''; // course1, published, has file
    let material2 = ''; // course1, unpublished, has file
    let material3 = ''; // course2, published, has file
    let studentA1 = ''; // deptA / yearA1, subscribed
    let studentA1NoSub = ''; // deptA / yearA1, unsubscribed
    let studentA2 = ''; // deptA / yearA2
    let studentB = ''; // deptB / yearB1
    let teacher1 = '';
    let teacher2 = '';
    let admin = '';

    const usersServiceStub = {
      findById: (id: string) =>
        prisma.user.findUnique({
          where: { id },
          select: {
            id: true,
            email: true,
            fullName: true,
            role: true,
            phoneNumber: true,
            avatarPath: true,
            isActive: true,
            isEmailVerified: true,
            isAnatomyReviewer: true,
            createdAt: true,
            // Must mirror UsersService.findById: JwtStrategy.validate reads
            // sessionVersion, so omitting it makes every hand-signed token 401.
            sessionVersion: true,
            passwordLoginEnabled: true,
            profileCompletedAt: true,
          },
        }),
    };

    beforeAll(async () => {
      process.env.JWT_ACCESS_SECRET = JWT_SECRET;
      process.env.DATABASE_URL = DATABASE_URL;

      const moduleRef = await Test.createTestingModule({
        imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true })],
        controllers: [CoursesController, MaterialsController],
        providers: [
          PrismaService,
          CoursesService,
          MaterialsService,
          SubscriptionsService,
          JwtStrategy,
          {
            provide: AiService,
            useValue: {
              getStatus: jest.fn(),
              regenerate: jest.fn(),
              enqueueGeneration: jest.fn().mockResolvedValue(undefined),
            },
          },
          { provide: UsersService, useValue: usersServiceStub },
        ],
      }).compile();

      app = moduleRef.createNestApplication();
      prisma = app.get(PrismaService);
      app.use(cookieParser());
      app.setGlobalPrefix('api/v1');
      app.useGlobalPipes(
        new ValidationPipe({
          whitelist: true,
          forbidNonWhitelisted: true,
          transform: true,
        }),
      );
      await app.init();

      jwt = new JwtService();

      // ── Academic structure ────────────────────────────────────────
      const departmentA = await prisma.department.create({
        data: { name: `Dept A ${suffix}` },
      });
      const departmentB = await prisma.department.create({
        data: { name: `Dept B ${suffix}` },
      });
      deptA = departmentA.id;
      deptB = departmentB.id;
      created.departmentIds.push(deptA, deptB);

      const yA1 = await prisma.academicYear.create({
        data: { departmentId: deptA, label: 'Year 1' },
      });
      const yA2 = await prisma.academicYear.create({
        data: { departmentId: deptA, label: 'Year 2' },
      });
      const yB1 = await prisma.academicYear.create({
        data: { departmentId: deptB, label: 'Year 1' },
      });
      yearA1 = yA1.id;
      yearA2 = yA2.id;
      yearB1 = yB1.id;
      created.academicYearIds.push(yearA1, yearA2, yearB1);

      const sA1 = await prisma.semester.create({
        data: { academicYearId: yearA1, name: 'Semester 1' },
      });
      const sA2 = await prisma.semester.create({
        data: { academicYearId: yearA2, name: 'Semester 1' },
      });
      const sB1 = await prisma.semester.create({
        data: { academicYearId: yearB1, name: 'Semester 1' },
      });
      semA1 = sA1.id;
      semA2 = sA2.id;
      semB1 = sB1.id;
      created.semesterIds.push(semA1, semA2, semB1);

      // ── Users ─────────────────────────────────────────────────────
      const createUser = async (
        label: string,
        role: 'STUDENT' | 'TEACHER' | 'ADMIN',
        departmentId: string | null,
        academicYearId: string | null,
      ) => {
        const user = await prisma.user.create({
          data: {
            email: `${label}-${suffix}@example.test`,
            passwordHash: 'not-a-real-hash',
            fullName: label,
            role,
            departmentId,
            academicYearId,
            isActive: true,
            isEmailVerified: true,
          },
          select: { id: true },
        });
        created.userIds.push(user.id);
        return user.id;
      };

      teacher1 = await createUser('teacher-1', 'TEACHER', deptA, null);
      teacher2 = await createUser('teacher-2', 'TEACHER', deptA, null);
      admin = await createUser('admin-1', 'ADMIN', null, null);
      studentA1 = await createUser('student-a1', 'STUDENT', deptA, yearA1);
      studentA1NoSub = await createUser(
        'student-a1-nosub',
        'STUDENT',
        deptA,
        yearA1,
      );
      studentA2 = await createUser('student-a2', 'STUDENT', deptA, yearA2);
      studentB = await createUser('student-b', 'STUDENT', deptB, yearB1);

      // ── Courses ───────────────────────────────────────────────────
      const createCourse = async (
        title: string,
        semesterId: string,
        teacherId: string,
        isPublished: boolean,
      ) => {
        const course = await prisma.course.create({
          data: { semesterId, teacherId, title, isPublished },
          select: { id: true },
        });
        created.courseIds.push(course.id);
        return course.id;
      };

      course1 = await createCourse('Course 1', semA1, teacher1, true);
      course2 = await createCourse('Course 2', semA2, teacher2, true);
      course3 = await createCourse('Course 3 Draft', semA1, teacher1, false);
      course4 = await createCourse('Course 4', semB1, teacher2, true);

      // ── Materials with real files ─────────────────────────────────
      if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

      const writeFile = (name: string) => {
        const filename = `${suffix}-${name}`;
        fs.writeFileSync(
          path.join(uploadDir, filename),
          Buffer.from('%PDF-1.4\n% e2e fixture\n%%EOF\n'),
        );
        filesWritten.push(filename);
        return filename;
      };

      const createMaterial = async (
        title: string,
        courseId: string,
        isPublished: boolean,
      ) => {
        const material = await prisma.material.create({
          data: {
            courseId,
            title,
            type: 'PDF',
            filePath: writeFile(`${title.replace(/\s+/g, '-')}.pdf`),
            isPublished,
            uploadedBy: teacher1,
          },
          select: { id: true },
        });
        created.materialIds.push(material.id);
        return material.id;
      };

      material1 = await createMaterial('Material One', course1, true);
      material2 = await createMaterial('Material Two', course1, false);
      material3 = await createMaterial('Material Three', course2, true);

      // ── Subscription for the subscribed student ───────────────────
      const plan = await prisma.subscriptionPlan.create({
        data: {
          name: `Plan ${suffix}`,
          priceETB: 100,
          durationMonths: 1,
          isActive: true,
        },
        select: { id: true },
      });
      created.planId = plan.id;
      const subscription = await prisma.subscription.create({
        data: {
          userId: studentA1,
          planId: plan.id,
          status: 'ACTIVE',
          startDate: new Date(Date.now() - 86_400_000),
          endDate: new Date(Date.now() + 30 * 86_400_000),
        },
        select: { id: true },
      });
      created.subscriptionIds.push(subscription.id);
    });

    afterAll(async () => {
      if (!prisma) return;
      // The support e2e notifies every ADMIN/SUPER_ADMIN, and it runs in the
      // same disposable database under --maxWorkers=2, so it can notify the
      // admin this suite created. Clear those notifications before the users.
      await prisma.notification.deleteMany({
        where: { userId: { in: created.userIds } },
      });
      await prisma.progressRecord.deleteMany({
        where: {
          OR: [
            { materialId: { in: created.materialIds } },
            { userId: { in: created.userIds } },
          ],
        },
      });
      await prisma.material.deleteMany({
        where: { id: { in: created.materialIds } },
      });
      await prisma.course.deleteMany({
        where: { id: { in: created.courseIds } },
      });
      await prisma.semester.deleteMany({
        where: { id: { in: created.semesterIds } },
      });
      await prisma.academicYear.deleteMany({
        where: { id: { in: created.academicYearIds } },
      });
      await prisma.subscription.deleteMany({
        where: { id: { in: created.subscriptionIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } });
      if (created.planId) {
        await prisma.subscriptionPlan.delete({
          where: { id: created.planId },
        });
      }
      await prisma.department.deleteMany({
        where: { id: { in: created.departmentIds } },
      });
      for (const filename of filesWritten) {
        fs.rmSync(path.join(uploadDir, filename), { force: true });
      }
      // Destroy keep-alive sockets so the Jest worker exits promptly.
      const server = app.getHttpServer() as unknown as {
        closeAllConnections?: () => void;
      };
      server.closeAllConnections?.();
      await app.close();
    });

    function cookieFor(userId: string): string {
      const token = jwt.sign({ sub: userId }, { secret: JWT_SECRET });
      return `access_token=${token}`;
    }

    const get = (url: string, userId?: string) => {
      const req = request(app.getHttpServer()).get(url);
      return userId ? req.set('Cookie', cookieFor(userId)) : req;
    };

    const post = (url: string, userId: string, body?: object) =>
      request(app.getHttpServer())
        .post(url)
        .set('Cookie', cookieFor(userId))
        .send(body);

    const patch = (url: string, userId: string, body?: object) =>
      request(app.getHttpServer())
        .patch(url)
        .set('Cookie', cookieFor(userId))
        .send(body);

    // ── Requirement 1 + 2: course list and detail ─────────────────
    describe('GET /courses/:id requires authentication', () => {
      it('401 unauthenticated', async () => {
        await request(app.getHttpServer())
          .get(`/api/v1/courses/${course1}`)
          .expect(401);
      });
    });

    describe('student course list is scoped to department AND year', () => {
      it('Year 1 student sees their own year only', async () => {
        const { body } = await get('/api/v1/courses/my-year', studentA1).expect(
          200,
        );
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toContain(course1);
        expect(ids).not.toContain(course2); // other year, same dept
        expect(ids).not.toContain(course3); // own year but draft
        expect(ids).not.toContain(course4); // other department
      });

      it('Year 2 student sees their own year only', async () => {
        const { body } = await get('/api/v1/courses/my-year', studentA2).expect(
          200,
        );
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toContain(course2);
        expect(ids).not.toContain(course1);
        expect(ids).not.toContain(course4);
      });

      it('a student in another department sees only their own department', async () => {
        const { body } = await get('/api/v1/courses/my-year', studentB).expect(
          200,
        );
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toContain(course4);
        expect(ids).not.toContain(course1);
        expect(ids).not.toContain(course2);
      });

      it('a teacher sees their own courses only', async () => {
        const { body } = await get('/api/v1/courses/my-year', teacher1).expect(
          200,
        );
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toContain(course1);
        expect(ids).toContain(course3); // own draft is fine for the owner
        expect(ids).not.toContain(course2);
        expect(ids).not.toContain(course4);
      });

      it('an admin sees every course', async () => {
        const { body } = await get('/api/v1/courses/my-year', admin).expect(200);
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toEqual(
          expect.arrayContaining([course1, course2, course3, course4]),
        );
      });
    });

    describe('GET /courses/:id applies the same visibility', () => {
      it('403 would leak existence — a student outside the year gets 404', async () => {
        await get(`/api/v1/courses/${course2}`, studentA1).expect(404);
      });

      it('a student outside the department gets 404', async () => {
        await get(`/api/v1/courses/${course4}`, studentA1).expect(404);
      });

      it('a student cannot open a draft in their own year', async () => {
        await get(`/api/v1/courses/${course3}`, studentA1).expect(404);
      });

      it('a student can open their own published course', async () => {
        const { body } = await get(`/api/v1/courses/${course1}`, studentA1)
          .expect(200);
        expect((body as { id: string }).id).toBe(course1);
      });

      it('a teacher gets 404 for a course they do not own', async () => {
        await get(`/api/v1/courses/${course2}`, teacher1).expect(404);
      });

      it('the owner teacher and an admin can open a draft', async () => {
        await get(`/api/v1/courses/${course3}`, teacher1).expect(200);
        await get(`/api/v1/courses/${course3}`, admin).expect(200);
      });
    });

    // ── Requirement 1: the still-public list, gated for signed-in users ──
    describe('GET /courses?semesterId keeps the public sample but gates students', () => {
      it('a guest sees published courses in the semester', async () => {
        const { body } = await get(`/api/v1/courses?semesterId=${semA1}`).expect(
          200,
        );
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toContain(course1);
        expect(ids).not.toContain(course3); // draft is never public
      });

      it('a Year 1 student querying Year 2 gets nothing', async () => {
        const { body } = await get(
          `/api/v1/courses?semesterId=${semA2}`,
          studentA1,
        ).expect(200);
        expect(body as unknown[]).toHaveLength(0);
      });

      it('a Year 1 student querying their own semester gets their course', async () => {
        const { body } = await get(
          `/api/v1/courses?semesterId=${semA1}`,
          studentA1,
        ).expect(200);
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toContain(course1);
        expect(ids).not.toContain(course3);
      });

      it('a Year 2 student querying Year 2 gets their course', async () => {
        const { body } = await get(
          `/api/v1/courses?semesterId=${semA2}`,
          studentA2,
        ).expect(200);
        const ids = (body as { id: string }[]).map((c) => c.id);
        expect(ids).toContain(course2);
      });
    });

    // ── Requirement 2: the public list is a catalogue, nothing internal ──
    describe('GET /courses?semesterId returns only the public catalogue fields', () => {
      it('a guest gets exactly id, title, description and coverImage — no teacher, no counts, no internal ids', async () => {
        const { body } = await get(`/api/v1/courses?semesterId=${semA1}`).expect(
          200,
        );
        const rows = body as Record<string, unknown>[];
        const target = rows.find((c) => c.id === course1);
        expect(target).toBeDefined();

        // The exact returned field set, order-insensitive: a regression guard
        // against a future `include` quietly re-adding teacher or counts.
        expect(Object.keys(target!).sort()).toEqual(
          ['coverImage', 'description', 'id', 'title'].sort(),
        );

        // The specific leaks the review called out.
        expect(target).not.toHaveProperty('teacher');
        expect(target).not.toHaveProperty('teacherId');
        expect(target).not.toHaveProperty('_count');
        expect(target).not.toHaveProperty('semesterId');
        expect(target).not.toHaveProperty('isArchived');
        expect(target).not.toHaveProperty('createdAt');
        expect(JSON.stringify(target)).not.toMatch(/email/i);
      });

      it('a signed-in student gets the same catalogue shape', async () => {
        const { body } = await get(
          `/api/v1/courses?semesterId=${semA1}`,
          studentA1,
        ).expect(200);
        const rows = body as Record<string, unknown>[];
        const target = rows.find((c) => c.id === course1);
        expect(target).toBeDefined();
        expect(Object.keys(target!).sort()).toEqual(
          ['coverImage', 'description', 'id', 'title'].sort(),
        );
      });
    });

    // ── Requirement 3: material list agrees with the download guard ──
    describe('GET /materials?courseId applies course visibility', () => {
      it('requires authentication', async () => {
        await request(app.getHttpServer())
          .get(`/api/v1/materials?courseId=${course1}`)
          .expect(401);
      });

      it('a student outside the year gets 404 for the course', async () => {
        await get(`/api/v1/materials?courseId=${course2}`, studentA1).expect(
          404,
        );
      });

      it('a student sees only published materials of a course they may open', async () => {
        const { body } = await get(
          `/api/v1/materials?courseId=${course1}`,
          studentA1,
        ).expect(200);
        const ids = (body as { id: string }[]).map((m) => m.id);
        expect(ids).toContain(material1);
        expect(ids).not.toContain(material2); // material-level unpublished
      });

      it('the owner teacher and an admin see every material, including drafts', async () => {
        const teacherBody = (
          await get(`/api/v1/materials?courseId=${course1}`, teacher1).expect(
            200,
          )
        ).body as { id: string }[];
        expect(teacherBody.map((m) => m.id)).toEqual(
          expect.arrayContaining([material1, material2]),
        );

        const adminBody = (
          await get(`/api/v1/materials?courseId=${course1}`, admin).expect(200)
        ).body as { id: string }[];
        expect(adminBody.map((m) => m.id)).toEqual(
          expect.arrayContaining([material1, material2]),
        );
      });

      it('a teacher cannot list another teacher’s course', async () => {
        await get(`/api/v1/materials?courseId=${course2}`, teacher1).expect(
          404,
        );
      });

      it("a student's course detail hides the unpublished material too", async () => {
        const { body } = await get(`/api/v1/courses/${course1}`, studentA1)
          .expect(200);
        const ids = (body as { materials: { id: string }[] }).materials.map(
          (m) => m.id,
        );
        expect(ids).toContain(material1);
        expect(ids).not.toContain(material2);
      });

      it('the list exposes isPublished so a teacher can see the draft state', async () => {
        const body = (
          await get(`/api/v1/materials?courseId=${course1}`, teacher1).expect(
            200,
          )
        ).body as { id: string; isPublished: boolean }[];
        expect(body.find((m) => m.id === material1)?.isPublished).toBe(true);
        expect(body.find((m) => m.id === material2)?.isPublished).toBe(false);
      });
    });

    // ── Requirement 1: the teacher's publish switch ──
    describe('material publish state is teacher-controlled and defaults to published', () => {
      let defaultPublished = '';
      let explicitDraft = '';

      it('a YouTube upload with no isPublished flag is published', async () => {
        const body = (
          await post('/api/v1/materials/youtube', teacher1, {
            courseId: course1,
            title: 'Default published video',
            type: 'YOUTUBE',
            youtubeUrl: 'https://www.youtube.com/watch?v=default01',
          }).expect(201)
        ).body as { id: string; isPublished: boolean };
        defaultPublished = body.id;
        created.materialIds.push(body.id);
        expect(body.isPublished).toBe(true);
      });

      it('a YouTube upload with isPublished false is a draft', async () => {
        const body = (
          await post('/api/v1/materials/youtube', teacher1, {
            courseId: course1,
            title: 'Draft video',
            type: 'YOUTUBE',
            youtubeUrl: 'https://www.youtube.com/watch?v=draft02',
            isPublished: false,
          }).expect(201)
        ).body as { id: string; isPublished: boolean };
        explicitDraft = body.id;
        created.materialIds.push(body.id);
        expect(body.isPublished).toBe(false);
      });

      it('a student sees the published upload but not the draft', async () => {
        const ids = (
          await get(`/api/v1/materials?courseId=${course1}`, studentA1).expect(
            200,
          )
        ).body.map((m: { id: string }) => m.id) as string[];
        expect(ids).toContain(defaultPublished);
        expect(ids).not.toContain(explicitDraft);
      });

      it('the teacher toggling a draft to published makes it visible', async () => {
        const { body } = await patch(
          `/api/v1/materials/${explicitDraft}`,
          teacher1,
          { isPublished: true },
        ).expect(200);
        expect((body as { isPublished: boolean }).isPublished).toBe(true);

        const ids = (
          await get(`/api/v1/materials?courseId=${course1}`, studentA1).expect(
            200,
          )
        ).body.map((m: { id: string }) => m.id) as string[];
        expect(ids).toContain(explicitDraft);
      });
    });

    describe('file download agrees with the list', () => {
      it('a subscribed student opens every listed file', async () => {
        await get(`/api/v1/materials/${material1}/file`, studentA1).expect(200);
      });

      it('an unlisted (unpublished) material is not reachable', async () => {
        await get(`/api/v1/materials/${material2}/file`, studentA1).expect(404);
      });

      it("a material in another year's course is not reachable", async () => {
        await get(`/api/v1/materials/${material3}/file`, studentA1).expect(404);
      });

      it('an unsubscribed student is forbidden (403), not leaked', async () => {
        await get(`/api/v1/materials/${material1}/file`, studentA1NoSub).expect(
          403,
        );
      });

      it('the owner teacher and an admin can open any material of the course', async () => {
        await get(`/api/v1/materials/${material1}/file`, teacher1).expect(200);
        await get(`/api/v1/materials/${material2}/file`, teacher1).expect(200);
        await get(`/api/v1/materials/${material3}/file`, admin).expect(200);
      });
    });
  });
}
