import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { App } from 'supertest/types';
import * as crypto from 'crypto';
import { JwtStrategy } from '../src/common/strategies/jwt.strategy';
import { isDisposableDatabaseUrl } from '../src/common/utils/disposable-database';
import { PrismaService } from '../src/prisma/prisma.service';
import { UsersService } from '../src/modules/users/users.service';
import { BatchesController } from '../src/modules/batches/batches.controller';
import { BatchesService } from '../src/modules/batches/batches.service';
import { CurriculumTermsController } from '../src/modules/curriculum-terms/curriculum-terms.controller';
import { CurriculumTermsService } from '../src/modules/curriculum-terms/curriculum-terms.service';
import { EnrollmentsController } from '../src/modules/enrollments/enrollments.controller';
import { EnrollmentLedgerService } from '../src/modules/enrollments/enrollment-ledger.service';
import { OfferingsController } from '../src/modules/offerings/offerings.controller';
import { OfferingsService } from '../src/modules/offerings/offerings.service';
import { PromotionsController } from '../src/modules/promotions/promotions.controller';
import { PromotionsService } from '../src/modules/promotions/promotions.service';
import { SetupWizardController } from '../src/modules/setup-wizard/setup-wizard.controller';
import { SetupWizardService } from '../src/modules/setup-wizard/setup-wizard.service';

/**
 * The academic route surface, over REAL HTTP against a disposable Postgres
 * (design sections 10 and 14).
 *
 * Asserts the whole contract a reviewer cares about:
 *  - with ACADEMIC_BATCHES_ENABLED off, all 33 routes answer 404 for everyone;
 *  - with it on, manage routes accept ADMIN/SUPER_ADMIN/REGISTRAR and refuse
 *    STUDENT/TEACHER, setup routes accept only the two administrators (the
 *    registrar is refused), /enrollments/me accepts any signed-in role, and
 *    /batches/available is public;
 *  - the public catalogue sends Cache-Control and never leaks ids or counts.
 *
 * Skipped unless DATABASE_URL names a disposable database (see
 * src/common/utils/disposable-database.ts), so it can never touch a real one.
 */
jest.setTimeout(120_000);

const DATABASE_URL = process.env.DATABASE_URL ?? '';
const DISPOSABLE_DB = isDisposableDatabaseUrl(DATABASE_URL);

if (!DATABASE_URL || !DISPOSABLE_DB) {
  describe.skip('Academic route matrix (set DATABASE_URL to a disposable database)', () => {
    it('skipped', () => undefined);
  });
} else {
  const JWT_SECRET = 'academic-routes-e2e-secret';

  type Method = 'get' | 'post' | 'patch' | 'delete';
  type Cap = 'public' | 'auth' | 'manage' | 'setup';

  interface RouteCase {
    method: Method;
    path: string;
    cap: Cap;
    body?: () => object;
  }

  const ALLOWED: Record<Cap, string[]> = {
    public: [],
    auth: ['STUDENT', 'TEACHER', 'ADMIN', 'REGISTRAR'],
    manage: ['ADMIN', 'SUPER_ADMIN', 'REGISTRAR'],
    setup: ['ADMIN', 'SUPER_ADMIN'],
  };
  const DENIED: Record<Cap, string[]> = {
    public: [],
    auth: [],
    manage: ['STUDENT', 'TEACHER'],
    setup: ['REGISTRAR', 'STUDENT', 'TEACHER'],
  };

  describe('Academic route matrix (real HTTP, disposable Postgres)', () => {
    let app: INestApplication<App>;
    let prisma: PrismaService;
    let jwt: JwtService;

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const departmentIds: string[] = [];
    const userIds: string[] = [];
    const planIds: string[] = [];

    let dept = '';
    let term1 = '';
    let term2 = '';
    let semester3 = '';
    let batchMain = '';
    let batchMatrix = '';
    let course = '';
    let superadmin = '';
    let admin = '';
    let registrar = '';
    let teacher = '';
    let student = '';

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
            sessionVersion: true,
            passwordLoginEnabled: true,
            profileCompletedAt: true,
          },
        }),
    };

    beforeAll(async () => {
      process.env.JWT_ACCESS_SECRET = JWT_SECRET;
      process.env.DATABASE_URL = DATABASE_URL;
      process.env.ACADEMIC_BATCHES_ENABLED = 'false';

      const moduleRef = await Test.createTestingModule({
        controllers: [
          BatchesController,
          CurriculumTermsController,
          EnrollmentsController,
          OfferingsController,
          PromotionsController,
          SetupWizardController,
        ],
        providers: [
          PrismaService,
          BatchesService,
          CurriculumTermsService,
          EnrollmentLedgerService,
          OfferingsService,
          PromotionsService,
          SetupWizardService,
          JwtStrategy,
          { provide: UsersService, useValue: usersServiceStub },
          {
            provide: ConfigService,
            useValue: {
              get: (key: string) => process.env[key],
            },
          },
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

      const department = await prisma.department.create({
        data: { name: `Matrix dept ${suffix}` },
      });
      dept = department.id;
      departmentIds.push(dept);

      const year = await prisma.academicYear.create({
        data: { departmentId: dept, label: 'Year 1' },
      });
      const createSemester = async (name: string) => {
        const semester = await prisma.semester.create({
          data: { academicYearId: year.id, name },
        });
        return semester.id;
      };
      const s1 = await createSemester('Semester 1');
      const s2 = await createSemester('Semester 2');
      semester3 = await createSemester('Semester 3');

      const createTerm = async (
        semesterId: string,
        level: number,
        semesterNumber: number,
        sequence: number,
      ) => {
        const term = await prisma.curriculumTerm.create({
          data: {
            departmentId: dept,
            semesterId,
            level,
            semesterNumber,
            sequence,
            label: `Year ${level} - Semester ${semesterNumber}`,
          },
        });
        return term.id;
      };
      term1 = await createTerm(s1, 1, 1, 0);
      term2 = await createTerm(s2, 1, 2, 1);

      const createBatch = async (code: string, termId: string) => {
        const batch = await prisma.batch.create({
          data: {
            departmentId: dept,
            code,
            displayName: `Batch ${code}`,
            intakeYear: 2026,
            currentTermId: termId,
            isOpen: true,
            status: 'ACTIVE',
          },
        });
        return batch.id;
      };
      batchMain = await createBatch(`MAIN-${suffix}`, term1);
      batchMatrix = await createBatch(`MATRIX-${suffix}`, term1);

      const created = await prisma.course.create({
        data: { semesterId: s1, title: `Matrix course ${suffix}` },
      });
      course = created.id;

      const createUser = async (label: string, role: string) => {
        const user = await prisma.user.create({
          data: {
            email: `${label}-${suffix}@example.test`,
            passwordHash: 'not-a-real-hash',
            fullName: label,
            role: role as never,
            isActive: true,
            isEmailVerified: true,
          },
          select: { id: true },
        });
        userIds.push(user.id);
        return user.id;
      };
      superadmin = await createUser('superadmin', 'SUPER_ADMIN');
      admin = await createUser('admin', 'ADMIN');
      registrar = await createUser('registrar', 'REGISTRAR');
      teacher = await createUser('teacher', 'TEACHER');
      student = await createUser('student', 'STUDENT');
    });

    afterAll(async () => {
      if (!prisma) return;
      await prisma.studentCourseEnrollment.deleteMany({
        where: { enrollment: { studentId: { in: userIds } } },
      });
      await prisma.enrollment.deleteMany({
        where: {
          OR: [
            { studentId: { in: userIds } },
            { batch: { departmentId: { in: departmentIds } } },
          ],
        },
      });
      await prisma.promotionRun.deleteMany({
        where: { batch: { departmentId: { in: departmentIds } } },
      });
      await prisma.courseOfferingTeacher.deleteMany({
        where: { offering: { batch: { departmentId: { in: departmentIds } } } },
      });
      await prisma.courseOffering.deleteMany({
        where: { batch: { departmentId: { in: departmentIds } } },
      });
      await prisma.course.deleteMany({ where: { semesterId: semester3 } });
      await prisma.course.deleteMany({ where: { id: course } });
      await prisma.batch.deleteMany({
        where: { departmentId: { in: departmentIds } },
      });
      await prisma.curriculumTerm.deleteMany({
        where: { departmentId: { in: departmentIds } },
      });
      await prisma.semester.deleteMany({
        where: { academicYear: { departmentId: { in: departmentIds } } },
      });
      await prisma.academicYear.deleteMany({
        where: { departmentId: { in: departmentIds } },
      });
      // Another e2e suite (support) notifies every ADMIN/SUPER_ADMIN in the
      // shared test database, so a notification can reference a user this suite
      // is about to delete. Clear them first or the FK fails the whole suite.
      await prisma.notification.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      await prisma.subscriptionPlan.deleteMany({ where: { id: { in: planIds } } });
      await prisma.department.deleteMany({
        where: { id: { in: departmentIds } },
      });
      // Destroy any keep-alive sockets supertest left open so the worker exits
      // promptly instead of being force-exited by Jest.
      const server = app.getHttpServer() as unknown as {
        closeAllConnections?: () => void;
      };
      server.closeAllConnections?.();
      await app.close();
    });

    function cookieFor(userId: string): string {
      const token = jwt.sign({ sub: userId, ver: 0 }, { secret: JWT_SECRET });
      return `access_token=${token}`;
    }

    function send(route: RouteCase, userId?: string) {
      const req = request(app.getHttpServer())[route.method](route.path);
      if (userId) req.set('Cookie', cookieFor(userId));
      if (route.body) req.send(route.body());
      return req;
    }

    const routes = (): RouteCase[] => [
      {
        method: 'get',
        path: `/api/v1/batches/available?departmentId=${dept}&level=1&semesterNumber=1`,
        cap: 'public',
      },
      { method: 'get', path: '/api/v1/batches', cap: 'manage' },
      { method: 'get', path: `/api/v1/batches/${batchMain}`, cap: 'manage' },
      {
        method: 'get',
        path: `/api/v1/batches/${batchMain}/members`,
        cap: 'manage',
      },
      {
        method: 'post',
        path: '/api/v1/batches',
        cap: 'manage',
        body: () => ({
          departmentId: dept,
          code: `NEW-${suffix}`,
          displayName: 'Matrix new batch',
          intakeYear: 2026,
          currentTermId: term1,
        }),
      },
      {
        method: 'patch',
        path: `/api/v1/batches/${batchMatrix}`,
        cap: 'manage',
        body: () => ({ displayName: 'Matrix renamed' }),
      },
      { method: 'post', path: `/api/v1/batches/${batchMatrix}/open`, cap: 'manage' },
      {
        method: 'post',
        path: `/api/v1/batches/${batchMatrix}/close`,
        cap: 'manage',
      },

      {
        method: 'get',
        path: `/api/v1/curriculum-terms?departmentId=${dept}`,
        cap: 'manage',
      },
      {
        method: 'get',
        path: `/api/v1/curriculum-terms/${term1}`,
        cap: 'manage',
      },
      {
        method: 'post',
        path: '/api/v1/curriculum-terms',
        cap: 'setup',
        body: () => ({
          departmentId: dept,
          semesterId: semester3,
          level: 2,
          semesterNumber: 1,
        }),
      },
      {
        method: 'patch',
        path: `/api/v1/curriculum-terms/${term2}`,
        cap: 'setup',
        body: () => ({ label: 'Year 1 - Semester 2 (renamed)' }),
      },

      { method: 'get', path: '/api/v1/enrollments/me', cap: 'auth' },
      {
        method: 'get',
        path: `/api/v1/enrollments?studentId=${student}`,
        cap: 'manage',
      },
      {
        method: 'post',
        path: '/api/v1/enrollments',
        cap: 'manage',
        body: () => ({
          studentId: student,
          batchId: batchMatrix,
          termId: term1,
        }),
      },
      {
        method: 'post',
        path: '/api/v1/enrollments/move',
        cap: 'manage',
        body: () => ({
          studentId: student,
          batchId: batchMatrix,
          termId: term1,
          reason: 'matrix move',
        }),
      },
      {
        method: 'post',
        path: '/api/v1/enrollments/status',
        cap: 'manage',
        body: () => ({ studentId: student, status: 'ACTIVE' }),
      },

      { method: 'get', path: `/api/v1/offerings?batchId=${batchMatrix}`, cap: 'manage' },
      { method: 'get', path: '/api/v1/offerings/not-an-id', cap: 'manage' },
      {
        method: 'post',
        path: '/api/v1/offerings',
        cap: 'manage',
        body: () => ({
          courseId: course,
          batchId: batchMatrix,
          curriculumTermId: term1,
        }),
      },
      {
        method: 'patch',
        path: '/api/v1/offerings/not-an-id',
        cap: 'manage',
        body: () => ({ isPublished: true }),
      },
      {
        method: 'post',
        path: '/api/v1/offerings/not-an-id/teachers',
        cap: 'manage',
        body: () => ({ teacherId: teacher }),
      },
      {
        method: 'delete',
        path: `/api/v1/offerings/not-an-id/teachers/${teacher}`,
        cap: 'manage',
      },

      { method: 'get', path: `/api/v1/promotions?batchId=${batchMatrix}`, cap: 'manage' },
      { method: 'get', path: '/api/v1/promotions/not-an-id', cap: 'manage' },
      {
        method: 'post',
        path: '/api/v1/promotions/preview',
        cap: 'manage',
        body: () => ({ batchId: batchMatrix }),
      },
      {
        method: 'post',
        path: '/api/v1/promotions',
        cap: 'manage',
        body: () => ({ batchId: batchMatrix, expectedFromTermId: term1 }),
      },
      {
        method: 'post',
        path: '/api/v1/promotions/not-an-id/undo',
        cap: 'manage',
      },

      { method: 'get', path: '/api/v1/admin/setup/status', cap: 'setup' },
      {
        method: 'post',
        path: '/api/v1/admin/setup/departments',
        cap: 'setup',
        body: () => ({ name: `Matrix setup ${suffix}` }),
      },
      {
        method: 'post',
        path: '/api/v1/admin/setup/years',
        cap: 'setup',
        body: () => ({ departmentId: dept, label: 'Year 3', levelNumber: 3 }),
      },
      {
        method: 'post',
        path: '/api/v1/admin/setup/courses',
        cap: 'setup',
        body: () => ({ semesterId: semester3, title: 'Matrix setup course' }),
      },
      {
        method: 'post',
        path: '/api/v1/admin/setup/plans',
        cap: 'setup',
        body: () => ({
          name: `Matrix setup plan ${suffix}`,
          priceETB: 100,
          durationMonths: 1,
        }),
      },
    ];

    it('has exactly the 33 reviewed routes', () => {
      expect(routes()).toHaveLength(33);
    });

    it('404s every route for everyone while the flag is off', async () => {
      process.env.ACADEMIC_BATCHES_ENABLED = 'false';
      for (const route of routes()) {
        await send(route, superadmin).expect(404);
      }
      // Even a public read and an unauthenticated call look non-existent.
      await send(routes()[0]).expect(404);
    });

    it('keeps /batches/available public, cacheable and id-free', async () => {
      process.env.ACADEMIC_BATCHES_ENABLED = 'true';
      const response = await request(app.getHttpServer())
        .get(
          `/api/v1/batches/available?departmentId=${dept}&level=1&semesterNumber=1`,
        )
        .expect(200);

      expect(response.headers['cache-control']).toBe('public, max-age=60');
      expect(response.body.length).toBeGreaterThan(0);
      expect(Object.keys(response.body[0]).sort()).toEqual([
        'code',
        'department',
        'displayName',
        'termLabel',
      ]);
      expect(response.body[0].department).toBe(`Matrix dept ${suffix}`);
    });

    it('requires authentication on the rest of the surface', async () => {
      process.env.ACADEMIC_BATCHES_ENABLED = 'true';
      for (const route of routes()) {
        if (route.cap === 'public') continue;
        await send(route).expect(401);
      }
    });

    it('enforces the role or capability for all 33 routes', async () => {
      process.env.ACADEMIC_BATCHES_ENABLED = 'true';
      const ids: Record<string, string> = {
        STUDENT: student,
        TEACHER: teacher,
        ADMIN: admin,
        SUPER_ADMIN: superadmin,
        REGISTRAR: registrar,
      };
      for (const route of routes()) {
        if (route.cap === 'public') continue;
        for (const role of ALLOWED[route.cap]) {
          const response = await send(route, ids[role]);
          expect({
            route: `${route.method.toUpperCase()} ${route.path}`,
            role,
            status: response.status,
          }).not.toMatchObject({ status: 403 });
          // A 5xx here means the guard let the request through into a broken
          // handler, which is a real failure rather than a permission miss.
          expect(response.status).toBeLessThan(500);
        }
        for (const role of DENIED[route.cap]) {
          await send(route, ids[role]).expect(403);
        }
      }
    });

    it('refuses the registrar on every setup write but allows batch work', async () => {
      process.env.ACADEMIC_BATCHES_ENABLED = 'true';
      await request(app.getHttpServer())
        .post('/api/v1/admin/setup/departments')
        .set('Cookie', cookieFor(registrar))
        .send({ name: `Registrar refused ${suffix}` })
        .expect(403);
      await request(app.getHttpServer())
        .post('/api/v1/admin/setup/plans')
        .set('Cookie', cookieFor(registrar))
        .send({ name: `Registrar refused plan ${suffix}`, priceETB: 1, durationMonths: 1 })
        .expect(403);

      const created = await request(app.getHttpServer())
        .post('/api/v1/batches')
        .set('Cookie', cookieFor(registrar))
        .send({
          departmentId: dept,
          code: `REG-${suffix}`,
          displayName: 'Registrar batch',
          intakeYear: 2026,
          currentTermId: term1,
        })
        .expect(201);
      expect(created.body.id).toBeTruthy();
    });

    it('gives a placed student their own placement without the reason', async () => {
      process.env.ACADEMIC_BATCHES_ENABLED = 'true';
      await request(app.getHttpServer())
        .post('/api/v1/enrollments')
        .set('Cookie', cookieFor(registrar))
        .send({ studentId: student, batchId: batchMain, termId: term1 })
        .expect(201);

      const me = await request(app.getHttpServer())
        .get('/api/v1/enrollments/me')
        .set('Cookie', cookieFor(student))
        .expect(200);
      expect(me.body).toMatchObject({ status: 'ACTIVE', studentId: student });
      // The confidential reason is stripped from the student's own view.
      expect(me.body.reason).toBeUndefined();
    });
  });
}
