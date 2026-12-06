import { cn } from "@/lib/utils";

/**
 * A person's initials in a coloured disc.
 *
 * The colour is derived from the name, so the same person keeps the same disc
 * everywhere without storing a colour. Decorative only: the name is always
 * rendered as text next to it, so the disc is hidden from assistive tech.
 */
export function PersonAvatar({
  name,
  size = 24,
  className,
  ring = false,
}: {
  name: string;
  size?: number;
  className?: string;
  ring?: boolean;
}) {
  const trimmed = name.trim() || "?";
  const parts = trimmed.split(/\s+/);
  const initials =
    parts.length === 1
      ? parts[0].slice(0, 2).toUpperCase()
      : `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();

  let hash = 0;
  for (const character of trimmed) {
    hash = (hash * 31 + character.codePointAt(0)!) % 360;
  }

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex flex-shrink-0 items-center justify-center rounded-full font-semibold text-white",
        ring && "ring-2 ring-[var(--bg-base)]",
        className,
      )}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.4)),
        background: `hsl(${hash} 45% 32%)`,
        letterSpacing: "0.02em",
      }}
    >
      {initials}
    </span>
  );
}