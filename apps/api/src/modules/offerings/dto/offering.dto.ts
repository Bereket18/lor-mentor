import { IsBoolean, IsIn, IsOptional, IsString } from 'class-validator';

export const OFFERING_TEACHER_ROLES = ['LEAD', 'CO_TEACHER', 'ASSISTANT'] as const;

export class AddOfferingTeacherDto {
  @IsString()
  teacherId!: string;

  @IsOptional()
  @IsIn(OFFERING_TEACHER_ROLES)
  role?: (typeof OFFERING_TEACHER_ROLES)[number];
}

export class UpdateOfferingDto {
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}
