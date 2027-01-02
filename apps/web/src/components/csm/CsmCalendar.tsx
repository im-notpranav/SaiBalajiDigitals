import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { MapPin, Shirt } from "lucide-react";
import type { StaffPerson } from "@/api/attendance";
import type { CsmDay, CsmDayStatus, CsmLogin } from "@/api/csmRequests";
import { dayName, hours, Side } from "@/components/attendance/Attendance";
import { DaySummary, DayTimes, dayWords, timesSaid } from "@/components/attendance/DayParts";
import { CorrectDay } from "@/components/attendance/Requests";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { boxDate, boxesBefore } from "@/lib/attendance-month";
import { cn } from "@/lib/utils";
import { csmKind } from "./bits";

const KINDS: CsmDayStatus[] = ["PRESENT", "HALF_DAY", "ABSENT", "NO_LOGIN", "ON_LEAVE", "DAY_OFF", "OVERTIME"];

/** A CSM's month: each date in the colour of its status, with its punch in and out, visits and flags. */
/** `who` is for the office; `openDay` is a day that an alert asks the CSM to correct. */
export function CsmCalendar({ today, days, name, who, openDay, dailyLogin }: { today: string; days: CsmDay[]; name: string; who?: Pick<StaffPerson, "key" | "user_id">; openDay?: string; dailyLogin: boolean }) {
  const [open, setOpen] = useState<string | null>(openDay ?? null);
  const shown = days.find((d) => d.day === open);
  const has = (d: CsmDay) => !!d.in_at || !!d.out_at || d.status === "ABSENT" || d.asked || !!d.corrected || d.logins.length > 0 || d.visits.length > 0 || d.no_uniform || !!d.cover;
  return (
    <div className="surface-panel p-2 sm:p-4">
      <ul className="mb-3 flex flex-wrap gap-1.5" aria-label="What the colours mean, with the number of days">
        {KINDS.filter((k) => (k !== "NO_LOGIN" && k !== "OVERTIME") || days.some((d) => d.status === k) || (k === "NO_LOGIN" && dailyLogin)).map((k) => (
          <li key={k} className={cn("rounded-md px-2 py-1 text-xs font-medium", csmKind(k).fill)}>
            {csmKind(k).label} <strong className="tabular-nums">{days.filter((d) => d.status === k).length}</strong>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted-foreground sm:text-xs" aria-hidden>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="py-1">{d}</div>)}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: boxesBefore(days[0]?.day) }, (_, i) => <div key={`x${i}`} aria-hidden />)}
        {days.map((d, i) => {
          const kind = d.status && csmKind(d.status);
          const said = [
            kind?.label, d.day_off, timesSaid(d), ...dayWords(d),
            d.away && "away from office", d.visits.length && `${d.visits.length} visits`, d.no_uniform && "no uniform", d.cover && `${d.cover} covers`,
          ].filter(Boolean);
          return (
            <button
              key={d.day}
              type="button"
              disabled={!has(d)}
              onClick={() => setOpen(d.day)}
              aria-label={`${dayName(d.day)}${said.length ? `: ${said.join(", ")}` : ""}`}
              title={d.day_off ?? undefined}
              className={cn(
                "flex min-h-[4.5rem] min-w-0 flex-col items-stretch gap-0.5 overflow-hidden rounded-[4px] p-0.5 text-left text-[9px] leading-tight tabular-nums transition-[filter] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[6rem] sm:rounded-lg sm:p-2 sm:text-xs",
                kind ? kind.fill : "bg-muted/30 text-muted-foreground",
                has(d) && "hover:brightness-95",
                d.day === today && "ring-2 ring-primary ring-offset-1 ring-offset-background",
              )}
            >
              <span className="flex items-baseline justify-between gap-1">
                <span className="whitespace-nowrap text-xs font-bold">{boxDate(d.day, i === 0)}</span>
                {kind && <span className="hidden truncate font-medium sm:inline">{kind.label}</span>}
              </span>
              <DayTimes day={d} />
              {d.visits.length > 0 && <span className="truncate font-semibold">{d.visits.length} visit{d.visits.length > 1 && "s"}</span>}
              {d.away && <span className="truncate rounded bg-orange-600 px-1 font-semibold text-white">Away</span>}
              {d.no_uniform && <Shirt className="mt-auto h-3 w-3" aria-hidden />}
              {d.day_off && d.day_off !== "Sunday" && <span className="mt-auto hidden truncate sm:block">{d.day_off}</span>}
            </button>
          );
        })}
      </div>
      <Dialog open={!!shown} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
          {shown && <DayBody d={shown} name={name} who={who} start={shown.day === openDay} onDone={() => setOpen(null)} />}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function DayBody({ d, name, who, start, onDone }: { d: CsmDay; name: string; who?: Pick<StaffPerson, "key" | "user_id">; start: boolean; onDone: () => void }) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{name}</DialogTitle>
        <DialogDescription>{[dayName(d.day), d.status && csmKind(d.status).label, d.minutes > 0 && hours(d.minutes)].filter(Boolean).join(" · ")}</DialogDescription>
      </DialogHeader>
      <DaySummary day={d} />
      <CorrectDay day={{ ...d, status: d.status === "NO_LOGIN" ? null : d.status, overtime: [], overtime_minutes: 0 }} who={who} start={start} onDone={onDone} />
      {d.cover && <p className="rounded-lg bg-violet-500/10 px-3 py-2 text-sm">{d.cover} covers the work on this day.</p>}
      {d.no_uniform && <p className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm"><Shirt className="h-4 w-4" aria-hidden /> No-uniform day</p>}
      {d.visits.length > 0 && (
        <ul className="grid gap-1.5 text-sm">
          {d.visits.map((v) => (
            <li key={v.id} className="flex items-start gap-2 rounded-lg border px-3 py-2">
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
              <span className="min-w-0 flex-1"><strong><NameText>{v.client_name}</NameText></strong>, {v.area}<span className="as-typed block text-xs text-muted-foreground">{v.reason}</span></span>
              <span className="text-xs font-medium">{v.done ? "Visited" : "Not logged in"}</span>
            </li>
          ))}
        </ul>
      )}
      {d.logins.map((l) => <Login key={l.id} l={l} d={d} name={name} />)}
    </>
  );
}

function Login({ l, d, name }: { l: CsmLogin; d: CsmDay; name: string }) {
  const visit = d.visits.find((v) => v.id === l.visit_id);
  const entry = { ...l, in_lat: l.in_lat as number, in_lng: l.in_lng as number, in_photo: true, out_photo: !!l.out_at && !l.out_corrected, user: { name } };
  return (
    <section className="grid gap-2">
      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        {visit ? `Visit: ${visit.client_name}` : "Office day"}
        {l.away && <span className="rounded bg-orange-600 px-1.5 py-0.5 text-xs text-white">Away from office</span>}
        {l.status === "NO_LOGOUT" && <span className="text-xs text-destructive">No logout, half day</span>}
      </p>
      <div className="grid gap-3 sm:grid-cols-2"><Side entry={entry} kind="in" /><Side entry={entry} kind="out" /></div>
      {l.review_note && <p className="as-typed rounded-lg bg-muted/40 p-3 text-sm">{l.review_note}</p>}
    </section>
  );
}
