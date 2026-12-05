import { expect, test } from "@playwright/test";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  STUDENT_EMAIL,
  STUDENT_PASSWORD,
  SUPPORT_ENABLED,
  signIn,
} from "./support-helpers";

/**
 * One h1 per signed-in page.
 *
 * The topbar used to render the route label as an h1, so every signed-in page
 * had two headings. This walks the reachable pages and reports the ones that
 * still do not have exactly one, instead of trusting a code search.
 *
 * Prereqs are the same as support.spec.ts: API on :4000 against the seeded
 * disposable database and the web app on :3000, enabled with E2E_RUN_SUPPORT=1.
 */
test.skip(
  !SUPPORT_ENABLED,
  "Set E2E_RUN_SUPPORT=1 and seed the support fixtures to enable these tests.",
);

const STUDENT_ROUTES = [
  "/dashboard",
  "/courses",
  "/ai-tutor",
  "/anatomy",
  "/flashcards",
  "/quiz",
  "/forum",
  "/progress",
  "/notifications",
  "/profile",
  "/support",
  "/support/tickets",
  "/support/new",
] as const;

const ADMIN_ROUTES = [
  "/admin",
  "/admin/users",
  "/admin/payments",
  "/admin/plans",
  "/admin/courses",
  "/admin/audit",
  "/admin/support",
  "/admin/banks",
  "/admin/moderation",
  "/admin/anatomy",
] as const;

async function h1Failures(
  page: import("@playwright/test").Page,
  routes: readonly string[],
): Promise<string[]> {
  const failures: string[] = [];
  for (const route of routes) {
    await page.goto(route, { waitUntil: "networkidle" });
    const count = await page.locator("h1").count();
    if (count !== 1) failures.push(`${route} (h1=${count})`);
  }
  return failures;
}

test.describe("signed-in pages have exactly one h1", () => {
  test("student pages", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD, "student");
    const failures = await h1Failures(page, STUDENT_ROUTES);
    expect(
      failures,
      `student pages without exactly one h1: ${failures.join(", ") || "none"}`,
    ).toEqual([]);
  });

  test("admin pages", async ({ page }) => {
    test.setTimeout(240_000);
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD, "admin");
    const failures = await h1Failures(page, ADMIN_ROUTES);
    expect(
      failures,
      `admin pages without exactly one h1: ${failures.join(", ") || "none"}`,
    ).toEqual([]);
  });
});
