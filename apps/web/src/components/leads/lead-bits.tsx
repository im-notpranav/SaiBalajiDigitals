import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { fetchLeadOptions, LEAD_STATUS_LABELS, type LeadStage, type LeadStatus } from "@/api/leads";
import { cn } from "@/lib/utils";

/** Each portal's own copy of the lead pages. */
export type LeadBase = "/telecaller" | "/employee" | "/admin";
export const leadListRoute = (base: LeadBase) => `${base}/leads` as "/admin/leads";
export const leadRoute = (base: LeadBase) => `${base}/leads/$id` as "/admin/leads/$id";

export const useLeadOptions = () => useQuery({ queryKey: ["lead-options"], queryFn: fetchLeadOptions, staleTime: 60_000 });

const STATUS_STYLE: Record<LeadStatus, string> = {
  NEW: "border-brand-orange/50 bg-brand-orange/20 text-orange-800 dark:text-orange-300",
  ASSIGNED: "border-info/40 bg-info/10 text-sky-800 dark:text-sky-300",
  FOLLOW_UP: "border-info/50 bg-info/20 text-sky-800 dark:text-sky-300",
  RECCE: "border-brand-orange/40 bg-brand-orange/10 text-orange-800 dark:text-orange-300",
  QUOTED: "border-primary/50 bg-primary/15 text-blue-800 dark:text-blue-300",
  CONVERTED: "border-success/50 bg-success/15 text-emerald-800 dark:text-emerald-300",
  LOST: "border-destructive/40 bg-destructive/10 text-destructive",
};

export function LeadStatusBadge({ status, className }: { status: LeadStatus; className?: string }) {
  return (
    <span className={cn("inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold", STATUS_STYLE[status], className)}>
      {LEAD_STATUS_LABELS[status]}
    </span>
  );
}

/** 0.4 -> "24 min", 5.2 -> "5 h", 30 -> "1 day 6 h", 72 -> "3 days". */
export function spanText(hours: number | null): string {
  if (hours == null) return "–";
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  const h = Math.round(hours);
  if (h < 24) return `${h} h`;
  const days = Math.floor(h / 24);
  const rest = h % 24;
  return `${days} day${days === 1 ? "" : "s"}${rest && days < 10 ? ` ${rest} h` : ""}`;
}

/** "Late" in red, with what it is late in. */
export function LateMark({ stages }: { stages: string[] }) {
  if (!stages.length) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-semibold text-destructive">
      <AlertTriangle className="h-3 w-3" aria-hidden /> Late: {stages.join(", ")}
    </span>
  );
}

/** The four turnaround times of a lead, side by side; late ones in red. */
export function StageStrip({ stages }: { stages: LeadStage[] }) {
  return (
    <ol className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Turnaround time">
      {stages.map((s) => (
        <li
          key={s.key}
          className={cn(
            "rounded-xl border p-3",
            s.late
              ? "border-destructive/50 bg-destructive/10"
              : s.state === "done"
                ? "border-primary/40 bg-primary/10"
                : s.state === "running"
                  ? "border-brand-orange/50 bg-brand-orange/10"
                  : "bg-muted/30",
          )}
        >
          <p className="text-xs text-muted-foreground">{s.label}</p>
          <p className={cn("mt-0.5 text-lg font-bold tabular-nums", s.late && "text-destructive")}>
            {s.state === "waiting" ? "Not started" : s.state === "skipped" ? "Not done" : spanText(s.hours)}
          </p>
          <p className="text-xs text-muted-foreground">
            {s.state === "done" ? (s.late ? "Done late" : "Done in time") : s.state === "running" ? (s.late ? "Late, still waiting" : "Running") : ""}
            {s.state === "done" || s.state === "running" ? " · " : ""}limit {spanText(s.limit_hours)}
          </p>
        </li>
      ))}
    </ol>
  );
}

export const dayMonth = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
};
export const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);
