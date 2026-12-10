/**
 * The one wording a student sees when their course list is empty because the
 * college has not placed them in a department/year yet — or because that
 * year has no published courses yet. The courses page, the dashboard and the
 * in-page course search all read from here, so the message cannot drift.
 *
 * A student with no `departmentId`/`academicYearId` gets an empty list from
 * `GET /courses/my-year` (the API returns nothing rather than leaking another
 * year's courses), which is exactly the case this covers.
 *
 * Deliberately neutral: it names the department and year the student is placed
 * in, never an enrolment "batch". Batches are part of the academic-structure
 * work and do not ship yet; when `ACADEMIC_BATCHES_ENABLED` lands this sentence
 * switches to the batch wording ("...once the college assigns your batch...")
 * in this one place, so every surface changes together.
 */
export const NO_BATCH_COURSES_MESSAGE =
  "Your courses appear once the college sets up your department and year. Contact the college office if this looks wrong.";

/** Shown when the student has courses but the search box filtered them all out. */
export const NO_COURSE_SEARCH_MESSAGE = "No courses match your search.";

/**
 * Which empty-state message to show.
 *
 * - `visible > 0`: nothing is empty → `null`.
 * - `total === 0`: no courses at all (no batch, or an empty one) → the college
 *   message, the same on every surface.
 * - otherwise: courses exist but the search matched none → the search message.
 */
export function coursesEmptyMessage(
  total: number,
  visible: number,
): string | null {
  if (visible > 0) return null;
  return total === 0 ? NO_BATCH_COURSES_MESSAGE : NO_COURSE_SEARCH_MESSAGE;
}
