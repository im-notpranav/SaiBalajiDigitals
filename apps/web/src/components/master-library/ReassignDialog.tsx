import { NameText } from "@/components/common/NameText";
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { reassignMediaEntry, type MasterEntry } from "@/api/masterLibrary";
import { errorText } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { entryMatches, usageText } from "./names";
import { SearchBox } from "./shared";

const SHOWN = 50;

/**
 * Corrects a wrong line item (owner, 2026-12-28): every order that has it shows the right one.
 * Rates, amounts and bills stay, and the wrong one is archived.
 */
export function ReassignDialog({ entry, entries, onClose }: { entry: MasterEntry | null; entries: MasterEntry[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [to, setTo] = useState<MasterEntry | null>(null);
  const [openedFor, setOpenedFor] = useState<number | null>(null);
  if ((entry?.id ?? null) !== openedFor) {
    setOpenedFor(entry?.id ?? null);
    setQ("");
    setTo(null);
  }
  const found = useMemo(
    () => entries.filter((e) => e.is_active && e.id !== entry?.id && entryMatches(e, q)).sort((a, b) => a.name.localeCompare(b.name)),
    [entries, entry, q],
  );
  const move = useMutation({
    mutationFn: () => reassignMediaEntry(entry!.id, to!.id),
    onSuccess: (r) => {
      // Orders everywhere carry the name.
      void qc.invalidateQueries();
      toast.success(`"${r.from}" is now "${r.to}"`, {
        description: `${r.items} order line${r.items === 1 ? "" : "s"}${r.quotes ? ` and ${r.quotes} quotation line${r.quotes === 1 ? "" : "s"}` : ""} changed. "${r.from}" is archived.`,
      });
      onClose();
    },
    onError: (e) => toast.error(errorText(e, "Could not change it")),
  });
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && !move.isPending && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Correct &ldquo;{entry?.name}&rdquo;</DialogTitle>
          <DialogDescription>Pick the correct line item. Every order with the wrong one will show it instead.</DialogDescription>
        </DialogHeader>
        <SearchBox value={q} onChange={setQ} placeholder="Search the correct line item" />
        <ul className="max-h-64 overflow-y-auto rounded-lg border" aria-label="Line items">
          {found.slice(0, SHOWN).map((e) => (
            <li key={e.id} className="border-b last:border-0">
              <button
                type="button"
                aria-pressed={to?.id === e.id}
                onClick={() => setTo(e)}
                className={cn("flex min-h-10 w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-muted/60", to?.id === e.id && "bg-primary/10 font-medium")}
              >
                <NameText>{e.name}</NameText>
                {to?.id === e.id ? <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden /> : <span className="shrink-0 font-mono text-xs text-muted-foreground">{e.hsn_code}</span>}
              </button>
            </li>
          ))}
          {found.length === 0 && <li className="p-4 text-center text-sm text-muted-foreground">No line item matches.</li>}
          {found.length > SHOWN && <li className="p-2 text-center text-xs text-muted-foreground">{found.length - SHOWN} more. Type to narrow the list.</li>}
        </ul>
        {entry && to && (
          <div className="rounded-lg border border-orange-500/40 bg-orange-500/10 p-3 text-sm">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              <NameText>{entry.name}</NameText> <ArrowRight className="h-4 w-4 shrink-0" aria-label="becomes" /> <NameText>{to.name}</NameText>
            </p>
            <p className="mt-1 text-muted-foreground">
              {usageText("MEDIA", entry)}. Rates, amounts and bills stay the same. &ldquo;{entry.name}&rdquo; is archived. Moving the orders back is not possible once they are mixed with those of &ldquo;{to.name}&rdquo;.
            </p>
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={move.isPending}>Cancel</Button>
          <Button type="button" onClick={() => move.mutate()} disabled={!to || move.isPending}>
            {move.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Change on all orders
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
