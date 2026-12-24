import { ClientName, useShortClient } from "@/components/common/ClientName";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { format, formatDistanceToNowStrict } from "date-fns";
import { Check, CircleDollarSign, Clock, Loader2, Lock, X } from "lucide-react";
import { toast } from "sonner";
import { EmptyState, ErrorState, LoadingState } from "@/components/layout/PageStates";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  approveBlockException,
  blockReasonText,
  fetchBlockExceptions,
  rejectBlockException,
  type BlockException,
} from "@/api/orderBlocks";
import { friendlyError } from "@/lib/friendly-error";
import { rowOpen } from "@/hooks/useRowLink";
import { cn } from "@/lib/utils";
import { isViewOnly, useAuth } from "@/lib/auth-store";

const CARD_EDGE: Record<string, string> = {
  PENDING: "border-l-warning",
  APPROVED: "border-l-success",
  REJECTED: "border-l-destructive",
};

const STATUS_STYLE: Record<string, string> = {
  PENDING: "bg-warning/15 text-warning",
  APPROVED: "bg-success/15 text-success",
  REJECTED: "bg-destructive/10 text-destructive",
};

/** CSMs' requests to open one order for a client on hold. On Order Blocks and in the Approvals inbox. */
export function BlockExceptions({ decided }: { decided: boolean }) {
  const viewOnly = isViewOnly(useAuth().user?.role);
  const [deciding, setDeciding] = useState<{ row: BlockException; approve: boolean } | null>(null);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["order-blocks", "exceptions", decided ? "decided" : "pending"],
    queryFn: () => fetchBlockExceptions(decided ? undefined : "PENDING"),
  });
  const rows = (data?.exceptions ?? []).filter((r) =>
    decided ? r.status !== "PENDING" : r.status === "PENDING",
  );

  if (isLoading) return <LoadingState />;
  if (error) return <ErrorState error={error} onRetry={() => refetch()} />;
  if (rows.length === 0)
    return (
      <EmptyState
        icon={Lock}
        title={decided ? "Nothing decided yet" : "No requests waiting"}
        description={decided ? undefined : "CSMs ask here when a client on hold needs an order."}
      />
    );

  return (
    <div className="grid gap-3">
      {rows.map((r) => {
        const { className: openClass, ...open } = rowOpen(!viewOnly && r.status === "PENDING" && (() => setDeciding({ row: r, approve: true })));
        return (
        <div key={r.id} data-focus={r.id} data-row="" {...open} className={cn("surface-panel border-l-4 p-4 transition-colors", CARD_EDGE[r.status], openClass && "hover:bg-primary/[0.03]", openClass)}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">
                  <ClientName name={r.client_name} />
                </span>
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 text-xs font-medium",
                    STATUS_STYLE[r.status],
                  )}
                >
                  {r.status === "APPROVED"
                    ? r.used_order_no
                      ? `Used on ${r.used_order_no}`
                      : r.expired
                        ? "Allowed, expired unused"
                        : "Allowed"
                    : r.status === "REJECTED"
                      ? "Rejected"
                      : "Waiting"}
                </span>
              </div>
              <p className="mt-1 text-sm">"{r.reason}"</p>
              {r.reasons && r.reasons.length > 0 && (
                <ul className="mt-2 space-y-1 rounded-lg border bg-muted/20 p-2 text-xs">
                  <li className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Why the client is on hold
                  </li>
                  {r.reasons.slice(0, 6).map((b) => (
                    <li
                      key={`${b.kind}-${b.order_id}-${b.invoice_no ?? ""}`}
                      className="flex items-center gap-1.5"
                    >
                      {b.kind === "PENDING_ORDER" ? (
                        <Clock
                          className="h-3.5 w-3.5 shrink-0 text-warning"
                          aria-label="Open order"
                        />
                      ) : (
                        <CircleDollarSign
                          className="h-3.5 w-3.5 shrink-0 text-destructive"
                          aria-label="Unpaid invoice"
                        />
                      )}
                      <Link
                        to="/admin/orders/$id"
                        params={{ id: String(b.order_id) }}
                        className="underline-offset-2 hover:underline"
                      >
                        {blockReasonText(b)}
                      </Link>
                    </li>
                  ))}
                  {r.reasons.length > 6 && <li>and {r.reasons.length - 6} more</li>}
                </ul>
              )}
              {r.decision_note && (
                <p className="mt-1 text-sm text-muted-foreground">Note: {r.decision_note}</p>
              )}
              <p className="mt-1 text-xs text-muted-foreground">
                {r.requester?.name ?? "A CSM"} ·{" "}
                <span title={format(new Date(r.created_at), "d MMM yyyy, h:mm a")}>
                  {formatDistanceToNowStrict(new Date(r.created_at), { addSuffix: true })}
                </span>
                {r.decided_at &&
                  ` · decided by ${r.decider?.name ?? "the admin"} ${format(new Date(r.decided_at), "d MMM")}`}
              </p>
            </div>
            {!viewOnly && r.status === "PENDING" && (
              <div data-actions="" className="flex shrink-0 gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setDeciding({ row: r, approve: false })}
                >
                  <X className="mr-1.5 h-4 w-4" /> Reject
                </Button>
                <Button size="sm" onClick={() => setDeciding({ row: r, approve: true })}>
                  <Check className="mr-1.5 h-4 w-4" /> Allow one order
                </Button>
              </div>
            )}
          </div>
        </div>
        );
      })}
      <DecideDialog
        deciding={deciding}
        onClose={() => setDeciding(null)}
        onReject={(row) => setDeciding({ row, approve: false })}
      />
    </div>
  );
}

function DecideDialog({
  deciding,
  onClose,
  onReject,
}: {
  deciding: { row: BlockException; approve: boolean } | null;
  onClose: () => void;
  /** Reject pressed in the allow window: ask for the reason instead. */
  onReject: (row: BlockException) => void;
}) {
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const short = useShortClient();
  const [openedFor, setOpenedFor] = useState<typeof deciding>(null);
  if (deciding && openedFor !== deciding) {
    setOpenedFor(deciding);
    setNote("");
  }
  const shown = deciding ?? openedFor;
  const go = useMutation({
    mutationFn: () =>
      shown!.approve
        ? approveBlockException(shown!.row.id, note.trim())
        : rejectBlockException(shown!.row.id, note.trim()),
    onSuccess: () => {
      toast.success(
        shown!.approve ? "Allowed. The CSM has been told." : "Rejected. The CSM has been told.",
      );
      qc.invalidateQueries({ queryKey: ["order-blocks"] });
      onClose();
    },
    onError: (err) => toast.error(friendlyError(err, "Could not save")),
  });
  const needNote = !!shown && !shown.approve;
  return (
    <Dialog open={!!deciding} onOpenChange={(o) => !o && !go.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{shown?.approve ? "Allow one order" : "Reject the exception"}</DialogTitle>
          <DialogDescription>
            {shown?.approve
              ? `${shown.row.requester?.name ?? "The CSM"} may open one order for ${short(shown.row.client_name)} within 7 days.`
              : `${short(shown?.row.client_name)} stays on hold for ${shown?.row.requester?.name ?? "the CSM"}.`}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-2">
          <Label htmlFor="ob-note">{needNote ? "Reason" : "Note (optional)"}</Label>
          <Textarea
            id="ob-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={1000}
            className="min-h-[80px]"
            autoFocus
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={go.isPending}>
            Cancel
          </Button>
          {shown?.approve && (
            <Button variant="destructive" disabled={go.isPending} onClick={() => onReject(shown.row)}>
              Reject
            </Button>
          )}
          <Button disabled={go.isPending || (needNote && !note.trim())} onClick={() => go.mutate()}>
            {go.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {shown?.approve ? "Allow" : "Reject"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
