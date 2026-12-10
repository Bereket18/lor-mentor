import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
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
import { OfferingsService } from './offerings.service';
import { CreateOfferingDto } from './dto/create-offering.dto';
import { AddOfferingTeacherDto, UpdateOfferingDto } from './dto/offering.dto';

const MINUTE = 60_000;

/** Offerings and staffing (design section 8). Behind the academic flag. */
@Controller('offerings')
@UseGuards(AcademicBatchesEnabledGuard, JwtAuthGuard, CapabilityGuard)
@RequiresCapability('academic.manage')
export class OfferingsController {
  constructor(private readonly service: OfferingsService) {}

  @Get()
  list(
    @Query('batchId') batchId?: string,
    @Query('curriculumTermId') curriculumTermId?: string,
  ) {
    return this.service.list(batchId, curriculumTermId);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  @Post()
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  create(@Body() dto: CreateOfferingDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  update(@Param('id') id: string, @Body() dto: UpdateOfferingDto) {
    return this.service.update(id, dto.isPublished);
  }

  @Post(':id/teachers')
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  addTeacher(@Param('id') id: string, @Body() dto: AddOfferingTeacherDto) {
    return this.service.addTeacher(id, dto.teacherId, dto.role);
  }

  @Delete(':id/teachers/:teacherId')
  @Throttle({ default: { limit: 60, ttl: MINUTE } })
  removeTeacher(
    @Param('id') id: string,
    @Param('teacherId') teacherId: string,
  ) {
    return this.service.removeTeacher(id, teacherId);
  }
}
