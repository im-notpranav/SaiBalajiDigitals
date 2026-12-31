import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchReportOptions } from "@/api/reports";
import { useShortClient } from "@/components/common/ClientName";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFy } from "@/lib/fy";
import { DAY_RE, type ReportsSearch } from "./search";

// Date presets, in India time.

const IST_MS = 330 * 60_000;
const todayIst = () => new Date(Date.now() + IST_MS).toISOString().slice(0, 10);
const shiftMonth = (day: string, by: number) => {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + by);
  return d.toISOString().slice(0, 10);
};
const minusDays = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() - n * 86_400_000).toISOString().slice(0, 10);
const fyStart = (day: string) => {
  const y = Number(day.slice(0, 4));
  return `${Number(day.slice(5, 7)) >= 4 ? y : y - 1}-04-01`;
};

function presets(): { key: string; label: string; from: string; to: string }[] {
  const t = todayIst();
  const fy = fyStart(t);
  const lastFy = `${Number(fy.slice(0, 4)) - 1}-04-01`;
  return [
    { key: "7d", label: "Last 7 days", from: minusDays(t, 6), to: t },
    { key: "30d", label: "Last 30 days", from: minusDays(t, 29), to: t },
    { key: "month", label: "This month", from: `${t.slice(0, 7)}-01`, to: t },
    { key: "lastMonth", label: "Last month", from: shiftMonth(t, -1), to: minusDays(`${t.slice(0, 7)}-01`, 1) },
    { key: "quarter", label: "Last 3 months", from: shiftMonth(t, -2), to: t },
    { key: "fy", label: "This financial year", from: fy, to: t },
    { key: "lastFy", label: "Last financial year", from: lastFy, to: minusDays(fy, 1) },
  ];
}

/** The dates, the CSM and the client of a report. With no dates named, the financial year picked in the top bar. */
export function ReportFilters({
  search,
  onSearch,
  dates,
  csm,
  client,
}: {
  search: ReportsSearch;
  onSearch: (next: Partial<ReportsSearch>) => void;
  dates: boolean;
  csm: boolean;
  client: boolean;
}) {
  const ranges = useMemo(presets, []);
  const fy = useFy();
  const from = search.from ?? fy.from;
  const to = search.to ?? fy.lastDay;
  const preset = ranges.find((p) => p.from === from && p.to === to)?.key ?? "custom";

  // Typed dates apply once both are whole days, so half-typed input never fires a request.
  const [fromInput, setFromInput] = useState(from);
  const [toInput, setToInput] = useState(to);
  useEffect(() => {
    setFromInput(from);
    setToInput(to);
  }, [from, to]);
  const applyDates = (f: string, t: string) => {
    if (DAY_RE.test(f) && DAY_RE.test(t) && f <= t) onSearch({ from: f, to: t });
  };

  // The two date boxes stay out of the way until the period is one of the person's own.
  const [ownDates, setOwnDates] = useState(false);
  const typing = ownDates || preset === "custom";

  const options = useQuery({
    queryKey: ["report-options"],
    queryFn: fetchReportOptions,
    enabled: csm || client,
    staleTime: 5 * 60_000,
  });

  // Clients by short name; two that share one also show the full name, to tell them apart.
  const short = useShortClient();
  const shortNames = (options.data?.clients ?? []).map((name) => ({ name, label: short(name) }));
  const clients = shortNames
    .map((c) => (shortNames.some((o) => o.name !== c.name && o.label === c.label) ? { ...c, label: `${c.label} (${c.name})` } : c))
    .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));

  return (
    <>
      {dates && (
        <>
          <label className="col-span-2 grid gap-1.5 md:w-52">
            <span className="text-xs font-semibold text-muted-foreground">Period</span>
            <Select
              value={typing ? "custom" : preset}
              onValueChange={(v) => {
                const p = ranges.find((x) => x.key === v);
                setOwnDates(!p);
                if (p) onSearch({ from: p.from, to: p.to });
              }}
            >
              <SelectTrigger aria-label="Period">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ranges.map((p) => (
                  <SelectItem key={p.key} value={p.key}>
                    {p.label}
                  </SelectItem>
                ))}
                <SelectItem value="custom">
                  Choose dates
                </SelectItem>
              </SelectContent>
            </Select>
          </label>
          {typing && (
          <>
          <label className="grid gap-1.5 md:w-40">
            <span className="text-xs font-semibold text-muted-foreground">From</span>
            <Input
              type="date"
              value={fromInput}
              max={toInput}
              onChange={(e) => {
                setFromInput(e.target.value);
                applyDates(e.target.value, toInput);
              }}
            />
          </label>
          <label className="grid gap-1.5 md:w-40">
            <span className="text-xs font-semibold text-muted-foreground">To</span>
            <Input
              type="date"
              value={toInput}
              min={fromInput}
              onChange={(e) => {
                setToInput(e.target.value);
                applyDates(fromInput, e.target.value);
              }}
            />
          </label>
          </>
          )}
        </>
      )}
      {csm && (
        <label className="col-span-2 grid gap-1.5 md:col-span-1 md:w-52">
          <span className="text-xs font-semibold text-muted-foreground">Created by</span>
          <Select value={search.csm ? String(search.csm) : "all"} onValueChange={(v) => onSearch({ csm: v === "all" ? undefined : Number(v) })}>
            <SelectTrigger aria-label="Created by">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everyone</SelectItem>
              {(options.data?.csms ?? []).map((c) => (
                <SelectItem key={c.id} value={String(c.id)}>
                  {c.name}
                  {!c.active ? " (inactive)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      )}
      {client && (
        <label className="col-span-2 grid gap-1.5 md:col-span-1 md:w-56">
          <span className="text-xs font-semibold text-muted-foreground">Client</span>
          <Select value={search.client ?? "all"} onValueChange={(v) => onSearch({ client: v === "all" ? undefined : v })}>
            <SelectTrigger aria-label="Client">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Every client</SelectItem>
              {clients.map((c) => (
                <SelectItem key={c.name} value={c.name} title={c.name}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
      )}
    </>
  );
}
