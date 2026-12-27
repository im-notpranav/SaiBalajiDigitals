import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Archive, Download, FileCheck2, Mail, PackageCheck, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { apiErrorMessage } from "@/api/allocation";
import {
  fetchFyArchive,
  fetchFyJob,
  fileDigest,
  fyBackupUrl,
  mailFyArchive,
  makeFyBackup,
  removeFyYear,
  restoreFyYear,
  type FyArchiveYear,
  type FyJob,
} from "@/api/fyArchive";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const on = (iso: string) => format(new Date(iso), "dd MMM yyyy, h:mm a");
const count = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
const sizeOf = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : bytes >= 1024 ** 2
      ? `${(bytes / 1024 ** 2).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * The financial-year archive (owner, 2026-12-12), for the super admin. The software keeps the
 * current FY and the previous one. An older year is removed here once its full backup is saved:
 * one ZIP with every record, bill and photo. The same ZIP puts the year back (owner, 2026-12-27).
 */
export function FyArchiveCard() {
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["fy-archive"], queryFn: fetchFyArchive });
  const running = data?.job?.state === "running";
  const { data: live } = useQuery({
    queryKey: ["fy-archive-job"],
    queryFn: fetchFyJob,
    enabled: running,
    refetchInterval: running ? 1500 : false,
  });
  const job = running ? (live?.job ?? data?.job ?? null) : (data?.job ?? null);

  // The job ended while this page watched it: say so once and show the new state.
  const ended = running && live?.job && live.job.state !== "running" ? live.job : null;
  useEffect(() => {
    if (!ended) return;
    const label = data?.years.find((y) => y.year === ended.year)?.label ?? "The year";
    if (ended.state === "failed") toast.error(ended.error ?? "It did not finish");
    else if (ended.kind === "backup") toast.success(`${label}: the backup is ready to download`);
    else toast.success(`${label} is back in the software`);
    // Every list and count may show the year again.
    if (ended.kind === "restore" && ended.state === "done") queryClient.invalidateQueries();
    else queryClient.invalidateQueries({ queryKey: ["fy-archive"] });
    queryClient.removeQueries({ queryKey: ["fy-archive-job"] });
  }, [ended, data, queryClient]);

  return (
    <div className="surface-panel p-4">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <Archive className="h-4 w-4 text-muted-foreground" aria-hidden /> Financial year archive
      </h3>
      {isLoading || !data ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : (
        <>
          <p className="mb-3 text-xs text-muted-foreground">
            The software keeps <strong>{data.kept[0]}</strong> and <strong>{data.kept[1]}</strong>.
            An older year can be removed after you save its full backup: one ZIP file with every
            record, bill and photo. Upload the same ZIP here to bring the year back. Anything still
            open is never removed.
          </p>
          {data.years.length === 0 ? (
            <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
              No year is old enough yet. {data.next.label} leaves the software on{" "}
              {format(new Date(`${data.next.on}T00:00:00`), "d MMMM yyyy")}.
            </p>
          ) : (
            <ul className="grid gap-3">
              {data.years.map((y) => (
                <YearRow
                  key={y.year}
                  y={y}
                  emailReady={data.email_ready}
                  job={job?.year === y.year ? job : null}
                  busy={running}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function Working({ step, share }: { step: string; share: number | null }) {
  return (
    <div className="mt-3 grid gap-1.5" role="status">
      <div className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span>{step}…</span>
        {share != null && <span className="tabular-nums">{Math.round(share * 100)}%</span>}
      </div>
      <Progress value={share == null ? 0 : share * 100} aria-label={step} />
    </div>
  );
}

function JobLine({ job }: { job: FyJob | null }) {
  if (!job) return null;
  if (job.state === "running")
    return <Working step={job.step} share={job.total ? job.done / job.total : null} />;
  if (job.state === "failed") {
    return (
      <p className="mt-2 text-xs text-destructive" role="alert">
        {job.kind === "backup" ? "The backup was not made" : "The year was not put back"}:{" "}
        {job.error}
      </p>
    );
  }
  return job.note ? <p className="mt-2 text-xs text-muted-foreground">{job.note}</p> : null;
}

function YearRow({
  y,
  emailReady,
  job,
  busy,
}: {
  y: FyArchiveYear;
  emailReady: boolean;
  job: FyJob | null;
  busy: boolean;
}) {
  const queryClient = useQueryClient();
  const [removing, setRemoving] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["fy-archive"] });
  const r = y.record;

  const make = useMutation({
    mutationFn: () => makeFyBackup(y.year),
    onError: (err) => toast.error(apiErrorMessage(err, "Could not start the backup")),
    onSettled: refresh,
  });
  const mail = useMutation({
    mutationFn: () => mailFyArchive(y.year),
    onSuccess: (res) => toast.success(`${y.label} mailed to ${res.mailed_to}`),
    onError: (err) => toast.error(apiErrorMessage(err, "Could not mail the file")),
    onSettled: refresh,
  });

  if (r.purged_at) return <RemovedYear y={y} job={job} busy={busy} />;

  const p = y.preview;
  const last = r.backups?.[0];
  return (
    <li className="rounded-xl border p-3">
      <div className="text-sm font-semibold">{y.label}</div>
      {p && (
        <p className="mt-1 text-xs text-muted-foreground">
          Removing takes away {count(p.orders_removed, "closed order")},{" "}
          {count(p.field_jobs, "field job")}, {count(p.payment_requests, "payment request")},{" "}
          {count(p.attendance, "attendance day")}, {count(p.leave, "leave", "leave")},{" "}
          {count(p.overtime, "overtime entry", "overtime entries")},{" "}
          {count(p.day_sheets, "day-sheet row")}, {count(p.recces, "recce")},{" "}
          {count(p.quotations, "quotation")}, {count(p.leads, "lead")},{" "}
          {count(p.client_requests, "client request")} and {count(p.fuel_fills, "fuel fill")}, with
          their bills and photos. {count(p.orders_kept, "open order")}{" "}
          {p.orders_kept === 1 ? "stays" : "stay"}.
        </p>
      )}
      {last ? (
        <p className="mt-1 text-xs text-success">
          Full backup made {on(last.made_at)} by {last.made_by}: {count(last.records, "record")},{" "}
          {count(last.files, "file")}, {sizeOf(last.size)}
        </p>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">
          No full backup yet. Make it, download it, then the year can be removed.
        </p>
      )}
      {!!last?.missing && (
        <p className="mt-1 text-xs text-destructive">
          {count(last.missing, "file")} on record {last.missing === 1 ? "was" : "were"} not found in
          storage. The ZIP lists them in “Missing files.txt”.
        </p>
      )}
      {r.restored_at && (
        <p className="mt-1 text-xs text-muted-foreground">
          Put back {on(r.restored_at)} by {r.restored_by}
        </p>
      )}
      {r.mailed_at ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Excel mailed {on(r.mailed_at)} to {r.mailed_to}
        </p>
      ) : (
        r.mail_error && (
          <p className="mt-1 text-xs text-destructive">Excel mail failed: {r.mail_error}</p>
        )
      )}

      <JobLine job={job} />

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={last ? "outline" : "default"}
          className="rounded-lg"
          disabled={busy || make.isPending}
          onClick={() => make.mutate()}
        >
          <PackageCheck className="mr-1.5 h-3.5 w-3.5" aria-hidden />{" "}
          {last ? "Make a new backup" : "Make full backup"}
        </Button>
        {y.backup_file && (
          <Button size="sm" className="rounded-lg" asChild>
            <a href={fyBackupUrl(y.year)} download>
              <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Download ZIP (
              {sizeOf(y.backup_file.size)})
            </a>
          </Button>
        )}
        {emailReady && (
          <Button
            size="sm"
            variant="outline"
            className="rounded-lg"
            disabled={mail.isPending}
            onClick={() => mail.mutate()}
          >
            <Mail className="mr-1.5 h-3.5 w-3.5" aria-hidden />{" "}
            {mail.isPending ? "Sending…" : "Mail Excel only"}
          </Button>
        )}
        <Button
          size="sm"
          variant="destructive"
          className="rounded-lg"
          disabled={!last || busy}
          title={last ? undefined : "Make and download the full backup first"}
          onClick={() => setRemoving(true)}
        >
          <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Remove from software
        </Button>
      </div>
      {removing && <RemoveDialog y={y} onClose={() => setRemoving(false)} />}
    </li>
  );
}

/** Asks for the saved ZIP, checks it is whole, and for the year's name, before anything is deleted. */
function RemoveDialog({ y, onClose }: { y: FyArchiveYear; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [typed, setTyped] = useState("");
  const [share, setShare] = useState<number | null>(null);
  const [checked, setChecked] = useState<{ name: string; digest: string } | null>(null);
  const [problem, setProblem] = useState("");
  const picks = useRef(0);

  const check = async (file: File | undefined) => {
    const pick = ++picks.current;
    setChecked(null);
    setProblem("");
    setShare(null);
    if (!file) return;
    try {
      setShare(0);
      const digest = await fileDigest(file, (n) => pick === picks.current && setShare(n));
      if (pick !== picks.current) return;
      if (y.record.backups?.some((b) => b.digest === digest))
        setChecked({ name: file.name, digest });
      else
        setProblem(
          `This is not the ${y.label} backup, or the file is damaged. Pick the ZIP you downloaded, or download it again.`,
        );
    } catch (err) {
      if (pick === picks.current) setProblem(apiErrorMessage(err, "Could not read the file"));
    } finally {
      if (pick === picks.current) setShare(null);
    }
  };

  const remove = useMutation({
    mutationFn: () => removeFyYear(y.year, typed, checked!.digest),
    onSuccess: (res) => {
      toast.success(
        `${y.label} removed: ${count(res.removed.records, "record")} and ${count(res.removed.files, "file")}`,
      );
      onClose();
      queryClient.invalidateQueries();
    },
    onError: (err) => {
      setProblem(apiErrorMessage(err, "Could not remove the year"));
      queryClient.invalidateQueries({ queryKey: ["fy-archive"] });
    },
  });

  return (
    <Dialog open onOpenChange={(o) => !o && !remove.isPending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove {y.label} from the software?</DialogTitle>
          <DialogDescription>
            Every closed record of {y.label}, with its bills and photos, is deleted. The ZIP you
            saved becomes the only copy, and the only way to bring the year back. Keep it in two
            safe places.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor={`zip-${y.year}`}>1. Pick the ZIP you downloaded</Label>
            <Input
              id={`zip-${y.year}`}
              type="file"
              accept=".zip,application/zip"
              disabled={remove.isPending}
              onChange={(e) => void check(e.target.files?.[0])}
            />
            {share != null && <Working step="Checking the file" share={share} />}
            {checked && (
              <p className="flex items-center gap-1.5 text-xs text-success" role="status">
                <FileCheck2 className="h-3.5 w-3.5 shrink-0" aria-hidden /> {checked.name} is
                complete.
              </p>
            )}
            {problem && (
              <p className="text-xs text-destructive" role="alert">
                {problem}
              </p>
            )}
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`confirm-${y.year}`}>2. Type {y.label} to confirm</Label>
            <Input
              id={`confirm-${y.year}`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={y.label}
              autoComplete="off"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={remove.isPending} onClick={onClose}>
            Keep it
          </Button>
          <Button
            variant="destructive"
            disabled={
              !checked || typed.trim().toUpperCase() !== y.label.toUpperCase() || remove.isPending
            }
            onClick={() => remove.mutate()}
          >
            {remove.isPending ? "Removing…" : `Remove ${y.label}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A removed year, and the way back from its ZIP. */
function RemovedYear({ y, job, busy }: { y: FyArchiveYear; job: FyJob | null; busy: boolean }) {
  const queryClient = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<{ step: string; share: number } | null>(null);
  const r = y.record;

  const restore = useMutation({
    mutationFn: (file: File) =>
      restoreFyYear(y.year, file, (step, share) => setSending({ step, share })),
    onError: (err) => toast.error(apiErrorMessage(err, "Could not upload the file")),
    onSettled: () => {
      setSending(null);
      queryClient.invalidateQueries({ queryKey: ["fy-archive"] });
    },
  });

  return (
    <li className="rounded-xl border bg-muted/30 p-3 text-xs">
      <div className="text-sm font-semibold">{y.label}</div>
      <p className="mt-1 text-muted-foreground">
        Removed {on(r.purged_at!)} by {r.purged_by}
        {r.purged
          ? ` · ${count(r.purged.orders, "order")}, ${count(r.purged.field_jobs, "field job")}`
          : ""}
        .{" "}
        {y.restorable
          ? "To bring it back, upload the same ZIP you saved, unchanged."
          : "It was removed before full backups were made, so the Excel file is the only copy."}
      </p>
      {sending ? <Working step={sending.step} share={sending.share} /> : <JobLine job={job} />}
      {y.restorable && (
        <>
          <input
            ref={picker}
            type="file"
            accept=".zip,application/zip"
            className="hidden"
            aria-label={`${y.label} backup ZIP`}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) restore.mutate(file);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            className="mt-3 rounded-lg"
            disabled={busy || restore.isPending}
            onClick={() => picker.current?.click()}
          >
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden />{" "}
            {restore.isPending ? "Uploading…" : "Bring back from ZIP"}
          </Button>
        </>
      )}
    </li>
  );
}
