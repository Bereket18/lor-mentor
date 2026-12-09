import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateBatchDto {
  @IsString()
  departmentId!: string;

  /** Free text, unique per department; defaults to "{intakeYear}-A". */
  @IsOptional()
  @IsString()
  @MaxLength(60)
  code?: string;

  /** The college's own identifier; display/search only. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  collegeCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  displayName?: string;

  @IsInt()
  @Min(1900)
  intakeYear!: number;

  /** The term the group starts at, or omitted to assign one later. */
  @IsOptional()
  @IsString()
  currentTermId?: string;

  @IsOptional()
  @IsBoolean()
  isOpen?: boolean;

  @IsOptional()
  @IsBoolean()
  autoConfirm?: boolean;
}
