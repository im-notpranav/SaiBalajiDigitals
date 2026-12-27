import { useState } from "react";
import { Search } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";

/** Tick any number from a short list; a long one gets a search box. */
export function PickList({ label, value, onChange, options, empty }: {
  label: string;
  value: number[];
  onChange: (ids: number[]) => void;
  options: { id: number; name: string; detail?: string }[];
  empty: string;
}) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = options.filter((o) => `${o.name} ${o.detail ?? ""}`.toLowerCase().includes(needle));
  if (!options.length) return <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">{empty}</p>;
  return (
    <div role="group" aria-label={label} className="overflow-hidden rounded-lg border">
      {options.length > 6 && (
        <div className="relative border-b">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label={`Search ${label.toLowerCase()}`} className="rounded-none border-0 pl-9 shadow-none" />
        </div>
      )}
      <div className="max-h-44 overflow-y-auto p-1">
        {shown.length === 0 && <p className="p-3 text-center text-sm text-muted-foreground">Nothing matches.</p>}
        {shown.map((o) => (
          <label key={o.id} className="flex min-h-10 cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60">
            <Checkbox checked={value.includes(o.id)} onCheckedChange={(on) => onChange(on === true ? [...value, o.id] : value.filter((id) => id !== o.id))} />
            <span className="min-w-0 truncate font-medium">{o.name}</span>
            {o.detail && <span className="ml-auto truncate text-xs text-muted-foreground">{o.detail}</span>}
          </label>
        ))}
      </div>
      {value.length > 0 && <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">{value.length} selected</p>}
    </div>
  );
}
