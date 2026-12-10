import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CapabilityGuard } from '../../common/guards/capability.guard';
import { AcademicBatchesEnabledGuard } from '../../common/guards/academic-batches-enabled.guard';
import { RequiresCapability } from '../../common/decorators/require-capability.decorator';
import { SkipAudit } from '../../common/decorators/audit.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { RequestUser } from '../../common/types/request-user';
import { PromotionsService } from './promotions.service';
import { AdvancePromotionDto, PreviewPromotionDto } from './dto/promotion.dto';

const MINUTE = 60_000;

/**
 * The advance wizard: preview, one guarded commit (409 on a race) and the
 * bounded 24-hour undo (design section 6). The registrar may run all of it.
 */
@Controller('promotions')
@UseGuards(AcademicBatchesEnabledGuard, JwtAuthGuard, CapabilityGuard)
@RequiresCapability('academic.manage')
export class PromotionsController {
  constructor(private readonly service: PromotionsService) {}

  @Get()
  list(@Query('batchId') batchId?: string) {
    return this.service.list(batchId);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  // Read-only preview: it writes no rows, so it is not an audited mutation.
  // Proved read-only by the academic-structure DB spec.
  @Post('preview')
  @SkipAudit()
  @Throttle({ default: { limit: 30, ttl: MINUTE } })
  preview(@Body() dto: PreviewPromotionDto) {
    return this.service.preview(dto.batchId, dto.overrides ?? {});
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  advance(@Body() dto: AdvancePromotionDto, @CurrentUser() user: RequestUser) {
    return this.service.advance(
      dto.batchId,
      user.id,
      dto.expectedFromTermId,
      dto.overrides ?? {},
    );
  }

  @Post(':id/undo')
  @Throttle({ default: { limit: 10, ttl: MINUTE } })
  undo(@Param('id') id: string, @CurrentUser() user: RequestUser) {
    return this.service.undo(id, user.id);
  }
}
