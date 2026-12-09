import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { EnrollmentStatus, Role } from '@prisma/client';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CapabilityGuard } from '../../common/guards/capability.guard';
import { AcademicBatchesEnabledGuard } from '../../common/guards/academic-batches-enabled.guard';
import { RequiresCapability } from '../../common/decorators/require-capability.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { serializeEnrollments, stripEnrollmentReason } from '../../common/access-control';
import type { RequestUser } from '../../common/types/request-user';
import { EnrollmentLedgerService } from './enrollment-ledger.service';
import { PlaceEnrollmentDto } from './dto/place-enrollment.dto';
import { MoveEnrollmentDto } from './dto/move-enrollment.dto';
import { ChangeEnrollmentStatusDto } from './dto/change-enrollment-status.dto';

/**
 * The enrollment ledger's reads and writes (design sections 3.3 and 4). Every
 * write is an append; nothing is mutated in place. Gated by
 * ACADEMIC_BATCHES_ENABLED, so the routes 404 while the flag is off.
 */
@Controller('enrollments')
@UseGuards(AcademicBatchesEnabledGuard, JwtAuthGuard, CapabilityGuard)
export class EnrollmentsController {
  constructor(private readonly ledger: EnrollmentLedgerService) {}

  // GET /enrollments/me — the caller's own current placement. The confidential
  // reason is stripped: status/term only.
  @Get('me')
  async me(@CurrentUser() user: RequestUser) {
    const current = await this.ledger.current(user.id);
    if (!current) throw new NotFoundException('No current enrollment');
    return stripEnrollmentReason(current);
  }

  // GET /enrollments?studentId= — full ledger history for one student.
  @Get()
  @RequiresCapability('academic.manage')
  async history(
    @Query('studentId') studentId: string,
    @CurrentUser() user: RequestUser,
  ) {
    const rows = await this.ledger.history(studentId);
    return serializeEnrollments(rows, user?.role ?? Role.GUEST);
  }

  // POST /enrollments — place a student (open the first/next current row).
  @Post()
  @RequiresCapability('academic.manage')
  place(@Body() dto: PlaceEnrollmentDto, @CurrentUser() user: RequestUser) {
    return this.ledger.place({
      studentId: dto.studentId,
      batchId: dto.batchId,
      termId: dto.termId,
      status: dto.status ?? EnrollmentStatus.ACTIVE,
      reason: dto.reason ?? null,
      actorId: user.id,
    });
  }

  // POST /enrollments/move — repeat/transfer/correction: close + open.
  @Post('move')
  @RequiresCapability('academic.manage')
  move(@Body() dto: MoveEnrollmentDto, @CurrentUser() user: RequestUser) {
    return this.ledger.move(dto.studentId, {
      batchId: dto.batchId,
      termId: dto.termId,
      reason: dto.reason ?? null,
      actorId: user.id,
    });
  }

  // POST /enrollments/status — set a person-set status: close + open.
  @Post('status')
  @RequiresCapability('academic.manage')
  changeStatus(
    @Body() dto: ChangeEnrollmentStatusDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.ledger.changeStatus(dto.studentId, {
      status: dto.status,
      reason: dto.reason ?? null,
      actorId: user.id,
    });
  }
}
