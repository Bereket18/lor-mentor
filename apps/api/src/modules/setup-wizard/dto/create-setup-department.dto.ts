import {
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateSetupDepartmentDto {
  @IsString()
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  /** Semesters per year of this programme; defaults to 2. */
  @IsOptional()
  @IsInt()
  @Min(1)
  semesterCount?: number;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  batchNoun?: string;

  @IsOptional()
  @IsBoolean()
  studentMayChooseBatch?: boolean;

  @IsOptional()
  @IsBoolean()
  allowEarlierTerms?: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  graduatedAccessDays?: number;
}
