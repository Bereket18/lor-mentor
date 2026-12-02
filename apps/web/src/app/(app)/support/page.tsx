"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  CircleHelp,
  Inbox,
  Lock,
  MessageSquarePlus,
  ShieldCheck,
  Ticket,
} from "lucide-react";
import api from "@/lib/api";
import { useSupportPolling } from "@/hooks/use-support-polling";
import { useSupportPublicInfo } from "@/hooks/use-support-public-info";
import { SUPPORT_EXPECTED_REPLY_NOTE } from "@/lib/support-faq";
import {
  FaqBrowser,
  SupportDraftBanner,
} from "@/components/support/faq-browser";
import { relativeTime } from "@/lib/support";
import type {
  PagedResult,
  StudentTicketSummary,
} from "@/lib/support-types";
import { StatusPill, UnreadDot } from "@/components/support/status-pill";
import { InlineLinesSkeleton } from "@/components/ui/skeleton";

const LIST_KEY = ["support", "tickets", "help"] as const;

export default function HelpCentrePage() {
  const polling = useSupportPolling();
  const publicInfo = useSupportPublicInfo();

  const ticketsQuery = useQuery({
    queryKey: LIST_KEY,
    queryFn: async () =>
      (
        await api.get<PagedResult<StudentTicketSummary>>("/support/tickets")
      ).data ?? { items: [], total: 0 },
    refetchInterval: (ticketQuery) =>
      polling.intervalFor(ticketQuery.state.fetchFailureCount),
    refetchIntervalInBackground: false,
    staleTime: 20_000,
  });

  const tickets = ticketsQuery.data?.items ?? [];
  const unread = tickets.filter((ticket) => ticket.unread);

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <p
            className="text-[11px] font-semibold uppercase tracking-[0.18em]"
            style={{ color: "var(--teal)" }}
          >
            Help centre
          </p>
          <h1 className="mt-1 font-display text-2xl font-semibold text-primary sm:text-3xl">
            Help and support
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-secondary">
            Answers to the questions the college is asked most, and a direct
            line to support when you need a person.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/support/new"
            className="btn-primary inline-flex h-11 items-center gap-2 rounded-xl px-4 text-sm font-semibold"
          >
            <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
            New ticket
          </Link>
          <Link
            href="/support/tickets"
            className="inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors hover:bg-[var(--teal-dim)]"
            style={{
              borderColor: "var(--glass-border)",
              color: "var(--text-secondary)",
            }}
          >
            <Ticket className="h-4 w-4" aria-hidden="true" />
            My tickets
            {unread.length > 0 && (
              <span
                className="rounded-full px-1.5 py-0.5 text-[11px] font-bold"
                style={{ background: "var(--teal)", color: "#04110f" }}
              >
                {unread.length} new
              </span>
            )}
          </Link>
        </div>
      </header>

      {publicInfo.draftBanner && <SupportDraftBanner />}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <FaqBrowser
          emptyAction={{ href: "/support/new", label: "Ask support" }}
        />

        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <section
            className="rounded-2xl border p-4"
            style={{
              borderColor: "var(--glass-border)",
              background: "var(--bg-glass)",
            }}
            aria-labelledby="contact-heading"
          >
            <h2
              id="contact-heading"
              className="flex items-center gap-2 text-sm font-semibold text-primary"
            >
              <CircleHelp className="h-4 w-4" style={{ color: "var(--teal)" }} />
              Still need help?
            </h2>
            <p className="mt-2 text-sm text-secondary">
              Open a ticket and the college will answer in the app and by
              email. Include a payment reference or ticket number if you have
              one.
            </p>
            <p className="mt-2 text-xs" style={{ color: "var(--text-secondary)" }}>
              {SUPPORT_EXPECTED_REPLY_NOTE}
            </p>
            {/* The page's one primary action is "New ticket" in the header. This
                one repeats the same destination, so it stays secondary rather
                than competing for the same emphasis. */}
            <Link
              href="/support/new"
              className="mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors hover:bg-[var(--teal-dim)]"
              style={{
                borderColor: "var(--glass-border)",
                color: "var(--teal-text)",
              }}
            >
              <MessageSquarePlus className="h-4 w-4" aria-hidden="true" />
              Open a ticket
            </Link>
          </section>

          <section
            className="rounded-2xl border p-4"
            style={{
              borderColor: "var(--glass-border)",
              background: "var(--bg-glass)",
            }}
            aria-labelledby="recent-heading"
          >
            <div className="flex items-center justify-between gap-2">
              <h2
                id="recent-heading"
                className="text-sm font-semibold text-primary"
              >
                Your recent tickets
              </h2>
              <Link
                href="/support/tickets"
                className="text-xs font-semibold"
                style={{ color: "var(--teal)" }}
              >
                View all
              </Link>
            </div>

            {ticketsQuery.isPending ? (
              <InlineLinesSkeleton lines={3} />
            ) : ticketsQuery.isError ? (
              <p className="mt-3 text-sm text-secondary">
                Could not load your tickets right now.
              </p>
            ) : tickets.length === 0 ? (
              <div className="mt-3 flex items-start gap-2 text-sm text-secondary">
                <Inbox
                  className="mt-0.5 h-4 w-4 flex-shrink-0"
                  aria-hidden="true"
                />
                <span>No tickets yet. When you open one, it appears here.</span>
              </div>
            ) : (
              <ul className="mt-3 space-y-2">
                {tickets.slice(0, 3).map((ticket) => (
                  <li key={ticket.id}>
                    <Link
                      href={`/support/tickets/${ticket.id}`}
                      className="block rounded-lg px-2 py-2 transition-colors hover:bg-[var(--teal-dim)]"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-start gap-2">
                          {ticket.unread && <UnreadDot className="mt-1.5" />}
                          <span className="block min-w-0 truncate text-sm font-medium text-primary">
                            {ticket.subject}
                          </span>
                        </span>
                        {/* Status sits below the title, with the metadata, so a
                            long subject never squeezes the chip off the row. */}
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <StatusPill status={ticket.status} />
                          <span
                            className="text-[11px]"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {ticket.ticketNumber} ·{" "}
                            {relativeTime(ticket.lastMessageAt)}
                            {ticket.unread && " · New reply"}
                          </span>
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section
            className="rounded-2xl border p-4"
            style={{
              borderColor: "var(--glass-border)",
              background: "var(--bg-glass)",
            }}
          >
            <h2 className="flex items-center gap-2 text-sm font-semibold text-primary">
              <ShieldCheck className="h-4 w-4" style={{ color: "var(--teal)" }} />
              Private by default
            </h2>
            <ul className="mt-2 space-y-1.5 text-xs text-secondary">
              <li className="flex gap-2">
                <Lock className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                Attachments are visible only to you and support staff.
              </li>
              <li className="flex gap-2">
                <Lock className="mt-0.5 h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
                Never send your password or full card number in a ticket.
              </li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
