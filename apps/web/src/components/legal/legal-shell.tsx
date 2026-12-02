import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { BrandLogo } from "@/components/shared/brand-logo";

/**
 * Shared frame for the public policy pages (Privacy, Terms).
 *
 * These pages are reachable without signing in — they are the destination of
 * the consent sentence on the sign-in screen — so they use the same standalone
 * header as the public help centre rather than the signed-in app shell.
 */
export function LegalShell({
  eyebrow,
  title,
  intro,
  updated,
  isDraft = true,
  children,
}: {
  eyebrow: string;
  title: string;
  intro: string;
  updated: string;
  isDraft?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="min-h-screen bg-base">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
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
            {eyebrow}
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-primary sm:text-3xl">
            {title}
          </h1>
          <p className="mt-2 text-sm text-secondary">{intro}</p>
          <p className="mt-2 text-xs text-muted">Last updated {updated}.</p>
        </div>

        {isDraft && (
          <div
            role="note"
            className="mb-6 rounded-2xl border px-4 py-3 text-sm"
            style={{
              borderColor: "rgba(234,179,8,0.35)",
              background: "rgba(234,179,8,0.1)",
              color: "var(--text-primary)",
            }}
          >
            <strong className="font-semibold">
              Draft, pending college approval.
            </strong>{" "}
            This wording is a starting point prepared for the college to review.
            It is not legal advice, has not been approved, and must be checked
            and approved by the college before it is relied on.
          </div>
        )}

        <div className="space-y-6 text-sm leading-relaxed text-secondary">
          {children}
        </div>
      </div>
    </div>
  );
}

/** A titled block inside the prose. */
export function LegalSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h2
        id={id}
        className="font-display text-lg font-semibold text-primary"
      >
        {title}
      </h2>
      {children}
    </section>
  );
}
