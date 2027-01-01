import type { ReactNode } from "react";
import { Check, Loader2, X } from "lucide-react";
import { SendBackButton } from "@/components/approvals/AnswerDialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * One request opened from its card or row, with the decisions at the foot. For requests with no
 * page or form of their own (owner, 2026-12-22: a click anywhere on the box opens it).
 */
export function ReviewDialog({
  open,
  title,
  description,
  facts,
  approveLabel = "Approve",
  rejectLabel = "Reject",
  extra,
  busy,
  onApprove,
  onReject,
  onSendBack,
  onClose,
}: {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  /** What the decision needs, one line each; an empty value is left out. */
  facts: [label: string, value: ReactNode][];
  approveLabel?: string;
  rejectLabel?: string;
  /** One more action, before the decisions. */
  extra?: ReactNode;
  busy?: boolean;
  onApprove: () => void;
  onReject: () => void;
  onSendBack: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description ?? "Approve it, send it back to be corrected, or reject it."}</DialogDescription>
        </DialogHeader>
        <dl className="divide-y rounded-xl border text-sm">
          {facts.map(([label, value]) =>
            value ? (
              <div key={label} className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 px-3 py-2">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words font-medium">{value}</dd>
              </div>
            ) : null,
          )}
        </dl>
        <DialogFooter className="gap-2 sm:space-x-0">
          {extra}
          <Button variant="outline" disabled={busy} onClick={onReject}>
            <X className="mr-1.5 h-4 w-4" aria-hidden /> {rejectLabel}
          </Button>
          <SendBackButton disabled={busy} onClick={onSendBack} />
          <Button disabled={busy} onClick={onApprove}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden /> : <Check className="mr-1.5 h-4 w-4" aria-hidden />} {approveLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
