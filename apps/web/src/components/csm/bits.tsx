import { SENT_BACK } from "@/components/approvals/AnswerDialog";
import { useState, type ReactNode } from "react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import type { CsmDayStatus, CsmLeave, DayRequest, LeaveStatus } from "@/api/csmRequests";
import { kindOf } from "@/components/attendance/day-kinds";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

export const shortDay = (d: string) => format(new Date(`${d}T00:00:00`), "EEE, dd MMM yyyy");
export const between = (l: { from_date: string; to_date: string; days: number }) =>
  l.from_date === l.to_date ? shortDay(l.from_date) : `${format(new Date(`${l.from_date}T00:00:00`), "dd MMM")} to ${format(new Date(`${l.to_date}T00:00:00`), "dd MMM yyyy")}, ${l.days} days`;

/** "No login" is a day nobody can call absent yet: the CSM's number has never punched on a machine. */
export const csmKind = (s: CsmDayStatus) => (s === "NO_LOGIN" ? { label: "No login", fill: "bg-red-400 text-red-950" } : kindOf(s));

const PILL = "whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium";
const WAIT = "border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-400";
const GOOD = "border-success/30 bg-success/10 text-success";
const BAD = "border-destructive/30 bg-destructive/10 text-destructive";
const OFF = "border-muted bg-muted text-muted-foreground";
const DAY_STATUS: Record<DayRequest["status"], [string, string]> = {
  PENDING: ["Waiting for the Admin", WAIT],
  APPROVED: ["Approved", GOOD],
  REJECTED: ["Rejected", BAD],
  CANCELLED: ["Withdrawn", OFF],
};
const LEAVE_STATUS: Record<LeaveStatus, [string, string]> = {
  WITH_COVER: ["Waiting for the other CSM", WAIT],
  COVER_REFUSED: ["Other CSM refused", BAD],
  WITH_ADMIN: ["Waiting for the Admin", WAIT],
  APPROVED: ["Approved", GOOD],
  REJECTED: ["Rejected", BAD],
  CANCELLED: ["Withdrawn", OFF],
};
const pill = ([label, cls]: [string, string], back?: boolean) => <span className={cn(PILL, back ? SENT_BACK.cls : cls)}>{back ? SENT_BACK.label : label}</span>;
export const DayPill = ({ of }: { of: Pick<DayRequest, "status" | "sent_back"> }) => pill(DAY_STATUS[of.status], of.sent_back);
export const LeavePill = ({ of }: { of: Pick<CsmLeave, "status" | "sent_back"> }) => pill(LEAVE_STATUS[of.status], of.sent_back);

/** Asks for the reason of a refusal, and sends it. */
export function ReasonDialog({ title, about, button, busy, onSend, onClose }: { title: string; about?: ReactNode; button: string; busy: boolean; onSend: (reason: string) => void; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const ok = reason.trim().length >= 3;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{about ?? "The reason is sent with your answer."}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4" onSubmit={(e) => { e.preventDefault(); if (ok && !busy) onSend(reason.trim()); }}>
          <label className="grid gap-1 text-xs font-medium">
            Reason
            <Textarea rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          </label>
          <DialogFooter className="gap-2 sm:space-x-0">
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Back</Button>
            <Button type="submit" variant="destructive" disabled={!ok || busy}>{busy && <Loader2 className="animate-spin" aria-hidden />} {button}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
