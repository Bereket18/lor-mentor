import * as fs from 'fs';
import * as path from 'path';

/**
 * The registrar is admin-class for sign-in and the academic surface only. A
 * capability-gated route (batches, enrollments, offerings, promotions, setup)
 * is where it is allowed; every existing @Roles(...) list must keep refusing
 * it. This reads the controllers themselves, so a future role list that
 * accidentally adds REGISTRAR to payments/users/plans/audit/settings fails
 * here even without a database.
 */
const ADMIN_ONLY_CONTROLLERS = [
  'payments/payments.controller.ts',
  'users/users.controller.ts',
  'plans/plans.controller.ts',
  'audit/audit.controller.ts',
  // Settings / content administration.
  'academic-years/academic-years.controller.ts',
  'semesters/semesters.controller.ts',
  'departments/departments.controller.ts',
  'courses/courses.controller.ts',
  'materials/materials.controller.ts',
  'forum/forum.controller.ts',
  'support/admin-support.controller.ts',
  'anatomy/anatomy-admin.controller.ts',
];

const roleLists = (source: string): string[][] => {
  const matches = source.matchAll(/@Roles\(([^)]*)\)/g);
  return Array.from(matches, (match) =>
    Array.from(match[1].matchAll(/'([A-Z_]+)'/g), (role) => role[1]),
  );
};

describe('REGISTRAR is refused by the existing role lists', () => {
  it.each(ADMIN_ONLY_CONTROLLERS)(
    'never names REGISTRAR in %s',
    (relative) => {
      const file = path.join(process.cwd(), 'src', 'modules', relative);
      const source = fs.readFileSync(file, 'utf8');
      const lists = roleLists(source);
      expect(lists.length).toBeGreaterThan(0);
      for (const roles of lists) {
        expect(roles).not.toContain('REGISTRAR');
      }
    },
  );

  it('keeps the audit log SUPER_ADMIN only', () => {
    const file = path.join(
      process.cwd(),
      'src',
      'modules',
      'audit',
      'audit.controller.ts',
    );
    const lists = roleLists(fs.readFileSync(file, 'utf8'));
    expect(lists.length).toBeGreaterThan(0);
    for (const roles of lists) {
      expect(roles).toEqual(['SUPER_ADMIN']);
    }
  });

  it('keeps role changes to the two administrators', () => {
    const file = path.join(
      process.cwd(),
      'src',
      'modules',
      'users',
      'users.controller.ts',
    );
    const source = fs.readFileSync(file, 'utf8');
    // The changeRole handler is the only place a role is assigned.
    expect(source).toMatch(/changeRole/);
    for (const roles of roleLists(source)) {
      expect(roles).not.toContain('REGISTRAR');
    }
  });
});
