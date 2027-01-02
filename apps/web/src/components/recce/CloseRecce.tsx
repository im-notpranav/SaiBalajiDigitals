import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleSlash, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { friendlyError } from "@/lib/friendly-error";
import { cn } from "@/lib/utils";
import {
  closeRecce,
  RECCE_CLOSE_REASONS,
  reopenRecce,
  type Recce,
  type RecceClosed,
  type RecceCloseReason,
} from "@/api/recces";

/**
 * Closing a recce no order will come from, with the reason (owner, 2027-01-02). It then leaves
 * Pending Tasks. The client's CSM and the Admin do it, and may open it again.
 */

/** Shows the changed recce in every list at once. Pending Tasks is asked again after any save (lib/query-client.ts). */
function useSaved() {
  const qc = useQueryClient();
  return (out: Recce) => {
    qc.setQueryData(["recce", out.id], out);
    void qc.invalidateQueries({ queryKey: ["recces"] });
  };
}

export function ClosedBadge() {
  return (
    <Badge
      variant="outline"
      className="whitespace-nowrap border-orange-300 bg-orange-50 text-orange-700 dark:bg-orange-950/40 dark:text-orange-300"
    >
      <CircleSlash className="mr-1 h-3 w-3" aria-hidden /> Closed
    </Badge>
  );
}

/** Why, by whom and when. */
export function ClosedLine({ closed: c }: { closed: RecceClosed }) {
  const day = new Date(c.at).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  return (
    <div className="min-w-0 text-xs">
      <div className="break-words font-medium text-orange-700 dark:text-orange-300">{c.reason}</div>
      <div className="text-muted-foreground">
        Closed{c.by && ` by ${c.by}`}, {day}
      </div>
    </div>
  );
}

export function CloseRecceDialog({
  id,
  name,
  onClose,
}: {
  id: number;
  /** Its number and store, to be sure it is the right one. */
  name: string;
  onClose: () => void;
}) {
  const saved = useSaved();
  const [reason, setReason] = useState<RecceCloseReason>();
  const [note, setNote] = useState("");
  const close = useMutation({
    mutationFn: () =>
      closeRecce(id, { reason: reason!, note: (reason === "Other" && note.trim()) || undefined }),
    onSuccess: (out) => {
      toast.success("Recce closed. It no longer waits for an order.");
      saved(out);
      onClose();
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && !close.isPending && onClose()}>
      <DialogContent className="sm:max-w-md">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            // It may stand inside the form of the page under it.
            e.stopPropagation();
            if (reason && !close.isPending) close.mutate();
          }}
        >
          <DialogHeader>
            <DialogTitle>Close without an order</DialogTitle>
            <DialogDescription>{name}. You can open it again later.</DialogDescription>
          </DialogHeader>
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Why?</legend>
            {RECCE_CLOSE_REASONS.map((r) => (
              <label
                key={r}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border px-3 text-sm focus-within:ring-2 focus-within:ring-ring",
                  reason === r && "border-primary bg-primary/5 font-medium",
                )}
              >
                <input
                  type="radio"
                  name="close-reason"
                  className="size-4 accent-primary"
                  checked={reason === r}
                  onChange={() => setReason(r)}
                />
                {r}
              </label>
            ))}
          </fieldset>
          {reason === "Other" && (
            <div className="space-y-1.5">
              <Label htmlFor="close-note">In a few words (optional)</Label>
              <Input
                id="close-note"
                autoFocus
                maxLength={200}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" disabled={close.isPending} onClick={onClose}>
              Back
            </Button>
            <Button type="submit" disabled={!reason || close.isPending}>
              {close.isPending && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              Close Recce
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ReopenRecce({ id }: { id: number }) {
  const saved = useSaved();
  const open = useMutation({
    mutationFn: () => reopenRecce(id),
    onSuccess: (out) => {
      toast.success("Recce opened again. It waits for its order.");
      saved(out);
    },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <Button size="sm" variant="outline" disabled={open.isPending} onClick={() => open.mutate()}>
      {open.isPending ? (
        <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />
      ) : (
        <RotateCcw className="mr-1.5 h-4 w-4" aria-hidden />
      )}
      Open again
    </Button>
  );
}
