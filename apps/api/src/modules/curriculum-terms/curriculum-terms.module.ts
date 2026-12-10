import { Module } from '@nestjs/common';
import { CurriculumTermsController } from './curriculum-terms.controller';
import { CurriculumTermsService } from './curriculum-terms.service';

@Module({
  controllers: [CurriculumTermsController],
  providers: [CurriculumTermsService],
  exports: [CurriculumTermsService],
})
export class CurriculumTermsModule {}
