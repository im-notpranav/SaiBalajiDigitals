import { UserRound } from "lucide-react";
import { useCsmDirectory } from "@/hooks/useCsmDirectory";
import { cn } from "@/lib/utils";

/**
 * The CSM of an order, shown beside its order number everywhere so anyone with a doubt knows
 * whom to call. Always the name, never the CSM code (owner, 2026-12-20); a long name is cut
 * with the full name on hover. `compact` is kept for callers and changes nothing.
 */
export function CsmTag({
  id,
  name,
  compact = false,
  className,
  withIcon = false,
  labelled = false,
}: {
  id?: number | null;
  name?: string | null;
  compact?: boolean;
  className?: string;
  withIcon?: boolean;
  /** Show "CSM" before the name on screen, for spots where a bare name could be anyone. */
  labelled?: boolean;
}) {
  const directory = useCsmDirectory();
  const entry = id != null ? directory.get(id) : undefined;
  const fullName = (name || entry?.name || "").trim();
  if (!fullName && !entry) return null;
  void compact;
  const shown = fullName || entry?.username || "";
  const title = `CSM: ${shown}`;
  return (
    <span
      className={cn("inline-flex max-w-full items-center gap-1 truncate text-[11px] text-muted-foreground", className)}
      title={title}
    >
      {withIcon && <UserRound className="h-3 w-3 shrink-0" aria-hidden />}
      <span className={labelled ? "shrink-0" : "sr-only"}>CSM </span>
      <span className="truncate">{shown}</span>
    </span>
  );
}

/**
 * Was " (code)" after a CSM's name. Only the name is shown now (owner, 2026-12-20), so this
 * renders nothing; kept so its callers need no change.
 */
export function CsmCodeSuffix(_props: { id?: number | null }) {
  return null;
}
