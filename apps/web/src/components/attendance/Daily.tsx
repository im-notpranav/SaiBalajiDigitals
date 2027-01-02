import { useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { CalendarRange, Download, FileText, Loader2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { todayIST } from "@/api/allocation";
import { ATTENDANCE_GROUPS, downloadDailyAttendance, downloadDayReport, fetchAttendance, fetchDailyAttendance, type AttendanceGroup, type DailyReport, type DailyRow, type DayStatus } from "@/api/attendance";
import { ViewTabs } from "@/components/common/ViewTabs";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { rowOpen } from "@/hooks/useRowLink";
import { attendanceMonthOf } from "@/lib/attendance-month";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import type { UserRole } from "@sb-oms/shared-types";
import { dayName, EntryDialog, hours } from "./Attendance";
import { dayWords } from "./DayParts";
import { DayPicker } from "./DayPicker";
import { DayReport, inBlock } from "./DayReport";
import { clock } from "./Report";

const STATUS: Record<DayStatus, { label: string; className: string }> = {
  PRESENT: { label: "Present", className: "text-success" },
  HALF_DAY: { label: "Half day", className: "text-brand-orange" },
  ABSENT: { label: "Absent", className: "text-destructive" },
  ON_LEAVE: { label: "On leave", className: "text-info" },
  DAY_OFF: { label: "Day off", className: "text-muted-foreground" },
  OVERTIME: { label: "Overtime", className: "text-info" },
};

const VIEWS = [{ key: "all", label: "Everyone" }, { key: "PRESENT", label: "Present" }, { key: "ABSENT", label: "Absent" }, { key: "LATE", label: "Late" }, { key: "leave", label: "On leave" }, { key: "NO_IN", label: "Login Missing" }, { key: "NO_OUT", label: "Logout Missing" }] as const;
type View = (typeof VIEWS)[number]["key"];
type Group = "all" | AttendanceGroup;
const GROUPS = Object.entries(ATTENDANCE_GROUPS) as [AttendanceGroup, string][];

const rowsOf = (d: DailyReport, view: View, group: AttendanceGroup | null): DailyRow[] =>
  view === "all" || view === "leave" ? d.rows.filter((r) => (!group || r.group === group) && (view === "all" || r.status === "ON_LEAVE")) : inBlock(d, view, group);

/**
 * Everyone on one day, today to begin with, by group: one line for each person, with what is wrong
 * in words (owner, 2027-01-01 and 2027-01-02). The day's report in five blocks is behind its button,
 * and there are two more Excel files: the absent list, and everyone with overtime and the counts.
 * A line opens the day, with the photos of a login on the phone.
 */
export function DailyAttendance({ at, canReview, onPerson }: { /** The day to show first; today without it. */ at?: string; canReview: boolean; onPerson: (key: string, day: string) => void }) {
  const [day, setDay] = useState(() => at ?? todayIST());
  const [view, setView] = useState<View>("all");
  const [group, setGroup] = useState<Group>("all");
  const [report, setReport] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const today = todayIST();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "daily", day], queryFn: () => fetchDailyAttendance(day), placeholderData: keepPreviousData, refetchInterval: day === today ? 60_000 : false });
  const onError = (err: unknown) => toast.error(friendlyError(err, "Could not make the Excel file"));
  const absentList = useMutation({ mutationFn: () => downloadDailyAttendance(day), onError });
  const dayReport = useMutation({ mutationFn: () => downloadDayReport(day), onError });
  const only = group === "all" ? null : group;
  const rows = data ? rowsOf(data, view, only) : [];
  const counts = data && (Object.fromEntries(VIEWS.map((v) => [v.key, rowsOf(data, v.key, only).length])) as Record<View, number>);
  const sizes = data && ({ all: data.rows.length, ...Object.fromEntries(GROUPS.map(([key]) => [key, data.rows.filter((r) => r.group === key).length])) } as Record<Group, number>);
  const shown = rows.find((r) => r.key === open);
  /** Of the day that is not over yet. Who has no logout may be of the working day before. */
  const notOver = (r: DailyRow) => r.day === data?.today;
  // The photos are with the logins of the month.
  const month = attendanceMonthOf(shown?.day ?? data?.day ?? day);
  const logins = useQuery({ queryKey: ["attendance", "all", month], queryFn: () => fetchAttendance(month), enabled: shown?.source === "PHONE" || shown?.source === "BOTH" });
  const listDay = data && (view === "NO_OUT" ? data.no_out.day : data.day);

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <DayPicker day={day} onChange={setDay} />
        <Button variant={report ? "default" : "outline"} aria-pressed={report} onClick={() => setReport(!report)}><FileText aria-hidden /> Daily report{data && !data.shared && data.day === today && !data.day_off && <span className="ml-1 rounded-full bg-orange-600 px-1.5 text-[11px] text-white">Not shared</span>}</Button>
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" disabled={!data || absentList.isPending} onClick={() => absentList.mutate()}>
            {absentList.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} Absent list
          </Button>
          <Button variant="outline" disabled={!data || dayReport.isPending} onClick={() => dayReport.mutate()}>
            {dayReport.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />} All staff
          </Button>
        </div>
      </div>
      <div className="mb-4 grid justify-items-start gap-2">
        <ViewTabs label="Group" views={[{ key: "all", label: "All" }, ...GROUPS.map(([key, label]) => ({ key, label }))]} counts={sizes} value={group} onChange={setGroup} />
        {!report && <ViewTabs label="Who to show" views={[...VIEWS]} counts={counts} value={view} onChange={setView} />}
      </div>
      {data?.day === today && !data.day_off && (
        <p className="mb-3 text-sm text-muted-foreground">Today is not over. Anyone without a punch or a login so far shows as not in yet. Logout missing is about {dayName(data.no_out.day)}.</p>
      )}
      {isLoading ? (
        <LoadingState label="Loading the day…" />
      ) : !data || !listDay ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : report ? (
        <DayReport data={data} group={only} />
      ) : !rows.length ? (
        <EmptyState icon={UserCheck} title={view === "all" && !only ? (data.day_off ? `Day off (${data.day_off})` : "Nothing known about this day") : "Nobody here"} />
      ) : (
        <section aria-labelledby="daily-list" className="grid gap-4">
          <h2 id="daily-list" className="font-semibold">
            {dayName(listDay)}
            {data.day_off && listDay === data.day && <span className="ml-2 text-sm font-medium text-brand-orange">{data.day_off}</span>}
          </h2>
          {GROUPS.map(([key, label]) => ({ key, label, list: rows.filter((r) => r.group === key) })).filter((g) => g.list.length).map((g) => (
            <section key={g.key} aria-labelledby={`group-${g.key}`} className="surface-panel overflow-hidden p-0">
              <h3 id={`group-${g.key}`} className="border-b bg-primary/10 px-3 py-2 text-sm font-semibold text-primary">{g.label} <span className="tabular-nums">({g.list.length})</span></h3>
              <ul className="divide-y text-sm">
                {g.list.map((r) => {
                  const words = dayWords(r);
                  const { className, ...opens } = rowOpen(() => setOpen(r.key));
                  return (
                    <li key={r.key} data-row="" {...opens} className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 px-3 py-2 hover:bg-muted/40 sm:grid-cols-[minmax(0,2fr)_6rem_12rem_minmax(0,3fr)_5rem]", className)}>
                      <span className="min-w-0 truncate"><span className="font-medium">{r.name}</span> <span className="text-xs text-muted-foreground">{[r.emp_code, roleLabel(r.role as UserRole)].filter(Boolean).join(" · ")}</span></span>
                      <span className={cn("whitespace-nowrap text-right font-medium sm:text-left", STATUS[r.status].className)}>{r.status === "ABSENT" && notOver(r) && !r.in_at ? "Not in yet" : STATUS[r.status].label}</span>
                      <span className="whitespace-nowrap tabular-nums text-muted-foreground">{r.in_at || r.out_at ? `${r.cut === "NO_IN" ? "No login" : clock(r.in_at, r.day)} to ${r.out_at ? clock(r.out_at, r.day) : r.cut === "ONE_PUNCH" ? "no logout" : "now"}` : ""}</span>
                      <span className="col-span-2 min-w-0 font-medium text-orange-700 dark:text-orange-400 sm:col-span-1">{words.join(". ")}</span>
                      <span className="hidden text-right tabular-nums sm:block">{r.minutes ? hours(r.minutes) : ""}{r.overtime_minutes > 0 && <span className="block text-xs text-info">OT {hours(r.overtime_minutes)}</span>}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </section>
      )}
      <EntryDialog
        shown={shown ? { name: shown.name, who: shown, day: notOver(shown) && shown.status === "ABSENT" && !shown.in_at ? { ...shown, status: null } : shown, entries: (logins.data?.entries ?? []).filter((e) => e.user_id === shown.user_id && e.day === shown.day) } : null}
        canReview={canReview}
        footer={shown && <Button variant="ghost" className="justify-self-start" onClick={() => onPerson(shown.key, shown.day)}><CalendarRange aria-hidden /> Show the whole month</Button>}
        onClose={() => setOpen(null)}
      />
    </>
  );
}
