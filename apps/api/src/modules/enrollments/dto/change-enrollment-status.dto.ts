import { EnrollmentStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

export class ChangeEnrollmentStatusDto {
  @IsString()
  studentId!: string;

  @IsEnum(EnrollmentStatus)
  status!: EnrollmentStatus;

  /** Required by the service when status is NOT_ELIGIBLE. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
