import { IsInt, IsOptional, IsString, Min, MaxLength } from 'class-validator';

export class CreateCurriculumTermDto {
  @IsString()
  departmentId!: string;

  /** The existing Semester row this term wraps (one term per semester). */
  @IsString()
  semesterId!: string;

  /** Study year number, 1..N. */
  @IsInt()
  @Min(1)
  level!: number;

  /** 1..semesterCount within the level. */
  @IsInt()
  @Min(1)
  semesterNumber!: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sequence?: number;
}
