import { useQuery } from "@tanstack/react-query";
import { CalendarRange, Check, ChevronDown, History } from "lucide-react";
import { fetchPurgedYears } from "@/api/fyArchive";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { currentFyStartYear, fyLabel, setPickedFy, useFy } from "@/lib/fy";
import { cn } from "@/lib/utils";

/** The first FY on offer; the API's FIRST_FY in apps/api/src/utils/fy.ts says the same. */
const FIRST_FY = 2024;

/**
 * The top bar's financial year (change list 2026-12-12, B1): shows the FY being looked at and
 * switches to another. An earlier FY shows amber, so nobody forgets they are in it.
 */
export function FyPicker() {
  const fy = useFy();
  const current = currentFyStartYear();
  // Years removed by the yearly archive are not offered (owner, 2026-12-12).
  const { data: purged } = useQuery({ queryKey: ["fy-purged"], queryFn: fetchPurgedYears, staleTime: 3_600_000 });
  const gone = new Set(purged?.purged ?? []);
  const years: number[] = [];
  for (let y = current; y >= FIRST_FY; y--) if (!gone.has(y) || y === fy.startYear) years.push(y);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Financial year: ${fy.label}. Change it`}
          className={cn(
            "h-8 gap-1.5 rounded-full px-3 text-xs font-medium",
            fy.isCurrent
              ? "border-primary/30 bg-primary/5 text-primary hover:bg-primary/10"
              : "border-amber-500/50 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400",
          )}
        >
          <CalendarRange className="hidden h-3.5 w-3.5 sm:block" aria-hidden />
          <span className="hidden sm:inline">{fy.label}</span>
          <span className="sm:hidden">FY {String(fy.startYear).slice(-2)}</span>
          <ChevronDown className="h-3 w-3 opacity-60" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Show data for
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {years.map((y) => (
          <DropdownMenuItem key={y} onSelect={() => setPickedFy(y)} className="gap-2">
            <Check
              className={cn("h-4 w-4", y === fy.startYear ? "opacity-100" : "opacity-0")}
              aria-hidden
            />
            <span className="flex-1">{fyLabel(y)}</span>
            {y === current && <span className="text-[11px] text-muted-foreground">current</span>}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A strip above every page while an earlier FY is picked, with the way back. */
export function OldFyBanner() {
  const fy = useFy();
  if (fy.isCurrent) return null;
  const current = currentFyStartYear();
  return (
    <div
      role="status"
      className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm text-amber-800 dark:text-amber-300"
    >
      <History className="h-4 w-4 shrink-0" aria-hidden />
      <span className="flex-1">
        You are looking at <strong>{fy.label}</strong>. Lists, dashboards and reports show that year
        only. New orders still get {fyLabel(current)} numbers.
      </span>
      <Button
        size="sm"
        variant="outline"
        className="h-8 border-amber-500/50 bg-transparent"
        onClick={() => setPickedFy(current)}
      >
        Back to {fyLabel(current)}
      </Button>
    </div>
  );
}
