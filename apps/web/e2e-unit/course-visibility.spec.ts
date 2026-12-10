import { expect, test } from "@playwright/test";
import {
  NO_BATCH_COURSES_MESSAGE,
  NO_COURSE_SEARCH_MESSAGE,
  coursesEmptyMessage,
} from "../src/lib/student-courses";
import {
  MATERIAL_PUBLISHED_BY_DEFAULT,
  materialPublishFields,
  materialPublishLabel,
  nextPublishState,
} from "../src/lib/material-publish";

/**
 * Regression guards for the course-visibility student and teacher surfaces.
 *
 * These are pure-module tests (no browser, no dev server) so they run in the
 * same `npm run test:unit` gate as the rest of the e2e-unit suite.
 */

test.describe("student course empty states", () => {
  test("no courses shows the neutral college-placement message, verbatim", () => {
    expect(coursesEmptyMessage(0, 0)).toBe(NO_BATCH_COURSES_MESSAGE);
    // The exact wording the review asked for, so a reword is a test failure.
    // Deliberately does NOT say "batch": batches ship with
    // ACADEMIC_BATCHES_ENABLED (see student-courses.ts).
    expect(NO_BATCH_COURSES_MESSAGE).toBe(
      "Your courses appear once the college sets up your department and year. Contact the college office if this looks wrong.",
    );
  });

  test("courses but no search hit shows the search message, not the batch one", () => {
    expect(coursesEmptyMessage(3, 0)).toBe(NO_COURSE_SEARCH_MESSAGE);
    expect(coursesEmptyMessage(3, 0)).not.toBe(NO_BATCH_COURSES_MESSAGE);
  });

  test("a visible course shows no empty state at all", () => {
    expect(coursesEmptyMessage(3, 1)).toBeNull();
    expect(coursesEmptyMessage(0, 0)).not.toBeNull();
  });
});

test.describe("teacher material publish switch", () => {
  test("a new material is published by default", () => {
    expect(MATERIAL_PUBLISHED_BY_DEFAULT).toBe(true);
    expect(materialPublishFields(true).isPublished).toBe(true);
  });

  test("unchecking the switch sends isPublished false", () => {
    expect(materialPublishFields(false)).toEqual({ isPublished: false });
    expect(nextPublishState(true)).toBe(false);
    expect(nextPublishState(false)).toBe(true);
  });

  test("the badge reads Published or Draft", () => {
    expect(materialPublishLabel(true)).toBe("Published");
    expect(materialPublishLabel(false)).toBe("Draft");
  });
});
