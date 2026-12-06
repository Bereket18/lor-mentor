import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Mail, MessageSquarePlus } from "lucide-react";
import { BrandLogo } from "@/components/shared/brand-logo";
import {
  FaqBrowser,
  SupportDraftBanner,
} from "@/components/support/faq-browser";
import { SUPPORT_EXPECTED_REPLY_NOTE } from "@/lib/support-faq";
import { getSupportPublicInfo } from "@/lib/support-public";

/**
 * Public help centre — reachable without signing in.
 *
 * It carries the same articles and search as the signed-in help centre, plus
 * the college's support mailbox (from `SUPPORT_EMAIL`). It shows no account or
 * personal data and cannot create a ticket: the call to action sends a signed
 * out reader to sign in first. `noindex` (metadata.robots below, plus the
 * X-Robots-Tag header in next.config.ts) keeps a page whose content is a
 * support surface out of search results.
 */
export const metadata: Metadata = {
  title: "Help and support | Lor Mentor",
  description:
    "Answers to common payment, account and course questions for Lorcan Medical College students, and how to reach the college's support team.",
  robots: { index: false, follow: false },
};

export default async function PublicHelpPage() {
  const { supportEmail, supportPhone, supportHours, draftBanner } =
    await getSupportPublicInfo();

  return (
    <div className="min-h-screen bg-base">
      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <BrandLogo
              variant="mark"
              size={40}
              priority
              alt=""
              className="ring-1 ring-white/10"
            />
            <div>
              <p className="font-bold text-sm tracking-[0.18em] uppercase leading-none text-primary">
                LOR MENTOR
              </p>
              <p className="mt-1 text-[11px] font-medium text-secondary">
                Lorcan Medical College
              </p>
            </div>
          </div>
          <Link
            href="/login"
            className="inline-flex items-center gap-1.5 text-sm text-secondary transition-colors hover:text-primary"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to sign in
          </Link>
        </header>

        <div className="mb-6 max-w-2xl">
          <p
            className="text-[11px] font-semibold uppercase tracking-[0.18em]"
            style={{ color: "var(--teal-text)" }}
          >
            Help centre
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-primary sm:text-3xl">
            Help and support
          </h1>
          <p className="mt-2 text-sm text-secondary">
            Answers to the questions the college is asked most. If you still
            need a person, sign in and open a ticket.
          </p>
        </div>

        {draftBanner && (
          <div className="mb-6">
            <SupportDraftBanner />
          </div>
        )}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <FaqBrowser
            idPrefix="public-faq"
            emptyAction={{
              href: "/login?redirect=%2Fsupport%2Fnew",
              label: "Sign in to ask",
            }}
          />

          <aside className="space-y-4 lg:sticky lg:top-8 lg:self-start">
            <section
              className="rounded-2xl border p-4"
              style={{
                borderColor: "var(--glass-border)",
                background: "var(--bg-glass)",
              }}
              aria-labelledby="public-contact-heading"
            >
              <h2
                id="public-contact-heading"
                className="flex items-center gap-2 text-sm font-semibold text-primary"
              >
                <Mail
                  className="h-4 w-4"
                  style={{ color: "var(--teal-text)" }}
                  aria-hidden="true"
                />
                Still need help?
              </h2>
              <p className="mt-2 text-sm text-secondary">
                Opening a ticket needs a signed-in account, so the college knows
                who it is answering and can see the payment or course you mean.
              </p>

              {supportEmail ? (
                <p className="mt-3 text-sm text-secondary">
                  You can also email the college directly at{" "}
                  <a
                    href={`mailto:${supportEmail}`}
                    className="font-semibold break-words"
                    style={{ color: "var(--teal-text)" }}
                  >
                    {supportEmail}
                  </a>
                  .
                </p>
              ) : (
                <p
                  className="mt-3 rounded-lg border px-3 py-2 text-xs"
                  style={{
                    borderColor: "var(--glass-border)",
                    background: "var(--bg-elevated)",
                    color: "var(--text-secondary)",
                  }}
                >
                  The college has not published a support email address yet.
                  Sign in and open a ticket and the college will reply in the
                  app and by email.
                </p>
              )}

              {supportPhone && (
                <p className="mt-3 text-sm text-secondary">
                  Phone the college at{" "}
                  <a
                    href={`tel:${supportPhone.replace(/[^+0-9]/g, "")}`}
                    className="font-semibold break-words"
                    style={{ color: "var(--teal-text)" }}
                  >
                    {supportPhone}
                  </a>
                  .
                </p>
              )}

              {supportHours && (
                <p className="mt-2 text-sm text-secondary">
                  Office hours: {supportHours}
                </p>
              )}

              {!supportEmail && !supportPhone && (
                <p className="mt-2 text-xs text-secondary">
                  You can also ask the college office in person.
                </p>
              )}

              <p
                className="mt-3 text-xs"
                style={{ color: "var(--text-secondary)" }}
              >
                {SUPPORT_EXPECTED_REPLY_NOTE}
              </p>

              <Link
                href="/login?redirect=%2Fsupport%2Fnew"
                className="mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold text-white transition-opacity hover:opacity-90"
                style={{ background: "var(--teal)" }}
              >
                <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
                Sign in to open a ticket
              </Link>
            </section>

            <section
              className="rounded-2xl border p-4 text-xs text-secondary"
              style={{
                borderColor: "var(--glass-border)",
                background: "var(--bg-glass)",
              }}
            >
              <p>
                Never send your password or full card number in a ticket or an
                email. College staff will never ask for them.
              </p>
            </section>
          </aside>
        </div>
      </div>
    </div>
  );
}
