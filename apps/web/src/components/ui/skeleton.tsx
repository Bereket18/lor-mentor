import { cn } from "@/lib/utils";

/**
 * A loading placeholder.
 *
 * Support surfaces wait on a real network round trip, so a skeleton that
 * mirrors the final row keeps the page from jumping when the data lands. Every
 * skeleton is `aria-hidden`; the container that owns it carries the live
 * "loading" announcement instead.
 */
export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("block animate-pulse rounded-md", className)}
      style={{ background: "var(--bg-subtle)" }}
    />
  );
}

/** The shape of one ticket row, repeated while a queue or list loads. */
export function TicketRowsSkeleton({
  rows = 4,
  label,
}: {
  rows?: number;
  label: string;
}) {
  return (
    <div className="space-y-2" role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          aria-hidden="true"
          className="flex items-start gap-3 rounded-xl border p-4"
          style={{
            borderColor: "var(--glass-border)",
            background: "var(--bg-glass)",
          }}
        >
          <Skeleton className="mt-1 h-2.5 w-2.5 rounded-full" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3 w-28" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A small stack of lines, for the help centre's recent-tickets card. */
export function InlineLinesSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div className="mt-3 space-y-2" aria-hidden="true">
      {Array.from({ length: lines }).map((_, index) => (
        <div key={index} className="space-y-1.5">
          <Skeleton className="h-3.5 w-3/4" />
          <Skeleton className="h-2.5 w-1/3" />
        </div>
      ))}
    </div>
  );
}