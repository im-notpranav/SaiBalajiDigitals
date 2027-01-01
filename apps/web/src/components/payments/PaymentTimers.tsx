import { AlertTriangle, Clock } from "lucide-react";
import { cn } from "@/lib/utils";
import { type PaymentTimer, type TimerKind } from "@/api/payments";

/**
 * Overdue timers on payment requests. Each condition a request waits on counts working days
 * (Sundays off); past the Admin's limit it turns red and bold, and it disappears as soon as
 * the condition is resolved, because the server works timers out afresh on every read.
 */

export const TIMER_KIND_LABELS: Record<TimerKind, string> = {
  ADMIN_REVIEW: "Admin approval",
  CCM_REVIEW: "Cost Control review",
  REPLY: "Requester's reply",
  PAYMENT: "Payment",
  CLOSE: "Closing",
  BILL: "Bill",
};

export const workingDays = (n: number) => `${n} working ${n === 1 ? "day" : "days"}`;

/** Red and bold once overdue: for request numbers and day counts. */
export const overdueText = (overdue: boolean) => (overdue ? "font-bold text-destructive" : "");

/** One small chip per timer, e.g. "Cost Control review · 12D". */
export function TimerChips({ timers, className }: { timers: PaymentTimer[]; className?: string }) {
  if (!timers.length) return null;
  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {timers.map((t) => (
        <span
          key={t.kind}
          title={`${t.label} for ${workingDays(t.days)}${t.overdue ? " (overdue)" : ""}`}
          className={cn(
            "inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px]",
            t.overdue
              ? "border-destructive/40 bg-destructive/10 font-bold text-destructive"
              : "border-border text-muted-foreground",
          )}
        >
          {t.overdue ? <AlertTriangle className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
          {t.short} · {t.days}D
        </span>
      ))}
    </div>
  );
}
