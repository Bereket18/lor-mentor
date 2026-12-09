import { IsObject, IsOptional, IsString } from 'class-validator';

export class PreviewPromotionDto {
  @IsString()
  batchId!: string;

  /** Per-student override: { [studentId]: 'move' | 'hold' }. */
  @IsOptional()
  @IsObject()
  overrides?: Record<string, 'move' | 'hold'>;
}

export class AdvancePromotionDto {
  @IsString()
  batchId!: string;

  /** The term the caller previewed; the guarded update requires it. */
  @IsString()
  expectedFromTermId!: string;

  @IsOptional()
  @IsObject()
  overrides?: Record<string, 'move' | 'hold'>;
}
