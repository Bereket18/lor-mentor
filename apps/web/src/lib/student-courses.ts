/**
 * The one wording a student sees when their course list is empty because the
 * college has not placed them in an academic year/batch yet — or because that
 * batch has no published courses yet. The courses page, the dashboard and the
 * in-page course search all read from here, so the message cannot drift.
 *
 * A student with no `departmentId`/`academicYearId` gets an empty list from
 * `GET /courses/my-year` (the API returns nothing rather than leaking another
 * year's courses), which is exactly the case this covers.
 */
export const NO_BATCH_COURSES_MESSAGE =
  "Your courses appear once the college assigns your batch. Contact the college office if this looks wrong";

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
