import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * One empty-state treatment for every support surface, so "nothing here yet"
 * reads the same in the queue, the student list and the FAQ search: an icon, a
 * short title, one line of context, and at most one action.
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: string;
  description: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      className="rounded-2xl border p-8 text-center"
      style={{
        borderColor: "var(--glass-border)",
        background: "var(--bg-glass)",
      }}
    >
      <span
        className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl"
        style={{ background: "var(--teal-dim)", color: "var(--teal-text)" }}
      >
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <p className="mt-3 text-sm font-semibold text-primary">{title}</p>
      <p className="mx-auto mt-1 max-w-sm text-sm text-secondary">
        {description}
      </p>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}