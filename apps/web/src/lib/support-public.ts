import api from "./api";
import { resolveApiOrigin } from "./api-base";

/**
 * The public help-centre configuration: the college's support mailbox and
 * whether the "these articles are a draft" banner is shown.
 *
 * Both come from the API (`GET /support/public/info`) rather than being baked
 * into the bundle, for the same reason the sign-in page reads its method flags
 * from `GET /auth/methods`: an operator must be able to change them without a
 * rebuild, and a hired reviewer must not be able to flip a flag by editing the
 * client. No account or personal data is involved.
 */
export interface SupportPublicInfo {
  /** `null` when the college has not configured a dedicated mailbox. */
  supportEmail: string | null;
  /** `null` when the college has not published a phone number. */
  supportPhone: string | null;
  /** `null` when the college has not published office hours. */
  supportHours: string | null;
  /** True shows the draft-guidance notice; the API default is true. */
  draftBanner: boolean;
}

/** Used when the endpoint is unreachable: safe defaults, never a blank page. */
export const SUPPORT_PUBLIC_FALLBACK: SupportPublicInfo = {
  supportEmail: null,
  supportPhone: null,
  supportHours: null,
  draftBanner: true,
};

export const SUPPORT_PUBLIC_INFO_KEY = ["support", "public-info"] as const;

/** Defensive read of whatever the endpoint (or a stale cache) returned. */
export function normaliseSupportPublicInfo(value: unknown): SupportPublicInfo {
  const record = (value ?? {}) as Record<string, unknown>;
  const email =
    typeof record.supportEmail === "string" ? record.supportEmail.trim() : "";
  const phone =
    typeof record.supportPhone === "string" ? record.supportPhone.trim() : "";
  const hours =
    typeof record.supportHours === "string" ? record.supportHours.trim() : "";
  return {
    supportEmail: email || null,
    supportPhone: phone || null,
    supportHours: hours || null,
    draftBanner: record.draftBanner !== false,
  };
}

/** Client fetch through the shared axios instance (works signed in or out). */
export async function fetchSupportPublicInfo(): Promise<SupportPublicInfo> {
  const { data } = await api.get<SupportPublicInfo>("/support/public/info");
  return normaliseSupportPublicInfo(data);
}

/**
 * Server-side fetch for the public `/help` page. Cached briefly and never
 * throws: a help page that cannot reach the API still renders every article,
 * with the safe fallback (banner shown, no mailbox line).
 */
export async function getSupportPublicInfo(): Promise<SupportPublicInfo> {
  try {
    const apiOrigin = resolveApiOrigin();
    const res = await fetch(`${apiOrigin}/api/v1/support/public/info`, {
      next: { revalidate: 300 },
    });
    if (!res.ok) return SUPPORT_PUBLIC_FALLBACK;
    return normaliseSupportPublicInfo(await res.json());
  } catch {
    return SUPPORT_PUBLIC_FALLBACK;
  }
}
