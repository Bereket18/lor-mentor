import {
  IsString,
  MinLength,
  MaxLength,
  IsOptional,
  IsBoolean,
  IsInt,
  Min,
  Max,
} from 'class-validator';

// All fields optional - admin can update just one field at a time
export class UpdateDepartmentDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsBoolean()
  isArchived?: boolean;

  // Semesters per academic year for this programme (see
  // semester-provisioning.ts). Affects years created after the change.
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(12)
  semesterCount?: number;
}
