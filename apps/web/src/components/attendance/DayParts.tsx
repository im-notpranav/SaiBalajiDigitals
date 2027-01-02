import { format } from "date-fns";
import { Clock } from "lucide-react";
import type { StaffDay } from "@/api/attendance";
import { ordinal } from "@/components/day-sheet/days";
import { cn } from "@/lib/utils";

/** What a day's times say, for the two calendars and the lists. The rules are in the API's services/day-rules.ts. */
type Times = Pick<StaffDay, "in_at" | "out_at" | "days" | "minutes" | "cut" | "late" | "early" | "late_permit" | "early_permit" | "late_no" | "source" | "corrected" | "corrected_by" | "asked"> & Partial<Pick<StaffDay, "extra_minutes" | "overtime_waiting">> & { status: string | null };

const time = (iso: string) => format(new Date(iso), "h:mm a");
const length = (minutes: number) => `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
/** Still at work, as far as anyone knows: the day is not over and there is no time out. */
const going = (d: Times) => d.days === null && !d.out_at;

const PERMIT = { ASKED: ", permission asked", GIVEN: ", permitted" } as const;
/** "Late", "Left early", and why the day counts less than a full one. */
export function dayWords(d: Times): string[] {
  const less = d.status === "ABSENT" ? "absent" : "half day";
  const why = {
    SHORT: "Too few hours, half day",
    LEFT_EARLY: "Left before 4 pm, half day",
    ONE_PUNCH: `${d.source === "MACHINE" ? "No punch out" : "No logout"}, half day`,
    NO_IN: `No punch in${d.days === null ? "" : ", half day"}`,
    LATES: `${d.late_no ? ordinal(d.late_no) : "One more"} late or early day of the month, ${less}`,
  };
  const nth = d.late_no && d.cut !== "LATES" ? `${ordinal(d.late_no)} late or early day of the month` : null;
  return [d.late && `Late${d.late_permit ? PERMIT[d.late_permit] : ""}`, d.early && (d.early_permit || d.cut !== "LEFT_EARLY") && `Left early${d.early_permit ? PERMIT[d.early_permit] : ""}`, nth, d.cut && why[d.cut], d.corrected && `Corrected by ${d.corrected_by ?? "the Admin"}`, d.asked && "Waiting for the Admin"].filter((w): w is string => !!w);
}

/** For a screen reader: "in 9:31 AM, out 6:32 PM". */
export const timesSaid = (d: Times) => (!d.in_at && d.out_at ? `no time in, out ${time(d.out_at)}` : d.in_at ? `in ${time(d.in_at)}, ${d.out_at ? `out ${time(d.out_at)}` : going(d) ? "still at work" : "no time out"}` : null);

/** A time in and a time out in a date box. */
export function BoxTimes({ from, to, open }: { from: string | null; to: string | null; open?: boolean }) {
  const at = (iso: string) => {
    const d = new Date(iso);
    return <>{format(d, "h:mm")}<span className="sm:ml-0.5">{format(d, "aaa")}</span></>;
  };
  return (
    <>
      <span className="block whitespace-nowrap">{from ? <><span className="hidden sm:inline">In </span>{at(from)}</> : "No in"}</span>
      <span className="block whitespace-nowrap">{to ? <><span className="hidden sm:inline">Out </span>{at(to)}</> : open ? "Now" : "No out"}</span>
    </>
  );
}

/** The day's punch in and punch out in a date box, and whether it was late (owner, 2027-01-01). */
export function DayTimes({ day: d }: { day: Times }) {
  // A phone's box has room for one short word.
  const mark = d.cut === "LATES" && d.late_no ? [ordinal(d.late_no), " late"] : d.late && d.late_permit !== "GIVEN" ? ["Late"] : (d.early || d.cut === "LEFT_EARLY") && d.early_permit !== "GIVEN" ? ["Early", " out"] : d.late_permit === "GIVEN" || d.early_permit === "GIVEN" ? ["Permit", "ted"] : null;
  return (
    <>
      {(d.in_at || d.out_at) && <span className="sm:px-0.5"><BoxTimes from={d.in_at} to={d.out_at} open={going(d)} /></span>}
      {d.asked && <span className="self-start truncate rounded bg-blue-700 px-1 font-semibold text-white">Asked</span>}
      {mark && <span className="self-start truncate whitespace-pre rounded bg-orange-700 px-1 font-semibold text-white">{mark[0]}<span className="hidden sm:inline">{mark[1]}</span></span>}
    </>
  );
}

/** The same in the day's own window, in full. */
export function DaySummary({ day: d, className }: { day: Times; className?: string }) {
  const words = dayWords(d);
  const more = [
    d.extra_minutes && `${length(d.extra_minutes)} after the day's end, which is only shown`,
    d.overtime_waiting && `${length(d.overtime_waiting)} of overtime waits for approval`,
  ].filter(Boolean);
  const said = words.length > 0 && <p className="flex items-center gap-1.5 text-sm font-medium text-orange-700 dark:text-orange-400"><Clock className="h-4 w-4 shrink-0" aria-hidden /> {words.join(". ")}</p>;
  if (!d.in_at && !d.out_at) return said || null;
  const from = d.source === "REQUEST" ? "Admin's correction" : d.source === "MACHINE" ? "Office machine" : d.source === "BOTH" ? "Office machine and phone" : "Phone";
  const TILE = "rounded-lg bg-muted/50 px-3 py-2";
  return (
    <div className={cn("grid gap-2", className)}>
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <div className={TILE}><dt className="text-xs text-muted-foreground">In</dt><dd className="font-semibold tabular-nums">{d.in_at ? time(d.in_at) : "None"}</dd></div>
        <div className={TILE}><dt className="text-xs text-muted-foreground">Out</dt><dd className="font-semibold tabular-nums">{d.out_at ? time(d.out_at) : going(d) ? "Still at work" : "None"}</dd></div>
        <div className={TILE}><dt className="text-xs text-muted-foreground">Hours</dt><dd className="font-semibold tabular-nums">{d.minutes ? length(d.minutes) : "—"}</dd></div>
        <div className={TILE}><dt className="text-xs text-muted-foreground">Taken from</dt><dd className="font-semibold">{from}</dd></div>
      </dl>
      {said}
      {more.length > 0 && <p className="text-sm text-muted-foreground">{more.join(". ")}</p>}
    </div>
  );
}
