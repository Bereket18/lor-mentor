import { IsInt, IsOptional, IsString, Min, MaxLength } from 'class-validator';

export class UpdateCurriculumTermDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  label?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  sequence?: number;
}
