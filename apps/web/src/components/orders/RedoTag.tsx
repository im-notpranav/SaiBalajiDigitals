import type { OrderItem } from "@sb-oms/shared-types";
import { hasOpenWarranty, REDO_LABEL } from "@/lib/redo";
import { cn } from "@/lib/utils";

const TAG = "inline-flex w-fit items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium";

/** What a line made again is, and where it stands; or that the line is transportation. */
export function RedoTag({ item, lines }: { item: OrderItem; /** The order's lines, to name the old one. */ lines: OrderItem[] }) {
  if (item.is_transport) return <span className={cn(TAG, "bg-sky-500/15 text-sky-700 dark:text-sky-300")}>Transportation</span>;
  if (!item.redo_state || !item.redo_kind) return null;
  const old = lines.find((l) => l.id === item.redo_of_id);
  const of = old ? ` of line ${old.s_no}` : "";
  const label = REDO_LABEL[item.redo_kind];
  const [text, tone] =
    item.redo_state === "PENDING"
      ? [`${label}${of}: waiting for approval${item.redo_kind === "URGENT_REPRINT" ? ", printed first" : ""}`, "bg-amber-500/15 text-amber-800 dark:text-amber-300"]
      : item.redo_state === "REJECTED"
        ? [`Wasted: ${label.toLowerCase()}${of} was rejected`, "bg-destructive/10 text-destructive"]
        : item.redo_kind === "WARRANTY"
          ? [`Warranty work${of}: free`, "bg-violet-500/15 text-violet-700 dark:text-violet-300"]
          : [`${label}${of}`, "bg-primary/10 text-primary"];
  return (
    <span className="grid gap-0.5">
      <span className={cn(TAG, tone)}>{text}</span>
      {item.redo_reason && <span className="max-w-56 whitespace-pre-wrap text-xs text-muted-foreground">{item.redo_reason}</span>}
    </span>
  );
}

/** Warranty work is still to be printed or fitted; the order's own stage does not move for it. */
export function WarrantyOpenTag({ order }: { order: { items?: OrderItem[] | null } }) {
  if (!hasOpenWarranty(order)) return null;
  return <span className={cn(TAG, "whitespace-nowrap bg-violet-500/15 text-violet-700 dark:text-violet-300")}>Warranty Work Open</span>;
}
