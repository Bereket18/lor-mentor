import { IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateSetupCourseDto {
  @IsString()
  semesterId!: string;

  @IsString()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsString()
  teacherId?: string;
}
