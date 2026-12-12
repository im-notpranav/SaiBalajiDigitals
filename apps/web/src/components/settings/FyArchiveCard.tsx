import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Archive, Download, Mail, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { apiErrorMessage } from "@/api/allocation";
import {
  downloadFyArchive,
  fetchFyArchive,
  mailFyArchive,
  removeFyYear,
  type FyArchiveYear,
} from "@/api/fyArchive";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const on = (iso: string) => format(new Date(iso), "dd MMM yyyy, h:mm a");

/**
 * The financial-year archive (owner, 2026-12-12), for the super admin. The software keeps the
 * current FY and the previous one. Each April every older year is mailed to the admin as one
 * Excel file; after checking it, the year is removed here. Orders still open always stay.
 */
export function FyArchiveCard() {
  const { data, isLoading } = useQuery({ queryKey: ["fy-archive"], queryFn: fetchFyArchive });

  return (
    <div className="surface-panel p-6">
      <h3 className="mb-1 flex items-center gap-2 text-sm font-semibold">
        <Archive className="h-4 w-4 text-muted-foreground" aria-hidden /> Financial year archive
      </h3>
      {isLoading || !data ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : (
        <>
          <p className="mb-3 text-xs text-muted-foreground">
            The software keeps <strong>{data.kept[0]}</strong> and <strong>{data.kept[1]}</strong>. On 1 April each
            year, every older year is mailed {data.admin_email ? <>to <strong>{data.admin_email}</strong></> : "to the admin"} as
            one Excel file. After checking the mail, remove that year here. Orders still open are never removed.
          </p>
          {!data.email_ready && (
            <div className="mb-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
              Email is not set up on the server, so the April mail cannot go. Download the Excel file instead.
            </div>
          )}
          {data.years.length === 0 ? (
            <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
              No year is old enough yet. {data.next.label} leaves the software on{" "}
              {format(new Date(`${data.next.on}T00:00:00`), "d MMMM yyyy")}.
            </p>
          ) : (
            <ul className="grid gap-3">
              {data.years.map((y) => (
                <YearRow key={y.year} y={y} emailReady={data.email_ready} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function YearRow({ y, emailReady }: { y: FyArchiveYear; emailReady: boolean }) {
  const queryClient = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const r = y.record;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["fy-archive"] });

  const download = useMutation({
    mutationFn: () => downloadFyArchive(y.year),
    onSuccess: refresh,
    onError: (err) => toast.error(apiErrorMessage(err, "Could not make the Excel file")),
  });
  const mail = useMutation({
    mutationFn: () => mailFyArchive(y.year),
    onSuccess: (res) => toast.success(`${y.label} mailed to ${res.mailed_to}`),
    onError: (err) => toast.error(apiErrorMessage(err, "Could not mail the file")),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: () => removeFyYear(y.year, typed),
    onSuccess: (res) => {
      toast.success(`${y.label} removed: ${res.removed.orders} closed orders and their records`);
      setConfirmOpen(false);
      setTyped("");
      refresh();
      queryClient.invalidateQueries({ queryKey: ["fy-purged"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not remove the year")),
  });

  if (r.purged_at) {
    return (
      <li className="rounded-xl border bg-muted/30 p-3 text-xs">
        <div className="font-semibold">{y.label}</div>
        <div className="text-muted-foreground">
          Removed {on(r.purged_at)} by {r.purged_by}
          {r.purged ? ` · ${r.purged.orders} orders, ${r.purged.field_jobs} field jobs` : ""}. The Excel file is the copy.
        </div>
      </li>
    );
  }

  const p = y.preview;
  const saved = !!(r.mailed_at || r.downloaded_at);
  return (
    <li className="rounded-xl border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 text-xs">
          <div className="text-sm font-semibold">{y.label}</div>
          {r.mailed_at ? (
            <div className="text-success">
              Mailed {on(r.mailed_at)} to {r.mailed_to}
            </div>
          ) : r.mail_error ? (
            <div className="text-destructive">Mail failed: {r.mail_error}</div>
          ) : (
            <div className="text-muted-foreground">Not mailed yet</div>
          )}
          {r.downloaded_at && (
            <div className="text-muted-foreground">
              Downloaded {on(r.downloaded_at)} by {r.downloaded_by}
            </div>
          )}
          {p && (
            <div className="mt-1 text-muted-foreground">
              Removing takes away {p.orders_removed} closed order{p.orders_removed === 1 ? "" : "s"}, {p.field_jobs} field
              jobs, {p.payment_requests} payment requests, {p.leave} leave, {p.overtime} overtime and {p.day_sheets}{" "}
              day-sheet rows. {p.orders_kept} open order{p.orders_kept === 1 ? "" : "s"} stay.
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" className="rounded-lg" disabled={download.isPending} onClick={() => download.mutate()}>
            <Download className="mr-1.5 h-3.5 w-3.5" aria-hidden /> {download.isPending ? "Making…" : "Download Excel"}
          </Button>
          {emailReady && (
            <Button size="sm" variant="outline" className="rounded-lg" disabled={mail.isPending} onClick={() => mail.mutate()}>
              <Mail className="mr-1.5 h-3.5 w-3.5" aria-hidden /> {mail.isPending ? "Sending…" : r.mailed_at ? "Mail again" : "Mail now"}
            </Button>
          )}
          <Button
            size="sm"
            variant="destructive"
            className="rounded-lg"
            disabled={!saved}
            title={saved ? undefined : "Mail or download the Excel file first"}
            onClick={() => setConfirmOpen(true)}
          >
            <Trash2 className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Remove from software
          </Button>
        </div>
      </div>
      {!saved && (
        <p className="mt-2 text-[11px] text-muted-foreground">Mail or download the Excel file first, so a copy is kept.</p>
      )}

      <Dialog open={confirmOpen} onOpenChange={(o) => !remove.isPending && setConfirmOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {y.label} from the software?</DialogTitle>
            <DialogDescription>
              This cannot be undone here. The closed orders of {y.label} and their stores, lines, bills, field jobs and
              payment requests, with leave, overtime and day sheets up to 31 March, are deleted. Open orders stay. The Excel
              file{r.mailed_to ? ` mailed to ${r.mailed_to}` : ""} is the copy; the server's nightly backup is the only other way back.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor={`confirm-${y.year}`}>Type {y.label} to confirm</Label>
            <Input
              id={`confirm-${y.year}`}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              placeholder={y.label}
              autoComplete="off"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={remove.isPending} onClick={() => setConfirmOpen(false)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={typed.trim().toUpperCase() !== y.label.toUpperCase() || remove.isPending}
              onClick={() => remove.mutate()}
            >
              {remove.isPending ? "Removing…" : `Remove ${y.label}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </li>
  );
}
