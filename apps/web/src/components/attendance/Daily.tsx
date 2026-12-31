import { useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Loader2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import { addDays, todayIST } from "@/api/allocation";
import { downloadDailyAttendance, downloadDayReport, fetchDailyAttendance, type DailyRow, type DayStatus } from "@/api/attendance";
import { ViewTabs } from "@/components/common/ViewTabs";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { roleLabel } from "@/lib/constants";
import { friendlyError } from "@/lib/friendly-error";
import type { UserRole } from "@sb-oms/shared-types";
import { dayName, hours } from "./Attendance";
import { clock } from "./Report";

const STATUS: Record<DayStatus, { label: string; className: string }> = {
  PRESENT: { label: "Present", className: "text-success" },
  HALF_DAY: { label: "Half day", className: "text-brand-orange" },
  ABSENT: { label: "Absent", className: "text-destructive" },
  ON_LEAVE: { label: "On leave", className: "text-info" },
  DAY_OFF: { label: "Day off", className: "text-muted-foreground" },
  OVERTIME: { label: "Overtime", className: "text-info" },
};
const isAway = (r: DailyRow) => r.status === "ABSENT" || r.status === "ON_LEAVE";

/**
 * Who was absent on one day, worked out from the logins and approved leave (owner, 2026-12-28).
 * Two Excel files: the absent list, and the day report of everyone with overtime and the counts.
 */
export function DailyAttendance() {
  const [day, setDay] = useState(todayIST);
  const [view, setView] = useState<"away" | "all">("away");
  const today = todayIST();
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "daily", day], queryFn: () => fetchDailyAttendance(day), placeholderData: keepPreviousData });
  const onError = (err: unknown) => toast.error(friendlyError(err, "Could not make the Excel file"));
  const absentList = useMutation({ mutationFn: () => downloadDailyAttendance(day), onError });
  const dayReport = useMutation({ mutationFn: () => downloadDayReport(day), onError });
  const all = data?.rows ?? [];
  const away = all.filter(isAway);
  const rows = view === "away" ? away : all;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1">
          <Button type="button" size="icon" variant="outline" className="h-10 w-10" onClick={() => setDay(addDays(day, -1))} aria-label="Previous day">
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </Button>
          <Input type="date" aria-label="Day" className="h-10 w-40" max={today} value={day} onChange={(e) => e.target.value && e.target.value <= today && setDay(e.target.value)} />
          <Button type="button" size="icon" variant="outline" className="h-10 w-10" disabled={day >= today} onClick={() => setDay(addDays(day, 1))} aria-label="Next day">
            <ChevronRight className="h-4 w-4" aria-hidden />
          </Button>
        </div>
        <ViewTabs label="Who to show" views={[{ key: "away", label: "Absent and on leave" }, { key: "all", label: "Everyone" }]} counts={{ away: away.length, all: all.length }} value={view} onChange={setView} />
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
        <p className="mb-3 text-sm text-muted-foreground">Today is not over. Anyone who has not logged in yet shows as absent, and leaves the list when they log in.</p>
      )}
      {isLoading ? (
        <LoadingState label="Loading the day…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : !rows.length ? (
        <EmptyState icon={UserCheck} title={view === "all" ? "No field staff on this day" : data.day_off ? `Day off (${data.day_off})` : "Nobody was absent"} />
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
                  {view === "all" && (
                    <>
                      <TableHead>Login</TableHead>
                      <TableHead>Logout</TableHead>
                      <TableHead className="text-right">Hours</TableHead>
                      <TableHead className="text-right">Overtime</TableHead>
                    </>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow key={r.user_id} className="[&>td]:whitespace-nowrap">
                    <TableCell className="tabular-nums text-muted-foreground">{i + 1}</TableCell>
                    <TableCell>
                      <span className="font-medium">{r.name}</span>
                      <div className="text-xs text-muted-foreground">{roleLabel(r.role as UserRole)}</div>
                    </TableCell>
                    <TableCell className="tabular-nums">{r.emp_code}</TableCell>
                    <TableCell className={`font-medium ${STATUS[r.status].className}`}>{STATUS[r.status].label}</TableCell>
                    {view === "all" && (
                      <>
                        <TableCell className="tabular-nums">{clock(r.in_at, data.day)}</TableCell>
                        <TableCell className="tabular-nums">{r.status === "HALF_DAY" && !r.out_at ? <span className="text-destructive">No logout</span> : clock(r.out_at, data.day)}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.minutes ? hours(r.minutes) : "—"}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {r.overtime.map((o) => <div key={o.in_at} className="text-xs text-muted-foreground">{clock(o.in_at, data.day)} to {o.out_at ? clock(o.out_at, data.day) : "no logout"}</div>)}
                          {r.overtime_minutes ? hours(r.overtime_minutes) : "—"}
                        </TableCell>
                      </>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </section>
      )}
    </>
  );
}
