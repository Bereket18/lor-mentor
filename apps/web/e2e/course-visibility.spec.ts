import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { STUDENT_EMAIL, STUDENT_PASSWORD, setTheme, signIn, type Theme } from "./support-helpers";

/**
 * Course-visibility empty states for a student with no batch (no department or
 * academic year yet) — the support fixture student, who is not placed in one.
 *
 *   $env:E2E_RUN_COURSE_VISIBILITY=1
 *   $env:DATABASE_URL="postgresql://…/lor_course_visibility"   # the DB the API runs on
 *   $env:COURSE_VISIBILITY_SCREENSHOT_DIR="C:\Users\you\Desktop\lor-screens\course-visibility"
 *   npx playwright test e2e/course-visibility.spec.ts --workers=1
 *
 * Coverage: the courses page, the dashboard and the course search must show the
 * no-batch message instead of a blank area, a spinner or an error. Screenshots
 * are written at 390 and 1280 px in both themes.
 *
 * Refuses NODE_ENV=production and any DATABASE_URL that is not a disposable
 * database (the same rule the fixture seeder uses). It never reads a .env file
 * and only judges the database name, never connects to it.
 */
test.skip(
  process.env.E2E_RUN_COURSE_VISIBILITY !== "1",
  "Set E2E_RUN_COURSE_VISIBILITY=1 (and DATABASE_URL to the disposable fixture database) to run.",
);

/** The exact wording a student sees when the college has not placed them yet. */
const NO_BATCH_MESSAGE =
  "Your courses appear once the college sets up your department and year. Contact the college office if this looks wrong.";
const NO_SEARCH_MATCH = "No courses match your search.";

const OUT_DIR =
  process.env.COURSE_VISIBILITY_SCREENSHOT_DIR ??
  path.join(homedir(), "Desktop", "lor-screens", "course-visibility");

const WIDTHS = [390, 1280] as const;
const THEMES: Theme[] = ["light", "dark"];

/**
 * Mirror of apps/api/src/common/utils/disposable-database.ts (kept inline so
 * the web package does not import API source). Judges the database NAME only.
 */
function assertDisposableDatabaseUrl(url: string | undefined) {
  if (!url) throw new Error("DATABASE_URL is not set; refusing to capture.");
  let name = "";
  try {
    name = decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    /* falls through to the refusal below */
  }
  if (
    !name ||
    !(
      /(e2e|test|disposable|qa)/i.test(name) ||
      name === "lor_mentor_ci" ||
      name === "lor_course_visibility"
    )
  ) {
    throw new Error(
      `Refusing to run against "${name || "(unparseable)"}": the database name must contain e2e, test, disposable or qa.`,
    );
  }
}

test.beforeAll(() => {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Refusing to run against NODE_ENV=production.");
  }
  assertDisposableDatabaseUrl(process.env.DATABASE_URL);
  mkdirSync(OUT_DIR, { recursive: true });
  console.log(`SCREENSHOT DIR ${OUT_DIR}`);
});

async function settle(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

async function shot(page: Page, name: string, width: number, theme: Theme) {
  await settle(page);
  const file = path.join(OUT_DIR, `${name}-${width}-${theme}.png`);
  await page.screenshot({ path: file, fullPage: true, animations: "disabled" });
  console.log(`SCREENSHOT ${file}`);
}

test("a student with no batch sees the message on the courses page and the dashboard", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);

  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await setTheme(page, theme);

      await page.goto("/courses", { waitUntil: "networkidle" });
      await expect(page.getByText(NO_BATCH_MESSAGE)).toBeVisible({
        timeout: 45_000,
      });
      await shot(page, "courses-no-batch", width, theme);

      await page.goto("/dashboard", { waitUntil: "networkidle" });
      await expect(page.getByText(NO_BATCH_MESSAGE)).toBeVisible({
        timeout: 45_000,
      });
      await shot(page, "dashboard-no-batch", width, theme);
    }
  }
});

test("the course search explains a no-match instead of going blank", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);

  // Give the student a couple of courses so the search box has something to
  // filter; then a query that matches none must explain itself.
  await page.route("**/api/v1/courses/my-year", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify([
        { id: "stub-course-1", title: "Anatomy", _count: { materials: 3 } },
        { id: "stub-course-2", title: "Physiology", _count: { materials: 5 } },
      ]),
    });
  });

  for (const width of WIDTHS) {
    for (const theme of THEMES) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await setTheme(page, theme);

      await page.goto("/courses", { waitUntil: "networkidle" });
      await page
        .getByPlaceholder(/search your courses/i)
        .fill("zzzz-no-such-course");
      await expect(page.getByText(NO_SEARCH_MATCH)).toBeVisible();
      await expect(page.getByText(NO_BATCH_MESSAGE)).toHaveCount(0);
      await shot(page, "courses-search-no-match", width, theme);
    }
  }

  await page.unroute("**/api/v1/courses/my-year");
});
