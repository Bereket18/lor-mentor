import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CapabilityGuard } from '../../common/guards/capability.guard';
import { AcademicBatchesEnabledGuard } from '../../common/guards/academic-batches-enabled.guard';
import { RequiresCapability } from '../../common/decorators/require-capability.decorator';
import { SetupWizardService } from './setup-wizard.service';
import { CreateSetupDepartmentDto } from './dto/create-setup-department.dto';
import { CreateSetupYearDto } from './dto/create-setup-year.dto';
import { CreateSetupCourseDto } from './dto/create-setup-course.dto';
import { CreateSetupPlanDto } from './dto/create-setup-plan.dto';

const MINUTE = 60_000;

/**
 * The admin setup wizard (design section 0.1). ADMIN / SUPER_ADMIN only: the
 * registrar cannot write here (design section 10.3). Gated by
 * ACADEMIC_BATCHES_ENABLED so the routes 404 while the flag is off.
 */
@Controller('admin/setup')
@UseGuards(AcademicBatchesEnabledGuard, JwtAuthGuard, CapabilityGuard)
@RequiresCapability('academic.setup')
export class SetupWizardController {
  constructor(private readonly service: SetupWizardService) {}

  @Get('status')
  status() {
    return this.service.status();
  }

  @Post('departments')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  createDepartment(@Body() dto: CreateSetupDepartmentDto) {
    return this.service.createDepartment(dto);
  }

  @Post('years')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  createYear(@Body() dto: CreateSetupYearDto) {
    return this.service.createYear(dto);
  }

  @Post('courses')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  createCourse(@Body() dto: CreateSetupCourseDto) {
    return this.service.createCourse(dto);
  }

  @Post('plans')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  createPlan(@Body() dto: CreateSetupPlanDto) {
    return this.service.createPlan(dto);
  }
}
