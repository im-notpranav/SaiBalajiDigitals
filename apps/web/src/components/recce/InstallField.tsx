import { NameText } from "@/components/common/NameText";
import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronRight,
  Hammer,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { CallLink, MapLink } from "@/components/common/ContactLinks";
import {
  fetchInstalls,
  measurementNo,
  uploadAfterPhoto,
  type InstallRow,
  type Recce,
} from "@/api/recces";
import { useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { finishPhoto, loadPhoto, takeLocation, type Fix } from "@/lib/recce-photo";
import { cn } from "@/lib/utils";
import { PickButtons, Thumb } from "./ReccePhotoBits";
import { RecceFiles } from "./RecceFiles";
import { DueDate } from "./RecceTaskBits";
import { afterStamp } from "./InstallSection";

/**
 * Installations for a Paster or Helper (owner, 2026-12-27): pick the measurement by its number,
 * send its after photo, then download the PPT with the photos in it.
 */

const dayText = (s: string) =>
  new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

/** One installation in a list, with the map and call buttons beside the link. */
export function InstallCard({ r }: { r: InstallRow }) {
  const finished = !!r.install.finished_at;
  return (
    <li className="flex items-center gap-2 pr-3">
      <Link
        to="/field/installations/$id"
        params={{ id: String(r.id) }}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 transition hover:bg-muted/50"
      >
        {finished ? (
          <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
        ) : (
          <Hammer className="h-5 w-5 shrink-0 text-orange-600" />
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{r.store_name}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {[r.recce_no, r.area_name, r.client_label].filter(Boolean).join(" · ")}
          </span>
          <span className="flex flex-wrap items-center gap-x-3 text-xs">
            <span className="font-medium tabular-nums">
              {r.done} of {r.works} done
            </span>
            {r.redo > 0 && (
              <span className="font-medium text-amber-700 dark:text-amber-400">
                {r.redo} to redo
              </span>
            )}
            {!finished && <DueDate due={r.install.due_date} />}
          </span>
        </span>
      </Link>
      {!finished && <MapLink store={r} />}
      {!finished && r.manager_phone && (
        <CallLink phone={r.manager_phone} name={r.manager_name || r.store_name} />
      )}
      {finished && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
    </li>
  );
}

/** On My Work, so an installation is on the first screen they open. */
export function InstallTodo() {
  const { data } = useQuery({
    queryKey: ["installs", "todo"],
    queryFn: () => fetchInstalls({ state: "open", page_size: 20 }),
    refetchInterval: 120_000,
  });
  if (!data?.installs.length) return null;
  return (
    <div className="surface-panel mb-4 overflow-hidden">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <p className="text-sm font-semibold">Installations to do ({data.total})</p>
        <Link to="/field/installations" className="text-xs text-primary underline">
          All installations
        </Link>
      </div>
      <ul className="divide-y">
        {data.installs.map((r) => (
          <InstallCard key={r.id} r={r} />
        ))}
      </ul>
    </div>
  );
}

/** The PPT opens with the store details and the inside photos, then one slide per measurement. */
const FIRST_WORK_SLIDE = 3;

/** A location older than this is taken again. */
const FIX_MS = 5 * 60_000;

/** One installation: the numbers to pick from, the measurement picked, and the report. */
export function InstallWork({ recce: r }: { recce: Recce }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const install = r.install!;
  const mine = install.people.some((p) => p.id === user?.id);
  const finished = !!install.finished_at;
  const firstOpen = r.works.findIndex((w) => !w.after_at);
  const [at, setAt] = useState(Math.max(0, firstOpen));
  const [busy, setBusy] = useState<string | null>(null);
  const fix = useRef<{ at: number; fix: Fix } | null>(null);
  const index = Math.min(at, r.works.length - 1);
  const w = r.works[index];
  const done = r.works.filter((x) => x.after_at).length;

  /** Where the phone is now; null when it will not say, which never stops the photo. */
  const whereNow = async (): Promise<Fix | null> => {
    if (fix.current && Date.now() - fix.current.at < FIX_MS) return fix.current.fix;
    try {
      const f = await takeLocation(undefined, 10_000);
      fix.current = { at: Date.now(), fix: f };
      return f;
    } catch {
      return null;
    }
  };

  const pick = async (file: File) => {
    const no = measurementNo(r.recce_no, index);
    setBusy("Getting the location…");
    try {
      const [bmp, here] = await Promise.all([loadPhoto(file), whereNow()]);
      setBusy("Preparing the photo…");
      const blob = await finishPhoto(bmp, {
        store: r.store_name,
        area: r.area_name,
        address: r.address ?? "",
        lat: here?.lat ?? null,
        lng: here?.lng ?? null,
        accuracy: here?.accuracy ?? null,
        when: new Date(),
        by: user?.name ?? "",
        label: `After ${no}`,
      });
      bmp.close();
      const out = await uploadAfterPhoto(r.id, w.id, blob, (pct) => setBusy(`Uploading ${pct}%`));
      qc.setQueryData(["recce", r.id], out);
      qc.invalidateQueries({ queryKey: ["installs"] });
      const next = out.works.findIndex((x) => !x.after_at);
      if (next >= 0) {
        toast.success(`${no} saved. Next: ${measurementNo(r.recce_no, next)}.`);
        setAt(next);
      } else toast.success("All after photos are in. Download the updated PPT below.");
    } catch (e) {
      toast.error(friendlyError(e, (e as Error).message));
      // It may have been changed or finished by someone else meanwhile.
      qc.invalidateQueries({ queryKey: ["recce", r.id] });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 pb-24">
      <div className="surface-panel space-y-2 p-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="font-semibold">{r.store_name}</div>
            <div className="text-sm text-muted-foreground">
              <NameText>{r.area_name}</NameText> · {r.client_label}
            </div>
            {r.address && (
              <div className="break-words text-sm text-muted-foreground">{r.address}</div>
            )}
            {!finished && <DueDate due={install.due_date} />}
          </div>
          <MapLink store={r} />
          {r.manager_phone && (
            <CallLink phone={r.manager_phone} name={r.manager_name || r.store_name} />
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Asked by {install.requested_by.name}
          {install.requested_by.phone && (
            <>
              {" · "}
              <a className="text-primary underline" href={`tel:${install.requested_by.phone}`}>
                {install.requested_by.phone}
              </a>
            </>
          )}
          {install.people.length > 1 &&
            ` · With ${install.people
              .filter((p) => p.id !== user?.id)
              .map((p) => p.name)
              .join(", ")}`}
        </p>
        {install.notes && (
          <p className="whitespace-pre-wrap rounded-md bg-muted/60 p-2.5 text-sm">
            {install.notes}
          </p>
        )}
        {!finished &&
          (r.purged_at ? (
            <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> The Recce&rsquo;s photos were
              cleared after 60 days. You can still send the after photos, but the PPT can no longer
              be made.
            </p>
          ) : (
            r.clears_at && (
              <p className="text-xs text-muted-foreground">
                Finish before {dayText(r.clears_at)} to have the photos in the PPT.
              </p>
            )
          ))}
      </div>

      <section className="surface-panel space-y-4 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">
            {finished ? "Installed" : "Pick the measurement number"}
          </h2>
          <span className="text-xs font-medium tabular-nums text-muted-foreground">
            {done} of {r.works.length} done
          </span>
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Measurements">
          {r.works.map((x, n) => (
            <button
              key={x.id}
              type="button"
              aria-pressed={n === index}
              aria-label={`Measurement ${n + 1}, ${x.after_at ? "done" : x.redo_reason ? "to redo" : "to do"}`}
              disabled={!!busy}
              onClick={() => setAt(n)}
              className={cn(
                "inline-flex h-11 min-w-14 items-center justify-center gap-1 rounded-lg border px-3 font-mono text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                x.after_at
                  ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
                  : x.redo_reason
                    ? "border-amber-400 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                    : "bg-card",
                n === index && "ring-2 ring-orange-500",
              )}
            >
              {x.after_at ? (
                <Check className="h-3.5 w-3.5" />
              ) : x.redo_reason ? (
                <RotateCcw className="h-3.5 w-3.5" />
              ) : null}
              {String(n + 1).padStart(2, "0")}
            </button>
          ))}
        </div>

        {w && (
          <div className="space-y-3 border-t pt-4">
            <div>
              <div className="font-mono text-xs text-muted-foreground">
                {measurementNo(r.recce_no, index)} · PPT slide {index + FIRST_WORK_SLIDE}
              </div>
              <div className="font-semibold"><NameText>{w.media_name}</NameText></div>
              <div className="text-sm text-muted-foreground">
                {[w.placement, `H ${w.height_in} × W ${w.width_in} in × ${w.qty}`]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
            </div>
            {w.redo_reason && (
              <p className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <RotateCcw className="mt-0.5 h-4 w-4 shrink-0" /> Do again: {w.redo_reason}
              </p>
            )}
            <div className="grid grid-cols-2 gap-3">
              <figure>
                <Thumb recceId={r.id} photo={w.photo} className="h-44 w-full sm:h-56" />
                <figcaption className="mt-1 text-center text-xs text-muted-foreground">
                  Before
                </figcaption>
              </figure>
              <figure>
                <Thumb
                  recceId={r.id}
                  photo={w.after}
                  className={cn("h-44 w-full sm:h-56", w.after && !w.after_at && "opacity-50")}
                />
                <figcaption className="mt-1 text-center text-xs text-muted-foreground">
                  {w.after_at
                    ? `After, by ${w.after_by ?? "someone"}`
                    : w.after
                      ? "Sent back"
                      : "After photo needed"}
                </figcaption>
              </figure>
            </div>
            {mine && !finished && (
              <div className="space-y-1.5">
                <p className="text-sm font-medium">
                  {w.after_at ? "Replace the after photo" : "Add the after photo"}
                </p>
                {busy ? (
                  <div
                    className="flex h-11 items-center justify-center gap-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    <Loader2 className="h-4 w-4 animate-spin" /> {busy}
                  </div>
                ) : (
                  <PickButtons onPick={(f) => void pick(f)} />
                )}
              </div>
            )}
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-xl border p-3">
        <h2 className="text-sm font-semibold">Updated PDF and PPT</h2>
        <p className="text-xs text-muted-foreground">
          {done === 0
            ? "The after photos appear in these once you add them."
            : `These have the after photos of ${done} of ${r.works.length} ${r.works.length === 1 ? "measurement" : "measurements"}.`}
        </p>
        <RecceFiles key={afterStamp(r)} recce={r} />
      </section>
    </div>
  );
}
