import { useMemo, useState } from "react";
import { TableSearch } from "@/components/common/TableTools";
import type { MasterEntry, MasterKind } from "@/api/masterLibrary";
import { cn } from "@/lib/utils";
import { byName, lookalikes } from "./names";

const TITLES: Record<MasterKind, string> = { CLIENT: "Stored clients", MEDIA: "Stored line items", LOCATION: "Stored locations" };
const MAX = 300;

/**
 * Every stored name beside the one being approved (owner, 2026-12-22), so the admin sees a repeat
 * without leaving the box. Names close to it come first.
 */
export function StoredNames({
  kind,
  name,
  entries,
  exceptId,
  onUse,
  className,
}: {
  kind: MasterKind;
  /** The name being decided on. */
  name: string;
  entries: MasterEntry[] | undefined;
  exceptId?: number;
  /** Puts a stored name in the box, when that is the one meant. */
  onUse?: (name: string) => void;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const all = useMemo(() => (entries ?? []).filter((e) => e.id !== exceptId).sort(byName), [entries, exceptId]);
  const close = useMemo(() => lookalikes(all, name), [all, name]);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const closeIds = new Set(close.map((e) => e.id));
  const match = (e: MasterEntry) => {
    const text = `${e.name} ${e.district ?? ""} ${e.state ?? ""} ${e.code ?? ""}`.toLowerCase();
    return terms.every((t) => text.includes(t));
  };
  const near = close.filter(match);
  const others = all.filter((e) => !closeIds.has(e.id) && match(e));

  const row = (e: MasterEntry, warn: boolean) => {
    const text = (
      <>
        <span className="block break-words font-medium">{e.name}</span>
        <span className="block text-xs text-muted-foreground">
          {[e.district, e.state, e.code, !e.is_active && "Archived"].filter(Boolean).join(", ")}
        </span>
      </>
    );
    const box = cn("block w-full rounded-lg px-2.5 py-1.5 text-left text-sm", warn && "bg-brand-orange/10");
    return (
      <li key={e.id}>
        {onUse ? (
          <button
            type="button"
            title="Use this name"
            onClick={() => onUse(e.name)}
            className={cn(box, "hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
          >
            {text}
          </button>
        ) : (
          <div className={box}>{text}</div>
        )}
      </li>
    );
  };

  return (
    <section aria-label={TITLES[kind]} className={cn("flex min-h-0 flex-col gap-2", className)}>
      <h3 className="text-sm font-semibold">
        {TITLES[kind]} <span className="font-normal tabular-nums text-muted-foreground">{all.length}</span>
      </h3>
      <TableSearch value={query} onChange={setQuery} placeholder="Search the stored names" />
      <div className="max-h-56 overflow-y-auto rounded-xl border p-1.5 md:max-h-[26rem]">
        {!entries ? (
          <p className="p-3 text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            {name && (
              <p className={cn("px-2.5 py-1.5 text-xs font-medium", near.length ? "text-brand-orange" : "text-success")}>
                {close.length ? `Close to "${name}"` : `Nothing stored is close to "${name}"`}
              </p>
            )}
            <ul>{near.map((e) => row(e, true))}</ul>
            {others.length > 0 && <p className="px-2.5 pb-1 pt-2 text-xs font-medium text-muted-foreground">All others</p>}
            <ul>{others.slice(0, MAX).map((e) => row(e, false))}</ul>
            {others.length > MAX && <p className="px-2.5 py-1.5 text-xs text-muted-foreground">{others.length - MAX} more. Search to find one.</p>}
          </>
        )}
      </div>
    </section>
  );
}
