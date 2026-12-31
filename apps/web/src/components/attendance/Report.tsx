import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Download, FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { downloadMonthAttendance, fetchAttendanceReport, type ReportRow } from "@/api/attendance";
import { useTableTools } from "@/components/common/TableTools";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import type { UserRole } from "@sb-oms/shared-types";
import { MonthPicker, dayName, hours, thisMonth } from "./Attendance";

/** "6:00 pm", with (+1) when it is on a later day than the row's own. */
export const clock = (iso: string | null | undefined, day: string) => {
  if (!iso) return "—";
  const at = new Date(iso);
  return `${format(at, "h:mm a")}${format(at, "yyyy-MM-dd") > day ? " (+1)" : ""}`;
};
const dayWord = (days: number | null) => (days === 1 ? "Full" : days === 0.5 ? "Half" : days === null ? "Logged in" : "Overtime only");
const role = (r: { role: string }) => roleLabel(r.role as UserRole);
const otOut = (r: ReportRow, i: number) => (r.overtime[i] ? (r.overtime[i].out_at ? clock(r.overtime[i].out_at, r.day) : "No logout") : "—");
/** Two a day is the most now; a day typed in before then may hold more, joined here. */
const otIn = (r: ReportRow, i: number) => (r.overtime[i] ? clock(r.overtime[i].in_at, r.day) : "—");

/**
 * The month's attendance and approved overtime, one row per person per date, with each person's
 * totals (owner, 2026-12-27). Two Excel files (2026-12-28): everyone's register, with a column for each
 * date, and every date of the one person picked.
 */
export function AttendanceReport() {
  const [month, setMonth] = useState(thisMonth);
  const [who, setWho] = useState("");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "report", month], queryFn: () => fetchAttendanceReport(month) });
  /** By id, as two people may share a name. */
  const people = new Map((data?.totals ?? []).map((p) => [String(p.user_id), `${p.name} (${p.emp_code})`]));
  const mine = <T extends { user_id: number }>(rows: T[] | undefined) => (rows ?? []).filter((r) => !who || String(r.user_id) === who);
  const codes = new Map((data?.totals ?? []).map((p) => [p.user_id, p.emp_code]));
  const rows = mine(data?.rows);
  const totals = mine(data?.totals);
  const t = useTableTools(
    rows,
    { Person: (r) => r.name, Role: role, Date: { date: (r) => r.day }, Day: (r) => dayWord(r.days), Overtime: (r) => (r.overtime_minutes ? "With overtime" : "No overtime") },
    { label: "days", more: (r) => `${codes.get(r.user_id) ?? ""} ${r.day_off ?? ""}` },
  );

  const save = useMutation({
    mutationFn: (userId?: number) => downloadMonthAttendance(month, userId),
    onError: (err) => toast.error(friendlyError(err, "Could not make the Excel file")),
  });
  const icon = save.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Download className="mr-1.5 h-4 w-4" aria-hidden />;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <MonthPicker month={month} onChange={setMonth} />
        <Combobox value={who} onChange={setWho} options={[...people.keys()]} labelOf={(id) => people.get(id) ?? "Not on this month's list"} listOnly placeholder="All staff" emptyText="No one by that name" className="h-10 w-full sm:w-64" />
        {who && <Button variant="ghost" onClick={() => setWho("")}>Show all staff</Button>}
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {who && (
            <Button disabled={!people.has(who) || save.isPending} onClick={() => save.mutate(Number(who))}>
              {icon} This employee
            </Button>
          )}
          <Button variant={who ? "outline" : "default"} disabled={!people.size || save.isPending} onClick={() => save.mutate(undefined)}>
            {icon} All employees
          </Button>
        </div>
      </div>
      {isLoading ? (
        <LoadingState label="Loading the report…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !totals.length ? (
        <EmptyState icon={FileSpreadsheet} title="No field staff this month" />
      ) : (
        <div className="grid gap-6">
          <section aria-labelledby="report-totals">
            <h2 id="report-totals" className="mb-2 font-semibold">Totals per person</h2>
            <div className="surface-panel overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead>
                    {["Full days", "Half days", "Days in all", "Absent", "On leave", "Duty hours", "Overtimes", "Overtime hours"].map((h) => (
                      <TableHead key={h} className="whitespace-nowrap text-right">{h}</TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {totals.map((p) => (
                    <TableRow key={p.user_id}>
                      <TableCell>
                        <button type="button" className="font-medium text-primary hover:underline" onClick={() => setWho(String(p.user_id))}>{p.name}</button>
                        <div className="text-xs text-muted-foreground">{role(p)}</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{p.full_days}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.half_days}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{p.days}</TableCell>
                      <TableCell className={`text-right tabular-nums ${p.absent ? "font-semibold text-destructive" : ""}`}>{p.absent}</TableCell>
                      <TableCell className="text-right tabular-nums">{p.leave}</TableCell>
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
                        <div className="text-xs text-muted-foreground">{[role(r), codes.get(r.user_id)].filter(Boolean).join(" · ")}</div>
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
                    <TableRow><TableCell colSpan={9} className="p-6 text-center text-muted-foreground">{rows.length ? "Nothing matches your search and filters." : "No logins this month."}</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            <p className="text-xs text-muted-foreground">
              A day under 8 hours is a half day, and at most 10 duty hours a day are counted. A missed logout is a half day until the logout time is entered. Only approved overtime is counted here: at most 8 hours for each one, and 1 hour when its logout was missed.
            </p>
          </section>
        </div>
      )}
    </>
  );
}
