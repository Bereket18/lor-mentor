import { expect, test } from "@playwright/test";
import {
  detectInAppBrowser,
  inAppBrowserGuidance,
} from "../src/lib/in-app-browser";

/**
 * Google's OAuth screen refuses embedded webviews (`disallowed_useragent`), so
 * the sign-in page warns before the round-trip. These tests pin the user-agent
 * detection that drives that warning. It is advisory only — the API never
 * trusts a user agent — so the check is a pure string match.
 */

const DESKTOP_CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IOS_SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

test.describe("detectInAppBrowser", () => {
  test("names the host app for the common webviews", () => {
    expect(
      detectInAppBrowser(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 [FBAN/FBIOS;FBAV/400.0]",
      ),
    ).toBe("Facebook");
    expect(
      detectInAppBrowser(
        "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Instagram 320.0 Android",
      ),
    ).toBe("Instagram");
    expect(
      detectInAppBrowser(
        "Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit/537.36 Version/4.0 Chrome/119 Mobile Safari/537.36",
      ),
    ).toBe("Android WebView");
    expect(
      detectInAppBrowser(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) BytedanceWebview",
      ),
    ).toBe("TikTok");
  });

  test("leaves a real browser alone", () => {
    expect(detectInAppBrowser(DESKTOP_CHROME)).toBeNull();
    expect(detectInAppBrowser(IOS_SAFARI)).toBeNull();
  });

  test("handles a missing user agent without throwing", () => {
    expect(detectInAppBrowser(undefined)).toBeNull();
    expect(detectInAppBrowser(null)).toBeNull();
    expect(detectInAppBrowser("")).toBeNull();
  });
});

test.describe("inAppBrowserGuidance", () => {
  test("names the app and points at the open-in-browser action", () => {
    const copy = inAppBrowserGuidance("Instagram");
    expect(copy).toContain("Instagram");
    expect(copy).toMatch(/open in browser/i);
  });

  test("still reads naturally when the app could not be named", () => {
    expect(inAppBrowserGuidance(null)).toContain("this app");
  });
});
