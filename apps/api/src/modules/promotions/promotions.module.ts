import { Module } from '@nestjs/common';
import { PromotionsController } from './promotions.controller';
import { PromotionsService } from './promotions.service';
import { EnrollmentsModule } from '../enrollments/enrollments.module';
import { OfferingsModule } from '../offerings/offerings.module';

@Module({
  imports: [EnrollmentsModule, OfferingsModule],
  controllers: [PromotionsController],
  providers: [PromotionsService],
  exports: [PromotionsService],
})
export class PromotionsModule {}
