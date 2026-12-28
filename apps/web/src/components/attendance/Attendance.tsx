import { ROW_CLASS, rowOpen } from "@/hooks/useRowLink";
import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { AlertTriangle, Camera, ChevronLeft, ChevronRight, Clock, Download, Loader2, LogIn, LogOut, MapPin } from "lucide-react";
import { toast } from "sonner";
import {
  attendanceAddress,
  attendancePhotoUrl,
  fetchAttendance,
  fetchMyAttendance,
  fetchPersonDays,
  reviewAttendance,
  stampAttendance,
  type AttendanceEntry,
  type DayStatus,
  type FieldDay,
} from "@/api/attendance";
import type { TrackStatus } from "@/api/tracking";
import { useTableTools } from "@/components/common/TableTools";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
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
/** Duty hours only; overtime is counted apart. */
const sum = (rows: AttendanceEntry[]) => rows.reduce((n, e) => n + (e.kind === "DUTY" ? (e.minutes ?? 0) : 0), 0);
const overtimeOf = (rows: AttendanceEntry[]) => rows.reduce((n, e) => n + (e.overtime && e.overtime.status !== "REJECTED" ? e.overtime.minutes : 0), 0);
/** Any proper logout makes a full day; a missed one alone, a half day (owner, 2026-12-27). */
const isHalfDay = (rows: AttendanceEntry[]) => {
  const duty = rows.filter((e) => e.kind === "DUTY");
  return duty.some((e) => e.status === "NO_LOGOUT") && !duty.some((e) => e.status !== "NO_LOGOUT");
};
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
  if (e.status === "NO_LOGOUT") return <Badge className="bg-destructive/15 text-destructive hover:bg-destructive/15">No logout, half day</Badge>;
  return <Badge className="bg-success/15 text-success hover:bg-success/15">{e.out_corrected ? "Logout entered" : "Complete"}</Badge>;
}

export function MonthPicker({ month, onChange }: { month: string; onChange: (m: string) => void }) {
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
      </span>
      <Button type="button" size="icon" variant="outline" className="h-10 w-10" disabled={month >= thisMonth()} onClick={() => step(1)} aria-label="Next month">
        <ChevronRight className="h-4 w-4" aria-hidden />
      </Button>
    </div>
  );
}

/**
 * One colour for each kind of day (owner, 2026-12-28), the same in the Excel files. The fills are
 * light with dark text, so they read the same in the light and the dark theme.
 */
const DAY_KINDS: { status: DayStatus; label: string; fill: string }[] = [
  { status: "PRESENT", label: "Present", fill: "bg-emerald-300 text-emerald-950" },
  { status: "HALF_DAY", label: "Half day", fill: "bg-amber-300 text-amber-950" },
  { status: "ABSENT", label: "Absent", fill: "bg-red-400 text-red-950" },
  { status: "ON_LEAVE", label: "On leave", fill: "bg-violet-300 text-violet-950" },
  { status: "DAY_OFF", label: "Off", fill: "bg-slate-300 text-slate-900" },
  { status: "OVERTIME", label: "Overtime", fill: "bg-sky-400 text-sky-950" },
];
const kindOf = (s: DayStatus) => DAY_KINDS.find((k) => k.status === s)!;

/** A login and its logout in a date box. */
function BoxTimes({ from, to, open }: { from: string; to: string | null; open?: boolean }) {
  const at = (iso: string) => {
    const d = new Date(iso);
    return <>{format(d, "h:mm")}<span className="sm:ml-0.5">{format(d, "aaa")}</span></>;
  };
  return (
    <>
      <span className="block whitespace-nowrap"><span className="hidden sm:inline">In </span>{at(from)}</span>
      <span className="block whitespace-nowrap">{to ? <><span className="hidden sm:inline">Out </span>{at(to)}</> : open ? "Now" : "No out"}</span>
    </>
  );
}

/**
 * One person's month: each date filled with the colour of its status, and the time of every login
 * and logout. Overtime on a worked day is a blue strip in the box. A day opens its entries.
 */
function MonthCalendar({ month, today, entries, days, onOpen }: { month: string; today: string; entries: AttendanceEntry[]; days: FieldDay[]; onOpen: (day: string) => void }) {
  const first = new Date(`${month}-01T00:00:00`);
  const count = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // weeks start on Monday
  const byDay = new Map<string, AttendanceEntry[]>();
  for (const e of entries) byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
  const known = new Map(days.map((d) => [d.day, d]));

  const boxes = Array.from({ length: count }, (_, i) => {
    const day = `${month}-${String(i + 1).padStart(2, "0")}`;
    const list = byDay.get(day) ?? [];
    const info = known.get(day);
    const duty = list.filter((e) => e.kind === "DUTY");
    // The person's own entries hold overtime still waiting for approval; the office's list has none,
    // so there it comes from the day's approved overtime.
    const own = list.filter((e) => e.kind === "OVERTIME" && e.overtime?.status !== "REJECTED");
    const overtime = own.length
      ? own.map((e) => ({ in_at: e.in_at, out_at: e.out_at, minutes: e.overtime?.minutes ?? 0, open: e.status === "OPEN", waiting: e.overtime?.status === "PENDING" }))
      : (info?.overtime ?? []).map((o) => ({ ...o, open: false, waiting: false }));
    const status: DayStatus | null = duty.length ? (isHalfDay(duty) ? "HALF_DAY" : "PRESENT") : overtime.length ? "OVERTIME" : (info?.status ?? null);
    return { day, number: i + 1, list, duty, overtime, status, day_off: info?.day_off ?? null };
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
        {Array.from({ length: lead }, (_, i) => (
          <div key={`x${i}`} aria-hidden />
        ))}
        {boxes.map(({ day, number, list, duty, overtime, status, day_off }) => {
          const worked = sum(duty);
          const said = [
            status && kindOf(status).label,
            day_off,
            ...duty.map((e) => `login ${time(e.in_at)}, logout ${e.out_at ? time(e.out_at) : "none"}`),
            ...overtime.map((o) => `overtime ${time(o.in_at)} to ${o.out_at ? time(o.out_at) : "no logout"}${o.waiting ? ", waiting for approval" : ""}`),
          ].filter(Boolean);
          return (
            <button
              key={day}
              type="button"
              disabled={!list.length}
              onClick={() => onOpen(day)}
              aria-label={`${dayName(day)}${said.length ? `: ${said.join(", ")}` : ""}`}
              title={day_off ?? undefined}
              className={cn(
                "flex min-h-[4.75rem] min-w-0 flex-col items-stretch gap-0.5 overflow-hidden rounded-[4px] p-0.5 text-left text-[9px] leading-tight tracking-tight tabular-nums transition-[filter] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-[6.5rem] sm:rounded-lg sm:p-2 sm:text-xs sm:tracking-normal",
                status ? kindOf(status).fill : "bg-muted/30 text-muted-foreground",
                list.length > 0 && "hover:brightness-95",
                day === today && "ring-2 ring-primary ring-offset-1 ring-offset-background",
              )}
            >
              <span className="flex items-baseline justify-between gap-1 sm:px-0.5">
                <span className="text-xs font-bold">{number}</span>
                {status && <span className="hidden truncate font-medium sm:inline">{kindOf(status).label}</span>}
              </span>
              {duty.map((e) => (
                <span key={e.id} className="sm:px-0.5"><BoxTimes from={e.in_at} to={e.out_at} open={e.status === "OPEN"} /></span>
              ))}
              {worked > 0 && <span className="font-bold sm:px-0.5">{hours(worked)}</span>}
              {overtime.map((o) => (
                <span key={o.in_at} className={cn("rounded sm:px-0.5", duty.length > 0 && kindOf("OVERTIME").fill)}>
                  <span className="block font-bold">OT{o.minutes > 0 && ` ${hours(o.minutes)}`}</span>
                  <BoxTimes from={o.in_at} to={o.out_at} open={o.open} />
                  {o.waiting && <span className="hidden sm:block">Waiting for approval</span>}
                </span>
              ))}
              {!list.length && !overtime.length && status && <span className="mt-auto truncate px-0.5 font-medium sm:hidden">{status === "ON_LEAVE" ? "Leave" : kindOf(status).label}</span>}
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

/** A day's or a single entry's logins, with photos and places. The office reviews them here. */
function EntryDialog({ entries, canReview, onClose }: { entries: AttendanceEntry[] | null; canReview?: boolean; onClose: () => void }) {
  return (
    <Dialog open={!!entries?.length} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        {entries?.[0] && (
          <>
            <DialogHeader>
              <DialogTitle>{entries[0].user.name}</DialogTitle>
              <DialogDescription>
                {dayName(entries[0].day)} · {hours(sum(entries))}
                {overtimeOf(entries) > 0 && ` · overtime ${hours(overtimeOf(entries))}`}
              </DialogDescription>
            </DialogHeader>
            {entries.map((e) => (
              <div key={e.id} className="grid gap-3">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <StatusBadge entry={e} />
                  {(e.overtime?.minutes ?? e.minutes) != null && <span className="font-medium tabular-nums">{hours((e.overtime?.minutes ?? e.minutes)!)}</span>}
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
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ReviewForm({ entry: e, onDone }: { entry: AttendanceEntry; onDone: () => void }) {
  const qc = useQueryClient();
  const missing = e.status === "NO_LOGOUT";
  const [fix, setFix] = useState(missing);
  const [outAt, setOutAt] = useState(e.out_at ? format(new Date(e.out_at), "yyyy-MM-dd'T'HH:mm") : `${format(new Date(e.in_at), "yyyy-MM-dd")}T18:00`);
  const [note, setNote] = useState(e.review_note ?? "");
  const save = useMutation({
    mutationFn: () => reviewAttendance(e.id, { ...(fix && { out_at: new Date(outAt).toISOString() }), note: note.trim() || undefined }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["attendance"] });
      toast.success(fix ? "Logout time saved" : "Marked as reviewed");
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
      {fix && (
        <div className="grid gap-1.5">
          <Label htmlFor={`out-${e.id}`}>Logout time</Label>
          <Input id={`out-${e.id}`} type="datetime-local" required value={outAt} onChange={(ev) => setOutAt(ev.target.value)} className="max-w-xs" />
        </div>
      )}
      <div className="grid gap-1.5">
        <Label htmlFor={`note-${e.id}`}>{fix ? "Reason" : "Note (optional)"}</Label>
        <Textarea id={`note-${e.id}`} rows={2} maxLength={300} required={fix} value={note} onChange={(ev) => setNote(ev.target.value)} />
      </div>
      <DialogFooter>
        {!missing && (
          <Button type="button" variant="ghost" onClick={() => setFix((v) => !v)}>
            {fix ? "Keep the logout time" : "Correct the logout time"}
          </Button>
        )}
        <Button type="submit" disabled={save.isPending || (fix && (!outAt || !note.trim()))}>
          {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
          {fix ? "Save logout time" : "Mark reviewed"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/* ------------------------------------------------------------------ the field person */

/**
 * Photo first (it opens the camera), the place found meanwhile, then one press to send both.
 * Overtime also asks what the work is.
 */
function StampDialog({ way, overtime, onClose, onStartNeeded }: { way: "in" | "out" | null; overtime: boolean; onClose: () => void; onStartNeeded: () => void }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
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
  const stampLabel = `${overtime ? "Overtime " : ""}${way === "in" ? "login" : "logout"}`.replace(/^l/, "L");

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
      return stampAttendance(way!, photo, place!, overtime ? work.trim() : undefined);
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
      // The app may not open here (too long since the tap): the person is then asked to tap.
      if (way === "in") void startTrackerAfterLogin().then((started) => !started && onStartNeeded());
      else stopTrackerAfterLogout();
    },
    onError: (e) => toast.error(`Could not ${word.toLowerCase()}`, { description: friendlyError(e) }),
  });

  return (
    <Dialog open={!!way} onOpenChange={(o) => !o && !send.isPending && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{word}</DialogTitle>
          <DialogDescription>{overtime ? "Take a photo and write the work." : "Take a photo."} Your place and the time are saved with it.{way === "in" && hasTracker() && " Your location is shared with the office until you log out."}</DialogDescription>
        </DialogHeader>
        <input
          ref={input}
          type="file"
          accept="image/*"
          capture="user"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) setFile(f);
          }}
        />
        {preview ? (
          <button type="button" onClick={() => input.current?.click()} className="relative block w-full overflow-hidden rounded-xl border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <img src={preview} alt="Your photo" className="h-64 w-full bg-muted/40 object-contain" />
            <span className="absolute bottom-2 right-2 rounded-full bg-card px-3 py-1 text-xs font-medium shadow">Take again</span>
          </button>
        ) : (
          <Button type="button" variant="outline" className="h-40 w-full flex-col gap-2 rounded-xl border-dashed text-base" onClick={() => input.current?.click()}>
            <Camera className="h-8 w-8 text-primary" aria-hidden /> Take photo
          </Button>
        )}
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
    queryKey: ["attendance", "mine", thisMonth()],
    queryFn: () => fetchMyAttendance(thisMonth()),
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
          {open ? `${hours(Math.max(0, Math.floor((Date.now() - new Date(open.in_at).getTime()) / 60_000)))} so far` : dayOff ? (data.overtime.why ?? "Only overtime today.") : today.length ? (data?.overtime.why ?? "You can start overtime.") : "Log in with a photo when you start work."}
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
      <StampDialog way={stamp?.way ?? null} overtime={overtimeStamp} onClose={() => setStamp(null)} onStartNeeded={() => setStartNeeded(true)} />
      <StartLocationDialog open={startNeeded && !!open && !isSending(data.tracking)} onClose={() => setStartNeeded(false)} />
    </section>
  );
}

/** Totals of the month above a calendar. */
function MonthTotals({ entries }: { entries: AttendanceEntry[] }) {
  const days = new Map<string, AttendanceEntry[]>();
  for (const e of entries) if (e.kind === "DUTY") days.set(e.day, [...(days.get(e.day) ?? []), e]);
  const half = [...days.values()].filter(isHalfDay).length;
  const ot = overtimeOf(entries);
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
      <span><strong className="tabular-nums">{days.size - half}</strong> full {days.size - half === 1 ? "day" : "days"}</span>
      <span><strong className="tabular-nums">{hours(sum(entries))}</strong> worked</span>
      {half > 0 && <span className="text-destructive"><strong className="tabular-nums">{half}</strong> half {half === 1 ? "day" : "days"}, no logout</span>}
      {ot > 0 && <span className="text-brand-orange"><strong className="tabular-nums">{hours(ot)}</strong> overtime</span>}
    </div>
  );
}

export function MyAttendance() {
  const [month, setMonth] = useState(thisMonth);
  const [day, setDay] = useState<string | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "mine", month], queryFn: () => fetchMyAttendance(month) });
  return (
    <>
      <AttendanceCard />
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <MonthPicker month={month} onChange={setMonth} />
        {data && <MonthTotals entries={data.entries} />}
      </div>
      {isLoading ? <LoadingState label="Loading your calendar…" /> : !data ? <ErrorState error={error} onRetry={() => refetch()} /> : <MonthCalendar month={month} today={data.today} entries={data.entries} days={data.days} onOpen={setDay} />}
      <EntryDialog entries={day ? (data?.entries ?? []).filter((e) => e.day === day) : null} onClose={() => setDay(null)} />
    </>
  );
}

/* ------------------------------------------------------------------ the office */

const COLUMNS = ["Person", "Role", "Date", "Status", "Review"] as const;

/** Everyone's logins for a month; pick one person to see their calendar. */
export function AttendanceReview({ canReview }: { canReview?: boolean }) {
  const [month, setMonth] = useState(thisMonth);
  const [who, setWho] = useState("");
  const [shown, setShown] = useState<AttendanceEntry[] | null>(null);
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["attendance", "all", month], queryFn: () => fetchAttendance(month) });
  const names = [...new Set([...(data?.people ?? []).map((p) => p.name), ...(data?.entries ?? []).map((e) => e.user.name)])].sort();
  const entries = (data?.entries ?? []).filter((e) => !who || e.user.name === who);
  const t = useTableTools(
    entries,
    {
      Person: (e) => e.user.name,
      Role: (e) => roleLabel(e.user.role as UserRole),
      Date: { date: (e) => e.day },
      Hours: { number: (e) => (e.minutes == null ? null : Math.round(e.minutes / 6) / 10) },
      Status: (e) => (e.status === "OPEN" ? "Logged in" : e.status === "NO_LOGOUT" ? "Half day" : "Complete"),
      Review: (e) => (e.reviewed_at ? "Reviewed" : "Not reviewed"),
    },
    { label: "logins", more: (e) => `${e.in_address ?? ""} ${e.out_address ?? ""}` },
  );
  const open = (e: AttendanceEntry) => setShown([e]);
  const whoId = data?.people.find((p) => p.name === who)?.id ?? entries[0]?.user_id;
  const person = useQuery({ queryKey: ["attendance", "days", month, whoId], queryFn: () => fetchPersonDays(month, whoId!), enabled: !!who && !!whoId });

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <MonthPicker month={month} onChange={setMonth} />
        <Combobox value={who} onChange={setWho} options={names} placeholder="Everyone" emptyText="No one by that name" className="h-10 w-full sm:w-64" />
        {who && <Button variant="ghost" onClick={() => setWho("")}>Show everyone</Button>}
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
              Hours: e.minutes != null ? Math.round((e.minutes / 60) * 100) / 100 : null,
              Status: e.status === "OPEN" ? "Logged in" : e.status === "NO_LOGOUT" ? "No logout, half day" : "Complete",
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
          {data.missed.length > 0 && (
            <section aria-label="Logins without a logout" className="rounded-xl border border-destructive/30 bg-destructive/5 p-4">
              <h2 className="mb-2 flex items-center gap-2 font-semibold">
                <AlertTriangle className="h-4 w-4 text-destructive" aria-hidden /> {data.missed.length} without a logout, counted as half days
              </h2>
              <ul className="flex flex-wrap gap-2">
                {data.missed.map((e) => (
                  <li key={e.id}>
                    <Button size="sm" variant="outline" onClick={() => open(e)}>
                      {e.user.name} · {format(new Date(`${e.day}T00:00:00`), "dd MMM")}
                    </Button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {who && (
            <section className="grid gap-3">
              <MonthTotals entries={entries} />
              <MonthCalendar month={month} today={data.today} entries={[...entries].reverse()} days={person.data?.days ?? []} onOpen={(d) => setShown(entries.filter((e) => e.day === d).reverse())} />
            </section>
          )}
          {entries.length === 0 ? (
            <EmptyState icon={Clock} title="No logins this month" />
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
                        <TableCell className="text-right font-medium tabular-nums">{e.minutes != null ? hours(e.minutes) : "—"}</TableCell>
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
      <EntryDialog entries={shown} canReview={canReview} onClose={() => setShown(null)} />
    </>
  );
}
