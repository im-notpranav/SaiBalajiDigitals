import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Download, FileSpreadsheet } from "lucide-react";
import { toast } from "sonner";
import { fetchAttendanceReport, type ReportRow } from "@/api/attendance";
import { useTableTools } from "@/components/common/TableTools";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { roleLabel } from "@/lib/constants";
import { exportSheets } from "@/lib/export-rows";
import type { UserRole } from "@sb-oms/shared-types";
import { MonthPicker, dayName, hours, thisMonth } from "./Attendance";

/** "6:00 pm", with (+1) when it is on a later day than the row's own. */
export const clock = (iso: string | null | undefined, day: string) => {
  if (!iso) return "—";
  const at = new Date(iso);
  return `${format(at, "h:mm a")}${format(at, "yyyy-MM-dd") > day ? " (+1)" : ""}`;
};
const dayWord = (days: number | null) => (days === 1 ? "Full" : days === 0.5 ? "Half" : days === null ? "Logged in" : "Overtime only");
const decimal = (min: number) => Math.round((min / 60) * 100) / 100;
const role = (r: { role: string }) => roleLabel(r.role as UserRole);
const otOut = (r: ReportRow, i: number) => (r.overtime[i] ? (r.overtime[i].out_at ? clock(r.overtime[i].out_at, r.day) : "No logout") : "—");
/** Two a day is the most now; a day typed in before then may hold more, joined here. */
const otIn = (r: ReportRow, i: number) => (r.overtime[i] ? clock(r.overtime[i].in_at, r.day) : "—");

/**
 * The month's attendance and approved overtime, one row per person per date, with each person's
 * totals (owner, 2026-12-27). The Excel file has the same two lists as two sheets.
 */
export function AttendanceReport() {
  const [month, setMonth] = useState(thisMonth);
  const [who, setWho] = useState("");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "report", month], queryFn: () => fetchAttendanceReport(month) });
  const names = [...new Set((data?.totals ?? []).map((t) => t.name))];
  const mine = <T extends { name: string }>(rows: T[] | undefined) => (rows ?? []).filter((r) => !who || r.name === who);
  const rows = mine(data?.rows);
  const totals = mine(data?.totals);
  const t = useTableTools(
    rows,
    { Person: (r) => r.name, Role: role, Date: { date: (r) => r.day }, Day: (r) => dayWord(r.days), Overtime: (r) => (r.overtime_minutes ? "With overtime" : "No overtime") },
    { label: "days", more: (r) => r.day_off ?? "" },
  );

  const save = () => {
    const most = Math.max(1, ...rows.map((r) => r.overtime.length));
    return exportSheets(`attendance-report-${month}${who ? `-${who}` : ""}.xlsx`, {
      "Day by day": rows.map((r) => ({
        Person: r.name,
        Role: role(r),
        Date: r.day,
        "Day off": r.day_off ?? "",
        Login: clock(r.in_at, r.day),
        Logout: r.in_at && !r.out_at ? "No logout" : clock(r.out_at, r.day),
        Day: dayWord(r.days),
        Hours: decimal(r.minutes),
        ...Object.fromEntries(
          Array.from({ length: most }, (_, i) => [
            [`Overtime ${i + 1} in`, otIn(r, i)],
            [`Overtime ${i + 1} out`, otOut(r, i)],
            [`Overtime ${i + 1} hours`, r.overtime[i] ? decimal(r.overtime[i].minutes) : null],
          ]).flat(),
        ),
        "Overtime hours": decimal(r.overtime_minutes),
      })),
      "Totals per person": totals.map((p) => ({
        Person: p.name,
        Role: role(p),
        "Full days": p.full_days,
        "Half days": p.half_days,
        "Days in all": p.days,
        "Duty hours": decimal(p.minutes),
        Overtimes: p.overtimes,
        "Overtime hours": decimal(p.overtime_minutes),
      })),
    });
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <MonthPicker month={month} onChange={setMonth} />
        <Combobox value={who} onChange={setWho} options={names} placeholder="All staff" emptyText="No one by that name" className="h-10 w-full sm:w-64" />
        {who && <Button variant="ghost" onClick={() => setWho("")}>Show all staff</Button>}
        <Button className="sm:ml-auto" disabled={!rows.length} onClick={() => save().catch(() => toast.error("Could not make the Excel file"))}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden /> Excel
        </Button>
      </div>
      {isLoading ? (
        <LoadingState label="Loading the report…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !rows.length ? (
        <EmptyState icon={FileSpreadsheet} title="Nothing recorded this month" />
      ) : (
        <div className="grid gap-6">
          <section aria-labelledby="report-totals">
            <h2 id="report-totals" className="mb-2 font-semibold">Totals per person</h2>
            <div className="surface-panel overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead>
                    {["Full days", "Half days", "Days in all", "Duty hours", "Overtimes", "Overtime hours"].map((h) => (
                      <TableHead key={h} className="whitespace-nowrap text-right">{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {totals.map((p) => (
                    <TableRow key={p.user_id}>
                      <TableCell>
                        <button type="button" className="font-medium text-primary hover:underline" onClick={() => setWho(p.name)}>{p.name}</button>
                        <div className="text-xs text-muted-foreground">{role(p)}</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{p.full_days}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.half_days}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{p.days}</TableCell>
                      <TableCell className="text-right tabular-nums">{hours(p.minutes)}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.overtimes}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums text-brand-orange">{hours(p.overtime_minutes)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </section>
          <section aria-labelledby="report-days" className="grid gap-3">
            <h2 id="report-days" className="font-semibold">Day by day</h2>
            {t.bar}
            <div className="surface-panel overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow className="[&>th]:whitespace-nowrap">
                    <TableHead>Date {t.filter("Date")}</TableHead>
                    <TableHead>Person {t.filter("Person")}{t.filter("Role")}</TableHead>
                    <TableHead>Login</TableHead>
                    <TableHead>Logout</TableHead>
                    <TableHead>Day {t.filter("Day")}</TableHead>
                    <TableHead className="text-right">Hours</TableHead>
                    <TableHead>Overtime in</TableHead>
                    <TableHead>Overtime out</TableHead>
                    <TableHead className="text-right">Overtime {t.filter("Overtime")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {t.rows.map((r) => (
                    <TableRow key={`${r.user_id}-${r.day}`} className="[&>td]:whitespace-nowrap">
                      <TableCell>
                        {dayName(r.day)}
                        {r.day_off && <div className="text-xs text-brand-orange">{r.day_off}</div>}
                      </TableCell>
                      <TableCell>
                        <span className="font-medium">{r.name}</span>
                        <div className="text-xs text-muted-foreground">{role(r)}</div>
                      </TableCell>
                      <TableCell className="tabular-nums">{clock(r.in_at, r.day)}</TableCell>
                      <TableCell className="tabular-nums">{r.days === 0.5 && !r.out_at ? <span className="text-destructive">No logout</span> : clock(r.out_at, r.day)}</TableCell>
                      <TableCell className={r.days === 0.5 ? "font-medium text-destructive" : "font-medium"}>{dayWord(r.days)}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.minutes ? hours(r.minutes) : "—"}</TableCell>
                      <TableCell className="tabular-nums">{r.overtime.length ? r.overtime.map((_, i) => <div key={i}>{otIn(r, i)}</div>) : "—"}</TableCell>
                      <TableCell className="tabular-nums">{r.overtime.length ? r.overtime.map((_, i) => <div key={i}>{otOut(r, i)}</div>) : "—"}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{r.overtime_minutes ? hours(r.overtime_minutes) : "—"}</TableCell>
                    </TableRow>
                  ))}
                  {!t.rows.length && (
                    <TableRow><TableCell colSpan={9} className="p-6 text-center text-muted-foreground">Nothing matches your search and filters.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            <p className="text-xs text-muted-foreground">
              A missed logout is a half day until the logout time is entered. Only approved overtime is counted here: at most 8 hours for each one, and 1 hour when its logout was missed.
            </p>
          </section>
        </div>
      )}
    </>
  );
}
