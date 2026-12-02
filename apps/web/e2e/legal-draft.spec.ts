import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Draft policy pages (/privacy, /terms).
 *
 * Both pages are public because the sign-in consent sentence links to them,
 * but the wording is awaiting college approval. Until it is approved the pages
 * must stay out of search results and must carry the visible draft banner.
 * This spec is the gate for that: it fails if either safeguard disappears.
 *
 * Screenshots are opt-in:
 *   $env:E2E_LEGAL_SCREENSHOTS = "1"
 *   npx playwright test e2e/legal-draft.spec.ts
 *
 * Output: C:\Users\<you>\Desktop\lor-screens\legal-draft\
 * (override with LEGAL_SCREENSHOT_DIR). Never written inside the repository.
 */
const SCREENSHOTS = process.env.E2E_LEGAL_SCREENSHOTS === "1";

const OUT_DIR =
  process.env.LEGAL_SCREENSHOT_DIR ??
  path.join(homedir(), "Desktop", "lor-screens", "legal-draft");

const PAGES = [
  { route: "/privacy", name: "privacy", heading: "Privacy notice" },
  { route: "/terms", name: "terms", heading: "Terms of use" },
] as const;

const WIDTHS = [390, 1280] as const;
const THEMES = ["light", "dark"] as const;

test.beforeAll(() => {
  if (SCREENSHOTS) mkdirSync(OUT_DIR, { recursive: true });
});

/** Load a page with the viewport and theme a screenshot would use. */
async function visit(
  page: Page,
  route: string,
  theme: string,
  width: number,
) {
  await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
  await page.addInitScript((value) => {
    window.localStorage.setItem("lm-theme", value);
  }, theme);
  return page.goto(route, { waitUntil: "networkidle" });
}

for (const entry of PAGES) {
  test.describe(entry.route, () => {
    test("is noindex and labelled a draft pending approval", async ({
      page,
    }) => {
      const response = await visit(page, entry.route, "light", 1280);
      expect(response?.status()).toBe(200);

      // Both carriers of the robots signal: the response header (what a
      // crawler sees first) and the rendered meta tag.
      expect(response?.headers()["x-robots-tag"]).toContain("noindex");
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
        "content",
        /noindex/,
      );

      const banner = page.getByRole("note");
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(/draft, pending college approval/i);

      // Policy pages are public and must keep a single page title.
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(
        page.getByRole("heading", { level: 1, name: entry.heading }),
      ).toBeVisible();
    });
  });
}

if (SCREENSHOTS) {
  for (const entry of PAGES) {
    for (const width of WIDTHS) {
      for (const theme of THEMES) {
        test(`captures ${entry.name} at ${width}px, ${theme}`, async ({
          page,
        }) => {
          const response = await visit(page, entry.route, theme, width);
          expect(response?.status()).toBe(200);
          await expect(page.getByRole("note")).toContainText(
            /draft, pending college approval/i,
          );
          await page.screenshot({
            path: path.join(OUT_DIR, `${entry.name}-${width}-${theme}.png`),
            fullPage: true,
          });
        });
      }
    }
  }
}
