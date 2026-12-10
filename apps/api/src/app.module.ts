import { Module } from '@nestjs/common';
import { APP_GUARD, APP_FILTER } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { validateEnv } from './config/env.validation';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { OriginGuard } from './common/guards/origin.guard';
import { AppThrottlerGuard } from './common/guards/app-throttler.guard';
import { RedisHealthService } from './common/redis/redis-health.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { DepartmentsModule } from './modules/departments/departments.module';
import { AcademicYearsModule } from './modules/academic-years/academic-years.module';
import { SemestersModule } from './modules/semesters/semesters.module';
import { CoursesModule } from './modules/courses/courses.module';
import { MaterialsModule } from './modules/materials/materials.module';
import { PlansModule } from './modules/plans/plans.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { SubscriptionsModule } from './modules/subscriptions/subscriptions.module';
import { AiModule } from './modules/ai/ai.module';
import { ForumModule } from './modules/forum/forum.module';
import { FlashcardsModule } from './modules/flashcards/flashcards.module';
import { QuizModule } from './modules/quiz/quiz.module';
import { TutorModule } from './modules/tutor/tutor.module';
import { ProgressModule } from './modules/progress/progress.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { AuditModule } from './modules/audit/audit.module';
import { AnatomyModule } from './modules/anatomy/anatomy.module';
import { SupportModule } from './modules/support/support.module';
import { BatchesModule } from './modules/batches/batches.module';
import { CurriculumTermsModule } from './modules/curriculum-terms/curriculum-terms.module';
import { EnrollmentsModule } from './modules/enrollments/enrollments.module';
import { PromotionsModule } from './modules/promotions/promotions.module';
import { OfferingsModule } from './modules/offerings/offerings.module';
import { SetupWizardModule } from './modules/setup-wizard/setup-wizard.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    // Global rate limit: protects auth (brute force) and payment endpoints.
    // 120 requests / minute per authenticated user, or per IP when anonymous
    // (see AppThrottlerGuard) - generous for normal usage and campus NAT.
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    // Root Redis connection — every BullMQ queue in the app shares this
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        connection: {
          host: config.get<string>('REDIS_HOST') ?? 'localhost',
          port: parseInt(config.get<string>('REDIS_PORT') ?? '6379', 10),
        },
      }),
    }),
    PrismaModule,
    AuthModule,
    UsersModule,
    DepartmentsModule,
    AcademicYearsModule,
    SemestersModule,
    CoursesModule,
    MaterialsModule,
    PlansModule,
    PaymentsModule,
    SubscriptionsModule,
    AiModule,
    ForumModule,
    FlashcardsModule,
    QuizModule,
    TutorModule,
    ProgressModule,
    NotificationsModule,
    AuditModule,
    AnatomyModule,
    SupportModule,
    BatchesModule,
    CurriculumTermsModule,
    EnrollmentsModule,
    PromotionsModule,
    OfferingsModule,
    SetupWizardModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    RedisHealthService,
    // Apply the rate limiter globally to every route. The tracker is the
    // authenticated user when the signed cookie identifies one, the IP
    // otherwise.
    { provide: APP_GUARD, useClass: AppThrottlerGuard },
    // Refuse state-changing requests whose Origin is not ours. Independent of
    // SameSite cookie policy; see origin.guard.ts.
    { provide: APP_GUARD, useClass: OriginGuard },
    // One consistent error envelope for every unhandled exception.
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
