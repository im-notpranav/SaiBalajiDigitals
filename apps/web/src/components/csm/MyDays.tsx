import { NameText } from "@/components/common/NameText";
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import { CalendarPlus, Clock, Loader2, LogIn, LogOut, MapPin, Shirt } from "lucide-react";
import { toast } from "sonner";
import { askDay, decideDay, fetchDayRequests, fetchMyCsmDays, type DayRequest } from "@/api/csmRequests";
import { fetchMyAttendanceRequests } from "@/api/attendanceRequests";
import { hours, MonthPicker, StampDialog } from "@/components/attendance/Attendance";
import { DecidedBy } from "@/components/attendance/DecidedBy";
import { DaysToAsk, PermissionDialog } from "@/components/attendance/Permission";
import { MyAttendanceRequests } from "@/components/attendance/Requests";
import { ErrorState, LoadingState } from "@/components/layout/PageStates";
import { ClientCombobox } from "@/components/orders/AutocompleteComboboxes";
import { Panel } from "@/components/reports/parts";
import { Figures } from "@/components/reports/register-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import type { Again } from "@/api/sentBack";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { attendanceMonthOf, thisAttendanceMonth } from "@/lib/attendance-month";
import { friendlyError } from "@/lib/friendly-error";
import { askConfirm } from "@/lib/title-case";
import { cn } from "@/lib/utils";
import { DayPill, shortDay } from "./bits";
import { CsmCalendar } from "./CsmCalendar";

/** A CSM's daily login, visits and no-uniform days (owner, 2026-12-30). */

const mine = (month: string) => ({ queryKey: ["attendance", "mine-csm", month], queryFn: () => fetchMyCsmDays(month), refetchInterval: 300_000 });

/**
 * The login or logout button, with a login for each approved visit of today. While the login is
 * only for visits, nothing shows on a day without one.
 */
export function CsmLoginCard({ link }: { link?: boolean }) {
  const { data } = useQuery(mine(thisAttendanceMonth()));
  const [way, setWay] = useState<"in" | "out" | null>(null);
  const [visit, setVisit] = useState<{ id: number; name: string } | null>(null);
  const [, tick] = useState(0);
  const open = data?.open;
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [open]);
  const today = data?.days.find((d) => d.day === data.today);
  const at = open?.visit_id ? today?.visits.find((v) => v.id === open.visit_id) : undefined;
  const begin = (v: { id: number; name: string } | null, next: "in" | "out") => {
    setVisit(v);
    setWay(next);
  };
  const daily = !!data?.daily_login;
  if (!daily && !open && !data?.visits.length) return null;
  return (
    <section className="mb-4 grid gap-3 rounded-xl border border-info/30 bg-info/5 p-4" aria-label="Login and logout">
      <div className="flex flex-wrap items-center gap-3">
        <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-white", open ? "bg-brand-orange" : "bg-info")}><Clock className="h-6 w-6" aria-hidden /></span>
        <div className="min-w-0 flex-1">
          <div className="font-semibold">
            {open ? `${at ? `Visiting ${at.client_name} since` : "Logged in at"} ${format(new Date(open.in_at), "h:mm a")}` : today?.minutes ? `Worked ${hours(today.minutes)} today` : today?.day_off ? `Day off: ${today.day_off}` : "Not logged in"}
          </div>
          <div className="text-sm text-muted-foreground">
            {open ? `${hours(Math.max(0, Math.floor((Date.now() - new Date(open.in_at).getTime()) / 60_000)))} so far. Log out with a photo when you finish.` : daily ? "Log in with a photo when you start. Your place is saved with it." : "Log in with a photo when you reach the visit. Your place is saved with it."}
            {link && <>{" "}<Link to="/employee/attendance" className="font-medium text-primary hover:underline">My attendance</Link></>}
          </div>
        </div>
        {(daily || open) && <Button className={cn("h-12 w-full px-6 text-base sm:w-auto", open && "bg-brand-orange text-white hover:bg-brand-orange/90")} disabled={!data} onClick={() => begin(null, open ? "out" : "in")}>
          {open ? <LogOut className="mr-2 h-5 w-5" aria-hidden /> : <LogIn className="mr-2 h-5 w-5" aria-hidden />} {open ? "Log out" : "Log in"}
        </Button>}
      </div>
      {!!data?.visits.length && (
        <ul className="grid gap-2 border-t border-info/30 pt-3">
          {data.visits.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-3 text-sm">
              <MapPin className="h-5 w-5 shrink-0 text-info" aria-hidden />
              <span className="min-w-0 flex-1"><strong><NameText>{v.client_name}</NameText></strong>, {v.area}<span className="block text-xs text-muted-foreground">{open ? "Log out first, then log in for this visit." : "Approved visit for today"}</span></span>
              <Button variant="outline" className="h-11" disabled={!!open} onClick={() => begin({ id: v.id, name: v.client_name ?? "Visit" }, "in")}><LogIn aria-hidden /> Log in for visit</Button>
            </li>
          ))}
        </ul>
      )}
      <StampDialog way={way} overtime={false} visit={visit} untracked onClose={() => setWay(null)} />
    </section>
  );
}

export function MyDays({ openDay }: { openDay?: string }) {
  const qc = useQueryClient();
  const [month, setMonth] = useState(() => (openDay ? attendanceMonthOf(openDay) : thisAttendanceMonth()));
  const { data: fixes } = useQuery({ queryKey: ["attendance", "requests", "mine", month], queryFn: () => fetchMyAttendanceRequests(month) });
  const [asking, setAsking] = useState<"VISIT" | "NO_UNIFORM" | null>(null);
  const [permit, setPermit] = useState(false);
  const { data, isLoading, error, refetch } = useQuery(mine(month));
  const { data: asked } = useQuery({ queryKey: ["csm-days", month], queryFn: () => fetchDayRequests({ month }) });
  const withdraw = useMutation({
    mutationFn: (id: number) => decideDay(id, "cancel"),
    onSuccess: () => {
      toast.success("Request withdrawn");
      for (const key of ["csm-days", "attendance", "approvals"]) void qc.invalidateQueries({ queryKey: [key] });
    },
    onError: (e) => toast.error("Not withdrawn", { description: friendlyError(e) }),
  });
  const t = data?.totals;
  const canDrop = (r: DayRequest) => !r.attendance && (r.status === "PENDING" || (r.status === "APPROVED" && r.day >= (asked?.today ?? "")));
  return (
    <>
      <CsmLoginCard />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <MonthPicker attendance month={month} onChange={setMonth} />
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setPermit(true)}><Clock aria-hidden /> Late or early permission</Button>
          <Button variant="outline" onClick={() => setAsking("NO_UNIFORM")}><Shirt aria-hidden /> No-uniform day</Button>
          <Button onClick={() => setAsking("VISIT")}><CalendarPlus aria-hidden /> Ask for a visit</Button>
        </div>
      </div>
      {isLoading ? (
        <LoadingState label="Loading your days…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <div className="grid gap-4">
          {t && <Figures items={[{ label: "Days present", value: String(t.days), note: t.half_days ? `${t.half_days} half` : undefined }, ...(data.daily_login ? [{ label: "No login", value: String(t.no_login) }] : []), { label: "Absent", value: String(t.absent) }, { label: "Late or left early", value: String(t.lates), note: "first 3 free, then every 3rd is absent" }, { label: "On leave", value: String(t.leave) }, { label: "Visits done", value: String(t.visits) }]} />}
          <CsmCalendar today={data.today} days={data.days} name={t?.name ?? "My day"} openDay={openDay} dailyLogin={data.daily_login} />
          <DaysToAsk days={data.days} />
          {fixes && <MyAttendanceRequests rows={fixes.requests} today={fixes.today} />}
          <Panel title="My requests" description="Visits and no-uniform days of this month. The Admin approves them." className="[&_h3]:text-base">
            {!asked?.requests.length ? (
              <p className="py-4 text-center text-sm text-muted-foreground">Nothing asked for this month.</p>
            ) : (
              <ul className="divide-y">
                {asked.requests.map((r) => (
                  <li key={r.id} data-focus={`day-${r.id}`} className="flex flex-wrap items-center gap-3 py-3 text-sm">
                    <span className="min-w-0 flex-1 basis-56">
                      <strong>{r.kind === "VISIT" ? `${r.client_name}, ${r.area}` : "No-uniform day"}</strong> <span className="text-muted-foreground">{shortDay(r.day)}</span>
                      <span className="as-typed block text-xs text-muted-foreground">{r.reason}</span>
                      <DecidedBy of={r} />
                    </span>
                    <DayPill of={r} />
                    {canDrop(r) && <Button size="sm" variant="outline" disabled={withdraw.isPending} onClick={() => askConfirm("Withdraw this request?") && withdraw.mutate(r.id)}>Withdraw</Button>}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
      {permit && <PermissionDialog kind="LATE" timing={fixes?.timing} onClose={() => setPermit(false)} />}
      {asking && <AskDay key={asking} kind={asking} onClose={() => setAsking(null)} />}
    </>
  );
}

export function AskDay({ kind, back, onClose }: { kind: "VISIT" | "NO_UNIFORM"; /** One sent back: the form opens as it was filled in. */ back?: Again<"csm_day">; onClose: () => void }) {
  const qc = useQueryClient();
  const today = format(new Date(), "yyyy-MM-dd");
  const [day, setDay] = useState(back && back.ask.day > today ? back.ask.day : today);
  const [client, setClient] = useState(back?.ask.client_name ?? "");
  const [area, setArea] = useState(back?.ask.area ?? "");
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const visit = kind === "VISIT";
  const ok = !!day && reason.trim().length >= 3 && (!visit || (client.trim().length >= 2 && area.trim().length >= 2));
  const send = useMutation({
    mutationFn: () => askDay({ ...(visit ? { kind: "VISIT", day, reason: reason.trim(), client_name: client.trim(), area: area.trim() } : { kind: "NO_UNIFORM", day, reason: reason.trim() }), return_id: back?.id }),
    onSuccess: () => {
      toast.success("Sent to the Admin", { description: "You are told when it is decided." });
      for (const key of ["csm-days", "approvals"]) void qc.invalidateQueries({ queryKey: [key] });
      onClose();
    },
    onError: (e) => toast.error("Not sent", { description: friendlyError(e) }),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{visit ? "Ask for a site or client visit" : "Ask for a no-uniform day"}</DialogTitle>
          <DialogDescription>{visit ? "Once the Admin approves it, log in and log out there with a photo. The day then counts as present." : "The Admin approves it."}</DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} asked />}
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ok && !send.isPending) send.mutate(); }}>
          <label className="grid gap-1 text-xs font-medium">Date<Input type="date" min={today} value={day} onChange={(e) => setDay(e.target.value)} required /></label>
          {visit && (
            <>
              <div className="grid gap-1 text-xs font-medium"><label htmlFor="visit-client">Client</label><ClientCombobox id="visit-client" value={client} onChange={setClient} /></div>
              <label className="grid gap-1 text-xs font-medium">Area<Input value={area} maxLength={200} onChange={(e) => setArea(e.target.value)} required /></label>
            </>
          )}
          <label className="grid gap-1 text-xs font-medium">{visit ? "Purpose" : "Reason"}<Textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} required /></label>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={send.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ok || send.isPending}>{send.isPending && <Loader2 className="animate-spin" aria-hidden />} Ask the Admin</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
