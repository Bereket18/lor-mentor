"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CircleHelp,
  CreditCard,
  FileText,
  Search,
  Sparkles,
} from "lucide-react";
import {
  featuredFaq,
  searchFaq,
  SUPPORT_FAQ_ARTICLES,
  SUPPORT_FAQ_CATEGORY_ORDER,
} from "@/lib/support-faq";
import { categoryLabel } from "@/lib/support";
import type { SupportCategory } from "@/lib/support-types";
import type { FaqArticle } from "@/lib/support-faq";

/** One collapsible article row. */
function ArticleItem({ article }: { article: FaqArticle }) {
  return (
    <details
      className="group rounded-xl border px-4 py-1"
      style={{
        borderColor: "var(--glass-border)",
        background: "var(--bg-glass)",
      }}
    >
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)] [&::-webkit-details-marker]:hidden">
        <span
          className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg"
          style={{
            background: "var(--teal-dim)",
            color: "var(--teal-text)",
          }}
        >
          {article.category === "PAYMENT" ? (
            <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <FileText className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </span>
        <span className="min-w-0 flex-1 text-sm font-semibold text-primary">
          {article.question}
        </span>
        <span
          className="hidden flex-shrink-0 text-[11px] font-medium sm:block"
          style={{ color: "var(--text-secondary)" }}
        >
          {categoryLabel(article.category)}
        </span>
        <ArrowRight
          className="h-4 w-4 flex-shrink-0 transition-transform group-open:rotate-90"
          style={{ color: "var(--text-secondary)" }}
          aria-hidden="true"
        />
      </summary>
      <div
        className="space-y-2 border-t pb-4 pt-3 text-sm leading-relaxed"
        style={{
          borderColor: "var(--glass-border)",
          color: "var(--text-secondary)",
        }}
      >
        {article.answer.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
    </details>
  );
}

/**
 * The FAQ search and article list, shared by the public `/help` page and the
 * signed-in help centre. Both read the same articles from `lib/support-faq`;
 * only the empty-state action differs, so the wording of a rule lives in one
 * file and the two surfaces cannot drift.
 *
 * There are three states, and only one is ever shown:
 *   - searching or filtering by topic: a flat list of the matches;
 *   - the default: the five featured questions, with "Browse all topics";
 *   - browsed: every article under its topic heading.
 */
export function FaqBrowser({
  emptyAction,
  idPrefix = "faq",
  headingLevel: Heading = "h2",
}: {
  /** Where "no article matches" sends the reader. */
  emptyAction: { href: string; label: string };
  /** Distinguishes the search input when two browsers are on one page. */
  idPrefix?: string;
  headingLevel?: "h2" | "h3";
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<SupportCategory | "ALL">("ALL");
  const [browseAll, setBrowseAll] = useState(false);
  const articles = useMemo(() => searchFaq(query, category), [query, category]);
  const featured = useMemo(() => featuredFaq(), []);
  const searchId = `${idPrefix}-search`;
  const headingId = `${idPrefix}-heading`;

  // Typing or choosing a topic is an intentional narrowing, so it always takes
  // over from whichever browsing state the reader was in.
  const narrowed = query.trim().length > 0 || category !== "ALL";

  // Only the topics that actually have a match, so a search never renders an
  // empty heading.
  const groups = useMemo(
    () =>
      SUPPORT_FAQ_CATEGORY_ORDER.filter((option) => option.value !== "ALL")
        .map((option) => ({
          category: option.value as SupportCategory,
          label: option.label,
          items: articles.filter((article) => article.category === option.value),
        }))
        .filter((group) => group.items.length > 0),
    [articles],
  );

  return (
    <section aria-labelledby={headingId} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Heading
          id={headingId}
          className="font-display text-lg font-semibold text-primary"
        >
          Common questions
        </Heading>
        <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
          {articles.length} of {SUPPORT_FAQ_ARTICLES.length} articles
        </span>
      </div>

      <div className="space-y-3">
        <label htmlFor={searchId} className="sr-only">
          Search help articles
        </label>
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
            style={{ color: "var(--text-secondary)" }}
          />
          <input
            id={searchId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search help articles"
            className="h-11 w-full rounded-xl border pl-9 pr-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            style={{
              borderColor: "var(--glass-border)",
              background: "var(--bg-elevated)",
              color: "var(--text-primary)",
            }}
          />
        </div>

        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label="Filter articles by topic"
        >
          {SUPPORT_FAQ_CATEGORY_ORDER.map((option) => {
            const active = category === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setCategory(option.value)}
                className="inline-flex h-9 items-center rounded-full border px-3 text-xs font-semibold transition-colors"
                style={{
                  borderColor: active
                    ? "var(--teal)"
                    : "var(--glass-border)",
                  background: active ? "var(--teal-dim)" : "transparent",
                  color: active ? "var(--teal-text)" : "var(--text-secondary)",
                }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {articles.length === 0 ? (
        <div
          className="rounded-2xl border p-6 text-center"
          style={{
            borderColor: "var(--glass-border)",
            background: "var(--bg-glass)",
          }}
        >
          <CircleHelp
            className="mx-auto h-6 w-6"
            style={{ color: "var(--text-secondary)" }}
            aria-hidden="true"
          />
          <p className="mt-2 text-sm font-medium text-primary">
            No article matches that search
          </p>
          <p className="mt-1 text-sm text-secondary">
            Try fewer words, or ask directly.
          </p>
          <Link
            href={emptyAction.href}
            className="mt-3 inline-flex h-11 items-center rounded-xl border px-4 text-sm font-semibold transition-colors hover:bg-[var(--teal-dim)]"
            style={{
              borderColor: "var(--glass-border)",
              color: "var(--teal-text)",
            }}
          >
            {emptyAction.label}
          </Link>
        </div>
      ) : narrowed ? (
        // Searching or a chosen topic: the matches, in the file's order, with
        // the question text visible. This is the state the public help-centre
        // test drives, and it must not fan out into topic sections.
        <ul className="space-y-2">
          {articles.map((article) => (
            <li key={article.id}>
              <ArticleItem article={article} />
            </li>
          ))}
        </ul>
      ) : browseAll ? (
        <div className="space-y-5">
          {groups.map((group) => (
            <div key={group.category}>
              <h3
                className="mb-2 text-xs font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-secondary)" }}
              >
                {group.label}
              </h3>
              <ul className="space-y-2">
                {group.items.map((article) => (
                  <li key={article.id}>
                    <ArticleItem article={article} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setBrowseAll(false)}
            className="inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors hover:bg-[var(--teal-dim)]"
            style={{
              borderColor: "var(--glass-border)",
              color: "var(--teal-text)",
            }}
          >
            Show fewer
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <p
            className="flex items-center gap-1.5 text-xs font-semibold"
            style={{ color: "var(--text-secondary)" }}
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            Most asked
          </p>
          <ul className="space-y-2">
            {featured.map((article) => (
              <li key={article.id}>
                <ArticleItem article={article} />
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => setBrowseAll(true)}
            className="inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors hover:bg-[var(--teal-dim)]"
            style={{
              borderColor: "var(--glass-border)",
              color: "var(--teal-text)",
            }}
          >
            Browse all topics
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * The college's "these articles are still a review draft" notice. Shown unless
 * the operator turns `SUPPORT_FAQ_DRAFT_BANNER` off; the switch is read from the
 * API so it can change without a rebuild.
 */
export function SupportDraftBanner() {
  return (
    <p
      className="rounded-lg border px-3 py-2 text-xs"
      style={{
        borderColor: "var(--glass-border)",
        background: "var(--bg-glass)",
        color: "var(--text-secondary)",
      }}
    >
      These articles are draft guidance and are being reviewed by the college. If
      a payment or account detail looks wrong, ask support before acting on it.
    </p>
  );
}
