/**
 * Detect the embedded "in-app" browsers that some apps open links in.
 *
 * Google refuses its OAuth consent screen inside these webviews and returns
 * `error=disallowed_useragent`; the person then sees a dead end right at the
 * moment they expected to sign in. Detecting the webview up front lets the page
 * explain, before the round-trip, that the link must be opened in a real
 * browser — which is a fixable problem, unlike a generic failure.
 *
 * This is advisory only. It runs on the client against `navigator.userAgent`
 * and is never trusted by the API; the server still verifies every token.
 */

interface InAppBrowser {
  /** Short, human name of the host app, used in copy. */
  name: string;
  /** Case-insensitive match against the user-agent string. */
  pattern: RegExp;
}

const IN_APP_BROWSERS: readonly InAppBrowser[] = [
  { name: 'Facebook', pattern: /FBAN|FBAV|FB_IAB/i },
  { name: 'Messenger', pattern: /Messenger/i },
  { name: 'Instagram', pattern: /Instagram/i },
  { name: 'TikTok', pattern: /BytedanceWebview|musical_ly|Bytedance/i },
  { name: 'X', pattern: /Twitter/i },
  { name: 'LinkedIn', pattern: /LinkedInApp/i },
  { name: 'Snapchat', pattern: /Snapchat/i },
  { name: 'Pinterest', pattern: /Pinterest/i },
  { name: 'WhatsApp', pattern: /WhatsApp/i },
  { name: 'Telegram', pattern: /Telegram/i },
  { name: 'Line', pattern: /Line\//i },
  { name: 'WeChat', pattern: /MicroMessenger/i },
  { name: 'Android WebView', pattern: /; wv\)/i },
];

/**
 * The host app name when `userAgent` is an in-app browser, otherwise null.
 *
 * Pure and string-based so it is unit-testable without a browser.
 */
export function detectInAppBrowser(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  for (const browser of IN_APP_BROWSERS) {
    if (browser.pattern.test(userAgent)) return browser.name;
  }
  return null;
}

/** The host app name for the current browser, or null. Safe during SSR. */
export function currentInAppBrowser(): string | null {
  if (typeof navigator === 'undefined') return null;
  return detectInAppBrowser(navigator.userAgent);
}

/** Human guidance shown when a webview is detected. */
export function inAppBrowserGuidance(name: string | null): string {
  const where = name ? `inside ${name}` : 'inside this app';
  return `Google won't sign you in ${where}. Tap the menu (usually ⋯ or ⋮) and choose "Open in browser", then continue with Google there.`;
}
