import {
  ALL_ROLES,
  canChangeRole,
  canCreateRole,
  canDeleteRole,
  canManageReviewerAccess,
  isPrivileged,
} from './role.util';

/**
 * The REGISTRAR role is admin-class for sign-in and the academic surface, but
 * it must never hold user-administration powers. Only a SUPER_ADMIN may create
 * or change a registrar; an ADMIN must not touch one.
 */
describe('role hierarchy with REGISTRAR', () => {
  it('lists the registrar among the assignable roles', () => {
    expect(ALL_ROLES).toContain('REGISTRAR');
  });

  it('treats the registrar as admin-class for program assignment', () => {
    expect(isPrivileged('REGISTRAR')).toBe(true);
    expect(isPrivileged('ADMIN')).toBe(true);
    expect(isPrivileged('SUPER_ADMIN')).toBe(true);
    expect(isPrivileged('TEACHER')).toBe(false);
  });

  it('lets only a SUPER_ADMIN create a registrar', () => {
    expect(canCreateRole('SUPER_ADMIN', 'REGISTRAR')).toBe(true);
    expect(canCreateRole('ADMIN', 'REGISTRAR')).toBe(false);
    expect(canCreateRole('REGISTRAR', 'REGISTRAR')).toBe(false);
    expect(canCreateRole('REGISTRAR', 'STUDENT')).toBe(false);
  });

  it('never lets an ADMIN change a registrar or grant the role', () => {
    expect(canChangeRole('ADMIN', 'REGISTRAR', 'STUDENT')).toBe(false);
    expect(canChangeRole('ADMIN', 'STUDENT', 'REGISTRAR')).toBe(false);
    expect(canChangeRole('SUPER_ADMIN', 'STUDENT', 'REGISTRAR')).toBe(true);
    expect(canChangeRole('SUPER_ADMIN', 'REGISTRAR', 'STUDENT')).toBe(true);
    expect(canChangeRole('REGISTRAR', 'STUDENT', 'TEACHER')).toBe(false);
  });

  it('never lets an ADMIN delete a registrar', () => {
    expect(canDeleteRole('ADMIN', 'REGISTRAR')).toBe(false);
    expect(canDeleteRole('SUPER_ADMIN', 'REGISTRAR')).toBe(true);
    expect(canDeleteRole('REGISTRAR', 'STUDENT')).toBe(false);
  });

  it('keeps reviewer access away from the registrar', () => {
    expect(canManageReviewerAccess('ADMIN', 'TEACHER')).toBe(true);
    expect(canManageReviewerAccess('SUPER_ADMIN', 'TEACHER')).toBe(true);
    expect(canManageReviewerAccess('REGISTRAR', 'TEACHER')).toBe(false);
    expect(canManageReviewerAccess('REGISTRAR', 'STUDENT')).toBe(false);
  });
});
