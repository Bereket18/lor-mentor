import { expect, test } from "@playwright/test";

/**
 * The public help centre at /help.
 *
 * These tests need no seeded data and no signed-in account: the page is the
 * one support surface a locked-out student can reach. They do need the API on
 * :4000 for the contact/banner config; when it is unreachable the page falls
 * back to "banner shown, no mailbox", which is also a valid state and is
 * asserted through the live config below rather than hard-coded.
 */
test.describe("public help centre", () => {
  test("is readable without signing in, with searchable articles", async ({
    page,
  }) => {
    const response = await page.goto("/help", { waitUntil: "networkidle" });
    expect(response?.status()).toBe(200);

    // The page rendered rather than redirecting to /login.
    await expect(page).toHaveURL(/\/help$/);
    await expect(
      page.getByRole("heading", { name: "Help and support" }),
    ).toBeVisible();
    await expect(page.getByText(/Common questions/i)).toBeVisible();

    const search = page.getByLabel("Search help articles");
    await expect(search).toBeVisible();
    await search.fill("pending");
    // The article set always contains a pending-payment answer, and the list
    // narrows to it.
    await expect(page.getByText(/says PENDING/i)).toBeVisible();
    await expect(page.getByText(/How do support tickets work/i)).toHaveCount(0);
    await expect(page.getByText(/\d+ of 12 articles/i)).toBeVisible();
  });

  test("cannot create a ticket without an account", async ({ page }) => {
    await page.goto("/help", { waitUntil: "networkidle" });

    // No ticket form fields leak onto the public page.
    await expect(page.locator("#ticket-subject")).toHaveCount(0);
    await expect(page.locator("#ticket-body")).toHaveCount(0);

    // The call to action sends the reader through sign-in first.
    const cta = page.getByRole("link", { name: /sign in to open a ticket/i });
    await expect(cta).toBeVisible();
    await expect(cta).toHaveAttribute(
      "href",
      "/login?redirect=%2Fsupport%2Fnew",
    );
  });

  test("is kept out of search results", async ({ page }) => {
    const response = await page.goto("/help", { waitUntil: "domcontentloaded" });
    expect(response?.headers()["x-robots-tag"]).toContain("noindex");

    const robots = page.locator('meta[name="robots"]');
    await expect(robots).toHaveAttribute("content", /noindex/);
  });

  test("shows the college mailbox, or says none is published", async ({
    page,
  }) => {
    const info = await page.request.get("/api/v1/support/public/info");
    expect(info.ok()).toBe(true);
    const { supportEmail, draftBanner } = (await info.json()) as {
      supportEmail: string | null;
      draftBanner: boolean;
    };

    await page.goto("/help", { waitUntil: "networkidle" });

    if (supportEmail) {
      await expect(
        page.getByRole("link", { name: supportEmail }),
      ).toHaveAttribute("href", `mailto:${supportEmail}`);
    } else {
      await expect(
        page.getByText(/has not published a support email address/i),
      ).toBeVisible();
    }

    if (draftBanner) {
      await expect(page.getByText(/draft guidance/i)).toBeVisible();
    } else {
      await expect(page.getByText(/draft guidance/i)).toHaveCount(0);
    }
  });

  test("the auth pages link a stuck visitor here", async ({ page }) => {
    for (const path of [
      "/login",
      "/register",
      "/verify-email",
      "/admin-login",
    ]) {
      await page.goto(path, { waitUntil: "networkidle" });
      const link = page.locator('a[href="/help"]').first();
      await expect(link, `${path} should link to /help`).toBeVisible({
        timeout: 30_000,
      });
      await expect(link).toContainText(/help centre/i);
    }
  });
});
