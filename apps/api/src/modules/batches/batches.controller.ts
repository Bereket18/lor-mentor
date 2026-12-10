import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CapabilityGuard } from '../../common/guards/capability.guard';
import { AcademicBatchesEnabledGuard } from '../../common/guards/academic-batches-enabled.guard';
import { RequiresCapability } from '../../common/decorators/require-capability.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { BatchesService } from './batches.service';
import { CreateBatchDto } from './dto/create-batch.dto';
import { UpdateBatchDto } from './dto/update-batch.dto';

/** Seconds->ms helper for readability in the throttle decorators below. */
const MINUTE = 60_000;

/**
 * Batches (design sections 3.2 and 4). The whole controller is behind
 * ACADEMIC_BATCHES_ENABLED; when off, every route answers 404. `available` is
 * public (registration happens before the account exists); the rest need the
 * `academic.manage` capability (ADMIN, SUPER_ADMIN, REGISTRAR).
 */
@Controller('batches')
@UseGuards(AcademicBatchesEnabledGuard)
export class BatchesController {
  constructor(private readonly service: BatchesService) {}

  // GET /batches/available?departmentId=&level=&semesterNumber= - PUBLIC.
  // Only open batches whose current term matches the chosen year and semester.
  // 600/min per IP (registration day on a campus NAT) and cacheable for 60s.
  // The response is a display catalogue: code + display name + department +
  // term label, never an internal id or a count.
  @Get('available')
  @Header('Cache-Control', 'public, max-age=60')
  @Throttle({ default: { limit: 600, ttl: MINUTE } })
  available(
    @Query('departmentId') departmentId: string,
    @Query('level', ParseIntPipe) level: number,
    @Query('semesterNumber', ParseIntPipe) semesterNumber: number,
  ) {
    return this.service.available(departmentId, level, semesterNumber);
  }

  @Get()
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('academic.manage')
  list(@Query('departmentId') departmentId?: string) {
    return this.service.list(departmentId);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('academic.manage')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Get(':id/members')
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('academic.manage')
  members(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.members(id, user.role);
  }

  @Post()
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('academic.manage')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  create(@Body() dto: CreateBatchDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('academic.manage')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  update(@Param('id') id: string, @Body() dto: UpdateBatchDto) {
    return this.service.update(id, dto);
  }

  @Post(':id/open')
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('academic.manage')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  open(@Param('id') id: string) {
    return this.service.open(id);
  }

  @Post(':id/close')
  @UseGuards(JwtAuthGuard, CapabilityGuard)
  @RequiresCapability('academic.manage')
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  close(@Param('id') id: string) {
    return this.service.close(id);
  }
}
