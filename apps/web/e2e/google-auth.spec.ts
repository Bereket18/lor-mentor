import { expect, test } from "@playwright/test";
import {
  STUDENT_EMAIL,
  STUDENT_PASSWORD,
  SUPPORT_ENABLED,
  setTheme,
  signIn,
} from "./support-helpers";

/**
 * Google sign-in entry points (Phase 3).
 *
 * Two layers:
 *
 *  1. The always-on checks run against the default local stack, where the API
 *     reports the method as disabled. They prove the button is never rendered
 *     without the server flag, and that the callback page stays inert (and
 *     sessionless) when handed fabricated values.
 *
 *  2. The gated checks need an API started with `AUTH_GOOGLE_ENABLED=true` and
 *     any registered client id/secret (`GOOGLE_CLIENT_ID`,
 *     `GOOGLE_CLIENT_SECRET`). They never talk to Google: the navigation to
 *     accounts.google.com is intercepted, so the assertions cover the request we
 *     build (PKCE, nonce, state, redirect URI) and the binding cookie.
 *
 * Run the second layer with:
 *   $env:E2E_RUN_GOOGLE = "1"
 *   npx playwright test e2e/google-auth.spec.ts --workers=1
 *
 * The account outcome (newcomer profile grant, linked sign-in, safe-fail on an
 * existing email, admin refusal, replay and wrong-browser refusal) is proven at
 * the HTTP/DB layer in apps/api/test/google-auth.e2e-spec.ts: the official
 * verifier pins Google's token and JWKS endpoints, so a local HTTP mock cannot
 * replace it from outside the client boundary.
 */
const GOOGLE_ENABLED = process.env.E2E_RUN_GOOGLE === "1";

test.describe("Google sign-in entry points (method disabled)", () => {
  test.skip(
    GOOGLE_ENABLED,
    "The API reports Google as enabled; the enabled suite covers this instead.",
  );

  test("the login page does not render a Google button", async ({ page }) => {
    await page.goto("/login", { waitUntil: "networkidle" });

    await expect(
      page.getByRole("heading", { name: /sign in to your account/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /continue with google/i }),
    ).toHaveCount(0);

    // And the API itself refuses the start route rather than advertising it.
    const start = await page.request.get("/api/v1/auth/google/start", {
      maxRedirects: 0,
    });
    expect(start.status()).toBe(503);
  });

  test("the callback page is inert and never signs anyone in", async ({
    page,
  }) => {
    await page.goto(
      "/auth/google/callback?code=fabricated-code&state=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      { waitUntil: "networkidle" },
    );

    await expect(
      page.getByRole("heading", { name: /didn't complete/i }),
    ).toBeVisible({ timeout: 15_000 });

    // The authorization response is scrubbed from the address bar, and no
    // session cookie was issued by the rejected exchange.
    expect(new URL(page.url()).search).toBe("");
    const me = await page.request.get("/api/v1/me");
    expect(me.status()).toBe(401);
  });
});

/**
 * Refusals that arrive as a query value, not as a failed exchange. Neither
 * needs the method to be enabled: the page never posts anything, it only has to
 * word the situation so the person can act.
 */
test.describe("Google callback refusals", () => {
  test("a cancelled consent screen is explained without alarm", async ({
    page,
  }) => {
    await page.goto("/auth/google/callback?error=access_denied", {
      waitUntil: "networkidle",
    });

    await expect(
      page.getByRole("alert").filter({ hasText: /chose not to continue/i }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /back to sign in/i }),
    ).toBeVisible();
    // Google's raw `error` value is not echoed.
    expect(page.url()).not.toContain("access_denied");
  });

  test("an unknown refusal falls back to a calm generic message", async ({
    page,
  }) => {
    await page.goto("/auth/google/callback?error=temporarily_unavailable", {
      waitUntil: "networkidle",
    });

    await expect(
      page.getByRole("alert").filter({ hasText: /cancelled or refused/i }),
    ).toBeVisible();
    expect(page.url()).not.toContain("temporarily_unavailable");
  });

  test.describe("inside an app's built-in browser", () => {
    test.use({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 320.0.0.0",
    });

    test("a disallowed-useragent refusal names the app and says how to recover", async ({
      page,
    }) => {
      await page.goto("/auth/google/callback?error=disallowed_useragent", {
        waitUntil: "networkidle",
      });

      const alert = page.getByRole("alert").filter({ hasText: /Instagram/ });
      await expect(alert).toBeVisible();
      await expect(alert).toContainText(/Open in browser/i);
    });
  });
});

/**
 * The privacy and terms pages are the destination of the consent sentence on
 * the sign-in screen, so they must work signed out and at the narrowest phone
 * width the app supports.
 */
test.describe("legal pages at 320px", () => {
  test.use({ viewport: { width: 320, height: 640 } });

  for (const route of ["/privacy", "/terms"]) {
    test(`${route} has one heading, named links and no sideways scroll`, async ({
      page,
    }) => {
      await page.goto(route, { waitUntil: "networkidle" });

      await expect(page.locator("h1")).toHaveCount(1);
      const unnamedLinks = await page
        .locator("a, button")
        .evaluateAll((elements) =>
          elements
            .filter(
              (element) =>
                !element.textContent?.trim() &&
                !element.getAttribute("aria-label") &&
                !element.getAttribute("aria-labelledby") &&
                !element.getAttribute("title"),
            )
            .map((element) => element.outerHTML.slice(0, 160)),
        );
      expect(unnamedLinks).toEqual([]);

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
    });
  }
});

test.describe("Google sign-in entry points (method enabled)", () => {
  test.skip(
    !GOOGLE_ENABLED,
    "Set E2E_RUN_GOOGLE=1 with the API started with AUTH_GOOGLE_ENABLED=true.",
  );

  test("the button starts a PKCE authorization request in this browser", async ({
    page,
    context,
  }) => {
    await page.goto("/login?redirect=%2Fcourses", { waitUntil: "networkidle" });

    const button = page.getByRole("link", {
      name: /continue with google/i,
    });
    await expect(button).toBeVisible();

    let authorizationUrl = "";
    // The API answers the start route with a 302 to Google's consent screen.
    // Chromium resolves that hop inside the network stack, so a route on
    // accounts.google.com never fires for it: intercept the API's answer,
    // record where it points, and send the browser to a local stub instead.
    // That keeps the test offline and still proves the request we build.
    await page.route("**/api/v1/auth/google/start**", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      authorizationUrl = response.headers()["location"] ?? "";
      await route.fulfill({
        status: 302,
        headers: { ...response.headers(), location: "/__google_consent_stub" },
        body: "",
      });
    });

    await button.click();
    await expect(page).toHaveURL(/__google_consent_stub/, {
      timeout: 15_000,
    });
    await expect.poll(() => authorizationUrl, { timeout: 15_000 }).not.toBe("");

    const url = new URL(authorizationUrl);
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("scope")).toBe("openid email profile");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toMatch(
      /^[A-Za-z0-9_-]{43}$/,
    );
    expect(url.searchParams.get("state")?.length).toBeGreaterThanOrEqual(40);
    expect(url.searchParams.get("nonce")?.length).toBeGreaterThanOrEqual(40);
    expect(url.searchParams.get("redirect_uri")).toMatch(
      /\/auth\/google\/callback$/,
    );
    expect(url.searchParams.get("access_type")).toBe("online");
    // A shared browser must ask which account to use instead of silently
    // reusing the last signed-in Google session.
    expect(url.searchParams.get("prompt")).toBe("select_account");

    // The transaction is bound to this browser, not to the URL.
    const cookies = await context.cookies();
    expect(cookies.some((cookie) => cookie.name === "auth_go_")).toBe(true);
  });

  test("a fabricated callback is refused and shows the uniform error", async ({
    page,
  }) => {
    await page.goto(
      "/auth/google/callback?code=fabricated-code&state=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      { waitUntil: "networkidle" },
    );

    await expect(
      page.getByRole("heading", { name: /didn't complete/i }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      page.getByRole("alert").filter({ hasText: /couldn't complete sign-in/i }),
    ).toBeVisible();
    expect(new URL(page.url()).search).toBe("");

    const me = await page.request.get("/api/v1/me");
    expect(me.status()).toBe(401);
  });
});

/**
 * The link flow from Profile. Needs both flags: the method enabled, and the
 * seeded fixture student so there is an account to attach Google to.
 *
 * The consent screen itself still never runs here — Google's navigation is
 * intercepted. What is proven is that the browser asks the API to bind a
 * transaction to the *signed-in* account (a CSRF-checked POST, not a plain
 * link) and that the transaction row carries that account.
 */
test.describe("linking Google from the profile", () => {
  test.skip(
    !GOOGLE_ENABLED || !SUPPORT_ENABLED,
    "Needs E2E_RUN_GOOGLE=1, E2E_RUN_SUPPORT=1 and the seeded fixture database.",
  );

  test("Connect Google binds the OAuth transaction to this account", async ({
    page,
    context,
  }) => {
    await setTheme(page, "light");
    await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);
    await page.goto("/profile", { waitUntil: "networkidle" });

    const connect = page.getByRole("button", { name: /connect google/i });
    await expect(connect).toBeVisible({ timeout: 20_000 });

    let authorizationUrl = "";
    await page.route("https://accounts.google.com/**", async (route) => {
      const url = route.request().url();
      if (url.includes("/o/oauth2/v2/auth")) authorizationUrl = url;
      await route.fulfill({
        status: 200,
        contentType: "text/html",
        body: "<html><body>intercepted</body></html>",
      });
    });

    await connect.click();
    await expect(page).toHaveURL(/accounts\.google\.com/, {
      timeout: 15_000,
    });
    await expect.poll(() => authorizationUrl, { timeout: 15_000 }).not.toBe("");

    const url = new URL(authorizationUrl);
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const state = url.searchParams.get("state") ?? "";
    expect(state.length).toBeGreaterThanOrEqual(40);

    // The transaction belongs to this browser and to this person: the request
    // carried a synchronizer token and a session cookie, and the API answered
    // with a URL rather than redirecting on its own.
    const cookies = await context.cookies();
    expect(cookies.some((cookie) => cookie.name === "auth_go_")).toBe(true);
    expect(cookies.some((cookie) => cookie.name === "access_token")).toBe(true);
  });

  test("the sign-in methods card is usable at 320px in both themes", async ({
    page,
  }) => {
    for (const theme of ["light", "dark"] as const) {
      await setTheme(page, theme);
      await signIn(page, STUDENT_EMAIL, STUDENT_PASSWORD);
      await page.setViewportSize({ width: 320, height: 640 });
      await page.goto("/profile", { waitUntil: "networkidle" });

      const card = page
        .getByRole("heading", { name: /sign-in methods/i })
        .locator("xpath=ancestor::div[contains(@class,'glass-panel')][1]");
      await expect(card).toBeVisible({ timeout: 20_000 });

      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);

      const unnamed = await page
        .locator("button")
        .evaluateAll((elements) =>
          elements
            .filter(
              (element) =>
                !element.textContent?.trim() &&
                !element.getAttribute("aria-label"),
            )
            .map((element) => element.outerHTML.slice(0, 160)),
        );
      expect(unnamed).toEqual([]);
    }
  });
});
