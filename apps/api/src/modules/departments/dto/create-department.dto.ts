import {
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
  MinLength,
  MaxLength,
} from 'class-validator';

export class CreateDepartmentDto {
  @IsString()
  @MinLength(2, { message: 'Department name must be at least 2 characters' })
  @MaxLength(100, {
    message: 'Department name must be less than 100 characters',
  })
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500, { message: 'Description must be less than 500 characters' })
  description?: string;

  // How many semesters each academic year of this programme has. Optional;
  // defaults to 2 (see semester-provisioning.ts).
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  semesterCount?: number;
}
