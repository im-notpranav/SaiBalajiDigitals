import { useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { CalendarRange, Download, Loader2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { todayIST } from "@/api/allocation";
import { downloadDailyAttendance, downloadDayReport, fetchAttendance, fetchDailyAttendance, type DailyRow, type DayStatus } from "@/api/attendance";
import { ViewTabs } from "@/components/common/ViewTabs";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { attendanceMonthOf } from "@/lib/attendance-month";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import type { UserRole } from "@sb-oms/shared-types";
import { dayName, EntryDialog, hours } from "./Attendance";
import { dayWords } from "./DayParts";
import { DayPicker } from "./DayPicker";
import { clock } from "./Report";

const STATUS: Record<DayStatus, { label: string; className: string }> = {
  PRESENT: { label: "Present", className: "text-success" },
  HALF_DAY: { label: "Half day", className: "text-brand-orange" },
  ABSENT: { label: "Absent", className: "text-destructive" },
  ON_LEAVE: { label: "On leave", className: "text-info" },
  DAY_OFF: { label: "Day off", className: "text-muted-foreground" },
  OVERTIME: { label: "Overtime", className: "text-info" },
};

const FROM = { MACHINE: "Office machine", PHONE: "Phone", BOTH: "Machine and phone", REQUEST: "Admin's correction" } as const;
const VIEWS = [{ key: "all", label: "Everyone" }, { key: "here", label: "Came" }, { key: "late", label: "Late" }, { key: "away", label: "Absent" }, { key: "leave", label: "On leave" }] as const;
type View = (typeof VIEWS)[number]["key"];
const IS: Record<View, (r: DailyRow) => boolean> = { all: () => true, here: (r) => !!r.in_at, late: (r) => r.late, away: (r) => r.status === "ABSENT", leave: (r) => r.status === "ON_LEAVE" };

/**
 * Everyone on one day, today to begin with: in, out, late, and where the times came from (owner,
 * 2027-01-01). Two Excel files: the absent list, and the day report with overtime and the counts.
 * A row opens the day, with the photos of a login on the phone.
 */
export function DailyAttendance({ at, canReview, onPerson }: { /** The day to show first; today without it. */ at?: string; canReview: boolean; onPerson: (key: string, day: string) => void }) {
  const [day, setDay] = useState(() => at ?? todayIST());
  const [view, setView] = useState<View>("all");
  const [open, setOpen] = useState<string | null>(null);
  const today = todayIST();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "daily", day], queryFn: () => fetchDailyAttendance(day), placeholderData: keepPreviousData, refetchInterval: day === today ? 60_000 : false });
  const onError = (err: unknown) => toast.error(friendlyError(err, "Could not make the Excel file"));
  const absentList = useMutation({ mutationFn: () => downloadDailyAttendance(day), onError });
  const dayReport = useMutation({ mutationFn: () => downloadDayReport(day), onError });
  const all = data?.rows ?? [];
  const rows = all.filter(IS[view]);
  const counts = Object.fromEntries(VIEWS.map((v) => [v.key, all.filter(IS[v.key]).length])) as Record<View, number>;
  const shown = all.find((r) => r.key === open);
  const notOver = data?.day === today;
  // The photos are with the logins of the month.
  const month = attendanceMonthOf(data?.day ?? day);
  const logins = useQuery({ queryKey: ["attendance", "all", month], queryFn: () => fetchAttendance(month), enabled: shown?.source === "PHONE" || shown?.source === "BOTH" });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <DayPicker day={day} onChange={setDay} />
        <ViewTabs label="Who to show" views={[...VIEWS]} counts={counts} value={view} onChange={setView} />
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" disabled={!data || absentList.isPending} onClick={() => absentList.mutate()}>
            {absentList.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Download className="mr-1.5 h-4 w-4" aria-hidden />} Absent list
          </Button>
          <Button disabled={!data || dayReport.isPending} onClick={() => dayReport.mutate()}>
            {dayReport.isPending ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Download className="mr-1.5 h-4 w-4" aria-hidden />} Day report, all staff
          </Button>
        </div>
      </div>
      {data?.day === today && !data.day_off && (
        <p className="mb-3 text-sm text-muted-foreground">Today is not over. Anyone without a punch or a login so far shows as not in yet.</p>
      )}
      {isLoading ? (
        <LoadingState label="Loading the day…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !rows.length ? (
        <EmptyState icon={UserCheck} title={view === "all" ? (data.day_off ? `Day off (${data.day_off})` : "Nothing known about this day") : "Nobody here"} />
      ) : (
        <section aria-labelledby="daily-list">
          <h2 id="daily-list" className="mb-2 font-semibold">
            {dayName(data.day)}
            {data.day_off && <span className="ml-2 text-sm font-medium text-brand-orange">{data.day_off}</span>}
          </h2>
          <div className="surface-panel overflow-x-auto p-0">
            <Table>
              <TableHeader>
                <TableRow className="[&>th]:whitespace-nowrap">
                  <TableHead className="w-16">S.No</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>In</TableHead>
                  <TableHead>Out</TableHead>
                  <TableHead>Taken from</TableHead>
                  <TableHead className="text-right">Hours</TableHead>
                  <TableHead className="text-right">Overtime</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow key={r.key} {...rowOpen(() => setOpen(r.key))} className={`${ROW_CLASS} [&>td]:whitespace-nowrap`}>
                    <TableCell className="tabular-nums text-muted-foreground">{i + 1}</TableCell>
                    <TableCell>
                      <span className="font-medium">{r.name}</span>
                      <div className="text-xs text-muted-foreground">{roleLabel(r.role as UserRole)}</div>
                      {dayWords(r).map((w) => <div key={w} className="text-xs font-medium text-orange-700 dark:text-orange-400">{w}</div>)}
                    </TableCell>
                    <TableCell className="tabular-nums">{r.emp_code}</TableCell>
                    <TableCell className={`font-medium ${STATUS[r.status].className}`}>{r.status === "ABSENT" && notOver ? "Not in yet" : STATUS[r.status].label}</TableCell>
                    <TableCell className="tabular-nums">{clock(r.in_at, data.day)}</TableCell>
                    <TableCell className="tabular-nums">{r.cut === "ONE_PUNCH" ? <span className="text-destructive">{r.source === "MACHINE" ? "No punch out" : "No logout"}</span> : clock(r.out_at, data.day)}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{r.source ? FROM[r.source] : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">{r.minutes ? hours(r.minutes) : "—"}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {r.overtime.map((o) => <div key={o.in_at} className="text-xs text-muted-foreground">{clock(o.in_at, data.day)} to {o.out_at ? clock(o.out_at, data.day) : "no logout"}</div>)}
                      {r.overtime_minutes ? hours(r.overtime_minutes) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
      <EntryDialog
        shown={shown && data ? { name: shown.name, who: shown, day: notOver && shown.status === "ABSENT" ? { ...shown, status: null } : shown, entries: (logins.data?.entries ?? []).filter((e) => e.user_id === shown.user_id && e.day === data.day) } : null}
        canReview={canReview}
        footer={shown && <Button variant="ghost" className="justify-self-start" onClick={() => onPerson(shown.key, shown.day)}><CalendarRange aria-hidden /> Show the whole month</Button>}
        onClose={() => setOpen(null)}
      />
    </>
  );
}
