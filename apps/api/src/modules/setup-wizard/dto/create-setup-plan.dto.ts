import { CreatePlanDto } from '../../plans/dto/create-plan.dto';

/**
 * Plan creation in the setup wizard reuses the existing plans-screen DTO
 * verbatim, so the two entry points cannot drift on price format or bounds.
 */
export class CreateSetupPlanDto extends CreatePlanDto {}
