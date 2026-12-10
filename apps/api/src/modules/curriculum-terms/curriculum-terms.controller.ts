import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { CapabilityGuard } from '../../common/guards/capability.guard';
import { AcademicBatchesEnabledGuard } from '../../common/guards/academic-batches-enabled.guard';
import { RequiresCapability } from '../../common/decorators/require-capability.decorator';
import { CurriculumTermsService } from './curriculum-terms.service';
import { CreateCurriculumTermDto } from './dto/create-curriculum-term.dto';
import { UpdateCurriculumTermDto } from './dto/update-curriculum-term.dto';

/** The term editor (design sections 3.1 and 13). Gated by the academic flag. */
@Controller('curriculum-terms')
@UseGuards(AcademicBatchesEnabledGuard, JwtAuthGuard, CapabilityGuard)
export class CurriculumTermsController {
  constructor(private readonly service: CurriculumTermsService) {}

  @Get()
  @RequiresCapability('academic.manage')
  list(@Query('departmentId') departmentId: string) {
    return this.service.list(departmentId);
  }

  @Get(':id')
  @RequiresCapability('academic.manage')
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  // Changing the curriculum structure is setup work (ADMIN / SUPER_ADMIN), not
  // a placement decision: the registrar may read terms but not create or edit.
  @Post()
  @RequiresCapability('academic.setup')
  create(@Body() dto: CreateCurriculumTermDto) {
    return this.service.create(dto);
  }

  @Patch(':id')
  @RequiresCapability('academic.setup')
  update(@Param('id') id: string, @Body() dto: UpdateCurriculumTermDto) {
    return this.service.update(id, dto);
  }
}
