import { CameraPhoto } from "./CameraPhoto";
import { BoxTimes, DaySummary, DayTimes, dayWords, timesSaid } from "./DayParts";
import { kindOf, DAY_KINDS } from "./day-kinds";
import { clockOf, DaysToAsk, PermissionDialog } from "./Permission";
import { AskOfficeLeave, CorrectDay, MyAttendanceRequests } from "./Requests";
import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, CalendarOff, ChevronLeft, ChevronRight, Clock, Download, Loader2, LogIn, LogOut, MapPin } from "lucide-react";
import { toast } from "sonner";
import {
  attendanceAddress,
  attendancePhotoUrl,
  fetchAttendance,
  fetchMyAttendance,
  reviewAttendance,
  stampAttendance,
  type AttendanceEntry,
  type DayStatus,
  type StaffDay,
  type StaffPerson,
} from "@/api/attendance";
import { fetchMyAttendanceRequests } from "@/api/attendanceRequests";
import type { TrackStatus } from "@/api/tracking";
import { useTableTools } from "@/components/common/TableTools";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { attendanceMonthOf, boxDate, boxesBefore, monthSpanLabel, thisAttendanceMonth } from "@/lib/attendance-month";
import { useAuth } from "@/lib/auth-store";
import { roleLabel } from "@/lib/constants";
import { exportRows } from "@/lib/export-rows";
import { friendlyError } from "@/lib/friendly-error";
import { finishPhoto, loadPhoto, takeLocation, type Fix } from "@/lib/recce-photo";
import { hasTracker, startTracker, startTrackerAfterLogin, stopTrackerAfterLogout } from "@/lib/tracker";
import { cn } from "@/lib/utils";
import type { UserRole } from "@sb-oms/shared-types";

const time = (iso: string | null) => (iso ? format(new Date(iso), "h:mm a") : "—");
export const hours = (min: number) => `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, "0")}m`;
/** Duty hours that count, at most 10 a day; overtime is counted apart. */
const countedOf = (e: AttendanceEntry) => e.counted ?? e.minutes ?? 0;
const sum = (rows: AttendanceEntry[]) => rows.reduce((n, e) => n + (e.kind === "DUTY" ? countedOf(e) : 0), 0);
const overtimeOf = (rows: AttendanceEntry[]) => rows.reduce((n, e) => n + (e.overtime && e.overtime.status !== "REJECTED" ? e.overtime.minutes : 0), 0);
/** No logout, and no punch on the office machine later that day either. */
const isMissed = (e: AttendanceEntry) => e.status === "NO_LOGOUT" && e.half_day !== false;
const dutyStatus = (e: AttendanceEntry) =>
  e.status === "OPEN" ? "Logged in" : isMissed(e) ? "No logout, half day" : e.status === "NO_LOGOUT" ? "Out by the office machine" : e.half_day ? "Under 8 hours, half day" : "Complete";
export const dayName = (day: string) => format(new Date(`${day}T00:00:00`), "EEE, dd MMM yyyy");
const isSending = (t: TrackStatus | null) => t === "MOVING" || t === "STILL";
export const thisMonth = () => format(new Date(), "yyyy-MM");
const mapUrl = (lat: number, lng: number) => `https://www.google.com/maps?q=${lat},${lng}`;

function StatusBadge({ entry: e }: { entry: AttendanceEntry }) {
  if (e.status === "OPEN") return <Badge className="bg-info/15 text-info hover:bg-info/15">{e.kind === "OVERTIME" ? "On overtime" : "Logged in"}</Badge>;
  if (e.kind === "OVERTIME") {
    const s = e.overtime?.status;
    return (
      <Badge className={s === "APPROVED" ? "bg-success/15 text-success hover:bg-success/15" : s === "REJECTED" ? "bg-destructive/15 text-destructive hover:bg-destructive/15" : "bg-brand-orange/15 text-brand-orange hover:bg-brand-orange/15"}>
        Overtime {s === "APPROVED" ? "approved" : s === "REJECTED" ? "rejected" : "waiting for approval"}
      </Badge>
    );
  }
  if (isMissed(e)) return <Badge className="bg-destructive/15 text-destructive hover:bg-destructive/15">{dutyStatus(e)}</Badge>;
  if (e.half_day) return <Badge className="bg-brand-orange/15 text-brand-orange hover:bg-brand-orange/15">{dutyStatus(e)}</Badge>;
  return <Badge className="bg-success/15 text-success hover:bg-success/15">{e.out_corrected ? "Logout entered" : dutyStatus(e)}</Badge>;
}

/** `attendance` is for months that run from the 21st to the 20th (lib/attendance-month.ts). */
export function MonthPicker({ month, onChange, attendance }: { month: string; onChange: (m: string) => void; attendance?: boolean }) {
  const step = (by: number) => {
    const d = new Date(`${month}-01T00:00:00`);
    d.setMonth(d.getMonth() + by);
    onChange(format(d, "yyyy-MM"));
  };
  return (
    <div className="flex items-center gap-1">
      <Button type="button" size="icon" variant="outline" className="h-10 w-10" onClick={() => step(-1)} aria-label="Previous month">
        <ChevronLeft className="h-4 w-4" aria-hidden />
      </Button>
      <span className="min-w-[8.5rem] text-center text-sm font-semibold" aria-live="polite">
        {format(new Date(`${month}-01T00:00:00`), "MMMM yyyy")}
        {attendance && <span className="block text-xs font-normal text-muted-foreground">{monthSpanLabel(month)}</span>}
      </span>
      <Button type="button" size="icon" variant="outline" className="h-10 w-10" disabled={month >= (attendance ? thisAttendanceMonth() : thisMonth())} onClick={() => step(1)} aria-label="Next month">
        <ChevronRight className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  );
}

/**
 * One person's month: each date filled with the colour of its status, with its punch in and punch
 * out, and whether it was late. Overtime on a worked day is a blue strip in the box. A day opens.
 */
export function MonthCalendar({ today, entries, days, onOpen }: { today: string; entries: AttendanceEntry[]; days: StaffDay[]; onOpen: (day: StaffDay) => void }) {
  const byDay = new Map<string, AttendanceEntry[]>();
  for (const e of entries) byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);

  const boxes = days.map((info) => {
    const list = byDay.get(info.day) ?? [];
    // The person's own entries hold overtime still waiting for approval; the office's list has none,
    // so there it comes from the day's approved overtime.
    const own = list.filter((e) => e.kind === "OVERTIME" && e.overtime?.status !== "REJECTED");
    const overtime = own.length
      ? own.map((e) => ({ in_at: e.in_at, out_at: e.out_at, minutes: e.overtime?.minutes ?? 0, open: e.status === "OPEN", waiting: e.overtime?.status === "PENDING" }))
      : info.overtime.map((o) => ({ ...o, open: false, waiting: false }));
    const worked = info.status === "PRESENT" || info.status === "HALF_DAY" || !!info.cut;
    const status: DayStatus | null = !worked && overtime.length ? "OVERTIME" : info.status;
    return { info, day: info.day, opens: list.length > 0 || !!info.in_at || !!info.out_at || info.status === "ABSENT" || info.asked || !!info.corrected, overtime, worked, status, day_off: info.day_off };
  });
  const total = (s: DayStatus) => boxes.filter((b) => (s === "OVERTIME" ? b.overtime.length > 0 : b.status === s)).length;

  return (
    <div className="surface-panel p-2 sm:p-4">
      <ul className="mb-3 flex flex-wrap gap-1.5" aria-label="What the colours mean, with the number of days">
        {DAY_KINDS.map((k) => (
          <li key={k.status} className={cn("rounded-md px-2 py-1 text-xs font-medium", k.fill)}>
            {k.label} <strong className="tabular-nums">{total(k.status)}</strong>
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-muted-foreground sm:text-xs" aria-hidden>
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <div key={d} className="py-1">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {Array.from({ length: boxesBefore(days[0]?.day) }, (_, i) => (
          <div key={`x${i}`} aria-hidden />
        ))}
        {boxes.map(({ info, day, opens, overtime, worked, status, day_off }, i) => {
          const said = [
            status && kindOf(status).label,
            day_off,
            timesSaid(info),
            ...dayWords(info),
            ...overtime.map((o) => `overtime ${time(o.in_at)} to ${o.out_at ? time(o.out_at) : "no logout"}${o.waiting ? ", waiting for approval" : ""}`),
          ].filter(Boolean);
          return (
            <button
              key={day}
              type="button"
              disabled={!opens}
              onClick={() => onOpen(info)}
              aria-label={`${dayName(day)}${said.length ? `: ${said.join(", ")}` : ""}`}
              title={day_off ?? undefined}
              className={cn(
                "flex min-h-[4.75rem] min-w-0 flex-col items-stretch gap-0.5 overflow-hidden rounded-[4px] p-0.5 text-left text-[9px] leading-tight tracking-tight tabular-nums transition-[filter] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[6.5rem] sm:rounded-lg sm:p-2 sm:text-xs sm:tracking-normal",
                status ? kindOf(status).fill : "bg-muted/30 text-muted-foreground",
                opens && "hover:brightness-95",
                day === today && "ring-2 ring-primary ring-offset-1 ring-offset-background",
              )}
            >
              <span className="flex items-baseline justify-between gap-1 sm:px-0.5">
                <span className="whitespace-nowrap text-xs font-bold">{boxDate(day, i === 0)}</span>
                {status && <span className="hidden truncate font-medium sm:inline">{kindOf(status).label}</span>}
              </span>
              <DayTimes day={info} />
              {info.minutes > 0 && <span className="font-bold sm:px-0.5">{hours(info.minutes)}</span>}
              {overtime.map((o) => (
                <span key={o.in_at} className={cn("rounded sm:px-0.5", worked && kindOf("OVERTIME").fill)}>
                  <span className="block font-bold">OT{o.minutes > 0 && ` ${hours(o.minutes)}`}</span>
                  <BoxTimes from={o.in_at} to={o.out_at} open={o.open} />
                  {o.waiting && <span className="hidden sm:block">Waiting for approval</span>}
                </span>
              ))}
              {!opens && !overtime.length && status && <span className="mt-auto truncate px-0.5 font-medium sm:hidden">{status === "ON_LEAVE" ? "Leave" : kindOf(status).label}</span>}
              {day_off && day_off !== "Sunday" && <span className="mt-auto hidden truncate px-0.5 sm:block">{day_off}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}

type SideEntry = Pick<AttendanceEntry, "id" | "in_at" | "in_lat" | "in_lng" | "in_address" | "in_photo" | "out_at" | "out_lat" | "out_lng" | "out_address" | "out_photo" | "out_corrected"> & { user: { name: string } };

/** A login or a logout: its time, photo and place. Overtime uses it too. */
export function Side({ entry: e, kind }: { entry: SideEntry; kind: "in" | "out" }) {
  const at = kind === "in" ? e.in_at : e.out_at;
  const lat = kind === "in" ? e.in_lat : e.out_lat;
  const lng = kind === "in" ? e.in_lng : e.out_lng;
  const address = kind === "in" ? e.in_address : e.out_address;
  const has = kind === "in" ? e.in_photo : e.out_photo;
  const src = attendancePhotoUrl(e.id, kind);
  return (
    <div className="min-w-0 rounded-xl border p-3">
      <div className="mb-2 flex items-center justify-between gap-2 text-sm">
        <span className="flex items-center gap-1.5 font-semibold">
          {kind === "in" ? <LogIn className="h-4 w-4 text-info" aria-hidden /> : <LogOut className="h-4 w-4 text-brand-orange" aria-hidden />}
          {kind === "in" ? "Login" : "Logout"}
        </span>
        <span className="tabular-nums">{time(at)}</span>
      </div>
      {has ? (
        <a href={src} target="_blank" rel="noreferrer">
          <img src={src} alt={`${kind === "in" ? "Login" : "Logout"} of ${e.user.name}`} loading="lazy" className="h-44 w-full rounded-lg bg-muted/40 object-contain" />
        </a>
      ) : (
        <div className="flex h-44 items-center justify-center rounded-lg border border-dashed text-xs text-muted-foreground">
          {kind === "out" && e.out_corrected ? "Entered by a manager" : "No photo"}
        </div>
      )}
      {lat != null && lng != null && (
        <a href={mapUrl(lat, lng)} target="_blank" rel="noreferrer" className="mt-2 flex items-start gap-1.5 text-xs text-primary hover:underline">
          <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {address ?? `${lat.toFixed(5)}, ${lng.toFixed(5)}`}
        </a>
      )}
    </div>
  );
}

interface Shown {
  name: string;
  /** Someone else's day. Without it, the signed-in person's own. */
  who?: Pick<StaffPerson, "key" | "user_id">;
  /** The whole day, with its punches; missing when a single login was opened from the list. */
  day?: StaffDay;
  entries: AttendanceEntry[];
}

/** A day's times and its logins, or a single login, with photos and places. The office reviews them here. */
export function EntryDialog({ shown, canReview, startFix, footer, onClose }: { shown: Shown | null; canReview?: boolean; /** Opens the correction form at once. */ startFix?: boolean; footer?: ReactNode; onClose: () => void }) {
  const entries = shown?.entries ?? [];
  return (
    <Dialog open={!!shown} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        {shown && (
          <>
            <DialogHeader>
              <DialogTitle>{shown.name}</DialogTitle>
              <DialogDescription>
                {dayName((shown.day ?? entries[0]!).day)} · {shown.day?.status ? kindOf(shown.day.status).label : hours(sum(entries))}
                {overtimeOf(entries) > 0 && ` · overtime ${hours(overtimeOf(entries))}`}
              </DialogDescription>
            </DialogHeader>
            {shown.day && <DaySummary day={shown.day} />}
            {shown.day && <CorrectDay key={shown.day.day} day={shown.day} who={shown.who} start={startFix} onDone={onClose} />}
            {entries.map((e) => (
              <div key={e.id} className="grid gap-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <StatusBadge entry={e} />
                  {(e.overtime?.minutes ?? e.minutes) != null && <span className="font-medium tabular-nums">{hours((e.overtime?.minutes ?? e.minutes)!)}</span>}
                  {e.kind === "DUTY" && e.minutes != null && countedOf(e) < e.minutes && <span className="text-xs text-muted-foreground">{hours(countedOf(e))} counted, 10 hours a day at most</span>}
                  {e.overtime?.missed_logout && <span className="text-xs text-brand-orange">No logout in time</span>}
                  {e.reviewed_at && <span className="text-xs text-muted-foreground">Reviewed by {e.reviewer?.name ?? "the office"}</span>}
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Side entry={e} kind="in" />
                  <Side entry={e} kind="out" />
                </div>
                {(e.in_details || e.out_details) && (
                  <p className="rounded-lg bg-muted/40 p-3 text-sm">{[...new Set([e.in_details, e.out_details].filter(Boolean))].join(" / ")}</p>
                )}
                {e.overtime?.reject_reason && <p className="text-sm text-destructive">Reason: {e.overtime.reject_reason}</p>}
                {e.review_note && <p className="rounded-lg bg-muted/40 p-3 text-sm">{e.review_note}</p>}
                {canReview && e.kind === "DUTY" && e.status !== "OPEN" && <ReviewForm entry={e} onDone={onClose} />}
              </div>
            ))}
            {footer}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** The office looked at the photos and the places. Times are corrected by a request (Requests.tsx). */
function ReviewForm({ entry: e, onDone }: { entry: AttendanceEntry; onDone: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState(e.review_note ?? "");
  const save = useMutation({
    mutationFn: () => reviewAttendance(e.id, { note: note.trim() || undefined }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["attendance"] });
      toast.success("Marked as reviewed");
      onDone();
    },
    onError: (err) => toast.error("Not saved", { description: friendlyError(err) }),
  });
  return (
    <form
      className="grid gap-3 rounded-xl border bg-muted/20 p-3"
      onSubmit={(ev) => {
        ev.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor={`note-${e.id}`}>Note (optional)</Label>
        <Textarea id={`note-${e.id}`} rows={2} maxLength={300} value={note} onChange={(ev) => setNote(ev.target.value)} />
      </div>
      <DialogFooter>
        <Button type="submit" disabled={save.isPending}>
          {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Mark reviewed
        </Button>
      </DialogFooter>
    </form>
  );
}

/* ------------------------------------------------------------------ the field person */

/**
 * Photo first (the camera opens with the dialog), the place found meanwhile, then one press to send both.
 * Overtime also asks what the work is. A CSM's phone is not followed after the login, so `untracked`
 * leaves the location sharing out (owner, 2026-12-30).
 */
export function StampDialog({ way, overtime, fullDayAt, visit, untracked, onClose, onStartNeeded }: { way: "in" | "out" | null; overtime: boolean; fullDayAt?: string | null; visit?: { id: number; name: string } | null; untracked?: boolean; onClose: () => void; onStartNeeded?: () => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [place, setPlace] = useState<Fix | null>(null);
  const [address, setAddress] = useState<string | null>(null);
  /** The address being looked up, so that the photo waits for it when Log in is tapped early. */
  const lookup = useRef<Promise<string | null>>(Promise.resolve(null));
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [work, setWork] = useState("");
  const word = overtime ? (way === "in" ? "Start overtime" : "End overtime") : way === "in" ? "Log in" : "Log out";
  const stampLabel = `${overtime ? "Overtime " : visit ? "Visit " : ""}${way === "in" ? "login" : "logout"}`.replace(/^l/, "L");

  useEffect(() => {
    if (!way) return;
    const ctl = new AbortController();
    setPlace(null);
    setAddress(null);
    setProblem(null);
    takeLocation(undefined, 20_000, ctl.signal)
      .then(async (fix) => {
        lookup.current = attendanceAddress(fix.lat, fix.lng).then((f) => f.address, () => null);
        setPlace(fix);
        const found = await lookup.current;
        if (!ctl.signal.aborted) setAddress(found);
      })
      .catch((e: Error) => e.name !== "AbortError" && setProblem(e.message));
    return () => ctl.abort();
  }, [way, attempt]);
  useEffect(() => {
    if (way) return;
    setFile(null);
    setWork("");
  }, [way]);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const send = useMutation({
    mutationFn: async () => {
      const bitmap = await loadPhoto(file!);
      // The coordinates are always on the photo; the address too, unless it takes too long.
      const where = address ?? (await Promise.race([lookup.current, new Promise<null>((r) => setTimeout(() => r(null), 6_000))]));
      const photo = await finishPhoto(bitmap, {
        store: user?.name ?? "",
        area: stampLabel,
        address: where ?? "",
        lat: place!.lat,
        lng: place!.lng,
        accuracy: place!.accuracy,
        when: new Date(),
        by: roleLabel(user?.role),
        label: stampLabel,
      });
      return stampAttendance(way!, photo, place!, overtime ? work.trim() : undefined, way === "in" ? visit?.id : undefined);
    },
    onSuccess: ({ entry }) => {
      qc.invalidateQueries({ queryKey: ["attendance"] });
      qc.invalidateQueries({ queryKey: ["my", "overtime"] });
      toast.success(`${overtime ? (way === "in" ? "Overtime started" : "Overtime ended") : way === "in" ? "Logged in" : "Logged out"} at ${time(way === "in" ? entry.in_at : entry.out_at)}`, {
        description: entry.overtime
          ? `${hours(entry.overtime.minutes)} sent to the Production Manager to approve`
          : way === "out" && entry.minutes != null
            ? `Worked ${hours(entry.minutes)}`
            : undefined,
      });
      onClose();
      if (untracked) return;
      // The app may not open here (too long since the tap): the person is then asked to tap.
      if (way === "in") void startTrackerAfterLogin().then((started) => !started && onStartNeeded?.());
      else stopTrackerAfterLogout();
    },
    onError: (e) => toast.error(`Could not ${word.toLowerCase()}`, { description: friendlyError(e) }),
  });

  return (
    <Dialog open={!!way} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{word}{visit && `: ${visit.name}`}</DialogTitle>
          <DialogDescription>{overtime ? "Take a photo and write the work." : "Take a photo."} Your place and the time are saved with it.{way === "in" && !untracked && hasTracker() && " Your location is shared with the office until you log out."}</DialogDescription>
        </DialogHeader>
        {way === "out" && !overtime && fullDayAt && new Date(fullDayAt) > new Date() && (
          <p className="flex items-start gap-2 rounded-xl bg-brand-orange/10 p-3 text-sm" role="alert">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-brand-orange" aria-hidden />
            You reach 8 hours at {time(fullDayAt)}. If you log out now, the day counts as a half day.
          </p>
        )}
        {way && <CameraPhoto preview={preview} onPhoto={setFile} />}
        {overtime && (
          <div className="grid gap-1.5">
            <Label htmlFor="ot-work">{way === "in" ? "What work will you do?" : "What work did you do?"}</Label>
            <Textarea id="ot-work" rows={2} maxLength={500} value={work} onChange={(e) => setWork(e.target.value)} />
          </div>
        )}
        <div className="flex items-start gap-2 rounded-xl border p-3 text-sm" role="status">
          <MapPin className={cn("mt-0.5 h-4 w-4 shrink-0", place ? "text-success" : "text-muted-foreground")} aria-hidden />
          <span className="min-w-0 flex-1">
            {problem ?? (place ? (address ?? `Location found, within ${Math.round(place.accuracy)} m`) : "Finding your location…")}
          </span>
          {problem && (
            <Button type="button" size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </Button>
          )}
        </div>
        <Button type="button" className="h-12 w-full text-base" disabled={!file || !place || send.isPending || (overtime && work.trim().length < 3)} onClick={() => send.mutate()}>
          {send.isPending ? <Loader2 className="mr-2 h-5 w-5 animate-spin" aria-hidden /> : way === "in" ? <LogIn className="mr-2 h-5 w-5" aria-hidden /> : <LogOut className="mr-2 h-5 w-5" aria-hidden />}
          {word}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

/** Shown after a login when the app could not open by itself: one tap turns the location on. */
function StartLocationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const start = useMutation({ mutationFn: startTracker, onSuccess: onClose, onError: (e) => toast.error("Location did not start", { description: friendlyError(e) }) });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Turn on location</DialogTitle>
          <DialogDescription>You are logged in. One more tap shares your location with the office until you log out.</DialogDescription>
        </DialogHeader>
        <Button type="button" className="h-12 w-full bg-brand-orange text-base text-white hover:bg-brand-orange/90" disabled={start.isPending} onClick={() => start.mutate()}>
          {start.isPending ? <Loader2 className="mr-2 h-5 w-5 animate-spin" aria-hidden /> : <MapPin className="mr-2 h-5 w-5" aria-hidden />}
          Turn on location
        </Button>
      </DialogContent>
    </Dialog>
  );
}

/** Whether this phone is sending its location, with a Start button when it is not. */
function TrackingRow({ sending, ended }: { sending: boolean; ended: boolean }) {
  const start = useMutation({ mutationFn: startTracker, onError: (e) => toast.error("Location did not start", { description: friendlyError(e) }) });
  return (
    <div className={cn("flex w-full flex-wrap items-center gap-3 border-t pt-3 text-sm", sending || ended ? "border-info/30" : "border-brand-orange/40")} role="status">
      <MapPin className={cn("h-5 w-5 shrink-0", sending ? "text-info" : "text-brand-orange")} aria-hidden />
      <span className="min-w-0 flex-1">{sending ? "Location is on until you log out." : ended ? "Location is off for the day." : "Location is not being sent."}</span>
      {!sending && !ended && (
        <Button type="button" className="h-11 bg-brand-orange px-6 text-white hover:bg-brand-orange/90" disabled={start.isPending} onClick={() => start.mutate()}>
          {start.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Start
        </Button>
      )}
    </div>
  );
}

/** The login or logout button with the state now. On the dashboard and on the module's own page. */
export function AttendanceCard({ link }: { link?: boolean }) {
  const [stamp, setStamp] = useState<{ way: "in" | "out"; overtime: boolean } | null>(null);
  // Kept while the dialog closes, so its words do not change on the way out.
  const [overtimeStamp, setOvertimeStamp] = useState(false);
  const ask = (way: "in" | "out", overtime: boolean) => {
    setOvertimeStamp(overtime);
    setStamp({ way, overtime });
  };
  const [startNeeded, setStartNeeded] = useState(false);
  const tracked = hasTracker();
  const { data, isLoading } = useQuery({
    queryKey: ["attendance", "mine", thisAttendanceMonth()],
    queryFn: () => fetchMyAttendance(thisAttendanceMonth()),
    // Looks again soon after Start, until the phone is heard.
    refetchInterval: (q) => (tracked && q.state.data?.open && !isSending(q.state.data.tracking) && q.state.data.tracking !== "ENDED" ? 15_000 : 300_000),
  });
  const open = data?.open;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!open) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [open]);
  const today = (data?.entries ?? []).filter((e) => e.day === data?.today && e.status !== "OPEN");
  const onOvertime = open?.kind === "OVERTIME";
  const dayOff = data?.day_off;
  const done = [sum(today) > 0 && `Worked ${hours(sum(today))} today`, overtimeOf(today) > 0 && `${sum(today) ? "o" : "O"}vertime ${hours(overtimeOf(today))}`].filter(Boolean).join(", ");
  return (
    <section className="mb-4 flex flex-wrap items-center gap-3 rounded-xl border border-info/30 bg-info/5 p-4" aria-label="Login and logout">
      <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-white", open ? "bg-brand-orange" : "bg-info")}>
        <Clock className="h-6 w-6" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-semibold">{open ? `${onOvertime ? "On overtime since" : "Logged in at"} ${time(open.in_at)}` : done || (dayOff ? `Day off: ${dayOff}` : "Not logged in")}</div>
        <div className="text-sm text-muted-foreground">
          {open ? `${hours(Math.max(0, Math.floor((Date.now() - new Date(open.in_at).getTime()) / 60_000)))} so far${data.full_day_at && new Date(data.full_day_at) > new Date() ? `, full day at ${time(data.full_day_at)}` : ""}` : dayOff ? (data.overtime.why ?? "Only overtime today.") : today.length ? (data?.overtime.why ?? "You can start overtime.") : "Log in with a photo when you start work."}
          {link && (
            <>
              {" · "}
              <Link to="/field/attendance" className="font-medium text-primary hover:underline">
                My calendar
              </Link>
            </>
          )}
        </div>
      </div>
      {/* On a day off there is no normal login. An overtime still open is ended first. */}
      {(open || !dayOff) && (
        <Button
          variant={!open && data?.overtime.can_start ? "outline" : "default"}
          className={cn("h-12 w-full px-6 text-base sm:w-auto", open && "bg-brand-orange text-white hover:bg-brand-orange/90")}
          disabled={isLoading || !data}
          onClick={() => ask(open ? "out" : "in", onOvertime)}
        >
          {open ? <LogOut className="mr-2 h-5 w-5" aria-hidden /> : <LogIn className="mr-2 h-5 w-5" aria-hidden />}
          {onOvertime ? "End overtime" : open ? "Log out" : "Log in"}
        </Button>
      )}
      {data?.overtime.can_start && (
        <Button className="h-12 w-full bg-brand-orange px-6 text-base text-white hover:bg-brand-orange/90 sm:w-auto" onClick={() => ask("in", true)}>
          <Clock className="mr-2 h-5 w-5" aria-hidden /> Start overtime
        </Button>
      )}
      {tracked && open && <TrackingRow sending={isSending(data.tracking)} ended={data.tracking === "ENDED"} />}
      <StampDialog way={stamp?.way ?? null} overtime={overtimeStamp} fullDayAt={data?.full_day_at} onClose={() => setStamp(null)} onStartNeeded={() => setStartNeeded(true)} />
      <StartLocationDialog open={startNeeded && !!open && !isSending(data.tracking)} onClose={() => setStartNeeded(false)} />
    </section>
  );
}

/** Totals of the month above a calendar. */
export function MonthTotals({ entries, days }: { entries: AttendanceEntry[]; days: StaffDay[] }) {
  const count = (of: (d: StaffDay) => boolean) => days.filter(of).length;
  const full = count((d) => d.status === "PRESENT");
  const half = count((d) => d.status === "HALF_DAY");
  const absent = count((d) => d.status === "ABSENT");
  // As the month counts them: without the permitted ones, nor those of field staff.
  const late = count((d) => d.late_no !== null);
  const ot = overtimeOf(entries) || days.reduce((n, d) => n + d.overtime_minutes, 0);
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      <span><strong className="tabular-nums">{full}</strong> full {full === 1 ? "day" : "days"}</span>
      <span><strong className="tabular-nums">{hours(days.reduce((n, d) => n + d.minutes, 0))}</strong> worked</span>
      {half > 0 && <span className="text-destructive"><strong className="tabular-nums">{half}</strong> half {half === 1 ? "day" : "days"}</span>}
      {absent > 0 && <span className="text-destructive"><strong className="tabular-nums">{absent}</strong> absent</span>}
      {late > 0 && <span className="text-brand-orange"><strong className="tabular-nums">{late}</strong> late or left early</span>}
      {ot > 0 && <span className="text-brand-orange"><strong className="tabular-nums">{hours(ot)}</strong> overtime</span>}
    </div>
  );
}

/** Field staff's own month. `openDay` is a day that an alert asks them to correct. */
export function MyAttendance({ openDay }: { openDay?: string }) {
  const { user } = useAuth();
  const [month, setMonth] = useState(() => (openDay ? attendanceMonthOf(openDay) : thisAttendanceMonth()));
  const [day, setDay] = useState(openDay);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "mine", month], queryFn: () => fetchMyAttendance(month) });
  const { data: asked } = useQuery({ queryKey: ["attendance", "requests", "mine", month], queryFn: () => fetchMyAttendanceRequests(month) });
  const info = data?.days.find((d) => d.day === day);
  return (
    <>
      <AttendanceCard />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <MonthPicker attendance month={month} onChange={setMonth} />
        {data && <MonthTotals entries={data.entries} days={data.days} />}
      </div>
      {isLoading ? <LoadingState label="Loading your calendar…" /> : !data ? <ErrorState error={error} onRetry={() => refetch()} /> : (
        <div className="grid gap-4">
          <MonthCalendar today={data.today} entries={data.entries} days={data.days} onOpen={(d) => setDay(d.day)} />
          <DaysToAsk days={data.days} />
          {asked && <MyAttendanceRequests rows={asked.requests} today={asked.today} />}
        </div>
      )}
      <EntryDialog shown={info ? { name: user?.name ?? "My day", day: info, entries: (data?.entries ?? []).filter((e) => e.day === info.day) } : null} startFix={!!openDay && day === openDay} onClose={() => setDay(undefined)} />
    </>
  );
}

/** Office and production staff's own month, from the office machine. They ask here for corrections and leave. */
export function OfficeAttendance({ openDay }: { openDay?: string }) {
  const { user } = useAuth();
  const [month, setMonth] = useState(() => (openDay ? attendanceMonthOf(openDay) : thisAttendanceMonth()));
  const [day, setDay] = useState(openDay);
  const [leave, setLeave] = useState(false);
  const [permit, setPermit] = useState(false);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "requests", "mine", month], queryFn: () => fetchMyAttendanceRequests(month), refetchInterval: 300_000 });
  const info = data?.days.find((d) => d.day === day);
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <MonthPicker attendance month={month} onChange={setMonth} />
        {!!data?.days.length && <MonthTotals entries={[]} days={data.days} />}
        <div className="flex flex-wrap gap-2 sm:ml-auto">
          <Button variant="outline" onClick={() => setPermit(true)}><Clock aria-hidden /> Late or early permission</Button>
          <Button onClick={() => setLeave(true)}><CalendarOff aria-hidden /> Ask for leave</Button>
        </div>
      </div>
      {data && <p className="mb-3 text-sm text-muted-foreground">Your day is from <strong>{clockOf(data.timing.in)}</strong> to <strong>{clockOf(data.timing.out)}</strong>. The first 3 late or early days of a month are free, and after them every third one is absent.</p>}
      {isLoading ? <LoadingState label="Loading your calendar…" /> : !data ? <ErrorState error={error} onRetry={() => refetch()} /> : (
        <div className="grid gap-4">
          {data.days.length ? (
            <MonthCalendar today={data.today} entries={[]} days={data.days} onOpen={(d) => setDay(d.day)} />
          ) : (
            <EmptyState icon={Clock} title={data.linked ? "No punches this month" : "Your number on the office machine is not linked yet"} description={data.linked ? undefined : "Ask Cost Control to link it. Your days then show here."} />
          )}
          <DaysToAsk days={data.days} />
          <MyAttendanceRequests rows={data.requests} today={data.today} />
        </div>
      )}
      <EntryDialog shown={info ? { name: user?.name ?? "My day", day: info, entries: [] } : null} startFix={!!openDay && day === openDay} onClose={() => setDay(undefined)} />
      {leave && <AskOfficeLeave onClose={() => setLeave(false)} />}
      {permit && <PermissionDialog kind="LATE" timing={data?.timing} onClose={() => setPermit(false)} />}
    </>
  );
}

/* ------------------------------------------------------------------ the office */

const COLUMNS = ["Person", "Role", "Date", "Status", "Review"] as const;

/** Field staff's logins on the phone for a month, with photos and places, for the office to look at. */
export function AttendanceReview({ canReview }: { canReview?: boolean }) {
  const [month, setMonth] = useState(thisAttendanceMonth);
  const [shown, setShown] = useState<Shown | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "all", month], queryFn: () => fetchAttendance(month) });
  const entries = data?.entries ?? [];
  const t = useTableTools(
    entries,
    {
      Person: (e) => e.user.name,
      Role: (e) => roleLabel(e.user.role as UserRole),
      Date: { date: (e) => e.day },
      Hours: { number: (e) => (e.minutes == null ? null : Math.round(countedOf(e) / 6) / 10) },
      Status: (e) => (e.status === "OPEN" ? "Logged in" : e.half_day || isMissed(e) ? "Half day" : "Complete"),
      Review: (e) => (e.reviewed_at ? "Reviewed" : "Not reviewed"),
    },
    { label: "logins", more: (e) => `${e.in_address ?? ""} ${e.out_address ?? ""}` },
  );
  const open = (e: AttendanceEntry) => setShown({ name: e.user.name, entries: [e] });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <MonthPicker attendance month={month} onChange={setMonth} />
        <Button
          variant="outline"
          className="sm:ml-auto"
          disabled={!t.rows.length}
          onClick={() =>
            exportRows(`attendance-${month}.xlsx`, "Attendance", t.rows.map((e) => ({
              Person: e.user.name,
              Role: roleLabel(e.user.role as UserRole),
              Date: e.day,
              Login: time(e.in_at),
              "Login place": e.in_address ?? `${e.in_lat}, ${e.in_lng}`,
              Logout: time(e.out_at),
              "Logout place": e.out_address ?? (e.out_lat != null ? `${e.out_lat}, ${e.out_lng}` : ""),
              Hours: e.minutes != null ? Math.round((countedOf(e) / 60) * 100) / 100 : null,
              Status: dutyStatus(e),
              Reviewed: e.reviewed_at ? "Yes" : "No",
              Note: e.review_note ?? "",
            }))).catch(() => toast.error("Could not make the Excel file"))
          }
        >
          <Download className="mr-1.5 h-4 w-4" aria-hidden /> Excel
        </Button>
      </div>

      {isLoading ? (
        <LoadingState label="Loading attendance…" />
      ) : !data ? (
        <ErrorState error={error} onRetry={() => refetch()} />
      ) : (
        <div className="grid gap-6">
          {entries.length === 0 ? (
            <EmptyState icon={Clock} title="No logins on the phone this month" />
          ) : (
            <section className="grid gap-3">
              {t.bar}
              <div className="surface-panel overflow-hidden p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      {COLUMNS.slice(0, 3).map((c) => <TableHead key={c} className="whitespace-nowrap">{c} {t.filter(c)}</TableHead>)}
                      <TableHead>Login</TableHead>
                      <TableHead>Logout</TableHead>
                      <TableHead className="whitespace-nowrap text-right">Hours {t.filter("Hours")}</TableHead>
                      {COLUMNS.slice(3).map((c) => <TableHead key={c} className="whitespace-nowrap">{c} {t.filter(c)}</TableHead>)}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {t.rows.map((e) => (
                      <TableRow key={e.id} {...rowOpen(() => open(e))} className={ROW_CLASS}>
                        <TableCell>
                          <button type="button" className="font-medium text-primary hover:underline" onClick={(ev) => { ev.stopPropagation(); open(e); }}>
                            {e.user.name}
                          </button>
                        </TableCell>
                        <TableCell className="text-xs">{roleLabel(e.user.role as UserRole)}</TableCell>
                        <TableCell className="whitespace-nowrap text-xs">{dayName(e.day)}</TableCell>
                        <TableCell className="text-xs">
                          <span className="tabular-nums">{time(e.in_at)}</span>
                          <span className="block max-w-[14rem] truncate text-muted-foreground" title={e.in_address ?? undefined}>{e.in_address}</span>
                        </TableCell>
                        <TableCell className="text-xs">
                          <span className="tabular-nums">{time(e.out_at)}</span>
                          <span className="block max-w-[14rem] truncate text-muted-foreground" title={e.out_address ?? undefined}>{e.out_address}</span>
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">{e.minutes != null ? hours(countedOf(e)) : "—"}</TableCell>
                        <TableCell><StatusBadge entry={e} /></TableCell>
                        <TableCell className="text-xs">{e.reviewed_at ? "Reviewed" : "Not reviewed"}</TableCell>
                      </TableRow>
                    ))}
                    {t.rows.length === 0 && (
                      <TableRow><TableCell colSpan={8} className="p-6 text-center text-muted-foreground">Nothing matches your search and filters.</TableCell></TableRow>
                    )}
                  </TableBody>
                </Table>
              </div>
            </section>
          )}
        </div>
      )}
      <EntryDialog shown={shown} canReview={canReview} onClose={() => setShown(null)} />
    </>
  );
}
