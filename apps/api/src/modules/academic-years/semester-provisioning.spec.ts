import {
  DEFAULT_SEMESTER_COUNT,
  normalizeSemesterCount,
  semesterNamesFor,
} from './semester-provisioning';

describe('semester provisioning', () => {
  it('names the semesters Semester 1..N', () => {
    expect(semesterNamesFor(2)).toEqual(['Semester 1', 'Semester 2']);
    expect(semesterNamesFor(3)).toEqual([
      'Semester 1',
      'Semester 2',
      'Semester 3',
    ]);
  });

  it('falls back to the default for a missing or invalid count', () => {
    expect(normalizeSemesterCount(undefined)).toBe(DEFAULT_SEMESTER_COUNT);
    expect(normalizeSemesterCount(null)).toBe(DEFAULT_SEMESTER_COUNT);
    expect(normalizeSemesterCount(0)).toBe(DEFAULT_SEMESTER_COUNT);
    expect(normalizeSemesterCount(-3)).toBe(DEFAULT_SEMESTER_COUNT);
    expect(normalizeSemesterCount(2.5)).toBe(DEFAULT_SEMESTER_COUNT);
    expect(semesterNamesFor(0)).toHaveLength(DEFAULT_SEMESTER_COUNT);
  });

  it('keeps a real count and clamps a pathological one', () => {
    expect(normalizeSemesterCount(5)).toBe(5);
    expect(normalizeSemesterCount(9999)).toBe(12);
  });
});
