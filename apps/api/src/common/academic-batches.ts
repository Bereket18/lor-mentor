import { ConfigService } from '@nestjs/config';

/** The feature flag that gates every new academic endpoint (design 12/15). */
export const ACADEMIC_BATCHES_ENABLED = 'ACADEMIC_BATCHES_ENABLED';

/**
 * Strict flag reader: only the literal (case-insensitive) string "true" enables
 * it, matching the API's other feature flags. Default when unset is OFF, so
 * existing behaviour is unchanged on a deploy that does not set it.
 */
export function isAcademicBatchesEnabled(
  config: Pick<ConfigService, 'get'>,
): boolean {
  const value = config.get<string>(ACADEMIC_BATCHES_ENABLED);
  return typeof value === 'string' && value.trim().toLowerCase() === 'true';
}
