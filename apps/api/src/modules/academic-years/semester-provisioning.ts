/**
 * Semester provisioning for an academic year.
 *
 * A programme (Department) declares how many semesters each of its academic
 * years has. Creating a year provisions that many semesters named
 * "Semester 1".."Semester N". The default (2) matches every Lorcan programme
 * and every pre-existing row, so this is a no-op change for the current data.
 *
 * One place, used by the create-year path and the one-off backfill script, so
 * the two cannot drift.
 */

export const DEFAULT_SEMESTER_COUNT = 2;

/** Clamps a programme's count to a usable value, falling back to the default. */
export function normalizeSemesterCount(
  value: number | null | undefined,
): number {
  if (value == null || !Number.isInteger(value) || value < 1) {
    return DEFAULT_SEMESTER_COUNT;
  }
  // Guard against a pathological value; a year does not have thousands of
  // semesters. 12 covers any real medical programme.
  return Math.min(value, 12);
}

/** ["Semester 1", "Semester 2", ...] for a count. */
export function semesterNamesFor(count: number): string[] {
  const total = normalizeSemesterCount(count);
  return Array.from({ length: total }, (_, index) => `Semester ${index + 1}`);
}
