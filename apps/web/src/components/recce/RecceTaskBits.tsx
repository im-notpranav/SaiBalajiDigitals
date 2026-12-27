import { CalendarDays } from "lucide-react";
import type { RecceChange } from "@/api/recces";
import { todayIST } from "@/api/allocation";
import { isLink } from "@/lib/store-map";
import { cn } from "@/lib/utils";

/** The day the office wants a Recce by, in red once it has passed. */
export function DueDate({ due, className }: { due: string | null; className?: string }) {
  if (!due) return null;
  const today = todayIST();
  const late = due < today;
  const day = new Date(`${due}T00:00:00Z`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 whitespace-nowrap text-xs font-medium",
        late ? "text-destructive" : "text-primary",
        className,
      )}
    >
      <CalendarDays className="h-3.5 w-3.5" />
      {late ? `Late, was due ${day}` : due === today ? "Do it today" : `Do it by ${day}`}
    </span>
  );
}

const shown = (v: string) => (isLink(v) ? "Google Maps link" : v || "empty");

/** What the Paster or Helper corrected in the details the office gave. */
export function Corrections({ changes }: { changes: RecceChange[] }) {
  if (!changes.length) return null;
  return (
    <ul className="space-y-0.5 text-xs text-amber-700 dark:text-amber-400">
      {changes.map((c) => (
        <li key={c.field} className="break-words">
          {c.label} corrected: <s>{shown(c.from)}</s> to{" "}
          <span className="font-medium">{shown(c.to)}</span>
        </li>
      ))}
    </ul>
  );
}
