"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Popover } from "radix-ui";
import {
  ChevronRight,
  Inbox,
  Loader2,
  RefreshCw,
  Search,
  SlidersHorizontal,
  TimerReset,
} from "lucide-react";
import { toast } from "sonner";
import api from "@/lib/api";
import { useConfirm } from "@/components/ui/confirm-dialog-provider";
import { useSupportPolling } from "@/hooks/use-support-polling";
import {
  apiErrorMessage,
  categoryLabel,
  queueWaitingLabel,
  SUPPORT_CATEGORY_OPTIONS,
} from "@/lib/support";
import type {
  AdminQueueCounts,
  AdminTicketListResult,
  SupportCategory,
  SupportStatus,
} from "@/lib/support-types";
import { Select } from "@/components/ui/select";
import { EmptyState } from "@/components/ui/empty-state";
import { TicketRowsSkeleton } from "@/components/ui/skeleton";
import { StatusPill, UnreadDot } from "@/components/support/status-pill";
import { PersonAvatar } from "@/components/support/avatar";

const STATUS_TABS: Array<{ value: SupportStatus | "ALL"; label: string }> = [
  { value: "ALL", label: "All" },
  { value: "OPEN", label: "Needs an answer" },
  { value: "AWAITING_STUDENT", label: "Waiting for student" },
  { value: "RESOLVED", label: "Resolved" },
  { value: "CLOSED", label: "Closed" },
];

const ASSIGNED_FILTERS = [
  { value: "ALL", label: "Anyone" },
  { value: "me", label: "Assigned to me" },
  { value: "unassigned", label: "Unassigned" },
];

const EMPTY_COUNTS: AdminQueueCounts = {
  ALL: 0,
  OPEN: 0,
  AWAITING_STUDENT: 0,
  RESOLVED: 0,
  CLOSED: 0,
};

export default function AdminSupportQueuePage() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const polling = useSupportPolling();

  const [status, setStatus] = useState<SupportStatus | "ALL">("ALL");
  const [category, setCategory] = useState<SupportCategory | "ALL">("ALL");
  const [assignedTo, setAssignedTo] = useState("ALL");
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");

  // Filters apply as they change; typing in the search box is the only field
  // that could fire a request per keystroke, so it is debounced briefly. There
  // is no Apply button to forget to press.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchDraft.trim()), 250);
    return () => clearTimeout(timer);
  }, [searchDraft]);

  const listQuery = useQuery({
    queryKey: [
      "admin",
      "support",
      "tickets",
      status,
      category,
      assignedTo,
      unreadOnly,
      search,
    ],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (status !== "ALL") params.set("status", status);
      if (category !== "ALL") params.set("category", category);
      if (assignedTo !== "ALL") params.set("assignedTo", assignedTo);
      if (unreadOnly) params.set("unreadOnly", "true");
      if (search.trim()) params.set("search", search.trim());
      const query = params.toString();
      return (
        (
          await api.get<AdminTicketListResult>(
            `/admin/support/tickets${query ? `?${query}` : ""}`,
          )
        ).data ?? {
          items: [],
          total: 0,
          hasMore: false,
          counts: EMPTY_COUNTS,
        }
      );
    },
    refetchInterval: (query) => polling.intervalFor(query.state.fetchFailureCount),
    refetchIntervalInBackground: false,
    staleTime: 15_000,
  });

  const bulkClose = useMutation({
    mutationFn: async (olderThanDays: number) => {
      const response = await api.post<{ closed: number; numbers: number[] }>(
        "/admin/support/tickets/bulk-close-resolved",
        { olderThanDays },
      );
      return response.data;
    },
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: ["admin", "support"] });
      toast.success(
        result.closed === 0
          ? "No resolved tickets were old enough to close."
          : `${result.closed} resolved ${result.closed === 1 ? "ticket" : "tickets"} closed.`,
      );
    },
    onError: (error: unknown) =>
      toast.error(apiErrorMessage(error, "Could not run the bulk close.")),
  });

  const tickets = listQuery.data?.items ?? [];
  const counts = listQuery.data?.counts ?? EMPTY_COUNTS;
  const total = listQuery.data?.total ?? tickets.length;
  const activeFilterCount =
    (category !== "ALL" ? 1 : 0) +
    (assignedTo !== "ALL" ? 1 : 0) +
    (unreadOnly ? 1 : 0);
  const filtersActive = activeFilterCount > 0 || search.length > 0;

  function clearFilters() {
    setCategory("ALL");
    setAssignedTo("ALL");
    setUnreadOnly(false);
    setSearchDraft("");
    setSearch("");
  }

  async function runBulkClose() {
    const ok = await confirm({
      title: "Close resolved tickets?",
      description:
        "This closes every ticket that has been RESOLVED for more than seven days and has had no new activity. Students are told to open a new ticket if they still need help.",
      confirmLabel: "Close resolved tickets",
      destructive: true,
    });
    if (ok) bulkClose.mutate(7);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-semibold text-primary">
            Support inbox
          </h1>
          <p className="mt-1 text-sm text-secondary">
            {total} {total === 1 ? "ticket" : "tickets"} in this view. Replies
            reach the student in the app and by email; internal notes never do.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void listQuery.refetch()}
            disabled={listQuery.isFetching}
            className="inline-flex h-11 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition-colors hover:bg-[var(--teal-dim)] disabled:opacity-50"
            style={{
              borderColor: "var(--glass-border)",
              color: "var(--text-secondary)",
            }}
          >
            <RefreshCw
              className={`h-4 w-4 ${listQuery.isFetching ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void runBulkClose()}
            disabled={bulkClose.isPending}
            className="inline-flex h-11 items-center gap-2 rounded-xl border px-3 text-sm font-medium transition-colors hover:bg-[var(--teal-dim)] disabled:opacity-50"
            style={{
              borderColor: "var(--glass-border)",
              color: "var(--text-secondary)",
            }}
          >
            {bulkClose.isPending ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <TimerReset className="h-4 w-4" aria-hidden="true" />
            )}
            Close stale resolved
          </button>
        </div>
      </header>

      <div className="space-y-3">
        {/* Status is the primary way through the queue, so it is a row of
            pill tabs with live totals rather than another dropdown to open.
            They are toggle buttons, not an ARIA tablist: every status renders
            into the same list, so a real tablist would point at no distinct
            panel. */}
        <div
          role="group"
          aria-label="Filter by status"
          className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1"
        >
          {STATUS_TABS.map((tab) => {
            const active = status === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                aria-pressed={active}
                onClick={() => setStatus(tab.value)}
                className="inline-flex h-10 flex-shrink-0 items-center gap-2 whitespace-nowrap rounded-full border px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--teal)]"
                style={{
                  borderColor: active
                    ? "var(--teal)"
                    : "var(--glass-border)",
                  background: active ? "var(--teal-dim)" : "transparent",
                  color: active ? "var(--teal-text)" : "var(--text-secondary)",
                }}
              >
                {tab.label}
                <span
                  className="rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums"
                  style={{
                    background: active
                      ? "var(--teal)"
                      : "var(--bg-elevated)",
                    color: active ? "#04110f" : "var(--text-secondary)",
                  }}
                >
                  {counts[tab.value]}
                </span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="admin-support-search" className="sr-only">
            Search tickets
          </label>
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
              style={{ color: "var(--text-secondary)" }}
            />
            <input
              id="admin-support-search"
              type="search"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              placeholder="Subject, ticket number, reference, student name or email"
              className="h-11 w-full rounded-lg border pl-9 pr-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              style={{
                borderColor: "var(--glass-border)",
                background: "var(--bg-elevated)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <Popover.Root>
            <Popover.Trigger asChild>
              <button
                type="button"
                className="inline-flex h-11 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors hover:bg-[var(--teal-dim)]"
                style={{
                  borderColor:
                    activeFilterCount > 0
                      ? "var(--teal)"
                      : "var(--glass-border)",
                  color:
                    activeFilterCount > 0
                      ? "var(--teal-text)"
                      : "var(--text-secondary)",
                }}
              >
                <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
                Filters
                {activeFilterCount > 0 && (
                  <span
                    className="rounded-full px-1.5 py-0.5 text-[10px] font-bold tabular-nums"
                    style={{ background: "var(--teal)", color: "#04110f" }}
                  >
                    {activeFilterCount}
                  </span>
                )}
              </button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="end"
                sideOffset={6}
                className="z-[80] w-72 rounded-xl border p-3 shadow-2xl"
                style={{
                  background: "var(--bg-elevated)",
                  borderColor: "var(--glass-border)",
                  color: "var(--text-primary)",
                }}
              >
                <p className="text-sm font-semibold text-primary">Filters</p>
                <p
                  className="mt-0.5 text-[11px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Changes apply immediately.
                </p>

                <div className="mt-3 space-y-3">
                  <div>
                    <span
                      className="mb-1 block text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      Category
                    </span>
                    <Select
                      value={category}
                      onValueChange={(value) =>
                        setCategory(value as SupportCategory | "ALL")
                      }
                      options={[
                        { value: "ALL", label: "All categories" },
                        ...SUPPORT_CATEGORY_OPTIONS,
                      ]}
                      ariaLabel="Filter by category"
                    />
                  </div>
                  <div>
                    <span
                      className="mb-1 block text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      Assignment
                    </span>
                    <Select
                      value={assignedTo}
                      onValueChange={setAssignedTo}
                      options={ASSIGNED_FILTERS}
                      ariaLabel="Filter by assignment"
                    />
                  </div>
                  <button
                    type="button"
                    aria-pressed={unreadOnly}
                    onClick={() => setUnreadOnly((value) => !value)}
                    className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors"
                    style={{
                      borderColor: unreadOnly
                        ? "var(--teal)"
                        : "var(--glass-border)",
                      background: unreadOnly
                        ? "var(--teal-dim)"
                        : "transparent",
                      color: unreadOnly
                        ? "var(--teal-text)"
                        : "var(--text-secondary)",
                    }}
                  >
                    <Inbox className="h-4 w-4" aria-hidden="true" />
                    Unread only
                  </button>
                </div>

                <div className="mt-3 flex items-center justify-between gap-2 border-t pt-3" style={{ borderColor: "var(--glass-border)" }}>
                  <span
                    className="text-[11px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {activeFilterCount === 0
                      ? "No filters applied"
                      : `${activeFilterCount} applied`}
                  </span>
                  <button
                    type="button"
                    onClick={clearFilters}
                    disabled={!filtersActive}
                    className="text-xs font-semibold disabled:opacity-50"
                    style={{ color: "var(--teal-text)" }}
                  >
                    Clear all
                  </button>
                </div>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>

      <section aria-label="Ticket queue" aria-busy={listQuery.isFetching}>
        {listQuery.isPending ? (
          <TicketRowsSkeleton label="Loading queue" rows={5} />
        ) : listQuery.isError ? (
          <div
            className="rounded-2xl border p-5 text-sm text-secondary"
            style={{ borderColor: "var(--glass-border)" }}
          >
            Could not load the queue.
            <button
              type="button"
              onClick={() => void listQuery.refetch()}
              className="ml-2 inline-flex h-11 items-center font-semibold"
              style={{ color: "var(--teal)" }}
            >
              Try again
            </button>
          </div>
        ) : tickets.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title="Nothing in this view"
            description={
              filtersActive
                ? "No ticket matches these filters. Clear them to see the whole queue."
                : "The queue is clear. New tickets appear here as soon as a student writes in."
            }
            action={
              filtersActive ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors hover:bg-[var(--teal-dim)]"
                  style={{
                    borderColor: "var(--glass-border)",
                    color: "var(--teal-text)",
                  }}
                >
                  Clear filters
                </button>
              ) : undefined
            }
          />
        ) : (
          <ul className="space-y-2">
            {tickets.map((ticket) => (
              <li key={ticket.id}>
                <Link
                  href={`/admin/support/${ticket.id}`}
                  className="flex items-start gap-3 rounded-xl border p-4 transition-colors hover:bg-[var(--teal-dim)]"
                  style={{
                    borderColor: "var(--glass-border)",
                    background: "var(--bg-glass)",
                  }}
                >
                  {ticket.unread ? (
                    <UnreadDot className="mt-1.5" />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="mt-1.5 h-2.5 w-2.5 rounded-full"
                      style={{ background: "var(--glass-border)" }}
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-[11px] font-semibold uppercase tracking-wide"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {ticket.ticketNumber}
                      </span>
                      <StatusPill status={ticket.status} admin />
                      <span
                        className="text-[11px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {categoryLabel(ticket.category)}
                      </span>
                      {ticket.unread && (
                        <span
                          className="text-[11px] font-semibold"
                          style={{ color: "var(--teal)" }}
                        >
                          Unread
                        </span>
                      )}
                    </span>
                    <span className="mt-1 block truncate text-sm font-semibold text-primary">
                      {ticket.subject}
                    </span>
                    {/* One line of the latest message: enough to triage
                        without opening the thread, never tall enough to move
                        the row. */}
                    <span
                      className="mt-0.5 block truncate text-[13px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {ticket.lastMessageIsStaff && (
                        <span className="font-medium">You: </span>
                      )}
                      {ticket.lastMessagePreview}
                    </span>
                    <span
                      className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <span className="min-w-0 truncate">
                        {ticket.user.fullName}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{queueWaitingLabel(ticket)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1.5">
                        {ticket.assignedTo ? (
                          <>
                            <PersonAvatar
                              name={ticket.assignedTo.fullName}
                              size={18}
                            />
                            {ticket.assignedTo.fullName}
                          </>
                        ) : (
                          <>
                            <span
                              aria-hidden="true"
                              className="inline-flex h-[18px] w-[18px] items-center justify-center rounded-full border border-dashed"
                              style={{ borderColor: "var(--glass-border)" }}
                            />
                            Unassigned
                          </>
                        )}
                      </span>
                    </span>
                  </span>
                  <ChevronRight
                    className="mt-1 h-4 w-4 flex-shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                    aria-hidden="true"
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}