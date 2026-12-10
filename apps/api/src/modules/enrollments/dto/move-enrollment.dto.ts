import { IsOptional, IsString, MaxLength } from 'class-validator';

export class MoveEnrollmentDto {
  @IsString()
  studentId!: string;

  @IsString()
  batchId!: string;

  @IsString()
  termId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
