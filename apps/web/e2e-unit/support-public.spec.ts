import { expect, test } from "@playwright/test";
import {
  normaliseSupportPublicInfo,
  SUPPORT_PUBLIC_FALLBACK,
} from "../src/lib/support-public";

/**
 * The public help configuration is attacker-adjacent (it drives a mailbox link
 * and a banner on an unauthenticated page), so every field is read defensively:
 * a malformed response must never produce a broken or unsafe render.
 */
test.describe("normaliseSupportPublicInfo", () => {
  test("passes through a well-formed response", () => {
    expect(
      normaliseSupportPublicInfo({
        supportEmail: "support@lormentor.com",
        draftBanner: false,
      }),
    ).toEqual({
      supportEmail: "support@lormentor.com",
      supportPhone: null,
      supportHours: null,
      draftBanner: false,
    });
  });

  test("treats a missing or blank mailbox as no mailbox", () => {
    expect(normaliseSupportPublicInfo({}).supportEmail).toBeNull();
    expect(normaliseSupportPublicInfo(null).supportEmail).toBeNull();
    expect(
      normaliseSupportPublicInfo({ supportEmail: "   " }).supportEmail,
    ).toBeNull();
    expect(
      normaliseSupportPublicInfo({ supportEmail: 42 }).supportEmail,
    ).toBeNull();
    expect(
      normaliseSupportPublicInfo({ supportEmail: null }).supportEmail,
    ).toBeNull();
  });

  test("trims a mailbox that is present", () => {
    expect(
      normaliseSupportPublicInfo({ supportEmail: "  a@b.com  " }).supportEmail,
    ).toBe("a@b.com");
  });

  test("passes through optional phone and office hours, trimming them", () => {
    const info = normaliseSupportPublicInfo({
      supportPhone: "  +251913398780 ",
      supportHours: "  Mon-Fri 08:00-17:00 EAT ",
    });
    expect(info.supportPhone).toBe("+251913398780");
    expect(info.supportHours).toBe("Mon-Fri 08:00-17:00 EAT");
    expect(normaliseSupportPublicInfo({}).supportPhone).toBeNull();
    expect(normaliseSupportPublicInfo({ supportPhone: 42 }).supportPhone).toBeNull();
  });

  test("shows the draft banner unless the API explicitly hides it", () => {
    expect(normaliseSupportPublicInfo({}).draftBanner).toBe(true);
    expect(normaliseSupportPublicInfo({ draftBanner: true }).draftBanner).toBe(
      true,
    );
    expect(normaliseSupportPublicInfo({ draftBanner: false }).draftBanner).toBe(
      false,
    );
    // Any other truthy/falsy value cannot hide the notice.
    expect(
      normaliseSupportPublicInfo({ draftBanner: "no" }).draftBanner,
    ).toBe(true);
  });

  test("the fallback is the safe default (banner shown, no mailbox)", () => {
    expect(SUPPORT_PUBLIC_FALLBACK).toEqual({
      supportEmail: null,
      supportPhone: null,
      supportHours: null,
      draftBanner: true,
    });
  });
});
