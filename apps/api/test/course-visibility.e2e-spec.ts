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
import { FlashcardsController } from '../src/modules/flashcards/flashcards.controller';
import { FlashcardsService } from '../src/modules/flashcards/flashcards.service';
import { QuizController } from '../src/modules/quiz/quiz.controller';
import { QuizService } from '../src/modules/quiz/quiz.service';
import { SubscriptionsService } from '../src/modules/subscriptions/subscriptions.service';
import { SubscriptionGuard } from '../src/common/guards/subscription.guard';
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
    aiContentIds: string[];
    flashcardSetIds: string[];
    flashcardIds: string[];
    quizBankIds: string[];
    questionIds: string[];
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
    aiContentIds: [],
    flashcardSetIds: [],
    flashcardIds: [],
    quizBankIds: [],
    questionIds: [],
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
    // AI content attached to the published material1 (reachable) and to the
    // draft material2 (must stay hidden from a student until published).
    let setPublished = '';
    let setDraft = '';
    let cardPublished = ''; // a card in the published set
    let cardDraft = ''; // a card in the draft set
    let bankPublished = '';
    let bankDraft = '';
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
        controllers: [
          CoursesController,
          MaterialsController,
          FlashcardsController,
          QuizController,
        ],
        providers: [
          PrismaService,
          CoursesService,
          MaterialsService,
          FlashcardsService,
          QuizService,
          SubscriptionsService,
          SubscriptionGuard,
          JwtStrategy,
          {
            provide: AiService,
            useValue: {
              // The AI-flow tests assert the visibility guard in front of
              // getStatus; the value itself is irrelevant.
              getStatus: jest
                .fn()
                .mockImplementation((materialId: string) =>
                  prisma.aiContent.findUnique({
                    where: { materialId },
                    include: {
                      flashcardSet: { include: { cards: true } },
                      quizBank: { include: { questions: true } },
                    },
                  }),
                ),
              regenerate: jest.fn().mockResolvedValue({ status: 'PENDING' }),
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

      // ── AI content on a published and on a draft material ─────────
      // Both materials sit in course1; the only difference is the material's
      // published flag, which is what the AI-flow tests exercise.
      const createAiContent = async (materialId: string, label: string) => {
        const ai = await prisma.aiContent.create({
          data: {
            materialId,
            status: 'COMPLETED',
            summary: `${label} summary`,
            keyTopics: [label],
          },
          select: { id: true },
        });
        created.aiContentIds.push(ai.id);

        const set = await prisma.flashcardSet.create({
          data: {
            aiContentId: ai.id,
            title: `${label} flashcards`,
            cards: {
              create: [
                { front: `${label} Q`, back: `${label} A`, sortOrder: 0 },
              ],
            },
          },
          select: { id: true, cards: { select: { id: true } } },
        });
        created.flashcardSetIds.push(set.id);
        created.flashcardIds.push(set.cards[0].id);

        const bank = await prisma.quizBank.create({
          data: {
            aiContentId: ai.id,
            questions: {
              create: [
                {
                  text: `${label} question?`,
                  options: ['a', 'b'],
                  correctOption: 'a',
                  sortOrder: 0,
                },
              ],
            },
          },
          select: { id: true, questions: { select: { id: true } } },
        });
        created.quizBankIds.push(bank.id);
        created.questionIds.push(bank.questions[0].id);

        return { set, card: set.cards[0].id, bank };
      };

      const publishedAi = await createAiContent(material1, 'published');
      setPublished = publishedAi.set.id;
      cardPublished = publishedAi.card;
      bankPublished = publishedAi.bank.id;

      const draftAi = await createAiContent(material2, 'draft');
      setDraft = draftAi.set.id;
      cardDraft = draftAi.card;
      bankDraft = draftAi.bank.id;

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
      // AI content first: FlashcardSet/QuizBank are children of AiContent and
      // the relation is Restrict, so they must go before their parent.
      await prisma.flashcardReview.deleteMany({
        where: { flashcardSetId: { in: created.flashcardSetIds } },
      });
      await prisma.flashcard.deleteMany({
        where: { id: { in: created.flashcardIds } },
      });
      await prisma.flashcardSet.deleteMany({
        where: { id: { in: created.flashcardSetIds } },
      });
      await prisma.quizAttempt.deleteMany({
        where: { quiz: { quizBankId: { in: created.quizBankIds } } },
      });
      await prisma.quiz.deleteMany({
        where: { quizBankId: { in: created.quizBankIds } },
      });
      await prisma.question.deleteMany({
        where: { id: { in: created.questionIds } },
      });
      await prisma.quizBank.deleteMany({
        where: { id: { in: created.quizBankIds } },
      });
      await prisma.aiContent.deleteMany({
        where: { id: { in: created.aiContentIds } },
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

    // ── The Draft/Published toggle is owner-scoped ─────────────────
    describe('the material publish toggle is owner-scoped', () => {
      it('refuses a guest with no token (401)', async () => {
        await request(app.getHttpServer())
          .patch(`/api/v1/materials/${material1}`)
          .send({ isPublished: false })
          .expect(401);
      });

      it('refuses a student (403)', async () => {
        await patch(`/api/v1/materials/${material1}`, studentA1, {
          isPublished: false,
        }).expect(403);
        // The refusal must not have changed anything.
        const material = await prisma.material.findUnique({
          where: { id: material1 },
          select: { isPublished: true },
        });
        expect(material?.isPublished).toBe(true);
      });

      it('refuses a teacher who does not own the course (403)', async () => {
        await patch(`/api/v1/materials/${material1}`, teacher2, {
          isPublished: false,
        }).expect(403);
        const material = await prisma.material.findUnique({
          where: { id: material1 },
          select: { isPublished: true },
        });
        expect(material?.isPublished).toBe(true);
      });

      it('lets the owner teacher toggle and an admin toggle, and the student follows', async () => {
        const off = await patch(
          `/api/v1/materials/${material1}`,
          teacher1,
          { isPublished: false },
        ).expect(200);
        expect((off.body as { isPublished: boolean }).isPublished).toBe(false);

        const hiddenIds = (
          await get(`/api/v1/materials?courseId=${course1}`, studentA1).expect(
            200,
          )
        ).body.map((m: { id: string }) => m.id) as string[];
        expect(hiddenIds).not.toContain(material1);

        const on = await patch(`/api/v1/materials/${material1}`, admin, {
          isPublished: true,
        }).expect(200);
        expect((on.body as { isPublished: boolean }).isPublished).toBe(true);

        const shownIds = (
          await get(`/api/v1/materials?courseId=${course1}`, studentA1).expect(
            200,
          )
        ).body.map((m: { id: string }) => m.id) as string[];
        expect(shownIds).toContain(material1);
      });
    });

    // ── AI content must obey the same material visibility ──────────
    describe('AI content honours material visibility', () => {
      it('refuses a guest on the AI-status route (401)', async () => {
        await request(app.getHttpServer())
          .get(`/api/v1/materials/${material1}/ai-status`)
          .expect(401);
      });

      it('a subscribed student reads AI content for a published material', async () => {
        const { body } = await get(
          `/api/v1/materials/${material1}/ai-status`,
          studentA1,
        ).expect(200);
        expect((body as { status: string }).status).toBe('COMPLETED');
      });

      it('a student cannot read AI content for an unpublished material (404, no content)', async () => {
        const res = await get(
          `/api/v1/materials/${material2}/ai-status`,
          studentA1,
        ).expect(404);
        expect(JSON.stringify(res.body)).not.toMatch(/draft summary/);
      });

      it("a student cannot read AI content in another year's material (404)", async () => {
        await get(`/api/v1/materials/${material3}/ai-status`, studentA1).expect(
          404,
        );
      });

      it('the owner teacher can read AI content for their own draft material', async () => {
        await get(`/api/v1/materials/${material2}/ai-status`, teacher1).expect(
          200,
        );
      });

      it('another teacher cannot read AI content for a material they do not own (404)', async () => {
        await get(`/api/v1/materials/${material1}/ai-status`, teacher2).expect(
          404,
        );
      });

      it('refuses a guest on the flashcard list (401)', async () => {
        await request(app.getHttpServer())
          .get(`/api/v1/flashcards?courseId=${course1}`)
          .expect(401);
      });

      it('a student flashcard list excludes a draft material’s set', async () => {
        const ids = (
          await get(`/api/v1/flashcards?courseId=${course1}`, studentA1).expect(
            200,
          )
        ).body.map((s: { id: string }) => s.id) as string[];
        expect(ids).toContain(setPublished);
        expect(ids).not.toContain(setDraft);
      });

      it('a student flashcard list for a course they cannot open is 404', async () => {
        await get(`/api/v1/flashcards?courseId=${course2}`, studentA1).expect(
          404,
        );
      });

      it('a student cannot open a draft material’s flashcard set (404)', async () => {
        const res = await get(`/api/v1/flashcards/${setDraft}`, studentA1).expect(
          404,
        );
        expect(JSON.stringify(res.body)).not.toMatch(/draft Q|draft A/);
      });

      it('a student can open a published material’s flashcard set', async () => {
        const { body } = await get(
          `/api/v1/flashcards/${setPublished}`,
          studentA1,
        ).expect(200);
        expect((body as { cards: unknown[] }).cards.length).toBeGreaterThan(0);
      });

      it('a student cannot review a card in a draft material’s set (404)', async () => {
        await post(`/api/v1/flashcards/${setDraft}/review`, studentA1, {
          cardId: cardDraft,
          isKnown: true,
        }).expect(404);
      });

      it('a student quiz list excludes a draft material’s bank', async () => {
        const ids = (
          await get(`/api/v1/quizzes?courseId=${course1}`, studentA1).expect(200)
        ).body.map((b: { id: string }) => b.id) as string[];
        expect(ids).toContain(bankPublished);
        expect(ids).not.toContain(bankDraft);
      });

      it('a student quiz list for a course they cannot open is 404', async () => {
        await get(`/api/v1/quizzes?courseId=${course2}`, studentA1).expect(404);
      });

      it('a student cannot open a draft material’s quiz (404, no question text)', async () => {
        const res = await get(`/api/v1/quizzes/${bankDraft}`, studentA1).expect(
          404,
        );
        expect(JSON.stringify(res.body)).not.toMatch(/draft question/);
      });

      it('a student cannot submit an attempt to a draft material’s quiz (404)', async () => {
        await post(`/api/v1/quizzes/${bankDraft}/attempt`, studentA1, {
          answers: [],
        }).expect(404);
      });

      it('a student can open a published material’s quiz', async () => {
        await get(`/api/v1/quizzes/${bankPublished}`, studentA1).expect(200);
      });

      it('the owner teacher can run AI regeneration on their own draft material', async () => {
        await post(
          `/api/v1/materials/${material2}/ai-regenerate`,
          teacher1,
          {},
        ).expect(201);
      });

      it('another teacher cannot regenerate AI for a foreign material (403)', async () => {
        await post(`/api/v1/materials/${material1}/ai-regenerate`, teacher2, {
        }).expect(403);
      });

      it('a student cannot reach the teacher-only AI regeneration route (403)', async () => {
        await post(`/api/v1/materials/${material2}/ai-regenerate`, studentA1, {
        }).expect(403);
      });

      it('generating AI content never flips a material to published', async () => {
        await post(
          `/api/v1/materials/${material2}/ai-regenerate`,
          teacher1,
          {},
        ).expect(201);

        const material = await prisma.material.findUnique({
          where: { id: material2 },
          select: { isPublished: true },
        });
        expect(material?.isPublished).toBe(false);

        const ids = (
          await get(`/api/v1/materials?courseId=${course1}`, studentA1).expect(
            200,
          )
        ).body.map((m: { id: string }) => m.id) as string[];
        expect(ids).not.toContain(material2);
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
