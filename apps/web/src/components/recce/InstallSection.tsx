import { NameText } from "@/components/common/NameText";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Hammer, Loader2, RotateCcw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { PickList } from "@/components/common/PickList";
import { LoadingState } from "@/components/layout/PageStates";
import { todayIST } from "@/api/allocation";
import {
  askInstall,
  cancelInstall,
  fetchInstallPeople,
  measurementNo,
  redoInstallWork,
  reccePhotoUrl,
  type PhotoRef,
  type Recce,
  type RecceWork,
} from "@/api/recces";
import { isReadOnlyRole, useAuth } from "@/lib/auth-store";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import { Thumb } from "./ReccePhotoBits";
import { DueDate } from "./RecceTaskBits";

/**
 * The installation of a submitted recce, for the office (owner, 2026-12-27): ask for it and pick
 * the Pasters or Helpers, follow each measurement's after photo, and send one back with a reason.
 */

const dateText = (s: string) =>
  new Date(s).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** Changes whenever an after photo comes in or is sent back, so files made before are let go. */
export const afterStamp = (r: Recce) =>
  r.works.map((w) => `${w.after?.id ?? 0}:${w.after_at ?? ""}`).join("|");

export function InstallBadge({
  state,
  className,
}: {
  state: "OPEN" | "DONE" | null;
  className?: string;
}) {
  if (!state) return null;
  return (
    <Badge
      variant="outline"
      className={cn(
        "whitespace-nowrap",
        state === "DONE"
          ? "border-emerald-300 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300"
          : "border-orange-300 bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300",
        className,
      )}
    >
      <Hammer className="mr-1 h-3 w-3" /> {state === "DONE" ? "Installed" : "To install"}
    </Badge>
  );
}

export function InstallSection({ recce: r }: { recce: Recce }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [form, setForm] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const canChange = !isReadOnlyRole(user?.role);
  const i = r.install;
  const done = r.works.filter((w) => w.after_at).length;
  const saved = (out: Recce) => {
    qc.setQueryData(["recce", r.id], out);
    qc.invalidateQueries({ queryKey: ["recces"] });
    qc.invalidateQueries({ queryKey: ["installs"] });
  };
  const cancel = useMutation({
    mutationFn: () => cancelInstall(r.id),
    onSuccess: (out) => {
      toast.success("Installation cancelled.");
      setConfirm(false);
      saved(out);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });

  if (r.status !== "SUBMITTED" || (!i && (!canChange || !r.can_make))) return null;

  return (
    <section className="space-y-3 rounded-lg border p-3 text-sm" aria-label="Installation">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <Hammer className="h-4 w-4 text-orange-600" /> Installation
        </h3>
        {i && <InstallBadge state={i.finished_at ? "DONE" : "OPEN"} />}
        {i && (
          <span className="text-xs text-muted-foreground">
            {done} of {r.works.length} after photos in
          </span>
        )}
        {!form && canChange && !i?.finished_at && (
          <Button
            size="sm"
            variant={i ? "outline" : "default"}
            className="ml-auto"
            onClick={() => setForm(true)}
          >
            {i ? "Change" : "Request installation"}
          </Button>
        )}
      </div>

      {!i && !form && (
        <p className="text-xs text-muted-foreground">
          Pick a Paster or Helper to install these boards. They add an after photo for each
          measurement, and it goes into the PDF and PPT.
        </p>
      )}

      {form ? (
        <InstallForm
          recce={r}
          onClose={() => setForm(false)}
          onSaved={(out) => {
            setForm(false);
            saved(out);
          }}
        />
      ) : (
        i && (
          <>
            <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[8rem_1fr]">
              <dt className="text-muted-foreground">Given to</dt>
              <dd className="flex flex-wrap gap-x-3">
                {i.people.length === 0 && "Nobody"}
                {i.people.map((p) => (
                  <span key={p.id}>
                    {p.name}
                    {p.phone && (
                      <a
                        className="ml-1 text-primary underline-offset-2 hover:underline"
                        href={`tel:${p.phone}`}
                      >
                        {p.phone}
                      </a>
                    )}
                  </span>
                ))}
              </dd>
              <dt className="text-muted-foreground">Asked by</dt>
              <dd>
                {i.requested_by.name}, {dateText(i.created_at)}
              </dd>
              {i.finished_at ? (
                <>
                  <dt className="text-muted-foreground">Finished</dt>
                  <dd>{dateText(i.finished_at)}</dd>
                </>
              ) : (
                i.due_date && (
                  <>
                    <dt className="text-muted-foreground">Install by</dt>
                    <dd>
                      <DueDate due={i.due_date} />
                    </dd>
                  </>
                )
              )}
              {i.notes && (
                <>
                  <dt className="text-muted-foreground">Note</dt>
                  <dd className="whitespace-pre-wrap">{i.notes}</dd>
                </>
              )}
            </dl>
            <ul className="divide-y rounded-lg border">
              {r.works.map((w, n) => (
                <WorkRow
                  key={w.id}
                  recce={r}
                  work={w}
                  index={n}
                  canChange={canChange}
                  onSaved={saved}
                />
              ))}
            </ul>
            {canChange && !i.finished_at && r.works.every((w) => !w.after && !w.after_at) && (
              <div className="flex flex-wrap items-center justify-end gap-2">
                {confirm ? (
                  <>
                    <span>Cancel this installation?</span>
                    <Button size="sm" variant="outline" onClick={() => setConfirm(false)}>
                      Keep
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={cancel.isPending}
                      onClick={() => cancel.mutate()}
                    >
                      Cancel installation
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-destructive"
                    onClick={() => setConfirm(true)}
                  >
                    Cancel installation
                  </Button>
                )}
              </div>
            )}
          </>
        )
      )}
    </section>
  );
}

/** A photo that opens full size in a new tab. */
function Photo({
  recceId,
  photo,
  label,
  faded,
}: {
  recceId: number;
  photo: PhotoRef | null;
  label: string;
  faded?: boolean;
}) {
  const thumb = (
    <Thumb
      recceId={recceId}
      photo={photo}
      className={cn("h-24 w-full sm:h-20", faded && "opacity-50")}
    />
  );
  return (
    <figure className="w-full sm:w-28">
      {photo ? (
        <a
          href={reccePhotoUrl(recceId, photo.id)}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open the ${label.toLowerCase()} photo`}
        >
          {thumb}
        </a>
      ) : (
        thumb
      )}
      <figcaption className="mt-0.5 text-center text-xs text-muted-foreground">{label}</figcaption>
    </figure>
  );
}

/** One measurement: before and after, and the button that sends the after photo back. */
function WorkRow({
  recce,
  work: w,
  index,
  canChange,
  onSaved,
}: {
  recce: Recce;
  work: RecceWork;
  index: number;
  canChange: boolean;
  onSaved: (r: Recce) => void;
}) {
  const [reason, setReason] = useState<string | null>(null);
  const no = measurementNo(recce.recce_no, index);
  const redo = useMutation({
    mutationFn: () => redoInstallWork(recce.id, w.id, (reason ?? "").trim()),
    onSuccess: (out) => {
      toast.success(`${no} sent back. The installers are told.`);
      setReason(null);
      onSaved(out);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <li className="space-y-2 p-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <div className="min-w-0 flex-1">
          <div className="font-mono text-xs text-muted-foreground">{no}</div>
          <div className="font-medium"><NameText>{w.media_name}</NameText></div>
          <div className="text-xs text-muted-foreground">
            {[w.placement, `${w.width_in} × ${w.height_in} in × ${w.qty}`]
              .filter(Boolean)
              .join(" · ")}
          </div>
          {w.after_at ? (
            <div className="mt-1 flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> {w.after_by ?? "Installed"},{" "}
              {dateText(w.after_at)}
            </div>
          ) : w.redo_reason ? (
            <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">
              Sent back: {w.redo_reason}
            </div>
          ) : (
            <div className="mt-1 text-xs text-muted-foreground">Not installed yet</div>
          )}
          {canChange && w.after_at && reason === null && (
            <Button size="sm" variant="outline" className="mt-2" onClick={() => setReason("")}>
              <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Ask to redo
            </Button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <Photo recceId={recce.id} photo={w.photo} label="Before" />
          <Photo
            recceId={recce.id}
            photo={w.after}
            label={w.after && !w.after_at ? "Sent back" : "After"}
            faded={!w.after_at}
          />
        </div>
      </div>
      {reason !== null && (
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (reason.trim().length >= 3) redo.mutate();
          }}
        >
          <Input
            autoFocus
            value={reason}
            maxLength={300}
            aria-label={`What must be done again on ${no}`}
            placeholder="What must be done again, e.g. board is tilted"
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="flex gap-2">
            <Button type="submit" disabled={reason.trim().length < 3 || redo.isPending}>
              {redo.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />} Send back
            </Button>
            <Button type="button" variant="ghost" onClick={() => setReason(null)}>
              Close
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

function InstallForm({
  recce,
  onClose,
  onSaved,
}: {
  recce: Recce;
  onClose: () => void;
  onSaved: (r: Recce) => void;
}) {
  const i = recce.install;
  const [ids, setIds] = useState<number[]>(i?.people.map((p) => p.id) ?? []);
  const [due, setDue] = useState(i?.due_date ?? "");
  const [notes, setNotes] = useState(i?.notes ?? "");
  const people = useQuery({ queryKey: ["install-people"], queryFn: fetchInstallPeople });
  const save = useMutation({
    mutationFn: () =>
      askInstall(recce.id, { user_ids: ids, due_date: due || null, notes: notes.trim() || null }),
    onSuccess: (out) => {
      toast.success(
        i ? "Installation updated." : "Installation requested. The people picked are told now.",
      );
      onSaved(out);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  // Someone already on it stays in the list though they are no longer active.
  const options = [
    ...(people.data ?? []).map((p) => ({ id: p.id, name: p.name, detail: p.username })),
    ...(i?.people ?? [])
      .filter((p) => people.data && !people.data.some((x) => x.id === p.id))
      .map((p) => ({ id: p.id, name: p.name, detail: "Not active" })),
  ];
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (ids.length) save.mutate();
      }}
    >
      <div className="space-y-1.5">
        <Label>Pasters and Helpers</Label>
        {people.isLoading ? (
          <LoadingState bare />
        ) : people.error ? (
          <p className="text-destructive">{friendlyError(people.error)}</p>
        ) : (
          <PickList
            label="Pasters and Helpers"
            value={ids}
            onChange={setIds}
            options={options}
            empty="There are no active Pasters or Helpers."
          />
        )}
        {ids.length > 0 && people.data && (
          <p className="text-xs">
            Picked:{" "}
            <b>
              {options
                .filter((o) => ids.includes(o.id))
                .map((o) => o.name)
                .join(", ")}
            </b>
          </p>
        )}
      </div>
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <div className="space-y-1.5">
          <Label htmlFor="install-due">Install by (optional)</Label>
          <Input
            id="install-due"
            type="date"
            min={todayIST()}
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="install-notes">Note (optional)</Label>
          <Textarea
            id="install-notes"
            rows={2}
            maxLength={1000}
            value={notes}
            placeholder="Anything they should know, e.g. carry a ladder"
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>
          Close
        </Button>
        <Button type="submit" disabled={!ids.length || save.isPending}>
          {save.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
          {i ? "Save" : "Request installation"}
        </Button>
      </div>
    </form>
  );
}
