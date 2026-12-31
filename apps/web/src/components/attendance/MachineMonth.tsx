import { useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { Download, FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { downloadMachineMonth, fetchMachineMonth, type MachineMark, type MachineMonthPerson } from "@/api/attendance";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { MonthPicker, thisMonth } from "./Attendance";

const ALL = "all";
const MARKS: Record<MachineMark, { means: string; look: string }> = {
  P: { means: "Present", look: "bg-success/15 text-success" },
  A: { means: "Absent", look: "bg-destructive/15 text-destructive" },
  L: { means: "On leave", look: "bg-brand-orange/15 text-brand-orange" },
  WO: { means: "Sunday", look: "text-muted-foreground" },
  H: { means: "Holiday", look: "text-muted-foreground" },
  WOP: { means: "Worked on a Sunday", look: "bg-info/15 text-info" },
  HP: { means: "Worked on a holiday", look: "bg-info/15 text-info" },
};
const nameOf = (p: MachineMonthPerson) => p.name ?? `Unknown number ${p.number}`;
const TOTALS = [["Present", "present"], ["Absent", "absent"], ["On leave", "leave"], ["Days off", "day_off"]] as const;

/** Everyone's month from the machines, a mark for each day (owner, 2026-12-31), and the same as Excel. */
export function MachineMonth() {
  const [month, setMonth] = useState(thisMonth);
  const [office, setOffice] = useState(ALL);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "machine", "month", month], queryFn: () => fetchMachineMonth(month), placeholderData: keepPreviousData });
  const offices = [...new Set([...(data?.rows ?? []), ...(data?.missing ?? [])].map((p) => p.office))].filter(Boolean).sort();
  // Another month may not have the office that was picked.
  const at = offices.includes(office) ? office : ALL;
  const here = <T extends MachineMonthPerson>(all: T[]) => (at === ALL ? all : all.filter((p) => p.office === at));
  const save = useMutation({
    mutationFn: () => downloadMachineMonth(month, at === ALL ? undefined : at),
    onError: (err) => toast.error(friendlyError(err, "Could not make the Excel file")),
  });
  const rows = here(data?.rows ?? []);
  const missing = here(data?.missing ?? []);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <MonthPicker month={month} onChange={setMonth} />
        {offices.length > 1 && (
          <Select value={at} onValueChange={setOffice}>
            <SelectTrigger aria-label="Office" className="h-10 w-48"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All offices</SelectItem>
              {offices.map((o) => <SelectItem key={o} value={o}>{o}</SelectItem>)}
            </SelectContent>
          </Select>
        )}
        <Button className="sm:ml-auto" disabled={!rows.length || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Download className="mr-1.5 h-4 w-4" aria-hidden />} Excel
        </Button>
      </div>
      {isLoading ? (
        <LoadingState label="Loading the month…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <div className="space-y-6">
          {!rows.length ? (
            <EmptyState icon={FileSpreadsheet} title="Nobody punched this month" />
          ) : (
            <section aria-label="Month">
              <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {Object.entries(MARKS).map(([m, { means, look }]) => <li key={m}><span className={cn("mr-1 rounded px-1 font-semibold", look)}>{m}</span>{means}</li>)}
                <li>Empty: nothing known</li>
                <li><span className="font-semibold underline decoration-dotted underline-offset-2">P</span> Only one punch</li>
              </ul>
              <div className="surface-panel max-h-[75dvh] overflow-auto p-0">
                <table className="w-full border-separate border-spacing-0 text-sm">
                  <thead>
                    <tr className="[&>th]:sticky [&>th]:top-0 [&>th]:z-10 [&>th]:border-b [&>th]:bg-card [&>th]:px-1.5 [&>th]:py-2 [&>th]:font-medium [&>th]:text-muted-foreground">
                      <th scope="col" className="left-0 !z-20 min-w-28 !px-3 sm:min-w-36 text-left">Name</th>
                      {data.days.map(({ day, off }) => (
                        <th key={day} scope="col" title={off ?? undefined} className={cn("text-center text-xs tabular-nums", off && "text-brand-orange")}>
                          {Number(day.slice(8))}
                          <span className="block font-normal">{new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" })}</span>
                        </th>
                      ))}
                      {TOTALS.map(([label]) => <th key={label} scope="col" className="whitespace-nowrap !px-3 text-right">{label}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.key} className="[&>*]:border-b">
                        <th scope="row" className="sticky left-0 z-[5] max-w-32 bg-card sm:max-w-48 px-3 py-1.5 text-left font-normal">
                          <span className={cn("block truncate font-medium", !r.name && "text-brand-orange")}>{nameOf(r)}</span>
                          <span className="block truncate text-xs text-muted-foreground">{[r.code, r.job, at === ALL && r.office].filter(Boolean).join(" · ")}</span>
                        </th>
                        {r.marks.map((m, i) => {
                          const single = r.one_punch.includes(i);
                          return (
                            <td key={i} className="px-0.5 py-1 text-center text-xs font-semibold" title={m ? `${MARKS[m].means}${single ? ", only one punch" : ""}` : undefined}>
                              {m && <span className={cn("inline-block min-w-7 rounded px-1 py-1", MARKS[m].look, single && "underline decoration-dotted underline-offset-2")}>{m}</span>}
                            </td>
                          );
                        })}
                        {TOTALS.map(([label, key]) => <td key={label} className={cn("px-3 text-right tabular-nums", key === "present" && "font-semibold", key === "absent" && r.absent > 0 && "font-semibold text-destructive")}>{r[key]}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          {missing.length > 0 && (
            <details className="surface-panel p-4">
              <summary className="cursor-pointer text-sm font-semibold">No punch and no app login this month ({missing.length})</summary>
              <ul className="mt-3 grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {missing.map((p) => <li key={p.key}><span className="font-medium">{nameOf(p)}</span> <span className="text-muted-foreground">{[p.code, p.job].filter(Boolean).join(" · ")}</span></li>)}
              </ul>
            </details>
          )}
        </div>
      )}
    </>
  );
}
