import { ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { Machine } from "@/api/machines";
import { cn } from "@/lib/utils";

/**
 * Tick any number of machines: those an operator works, or those a line item is made on. Each
 * tick calls onChange with the whole new list. A machine that is off shows only while ticked.
 */
export function MachineMultiSelect({
  machines,
  value,
  onChange,
  label,
  disabled,
  pending,
  className,
}: {
  machines: Machine[];
  value: number[];
  onChange: (ids: number[]) => void;
  /** What it is for, read out to screen readers. */
  label: string;
  disabled?: boolean;
  /** A tick is being saved: the boxes wait, the list stays open. */
  pending?: boolean;
  className?: string;
}) {
  const names = value.map((id) => machines.find((m) => m.id === id)?.name).filter(Boolean).join(" + ");
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn("h-auto min-h-8 justify-between gap-2 whitespace-normal py-1 text-left text-xs font-normal", className)}
          aria-label={`${label}: ${names || "none"}`}
          disabled={disabled}
        >
          <span className={names ? "" : "text-muted-foreground"}>{names || "No machine"}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-72 w-56 overflow-y-auto p-1.5">
        {machines
          .filter((m) => m.is_active || value.includes(m.id))
          .map((m) => (
            <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm hover:bg-muted">
              <Checkbox
                checked={value.includes(m.id)}
                disabled={pending}
                onCheckedChange={(on) => onChange(on ? [...value, m.id] : value.filter((x) => x !== m.id))}
              />
              {m.name}
              {!m.is_active && <span className="text-xs text-muted-foreground">(off)</span>}
            </label>
          ))}
      </PopoverContent>
    </Popover>
  );
}
