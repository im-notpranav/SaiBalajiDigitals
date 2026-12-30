import { NameText } from "@/components/common/NameText";
import { useDeferredValue, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { TableSearch } from "@/components/common/TableTools";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { localityText, type MasterEntry, type MasterKind } from "@/api/masterLibrary";
import { useAuth } from "@/lib/auth-store";
import { inr } from "@/lib/format";
import { entriesQuery } from "./MasterListTab";
import { byName, entryMatches, lookalikes, usageText } from "./names";
import { FilterPill } from "./shared";

const KINDS: { kind: MasterKind; label: string }[] = [
  { kind: "CLIENT", label: "Clients" },
  { kind: "MEDIA", label: "Line items" },
  { kind: "LOCATION", label: "Locations" },
];
const MAX = 50;

/** What tells one stored entry from another, in one line. */
function facts(kind: MasterKind, e: MasterEntry): string {
  const parts =
    kind === "CLIENT"
      ? [e.code, e.short_name, e.csm_shown ? `CSM ${e.csm_shown}` : e.is_house ? "House client" : "No CSM", e.gstin]
      : kind === "MEDIA"
        ? [e.rate_varies ? "Rate varies by job" : e.standard_rate != null && `Minimum rate ${inr(e.standard_rate)}`, e.hsn_code && `HSN ${e.hsn_code}`]
        : [localityText(e), e.district, e.state];
  return [...parts, usageText(kind, e)].filter(Boolean).join(" · ");
}

/**
 * Looks up the stored clients, line items and locations without leaving an approval (owner,
 * 2026-12-23). Only the Admin decides approvals and may read the library, so only they see it.
 */
export function LibrarySearch({ size }: { size?: "sm" }) {
  const isAdmin = useAuth().user?.role === "ADMIN";
  if (!isAdmin) return null;
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button type="button" variant="outline" size={size}>
          <BookOpen aria-hidden /> Search stored names
        </Button>
      </SheetTrigger>
      <SheetContent
        className="flex w-full flex-col gap-3 sm:max-w-md"
        onOpenAutoFocus={(e) => {
          // Straight into the search box, not onto the close button.
          e.preventDefault();
          (e.target as HTMLElement).querySelector("input")?.focus();
        }}
      >
        <SheetHeader className="text-left">
          <SheetTitle>Stored names</SheetTitle>
          <SheetDescription>Every client, line item and location in Master Library.</SheetDescription>
        </SheetHeader>
        <Results />
      </SheetContent>
    </Sheet>
  );
}

function Results() {
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<MasterKind | null>(null);
  const q = useDeferredValue(query);
  const clients = useQuery(entriesQuery("CLIENT"));
  const media = useQuery(entriesQuery("MEDIA"));
  const locations = useQuery(entriesQuery("LOCATION"));
  const lists = { CLIENT: clients, MEDIA: media, LOCATION: locations };

  const found = useMemo(() => {
    const search = (entries: MasterEntry[] = []) => {
      const hits = entries.filter((e) => entryMatches(e, q)).sort(byName);
      // A misspelt name still finds the stored one.
      return hits.length || !q.trim() ? { rows: hits, close: false } : { rows: lookalikes(entries, q), close: true };
    };
    return { CLIENT: search(clients.data?.entries), MEDIA: search(media.data?.entries), LOCATION: search(locations.data?.entries) };
  }, [clients.data, media.data, locations.data, q]);

  const failed = KINDS.filter(({ kind }) => lists[kind].isError);
  const loading = KINDS.some(({ kind }) => lists[kind].isPending);
  const shown = KINDS.filter(({ kind }) => (!only || only === kind) && found[kind].rows.length > 0);

  return (
    <>
      <TableSearch value={query} onChange={setQuery} placeholder="Name, code, CSM, GSTIN or district" className="max-w-none" />
      <div className="flex flex-wrap gap-1.5">
        <FilterPill active={!only} onClick={() => setOnly(null)}>All</FilterPill>
        {KINDS.map(({ kind, label }) => (
          <FilterPill key={kind} active={only === kind} onClick={() => setOnly(kind)} count={found[kind].rows.length}>{label}</FilterPill>
        ))}
      </div>
      <div className="-mr-3 min-h-0 flex-1 space-y-4 overflow-y-auto pr-3">
        {failed.length > 0 && (
          <p role="alert" className="text-sm text-destructive">
            Could not load {failed.map((f) => f.label.toLowerCase()).join(", ")}.{" "}
            <button type="button" className="font-medium underline" onClick={() => failed.forEach((f) => void lists[f.kind].refetch())}>Try again</button>
          </p>
        )}
        {shown.map(({ kind, label }) => {
          const { rows, close } = found[kind];
          return (
            <section key={kind} aria-label={label}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {label}{close && " with a close name"}
              </h3>
              <ul className="divide-y rounded-xl border">
                {rows.slice(0, MAX).map((e) => (
                  <li key={e.id} className="px-3 py-2">
                    <div className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 break-words text-sm font-medium"><NameText>{e.name}</NameText></span>
                      {e.on_hold && <Badge className="bg-orange-500/15 text-orange-700 hover:bg-orange-500/15 dark:text-orange-400">On hold</Badge>}
                      {!e.is_active && <Badge variant="secondary">Archived</Badge>}
                    </div>
                    <p className="break-words text-xs text-muted-foreground">{facts(kind, e)}</p>
                  </li>
                ))}
              </ul>
              {rows.length > MAX && <p className="mt-1 text-xs text-muted-foreground">{rows.length - MAX} more. Type more letters to narrow it.</p>}
            </section>
          );
        })}
        {loading ? (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
        ) : (
          shown.length === 0 && failed.length === 0 && <p role="status" className="py-6 text-center text-sm text-muted-foreground">Nothing stored matches{q.trim() ? ` "${q.trim()}"` : ""}.</p>
        )}
      </div>
    </>
  );
}
