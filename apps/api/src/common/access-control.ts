import { Role } from '@prisma/client';

/**
 * One capability map, not a policy engine (design section 10.1).
 *
 * `REGISTRAR` is admin-class for sign-in and for the academic surface (batches,
 * terms, placements, promotions, enrollments, offerings) but is deliberately
 * NOT in `PRIVILEGED_ROLES`: it never touches payments, plans, banks, content
 * download or global/destructive powers. See
 * `apps/api/src/common/constants/roles.ts` for the unchanged privilege boundary.
 */

/** Admin-class roles: the `/admin` gate and the academic surface. */
export const ADMIN_CLASS_ROLES = [
  Role.ADMIN,
  Role.SUPER_ADMIN,
  Role.REGISTRAR,
] as const;

/** Roles that may run the setup wizard (create departments/years/courses/plans). */
export const SETUP_ROLES = [Role.ADMIN, Role.SUPER_ADMIN] as const;

/**
 * Capability -> roles. A route declares `@RequiresCapability('academic.manage')`
 * and the `CapabilityGuard` reads this map; roles are never re-spelled inline.
 */
export const CAPABILITIES = {
  // Batch CRUD/open/close, curriculum terms, placements, the ledger, the
  // advance/undo wizard and offerings.
  'academic.manage': ADMIN_CLASS_ROLES,
  // Create departments, years (with their semesters/CurriculumTerms), courses
  // and subscription plans. The registrar cannot write here (design 10.3).
  'academic.setup': SETUP_ROLES,
} as const satisfies Record<string, readonly Role[]>;

export type Capability = keyof typeof CAPABILITIES;

/** The roles that may exercise a capability. */
export function rolesForCapability(capability: Capability): readonly Role[] {
  return CAPABILITIES[capability];
}

/** True when the role may exercise the capability. */
export function hasCapability(role: string, capability: Capability): boolean {
  return (rolesForCapability(capability) as readonly string[]).includes(role);
}

/**
 * Serializer rule (design section 5.1): `Enrollment.reason` is confidential to
 * REGISTRAR/ADMIN/SUPER_ADMIN. Teacher and student responses must omit it; the
 * status alone is safe to return.
 */
export function maySeeEnrollmentReason(role: string | null | undefined): boolean {
  return (
    role === Role.ADMIN ||
    role === Role.SUPER_ADMIN ||
    role === Role.REGISTRAR
  );
}

/** Strips the confidential `reason` field from one enrollment-shaped object. */
export function stripEnrollmentReason<T extends { reason?: unknown }>(
  enrollment: T,
): Omit<T, 'reason'> {
  const { reason: _reason, ...safe } = enrollment;
  return safe;
}

/** Maps a list of enrollment-shaped objects, stripping `reason` when needed. */
export function serializeEnrollments<T extends { reason?: unknown }>(
  enrollments: readonly T[],
  role: string | null | undefined,
): Array<T | Omit<T, 'reason'>> {
  if (maySeeEnrollmentReason(role)) return [...enrollments];
  return enrollments.map((enrollment) => stripEnrollmentReason(enrollment));
}
