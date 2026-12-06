import { expect, test } from "@playwright/test";
import {
  featuredFaq,
  searchFaq,
  SUPPORT_EXPECTED_REPLY_NOTE,
  SUPPORT_FAQ_ARTICLES,
  SUPPORT_FAQ_FEATURED_IDS,
} from "../src/lib/support-faq";

test.describe("help-centre content", () => {
  test("ships the fourteen drafted articles with every category represented", () => {
    expect(SUPPORT_FAQ_ARTICLES).toHaveLength(14);
    const categories = new Set(SUPPORT_FAQ_ARTICLES.map((a) => a.category));
    expect(categories).toEqual(
      new Set(["PAYMENT", "ACCOUNT", "COURSE", "TECHNICAL", "OTHER"]),
    );
  });

  test("the one reply-time sentence promises no number", () => {
    expect(SUPPORT_EXPECTED_REPLY_NOTE).not.toMatch(/\d/);
    expect(SUPPORT_EXPECTED_REPLY_NOTE.toLowerCase()).not.toContain("within");
    expect(SUPPORT_EXPECTED_REPLY_NOTE.toLowerCase()).not.toContain(
      "business day",
    );
  });

  test("every article has a question, an answer and unique id", () => {
    const ids = new Set<string>();
    for (const article of SUPPORT_FAQ_ARTICLES) {
      expect(article.question.trim().length).toBeGreaterThan(10);
      expect(article.answer.length).toBeGreaterThan(0);
      expect(ids.has(article.id)).toBe(false);
      ids.add(article.id);
    }
  });
});

test.describe("featuredFaq", () => {
  test("returns exactly the five featured articles, in the given order", () => {
    const featured = featuredFaq();
    expect(featured).toHaveLength(5);
    expect(featured.map((a) => a.id)).toEqual([...SUPPORT_FAQ_FEATURED_IDS]);
  });

  test("every featured id resolves to a real article", () => {
    const ids = new Set(SUPPORT_FAQ_ARTICLES.map((a) => a.id));
    for (const id of SUPPORT_FAQ_FEATURED_IDS) {
      expect(ids.has(id), `featured id "${id}" has no article`).toBe(true);
    }
    expect(new Set(SUPPORT_FAQ_FEATURED_IDS).size).toBe(
      SUPPORT_FAQ_FEATURED_IDS.length,
    );
  });
});

test.describe("searchFaq", () => {
  test("returns everything for an empty search", () => {
    expect(searchFaq("")).toHaveLength(SUPPORT_FAQ_ARTICLES.length);
  });

  test("matches the question, body and hidden keywords", () => {
    expect(searchFaq("under review").length).toBeGreaterThan(0);
    expect(searchFaq("5 mb").map((a) => a.id)).toContain("attachments-privacy");
    expect(searchFaq("chapa").length).toBeGreaterThan(0);
  });

  test("filters by category and combines with the term", () => {
    const payments = searchFaq("", "PAYMENT");
    expect(payments.length).toBeGreaterThan(0);
    expect(payments.every((a) => a.category === "PAYMENT")).toBe(true);
    expect(searchFaq("password", "TECHNICAL")).toHaveLength(0);
  });

  test("is case-insensitive and trims surrounding space", () => {
    expect(searchFaq("  PENDING  ").length).toBe(searchFaq("pending").length);
  });
});
