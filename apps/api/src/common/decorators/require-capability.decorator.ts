import { SetMetadata } from '@nestjs/common';
import type { Capability } from '../access-control';

/** Metadata key for `@RequiresCapability`. */
export const CAPABILITY_KEY = 'capability';

/**
 * Declares the capability a route needs (design section 10.1). Read by
 * `CapabilityGuard`, which maps it through the `CAPABILITIES` table.
 *
 *   @RequiresCapability('academic.manage')
 *   @Post()
 *   create(@Body() dto: CreateBatchDto) { ... }
 */
export const RequiresCapability = (capability: Capability) =>
  SetMetadata(CAPABILITY_KEY, capability);
