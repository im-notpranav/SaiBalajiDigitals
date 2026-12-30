import { Building2, Check, ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { setPickedBranch, useBranchPick } from "@/lib/branch";
import { cn } from "@/lib/utils";

/**
 * The top bar's branch, for head office once a second branch is open (owner, 2026-12-29). One
 * branch picked shows blue, so nobody forgets that the rest is hidden.
 */
export function BranchPicker() {
  const { branches, branch } = useBranchPick();
  if (branches.length < 2) return null;
  const row = (id: number | null, name: string, code?: string) => (
    <DropdownMenuItem key={id ?? 0} onSelect={() => setPickedBranch(id)} className="gap-2">
      <Check className={cn("h-4 w-4", id === (branch?.id ?? null) ? "opacity-100" : "opacity-0")} aria-hidden />
      <span className="flex-1">{name}</span>
      {code && <span className="text-[11px] text-muted-foreground">{code}</span>}
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={`Branch: ${branch?.name ?? "All branches"}. Change it`}
          className={cn(
            "h-8 gap-1.5 rounded-full px-3 text-xs font-medium",
            branch
              ? "border-blue-500/50 bg-blue-500/15 text-blue-700 hover:bg-blue-500/20 dark:text-blue-300"
              : "border-primary/30 bg-primary/5 text-primary hover:bg-primary/10",
          )}
        >
          <Building2 className="hidden h-3.5 w-3.5 sm:block" aria-hidden />
          {/* The short name until there is room for the search box beside it. */}
          <span className="hidden xl:inline">{branch?.name ?? "All branches"}</span>
          <span className="xl:hidden">{branch?.code ?? "All"}</span>
          <ChevronDown className="h-3 w-3 opacity-60" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Show work of</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {row(null, "All branches")}
        {branches.map((b) => row(b.id, b.name, b.code))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A strip above every page while one branch is picked, with the way back. */
export function OneBranchBanner() {
  const { branch } = useBranchPick();
  if (!branch) return null;
  return (
    <div role="status" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-blue-500/40 bg-blue-500/10 px-4 py-2.5 text-sm text-blue-800 dark:text-blue-300">
      <Building2 className="h-4 w-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        Showing the <strong>{branch.name}</strong> branch only.
      </span>
      <Button size="sm" variant="outline" className="h-7 border-blue-500/50 bg-transparent text-xs" onClick={() => setPickedBranch(null)}>
        Show all branches
      </Button>
    </div>
  );
}
