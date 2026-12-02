import axios from "axios";
import api from "@/lib/api";

/**
 * Browser client for the passwordless sign-in endpoints.
 *
 * Two rules shape this module:
 *
 *  1. Nothing here returns a credential. The API answers with a next-step
 *     object and sets HttpOnly cookies; the page never sees a session or link
 *     token.
 *  2. Every POST carries the synchronizer token from `GET /auth/csrf` in the
 *     `x-auth-csrf` header. The cookie itself is HttpOnly, so the value has to
 *     be handed to the page in the bootstrap response.
 */

export interface AuthMethods {
  googleEnabled: boolean;
  emailLinkEnabled: boolean;
}

export interface ChallengeStart {
  message: string;
  challengeId: string;
  retryAfterSeconds: number;
}

export interface PasswordlessUser {
  id: string;
  email: string;
  fullName: string;
  role: string;
}

export type PasswordlessCompletion =
  | {
      next: "signed_in";
      redirectTo: string;
      user: PasswordlessUser;
      /** Present only when the old unverified password was disabled. */
      recoveredLegacyPassword?: true;
      /** The browser held a different account's session; it was revoked. */
      switchedAccount?: true;
    }
  | {
      next: "complete_profile";
      redirectTo: string;
      /** Present only when the old unverified password was disabled. */
      recoveredLegacyPassword?: true;
    }
  | {
      /**
       * A link flow finished. The person was already signed in; an identity was
       * added to their account and no new session was issued.
       */
      next: "linked";
      redirectTo: string;
      provider: "GOOGLE";
    };

export interface ProfileCompletionStatus {
  email: string;
  existingAccount: boolean;
  recoveredLegacyPassword: boolean;
  expiresAt: string;
}

/**
 * What the confirmation page may show before the user commits: the address the
 * link was issued for and when it was requested. No code and no token.
 */
export interface EmailLinkPreview {
  email: string;
  requestedAt: string;
}

const CSRF_HEADER = "x-auth-csrf";

/**
 * sessionStorage key that tells the callback page which flow it is finishing.
 *
 * It is a wording hint only, never an authorisation: the API decides whether a
 * callback signs in or links from the `state` row it created.
 */
export const GOOGLE_LINK_MARKER = "lor-google-link-flow";

// In memory only. The token is a CSRF synchronizer value, not a credential,
// but it has no reason to outlive the tab. Reloading the page fetches a fresh
// one; a stale copy is retried once on a CSRF-specific 403.
let csrfToken: string | null = null;
let csrfRequest: Promise<string> | null = null;

async function fetchCsrfToken(): Promise<string> {
  const res = await api.get<{ csrfToken: string }>("/auth/csrf");
  csrfToken = res.data.csrfToken;
  return csrfToken;
}

export function clearCsrfToken(): void {
  csrfToken = null;
  csrfRequest = null;
}

async function getCsrfToken(force = false): Promise<string> {
  if (force) {
    csrfToken = null;
    csrfRequest = null;
  }
  if (csrfToken) return csrfToken;
  if (!csrfRequest) {
    csrfRequest = fetchCsrfToken().finally(() => {
      csrfRequest = null;
    });
  }
  return csrfRequest;
}

/** True when the failure is the guard's CSRF rejection (worth one retry). */
function isCsrfFailure(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  if (error.response?.status !== 403) return false;
  const body = error.response.data as { message?: unknown } | undefined;
  return (
    typeof body?.message === "string" &&
    body.message.toLowerCase().includes("csrf")
  );
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const token = await getCsrfToken();
  try {
    const res = await api.post<T>(path, body, {
      headers: { [CSRF_HEADER]: token },
    });
    return res.data;
  } catch (error) {
    if (!isCsrfFailure(error)) throw error;
    // The bootstrap cookie can expire while a tab stays open. Fetch one more
    // token and retry exactly once; a second failure is shown to the user.
    const fresh = await getCsrfToken(true);
    const retry = await api.post<T>(path, body, {
      headers: { [CSRF_HEADER]: fresh },
    });
    return retry.data;
  }
}

/** Same synchronizer-token rules as `post`, for state-changing DELETEs. */
async function del<T>(path: string): Promise<T> {
  const token = await getCsrfToken();
  try {
    const res = await api.delete<T>(path, {
      headers: { [CSRF_HEADER]: token },
    });
    return res.data;
  } catch (error) {
    if (!isCsrfFailure(error)) throw error;
    const fresh = await getCsrfToken(true);
    const retry = await api.delete<T>(path, {
      headers: { [CSRF_HEADER]: fresh },
    });
    return retry.data;
  }
}

/**
 * `GET /auth/methods` is public, account-independent and rate limited per IP
 * (60/minute, shared by a whole campus NAT). React mounts the page component
 * twice in development and the sign-in page asks on every mount, so the answers
 * for one document must be shared instead of spending the address's budget.
 * A failure is not cached: the next mount may retry.
 */
let authMethodsRequest: Promise<AuthMethods> | null = null;

export function getAuthMethods(): Promise<AuthMethods> {
  authMethodsRequest ??= api
    .get<AuthMethods>("/auth/methods")
    .then((res) => res.data)
    .catch((error: unknown) => {
      authMethodsRequest = null;
      throw error;
    });
  return authMethodsRequest;
}

/**
 * The API URL that begins a Google sign-in.
 *
 * This is a full-page navigation, not a fetch: the API creates a browser-bound
 * transaction, sets its HttpOnly binding cookie and redirects to Google. Using
 * a real navigation keeps the cookie and the redirect in one round-trip; a XHR
 * would be blocked by CORS before the redirect happened.
 */
export function googleStartUrl(returnTo?: string): string {
  const base = `${process.env.NEXT_PUBLIC_API_URL ?? ""}/api/v1/auth/google/start`;
  return returnTo ? `${base}?returnTo=${encodeURIComponent(returnTo)}` : base;
}

/**
 * Redeem the authorization response on the inert callback page.
 *
 * `code` and `state` are opaque, single-use values. The API also reads the
 * binding cookie, so this POST only succeeds in the browser that started the
 * flow.
 */
export async function completeGoogleSignIn(
  code: string,
  state: string,
): Promise<PasswordlessCompletion> {
  return post<PasswordlessCompletion>("/auth/google/callback", { code, state });
}

/**
 * Begin linking Google to the signed-in account.
 *
 * The API creates a transaction bound to the caller and returns the Google URL;
 * the caller navigates to it. The response is a URL rather than a redirect so a
 * cross-site page cannot start a link with a plain form or image request.
 */
export async function startGoogleLink(): Promise<{ authorizationUrl: string }> {
  return post<{ authorizationUrl: string }>("/auth/google/link/start", {});
}

/** Remove the Google identity from the signed-in account. */
export async function unlinkGoogle(): Promise<{ unlinked: true }> {
  return del<{ unlinked: true }>("/auth/google/link");
}

export async function startEmailSignIn(
  email: string,
  returnTo?: string,
): Promise<ChallengeStart> {
  return post<ChallengeStart>("/auth/email/start", { email, returnTo });
}

export async function resendEmailSignIn(
  challengeId: string,
): Promise<ChallengeStart> {
  return post<ChallengeStart>("/auth/email/resend", { challengeId });
}

export async function submitEmailCode(
  challengeId: string,
  code: string,
): Promise<PasswordlessCompletion> {
  return post<PasswordlessCompletion>("/auth/email/code", {
    challengeId,
    code,
  });
}

/**
 * Read the link's target address and request time without redeeming it.
 *
 * The secret is POSTed (never a query parameter) and the server neither consumes
 * the link nor spends an attempt. Refusals are the same uniform failure the
 * confirm step uses, so an invalid link reveals nothing.
 */
export async function previewEmailLink(
  challengeId: string,
  token: string,
): Promise<EmailLinkPreview> {
  return post<EmailLinkPreview>("/auth/email/preview", { challengeId, token });
}

/**
 * Redeem the link proof on the device that opened the email.
 *
 * `destination` is a fixed string rather than a URL: it is the explicit "sign
 * in here" consent the design requires, and the server rejects anything else.
 */
export async function confirmEmailLink(
  challengeId: string,
  token: string,
): Promise<PasswordlessCompletion> {
  return post<PasswordlessCompletion>("/auth/email/confirm", {
    challengeId,
    token,
    destination: "current-browser",
  });
}

export async function getProfileCompletion(): Promise<ProfileCompletionStatus> {
  const res = await api.get<ProfileCompletionStatus>(
    "/auth/profile-completion",
  );
  return res.data;
}

export async function completeProfile(input: {
  fullName: string;
  phoneNumber: string;
  departmentId: string;
  academicYearId: string;
}): Promise<PasswordlessCompletion> {
  return post<PasswordlessCompletion>("/auth/profile-completion", input);
}

/** Readable message from an API error, without ever exposing a raw payload. */
export function authErrorMessage(
  error: unknown,
  fallback = "Something went wrong. Please try again.",
): string {
  if (!axios.isAxiosError(error)) return fallback;
  const body = error.response?.data as { message?: unknown } | undefined;
  if (Array.isArray(body?.message)) {
    const first = body.message.find((value) => typeof value === "string");
    return typeof first === "string" ? first : fallback;
  }
  if (typeof body?.message === "string" && body.message.trim()) {
    return body.message;
  }
  return fallback;
}

/** True when the API reports the method is switched off (503). */
export function isMethodUnavailable(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 503;
}
