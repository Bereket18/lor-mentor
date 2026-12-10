import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

/** One request may touch at most this many rows (bulk cap, design 4). */
export const MAX_BULK_ITEMS = 500;

export class CreateOfferingDto {
  @IsString()
  courseId!: string;

  @IsString()
  batchId!: string;

  @IsString()
  curriculumTermId!: string;

  /** Initial teaching set (LEAD by default). Capped per request. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_BULK_ITEMS)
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
