import { EnrollmentStatus } from '@prisma/client';
import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';

export class PlaceEnrollmentDto {
  @IsString()
  studentId!: string;

  @IsString()
  batchId!: string;

  @IsString()
  termId!: string;

  /** Defaults to ACTIVE when omitted. */
  @IsOptional()
  @IsEnum(EnrollmentStatus)
  status?: EnrollmentStatus;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
