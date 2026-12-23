import { useState } from "react";
import { ChevronDown, Cog } from "lucide-react";
import type { OrderItem, OrderItemPart } from "@sb-oms/shared-types";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Machine } from "@/api/machines";
import { cn } from "@/lib/utils";

type OnMachines = { machine_id?: number | null; returned_at?: string | null; parts?: OrderItemPart[] };

/** The machines a line is on now. A machine that sent it back is left out, so it can be picked again. */
export const machineIdsOf = (line: OnMachines): number[] =>
  line.parts?.length
    ? line.parts.filter((p) => !p.returned_at).map((p) => p.machine_id)
    : line.machine_id && !line.returned_at
      ? [line.machine_id]
      : [];

/** The names of a line's machines, "CNC + UV Machine". */
export const machineNames = (item: Pick<OrderItem, "machine" | "parts">) =>
  item.parts?.length ? item.parts.map((p) => p.machine.name).join(" + ") : (item.machine?.name ?? "");

/**
 * Pick the machine a line is made on, or several that work on it together (owner, 2026-12-23).
 * Clicking a name picks just that machine; ticking boxes collects several.
 */
export function MachinePicker({
  machines,
  value,
  onPick,
  disabled,
  label,
  className,
}: {
  machines: Machine[];
  value: number[];
  onPick: (ids: number[]) => void;
  disabled?: boolean;
  /** What it is for, read out to screen readers. */
  label: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState<number[]>([]);
  const names = value.map((id) => machines.find((m) => m.id === id)?.name ?? "Machine off");
  const pick = (ids: number[]) => {
    setOpen(false);
    onPick(ids);
  };
  const toggle = (id: number) => setTicked((t) => (t.includes(id) ? t.filter((x) => x !== id) : [...t, id]));

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        if (o) setTicked(value);
        setOpen(o);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={label}
          title={names.join(", ") || undefined}
          className={cn(
            "flex h-9 w-full items-center justify-between gap-1.5 rounded-md border border-input bg-transparent px-3 text-left text-xs shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 md:h-8",
            className,
          )}
        >
          <span className={cn("truncate", names.length === 0 && "text-muted-foreground")}>{names.join(" + ") || "Pick a machine"}</span>
          <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5">
        <p className="px-2 pb-1 pt-0.5 text-[11px] text-muted-foreground">Click a name for one machine, or tick several.</p>
        <ul className="max-h-64 overflow-y-auto">
          {machines.map((m) => (
            <li key={m.id} className="flex items-center gap-1 rounded-md hover:bg-muted">
              <label className="grid h-10 w-9 shrink-0 cursor-pointer place-items-center md:h-8">
                <Checkbox checked={ticked.includes(m.id)} onCheckedChange={() => toggle(m.id)} aria-label={`Also ${m.name}`} />
              </label>
              <button
                type="button"
                onClick={() => pick([m.id])}
                className={cn("min-h-10 min-w-0 flex-1 truncate pr-2 text-left text-sm md:min-h-8", value.includes(m.id) && "font-semibold text-primary")}
              >
                {m.name}
                {m.operator_count === 0 && <span className="text-xs font-normal text-muted-foreground"> (no operator)</span>}
              </button>
            </li>
          ))}
        </ul>
        <Button size="sm" className="mt-1.5 w-full" disabled={ticked.length === 0} onClick={() => pick(ticked)}>
          <Cog className="mr-1.5 h-3.5 w-3.5" aria-hidden />
          {ticked.length > 1 ? `Use these ${ticked.length} machines` : "Use the ticked machine"}
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/** Where each machine of a line stands, when it is on more than one. */
export function MachineParts({ parts, className }: { parts?: OrderItemPart[]; className?: string }) {
  if (!parts?.length) return null;
  return (
    <div className={cn("flex flex-wrap gap-1", className)}>
      {parts.map((p) => (
        <span
          key={p.machine_id}
          className={cn(
            "whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-medium",
            p.completed_at
              ? "bg-success/15 text-success"
              : p.returned_at
                ? "bg-orange-500/10 text-orange-700 dark:text-orange-300"
                : p.started_at
                  ? "bg-primary/10 text-primary"
                  : "bg-muted text-muted-foreground",
          )}
        >
          {p.machine.name}:{" "}
          {p.completed_at ? "done" : p.returned_at ? "sent back" : p.started_at ? `with ${p.starter?.name ?? "operator"}` : "waiting"}
        </span>
      ))}
    </div>
  );
}
