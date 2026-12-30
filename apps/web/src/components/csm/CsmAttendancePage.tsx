import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { fetchCsmAttendance, type CsmAttendance } from "@/api/csmRequests";
import { MonthPicker, thisMonth } from "@/components/attendance/Attendance";
import { ScrollTable } from "@/components/dashboard/DashboardBits";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Panel } from "@/components/reports/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";
import { shortDay } from "./bits";
import { CsmCalendar, LogoutForm } from "./CsmCalendar";

/** Every CSM's month for the Admin and Cost Control: days present, logins away from the office, visits and leave. */
export function CsmAttendancePage() {
  const [month, setMonth] = useState(thisMonth);
  const [who, setWho] = useState<number | null>(null);
  const [fix, setFix] = useState<CsmAttendance["missed"][number] | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["csm-attendance", month], queryFn: () => fetchCsmAttendance(month), refetchInterval: 120_000 });
  const person = data?.people.find((p) => p.user_id === who);
  const TH = "whitespace-nowrap px-3 py-2.5 font-semibold";
  const cell = (n: number, bad?: boolean) => <td className={cn("px-3 py-2.5 text-right tabular-nums", bad && n > 0 && "font-bold text-orange-700 dark:text-orange-400")}>{n || "–"}</td>;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <MonthPicker month={month} onChange={setMonth} />
        {person && <Button variant="outline" onClick={() => setWho(null)}>Show every CSM</Button>}
      </div>
      {isLoading ? <LoadingState label="Loading attendance…" /> : !data ? <ErrorState error={error} onRetry={() => refetch()} /> : (
        <>
          {data.no_office.length > 0 && (
            <p role="status" className="flex items-start gap-2 rounded-xl border border-orange-500/40 bg-orange-500/10 px-4 py-2.5 text-sm">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-orange-600" aria-hidden />
              The office location of {data.no_office.join(", ")} is not set, so logins away from it are not marked. The Super Admin sets it in Master Library, Branches.
            </p>
          )}
          {data.missed.length > 0 && !person && (
            <Panel title="No logout" description="These days count as half until you enter the logout time." className="[&_h3]:text-base">
              <ul className="flex flex-wrap gap-2">
                {data.missed.map((m) => <li key={m.id}><Button size="sm" variant="outline" onClick={() => setFix(m)}>{m.user.name}, {shortDay(m.day)}</Button></li>)}
              </ul>
            </Panel>
          )}
          {person ? (
            <section className="grid gap-2">
              <h2 className="text-lg font-bold">{person.name}</h2>
              <CsmCalendar month={month} today={data.today} days={person.calendar} name={person.name} canReview dailyLogin={data.daily_login} />
            </section>
          ) : (
            <div className="overflow-hidden rounded-xl border bg-card">
              <ScrollTable label="CSM attendance">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b bg-blue-500/10 text-left">
                      <th scope="col" className={TH}>CSM</th>
                      <th scope="col" className={cn(TH, "text-right")}>Days present</th>
                      <th scope="col" className={cn(TH, "text-right")}>Half days</th>
                      {data.daily_login && <th scope="col" className={cn(TH, "text-right")}>No login</th>}
                      <th scope="col" className={cn(TH, "text-right")}>On leave</th>
                      <th scope="col" className={cn(TH, "text-right")}>Away from office</th>
                      <th scope="col" className={cn(TH, "text-right")}>Visits done</th>
                      <th scope="col" className={cn(TH, "text-right")}>No uniform</th>
                    </tr>
                  </thead>
                  <tbody>
                    {!data.people.length && <tr><td colSpan={data.daily_login ? 8 : 7} className="p-8 text-center text-muted-foreground">No CSM yet.</td></tr>}
                    {data.people.map((p) => (
                      <tr key={p.user_id} {...rowOpen(() => setWho(p.user_id))} className={cn(ROW_CLASS, "border-b last:border-0 hover:bg-blue-500/5")}>
                        <th scope="row" className="px-3 py-2.5 text-left font-semibold">{p.name}</th>
                        <td className="px-3 py-2.5 text-right font-bold tabular-nums">{p.days}</td>
                        {cell(p.half_days)}{data.daily_login && cell(p.no_login, true)}{cell(p.leave)}{cell(p.away, true)}{cell(p.visits)}{cell(p.no_uniform)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollTable>
            </div>
          )}
        </>
      )}
      <Dialog open={!!fix} onOpenChange={(o) => !o && setFix(null)}>
        <DialogContent className="max-w-xl">
          {fix && (
            <>
              <DialogHeader><DialogTitle>Logout of {fix.user.name}</DialogTitle><DialogDescription>{shortDay(fix.day)}{fix.in_address && `, logged in at ${fix.in_address}`}</DialogDescription></DialogHeader>
              <LogoutForm id={fix.id} inAt={fix.in_at} onDone={() => setFix(null)} />
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
