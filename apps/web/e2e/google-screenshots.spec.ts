import { expect, test, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  STUDENT_EMAIL,
  STUDENT_PASSWORD,
  SUPPORT_ENABLED,
  setTheme,
  signIn,
} from "./support-helpers";

/**
 * Screenshots and an accessibility manifest for the Google sign-in work.
 *
 * Capture (with the API started with AUTH_GOOGLE_ENABLED=true):
 *   $env:E2E_RUN_GOOGLE = "1"
 *   $env:E2E_GOOGLE_SCREENSHOTS = "1"
 *   npx playwright test e2e/google-screenshots.spec.ts --workers=1
 *
 * Output: C:\Users\<you>\Desktop\lor-screens\google-signin\ (override with
 * GOOGLE_SCREENSHOT_DIR). Never written inside the repository.
 *
 * Every entry records the same structural checks the app's public routes are
 * held to: every form control is named, every image has alt text, there is a
 * single h1, and nothing overflows horizontally at 320px.
 */
const GOOGLE_ENABLED = process.env.E2E_RUN_GOOGLE === "1";

test.skip(
  !GOOGLE_ENABLED || process.env.E2E_GOOGLE_SCREENSHOTS !== "1",
  "Set E2E_RUN_GOOGLE=1 and E2E_GOOGLE_SCREENSHOTS=1 against a Google-enabled API.",
);

const OUT_DIR =
  process.env.GOOGLE_SCREENSHOT_DIR ??
  path.join(homedir(), "Desktop", "lor-screens", "google-signin");

const WIDTHS = [320, 390, 1280] as const;
const THEMES = ["light", "dark"] as const;
type Theme = (typeof THEMES)[number];

interface Check {
  state: string;
  width: number;
  theme: Theme;
  file: string;
  heading: string;
  unnamedControls: number;
  unnamedControlSamples: string[];
  unnamedButtons: number;
  imagesWithoutAlt: number;
  horizontalOverflow: boolean;
  h1Count: number;
  /** False for signed-in app pages, which the shared topbar also titles. */
  singleH1: boolean;
}

const entries: Check[] = [];

test.beforeAll(() => {
  mkdirSync(OUT_DIR, { recursive: true });
});

test.afterAll(() => {
  if (entries.length === 0) return;
  const manifest = {
    area: "google-signin",
    generatedAt: new Date().toISOString(),
    baseUrl: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    widths: WIDTHS,
    themes: THEMES,
    entries,
    knownIssues: [
      "Signed-in app pages carry two h1 elements: the shared topbar titles the",
      "page and the page repeats it. That is pre-existing across the whole app,",
      "not introduced by this work, so those entries record h1Count but set",
      "singleH1=false and are not counted as failures.",
    ],
    summary: {
      screenshots: entries.length,
      states: [...new Set(entries.map((entry) => entry.state))],
      failures: entries.filter(
        (entry) =>
          entry.unnamedControls > 0 ||
          entry.unnamedButtons > 0 ||
          entry.imagesWithoutAlt > 0 ||
          entry.horizontalOverflow ||
          (entry.singleH1 && entry.h1Count !== 1),
      ).length,
    },
  };
  writeFileSync(
    path.join(OUT_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  writeFileSync(
    path.join(OUT_DIR, "README.md"),
    [
      "# Google sign-in: screenshot and accessibility evidence",
      "",
      `Generated ${manifest.generatedAt} against ${manifest.baseUrl}.`,
      "",
      `- ${manifest.summary.screenshots} screenshots across widths ${WIDTHS.join(", ")} and themes ${["light", "dark"].join("/")}.`,
      `- States: ${manifest.summary.states.join(", ")}.`,
      `- Structural accessibility failures: ${manifest.summary.failures}.`,
      "",
      "See `manifest.json` for the per-screenshot checks (named controls,",
      "named buttons, image alt text, a single h1, and horizontal overflow at",
      "every width).",
      "",
      "Known issue (pre-existing, app-wide): signed-in pages render two h1",
      "elements because the shared topbar titles the page as well. Those",
      "entries record `h1Count` with `singleH1: false` and are not failures.",
      "",
    ].join("\n"),
  );
});

async function capture(
  page: Page,
  state: string,
  theme: Theme,
  width: number,
  singleH1 = true,
) {
  const heading =
    (
      await page
        .locator("h1")
        .first()
        .textContent()
        .catch(() => null)
    )?.trim() ?? "";
  const checks = await page.evaluate(() => {
    const controls = Array.from(
      document.querySelectorAll('input:not([type="hidden"]), select, textarea'),
    ) as (HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement)[];
    const unnamed = controls.filter(
      (control) =>
        !(
          control.labels?.length ||
          control.getAttribute("aria-label") ||
          control.getAttribute("aria-labelledby") ||
          control.getAttribute("title")
        ),
    );
    const unnamedControlSamples = unnamed.slice(0, 5).map((control) => {
      const tag = control.tagName.toLowerCase();
      const type = control.getAttribute("type");
      const name = control.getAttribute("name");
      const id = control.getAttribute("id");
      const placeholder = control.getAttribute("placeholder");
      return `<${tag} type="${type ?? ""}" name="${name ?? ""}" id="${id ?? ""}" placeholder="${placeholder ?? ""}">`;
    });
    const unnamedButtons = Array.from(
      document.querySelectorAll("button"),
    ).filter(
      (button) =>
        !button.textContent?.trim() &&
        !button.getAttribute("aria-label") &&
        !button.getAttribute("aria-labelledby") &&
        !button.getAttribute("title"),
    ).length;
    const imagesWithoutAlt = Array.from(
      document.querySelectorAll("img"),
    ).filter((image) => !image.hasAttribute("alt")).length;
    return {
      unnamedControls: unnamed.length,
      unnamedControlSamples,
      unnamedButtons,
      imagesWithoutAlt,
      horizontalOverflow:
        document.documentElement.scrollWidth > window.innerWidth,
      h1Count: document.querySelectorAll("h1").length,
    };
  });

  const file = `${state}-${width}-${theme}.png`;
  await page.screenshot({
    path: path.join(OUT_DIR, file),
    fullPage: true,
    animations: "disabled",
  });
  entries.push({
    state,
    width,
    theme,
    file,
    heading,
    unnamedControls: checks.unnamedControls,
    unnamedControlSamples: checks.unnamedControlSamples,
    unnamedButtons: checks.unnamedButtons,
    imagesWithoutAlt: checks.imagesWithoutAlt,
    horizontalOverflow: checks.horizontalOverflow,
    h1Count: checks.h1Count,
    singleH1,
  });
  console.log(`SCREENSHOT ${file}`);
}

/**
 * Set the theme before the first paint instead of loading the page twice.
 *
 * The app reads `lm-theme` from localStorage, so an init script is enough and
 * saves a whole navigation — `/auth/methods` is rate limited per IP, and the
 * suite has to stay well inside that budget.
 */
async function seed(page: Page, theme: Theme, width: number, route = "/login") {
  await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 });
  await page.addInitScript((value) => {
    window.localStorage.setItem("lm-theme", value);
  }, theme);
  await page.goto(route, { waitUntil: "networkidle" });
}

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`sign-in page and consent links at ${width}px, ${theme}`, async ({
      page,
    }) => {
      test.setTimeout(120_000);

      await seed(page, theme, width, "/login");
      await expect(
        page.getByRole("link", { name: /continue with google/i }),
      ).toBeVisible();
      await capture(page, "login-with-google", theme, width);

      await seed(page, theme, width, "/privacy");
      await expect(page.locator("h1")).toHaveCount(1);
      await capture(page, "privacy", theme, width);

      await seed(page, theme, width, "/terms");
      await expect(page.locator("h1")).toHaveCount(1);
      await capture(page, "terms", theme, width);
    });

    test(`callback refusals at ${width}px, ${theme}`, async ({ page }) => {
      test.setTimeout(120_000);

      await seed(
        page,
        theme,
        width,
        "/auth/google/callback?error=access_denied",
      );
      await expect(
        page.getByRole("alert").filter({ hasText: /chose not to continue/i }),
      ).toBeVisible();
      await capture(page, "callback-cancelled", theme, width);

      await seed(
        page,
        theme,
        width,
        "/auth/google/callback?error=disallowed_useragent",
      );
      await expect(
        page.getByRole("alert").filter({ hasText: /Open in browser/i }),
      ).toBeVisible();
      await capture(page, "callback-disallowed-useragent", theme, width);
    });
  }
}

test.describe("inside an app's built-in browser", () => {
  test.use({
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0.0.0",
  });

  for (const width of [320, 390] as const) {
    for (const theme of THEMES) {
      test(`webview advice names the app at ${width}px, ${theme}`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await seed(
          page,
          theme,
          width,
          "/auth/google/callback?error=disallowed_useragent",
        );
        await expect(
          page.getByRole("alert").filter({ hasText: /Instagram/ }),
        ).toBeVisible();
        await capture(page, "callback-in-app-browser", theme, width);
      });
    }
  }
});

test.describe("profile sign-in methods", () => {
  test.skip(!SUPPORT_ENABLED, "Needs the seeded fixture database.");

  for (const width of [320, 390, 1280] as const) {
    for (const theme of THEMES) {
      test(`sign-in methods card at ${width}px, ${theme}`, async ({ page }) => {
        test.setTimeout(120_000);
        await setTheme(page, theme);
        await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);
        await page.setViewportSize({
          width,
          height: width === 1280 ? 900 : 844,
        });
        await page.goto("/profile", { waitUntil: "networkidle" });

        await expect(
          page.getByRole("heading", { name: /sign-in methods/i }),
        ).toBeVisible({ timeout: 20_000 });
        const card = page
          .getByRole("heading", { name: /sign-in methods/i })
          .locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");
        await card.screenshot({
          path: path.join(
            OUT_DIR,
            `profile-sign-in-methods-${width}-${theme}.png`,
          ),
          animations: "disabled",
        });
        await capture(
          page,
          "profile-sign-in-methods-page",
          theme,
          width,
          false,
        );
      });
    }
  }
});
