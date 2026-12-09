import {
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateOfferingDto {
  @IsString()
  courseId!: string;

  @IsString()
  batchId!: string;

  @IsString()
  curriculumTermId!: string;

  /** Initial teaching set (LEAD by default). */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  teacherIds?: string[];

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;

  /** Set when the offering is cloned by copy-forward. */
  @IsOptional()
  @IsString()
  copiedFromOfferingId?: string;
}
