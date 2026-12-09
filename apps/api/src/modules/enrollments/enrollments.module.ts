import { Module } from '@nestjs/common';
import { EnrollmentsController } from './enrollments.controller';
import { EnrollmentLedgerService } from './enrollment-ledger.service';

@Module({
  controllers: [EnrollmentsController],
  providers: [EnrollmentLedgerService],
  exports: [EnrollmentLedgerService],
})
export class EnrollmentsModule {}
