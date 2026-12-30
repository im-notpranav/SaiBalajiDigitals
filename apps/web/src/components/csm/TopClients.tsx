import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchTopClients } from "@/api/csmTargets";
import { ClientName } from "@/components/common/ClientName";
import { Panel } from "@/components/reports/parts";
import { BLUE, plural, rs } from "@/components/reports/register-parts";
import { Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/friendly-error";

const now = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 7);
const yearStart = (m: string) => `${Number(m.slice(5)) >= 4 ? m.slice(0, 4) : Number(m.slice(0, 4)) - 1}-04`;

/**
 * The ten clients billed most, after credit notes and before GST, with the same months a year ago
 * beside them (owner, 2026-12-30). A CSM is sent their own clients only.
 */
export function TopClientsPanel({ mine }: { mine?: boolean }) {
  const [range, setRange] = useState(() => ({ from: yearStart(now()), to: now() }));
  const { data, error } = useQuery({ queryKey: ["top-clients", range], queryFn: () => fetchTopClients(range.from, range.to), placeholderData: (p) => p });
  const max = Math.max(1, ...(data?.clients ?? []).flatMap((c) => [c.billed, c.last_year]));
  const pick = (key: "from" | "to", v: string) => v && setRange((r) => (key === "from" ? { from: v, to: v > r.to ? v : r.to } : { to: v, from: v < r.from ? v : r.from }));
  return (
    <Panel
      title={mine ? "My top 10 clients" : "Top 10 clients"}
      description="By what was billed, after credit notes and before GST."
      className="[&_h3]:text-base"
      actions={
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Input type="month" aria-label="From month" className="h-9 w-36" value={range.from} max={now()} onChange={(e) => pick("from", e.target.value)} />
          to
          <Input type="month" aria-label="To month" className="h-9 w-36" value={range.to} max={now()} onChange={(e) => pick("to", e.target.value)} />
        </div>
      }
    >
      {!data ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{error ? friendlyError(error) : "Loading…"}</p>
      ) : !data.clients.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">Nothing was billed in these months.</p>
      ) : (
        <>
          <p className="mb-3 flex flex-wrap gap-4 text-xs font-medium" aria-hidden>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm" style={{ background: BLUE }} /> These months</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-[#ffc98a]" /> The same months last year</span>
          </p>
          <ol className="grid gap-x-8 gap-y-3 lg:grid-cols-2">
            {data.clients.map((c, i) => (
              <li key={c.client} className="flex gap-3">
                <span className="w-6 shrink-0 pt-0.5 text-right text-sm font-bold tabular-nums text-[#ff7a00]">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate font-semibold"><ClientName name={c.client} /></span>
                    <span className="shrink-0 font-bold tabular-nums">{rs(c.billed)}</span>
                  </div>
                  <div className="mt-1 grid gap-0.5" aria-hidden>
                    <span className="block h-2 rounded-full" style={{ width: `${Math.max(1, (c.billed / max) * 100)}%`, background: BLUE }} />
                    <span className="block h-2 rounded-full bg-[#ffc98a]" style={{ width: `${Math.max(0, (c.last_year / max) * 100)}%` }} />
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{plural(c.bills, "bill")}. Last year {c.last_year > 0 ? rs(c.last_year) : "nothing"}.</p>
                </div>
              </li>
            ))}
          </ol>
        </>
      )}
    </Panel>
  );
}
