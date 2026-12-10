import {
  CanActivate,
  ExecutionContext,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { isAcademicBatchesEnabled } from '../academic-batches';

/**
 * Keeps every new academic endpoint behind `ACADEMIC_BATCHES_ENABLED`.
 *
 * When the flag is off (the default) the routes answer 404 exactly as if they
 * did not exist, so a deploy that does not set the flag changes nothing for any
 * existing caller. Turning the flag off is the documented rollback (design 15).
 */
@Injectable()
export class AcademicBatchesEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(_context: ExecutionContext): boolean {
    if (!isAcademicBatchesEnabled(this.config)) {
      throw new NotFoundException();
    }
    return true;
  }
}
