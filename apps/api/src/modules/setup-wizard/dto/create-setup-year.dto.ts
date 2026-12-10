import { IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';

export class CreateSetupYearDto {
  @IsString()
  departmentId!: string;

  /** Display label, e.g. "Year 1". */
  @IsString()
  @MaxLength(80)
  label!: string;

  /** Study level number; defaults to the next level in the department. */
  @IsOptional()
  @IsInt()
  @Min(1)
  levelNumber?: number;
}
