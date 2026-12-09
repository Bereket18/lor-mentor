import {
  canOpenCourse,
  canOpenMaterial,
  courseWhereForActor,
  materialWhereForActor,
  type CourseVisibilityActor,
  type CourseVisibilityShape,
} from './course-visibility';

const actor = (
  overrides: Partial<CourseVisibilityActor> = {},
): CourseVisibilityActor => ({
  id: 'user-1',
  role: 'STUDENT',
  departmentId: 'dept-a',
  academicYearId: 'year-a1',
  ...overrides,
});

const course = (
  overrides: Partial<CourseVisibilityShape> = {},
): CourseVisibilityShape => ({
  teacherId: 'teacher-1',
  isPublished: true,
  isArchived: false,
  semester: {
    academicYearId: 'year-a1',
    academicYear: { departmentId: 'dept-a' },
  },
  ...overrides,
});

describe('course-visibility rule', () => {
  describe('canOpenCourse', () => {
    it('lets an admin open any course, draft or archived included', () => {
      expect(
        canOpenCourse(actor({ role: 'ADMIN' }), course({ isPublished: false })),
      ).toBe(true);
      expect(
        canOpenCourse(
          actor({ role: 'SUPER_ADMIN' }),
          course({ isArchived: true }),
        ),
      ).toBe(true);
    });

    it('lets a teacher open only their own course', () => {
      expect(
        canOpenCourse(actor({ role: 'TEACHER', id: 'teacher-1' }), course()),
      ).toBe(true);
      expect(
        canOpenCourse(actor({ role: 'TEACHER', id: 'teacher-2' }), course()),
      ).toBe(false);
      expect(
        canOpenCourse(
          actor({ role: 'TEACHER', id: 'teacher-1' }),
          course({ isArchived: true }),
        ),
      ).toBe(false);
    });

    it('lets a student open a published course in their own department and year', () => {
      expect(canOpenCourse(actor(), course())).toBe(true);
    });

    it('refuses another year even inside the same department', () => {
      expect(
        canOpenCourse(
          actor(),
          course({
            semester: {
              academicYearId: 'year-a2',
              academicYear: { departmentId: 'dept-a' },
            },
          }),
        ),
      ).toBe(false);
    });

    it('refuses another department', () => {
      expect(
        canOpenCourse(
          actor(),
          course({
            semester: {
              academicYearId: 'year-a1',
              academicYear: { departmentId: 'dept-b' },
            },
          }),
        ),
      ).toBe(false);
    });

    it('refuses a draft or archived course', () => {
      expect(canOpenCourse(actor(), course({ isPublished: false }))).toBe(false);
      expect(canOpenCourse(actor(), course({ isArchived: true }))).toBe(false);
    });

    it('refuses a student with no department or year', () => {
      expect(
        canOpenCourse(actor({ departmentId: null }), course()),
      ).toBe(false);
      expect(
        canOpenCourse(actor({ academicYearId: null }), course()),
      ).toBe(false);
    });

    it('never opens a single course for a guest / unknown role', () => {
      expect(canOpenCourse(actor({ role: 'GUEST' }), course())).toBe(false);
    });
  });

  describe('canOpenMaterial', () => {
    it('hides an unpublished material from a student', () => {
      expect(canOpenMaterial(actor(), course(), { isPublished: false })).toBe(
        false,
      );
      expect(canOpenMaterial(actor(), course(), { isPublished: true })).toBe(
        true,
      );
    });

    it('still shows a draft material to its teacher and to an admin', () => {
      expect(
        canOpenMaterial(
          actor({ role: 'TEACHER', id: 'teacher-1' }),
          course(),
          { isPublished: false },
        ),
      ).toBe(true);
      expect(
        canOpenMaterial(actor({ role: 'ADMIN' }), course(), {
          isPublished: false,
        }),
      ).toBe(true);
    });

    it('refuses a material in a course the actor cannot open', () => {
      expect(
        canOpenMaterial(
          actor(),
          course({ isPublished: false }),
          { isPublished: true },
        ),
      ).toBe(false);
    });
  });

  describe('courseWhereForActor', () => {
    it('does not restrict an admin', () => {
      expect(courseWhereForActor(actor({ role: 'ADMIN' }))).toEqual({});
    });

    it('restricts a teacher to their own non-archived courses', () => {
      expect(courseWhereForActor(actor({ role: 'TEACHER' }))).toEqual({
        teacherId: 'user-1',
        isArchived: false,
      });
    });

    it('requires published + non-archived + own department + own year for a student', () => {
      expect(courseWhereForActor(actor())).toEqual({
        isPublished: true,
        isArchived: false,
        semester: {
          academicYearId: 'year-a1',
          academicYear: { departmentId: 'dept-a' },
        },
      });
    });

    it('matches nothing for a student with no department or year', () => {
      expect(courseWhereForActor(actor({ departmentId: null }))).toEqual({
        id: { in: [] },
      });
    });

    it('falls back to the public sample for a guest', () => {
      expect(courseWhereForActor(actor({ role: 'GUEST' }))).toEqual({
        isPublished: true,
        isArchived: false,
      });
    });
  });

  describe('materialWhereForActor', () => {
    it('limits students to published materials', () => {
      expect(materialWhereForActor(actor())).toEqual({ isPublished: true });
    });

    it('does not restrict staff', () => {
      expect(materialWhereForActor(actor({ role: 'ADMIN' }))).toEqual({});
      expect(materialWhereForActor(actor({ role: 'TEACHER' }))).toEqual({});
    });
  });
});
