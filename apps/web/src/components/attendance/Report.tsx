import { useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, CalendarOff, Download, FileSpreadsheet, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { downloadMachineMonth, downloadMonthAttendance, fetchAttendance, fetchAttendanceReport, type DayStatus, type MonthPerson, type ReportRow, type StaffPerson } from "@/api/attendance";
import { fetchCsmAttendance } from "@/api/csmRequests";
import { useTableTools } from "@/components/common/TableTools";
import { ViewTabs } from "@/components/common/ViewTabs";
import { CsmCalendar } from "@/components/csm/CsmCalendar";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { attendanceMonthOf, thisAttendanceMonth } from "@/lib/attendance-month";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import type { UserRole } from "@sb-oms/shared-types";
import { dayName, EntryDialog, hours, MonthCalendar, MonthPicker, MonthTotals } from "./Attendance";
import { DAY_KINDS, kindOf } from "./day-kinds";
import { dayWords, timesSaid } from "./DayParts";
import { AskOfficeLeave } from "./Requests";

/** "6:00 pm", with (+1) when it is on a later day than the row's own. */
export const clock = (iso: string | null | undefined, day: string) => {
  if (!iso) return "—";
  const at = new Date(iso);
  return `${format(at, "h:mm a")}${format(at, "yyyy-MM-dd") > day ? " (+1)" : ""}`;
};
const dayWord = ({ days, status }: ReportRow) => (days === 1 ? "Full" : days === 0.5 ? "Half" : days === null ? "At work" : status === "ABSENT" ? "Absent" : status === "DAY_OFF" ? "Day off" : "Overtime only");
const role = (r: { role: string }) => roleLabel(r.role as UserRole);
const otOut = (r: ReportRow, i: number) => (r.overtime[i] ? (r.overtime[i].out_at ? clock(r.overtime[i].out_at, r.day) : "No logout") : "—");
/** Two a day is the most now; a day typed in before then may hold more, joined here. */
const otIn = (r: ReportRow, i: number) => (r.overtime[i] ? clock(r.overtime[i].in_at, r.day) : "—");

const RULES = (
  <p className="text-xs text-muted-foreground">
    Office staff and CSMs: one minute after their time to begin is late. The first 3 late or early days of a month are free, and after them every third one, the 6th, 9th and 12th, is absent; one the Admin permitted is not counted. Under 5 hours, or leaving before 4 pm, is a half day. A first punch at 4 pm or later is a logout, and the login is missing. Field staff: a day under 8 hours is a half day, at most 10 duty hours a day are counted, and a late start is only shown. For everyone, a missing login or logout is a half day until it is corrected. Days before 2 January 2027 are by the old times, 9:30 am to 6:30 pm with 15 minutes of grace. Only approved overtime is counted here: at most 8 hours for each one, and 1 hour when its logout was missed.
  </p>
);

const MARK: Record<DayStatus, string> = { PRESENT: "P", HALF_DAY: "HD", ABSENT: "A", ON_LEAVE: "L", DAY_OFF: "", OVERTIME: "OT" };
const TOTALS: [string, (p: MonthPerson) => ReactNode, string?][] = [
  ["Days", (p) => p.days, "font-semibold"],
  ["Half days", (p) => p.half_days || "–"],
  ["Late or early", (p) => p.lates || "–"],
  ["Absent", (p) => p.absent || "–", "text-destructive"],
  ["Leave", (p) => p.leave || "–"],
  ["Hours", (p) => hours(p.minutes)],
  ["Overtime", (p) => (p.overtime_minutes ? hours(p.overtime_minutes) : "–")],
];

/**
 * The one monthly register (owner, 2027-01-01): a mark for every person and date, with the totals.
 * A person opens as their calendar. Two Excel files: everyone's register, and one person's dates.
 */
export function AttendanceReport({ who, at, onWho, canReview }: { /** The person's key. */ who: string; /** A day of the month to show first. */ at?: string; onWho: (key: string) => void; canReview: boolean }) {
  const [month, setMonth] = useState(() => (at ? attendanceMonthOf(at) : thisAttendanceMonth()));
  const [view, setView] = useState<"register" | "days">("register");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "report", month], queryFn: () => fetchAttendanceReport(month) });
  /** By key, as two people may share a name. */
  const people = new Map((data?.totals ?? []).map((p) => [p.key, p]));
  const picked = people.get(who);
  const label = (key: string) => { const p = people.get(key); return p ? `${p.name} (${p.emp_code})` : "Not on this month's list"; };
  const rows = data?.rows ?? [];
  const register = useTableTools(
    data?.totals,
    { Role: role, Office: (p) => p.office || "No office" },
    { label: "people", more: (p) => `${p.name} ${p.emp_code ?? ""}`, placeholder: "Search name or code" },
  );
  const t = useTableTools(
    rows,
    { Person: (r) => r.name, Role: role, Date: { date: (r) => r.day }, Day: dayWord, Late: (r) => ((r.late && r.late_permit === "GIVEN") || (r.early && r.early_permit === "GIVEN") ? "Permitted" : r.late || r.early ? "Late or left early" : "On time"), Overtime: (r) => (r.overtime_minutes ? "With overtime" : "No overtime") },
    { label: "days", more: (r) => `${people.get(r.key)?.emp_code ?? ""} ${r.day_off ?? ""}` },
  );

  const save = useMutation({
    mutationFn: (one?: StaffPerson | "machines") => (one === "machines" ? downloadMachineMonth(month) : downloadMonthAttendance(month, one)),
    onError: (err) => toast.error(friendlyError(err, "Could not make the Excel file")),
  });
  const icon = save.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Download className="mr-1.5 h-4 w-4" aria-hidden />;
  const dates = data?.totals[0]?.calendar ?? [];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <MonthPicker attendance month={month} onChange={setMonth} />
        <Combobox value={who} onChange={onWho} options={[...people.keys()]} labelOf={label} listOnly placeholder="All staff" emptyText="No one by that name" className="h-10 w-full sm:w-64" />
        {who ? <Button variant="ghost" onClick={() => onWho("")}>Show all staff</Button> : <ViewTabs label="How to show the month" views={[{ key: "register", label: "Register" }, { key: "days", label: "Day by day" }]} value={view} onChange={setView} />}
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          {who && (
            <Button disabled={!picked || save.isPending} onClick={() => save.mutate(picked)}>
              {icon} This employee
            </Button>
          )}
          {!who && <Button variant="outline" disabled={!people.size || save.isPending} onClick={() => save.mutate("machines")}>{icon} SmartOffice sheet</Button>}
          <Button variant={who ? "outline" : "default"} disabled={!people.size || save.isPending} onClick={() => save.mutate(undefined)}>
            {icon} {who ? "All employees" : "Excel"}
          </Button>
        </div>
      </div>
      {isLoading ? (
        <LoadingState label="Loading the month…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !data.totals.length ? (
        <EmptyState icon={FileSpreadsheet} title="Nobody this month" />
      ) : who ? (
        picked ? <PersonMonth key={`${who} ${month}`} person={picked} month={month} today={data.today} canReview={canReview} /> : <EmptyState icon={FileSpreadsheet} title="Nothing known about this person this month" />
      ) : view === "register" ? (
        <section aria-label="Register" className="grid gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">{register.bar}</div>
            <span className="flex items-center gap-1 text-sm text-muted-foreground">Role {register.filter("Role")}</span>
            <span className="flex items-center gap-1 text-sm text-muted-foreground">Office {register.filter("Office")}</span>
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {DAY_KINDS.filter((k) => MARK[k.status]).map((k) => <li key={k.status}><span className={cn("mr-1 rounded px-1 font-semibold", k.fill)}>{MARK[k.status]}</span>{k.label}</li>)}
            <li><span className="mr-1 inline-block h-2 w-2 rounded-full bg-orange-600" aria-hidden />Late or left early</li>
            <li>Empty: day off, or nothing known</li>
          </ul>
          <div className="surface-panel max-h-[75dvh] overflow-auto p-0">
            <table className="w-full border-separate border-spacing-0 text-sm">
              <thead>
                <tr className="[&>th]:sticky [&>th]:top-0 [&>th]:z-10 [&>th]:border-b [&>th]:bg-card [&>th]:px-1 [&>th]:py-2 [&>th]:font-medium [&>th]:text-muted-foreground">
                  <th scope="col" className="left-0 !z-20 min-w-28 !px-3 text-left sm:min-w-36">Name</th>
                  {dates.map(({ day, day_off }) => (
                    <th key={day} scope="col" title={day_off ?? undefined} className={cn("text-center text-xs tabular-nums", day_off && "text-brand-orange")}>
                      {Number(day.slice(8))}
                      <span className="block font-normal">{new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", timeZone: "UTC" })}</span>
                    </th>
                  ))}
                  {TOTALS.map(([head]) => <th key={head} scope="col" className="whitespace-nowrap !px-3 text-right">{head}</th>)}
                </tr>
              </thead>
              <tbody>
                {register.rows.map((p) => (
                  <tr key={p.key} {...rowOpen(() => onWho(p.key))} className={cn(ROW_CLASS, "hover:bg-muted/30 [&>*]:border-b")}>
                    <th scope="row" className="sticky left-0 z-[5] max-w-32 bg-card px-3 py-1.5 text-left font-normal sm:max-w-48">
                      <button type="button" className="block max-w-full truncate font-medium text-primary hover:underline" onClick={(e) => { e.stopPropagation(); onWho(p.key); }}>{p.name}</button>
                      <span className="block truncate text-xs text-muted-foreground">{[p.emp_code, role(p)].filter(Boolean).join(" · ")}</span>
                    </th>
                    {p.calendar.map((d) => (
                      <td key={d.day} className="px-0.5 py-1 text-center text-xs font-semibold" title={[d.status && kindOf(d.status).label, timesSaid(d), ...dayWords(d)].filter(Boolean).join(", ") || undefined}>
                        {d.status && MARK[d.status] && (
                          <span className={cn("relative inline-block min-w-7 rounded px-1 py-1", kindOf(d.status).fill)}>
                            {MARK[d.status]}
                            {(d.late || d.early) && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-orange-600 ring-1 ring-card" aria-label="late or left early" />}
                          </span>
                        )}
                      </td>
                    ))}
                    {TOTALS.map(([head, of, look]) => <td key={head} className={cn("whitespace-nowrap px-3 text-right tabular-nums", look)}>{of(p)}</td>)}
                  </tr>
                ))}
                {!register.rows.length && <tr><td colSpan={dates.length + TOTALS.length + 1} className="p-6 text-center text-muted-foreground">Nobody matches your search and filters.</td></tr>}
              </tbody>
            </table>
          </div>
          {RULES}
        </section>
      ) : (
        <div className="grid gap-6">
          <section aria-labelledby="report-days" className="grid gap-3">
            <h2 id="report-days" className="font-semibold">Day by day</h2>
            {t.bar}
            <div className="surface-panel overflow-x-auto p-0">
              <Table>
                <TableHeader>
                  <TableRow className="[&>th]:whitespace-nowrap">
                    <TableHead>Date {t.filter("Date")}</TableHead>
                    <TableHead>Person {t.filter("Person")}{t.filter("Role")}</TableHead>
                    <TableHead>In</TableHead>
                    <TableHead>Out</TableHead>
                    <TableHead>Day {t.filter("Day")}{t.filter("Late")}</TableHead>
                    <TableHead className="text-right">Hours</TableHead>
                    <TableHead>Overtime in</TableHead>
                    <TableHead>Overtime out</TableHead>
                    <TableHead className="text-right">Overtime {t.filter("Overtime")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {t.rows.map((r) => (
                    <TableRow key={`${r.key}-${r.day}`} className="[&>td]:whitespace-nowrap">
                      <TableCell>
                        {dayName(r.day)}
                        {r.day_off && <div className="text-xs text-brand-orange">{r.day_off}</div>}
                      </TableCell>
                      <TableCell>
                        <span className="font-medium">{r.name}</span>
                        <div className="text-xs text-muted-foreground">{[role(r), people.get(r.key)?.emp_code].filter(Boolean).join(" · ")}</div>
                      </TableCell>
                      <TableCell className="tabular-nums">{r.cut === "NO_IN" ? <span className="text-destructive">No punch in</span> : clock(r.in_at, r.day)}</TableCell>
                      <TableCell className="tabular-nums">{r.days === 0.5 && !r.out_at ? <span className="text-destructive">{r.source === "MACHINE" ? "No punch out" : "No logout"}</span> : clock(r.out_at, r.day)}</TableCell>
                      <TableCell>
                        <span className={r.days === 0.5 || r.status === "ABSENT" ? "font-medium text-destructive" : "font-medium"}>{dayWord(r)}</span>
                        {dayWords(r).map((w) => <div key={w} className="text-xs text-orange-700 dark:text-orange-400">{w}</div>)}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{r.minutes ? hours(r.minutes) : "—"}</TableCell>
                      <TableCell className="tabular-nums">{r.overtime.length ? r.overtime.map((_, i) => <div key={i}>{otIn(r, i)}</div>) : "—"}</TableCell>
                      <TableCell className="tabular-nums">{r.overtime.length ? r.overtime.map((_, i) => <div key={i}>{otOut(r, i)}</div>) : "—"}</TableCell>
                      <TableCell className="text-right font-semibold tabular-nums">{r.overtime_minutes ? hours(r.overtime_minutes) : "—"}</TableCell>
                    </TableRow>
                  ))}
                  {!t.rows.length && (
                    <TableRow><TableCell colSpan={9} className="p-6 text-center text-muted-foreground">{rows.length ? "Nothing matches your search and filters." : "No punches or logins this month."}</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </div>
            {RULES}
          </section>
        </div>
      )}
    </>
  );
}

/** One person's calendar. A CSM's also has the visits, the no-uniform days and who covers. */
function PersonMonth({ person: p, month, today, canReview }: { person: MonthPerson; month: string; today: string; canReview: boolean }) {
  const csm = p.role === "CSM";
  const [day, setDay] = useState<string | null>(null);
  const [leave, setLeave] = useState(false);
  const signedIn = useAuth().user?.role;
  // Field staff and CSMs ask for leave on their own page.
  const mayLeave = (signedIn === "ADMIN" || signedIn === "COST_CONTROL_MANAGER") && !csm && !["PASTER", "HELPER", "DRIVER"].includes(p.role);
  const visits = useQuery({ queryKey: ["csm-attendance", month], queryFn: () => fetchCsmAttendance(month), enabled: csm });
  const logins = useQuery({ queryKey: ["attendance", "all", month], queryFn: () => fetchAttendance(month), enabled: !csm && !!p.user_id });
  const own = visits.data?.people.find((x) => x.user_id === p.user_id);
  const entries = (logins.data?.entries ?? []).filter((e) => e.user_id === p.user_id).reverse();
  const shown = p.calendar.find((d) => d.day === day);
  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        <h2 className="text-lg font-bold">{p.name}</h2>
        <MonthTotals entries={[]} days={p.calendar} />
        {mayLeave && <Button size="sm" variant="outline" onClick={() => setLeave(true)}><CalendarOff aria-hidden /> {signedIn === "ADMIN" ? "Enter leave" : "Ask for leave"}</Button>}
      </div>
      {csm && visits.data && visits.data.no_office.length > 0 && (
        <p role="status" className="flex items-start gap-2 rounded-xl border border-orange-500/40 bg-orange-500/10 px-4 py-2.5 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" aria-hidden />
          The office location of {visits.data.no_office.join(", ")} is not set, so logins away from it are not marked. The Super Admin sets it in Master Library, Branches.
        </p>
      )}
      {csm && own ? (
        <CsmCalendar today={today} days={own.calendar} name={p.name} who={p} dailyLogin={visits.data!.daily_login} />
      ) : csm && visits.isLoading ? (
        <LoadingState label="Loading the calendar…" />
      ) : (
        <MonthCalendar today={today} entries={entries} days={p.calendar} onOpen={(d) => setDay(d.day)} />
      )}
      {leave && <AskOfficeLeave who={p} name={p.name} onClose={() => setLeave(false)} />}
      <EntryDialog shown={shown ? { name: p.name, who: p, day: shown, entries: entries.filter((e) => e.day === shown.day) } : null} canReview={canReview} onClose={() => setDay(null)} />
    </section>
  );
}
