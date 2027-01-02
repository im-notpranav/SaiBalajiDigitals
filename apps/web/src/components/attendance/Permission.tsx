import { useState } from "react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import type { StaffDay, StaffPerson } from "@/api/attendance";
import { personOf } from "@/api/attendanceRequests";
import type { Again } from "@/api/sentBack";
import { SentBackNote } from "@/components/approvals/SentBackNote";
import { ViewTabs } from "@/components/common/ViewTabs";
import { Panel } from "@/components/reports/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/lib/auth-store";
import { dayWords } from "./DayParts";
import { kindOf } from "./day-kinds";
import { CorrectionDialog, useAsk } from "./Requests";

/** Permission to come late or to leave early, and the days worth asking about (owner, 2027-01-02). */

export type PermissionKind = "LATE" | "EARLY";
/** "09:30" as "9:30 am". */
export const clockOf = (t: string) => format(new Date(`2027-01-01T${t}:00`), "h:mm aaa");
const dayName = (day: string) => format(new Date(`${day}T00:00:00`), "EEE, dd MMM yyyy");

export interface PermissionAsk {
  kind: PermissionKind;
  /** The day it is for; without it the person picks one. */
  day?: string;
  /** Someone else's day. Without it, the signed-in person's own. */
  who?: Pick<StaffPerson, "key" | "user_id">;
  name?: string | null;
  /** One sent back: the form opens as it was filled in. */
  back?: Again<"attendance">;
}

export function PermissionDialog({ kind: first, day: given, who, name, back, timing, onClose }: PermissionAsk & { timing?: { in: string; out: string }; onClose: () => void }) {
  const admin = useAuth().user?.role === "ADMIN" && !!who;
  const [kind, setKind] = useState(first);
  const [day, setDay] = useState(back?.ask.day ?? given ?? format(new Date(), "yyyy-MM-dd"));
  const [reason, setReason] = useState(back?.ask.reason ?? "");
  const ask = useAsk(onClose);
  const ok = !!day && reason.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !ask.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{name ? `Late or early day of ${name}` : "Ask to come late or leave early"}</DialogTitle>
          <DialogDescription>
            {timing && `The day is from ${clockOf(timing.in)} to ${clockOf(timing.out)}. `}
            {admin ? "It counts as soon as you save it." : "Once the Admin approves it, the day is not one of the month's late days."}{" "}
            Leaving before 4 pm, or working under 5 hours, is still a half day.
          </DialogDescription>
        </DialogHeader>
        {back && <SentBackNote back={back} asked />}
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ok && !ask.isPending) ask.mutate({ kind, day, reason: reason.trim(), return_id: back?.id, ...(who && personOf(who)) }); }}>
          {/* A day that is over was late or early already; for any other the person says which. */}
          {!given && <ViewTabs label="What to ask for" views={[{ key: "LATE", label: "Come late" }, { key: "EARLY", label: "Leave early" }]} value={kind} onChange={setKind} />}
          {given ? (
            <p className="text-sm font-medium">{dayName(given)}: {kind === "LATE" ? "came late" : "left early"}</p>
          ) : (
            <label className="grid gap-1 text-xs font-medium">Date<Input type="date" required value={day} onChange={(e) => setDay(e.target.value)} /><span className="font-normal text-muted-foreground">Today, a coming day, or a day already past.</span></label>
          )}
          <label className="grid gap-1 text-xs font-medium">Reason<Textarea rows={2} maxLength={500} required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={ask.isPending} onClick={onClose}>Close</Button>
            <Button type="submit" disabled={!ok || ask.isPending}>{ask.isPending && <Loader2 className="animate-spin" aria-hidden />} {admin ? "Save" : "Ask the Admin"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Day = Pick<StaffDay, "day" | "in_at" | "out_at" | "days" | "minutes" | "cut" | "late" | "early" | "late_permit" | "early_permit" | "late_no" | "source" | "corrected" | "corrected_by" | "asked"> & { status: string | null };
const SHOWN = 5;

/**
 * The person's own days that count less than a full one, or are one of the month's late days, each
 * with what can be asked for it, so that nobody has to look for it in the calendar.
 */
export function DaysToAsk({ days }: { days: Day[] }) {
  const [all, setAll] = useState(false);
  const [fix, setFix] = useState<{ d: Day; first: "TIMES" | "FULL_DAY" } | null>(null);
  const [permit, setPermit] = useState<PermissionAsk | null>(null);
  const less = (d: Day) => d.status === "HALF_DAY" || d.status === "ABSENT";
  const rows = days.filter((d) => !d.asked && (less(d) || d.late_no !== null)).reverse();
  if (!rows.length) return null;
  return (
    <Panel title="Days to ask about" description="Half days, absent days and late days of this month. Ask for what was right, and the Admin decides." className="[&_h3]:text-base">
      <ul className="divide-y">
        {(all ? rows : rows.slice(0, SHOWN)).map((d) => (
          <li key={d.day} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5 text-sm">
            <span className="min-w-0 flex-1 basis-52">
              <strong>{dayName(d.day)}</strong>{less(d) && <span className="ml-2 text-destructive">{kindOf(d.status as "HALF_DAY").label}</span>}
              <span className="block text-xs text-orange-700 dark:text-orange-400">{dayWords(d).join(". ") || "No punch and no login"}</span>
            </span>
            <span className="flex flex-wrap gap-2">
              {d.late && d.late_no !== null && !d.late_permit && <Button size="sm" variant="outline" onClick={() => setPermit({ kind: "LATE", day: d.day })}>Late permission</Button>}
              {d.early && d.late_no !== null && !d.early_permit && <Button size="sm" variant="outline" onClick={() => setPermit({ kind: "EARLY", day: d.day })}>Early permission</Button>}
              {less(d) && <Button size="sm" variant="outline" onClick={() => setFix({ d, first: "TIMES" })}>Right times</Button>}
              {less(d) && <Button size="sm" onClick={() => setFix({ d, first: "FULL_DAY" })}>Count as present</Button>}
            </span>
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && <Button size="sm" variant="ghost" className="mt-2" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</Button>}
      {fix && <CorrectionDialog name={null} day={fix.d.day} now={{ ...fix.d, status: fix.d.status as StaffDay["status"] }} first={fix.first} onDone={() => setFix(null)} />}
      {permit && <PermissionDialog {...permit} onClose={() => setPermit(null)} />}
    </Panel>
  );
}
